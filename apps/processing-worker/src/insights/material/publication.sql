-- scope_keys is the validated index of non-empty scopes. An empty title retains its
-- overall aggregate/review for ordinary readers, but has no generation targets.
-- A dispatch fence needs only the existence check, not the scope list under its lock.
SELECT a.id, a.game_title_id, a.input_revision, cardinality(a.scope_keys) * 4 AS target_count,
       CASE WHEN $6 THEN a.scope_keys END AS scope_keys
FROM series_analysis_artifact_identities i
JOIN series_analysis_title_states s
  ON (s.current_artifact_id, s.game_title_id) = (i.id, i.game_title_id)
JOIN game_titles g ON g.id = s.game_title_id AND g.legacy_id = i.legacy_game_title_id
JOIN series_analysis_artifacts a ON a.id = i.legacy_id AND a.game_title_id = g.legacy_id
LEFT JOIN series_radar_title_states r ON r.game_title_id = s.game_title_id
LEFT JOIN series_radar_basis_identities b ON b.id = r.desired_basis_id
WHERE i.id = $1 AND g.layout_family = 'momotetsu_2' AND a.status = 'published'
  AND (a.algorithm_version, a.artifact_schema_version, a.validation_contract_id)
    = (s.algorithm_version, s.artifact_schema_version, s.validation_contract_id)
  AND a.algorithm_version = $2 AND a.artifact_schema_version = $3 AND a.validation_contract_id = $4
  AND a.radar_generation = coalesce(r.generation, 0)
  AND a.radar_basis_id IS NOT DISTINCT FROM b.legacy_id
  AND a.match_context_chunk_count BETWEEN 0 AND $5
  AND cardinality(a.scope_keys) <= a.match_context_chunk_count
  AND (cardinality(a.scope_keys) = 0) = (a.match_context_chunk_count = 0)
  AND a.aggregate_chunk_count = greatest(1, cardinality(a.scope_keys))
  AND a.review_chunk_count = a.aggregate_chunk_count
  -- A new estimate always needs the newest inputs. While a batch is running,
  -- a new match alone does not withdraw this published generation. Reconcile
  -- the whole source set only on version skew, after the caller locks the title
  -- (or in a read-only snapshot that never authorizes dispatch).
  AND CASE
    WHEN a.input_revision = s.input_revision THEN true
    WHEN $7 AND a.input_revision < s.input_revision THEN
      (SELECT count(DISTINCT j.input_revision)
         FROM series_analysis_job_requests j
         WHERE j.game_title_id = s.game_title_id AND j.trigger = 'match_mutation'
           AND j.input_revision > a.input_revision AND j.input_revision <= s.input_revision)
        = s.input_revision - a.input_revision
      AND EXISTS (
        SELECT 1
        FROM series_analysis_scope_aggregate_artifacts x
        JOIN matches m ON m.game_title_id = s.game_title_id
        LEFT JOIN series_analysis_match_context_artifacts c
          ON c.artifact_id = x.artifact_id AND c.scope_key = x.scope_key AND c.match_id = m.legacy_id
        WHERE x.artifact_id = a.id AND x.scope_key = 'overall' AND x.item_count > 0 AND x.item_count % 4 = 0
        GROUP BY x.item_count
        HAVING count(*) FILTER (WHERE c.source_match_revision = m.analysis_revision) = x.item_count / 4
           AND count(*) FILTER (WHERE c.match_id IS NULL AND m.analysis_revision = 0) = s.input_revision - a.input_revision
           AND count(*) = x.item_count / 4 + (s.input_revision - a.input_revision)
      )
    ELSE false
  END
