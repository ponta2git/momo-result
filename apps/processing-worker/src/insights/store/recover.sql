WITH expired AS (
  UPDATE series_insight_attempts
  SET status = CASE WHEN status='leased' THEN 'queued' ELSE 'unknown' END,
      failure_code = CASE WHEN status='sending' THEN 'dispatch_expired' END,
      lease_id = NULL, lease_until = NULL
  WHERE status IN ('leased','sending') AND lease_until <= clock_timestamp()
  RETURNING id, game_title_id, status
)
INSERT INTO series_insight_events(id,game_title_id,attempt_id,code)
SELECT gen_random_uuid(),game_title_id,id,
       CASE WHEN status='queued' THEN 'lease_reclaimed' ELSE 'dispatch_expired' END
FROM expired;

-- The projection may expire. Attempts and their original billing months stay intact.
DELETE FROM series_insight_readings r
WHERE NOT EXISTS (SELECT 1 FROM series_analysis_title_states s
                  WHERE s.game_title_id=r.game_title_id AND
                        r.artifact_id IN (s.current_artifact_id,s.previous_artifact_id));
