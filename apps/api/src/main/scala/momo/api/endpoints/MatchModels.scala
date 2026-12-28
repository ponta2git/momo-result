package momo.api.endpoints

import java.time.format.DateTimeFormatter

import io.circe.{Codec, Encoder}
import sttp.tapir.{Schema, Validator}

import momo.api.domain.{
  HeldEvent,
  HeldEventListItem,
  HeldEventScopeSummary,
  MatchListItem,
  MatchListSummary,
  PagedResult
}

final case class PaginationResponse(
    page: Int,
    pageSize: Int,
    totalItems: Int,
    totalPages: Int,
    hasPreviousPage: Boolean,
    hasNextPage: Boolean,
) derives Codec.AsObject

object PaginationResponse:
  def from[A](result: PagedResult[A]): PaginationResponse = PaginationResponse(
    page = result.page.page,
    pageSize = result.page.pageSize,
    totalItems = result.totalItems,
    totalPages = result.totalPages,
    hasPreviousPage = result.hasPreviousPage,
    hasNextPage = result.hasNextPage,
  )

final case class HeldEventScopeResponse(
    gameTitleId: Option[String],
    gameTitleName: Option[String],
    seasonMasterId: Option[String],
    seasonName: Option[String],
) derives Codec.AsObject

object HeldEventScopeResponse:
  def from(summary: HeldEventScopeSummary): HeldEventScopeResponse = HeldEventScopeResponse(
    gameTitleId = summary.scope.gameTitleId.map(_.value),
    gameTitleName = summary.gameTitleName,
    seasonMasterId = summary.scope.seasonMasterId.map(_.value),
    seasonName = summary.seasonName,
  )

final case class HeldEventResponse(
    id: String,
    heldAt: String,
    matchCount: Int,
    draftCount: Int,
    nextMatchNo: Int,
    scopes: List[HeldEventScopeResponse] = Nil,
    publicId: Option[String] = None,
) derives Codec.AsObject

object HeldEventResponse:
  def from(
      e: HeldEvent,
      matchCount: Int,
      draftCount: Int,
      nextMatchNo: Int,
      scopes: List[HeldEventScopeSummary],
  ): HeldEventResponse = HeldEventResponse(
    id = e.id.value,
    heldAt = DateTimeFormatter.ISO_INSTANT.format(e.heldAt),
    matchCount = matchCount,
    draftCount = draftCount,
    nextMatchNo = nextMatchNo,
    scopes = scopes.map(HeldEventScopeResponse.from),
    publicId = e.publicId.map(_.decimalString),
  )

final case class HeldEventListPlayerResultResponse(
    memberId: String,
    averageRank: Double,
    rankCounts: List[Int],
) derives Codec.AsObject

final case class HeldEventNoteMatchResponse(
    matchId: String,
    matchNoInEvent: Int,
    noteBody: String,
    otherMatchCount: Int,
) derives Codec.AsObject

/** List-only projection; `POST /api/held-events` keeps returning `HeldEventResponse`. */
final case class HeldEventListItemResponse(
    id: String,
    heldAt: String,
    matchCount: Int,
    draftCount: Int,
    nextMatchNo: Int,
    scopes: List[HeldEventScopeResponse],
    publicId: Option[String],
    playerResults: List[HeldEventListPlayerResultResponse],
    noteMatch: Option[HeldEventNoteMatchResponse],
) derives Codec.AsObject

object HeldEventListItemResponse:
  def from(item: HeldEventListItem): HeldEventListItemResponse =
    val event = HeldEventResponse.from(
      item.event,
      item.matchCount,
      item.draftCount,
      item.nextMatchNo,
      item.scopes,
    )
    HeldEventListItemResponse(
      id = event.id,
      heldAt = event.heldAt,
      matchCount = event.matchCount,
      draftCount = event.draftCount,
      nextMatchNo = event.nextMatchNo,
      scopes = event.scopes,
      publicId = event.publicId,
      playerResults = item.playerResults.map(result =>
        HeldEventListPlayerResultResponse(
          memberId = result.memberId.value,
          averageRank = result.averageRank.toDouble,
          rankCounts = result.rankCounts,
        )
      ),
      noteMatch = item.noteMatch.map(note =>
        HeldEventNoteMatchResponse(
          matchId = note.matchId.value,
          matchNoInEvent = note.matchNoInEvent,
          noteBody = note.noteBody,
          otherMatchCount = note.otherMatchCount,
        )
      ),
    )

