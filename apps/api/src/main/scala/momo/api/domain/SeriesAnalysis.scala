package momo.api.domain

import java.time.Instant

import momo.api.domain.ids.{AccountId, GameTitleId, MapMasterId, MatchId, MemberId, SeasonMasterId}

object SeriesAnalysisVocabulary:
  val EnvelopeSchemaVersion = 1
  val JobStatuses: List[String] = List("queued", "running", "succeeded", "failed", "timed_out")
  val TriggersByPriority: List[String] = List(
    "manual",
    "artifact_schema_update",
    "algorithm_update",
    "initial_backfill",
    "match_mutation",
    "achievement_mutation",
  )
  val StoredTriggersByPriority: List[String] = TriggersByPriority.flatMap {
    case trigger @ "manual" => List(trigger, "validation_contract_update")
    case trigger => List(trigger)
  }

  /** Keeps storage-owned rollout detail behind the stable HTTP trigger vocabulary. */
  def wireTrigger(storedTrigger: String): Option[String] = storedTrigger match
    case "validation_contract_update" => Some("artifact_schema_update")
    case value if TriggersByPriority.contains(value) => Some(value)
    case _ => None
  val ArtifactFreshness: List[String] = List("current", "stale", "unavailable")
  val RequestedBy: List[String] = List("administrator", "mixed", "system")
  val ResultDispositions: List[String] = List("none", "published", "reused")
  val RequestDispositions: List[String] = List(
    "coalesced_into_queued_job",
    "created_job",
    "forced_run_reserved",
  )
  val AcceptedCampaignStatuses: List[String] = List("expanding")
  val SafeFailureCodes: List[String] = List(
    "input_contract_invalid",
    "input_revision_violation",
    "calculation_failed",
    "artifact_validation_failed",
    "artifact_too_large",
    "non_deterministic_output",
    "dependency_retry_exhausted",
    "lease_recovery_exhausted",
    "worker_crashed",
    "hard_timeout",
    "resource_exhausted",
    "temporary_storage_exhausted",
    "publication_failed",
  )
end SeriesAnalysisVocabulary

final case class SeriesAnalysisDesiredVersion(
    inputRevision: Long,
    algorithmVersion: String,
    artifactSchemaVersion: Int,
)

final case class SeriesAnalysisArtifactRef(
    artifactId: String,
    gameTitleId: GameTitleId,
    inputRevision: Long,
    algorithmVersion: String,
    artifactSchemaVersion: Int,
    publishedAt: Instant,
    radarBasisCreatedAt: Option[Instant] = None,
    radarBasisAppliedAt: Option[Instant] = None,
) derives CanEqual

final case class SeriesAnalysisCalculation(
    status: String,
    trigger: String,
    requestedAt: Instant,
    startedAt: Option[Instant],
    finishedAt: Option[Instant],
)

final case class SeriesAnalysisStatus(
    gameTitleId: GameTitleId,
    desired: SeriesAnalysisDesiredVersion,
    artifactFreshness: String,
    currentArtifact: Option[SeriesAnalysisArtifactRef],
    calculation: Option[SeriesAnalysisCalculation],
)

object SeriesAnalysisStatus:
  /** Active work wins over pending intent, which in turn wins over terminal history. */
  def project(
      gameTitleId: GameTitleId,
      desired: SeriesAnalysisDesiredVersion,
      artifact: Option[SeriesAnalysisArtifactRef],
      validationContractMatches: Boolean,
      pendingWork: Boolean,
      activeOrLatest: Option[SeriesAnalysisCalculation],
      pending: Option[SeriesAnalysisCalculation],
  ): Option[SeriesAnalysisStatus] =
    val freshness = artifact match
      case None => "unavailable"
      case Some(value)
          if value.inputRevision == desired.inputRevision &&
            value.algorithmVersion == desired.algorithmVersion &&
            value.artifactSchemaVersion == desired.artifactSchemaVersion &&
            validationContractMatches => "current"
      case Some(_) => "stale"
    val selected = activeOrLatest.filter(value =>
      value.status == "running" || value.status == "queued"
    ).orElse(pending).orElse(activeOrLatest)
    val calculation = selected.flatMap(value =>
      SeriesAnalysisVocabulary.wireTrigger(value.trigger).map(trigger =>
        value.copy(trigger = trigger)
      )
    )
    val valid = desired.inputRevision >= 0 && artifact.forall(_.gameTitleId == gameTitleId) &&
      (activeOrLatest.toList ::: pending.toList).forall(value =>
        SeriesAnalysisVocabulary.JobStatuses.contains(value.status) &&
          SeriesAnalysisVocabulary.wireTrigger(value.trigger).nonEmpty
      )
    val recoverable = freshness != "stale" || pendingWork || calculation.exists(value =>
      value.status == "failed" || value.status == "timed_out"
    )
    Option.when(valid && recoverable)(
      SeriesAnalysisStatus(gameTitleId, desired, freshness, artifact, calculation)
    )

