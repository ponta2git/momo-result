package momo.api.usecases.matches

import java.time.Instant

import cats.effect.IO

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.inmemory.{
  InMemoryGameTitlesRepository,
  InMemoryHeldEventsRepository,
  InMemoryMapMastersRepository,
  InMemoryMatchConfirmationRepository,
  InMemoryMatchDraftsRepository,
  InMemoryMatchesRepository,
  InMemorySeasonMastersRepository
}
import momo.api.domain.ids.*
import momo.api.domain.{GameTitle, MatchRecord}
import momo.api.errors.AppError
import momo.api.repositories.{
  MatchConfirmationRepository,
  MatchConfirmationResult,
  MatchDraftConfirmation
}
import momo.api.testing.AppErrorAssertions.{assertAppError, assertRight}
import momo.api.usecases.testing.MatchFixtures

final class ConfirmMatchSpec extends MomoCatsEffectSuite:
  private val now = Instant.parse("2026-05-06T00:00:00Z")
  private val heldEventId = HeldEventId.unsafeFromString("held_2026_05_06")
  private val titleId = GameTitleId.unsafeFromString("title_world")
  private val mapId = MapMasterId.unsafeFromString("map_east")
  private val seasonId = SeasonMasterId.unsafeFromString("season_spring")
  private val playedAt = Instant.parse("2026-05-06T20:00:00Z")
  private val memberValues = MatchFixtures.DevMemberValues
  private val allowedMembers = MatchFixtures.allowedMembers(memberValues)

  private val account = AccountId.unsafeFromString("ponta")
  private val member = MemberId.unsafeFromString("ponta")
  private val matchId = MatchId.unsafeFromString("match-1")
  private val command = ConfirmMatchCommand(
    heldEventId = heldEventId,
    matchNoInEvent = 1,
    gameTitleId = titleId,
    seasonMasterId = seasonId,
    ownerMemberId = member,
    mapMasterId = mapId,
    playedAt = playedAt,
    matchDraftId = None,
    draftRefs = MatchDraftRefs(None, None, None),
    players = MatchFixtures.defaultPlayerInputs(memberValues),
  )

  test("persists a manual match with the normalized title layout family"):
    for
      fixture <- Fixture.create
      _ <- fixture.seedPrereqs()
      _ <- fixture.gameTitles.update(GameTitle(titleId, "World", " MOMOTETSU_WORLD ", 1, now))
        .map(assertRight)
      result <- fixture.usecase.run(command, account, Some(member))
      found <- fixture.matches.find(matchId)
    yield
      assertEquals(result.map(_.id), Right(matchId))
      assertEquals(found.map(_.matchNoInEvent.value), Some(1))
      assertEquals(found.map(_.layoutFamily), Some("world"))

  test("rejects missing held event"):
    for
      fixture <- Fixture.create
      _ <- fixture.seedMastersOnly()
      result <- fixture.usecase.run(command, account, Some(member))
    yield assertAppError(result, "NOT_FOUND", "held event was not found")

  test("rejects invalid players without persisting a match"):
    val invalid = command.copy(players = MatchFixtures.duplicateRankPlayerInputs(memberValues))
    for
      fixture <- Fixture.create
      _ <- fixture.seedPrereqs()
      result <- fixture.usecase.run(invalid, account, Some(member))
      found <- fixture.matches.listByHeldEvent(heldEventId)
    yield
      assertAppError(result, "VALIDATION_FAILED", "players.rank")
      assertEquals(found, Nil)

  test("rejects duplicate match number for the same held event"):
    for
      fixture <- Fixture.create
      _ <- fixture.seedPrereqs()
      first <- fixture.usecase.run(command, account, Some(member)).map(assertRight)
      second <- fixture.usecase.run(command, account, Some(member))
      found <- fixture.matches.listByHeldEvent(heldEventId)
    yield
      assertAppError(second, "CONFLICT", "already exists for held event")
      assertEquals(found, List(first))

  test("maps confirmation repository conflicts into the usecase error channel"):
    for
      fixture <- Fixture.create
      _ <- fixture.seedPrereqs()
      result <- fixture.usecaseWith(ConfirmationConflictRepository)
        .run(command, account, Some(member))
    yield assertAppError(result, "CONFLICT", "confirmation conflict")

  test("rejects map and season that belong to a different game title"):
    val otherTitle = GameTitleId.unsafeFromString("title_japan")
    for
      fixture <- Fixture.create
      _ <- fixture.seedPrereqs()
      _ <- fixture.gameTitles
        .createWithNextDisplayOrder(GameTitle(otherTitle, "Japan", "japan", 2, now))
        .map(assertRight)
      result <- fixture.usecase.run(command.copy(gameTitleId = otherTitle), account, Some(member))
    yield assertAppError(result, "VALIDATION_FAILED", "mapMasterId")

  private final case class Fixture(
      gameTitles: InMemoryGameTitlesRepository[IO],
      mapMasters: InMemoryMapMastersRepository[IO],
      seasonMasters: InMemorySeasonMastersRepository[IO],
      heldEvents: InMemoryHeldEventsRepository[IO],
      matches: InMemoryMatchesRepository[IO],
      matchDrafts: InMemoryMatchDraftsRepository[IO],
      nextId: IO[MatchId],
  ):
    def seedPrereqs(): IO[Unit] = MatchFixtures.seedWorldPrereqs(
      heldEvents,
      gameTitles,
      mapMasters,
      seasonMasters,
      heldEventId,
      titleId,
      mapId,
      seasonId,
      now,
    )

    def seedMastersOnly(): IO[Unit] = MatchFixtures
      .seedWorldMasters(gameTitles, mapMasters, seasonMasters, titleId, mapId, seasonId, now)

    val usecase: ConfirmMatch[IO] = usecaseWith(
      InMemoryMatchConfirmationRepository[IO](matches, matches.create, matchDrafts)
    )

    def usecaseWith(confirmations: MatchConfirmationRepository[IO]): ConfirmMatch[IO] =
      ConfirmMatch[IO](
        heldEvents = heldEvents,
        matches = matches,
        matchDrafts = matchDrafts,
        confirmations = confirmations,
        gameTitles = gameTitles,
        mapMasters = mapMasters,
        seasonMasters = seasonMasters,
        now = IO.pure(now),
        nextId = nextId,
        allowedMemberIds = IO.pure(allowedMembers),
      )

  private object Fixture:
    def create: IO[Fixture] =
      for
        gameTitles <- InMemoryGameTitlesRepository.create[IO]
        mapMasters <- InMemoryMapMastersRepository.create[IO]
        seasonMasters <- InMemorySeasonMastersRepository.create[IO]
        heldEvents <- InMemoryHeldEventsRepository.create[IO]
        matches <- InMemoryMatchesRepository.create[IO]
        matchDrafts <- InMemoryMatchDraftsRepository.create[IO]
        ids <- IO.ref(0)
      yield Fixture(
        gameTitles,
        mapMasters,
        seasonMasters,
        heldEvents,
        matches,
        matchDrafts,
        ids.updateAndGet(_ + 1).map(n => MatchId.unsafeFromString(s"match-$n")),
      )

  private object ConfirmationConflictRepository extends MatchConfirmationRepository[IO]:
    override def confirm(
        record: MatchRecord,
        draft: Option[MatchDraftConfirmation],
        updatedAt: Instant,
        achievements: List[momo.api.domain.AddMatchAchievement],
    ): IO[Either[AppError, MatchConfirmationResult]] =
      IO.pure(Left(AppError.Conflict("confirmation conflict")))