final case class HeldEventListResponse(
    items: List[HeldEventListItemResponse],
    pagination: PaginationResponse,
    totalMatchCount: Int,
    latestHeldEventId: Option[String],
) derives Codec.AsObject

final case class CreateHeldEventRequest(heldAt: String) derives Codec.AsObject

final case class DeleteHeldEventResponse(heldEventId: String, deleted: Boolean)
    derives Codec.AsObject

final case class IncidentCountsRequest(
    destination: Int,
    plusStation: Int,
    minusStation: Int,
    cardStation: Int,
    cardShop: Int,
    suriNoGinji: Int,
) derives Codec.AsObject

object IncidentCountsRequest:
  given Schema[IncidentCountsRequest] = Schema.derived

final case class IncidentCountsResponse(
    destination: Int,
    plusStation: Int,
    minusStation: Int,
    cardStation: Int,
    cardShop: Int,
    suriNoGinji: Int,
) derives Codec.AsObject

object IncidentCountsResponse:
  given Schema[IncidentCountsResponse] = Schema.derived

final case class PlayerResultRequest(
    memberId: String,
    playOrder: Int,
    rank: Int,
    totalAssetsManYen: Int,
    revenueManYen: Int,
    incidents: IncidentCountsRequest,
) derives Codec.AsObject

final case class PlayerResultResponse(
    memberId: String,
    playOrder: Int,
    rank: Int,
    totalAssetsManYen: Int,
    revenueManYen: Int,
    incidents: IncidentCountsResponse,
) derives Codec.AsObject

final case class ConfirmMatchDraftIds(
    totalAssets: Option[String],
    revenue: Option[String],
    incidentLog: Option[String],
) derives Codec.AsObject

final case class ConfirmMatchRequest(
    matchDraftId: Option[String],
    heldEventId: String,
    matchNoInEvent: Int,
    gameTitleId: String,
    seasonMasterId: String,
    ownerMemberId: String,
    mapMasterId: String,
    playedAt: String,
    draftIds: ConfirmMatchDraftIds,
    players: List[PlayerResultRequest],
    noteBody: Option[String] = None,
    achievements: Option[List[AddMatchAchievementRequest]] = None,
    reserveInsight: Option[Boolean] = None,
) derives Codec.AsObject

final case class ConfirmMatchResponse(
    matchId: String,
    heldEventId: String,
    matchNoInEvent: Int,
    createdAt: String,
    insightReservation: Option[String] = None,
)

object ConfirmMatchResponse:
  private val derived = Codec.AsObject.derived[ConfirmMatchResponse]
  given Codec.AsObject[ConfirmMatchResponse] = Codec.AsObject.from(
    derived,
    Encoder.AsObject.instance { response =>
      val fields = derived.encodeObject(response)
      if response.insightReservation.isEmpty then fields.remove("insightReservation") else fields
    },
  )
  given Schema[ConfirmMatchResponse] = Schema.derived[ConfirmMatchResponse]
    .modifyUnsafe[String]("insightReservation", Schema.ModifyCollectionElements)(
      _.validate(Validator.enumeration(List("reserved", "included", "unavailable")))
    )

final case class UpdateMatchRequest(
    heldEventId: String,
    matchNoInEvent: Int,
    gameTitleId: String,
    seasonMasterId: String,
    ownerMemberId: String,
    mapMasterId: String,
    playedAt: String,
    draftIds: ConfirmMatchDraftIds,
    players: List[PlayerResultRequest],
    expectedVersion: Option[String] = None,
    achievements: Option[List[AddMatchAchievementRequest]] = None,
) derives Codec.AsObject

final case class MatchSummaryResponse(
    kind: String,
    id: String,
    matchId: Option[String],
    matchDraftId: Option[String],
    status: String,
    heldEventId: Option[String],
    matchNoInEvent: Option[Int],
    gameTitleId: Option[String],
    seasonMasterId: Option[String],
    mapMasterId: Option[String],
    ownerMemberId: Option[String],
    playedAt: Option[String],
    createdAt: String,
    updatedAt: String,
    ranks: List[MatchRankEntry],
    hasNote: Option[Boolean],
    heldAt: Option[String] = None,
    gameTitleName: Option[String] = None,
    seasonName: Option[String] = None,
    mapName: Option[String] = None,
    publicId: Option[String] = None,
    heldEventPublicId: Option[String] = None,
    noteBody: Option[String] = None,
) derives Codec.AsObject

