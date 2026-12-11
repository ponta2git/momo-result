use super::{
    CLAIM_BUDGET, Claim, DeliveryContext, SUPPORTED_SCHEMAS, StartedPart, StoreError, before,
    cancel, cancellation, transaction,
};
use std::time::Duration;
use tokio_postgres::{Client, Transaction};
use uuid::Uuid;

#[derive(Clone, Copy)]
pub(crate) enum Failure {
    Unavailable,
    RateLimited,
    Uncertain,
    InvalidPayload,
    UnsupportedRenderer,
    Rejected,
    AttemptLimit,
}

impl Failure {
    pub(super) const fn as_str(self) -> &'static str {
        match self {
            Self::Unavailable => "discord_unavailable",
            Self::RateLimited => "discord_rate_limited",
            Self::Uncertain => "delivery_uncertain",
            Self::InvalidPayload => "invalid_payload",
            Self::UnsupportedRenderer => "unsupported_renderer",
            Self::Rejected => "delivery_failed",
            Self::AttemptLimit => "attempt_limit",
        }
    }
}

async fn owned(
    tx: &Transaction<'_>,
    id: &str,
    token: Uuid,
    allow_cancelled: bool,
) -> Result<bool, StoreError> {
    let locked = tx
        .query_opt(
            "SELECT id FROM discord_notifications WHERE family = 'result' AND id = $1 FOR UPDATE",
            &[&id],
        )
        .await?;
    if locked.is_none() {
        return Ok(false);
    }
    // The database clock must be read after the lock wait.
    let owner = tx
        .query_one(
            "SELECT EXISTS (
                 SELECT FROM discord_notifications
                 WHERE family = 'result' AND id = $1 AND claim_token = $2
                   AND claim_expires_at > clock_timestamp()
                   AND (status = 'IN_FLIGHT' OR ($3 AND status = 'CANCELLED'))
             )",
            &[&id, &token, &allow_cancelled],
        )
        .await?;
    Ok(owner.try_get(0)?)
}

pub(crate) async fn plan(
    db: &mut Client,
    hold: &Claim,
    count: i32,
    version: i32,
    context: &DeliveryContext,
) -> Result<bool, StoreError> {
    // The renderer has validated this origin for the parts being persisted.
    if !usize::try_from(count)
        .is_ok_and(|n| (1..=momo_notifications::render::STORED_PART_LIMIT).contains(&n))
        || version < 1
        || !momo_notifications::valid_snowflake(&context.channel_id)
    {
        return Err(StoreError::InvalidState);
    }
    let context = serde_json::to_value(context).map_err(|_error| StoreError::InvalidState)?;
    before(hold.lease_until, async {
        let tx = transaction(db).await?;
        if !owned(&tx, &hold.id, hold.token, false).await? {
            return Ok(false);
        }
        let row = tx
            .query_one(
                "SELECT part_count,
                        part_count = $2 AND renderer_version = $3 AND delivery_context = $4 AS matches
                 FROM discord_notifications WHERE family = 'result' AND id = $1",
                &[&hold.id, &count, &version, &context],
            )
            .await?;
        if row.try_get::<_, i32>("part_count")? > 0 {
            if row.try_get::<_, Option<bool>>("matches")? != Some(true) {
                return Err(StoreError::InvalidState);
            }
        } else {
            tx.execute(
                "INSERT INTO discord_notification_parts(notification_id, part_no)
                 SELECT $1, n FROM generate_series(0, $2::int - 1) n",
                &[&hold.id, &count],
            )
            .await?;
            let changed = tx
                .execute(
                    "UPDATE discord_notifications
                     SET part_count = $2, renderer_version = $3, delivery_context = $4,
                         updated_at = clock_timestamp()
                     WHERE id = $1 AND family = 'result' AND status = 'IN_FLIGHT'
                       AND claim_token = $5 AND claim_expires_at > clock_timestamp()",
                    &[&hold.id, &count, &version, &context, &hold.token],
                )
                .await?;
            if changed != 1 {
                return Ok(false);
            }
        }
        tx.commit().await?;
        Ok(true)
    })
    .await
}

pub(crate) async fn begin(
    db: &mut Client,
    hold: &Claim,
    part: i32,
) -> Result<Option<StartedPart>, StoreError> {
    before(hold.lease_until, async {
        let tx = transaction(db).await?;
        if !owned(&tx, &hold.id, hold.token, false).await? {
            return Ok(None);
        }
        if let Some(reason) = cancellation(&tx, &hold.id).await? {
            cancel(&tx, &hold.id, &reason).await?;
            tx.commit().await?;
            return Ok(None);
        }
        let changed = tx
            .execute(
                "UPDATE discord_notification_parts p
                 SET status = 'IN_FLIGHT', claim_token = $3, send_started_at = clock_timestamp(),
                     attempt_count = p.attempt_count + 1
                 FROM discord_notifications n
                 WHERE n.id = $1 AND n.family = 'result' AND n.status = 'IN_FLIGHT'
                   AND n.claim_token = $3 AND n.claim_expires_at > clock_timestamp()
                   AND p.notification_id = n.id AND p.part_no = $2 AND p.status = 'PENDING'
                   AND $2 >= 0 AND $2 < n.part_count
                   AND NOT EXISTS (
                       SELECT FROM discord_notification_parts earlier
                       WHERE earlier.notification_id = n.id AND earlier.part_no < $2
                         AND earlier.status <> 'DELIVERED'
                   )",
                &[&hold.id, &part, &hold.token],
            )
            .await?;
        tx.commit().await?;
        Ok((changed == 1).then(|| StartedPart {
            id: hold.id.clone(),
            token: hold.token,
            part,
            lease_until: hold.lease_until,
        }))
    })
    .await
}

