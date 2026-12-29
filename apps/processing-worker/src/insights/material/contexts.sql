-- Read only facts missing from the attested context. A revised or missing
-- match drops out of this join and fails the publication's row-count check.
SELECT c.match_id, c.source_match_revision::text, c.payload, c.checksum,
       region.legacy_id AS map_master_id, region.name AS map_name,
       jsonb_build_object(
           'season_index', dense_rank() OVER (ORDER BY season.legacy_id),
           'match_no_in_event', m.match_no_in_event,
           'players', extra.players
       ) AS supplement
FROM series_analysis_match_context_artifacts c
JOIN series_analysis_artifact_identities a ON a.legacy_id = c.artifact_id
JOIN matches m ON m.game_title_id = a.game_title_id AND m.legacy_id = c.match_id
              AND m.analysis_revision = c.source_match_revision
JOIN map_masters region ON region.id = m.map_master_id AND region.game_title_id = a.game_title_id
JOIN season_masters season ON season.id = m.season_master_id AND season.game_title_id = a.game_title_id
CROSS JOIN LATERAL (
    SELECT jsonb_agg(to_jsonb(counts)) AS players FROM (
        SELECT member.legacy_id AS member,
               coalesce(sum(i.count) FILTER (WHERE k.key = 'card_station'), 0) AS card,
               coalesce(sum(i.count) FILTER (WHERE k.key = 'plus_station'), 0) AS plus,
               coalesce(sum(i.count) FILTER (WHERE k.key = 'suri_no_ginji'), 0) AS ginji
        FROM match_players p
        JOIN members member ON member.id = p.member_id
        LEFT JOIN match_incidents i ON (i.match_id, i.member_id) = (p.match_id, p.member_id)
        LEFT JOIN incident_masters k ON k.id = i.incident_master_id
        WHERE p.match_id = m.id
        GROUP BY member.legacy_id
    ) counts
) extra
WHERE c.artifact_id = $1 AND c.scope_key = $2 AND c.encoded_bytes <= $3 AND c.item_count = 4
  AND (c.season_master_id IS NULL OR c.season_master_id = season.legacy_id)
  AND (c.map_master_id IS NULL OR c.map_master_id = region.legacy_id)
