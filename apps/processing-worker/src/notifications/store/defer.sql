UPDATE discord_notifications n
SET status = 'PENDING',
    claim_token = NULL,
    claim_expires_at = NULL,
    next_attempt_at = clock_timestamp() + $3::bigint::double precision * interval '1 millisecond',
    updated_at = clock_timestamp(),
    attempt_count = attempt_count - 1
WHERE n.family = 'result' AND n.id = $1 AND n.status = 'IN_FLIGHT'
  AND n.claim_token = $2 AND n.claim_expires_at > clock_timestamp() AND n.attempt_count > 0
  AND NOT EXISTS (
      SELECT FROM discord_notification_parts WHERE notification_id = n.id AND status = 'IN_FLIGHT'
  )
  AND (n.part_count = 0 OR EXISTS (
      SELECT FROM discord_notification_parts WHERE notification_id = n.id AND status = 'PENDING'
  ))
  AND (NOT $4 OR (
      octet_length(n.payload::text) <= $5
      AND EXISTS (
          SELECT FROM discord_notification_parts WHERE notification_id = n.id AND status = 'DELIVERED'
      )
      AND EXISTS (
          SELECT FROM discord_notifications waiting
          WHERE waiting.family = 'result' AND waiting.kind <> n.kind
            AND ((waiting.kind = 'ocr_completed' AND waiting.schema_version = 2)
              OR (waiting.kind = 'analysis_completed' AND waiting.schema_version = 1))
            AND waiting.status = 'PENDING' AND waiting.next_attempt_at <= clock_timestamp()
            AND waiting.purged_at IS NULL
      )
  ))