pub(crate) async fn complete(
    db: &mut Client,
    started: StartedPart,
    message_id: &str,
) -> Result<bool, StoreError> {
    if message_id.is_empty() || message_id.len() > 200 {
        return Err(StoreError::InvalidState);
    }
    before(started.lease_until, async {
        let tx = transaction(db).await?;
        if !owned(&tx, &started.id, started.token, true).await? {
            return Ok(false);
        }
        let part = tx
            .execute(
                "UPDATE discord_notification_parts
                 SET status = 'DELIVERED', claim_token = NULL, delivered_at = clock_timestamp(),
                     delivered_message_id = $4
                 WHERE notification_id = $1 AND part_no = $2
                   AND status = 'IN_FLIGHT' AND claim_token = $3",
                &[&started.id, &started.part, &started.token, &message_id],
            )
            .await?;
        if part != 1 {
            return Ok(false);
        }
        let parent = tx
            .execute(include_str!("complete.sql"), &[&started.id, &started.token])
            .await?;
        if parent != 1 {
            return Ok(false);
        }
        tx.commit().await?;
        Ok(true)
    })
    .await
}

pub(crate) async fn fail(
    db: &mut Client,
    hold: &Claim,
    reason: Failure,
    retry_after: Option<Duration>,
) -> Result<bool, StoreError> {
    before(
        hold.lease_until,
        record_failure(db, &hold.id, hold.token, None, reason, retry_after),
    )
    .await
}

pub(crate) async fn fail_started(
    db: &mut Client,
    started: StartedPart,
    reason: Failure,
    retry_after: Option<Duration>,
) -> Result<bool, StoreError> {
    before(
        started.lease_until,
        record_failure(
            db,
            &started.id,
            started.token,
            Some(started.part),
            reason,
            retry_after,
        ),
    )
    .await
}

async fn record_failure(
    db: &mut Client,
    id: &str,
    token: Uuid,
    part: Option<i32>,
    reason: Failure,
    retry_after: Option<Duration>,
) -> Result<bool, StoreError> {
    let retry_ms = retry_after
        .map(|duration| i64::try_from(duration.as_millis()))
        .transpose()
        .map_err(|_error| StoreError::InvalidState)?;
    let tx = transaction(db).await?;
    if !owned(&tx, id, token, part.is_some()).await? {
        return Ok(false);
    }
    if let Some(number) = part {
        let changed = tx
            .execute(
                "UPDATE discord_notification_parts p
                 SET status = CASE WHEN n.status = 'CANCELLED' THEN 'CANCELLED' ELSE 'PENDING' END,
                     claim_token = NULL
                 FROM discord_notifications n
                 WHERE n.family = 'result' AND n.id = $1 AND p.notification_id = n.id
                   AND p.part_no = $3 AND p.status = 'IN_FLIGHT' AND p.claim_token = $2",
                &[&id, &token, &number],
            )
            .await?;
        if changed != 1 {
            return Ok(false);
        }
    }
    let parent = tx
        .execute(
            include_str!("fail.sql"),
            &[&id, &token, &reason.as_str(), &retry_ms],
        )
        .await?;
    if parent != 1 {
        return Ok(false);
    }
    tx.commit().await?;
    Ok(true)
}

/// Return an unstarted or between-parts claim without charging a delivery failure.
pub(crate) async fn defer_unstarted(
    db: &mut Client,
    hold: &Claim,
    delay: Duration,
) -> Result<bool, StoreError> {
    defer(db, hold, delay, false).await
}

pub(crate) async fn yield_claim(db: &mut Client, hold: &Claim) -> Result<bool, StoreError> {
    defer(db, hold, Duration::ZERO, true).await
}

async fn defer(
    db: &mut Client,
    hold: &Claim,
    delay: Duration,
    require_waiting_kind: bool,
) -> Result<bool, StoreError> {
    let delay_ms = i64::try_from(delay.as_nanos().div_ceil(1_000_000))
        .map_err(|_error| StoreError::InvalidState)?;
    before(hold.lease_until, async {
        let tx = transaction(db).await?;
        if !owned(&tx, &hold.id, hold.token, false).await? {
            return Ok(false);
        }
        if let Some(reason) = cancellation(&tx, &hold.id).await? {
            cancel(&tx, &hold.id, &reason).await?;
            tx.commit().await?;
            return Ok(false);
        }
        let changed = tx
            .execute(
                include_str!("defer.sql"),
                &[
                    &hold.id,
                    &hold.token,
                    &delay_ms,
                    &require_waiting_kind,
                    &i32::try_from(CLAIM_BUDGET).map_err(|_error| StoreError::InvalidState)?,
                    &*SUPPORTED_SCHEMAS,
                ],
            )
            .await?;
        tx.commit().await?;
        Ok(changed == 1)
    })
    .await
}
