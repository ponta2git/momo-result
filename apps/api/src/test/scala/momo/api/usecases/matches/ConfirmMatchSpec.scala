package momo.api.usecases.matches

import cats.effect.IO

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.inmemory.{
  InMemoryMatchConfirmationRepository,
  InMemoryMatchDraftsRepository,
  InMemoryMatchesRepository
}
import momo.api.domain.ids.*
import momo.api.domain.{GameTitle, MatchDraft}
import momo.api.errors.AppError
import momo.api.repositories.MatchConfirmationRepository
import momo.api.testing.AppErrorAssertions.{assertAppError, assertRight}
import momo.api.testing.MatchFixtures
import momo.api.usecases.testing.MatchReferences.*

final class ConfirmMatchSpec extends MomoCatsEffectSuite:
  private val account = AccountId.unsafeFromString("creator")
  private val member = MemberId.unsafeFromString("eu")
  private val members = MatchFixtures.DevMemberValues
  private val command = ConfirmMatchCommand(
    heldEventId = heldEventId,
    matchNoInEvent = 1,
    gameTitleId = titleId,
    seasonMasterId = seasonId,
    ownerMemberId = MemberId.unsafeFromString("ponta"),
    mapMasterId = mapId,
    playedAt = createdAt.minusSeconds(3600),
    matchDraftId = None,
    draftRefs = MatchDraftRefs(None, None, None),
    players = MatchFixtures.defaultPlayerInputs(members),
  )

  private final case class Fixture(
      service: ConfirmMatch[IO],
      matches: InMemoryMatchesRepository[IO],
      drafts: InMemoryMatchDraftsRepository[IO],
  ):
    def confirm(input: ConfirmMatchCommand) = service.run(input, account, Some(member))
      .map(_.map(_.record))

  private def fixture: IO[Fixture] = fixture(None)

  private def fixture(confirmations: Option[MatchConfirmationRepository[IO]]): IO[Fixture] =
    for
      refs <- seeded
      _ <- refs.gameTitles.update(GameTitle(titleId, "World", " MOMOTETSU_WORLD ", 1, createdAt))
        .map(assertRight)
      matches <- InMemoryMatchesRepository.create[IO]
      drafts <- InMemoryMatchDraftsRepository.create[IO]
      ids <- IO.ref(0)
      service = ConfirmMatch[IO](
        heldEvents = refs.heldEvents,
        matches = matches,
        matchDrafts = drafts,
        confirmations = confirmations.getOrElse(InMemoryMatchConfirmationRepository(
          matches,
          matches.create,
          drafts
        )),
        gameTitles = refs.gameTitles,
        mapMasters = refs.mapMasters,
        seasonMasters = refs.seasonMasters,
        now = IO.pure(createdAt),
        nextId = ids.updateAndGet(_ + 1).map(n => MatchId.unsafeFromString(s"match-$n")),
        allowedMemberIds = IO.pure(MatchFixtures.allowedMembers(members)),
      )
    yield Fixture(service, matches, drafts)

  test(
    "manual confirmation records the creator and normalized layout without closing another draft"
  ):
    val untouched = MatchDraft.DraftReady(MatchFixtures.draftCommon(
      MatchDraftId.unsafeFromString("other-draft"),
      account,
      createdAt,
    ))
    for
      f <- fixture
      _ <- f.drafts.create(untouched).map(assertRight)
      saved <- f.confirm(command).map(assertRight)
      found <- f.matches.find(saved.id)
      draft <- f.drafts.find(untouched.id)
    yield
      assertEquals(saved.id, MatchId.unsafeFromString("match-1"))
      assertEquals(saved.layoutFamily, "world")
      assertEquals(saved.matchNoInEvent.value, 1)
      assertEquals(saved.ownerMemberId, command.ownerMemberId)
      assertEquals(saved.createdByAccountId, account)
      assertEquals(saved.createdByMemberId, Some(member))
      assertEquals(saved.playedAt, command.playedAt)
      assertEquals(found, Some(saved))
      assertEquals(draft, Some(untouched))

  test("rejects a missing held event"):
    for
      f <- fixture
      result <- f.confirm(command.copy(heldEventId = HeldEventId.unsafeFromString("missing")))
    yield assertAppError(result, "NOT_FOUND", "held event was not found")

  test("rejects invalid players without persisting a match"):
    for
      f <- fixture
      result <- f.confirm(command.copy(players = MatchFixtures.duplicateRankPlayerInputs(members)))
      found <- f.matches.listByHeldEvent(heldEventId)
    yield
      assertAppError(result, "VALIDATION_FAILED", "players.rank")
      assertEquals(found, Nil)

  test("rejects duplicate match numbers for the same held event"):
    for
      f <- fixture
      first <- f.confirm(command).map(assertRight)
      second <- f.confirm(command)
      found <- f.matches.listByHeldEvent(heldEventId)
    yield
      assertAppError(second, "CONFLICT", "already exists for held event")
      assertEquals(found, List(first))

  test("propagates a conflict detected during confirmation even after preflight passed"):
    val conflict = AppError.Conflict("confirmation conflict")
    val repository: MatchConfirmationRepository[IO] = (_, _, _, _) => IO.pure(Left(conflict))
    for
      f <- fixture(Some(repository))
      result <- f.confirm(command)
    yield assertEquals(result, Left(conflict))

  test("rejects a map from a different title without persisting a match"):
    for
      f <- fixture
      result <- f.confirm(command.copy(mapMasterId = otherMapId))
      found <- f.matches.listByHeldEvent(heldEventId)
    yield
      assertAppError(result, "VALIDATION_FAILED", "mapMasterId")
      assertEquals(found, Nil)
