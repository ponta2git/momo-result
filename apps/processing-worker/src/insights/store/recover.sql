WITH expired AS (
  UPDATE series_insight_attempts
  SET status = CASE WHEN status='leased' THEN 'queued' ELSE 'unknown' END,
      failure_code = CASE WHEN status='sending' THEN 'dispatch_expired' END,
      lease_id = NULL, lease_until = NULL
  WHERE status IN ('leased','sending') AND lease_until <= clock_timestamp()
  RETURNING id, game_title_id, batch_id, status
), recorded AS (
  INSERT INTO series_insight_events(id,game_title_id,attempt_id,code)
  SELECT gen_random_uuid(),game_title_id,id,
         CASE WHEN status='queued' THEN 'lease_reclaimed' ELSE 'dispatch_expired' END
  FROM expired
)
-- The ledger permits at most one sending attempt across all versions.
SELECT batch_id FROM expired WHERE status='unknown'
