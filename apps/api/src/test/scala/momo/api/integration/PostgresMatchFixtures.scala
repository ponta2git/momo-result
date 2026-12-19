package momo.api.integration

import java.time.Instant

import cats.effect.IO

import momo.api.adapters.postgres.*
import momo.api.domain.*
import momo.api.domain.ids.*
import momo.api.repositories.MatchConfirmationResult
import momo.api.testing.AppErrorAssertions.assertRight
import momo.api.testing.MatchFixtures

/** The match and event readers consume the same persisted records as the write suite. */
abstract class PostgresMatchFixtures extends IntegrationSuite:
  protected val gameTitleId = GameTitleId.unsafeFromString("title_world")
  protected val mapMasterId = MapMasterId.unsafeFromString("map_east")
  protected val seasonMasterId = SeasonMasterId.unsafeFromString("season_2024_spring")
  protected val heldEventId = HeldEventId.unsafeFromString("held_2026_04_30")
  protected val baseTime = Instant.parse("2026-04-30T00:00:00Z")

  protected def gameTitles = PostgresGameTitlesRepository[IO](transactor)
  protected def mapMasters = PostgresMapMastersRepository[IO](transactor)
  protected def seasonMasters = PostgresSeasonMastersRepository[IO](transactor)
  protected def heldEvents = PostgresHeldEventsRepository[IO](transactor)
  protected def confirmations = PostgresMatchConfirmationRepository[IO](transactor)

  protected def seedMasters: IO[Unit] =
    for
      _ <- gameTitles.createWithNextDisplayOrder(
        GameTitle(gameTitleId, "桃太郎電鉄ワールド", "world", 1, baseTime)
      ).map(assertRight)
      _ <- mapMasters.createWithNextDisplayOrder(
        MapMaster(mapMasterId, gameTitleId, "東日本編", 1, baseTime)
      ).map(assertRight)
      _ <- seasonMasters.createWithNextDisplayOrder(
        SeasonMaster(seasonMasterId, gameTitleId, "2024-spring", 1, baseTime)
      ).map(assertRight)
    yield ()

  protected def seedPrereqs: IO[Unit] =
    seedMasters *> heldEvents.create(HeldEvent(heldEventId, baseTime)).map(assertRight)

  protected def createMatch(record: MatchRecord)(using munit.Location): IO[Unit] =
    confirmations.confirm(record, None, record.createdAt).map(result =>
      assertEquals(result, Right(MatchConfirmationResult.Confirmed), record.id.value)
    )

  protected def recordedMatch(
      id: String,
      event: HeldEventId,
      matchNo: Int,
      at: Instant,
      players: FourPlayers,
  ): MatchRecord = MatchFixtures.matchRecord(
    MatchId.unsafeFromString(id),
    event,
    matchNo,
    gameTitleId,
    seasonMasterId,
    mapMasterId,
    at,
    at,
    MatchFixtures.DbMemberValues,
  ).copy(createdByAccountId = AccountId.unsafeFromString("account_ponta"), players = players)

  /** Ranks are supplied in member order, independent of the query's sort order. */
  protected def rankedPlayers(ranks: (Int, Int, Int, Int)): FourPlayers =
    def player(member: String, order: Int, rank: Int) = PlayerResult.unsafeFromInts(
      memberId = MemberId.unsafeFromString(member),
      playOrder = order,
      rank = rank,
      totalAssetsManYen = 10_000 - (rank * 1_000),
      revenueManYen = 1_000 - (rank * 100),
      incidents = IncidentCounts.unsafeFromInts(0, 0, 0, 0, 0, 0),
    )
    FourPlayers(
      player("member_ponta", 1, ranks._1),
      player("member_akane_mami", 2, ranks._2),
      player("member_otaka", 3, ranks._3),
      player("member_eu", 4, ranks._4),
    )

  protected def noteBody(body: String): MatchNoteBody =
    MatchNoteBody.fromRequiredString(body).getOrElse(fail("invalid note fixture"))

  protected def withNote(record: MatchRecord, body: String): MatchRecord = record.copy(note =
    MatchNote(
      Some(noteBody(body)),
      MatchNoteVersion.Initial.next,
      Some(record.createdByAccountId),
      Some(record.createdAt),
    )
  )
end PostgresMatchFixtures
