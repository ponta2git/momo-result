use super::{
    CLAIM_BUDGET, Claim, DeliveryContext, StartedPart, StoreError, before, cancel, cancellation,
    transaction,
};
use std::time::Duration;
use tokio_postgres::{Client, Transaction};
use uuid::Uuid;

async fn owned(
    tx: &Transaction<'_>,
    id: &str,
    token: Uuid,
    allow_cancelled: bool,
) -> Result<bool, StoreError> {
    // Check the database clock after the lock wait. All future owners take the same family gate.
    let found = tx
        .query_opt(
            "SELECT id FROM discord_notifications WHERE family='result' AND id=$1 FOR UPDATE",
            &[&id],
        )
        .await?;
    if found.is_none() {
        return Ok(false);
    }
    Ok(tx
        .query_one(
            "SELECT EXISTS (SELECT FROM discord_notifications WHERE id=$1 AND family='result'
         AND claim_token=$2 AND claim_expires_at>clock_timestamp()
         AND (status='IN_FLIGHT' OR ($3 AND status='CANCELLED')))",
            &[&id, &token, &allow_cancelled],
        )
        .await?
        .try_get(0)?)
}

fn valid_context(context: &DeliveryContext) -> bool {
    let Ok(origin) = url::Url::parse(&context.web_origin) else {
        return false;
    };
    let local = matches!(origin.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    !context.channel_id.is_empty()
        && origin.host().is_some()
        && origin.username().is_empty()
        && origin.password().is_none()
        && origin.query().is_none()
        && origin.fragment().is_none()
        && origin.path() == "/"
        && (origin.scheme() == "https" || (origin.scheme() == "http" && local))
}

pub(crate) async fn plan(
    db: &mut Client,
    hold: &Claim,
    count: i32,
    version: i32,
    context: &DeliveryContext,
) -> Result<bool, StoreError> {
    if !(1..=10_000).contains(&count) || version < 1 || !valid_context(context) {
        return Err(StoreError::InvalidState);
    }
    let context = serde_json::to_value(context).map_err(|_error| StoreError::InvalidState)?;
    before(hold.lease_until, async {
        let tx = transaction(db).await?;
        if !owned(&tx,&hold.id,hold.token,false).await? { return Ok(false); }
        let row = tx.query_one(
            "SELECT part_count,part_count=$2 AND renderer_version=$3 AND delivery_context=$4 AS matches
             FROM discord_notifications WHERE family='result' AND id=$1", &[&hold.id,&count,&version,&context],
        ).await?;
        if row.try_get::<_,i32>("part_count")? > 0 {
            if row.try_get::<_,Option<bool>>("matches")? != Some(true) { return Err(StoreError::InvalidState); }
        } else {
            tx.execute("INSERT INTO discord_notification_parts(notification_id,part_no)
                        SELECT $1, n FROM generate_series(0,$2::int-1) n", &[&hold.id,&count]).await?;
            let changed = tx.execute("UPDATE discord_notifications SET part_count=$2,renderer_version=$3,
                delivery_context=$4,updated_at=clock_timestamp() WHERE id=$1 AND family='result'
                AND status='IN_FLIGHT' AND claim_token=$5 AND claim_expires_at>clock_timestamp()",
                &[&hold.id,&count,&version,&context,&hold.token]).await?;
            if changed != 1 { return Ok(false); }
        }
        tx.commit().await?;
        Ok(true)
    }).await
}

pub(crate) async fn begin(
    db: &mut Client,
    hold: &Claim,
    part: i32,
) -> Result<Option<StartedPart>, StoreError> {
    before(hold.lease_until, async {
        let tx = transaction(db).await?;
        if !owned(&tx,&hold.id,hold.token,false).await? { return Ok(None); }
        if let Some(reason)=cancellation(&tx,&hold.id).await? {
            cancel(&tx,&hold.id,&reason).await?;
            tx.commit().await?;
            return Ok(None);
        }
        let changed = tx.execute(
            "UPDATE discord_notification_parts p SET status='IN_FLIGHT',claim_token=$3,send_started_at=clock_timestamp(),
                   attempt_count=p.attempt_count+1 FROM discord_notifications n
             WHERE n.id=$1 AND n.family='result' AND n.status='IN_FLIGHT' AND n.claim_token=$3 AND n.claim_expires_at>clock_timestamp()
               AND p.notification_id=n.id AND p.part_no=$2 AND p.status='PENDING' AND $2>=0 AND $2<n.part_count
               AND NOT EXISTS (SELECT FROM discord_notification_parts earlier WHERE earlier.notification_id=n.id
                    AND earlier.part_no<$2 AND earlier.status<>'DELIVERED')",
            &[&hold.id,&part,&hold.token],
        ).await?;
        tx.commit().await?;
        Ok((changed==1).then(|| StartedPart { id: hold.id.clone(), token: hold.token, part, lease: hold.lease.subscribe() }))
    }).await
}

pub(crate) async fn complete(
    db: &mut Client,
    started: StartedPart,
    message_id: &str,
) -> Result<bool, StoreError> {
    if message_id.is_empty() || message_id.len() > 200 {
        return Err(StoreError::InvalidState);
    }
    let deadline = *started.lease.borrow();
    before(deadline, async {
        let tx = transaction(db).await?;
        if !owned(&tx,&started.id,started.token,true).await? { return Ok(false); }
        let changed = tx.execute("UPDATE discord_notification_parts SET status='DELIVERED',claim_token=NULL,
            delivered_at=clock_timestamp(),delivered_message_id=$4 WHERE notification_id=$1 AND part_no=$2
              AND status='IN_FLIGHT' AND claim_token=$3",
            &[&started.id,&started.part,&started.token,&message_id]).await?;
        if changed != 1 { return Ok(false); }
        let parent = tx.execute(
            "WITH progress AS MATERIALIZED (SELECT NOT EXISTS(SELECT FROM discord_notification_parts
                 WHERE notification_id=$1 AND status<>'DELIVERED') AS done)
             UPDATE discord_notifications SET
               status=CASE WHEN status='CANCELLED' THEN status WHEN done THEN 'DELIVERED' ELSE status END,
               claim_token=CASE WHEN status<>'CANCELLED' AND NOT done THEN claim_token END,
               claim_expires_at=CASE WHEN status<>'CANCELLED' AND NOT done THEN claim_expires_at END,
               delivered_at=CASE WHEN status<>'CANCELLED' AND done THEN clock_timestamp() ELSE delivered_at END,
               terminal_at=CASE WHEN status<>'CANCELLED' AND done THEN clock_timestamp() ELSE terminal_at END,
               last_error=CASE WHEN status<>'CANCELLED' AND done THEN NULL ELSE last_error END,
               updated_at=clock_timestamp() FROM progress WHERE id=$1 AND family='result'
               AND claim_token=$2 AND claim_expires_at>clock_timestamp()",
             &[&started.id,&started.token],
        ).await?;
        if parent!=1 { return Ok(false); }
        tx.commit().await?;
        Ok(true)
    }).await
}

