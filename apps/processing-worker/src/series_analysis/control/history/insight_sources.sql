-- Keep the same success as the review API for each player and scope. Rank before
-- checking compatibility: a newer decision to hold also supersedes a proposal.
-- The title's configured version remains authoritative during a rolling deployment.
-- Only expired publications outside the protected pointers can be removed.
-- A replacement for one of their readings can be on any publication, including current.
WITH targets AS MATERIALIZED (
  SELECT DISTINCT r.game_title_id, r.scope_key, r.member_id
  FROM expired e
  JOIN series_insight_readings r ON r.artifact_id = e.artifact_id
), latest AS (
  SELECT DISTINCT ON (r.game_title_id, r.scope_key, r.member_id)
    a.id, r.scope_key, s.current_artifact_id
  FROM targets t
  JOIN series_insight_readings r USING (game_title_id, scope_key, member_id)
  JOIN series_insight_attempts origin ON origin.id = r.attempt_id AND origin.status = 'succeeded'
  JOIN series_insight_batches b ON b.id = origin.batch_id
  JOIN series_insight_controls c ON c.game_title_id = r.game_title_id AND c.config_key = b.config_key
  JOIN series_analysis_title_states s ON s.game_title_id = r.game_title_id
  JOIN series_analysis_artifact_identities i ON i.id = r.artifact_id
  JOIN series_analysis_artifacts a ON a.id = i.legacy_id AND a.status = 'published'
  ORDER BY r.game_title_id, r.scope_key, r.member_id,
    (r.artifact_id = s.current_artifact_id) DESC, a.input_revision DESC, a.published_at DESC,
    r.published_at DESC, r.artifact_id DESC
), sources AS MATERIALIZED (
  -- Check each pair of publications just once. Neither payload nor billing data is needed.
  SELECT DISTINCT l.id, active.id AS active_id
  FROM latest l
  JOIN expired e ON e.id = l.id
  JOIN series_analysis_artifact_identities i ON i.id = l.current_artifact_id
  JOIN series_analysis_artifacts active ON active.id = i.legacy_id AND active.status = 'published'
  WHERE l.id <> active.id AND l.scope_key = ANY(active.scope_keys)
)
SELECT a.id
FROM sources s
JOIN series_analysis_artifacts a ON a.id = s.id
JOIN series_analysis_artifacts active ON active.id = s.active_id
JOIN series_analysis_scope_aggregate_artifacts before_all ON before_all.artifact_id = a.id
  AND before_all.scope_key = 'overall'
JOIN series_analysis_scope_aggregate_artifacts after_all ON after_all.artifact_id = active.id
  AND after_all.scope_key = 'overall'
WHERE (a.algorithm_version, a.artifact_schema_version, a.validation_contract_id)
    = (active.algorithm_version, active.artifact_schema_version, active.validation_contract_id)
  -- A failed or withdrawn application advances the job fence without changing the basis.
  AND a.radar_basis_id IS NOT DISTINCT FROM active.radar_basis_id
  AND a.radar_applied_at IS NOT DISTINCT FROM active.radar_applied_at
  AND (a.input_revision < active.input_revision OR (
    a.input_revision = active.input_revision
    AND a.source_input_checksum = active.source_input_checksum
    AND a.root_checksum = active.root_checksum
  ))
  AND after_all.item_count - before_all.item_count = (active.input_revision - a.input_revision) * 4
  AND NOT EXISTS (
    SELECT 1 FROM series_analysis_match_context_artifacts n
    LEFT JOIN series_analysis_match_context_artifacts o
      ON o.artifact_id = a.id AND o.scope_key = n.scope_key AND o.match_id = n.match_id
    WHERE n.artifact_id = active.id AND n.scope_key = 'overall'
      AND n.source_match_revision <> coalesce(o.source_match_revision, 0)
  )
