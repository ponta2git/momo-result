package momo.api.adapters.postgres

import cats.syntax.all.*
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.domain.SeriesAnalysisScope
import momo.api.domain.ids.{GameTitleId, MapMasterId, SeasonMasterId}

private[postgres] object PostgresSeriesAnalysisScopeOps:
  def normalize(scope: SeriesAnalysisScope)(using
      identities: PostgresIdentities): ConnectionIO[SeriesAnalysisScope] = scope match
    case SeriesAnalysisScope.Overall => scope.pure[ConnectionIO]
    case SeriesAnalysisScope.Season(id) => identities.normalize(Entity.SeasonMasters, id.value)
        .map(value => SeriesAnalysisScope.Season(SeasonMasterId.unsafeFromString(value)))
    case SeriesAnalysisScope.Map(id) => identities.normalize(Entity.MapMasters, id.value)
        .map(value => SeriesAnalysisScope.Map(MapMasterId.unsafeFromString(value)))
    case SeriesAnalysisScope.SeasonMap(season, map) => (
        identities.normalize(Entity.SeasonMasters, season.value),
        identities.normalize(Entity.MapMasters, map.value)
      ).mapN((s, m) =>
        SeriesAnalysisScope.SeasonMap(
          SeasonMasterId.unsafeFromString(s),
          MapMasterId.unsafeFromString(m)
        )
      )

  // The persisted season_map key uses an unescaped colon between two legacy IDs.
  def ambiguousPair(scope: SeriesAnalysisScope): Option[(String, String)] = scope match
    case SeriesAnalysisScope.SeasonMap(season, map)
        if season.value.contains(':') || map.value.contains(':') => Some((season.value, map.value))
    case _ => None

  /**
   * The aggregate identifies the published pair. NULL for an indexed but missing aggregate
   * lets readers distinguish corruption from a valid empty pair sharing the same key.
   */
  def indexed(scope: SeriesAnalysisScope): Fragment =
    val included = fr"${scope.key} = ANY(a.scope_keys)"
    ambiguousPair(scope).fold(included) { (season, map) =>
      fr"""$included AND (
        SELECT pair.season_master_id = $season AND pair.map_master_id = $map
        FROM series_analysis_scope_aggregate_artifacts pair
        WHERE pair.artifact_id = a.id AND pair.scope_key = ${scope.key}
      )"""
    }

  /** Valid identities remain selectable even when their current combination has no matches. */
  def valid(gameTitleId: GameTitleId, scope: SeriesAnalysisScope)(using
      identities: PostgresIdentities): Fragment = scope match
    case SeriesAnalysisScope.Overall =>
      fr"EXISTS(SELECT 1 FROM game_titles WHERE id = ${identities.lookup(Entity.GameTitles, gameTitleId.value)})"
    case SeriesAnalysisScope.Season(id) => fr"""
      EXISTS(SELECT 1 FROM season_masters WHERE game_title_id = ${identities.lookup(
          Entity.GameTitles,
          gameTitleId.value
        )} AND id = ${identities.lookup(Entity.SeasonMasters, id.value)})
    """
    case SeriesAnalysisScope.Map(id) => fr"""
      EXISTS(SELECT 1 FROM map_masters WHERE game_title_id = ${identities.lookup(
          Entity.GameTitles,
          gameTitleId.value
        )} AND id = ${identities.lookup(Entity.MapMasters, id.value)})
    """
    case SeriesAnalysisScope.SeasonMap(season, map) => fr"""
      EXISTS(SELECT 1 FROM season_masters WHERE game_title_id = ${identities.lookup(
          Entity.GameTitles,
          gameTitleId.value
        )} AND id = ${identities.lookup(Entity.SeasonMasters, season.value)})
      AND EXISTS(SELECT 1 FROM map_masters WHERE game_title_id = ${identities.lookup(
          Entity.GameTitles,
          gameTitleId.value
        )} AND id = ${identities.lookup(Entity.MapMasters, map.value)})
    """

  def exists(
      gameTitleId: GameTitleId,
      scope: SeriesAnalysisScope,
  )(using identities: PostgresIdentities): Fragment = scope match
    case SeriesAnalysisScope.Overall =>
      fr"EXISTS(SELECT 1 FROM game_titles WHERE id = ${identities.lookup(Entity.GameTitles, gameTitleId.value)})"
    case SeriesAnalysisScope.Season(seasonId) => fr"""
        EXISTS(
          SELECT 1 FROM matches
          WHERE game_title_id = ${identities.lookup(Entity.GameTitles, gameTitleId.value)}
            AND season_master_id = ${identities.lookup(Entity.SeasonMasters, seasonId.value)}
        )
      """
    case SeriesAnalysisScope.Map(mapId) => fr"""
        EXISTS(
          SELECT 1 FROM matches
          WHERE game_title_id = ${identities.lookup(Entity.GameTitles, gameTitleId.value)}
            AND map_master_id = ${identities.lookup(Entity.MapMasters, mapId.value)}
        )
      """
    case SeriesAnalysisScope.SeasonMap(seasonId, mapId) => fr"""
        EXISTS(
          SELECT 1 FROM matches
          WHERE game_title_id = ${identities.lookup(Entity.GameTitles, gameTitleId.value)}
            AND season_master_id = ${identities.lookup(Entity.SeasonMasters, seasonId.value)}
            AND map_master_id = ${identities.lookup(Entity.MapMasters, mapId.value)}
        )
      """

  // A missing side of a LEFT JOIN is not an oversized master. Keep NULL for scope validation.
  def nameFits(column: Fragment): Fragment =
    fr"COALESCE(char_length($column) <= ${PostgresReadBudget.NameCodePoints}, true)"

  def boundedName(column: Fragment): Fragment =
    fr"left($column, ${PostgresReadBudget.NameCodePoints})"

  def mapNameColumns(alias: String)(using identities: PostgresIdentities): Fragment =
    val name = Fragment.const(s"$alias.name")
    fr"${nameFits(name)}, ${identities.wireId(alias)}, ${boundedName(name)}"

  /** One guarded label for a valid scope, no row for an unknown or foreign master. */
  def displayNameRow(
      gameTitleId: GameTitleId,
      scope: SeriesAnalysisScope,
  )(using identities: PostgresIdentities): Fragment = scope match
    case SeriesAnalysisScope.Overall => fr"SELECT true AS fits, '総合'::text AS display_name"
    case SeriesAnalysisScope.Season(seasonId) => fr"""
        SELECT ${nameFits(fr"name")} AS fits, ${boundedName(fr"name")} AS display_name
        FROM season_masters
         WHERE game_title_id = ${identities.lookup(
          Entity.GameTitles,
          gameTitleId.value
        )} AND id = ${identities.lookup(Entity.SeasonMasters, seasonId.value)}
      """
    case SeriesAnalysisScope.Map(mapId) => fr"""
        SELECT ${nameFits(fr"name")} AS fits, ${boundedName(fr"name")} AS display_name
        FROM map_masters
         WHERE game_title_id = ${identities.lookup(
          Entity.GameTitles,
          gameTitleId.value
        )} AND id = ${identities.lookup(Entity.MapMasters, mapId.value)}
      """
    case SeriesAnalysisScope.SeasonMap(seasonId, mapId) => fr"""
        SELECT ${nameFits(fr"s.name")} AND ${nameFits(fr"m.name")} AS fits,
               ${boundedName(fr"s.name")} || ' / ' || ${boundedName(fr"m.name")} AS display_name
        FROM season_masters s
        JOIN map_masters m ON m.game_title_id = s.game_title_id
        WHERE s.game_title_id = ${identities.lookup(Entity.GameTitles, gameTitleId.value)}
          AND s.id = ${identities.lookup(Entity.SeasonMasters, seasonId.value)}
          AND m.id = ${identities.lookup(Entity.MapMasters, mapId.value)}
      """

end PostgresSeriesAnalysisScopeOps
