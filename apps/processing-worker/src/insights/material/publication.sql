-- scope_keys is the validated index of non-empty scopes. An empty title retains its
-- overall aggregate/review for ordinary readers, but has no generation targets.
-- A dispatch fence needs only the existence check, not the scope list under its lock.
SELECT a.id, a.game_title_id, a.input_revision, CASE WHEN $6 THEN a.scope_keys END AS scope_keys
FROM series_analysis_artifact_identities i
JOIN series_analysis_title_states s
  ON (s.current_artifact_id, s.game_title_id) = (i.id, i.game_title_id)
JOIN game_titles g ON g.id = s.game_title_id AND g.legacy_id = i.legacy_game_title_id
JOIN series_analysis_artifacts a ON a.id = i.legacy_id AND a.game_title_id = g.legacy_id
LEFT JOIN series_radar_title_states r ON r.game_title_id = s.game_title_id
LEFT JOIN series_radar_basis_identities b ON b.id = r.desired_basis_id
WHERE i.id = $1 AND g.layout_family = 'momotetsu_2' AND a.status = 'published'
  AND (a.input_revision, a.algorithm_version, a.artifact_schema_version, a.validation_contract_id)
    = (s.input_revision, s.algorithm_version, s.artifact_schema_version, s.validation_contract_id)
  AND a.algorithm_version = $2 AND a.artifact_schema_version = $3 AND a.validation_contract_id = $4
  AND a.radar_generation = coalesce(r.generation, 0)
  AND a.radar_basis_id IS NOT DISTINCT FROM b.legacy_id
  AND a.match_context_chunk_count BETWEEN 0 AND $5
  AND cardinality(a.scope_keys) <= a.match_context_chunk_count
  AND (cardinality(a.scope_keys) = 0) = (a.match_context_chunk_count = 0)
  AND a.aggregate_chunk_count = greatest(1, cardinality(a.scope_keys))
  AND a.review_chunk_count = a.aggregate_chunk_count
