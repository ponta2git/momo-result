-- Keep the typed scope columns: legacy identifiers can contain the key separator.
SELECT a.season_master_id, a.map_master_id, m.name AS map_name, a.item_count,
       a.payload AS aggregate_payload, a.checksum AS aggregate_checksum,
       r.payload AS review_payload, r.checksum AS review_checksum,
       x.payload AS achievement_payload, x.checksum AS achievement_checksum
FROM series_analysis_scope_aggregate_artifacts a
JOIN series_analysis_scope_review_artifacts r USING (artifact_id, scope_key)
LEFT JOIN series_analysis_achievement_artifacts x USING (artifact_id, scope_key)
JOIN game_titles g ON g.legacy_id = $3
LEFT JOIN map_masters m ON m.game_title_id = g.id AND m.legacy_id = a.map_master_id
WHERE a.artifact_id = $1 AND a.scope_key = $2
  AND a.item_count > 0 AND a.item_count % 4 = 0 AND r.item_count = 4
  AND a.encoded_bytes <= $4 AND r.encoded_bytes <= $4
  AND (a.scope_kind <> 'overall' OR x.encoded_bytes <= $4)
