package momo.api.adapters.postgres

import cats.syntax.all.*
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.adapters.postgres.PostgresSeriesAnalysisScopeOps.{boundedName, nameFits}
import momo.api.contracts.seriesanalysis.SeriesAnalysisArtifactContract
import momo.api.domain.*
import momo.api.domain.ids.GameTitleId
import momo.api.errors.AppError

private[postgres] object PostgresSeriesAnalysisScopeStatusOps:
  private final case class ScopeRow(
      artifactId: Option[String],
      seasonName: Option[String],
      mapName: Option[String],
      currentHasMatches: Boolean,
      publishedHasMatches: Option[Boolean],
  )

  def read(request: SeriesAnalysisScopeStatusRequest)(using identities: PostgresIdentities)
      : ConnectionIO[Either[AppError, SeriesAnalysisScopeStatus]] =
    (
      identities.normalize(Entity.GameTitles, request.gameTitleId.value),
      identities.normalize(Entity.AnalysisArtifacts, request.artifactId),
      PostgresSeriesAnalysisScopeOps.normalize(request.scope)
    ).tupled.flatMap((title, artifact, scope) =>
      readNormalized(request.copy(
        gameTitleId = GameTitleId.unsafeFromString(title),
        artifactId = artifact,
        scope = scope
      ))
    )

  private def readNormalized(request: SeriesAnalysisScopeStatusRequest)(using
      identities: PostgresIdentities)
      : ConnectionIO[Either[AppError, SeriesAnalysisScopeStatus]] =
    val season = request.scope.seasonMasterId
    val map = request.scope.mapMasterId
    sql"""
      SELECT ${nameFits(fr"sm.name")} AND ${nameFits(fr"mm.name")},
        a.id, ${boundedName(fr"sm.name")}, ${boundedName(fr"mm.name")},
        EXISTS(SELECT 1 FROM matches m WHERE m.game_title_id = gt.id
          AND ($season::text IS NULL OR m.season_master_id = ${identities.lookup(
        Entity.SeasonMasters,
        season.map(_.value)
      )})
          AND ($map::text IS NULL OR m.map_master_id = ${identities.lookup(
        Entity.MapMasters,
        map.map(_.value)
      )})),
        CASE WHEN a.id IS NULL THEN NULL ELSE
          ${PostgresSeriesAnalysisScopeOps.indexed(
        request.scope
      )} AND a.match_context_chunk_count > 0 END
      FROM game_titles gt
      LEFT JOIN series_analysis_title_states s ON s.game_title_id = gt.id
      LEFT JOIN series_analysis_artifacts a ON a.game_title_id = ${identities.wireId("gt")}
        AND a.id = ${request.artifactId} AND a.status = 'published'
        AND a.id IN (${identities.wireReference(
        Entity.AnalysisArtifacts,
        fr"s.current_artifact_id"
      )}, ${identities.wireReference(Entity.AnalysisArtifacts, fr"s.previous_artifact_id")})
        AND a.artifact_schema_version = ${SeriesAnalysisArtifactContract.ArtifactSchemaVersion}
        AND a.validation_contract_id = ${SeriesAnalysisArtifactContract.ValidationContractId}
      LEFT JOIN season_masters sm ON sm.game_title_id = gt.id AND sm.id = ${identities.lookup(
        Entity.SeasonMasters,
        season.map(_.value)
      )}
      LEFT JOIN map_masters mm ON mm.game_title_id = gt.id AND mm.id = ${identities.lookup(
        Entity.MapMasters,
        map.map(_.value)
      )}
      WHERE gt.id = ${identities.lookup(Entity.GameTitles, request.gameTitleId.value)}
    """.query[(Boolean, ScopeRow)].option.flatMap {
      case None =>
        AppError.NotFound("game title", request.gameTitleId.value).asLeft.pure[ConnectionIO]
      case Some((_, row)) if request.artifactId.nonEmpty && row.artifactId.isEmpty =>
        AppError.AnalysisArtifactExpired().asLeft.pure[ConnectionIO]
      case Some((false, _)) =>
        PostgresReadBudget.reject("Analysis scope status", "oversized stored text")
      case Some((true, row)) if row.artifactId.nonEmpty && row.publishedHasMatches.isEmpty =>
        AppError.Internal(
          "A published analysis scope resource is missing."
        ).asLeft.pure[ConnectionIO]
      case Some((true, row)) =>
        val invalid = List(
          Option.when(season.nonEmpty && row.seasonName.isEmpty)("seasonMasterId"),
          Option.when(map.nonEmpty && row.mapName.isEmpty)("mapMasterId"),
        ).flatten
        val state =
          if invalid.nonEmpty then "invalid"
          else if row.publishedHasMatches.contains(true) then "available"
          else if row.currentHasMatches then "awaiting_analysis"
          else "empty"
        SeriesAnalysisScopeStatus(
          request.gameTitleId,
          row.artifactId,
          request.scope,
          state,
          row.seasonName,
          row.mapName,
          invalid,
          row.currentHasMatches,
          row.publishedHasMatches
        ).asRight.pure[ConnectionIO]
    }
