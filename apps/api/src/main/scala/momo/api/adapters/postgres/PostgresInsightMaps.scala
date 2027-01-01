package momo.api.adapters.postgres

import java.util.UUID

import cats.syntax.all.*
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.domain.ids.MapMasterId

private[postgres] object PostgresInsightMaps:
  // Rust str::trim uses Unicode White_Space. PostgreSQL's default btrim removes only ASCII space.
  private val whitespace = "\t\n\u000b\f\r \u0085\u00a0\u1680" +
    (0x2000 to 0x200a).map(_.toChar).mkString + "\u2028\u2029\u202f\u205f\u3000"

  def region(name: Fragment): Fragment = fr"""
    CASE btrim(CASE WHEN ${PostgresSeriesAnalysisScopeOps.nameFits(
      name
    )} THEN $name END, $whitespace)
      WHEN '東日本' THEN 'east' WHEN '東日本編' THEN 'east'
      WHEN '西日本' THEN 'west' WHEN '西日本編' THEN 'west'
    END
  """

  // A catalog may contain unused maps. Only the confirmed population matters.
  def supportsMatches(title: Fragment): Fragment = fr"""
    NOT EXISTS (
      SELECT 1 FROM map_masters mm
      WHERE mm.game_title_id = $title AND ${region(fr"mm.name")} IS NULL
        AND EXISTS (SELECT 1 FROM matches x WHERE x.game_title_id = mm.game_title_id AND x.map_master_id = mm.id)
    )
  """

  // Every used map has a map scope. Compare the whole key because an ID may contain colons.
  def supportsPublication(title: UUID, keys: Fragment): Fragment = fr"""
    NOT EXISTS (
      SELECT 1 FROM unnest($keys) AS scope(key)
      LEFT JOIN map_masters mm ON mm.game_title_id = $title AND 'map:' || mm.legacy_id = scope.key
      WHERE scope.key LIKE 'map:%' AND ${region(fr"mm.name")} IS NULL
    )
  """

  def invalidateReadings(id: MapMasterId)(using ids: PostgresIdentities): ConnectionIO[Unit] =
    PostgresInsightSchema.available.flatMap {
      case false => ().pure[ConnectionIO]
      case true =>
        // Serialize with the Worker's publication fence. A separate DELETE sees a
        // reading committed during the lock wait in a fresh READ COMMITTED snapshot.
        sql"""
          SELECT s.game_title_id, m.legacy_id, s.current_artifact_id
          FROM series_analysis_title_states s JOIN map_masters m USING (game_title_id)
          JOIN game_titles g ON g.id = s.game_title_id AND g.layout_family = 'momotetsu_2'
          WHERE m.id = ${ids.lookup(Entity.MapMasters, id.value)}
          FOR UPDATE OF s
        """.query[(UUID, String, Option[UUID])].option.flatMap(_.traverse_ {
          (title, mapId, current) =>
            // Use each publication's own map and season-map scopes. Removing a hold
            // must not revive an older proposal, even if the map was new to the season.
            // Match the reader's order separately for each player and generator.
            sql"""
            WITH publications AS NOT MATERIALIZED (
              SELECT r.artifact_id, r.scope_key, r.member_id, r.attempt_id, b.config_key, i.legacy_id,
                ROW(r.artifact_id IS NOT DISTINCT FROM $current, pub.input_revision,
                  pub.published_at, r.published_at, r.artifact_id) AS recency
              FROM series_insight_readings r
              JOIN series_analysis_artifact_identities i ON (i.id,i.game_title_id) = (r.artifact_id,r.game_title_id)
              JOIN series_analysis_artifacts pub ON pub.id = i.legacy_id AND pub.status = 'published'
              JOIN series_insight_attempts a ON a.id = r.attempt_id AND a.status = 'succeeded'
              JOIN series_insight_batches b ON b.id = a.batch_id
              WHERE r.game_title_id = $title
            ), withdrawn AS (
              SELECT DISTINCT ON (p.scope_key, p.member_id, p.config_key)
                p.scope_key, p.member_id, p.config_key, p.recency
              FROM publications p JOIN series_analysis_scope_aggregate_artifacts scope
                ON scope.artifact_id = p.legacy_id
              WHERE scope.map_master_id = $mapId
                AND p.scope_key IN (scope.scope_key, coalesce('season:' || scope.season_master_id, 'overall'))
              ORDER BY p.scope_key, p.member_id, p.config_key, p.recency DESC
            )
            DELETE FROM series_insight_readings r
            USING publications p JOIN withdrawn w USING (scope_key, member_id, config_key)
            WHERE r.game_title_id = $title AND r.attempt_id = p.attempt_id
              AND (r.artifact_id,r.scope_key,r.member_id) = (p.artifact_id,p.scope_key,p.member_id)
              AND p.recency <= w.recency
          """.update.run.void
        })
    }
