package momo.api.adapters.postgres

import cats.syntax.all.*
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.config.SeriesAnalysisReadConfig
import momo.api.contracts.seriesanalysis.SeriesAnalysisArtifactContract
import momo.api.domain.*
import momo.api.domain.ids.{GameTitleId, MapMasterId, MatchId, MemberId, SeasonMasterId}
import momo.api.errors.AppError

private[postgres] object PostgresSeriesAnalysisChunkOps:
  final case class LoadedChunk(
      request: SeriesAnalysisChunkRequest,
      material: ChunkMaterial,
      displayMetadata: Option[DisplayMetadata] = None,
      reviewSupported: Boolean = false,
      readings: Option[PostgresSeriesInsightReadings.Snapshot] = None,
  )

  enum ChunkMaterial:
    case Stored(
        chunk: SeriesAnalysisStoredChunk,
        matchSnapshot: Option[SeriesAnalysisMatchSnapshot]
    )
    case Excluded(
        artifact: SeriesAnalysisArtifactRef,
        matchId: MatchId,
        reason: SeriesAnalysisMatchContextExclusion,
    )

  final case class DisplayMetadata(
      memberNames: Map[String, String],
      scopeName: Option[String],
      mapNames: Map[String, String],
      achievementMetadata: Option[AchievementDisplayMetadata] = None,
      matchNotes: Map[String, String] = Map.empty,
  )

  private final case class MatchIdentityRow(
      gameTitleId: GameTitleId,
      seasonMasterId: SeasonMasterId,
      mapMasterId: MapMasterId,
      analysisRevision: Long,
      ownerMemberId: MemberId,
  )

  private final case class MemberDisplayNameRow(id: String, displayName: String)

  /**
   * Ordinary resources classify the pointer and bounded payload in one statement. The review
   * also needs the independently published readings, so the repository pins a short snapshot
   * across those reads. Neither path holds a connection during decoding.
   */
  def load(
      request: SeriesAnalysisChunkRequest,
      config: SeriesAnalysisReadConfig,
  )(using identities: PostgresIdentities): ConnectionIO[Either[AppError, LoadedChunk]] =
    localStatementTimeout(config) *>
      normalizeRequest(request).flatMap(normalized =>
        normalized.kind match
          case SeriesAnalysisChunkKind.MatchContext => matchContextCio(normalized, config)
          case SeriesAnalysisChunkKind.Review =>
            regularChunkCio(normalized, config).flatMap(_.traverse { loaded =>
              loaded.material match
                case ChunkMaterial.Stored(row, _)
                    if loaded.reviewSupported && row.itemCount.exists(_ > 0) =>
                  PostgresSeriesInsightReadings.load(row, normalized.scope, config)
                    .flatMap {
                      case None => loaded.pure[ConnectionIO]
                      case Some(snapshot) =>
                        // A rename can withdraw a reading without changing the artifact ID.
                        // Fetch these labels in the very same snapshot as the answer.
                        displayMetadata(
                          row.artifact,
                          normalized.scope,
                          snapshot.memberIds,
                          config,
                          Nil
                        )
                          .map(labels =>
                            loaded.copy(readings = Some(snapshot), displayMetadata = Some(labels))
                          )
                    }
                case _ => loaded.pure[ConnectionIO]
            })
          case _ => regularChunkCio(normalized, config)
      )

  private def normalizeRequest(request: SeriesAnalysisChunkRequest)(using
      identities: PostgresIdentities): ConnectionIO[SeriesAnalysisChunkRequest] =
    (
      identities.normalize(Entity.GameTitles, request.gameTitleId.value),
      identities.normalize(Entity.AnalysisArtifacts, request.artifactId),
      PostgresSeriesAnalysisScopeOps.normalize(request.scope),
      identities.normalize(Entity.Members, request.memberId.map(_.value)),
      identities.normalize(Entity.Matches, request.matchId.map(_.value))
    ).mapN((title, artifact, scope, member, matched) =>
      request.copy(
        gameTitleId = GameTitleId.unsafeFromString(title),
        artifactId = artifact,
        scope = scope,
        memberId = member.map(MemberId.unsafeFromString),
        matchId = matched.map(MatchId.unsafeFromString)
      )
    )

  def displayMetadata(
      artifact: SeriesAnalysisArtifactRef,
      scope: SeriesAnalysisScope,
      memberIds: List[String],
      config: SeriesAnalysisReadConfig,
      mapIds: List[String],
  )(using identities: PostgresIdentities): ConnectionIO[DisplayMetadata] =
    val ids = identities.lookupArray(Entity.Members, memberIds)
    val scopeName = PostgresSeriesAnalysisScopeOps.displayNameRow(artifact.gameTitleId, scope)
    for
      _ <- localStatementTimeout(config)
      rows <- PostgresReadBudget.guardedRows[(Option[MemberDisplayNameRow], String)](
        fr"""SELECT scope.fits, ${identities.wireId("m")}, m.display_name, scope.display_name
          FROM ($scopeName) scope LEFT JOIN members m ON m.id = ANY($ids)""",
        math.max(1, memberIds.size),
        "Analysis scope display name"
      )
      maps <- if mapIds.isEmpty then Map.empty[String, String].pure[ConnectionIO]
      else
        val ids = identities.lookupArray(Entity.MapMasters, mapIds)
        PostgresReadBudget.guardedRows[(String, String)](
          fr"""
          SELECT ${PostgresSeriesAnalysisScopeOps.mapNameColumns("mm")} FROM map_masters mm
          WHERE game_title_id = ${identities.lookup(
              Entity.GameTitles,
              artifact.gameTitleId.value
            )} AND id = ANY($ids)
        """,
          PostgresReadBudget.CatalogRows,
          "Analysis map display names"
        ).map(_.toMap)
    yield DisplayMetadata(
      rows.flatMap(_._1).map(row => row.id -> row.displayName).toMap,
      rows.headOption.map(_._2),
      maps
    )

  private def localStatementTimeout(config: SeriesAnalysisReadConfig): ConnectionIO[Unit] =
    val value = s"${config.readTimeout.toMillis}ms"
    sql"SELECT set_config('statement_timeout', $value, true)".query[String].unique.void

  private def regularChunkCio(
      request: SeriesAnalysisChunkRequest,
      config: SeriesAnalysisReadConfig,
  )(using identities: PostgresIdentities): ConnectionIO[Either[AppError, LoadedChunk]] =
    val exists = PostgresSeriesAnalysisScopeOps.valid(request.gameTitleId, request.scope)
    val preloadDisplayMetadata = request.kind == SeriesAnalysisChunkKind.OutlookReference &&
      request.scope == SeriesAnalysisScope.Overall && request.memberId.nonEmpty &&
      (request.projection match
        case SeriesAnalysisChunkProjection.OutlookExamples |
            SeriesAnalysisChunkProjection.OutlookWindow(_) => true
        case SeriesAnalysisChunkProjection.Stored => false)
    val memberExists = if preloadDisplayMetadata then fr"snapshot_member.id IS NOT NULL"
    else if request.kind == SeriesAnalysisChunkKind.OutlookReference then
      fr"EXISTS (SELECT 1 FROM members WHERE id = ${identities.lookup(Entity.Members, request.memberId.map(_.value))})"
    else fr"true"
    val memberColumns = if preloadDisplayMetadata then
      fr"${identities.wireId("snapshot_member")}, snapshot_member.display_name"
    else fr"NULL::text, NULL::text"
    val memberJoin = if preloadDisplayMetadata then
      fr"LEFT JOIN members snapshot_member ON snapshot_member.id = ${identities.lookup(Entity.Members, request.memberId.map(_.value))}"
    else Fragment.empty
    // Rust omits zero-game scopes from the index but still stores the overall resources.
    val overallOutlook =
      (request.kind == SeriesAnalysisChunkKind.OutlookSummary ||
        request.kind == SeriesAnalysisChunkKind.Achievements) &&
        request.scope == SeriesAnalysisScope.Overall
    def emptyOverall(row: SeriesAnalysisStoredChunk): Boolean =
      request.scope == SeriesAnalysisScope.Overall && row.itemCount.contains(0) &&
        (request.kind == SeriesAnalysisChunkKind.Aggregate ||
          request.kind == SeriesAnalysisChunkKind.Review)
    val reviewLayout = if request.kind == SeriesAnalysisChunkKind.Review then
      fr"""(SELECT layout_family FROM game_titles WHERE id = ${identities.lookup(
          Entity.GameTitles,
          request.gameTitleId.value
        )} AND char_length(layout_family) <= ${PostgresReadBudget.KeyCodePoints})"""
    else fr"NULL::text"
    val query = fr"SELECT" ++ exists ++ fr"," ++ memberExists ++
      fr", ${PostgresSeriesAnalysisScopeOps.indexed(request.scope)}," ++
      storedColumns(config) ++ fr"," ++ memberColumns ++ fr"," ++ reviewLayout ++
      readableArtifact(request) ++ chunkJoin(request) ++ memberJoin
    query.query[(
        Boolean,
        Boolean,
        Option[Boolean],
        Option[SeriesAnalysisStoredChunk],
        Option[MemberDisplayNameRow],
        Option[String]
    )].unique.map {
      case (false, _, _, _, _, _) => AppError.AnalysisScopeNotFound().asLeft
      case (_, false, _, _, _, _) =>
        AppError.NotFound("member", request.memberId.fold("")(_.value)).asLeft
      case (_, _, _, None, _, _) => AppError.AnalysisArtifactExpired().asLeft
      case (_, _, None, _, _, _) =>
        AppError.Internal("A published analysis scope resource is missing.").asLeft
      case (_, _, indexed, Some(row), _, _)
          if row.scopeKind.isEmpty &&
            (overallOutlook ||
              (indexed.contains(true) &&
                (request.kind == SeriesAnalysisChunkKind.Aggregate ||
                  request.kind == SeriesAnalysisChunkKind.Review ||
                  request.kind == SeriesAnalysisChunkKind.OutlookSummary ||
                  request.kind == SeriesAnalysisChunkKind.Achievements ||
                  request.kind == SeriesAnalysisChunkKind.OutlookReference))) =>
        AppError.Internal("A published analysis scope resource is missing.").asLeft
      case (_, _, Some(false), Some(row), _, _)
          if row.scopeKind.nonEmpty && !overallOutlook && !emptyOverall(row) =>
        AppError.Internal("The published analysis scope index is inconsistent.").asLeft
      case (_, _, _, Some(row), member, layout) =>
        val metadata = Option.when(preloadDisplayMetadata)(DisplayMetadata(
          member.toList.map(value => value.id -> value.displayName).toMap,
          Some("総合"),
          Map.empty,
        ))
        val supported =
          layout.flatMap(OcrLayoutFamily.fromLegacy).contains(OcrLayoutFamily.Momotetsu2)
        LoadedChunk(request, ChunkMaterial.Stored(row, None), metadata, supported).asRight
    }

  /**
   * Oversized or inconsistent rows keep their metadata but return an empty byte array. Decoding
   * rejects them, and the JDBC driver never allocates a payload larger than the admitted bound.
   */
  private def storedColumns(config: SeriesAnalysisReadConfig): Fragment = fr"""
    a.id, a.game_title_id, a.input_revision, a.algorithm_version,
    a.artifact_schema_version, a.validation_contract_id, a.published_at,
    c.scope_kind,
    CASE WHEN c.encoded_bytes BETWEEN 2 AND ${config.maxEncodedBytes}
          AND c.decoded_bytes = c.encoded_bytes AND c.decoded_bytes <= ${config.maxDecodedBytes}
          AND c.item_count BETWEEN 0 AND ${config.maxItemCount}
          AND c.nesting_depth BETWEEN 1 AND ${config.maxNestingDepth}
         THEN c.payload ELSE ''::bytea END,
    c.encoded_bytes, c.decoded_bytes, c.item_count, c.nesting_depth, c.checksum,
    rb.created_at, a.radar_applied_at
  """

  private def readableArtifact(request: SeriesAnalysisChunkRequest)(using
      identities: PostgresIdentities): Fragment =
    val current = identities.wireReference(Entity.AnalysisArtifacts, fr"s.current_artifact_id")
    val pointer = if request.kind == SeriesAnalysisChunkKind.Review then fr"AND a.id =" ++ current
    else
      fr"AND a.id IN (" ++ current ++ fr"," ++ identities.wireReference(
        Entity.AnalysisArtifacts,
        fr"s.previous_artifact_id"
      ) ++ fr")"
    fr"""
    FROM (VALUES (${identities.lookup(
        Entity.GameTitles,
        request.gameTitleId.value
      )})) requested(game_title_id)
    LEFT JOIN series_analysis_title_states s ON s.game_title_id = requested.game_title_id
    LEFT JOIN series_analysis_artifacts a
      ON a.game_title_id = ${identities.wireReference(Entity.GameTitles, fr"s.game_title_id")}
     AND a.id = ${request.artifactId}
     AND a.status = 'published'
     AND
  """ ++ readableContract ++ pointer ++
      fr"""
     LEFT JOIN series_radar_bases rb ON rb.id = a.radar_basis_id AND rb.game_title_id = a.game_title_id
  """

  private val readableContract: Fragment = fr"""
    a.artifact_schema_version = ${SeriesAnalysisArtifactContract.ArtifactSchemaVersion}
    AND a.validation_contract_id = ${SeriesAnalysisArtifactContract.ValidationContractId}
  """

  private def pairFilter(scope: SeriesAnalysisScope): Fragment =
    PostgresSeriesAnalysisScopeOps.ambiguousPair(scope).fold(Fragment.empty) { (season, map) =>
      fr"AND c.season_master_id = $season AND c.map_master_id = $map"
    }

  private def chunkJoin(request: SeriesAnalysisChunkRequest): Fragment = request.kind match
    case SeriesAnalysisChunkKind.Aggregate =>
      fr"""
        LEFT JOIN series_analysis_scope_aggregate_artifacts c
          ON c.artifact_id = a.id AND c.scope_key = ${request.scope.key}
      """ ++ pairFilter(request.scope)
    case SeriesAnalysisChunkKind.Review =>
      fr"""
        LEFT JOIN series_analysis_scope_review_artifacts c
          ON c.artifact_id = a.id AND c.scope_key = ${request.scope.key}
      """ ++ pairFilter(request.scope)
    case SeriesAnalysisChunkKind.Drilldown =>
      fr"""
        LEFT JOIN series_analysis_drilldown_artifacts c
          ON c.artifact_id = a.id AND c.scope_key = ${request.scope.key}
         AND c.member_id = ${request.memberId.map(_.value)}
         AND c.metric_id = ${request.metric.map(_.id)}
      """ ++ pairFilter(request.scope)
    case SeriesAnalysisChunkKind.MatchContext => fr"""
        LEFT JOIN series_analysis_match_context_artifacts c
          ON c.artifact_id = a.id AND c.scope_key = ${request.scope.key}
         AND c.match_id = ${request.matchId.map(_.value)}
      """
    case SeriesAnalysisChunkKind.OutlookSummary => fr"""
        LEFT JOIN series_analysis_outlook_summary_artifacts c
          ON c.artifact_id = a.id AND c.scope_key = ${request.scope.key}
      """
    case SeriesAnalysisChunkKind.OutlookReference => fr"""
        LEFT JOIN series_analysis_outlook_reference_artifacts c
          ON c.artifact_id = a.id AND c.scope_key = ${request.scope.key}
         AND c.member_id = ${request.memberId.map(_.value)}
      """
    case SeriesAnalysisChunkKind.Achievements => fr"""
        LEFT JOIN series_analysis_achievement_artifacts c
          ON c.artifact_id = a.id AND c.scope_key = ${request.scope.key}
      """

  private def matchContextCio(
      request: SeriesAnalysisChunkRequest,
      config: SeriesAnalysisReadConfig,
  )(using identities: PostgresIdentities): ConnectionIO[Either[AppError, LoadedChunk]] =
    request.matchId match
      case None => AppError.ValidationFailed("matchId is required.").asLeft.pure[ConnectionIO]
      case Some(matchId) =>
        val validScope = PostgresSeriesAnalysisScopeOps.valid(request.gameTitleId, request.scope)
        val query =
          fr"""
        SELECT $validScope, ${identities.wireReference(Entity.GameTitles, fr"m.game_title_id")},
          ${identities.wireReference(Entity.SeasonMasters, fr"m.season_master_id")},
          ${identities.wireReference(Entity.MapMasters, fr"m.map_master_id")}, m.analysis_revision,
          ${identities.wireReference(Entity.Members, fr"m.owner_member_id")},
      """ ++ storedColumns(config) ++ fr", c.source_match_revision" ++
            readableArtifact(request) ++ chunkJoin(request) ++
            fr"LEFT JOIN matches m ON m.id = ${identities.lookup(Entity.Matches, matchId.value)}"
        query.query[(
            Boolean,
            Option[MatchIdentityRow],
            Option[SeriesAnalysisStoredChunk],
            Option[Long]
        )]
          .unique.map {
            case (_, None, _, _) => AppError.NotFound("match", matchId.value).asLeft
            case (false, _, _, _) => AppError.AnalysisScopeNotFound().asLeft
            case (_, _, None, _) => AppError.AnalysisArtifactExpired().asLeft
            case (_, Some(current), Some(row), sourceRevision) =>
              val exclusion =
                if current.gameTitleId != request.gameTitleId then
                  Some(SeriesAnalysisMatchContextExclusion.MatchChangedSinceArtifact)
                else if !request.scope.contains(
                    current.seasonMasterId,
                    current.mapMasterId,
                  )
                then Some(SeriesAnalysisMatchContextExclusion.NotInScope)
                else
                  sourceRevision match
                    case None => Some(SeriesAnalysisMatchContextExclusion.NotInArtifact)
                    case Some(value) if value != current.analysisRevision =>
                      Some(SeriesAnalysisMatchContextExclusion.MatchChangedSinceArtifact)
                    case Some(_) => None
              val material = exclusion.fold[ChunkMaterial](ChunkMaterial.Stored(
                row,
                sourceRevision.map(SeriesAnalysisMatchSnapshot(_, current.ownerMemberId)),
              ))(reason => ChunkMaterial.Excluded(row.artifact, matchId, reason))
              LoadedChunk(request, material).asRight
          }

end PostgresSeriesAnalysisChunkOps
