UPDATE discord_notifications
SET status = CASE
        WHEN status = 'CANCELLED' THEN status
        WHEN $4::bigint IS NOT NULL AND attempt_count < max_attempts THEN 'PENDING'
        ELSE 'FAILED'
    END,
    last_error = $3,
    claim_token = NULL,
    claim_expires_at = NULL,
    updated_at = clock_timestamp(),
    next_attempt_at = clock_timestamp() + COALESCE($4, 0)::double precision * interval '1 millisecond',
    terminal_at = CASE
        WHEN status = 'CANCELLED' THEN terminal_at
        WHEN $4 IS NULL OR attempt_count >= max_attempts THEN clock_timestamp()
    END
WHERE id = $1 AND family = 'result' AND claim_token = $2 AND claim_expires_at > clock_timestamp()
  AND NOT EXISTS (
      SELECT FROM discord_notification_parts WHERE notification_id = $1 AND status = 'IN_FLIGHT'
  )