final case class MatchNoteResponse(
    body: Option[String],
    version: String,
    updatedByDisplayName: Option[String],
    updatedAt: Option[String],
) derives Codec.AsObject

final case class MatchRankEntry(memberId: String, rank: Int, playOrder: Int) derives Codec.AsObject

final case class MatchListResponse(
    items: List[MatchSummaryResponse],
    pagination: MatchListPaginationResponse,
) derives Codec.AsObject

final case class MatchListPaginationResponse(
    page: Int,
    pageSize: Int,
    totalItems: Int,
    totalPages: Int,
    hasPreviousPage: Boolean,
    hasNextPage: Boolean,
    previousCursor: Option[String],
    nextCursor: Option[String],
    lastCursor: Option[String],
) derives Codec.AsObject

final case class MatchListSummaryResponse(
    incompleteCount: Int,
    ocrRunningCount: Int,
    preConfirmCount: Int,
    needsReviewCount: Int,
) derives Codec.AsObject

object MatchListSummaryResponse:
  def from(summary: MatchListSummary): MatchListSummaryResponse = MatchListSummaryResponse(
    incompleteCount = summary.incompleteCount,
    ocrRunningCount = summary.ocrRunningCount,
    preConfirmCount = summary.preConfirmCount,
    needsReviewCount = summary.needsReviewCount,
  )

final case class MatchDetailResponse(
    matchId: String,
    heldEventId: String,
    matchNoInEvent: Int,
    gameTitleId: String,
    layoutFamily: String,
    seasonMasterId: String,
    ownerMemberId: String,
    mapMasterId: String,
    playedAt: String,
    totalAssetsDraftId: Option[String],
    revenueDraftId: Option[String],
    incidentLogDraftId: Option[String],
    players: List[PlayerResultResponse],
    createdByAccountId: String,
    createdByMemberId: Option[String],
    createdAt: String,
    note: MatchNoteResponse,
    navigation: MatchNavigationResponse,
    heldAt: Option[String] = None,
    gameTitleName: Option[String] = None,
    seasonName: Option[String] = None,
    mapName: Option[String] = None,
    publicId: Option[String] = None,
    heldEventPublicId: Option[String] = None,
    version: String = "0",
) derives Codec.AsObject

final case class AdjacentMatchResponse(
    matchId: String,
    heldEventId: String,
    playedAt: String,
    heldAt: String,
    matchNoInEvent: Int,
    publicId: Option[String] = None,
    heldEventPublicId: Option[String] = None,
) derives Codec.AsObject

object AdjacentMatchResponse:
  def from(record: momo.api.domain.AdjacentMatch): AdjacentMatchResponse = AdjacentMatchResponse(
    record.matchId.value,
    record.heldEventId.value,
    DateTimeFormatter.ISO_INSTANT.format(record.playedAt),
    DateTimeFormatter.ISO_INSTANT.format(record.heldAt),
    record.matchNoInEvent.value,
    record.publicId.map(_.decimalString),
    record.heldEventPublicId.map(_.decimalString),
  )

final case class MatchNavigationResponse(
    previous: Option[AdjacentMatchResponse],
    next: Option[AdjacentMatchResponse],
) derives Codec.AsObject

final case class UpdateMatchResponse(
    matchId: String,
    heldEventId: String,
    matchNoInEvent: Int,
) derives Codec.AsObject

final case class ReplaceMatchNoteRequest(body: Option[String], expectedVersion: String)
    derives Codec.AsObject

final case class ReplaceMatchNoteResponse(matchId: String, version: String)
    derives Codec.AsObject

object MatchSummaryResponse:
  def from(item: MatchListItem): MatchSummaryResponse = MatchSummaryResponse(
    kind = item.kind.wire,
    id = item.id,
    matchId = item.matchId.map(_.value),
    matchDraftId = item.matchDraftId.map(_.value),
    status = item.status,
    heldEventId = item.heldEventId.map(_.value),
    matchNoInEvent = item.matchNoInEvent.map(_.value),
    gameTitleId = item.gameTitleId.map(_.value),
    seasonMasterId = item.seasonMasterId.map(_.value),
    mapMasterId = item.mapMasterId.map(_.value),
    ownerMemberId = item.ownerMemberId.map(_.value),
    playedAt = item.playedAt.map(DateTimeFormatter.ISO_INSTANT.format),
    createdAt = DateTimeFormatter.ISO_INSTANT.format(item.createdAt),
    updatedAt = DateTimeFormatter.ISO_INSTANT.format(item.updatedAt),
    ranks = item.ranks.map(p =>
      MatchRankEntry(
        memberId = p.memberId.value,
        rank = p.rank.value,
        playOrder = p.playOrder.value,
      )
    ),
    hasNote = item.hasNote,
    heldAt = item.heldAt.map(DateTimeFormatter.ISO_INSTANT.format),
    gameTitleName = item.labels.gameTitleName,
    seasonName = item.labels.seasonName,
    mapName = item.labels.mapName,
    publicId = item.publicId.map(_.decimalString),
    heldEventPublicId = item.heldEventPublicId.map(_.decimalString),
    noteBody = item.noteBody,
  )

