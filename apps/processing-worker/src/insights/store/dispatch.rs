//! The only permission to make a billable request is a positive, committed begin.
//! A missing acknowledgement at either commit never authorizes a second send.

use serde_json::Value;
use tokio_postgres::{Client, Transaction};
use uuid::Uuid;

use super::{Lease, Result, authorized, event, recovery, writer};
use crate::insights::{
    Error,
    material::{Labels, MaterialError},
};

pub(in crate::insights) enum Receipt {
    Accepted {
        charge: i64,
        reading: Value,
    },
    Rejected {
        charge: i64,
        code: &'static str,
        field: Option<&'static str>,
    },
    Unknown(&'static str),
}

pub(in crate::insights) async fn cancel(
    client: &mut Client,
    lease: &Lease,
    code: &str,
) -> Result<()> {
    let tx = writer(client).await?;
    if owns(&tx, lease, "leased").await? {
        recovery::halt(&tx, lease.batch, code, None).await?;
    }
    Ok(tx.commit().await?)
}

async fn owns(tx: &Transaction<'_>, lease: &Lease, status: &str) -> Result<bool> {
    Ok(tx
        .query_opt(
            "SELECT 1 FROM series_insight_attempts WHERE id=$1 AND batch_id=$2
         AND lease_id=$3 AND status=$4 AND lease_until > clock_timestamp() FOR UPDATE",
            &[&lease.attempt, &lease.batch, &lease.token, &status],
        )
        .await?
        .is_some())
}

async fn allowed(tx: &Transaction<'_>, lease: &Lease, labels: &Labels) -> Result<bool> {
    if !authorized(tx, lease.batch).await? {
        return Ok(false);
    }
    match labels.matches(tx, &lease.scope).await {
        Err(MaterialError::Invalid) => Ok(false),
        result => Ok(result?),
    }
}

async fn check_lease(tx: &Transaction<'_>, lease: &Lease, labels: &Labels) -> Result<bool> {
    if !owns(tx, lease, "leased").await? {
        return Ok(false);
    }
    if !allowed(tx, lease, labels).await? {
        recovery::halt(tx, lease.batch, "dispatch_revoked", None).await?;
        return Ok(false);
    }
    Ok(true)
}

pub(in crate::insights) async fn before_count(
    client: &mut Client,
    lease: &Lease,
    labels: &Labels,
) -> Result<bool> {
    let tx = writer(client).await?;
    let valid = check_lease(&tx, lease, labels).await?;
    tx.commit().await?;
    Ok(valid)
}

pub(in crate::insights) async fn begin(
    client: &mut Client,
    lease: &Lease,
    labels: &Labels,
) -> Result<bool> {
    let tx = writer(client).await?;
    let started = if check_lease(&tx, lease, labels).await? {
        let changed = tx
            .execute(
                "UPDATE series_insight_attempts SET status='sending',
                lease_until=clock_timestamp()+interval '180 seconds'
             WHERE id=$1 AND lease_id=$2 AND status='leased' AND lease_until > clock_timestamp()
               AND month=date_trunc('month',clock_timestamp() AT TIME ZONE 'Asia/Tokyo')::date
               AND NOT EXISTS (SELECT 1 FROM series_insight_attempts WHERE status='sending')",
                &[&lease.attempt, &lease.token],
            )
            .await?;
        if changed == 1 {
            event(&tx, lease.attempt, "dispatch_started").await?;
        }
        changed == 1
    } else {
        false
    };
    tx.commit().await?;
    Ok(started)
}

pub(in crate::insights) async fn finish(
    client: &mut Client,
    lease: &Lease,
    labels: &Labels,
    receipt: &Receipt,
) -> Result<()> {
    // A lock timeout or a deadlock aborts this transaction unambiguously.
    // Keep the receipt, recheck ownership and start a fresh transaction. Never
    // retry an uncertain commit, the provider call or the send authorization.
    for delay in [50, 100] {
        match record_receipt(client, lease, labels, receipt).await {
            Err(Error::Database(error) | Error::Material(MaterialError::Database(error)))
                if crate::postgres::is_lock_contention(&error) =>
            {
                tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            }
            result => return result,
        }
    }
    record_receipt(client, lease, labels, receipt).await
}

async fn record_receipt(
    client: &mut Client,
    lease: &Lease,
    labels: &Labels,
    receipt: &Receipt,
) -> Result<()> {
    // An in-flight request can still incur a charge after a promotion. Settle it
    // even if this generation may no longer publish a reading.
    let tx = super::gate(client).await?;
    if !owns(&tx, lease, "sending").await? {
        return Ok(tx.commit().await?);
    }
    let current =
        super::release_allows_admission(&tx).await? && allowed(&tx, lease, labels).await?;
    let (status, charge, code, field, reading) = match receipt {
        Receipt::Accepted { charge, reading } if current => {
            ("succeeded", Some(*charge), None, None, Some(reading))
        }
        Receipt::Accepted { charge, .. } => (
            "failed",
            Some(*charge),
            Some("dispatch_revoked"),
            None,
            None,
        ),
        Receipt::Rejected {
            charge,
            code,
            field,
        } => ("failed", Some(*charge), Some(*code), *field, None),
        Receipt::Unknown(code) => ("unknown", None, Some(*code), None, None),
    };
    let changed = tx
        .execute(
            "UPDATE series_insight_attempts SET status=$3, charged_micros=$4, failure_code=$5,
           failure_field=$6, lease_id=NULL, lease_until=NULL,
           finished_at=CASE WHEN $4::bigint IS NOT NULL THEN clock_timestamp() END
         WHERE id=$1 AND lease_id=$2 AND status='sending' AND lease_until > clock_timestamp()",
            &[
                &lease.attempt,
                &lease.token,
                &status,
                &charge,
                &code,
                &field,
            ],
        )
        .await?;
    if changed == 1 {
        if let Some(value) = reading {
            save(&tx, lease.attempt, value).await?;
        }
        event(&tx, lease.attempt, code.unwrap_or("reading_published")).await?;
        if charge.is_none() {
            recovery::halt(&tx, lease.batch, "unresolved_charge", None).await?;
        } else if !current {
            recovery::halt(&tx, lease.batch, "dispatch_revoked", None).await?;
        } else {
            recovery::close(&tx, lease.batch, None).await?;
        }
    }
    Ok(tx.commit().await?)
}

async fn save(tx: &Transaction<'_>, attempt: Uuid, reading: &Value) -> Result<()> {
    tx.execute(
        "INSERT INTO series_insight_readings(artifact_id,game_title_id,scope_key,member_id,attempt_id,reading)
         SELECT artifact_id,game_title_id,scope_key,member_id,id,$2 FROM series_insight_attempts WHERE id=$1
         ON CONFLICT (artifact_id,scope_key,member_id) DO UPDATE SET
           attempt_id=excluded.attempt_id, reading=excluded.reading, published_at=clock_timestamp()",
        &[&attempt,reading],
    ).await?;
    Ok(())
}
