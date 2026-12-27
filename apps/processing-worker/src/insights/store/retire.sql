-- A later publication cannot adopt an already bound operation. A blocked request also
-- must not spring back to life just because its outstanding charge was settled.
WITH invalid AS (
  SELECT r.id, CASE
    WHEN s.current_artifact_id IS DISTINCT FROM r.artifact_id THEN 'publication_changed'
    WHEN NOT a.login_enabled OR (r.operation <> 'ocr' AND a.role NOT IN ('admin','operator'))
      THEN 'permission_revoked'
    WHEN EXISTS (SELECT 1 FROM series_insight_attempts i
                 WHERE i.artifact_id = r.artifact_id AND
                   (i.status='unknown' OR (i.status='settled' AND i.finished_at >= r.created_at)))
      THEN 'unresolved_charge'
  END AS reason
  FROM series_insight_requests r
  LEFT JOIN series_analysis_title_states s USING (game_title_id)
  JOIN momo_login_accounts a ON a.id=r.requested_by
  WHERE r.status='ready'
), stopped AS (
  UPDATE series_insight_requests r
  SET status=CASE WHEN v.reason='unresolved_charge' THEN 'failed' ELSE 'cancelled' END,
      reason_code=v.reason, updated_at=clock_timestamp()
  FROM invalid v WHERE v.id=r.id AND v.reason IS NOT NULL AND r.status='ready'
  RETURNING r.id,r.game_title_id,r.reason_code
)
INSERT INTO series_insight_events(id,game_title_id,request_id,code)
SELECT gen_random_uuid(),game_title_id,id,reason_code FROM stopped;
