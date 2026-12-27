-- The roster and the map's meaning may change independently of the match revision.
-- Use the artifact's typed map id; a legacy id can contain the scope key separator.
SELECT m.id, m.legacy_id, m.display_name, a.map_master_id, p.name AS map_name
FROM series_analysis_scope_aggregate_artifacts a
JOIN series_analysis_outlook_reference_artifacts r
  ON r.artifact_id=a.artifact_id AND r.scope_key='overall'
JOIN members m ON m.legacy_id=r.member_id
JOIN game_titles g ON g.legacy_id=$3
LEFT JOIN map_masters p ON p.game_title_id=g.id AND p.legacy_id=a.map_master_id
WHERE a.artifact_id=$1 AND a.scope_key=$2
ORDER BY m.id LIMIT 5 FOR SHARE OF m
