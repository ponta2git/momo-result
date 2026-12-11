use super::{COMPATIBILITY_BYTES, StoreError, cancel, cancellation, transaction};
use serde::Deserialize;
use sha2::{Digest as _, Sha256};
use tokio_postgres::{Client, Transaction};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Receipt {
    Accepted,
    Duplicate,
    Cancelled,
    Conflict,
    Invalid,
    Unsupported,
    TooLarge,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Identity {
    notification_id: String,
    kind: String,
    source_job_id: String,
    schema_version: i32,
}

/// PostgreSQL supplies JSONB key ordering, whitespace and exact decimal expansion. Only
/// numeric scale is insignificant; in particular a decimal-looking string is never rewritten.
fn content_hash(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut digest = Sha256::new();
    let mut start = 0;
    let mut index = 0;
    while let Some(&ch) = bytes.get(index) {
        match ch {
            b'"' => index = after_string(bytes, index),
            b'.' => {
                let point = index;
                index += 1;
                while bytes.get(index).is_some_and(u8::is_ascii_digit) {
                    index += 1;
                }
                let mut end = index;
                while end > point + 1 && bytes.get(end - 1) == Some(&b'0') {
                    end -= 1;
                }
                if end == point + 1 {
                    end = point;
                }
                if end < index {
                    digest.update(bytes.get(start..end).unwrap_or_default());
                    start = index;
                }
            }
            _ => index += 1,
        }
    }
    digest.update(bytes.get(start..).unwrap_or_default());
    hex::encode(digest.finalize())
}

fn after_string(bytes: &[u8], opening: usize) -> usize {
    let mut i = opening + 1;
    while let Some(&ch) = bytes.get(i) {
        i += 1;
        if ch == b'"' {
            break;
        }
        if ch == b'\\' {
            i += 1;
        }
    }
    i
}

/// Bound exponent expansion before the server constructs its lossless JSONB text. This
/// counts even overwritten duplicate keys, so a tiny input cannot cause unbounded PG work.
fn numeric_budget(raw: &[u8], limit: i32) -> bool {
    let budget = i64::from(limit);
    let mut total: i64 = 0;
    let mut index = 0;
    while let Some(&ch) = raw.get(index) {
        if ch == b'"' {
            index = after_string(raw, index);
            continue;
        }
        if ch != b'-' && !ch.is_ascii_digit() {
            index += 1;
            continue;
        }
        let negative = ch == b'-';
        index += usize::from(negative);
        let mut digits = 0_i64;
        let mut first = None;
        while let Some(&d) = raw.get(index).filter(|d| d.is_ascii_digit()) {
            if d != b'0' {
                first.get_or_insert(digits);
            }
            index += 1;
            digits += 1;
        }
        let integers = digits;
        if raw.get(index) == Some(&b'.') {
            index += 1;
            while let Some(&d) = raw.get(index).filter(|d| d.is_ascii_digit()) {
                if d != b'0' {
                    first.get_or_insert(digits);
                }
                index += 1;
                digits += 1;
            }
        }
        let mut exponent = 0_i64;
        if matches!(raw.get(index), Some(b'e' | b'E')) {
            index += 1;
            let sign = raw.get(index) == Some(&b'-');
            if matches!(raw.get(index), Some(b'-' | b'+')) {
                index += 1;
            }
            while let Some(&d) = raw.get(index).filter(|d| d.is_ascii_digit()) {
                exponent = (10 * exponent + i64::from(d - b'0'))
                    .min(2 * i64::from(COMPATIBILITY_BYTES) + 1);
                index += 1;
            }
            if sign {
                exponent = -exponent;
            }
        }
        let scale = (digits - integers - exponent).max(0);
        total += first.map_or(1, |first| (integers + exponent - first).max(1))
            + scale
            + i64::from(scale > 0)
            + i64::from(negative && first.is_some());
        if total > budget {
            return false;
        }
    }
    true
}

pub(crate) async fn receive(
    db: &mut Client,
    raw: &[u8],
    admissible: bool,
) -> Result<Receipt, StoreError> {
    if raw.len() > 512 * 1024 {
        return Ok(Receipt::TooLarge);
    }
    let Ok(text) = std::str::from_utf8(raw) else {
        return Ok(Receipt::Invalid);
    };
    let Ok(identity) = serde_json::from_str::<Identity>(text) else {
        return Ok(Receipt::Invalid);
    };
    let kind_limit = match (identity.kind.as_str(), identity.schema_version) {
        ("ocr_completed", 2) => 16 * 1024,
        ("analysis_completed", 1) => 256 * 1024,
        _ => return Ok(Receipt::Unsupported),
    };
    let source = identity.source_job_id.as_bytes();
    if !source.first().is_some_and(u8::is_ascii_alphanumeric)
        || source.len() > 200
        || !source
            .iter()
            .all(|ch| ch.is_ascii_alphanumeric() || b"._:-".contains(ch))
        || identity.notification_id.len() > 512
    {
        return Ok(Receipt::Invalid);
    }
    let tx = transaction(db).await?;
    let existing = tx
        .query_opt(
            "SELECT n.id,n.family,n.payload_hash FROM discord_notifications n
         LEFT JOIN discord_notification_results r ON r.notification_id=n.id
         WHERE n.id=$1 OR (r.kind=$2 AND r.source_job_id=$3) ORDER BY n.id LIMIT 1",
            &[
                &identity.notification_id,
                &identity.kind,
                &identity.source_job_id,
            ],
        )
        .await?;
    if existing.is_none()
        && (!admissible
            || identity.notification_id
                != format!("result:{}:{}", identity.kind, identity.source_job_id))
    {
        return Ok(Receipt::Invalid);
    }
    let limit = if existing.is_some() {
        COMPATIBILITY_BYTES
    } else {
        kind_limit
    };
    if !numeric_budget(raw, limit) {
        return Ok(Receipt::TooLarge);
    }
    let normalized = tx
        .query_one(
            "WITH normalized AS MATERIALIZED (SELECT $1::text::jsonb::text AS body)
         SELECT CASE WHEN octet_length(body)<=$2 THEN body END FROM normalized",
            &[&text, &limit],
        )
        .await;
    let row = match normalized {
        Ok(row) => row,
        Err(error) if input_error(&error) => return Ok(Receipt::Invalid),
        Err(error) => return Err(error.into()),
    };
    let Some(body) = row.try_get::<_, Option<String>>(0)? else {
        return Ok(Receipt::TooLarge);
    };
    let hash = content_hash(&body);
    if let Some(retained) = existing {
        let same = retained.try_get::<_, &str>(0)? == identity.notification_id
            && retained.try_get::<_, &str>(1)? == "result"
            && retained.try_get::<_, &str>(2)? == hash;
        return Ok(if same {
            Receipt::Duplicate
        } else {
            Receipt::Conflict
        });
    }
    let outcome = match insert(&tx, &identity, &body, &hash).await {
        Ok(true) => {
            if let Some(reason) = cancellation(&tx, &identity.notification_id).await? {
                cancel(&tx, &identity.notification_id, &reason).await?;
                Receipt::Cancelled
            } else {
                Receipt::Accepted
            }
        }
        Ok(false) => return Ok(Receipt::Invalid),
        Err(error) if input_error(&error) => return Ok(Receipt::Invalid),
        Err(error) => return Err(error.into()),
    };
    tx.commit().await?;
    Ok(outcome)
}

fn input_error(error: &tokio_postgres::Error) -> bool {
    error
        .code()
        .is_some_and(|code| code.code().starts_with("22"))
}

async fn insert(
    tx: &Transaction<'_>,
    identity: &Identity,
    body: &str,
    hash: &str,
) -> Result<bool, tokio_postgres::Error> {
    let id = &identity.notification_id;
    let inserted = tx.execute(
        "WITH item AS (SELECT $5::text::jsonb AS p)
         INSERT INTO discord_notifications(id,family,kind,dedupe_key,payload,payload_hash,schema_version)
         SELECT $1,'result',$2,$1,p,$3,$4 FROM item
         WHERE p->>'settingsGeneration' ~ '^(0|[1-9][0-9]{0,18})$'
           AND p->>'occurredAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$'
           AND (CASE WHEN $2='ocr_completed' THEN
                  p->>'sourceJobId' = 'submission:' || (p#>>'{data,submissionId}') AND
                  p#>>'{data,submissionId}' = (p#>>'{data,submissionId}')::uuid::text AND
                  p#>>'{data,matchDraftId}' ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$'
                ELSE jsonb_typeof(p#>'{data,matches}')='array' END)",
        &[id,&identity.kind,&hash,&identity.schema_version,&body],
    ).await?;
    if inserted != 1 {
        return Ok(false);
    }
    tx.execute(
        "INSERT INTO discord_notification_results(notification_id,kind,source_job_id,occurred_at,settings_generation)
         SELECT id,kind,$2,(payload->>'occurredAt')::timestamptz,(payload->>'settingsGeneration')::bigint
         FROM discord_notifications WHERE id=$1 AND family='result'", &[id,&identity.source_job_id],
    ).await?;
    if identity.kind == "ocr_completed" {
        tx.execute("INSERT INTO discord_notification_targets(notification_id,target_kind,target_id)
                    SELECT id,'match_draft',payload#>>'{data,matchDraftId}' FROM discord_notifications WHERE family='result' AND id=$1", &[id]).await?;
    } else {
        tx.execute("INSERT INTO discord_notification_targets(notification_id,target_kind,target_id)
                    SELECT n.id,'match',m->>'matchId' FROM discord_notifications n,
                    LATERAL jsonb_array_elements(n.payload#>'{data,matches}') m WHERE n.family='result' AND n.id=$1", &[id]).await?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_decimal_hash_leaves_strings_and_integer_precision_unchanged() {
        let a = r#"{"x": [9007199254740993.00, 1.0, "text.\"0.0", 1.0020]}"#;
        let b = r#"{"x": [9007199254740993, 1, "text.\"0.0", 1.002]}"#;
        assert_eq!(content_hash(a), hex::encode(Sha256::digest(b.as_bytes())));
        assert_ne!(content_hash(a), content_hash(&a.replace("993", "992")));
        assert!(numeric_budget(b"[1.2e3]", 4));
        assert!(!numeric_budget(b"[1.2e3]", 3));
        assert!(!numeric_budget(b"[0e-99999999999999999]", 100));
        assert!(numeric_budget(br#"["1e99999999999999999"]"#, 1));
    }
}