enum SeriesAnalysisScope derives CanEqual:
  case Overall
  case Season(id: SeasonMasterId)
  case Map(id: MapMasterId)
  case SeasonMap(seasonId: SeasonMasterId, mapId: MapMasterId)

  def contains(seasonId: SeasonMasterId, mapId: MapMasterId): Boolean = this match
    case Overall => true
    case Season(id) => id == seasonId
    case Map(id) => id == mapId
    case SeasonMap(season, map) => season == seasonId && map == mapId

  def kind: String = this match
    case Overall => "overall"
    case Season(_) => "season"
    case Map(_) => "map"
    case SeasonMap(_, _) => "season_map"

  def seasonMasterId: Option[SeasonMasterId] = this match
    case Season(id) => Some(id)
    case SeasonMap(id, _) => Some(id)
    case Overall | Map(_) => None

  def mapMasterId: Option[MapMasterId] = this match
    case Map(id) => Some(id)
    case SeasonMap(_, id) => Some(id)
    case Overall | Season(_) => None

  def key: String = this match
    case Overall => "overall"
    case Season(id) => s"season:${id.value}"
    case Map(id) => s"map:${id.value}"
    case SeasonMap(seasonId, mapId) => s"season_map:${seasonId.value}:${mapId.value}"

enum SeriesAnalysisDrilldownMetric(val id: String) derives CanEqual:
  case RankAverageHistory extends SeriesAnalysisDrilldownMetric("rank.averageHistory")
  case PlayOrderRankHistory extends SeriesAnalysisDrilldownMetric("playOrder.rankHistory")
  case ExpectedRankGapEvidence extends SeriesAnalysisDrilldownMetric("expectedRankGap.evidence")

object SeriesAnalysisDrilldownMetric:
  def fromId(id: String): Option[SeriesAnalysisDrilldownMetric] = values.find(_.id == id)

  val supportedIds: List[String] = values.map(_.id).toList

final case class SeriesAnalysisSeasonOption(id: SeasonMasterId, displayName: String)
final case class SeriesAnalysisMapOption(id: MapMasterId, displayName: String)
final case class SeriesAnalysisSeasonMapPair(
    seasonMasterId: SeasonMasterId,
    mapMasterId: MapMasterId,
)
final case class SeriesAnalysisTitleOption(
    gameTitleId: GameTitleId,
    displayName: String,
    confirmedMatchCount: Long,
    seasons: List[SeriesAnalysisSeasonOption],
    maps: List[SeriesAnalysisMapOption],
    seasonMapPairs: List[SeriesAnalysisSeasonMapPair],
)
final case class SeriesAnalysisOptions(
    defaultGameTitleId: Option[GameTitleId],
    titles: List[SeriesAnalysisTitleOption],
)

final case class SeriesAnalysisChunk(
    artifact: SeriesAnalysisArtifactRef,
    scope: SeriesAnalysisScope,
    payload: Array[Byte],
)

enum SeriesAnalysisChunkKind derives CanEqual:
  case Aggregate, Review, Drilldown, MatchContext, OutlookSummary, OutlookReference, Achievements

/** A reference is stored once per member; its bounded HTTP reads expose only one use. */
enum SeriesAnalysisChunkProjection derives CanEqual:
  case Stored, OutlookExamples
  case OutlookWindow(windowSize: Int)

enum SeriesAnalysisMatchContextExclusion(val wire: String) derives CanEqual:
  case MatchChangedSinceArtifact
      extends SeriesAnalysisMatchContextExclusion("match_changed_since_artifact")
  case NotInArtifact extends SeriesAnalysisMatchContextExclusion("not_in_artifact")
  case NotInScope extends SeriesAnalysisMatchContextExclusion("not_in_scope")

