package momo.api.testing

import java.time.Instant

import cats.effect.IO

import momo.api.domain.ids.*
import momo.api.domain.{
  FourPlayers,
  GameTitle,
  HeldEvent,
  IncidentCounts,
  MapMaster,
  MatchDraftCommon,
  MatchNoInEvent,
  MatchRecord,
  MatchUpdate,
  PlayerResult,
  SeasonMaster
}
import momo.api.repositories.{
  GameTitlesRepository,
  HeldEventsRepository,
  MapMastersRepository,
  SeasonMastersRepository
}
import momo.api.testing.AppErrorAssertions.assertRight

private[api] object MatchFixtures:
  def draftCommon(id: MatchDraftId, owner: AccountId, createdAt: Instant): MatchDraftCommon =
    MatchDraftCommon(
      id = id,
      createdByAccountId = owner,
      createdByMemberId = None,
      heldEventId = None,
      matchNoInEvent = None,
      gameTitleId = None,
      layoutFamily = None,
      seasonMasterId = None,
      ownerMemberId = None,
      mapMasterId = None,
      playedAt = None,
      totalAssetsImageId = None,
      revenueImageId = None,
      incidentLogImageId = None,
      totalAssetsDraftId = None,
      revenueDraftId = None,
      incidentLogDraftId = None,
      sourceImagesRetainedUntil = None,
      sourceImagesDeletedAt = None,
      createdAt = createdAt,
      updatedAt = createdAt,
    )

  def update(record: MatchRecord): MatchUpdate = MatchUpdate(
    MatchRecord.ValidatedInput(
      record.heldEventId,
      record.matchNoInEvent,
      record.gameTitleId,
      record.seasonMasterId,
      record.ownerMemberId,
      record.mapMasterId,
      record.players,
    ),
    record.layoutFamily,
    record.playedAt,
    record.totalAssetsDraftId,
    record.revenueDraftId,
    record.incidentLogDraftId,
    record.analysisRevision,
  )

  val DevMemberValues: List[String] = List("ponta", "akane-mami", "otaka", "eu")
  val DbMemberValues: List[String] =
    List("member_ponta", "member_akane_mami", "member_otaka", "member_eu")

  private val zeroIncidents: IncidentCounts = IncidentCounts.unsafeFromInts(0, 0, 0, 0, 0, 0)

  def allowedMembers(memberValues: List[String]): Set[MemberId] = memberValues
    .map(MemberId.unsafeFromString).toSet

  private def player(memberId: String, playOrder: Int, rank: Int): PlayerResult = PlayerResult
    .unsafeFromInts(
      memberId = MemberId.unsafeFromString(memberId),
      playOrder = playOrder,
      rank = rank,
      totalAssetsManYen = 100,
      revenueManYen = 50,
      incidents = zeroIncidents,
    )

  def playerInput(memberId: String, playOrder: Int, rank: Int): PlayerResult.Input = PlayerResult
    .Input(
      memberId = MemberId.unsafeFromString(memberId),
      playOrder = playOrder,
      rank = rank,
      totalAssetsManYen = 100,
      revenueManYen = 50,
      incidents = IncidentCounts.Input(0, 0, 0, 0, 0, 0),
    )

  def defaultPlayerInputs(memberValues: List[String]): List[PlayerResult.Input] =
    fourMemberValues(memberValues).toList.zipWithIndex.map { (id, index) =>
      playerInput(id, playOrder = index + 1, rank = index + 1)
    }

  def duplicateRankPlayerInputs(memberValues: List[String]): List[PlayerResult.Input] =
    val players = defaultPlayerInputs(memberValues)
    players.updated(1, players(1).copy(rank = 1))

  private def fourPlayers(memberValues: List[String]): FourPlayers =
    val members = fourMemberValues(memberValues)
    FourPlayers(
      player(members(0), 1, 1),
      player(members(1), 2, 2),
      player(members(2), 3, 3),
      player(members(3), 4, 4),
    )

  def seedWorldMasters(
      gameTitles: GameTitlesRepository[IO],
      mapMasters: MapMastersRepository[IO],
      seasonMasters: SeasonMastersRepository[IO],
      titleId: GameTitleId,
      mapId: MapMasterId,
      seasonId: SeasonMasterId,
      createdAt: Instant,
  ): IO[Unit] =
    for
      _ <- gameTitles.createWithNextDisplayOrder(GameTitle(titleId, "World", "world", 1, createdAt))
        .map(assertRight)
      _ <- mapMasters.createWithNextDisplayOrder(MapMaster(mapId, titleId, "East", 1, createdAt))
        .map(assertRight)
      _ <- seasonMasters
        .createWithNextDisplayOrder(SeasonMaster(seasonId, titleId, "Spring", 1, createdAt))
        .map(assertRight)
    yield ()

  def seedWorldPrereqs(
      heldEvents: HeldEventsRepository[IO],
      gameTitles: GameTitlesRepository[IO],
      mapMasters: MapMastersRepository[IO],
      seasonMasters: SeasonMastersRepository[IO],
      heldEventId: HeldEventId,
      titleId: GameTitleId,
      mapId: MapMasterId,
      seasonId: SeasonMasterId,
      createdAt: Instant,
  ): IO[Unit] =
    for
      _ <- heldEvents.create(HeldEvent(heldEventId, createdAt)).map(assertRight)
      _ <-
        seedWorldMasters(gameTitles, mapMasters, seasonMasters, titleId, mapId, seasonId, createdAt)
    yield ()

  def matchRecord(
      id: MatchId,
      heldEventId: HeldEventId,
      matchNoInEvent: Int,
      titleId: GameTitleId,
      seasonId: SeasonMasterId,
      mapId: MapMasterId,
      playedAt: Instant,
      createdAt: Instant,
      memberValues: List[String],
  ): MatchRecord =
    val ownerMemberId = MemberId.unsafeFromString(fourMemberValues(memberValues).head)
    MatchRecord(
      id = id,
      heldEventId = heldEventId,
      matchNoInEvent = MatchNoInEvent.unsafeFromInt(matchNoInEvent),
      gameTitleId = titleId,
      layoutFamily = "world",
      seasonMasterId = seasonId,
      ownerMemberId = ownerMemberId,
      mapMasterId = mapId,
      playedAt = playedAt,
      totalAssetsDraftId = None,
      revenueDraftId = None,
      incidentLogDraftId = None,
      players = fourPlayers(memberValues),
      createdByAccountId = AccountId.unsafeFromString(ownerMemberId.value),
      createdByMemberId = Some(ownerMemberId),
      createdAt = createdAt,
    )

  private def fourMemberValues(memberValues: List[String]): Vector[String] =
    require(memberValues.size == 4, s"expected four member IDs, got ${memberValues.size}")
    memberValues.toVector