pub(crate) async fn fail(
    db: &mut Client,
    hold: &Claim,
    code: &str,
    retry_after: Option<Duration>,
) -> Result<bool, StoreError> {
    if !matches!(
        code,
        "discord_unavailable"
            | "discord_rate_limited"
            | "delivery_uncertain"
            | "invalid_payload"
            | "unsupported_renderer"
            | "delivery_failed"
            | "attempt_limit"
    ) {
        return Err(StoreError::InvalidState);
    }
    let retry_ms = retry_after
        .map(|duration| i64::try_from(duration.as_millis()))
        .transpose()
        .map_err(|_error| StoreError::InvalidState)?;
    before(hold.lease_until, async {
        let tx = transaction(db).await?;
        if !owned(&tx,&hold.id,hold.token,true).await? { return Ok(false); }
        tx.execute(
            "UPDATE discord_notification_parts p SET status=CASE WHEN n.status='CANCELLED' THEN 'CANCELLED' ELSE 'PENDING' END,
                 claim_token=NULL FROM discord_notifications n WHERE n.family='result' AND n.id=$1 AND p.notification_id=n.id
                 AND p.status='IN_FLIGHT' AND p.claim_token=$2", &[&hold.id,&hold.token],
        ).await?;
        let changed=tx.execute(
            "UPDATE discord_notifications SET status=CASE WHEN status='CANCELLED' THEN status
                WHEN $4::bigint IS NOT NULL AND attempt_count<max_attempts THEN 'PENDING' ELSE 'FAILED' END,
                last_error=$3,claim_token=NULL,claim_expires_at=NULL,updated_at=clock_timestamp(),
                next_attempt_at=clock_timestamp()+COALESCE($4,0)::double precision*interval '1 millisecond',
                terminal_at=CASE WHEN status='CANCELLED' THEN terminal_at
                    WHEN $4 IS NULL OR attempt_count>=max_attempts THEN clock_timestamp() END
             WHERE id=$1 AND family='result' AND claim_token=$2 AND claim_expires_at>clock_timestamp()",
             &[&hold.id,&hold.token,&code,&retry_ms],
        ).await?;
        if changed!=1 { return Ok(false); }
        tx.commit().await?;
        Ok(true)
    }).await
}

pub(crate) async fn yield_claim(db: &mut Client, hold: &Claim) -> Result<bool, StoreError> {
    before(hold.lease_until, async {
        let tx = transaction(db).await?;
        if !owned(&tx,&hold.id,hold.token,false).await? { return Ok(false); }
        if let Some(reason)=cancellation(&tx,&hold.id).await? {
            cancel(&tx,&hold.id,&reason).await?;
            tx.commit().await?;
            return Ok(false);
        }
        let changed=tx.execute(
            "UPDATE discord_notifications n SET status='PENDING',claim_token=NULL,claim_expires_at=NULL,
             next_attempt_at=clock_timestamp(),updated_at=clock_timestamp(),attempt_count=attempt_count-1
             WHERE n.family='result' AND n.id=$1 AND claim_token=$2 AND claim_expires_at>clock_timestamp()
               AND octet_length(n.payload::text)<=$3 AND attempt_count>0
               AND EXISTS (SELECT FROM discord_notifications w WHERE w.family='result' AND w.kind<>n.kind
                 AND ((w.kind='ocr_completed' AND w.schema_version=2) OR (w.kind='analysis_completed' AND w.schema_version=1))
                 AND w.status='PENDING' AND w.next_attempt_at<=clock_timestamp() AND w.purged_at IS NULL)
               AND NOT EXISTS (SELECT FROM discord_notification_parts WHERE notification_id=$1 AND status='IN_FLIGHT')
               AND EXISTS (SELECT FROM discord_notification_parts WHERE notification_id=$1 AND status='PENDING')
               AND EXISTS (SELECT FROM discord_notification_parts WHERE notification_id=$1 AND status='DELIVERED')",
            &[&hold.id,&hold.token,&CLAIM_BUDGET],
        ).await?;
        tx.commit().await?;
        Ok(changed==1)
    }).await
}