final case class SeriesAnalysisChunkRequest(
    kind: SeriesAnalysisChunkKind,
    gameTitleId: GameTitleId,
    artifactId: String,
    scope: SeriesAnalysisScope,
    memberId: Option[MemberId] = None,
    metric: Option[SeriesAnalysisDrilldownMetric] = None,
    matchId: Option[MatchId] = None,
    projection: SeriesAnalysisChunkProjection = SeriesAnalysisChunkProjection.Stored,
)

final case class SeriesAnalysisRecalculationAccepted(
    requestId: String,
    acceptedAt: Instant,
    targetCount: Int,
    campaign: Option[SeriesAnalysisAcceptedCampaign],
    target: Option[SeriesAnalysisAcceptedTarget],
)
final case class SeriesAnalysisAcceptedCampaign(campaignId: String, status: String)
final case class SeriesAnalysisAcceptedTarget(
    gameTitleId: GameTitleId,
    jobId: Option[String],
    requestDisposition: String,
)

final case class SeriesAnalysisPendingManualRun(requestCount: Int, oldestRequestedAt: Instant)
final case class SeriesAnalysisCampaignSummary(
    campaignId: String,
    targetCount: Int,
    expandedCount: Int,
    terminalCount: Int,
    failedCount: Int,
    skippedCount: Int,
    acceptedAt: Instant,
)
final case class SeriesAnalysisGlobalExecution(
    runningCount: Int,
    queuedTitleCount: Int,
    oldestQueuedAt: Option[Instant],
    activeCampaignCount: Int,
    latestActiveCampaign: Option[SeriesAnalysisCampaignSummary],
)
final case class SeriesAnalysisRequestAttribution(
    triggers: List[String],
    requestedBy: String,
)

object SeriesAnalysisRequestAttribution:
  def fromStored(
      jobTrigger: String,
      requestTriggers: List[String],
      manualRequestCount: Int,
  ): Option[SeriesAnalysisRequestAttribution] =
    val stored = jobTrigger :: requestTriggers
    val triggers = SeriesAnalysisVocabulary.StoredTriggersByPriority
      .filter(stored.contains).flatMap(SeriesAnalysisVocabulary.wireTrigger).distinct
    val hasManual = manualRequestCount > 0
    val hasSystem = stored.exists(_ != "manual")
    val requestedBy =
      if hasManual && hasSystem then "mixed"
      else if hasManual then "administrator"
      else "system"
    Option.when(stored.forall(SeriesAnalysisVocabulary.wireTrigger(_).nonEmpty))(
      SeriesAnalysisRequestAttribution(triggers, requestedBy)
    )

final case class SeriesAnalysisRequester(accountId: AccountId, displayName: String)
final case class SeriesAnalysisJobSummary(
    jobId: String,
    gameTitleId: GameTitleId,
    gameTitleName: String,
    status: String,
    trigger: String,
    coalescedTriggers: List[String],
    requestedBy: String,
    manualRequestCount: Int,
    requestedAt: Instant,
    startedAt: Option[Instant],
    finishedAt: Option[Instant],
    elapsedMilliseconds: Option[Long],
    inputRevision: Long,
    algorithmVersion: String,
    attemptCount: Int,
    transientRetryCount: Int,
    leaseRecoveryCount: Int,
    queueWaitMilliseconds: Option[Long],
    resultDisposition: String,
    firstManualRequester: Option[SeriesAnalysisRequester],
    safeFailureCode: Option[String],
)
final case class SeriesAnalysisSelectedTitle(
    gameTitleId: GameTitleId,
    gameTitleName: String,
    status: SeriesAnalysisStatus,
    pendingManualRun: Option[SeriesAnalysisPendingManualRun],
)
final case class SeriesAnalysisAdminTitleOption(
    gameTitleId: GameTitleId,
    displayName: String,
    confirmedMatchCount: Long,
)
final case class SeriesAnalysisAdminOverview(
    titleOptions: List[SeriesAnalysisAdminTitleOption],
    selectedTitle: Option[SeriesAnalysisSelectedTitle],
    globalExecution: SeriesAnalysisGlobalExecution,
    recentJobs: List[SeriesAnalysisJobSummary],
)