object MatchDetailResponse:
  import momo.api.domain.MatchDetail
  def from(detail: MatchDetail): MatchDetailResponse =
    val r = detail.record
    MatchDetailResponse(
      matchId = r.id.value,
      heldEventId = r.heldEventId.value,
      matchNoInEvent = r.matchNoInEvent.value,
      gameTitleId = r.gameTitleId.value,
      layoutFamily = r.layoutFamily,
      seasonMasterId = r.seasonMasterId.value,
      ownerMemberId = r.ownerMemberId.value,
      mapMasterId = r.mapMasterId.value,
      playedAt = DateTimeFormatter.ISO_INSTANT.format(r.playedAt),
      totalAssetsDraftId = r.totalAssetsDraftId.map(_.value),
      revenueDraftId = r.revenueDraftId.map(_.value),
      incidentLogDraftId = r.incidentLogDraftId.map(_.value),
      players = r.players.byPlayOrder.map(p =>
        PlayerResultResponse(
          memberId = p.memberId.value,
          playOrder = p.playOrder.value,
          rank = p.rank.value,
          totalAssetsManYen = p.totalAssetsManYen.value,
          revenueManYen = p.revenueManYen.value,
          incidents = IncidentCountsResponse(
            destination = p.incidents.destination.value,
            plusStation = p.incidents.plusStation.value,
            minusStation = p.incidents.minusStation.value,
            cardStation = p.incidents.cardStation.value,
            cardShop = p.incidents.cardShop.value,
            suriNoGinji = p.incidents.suriNoGinji.value,
          ),
        )
      ),
      createdByAccountId = r.createdByAccountId.value,
      createdByMemberId = r.createdByMemberId.map(_.value),
      createdAt = DateTimeFormatter.ISO_INSTANT.format(r.createdAt),
      navigation = MatchNavigationResponse(
        detail.navigation.previous.map(AdjacentMatchResponse.from),
        detail.navigation.next.map(AdjacentMatchResponse.from),
      ),
      heldAt = detail.heldAt.map(DateTimeFormatter.ISO_INSTANT.format),
      gameTitleName = detail.labels.gameTitleName,
      seasonName = detail.labels.seasonName,
      mapName = detail.labels.mapName,
      version = r.analysisRevision.toString,
      publicId = detail.publicId.map(_.decimalString),
      heldEventPublicId = detail.heldEventPublicId.map(_.decimalString),
      note = MatchNoteResponse(
        body = r.note.body.map(_.value),
        version = r.note.version.value.toString,
        updatedByDisplayName = detail.noteUpdatedByDisplayName,
        updatedAt = r.note.updatedAt.map(DateTimeFormatter.ISO_INSTANT.format),
      ),
    )

final case class DeleteMatchResponse(matchId: String, deleted: Boolean) derives Codec.AsObject

final case class OcrDraftListResponse(items: List[OcrDraftResponse]) derives Codec.AsObject

final case class MatchIdentityResponse(
    matchId: String,
    matchNoInEvent: Int,
    playedAt: String,
    gameTitleName: Option[String],
    seasonName: Option[String],
    publicId: Option[String] = None,
    gameTitleId: String,
    mapMasterId: String,
    version: String,
) derives Codec.AsObject

object MatchIdentityResponse:
  def from(identity: momo.api.domain.MatchIdentity): MatchIdentityResponse = MatchIdentityResponse(
    identity.id.value,
    identity.matchNoInEvent.value,
    DateTimeFormatter.ISO_INSTANT.format(identity.playedAt),
    identity.gameTitleName,
    identity.seasonName,
    identity.publicId.map(_.decimalString),
    identity.gameTitleId.value,
    identity.mapMasterId.value,
    identity.analysisRevision.toString,
  )
