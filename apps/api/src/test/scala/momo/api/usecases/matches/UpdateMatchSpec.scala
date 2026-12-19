package momo.api.usecases.matches

import cats.effect.IO

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.inmemory.InMemoryMatchesRepository
import momo.api.domain.ids.*
import momo.api.domain.{
  GameTitle,
  MatchNoInEvent,
  MatchNote,
  MatchNoteBody,
  MatchNoteVersion,
  MatchRecord
}
import momo.api.testing.AppErrorAssertions.{assertAppError, assertRight}
import momo.api.usecases.testing.MatchFixtures
import momo.api.usecases.testing.MatchReferences.*

final class UpdateMatchSpec extends MomoCatsEffectSuite:
  private val matchId = MatchId.unsafeFromString("match-update-1")
  private val members = MatchFixtures.DevMemberValues
  private val original = MatchFixtures.matchRecord(
    id = matchId,
    heldEventId = heldEventId,
    matchNoInEvent = 1,
    titleId = titleId,
    seasonId = seasonId,
    mapId = mapId,
    playedAt = createdAt,
    createdAt = createdAt,
    memberValues = members,
  ).copy(
    totalAssetsDraftId = Some(OcrDraftId.unsafeFromString("draft-total-old")),
    incidentLogDraftId = Some(OcrDraftId.unsafeFromString("draft-incident-old")),
  )
  private val command = UpdateMatchCommand(
    heldEventId = heldEventId,
    matchNoInEvent = 2,
    gameTitleId = titleId,
    seasonMasterId = seasonId,
    ownerMemberId = MemberId.unsafeFromString("ponta"),
    mapMasterId = mapId,
    playedAt = createdAt.minusSeconds(3600),
    draftRefs = MatchDraftRefs(None, None, None),
    players = MatchFixtures.defaultPlayerInputs(members),
    expectedVersion = 0L,
  )

  private def fixture(current: MatchRecord): IO[(UpdateMatch[IO], InMemoryMatchesRepository[IO])] =
    for
      refs <- seeded
      _ <- refs.gameTitles.update(GameTitle(
        titleId,
        "World",
        "default",
        1,
        createdAt
      )).map(assertRight)
      matches <- InMemoryMatchesRepository.create[IO]
      _ <- matches.create(current)
      service = UpdateMatch[IO](
        heldEvents = refs.heldEvents,
        matches = matches,
        gameTitles = refs.gameTitles,
        mapMasters = refs.mapMasters,
        seasonMasters = refs.seasonMasters,
        now = IO.pure(createdAt.plusSeconds(300)),
        allowedMemberIds = IO.pure(MatchFixtures.allowedMembers(members)),
      )
    yield (service, matches)

  test("saves the new OCR reference while retaining omitted slots and the separately edited note"):
    val current = original.copy(
      note = MatchNote(
        body = Some(MatchNoteBody.fromRequiredString("保存済みメモ").fold(fail(_), identity)),
        version = MatchNoteVersion.Initial.next,
        updatedByAccountId = Some(AccountId.unsafeFromString("account_ponta")),
        updatedAt = Some(createdAt),
      ),
      layoutFamily = "momotetsu_world",
      analysisRevision = 1L,
    )
    val revenue = Some(OcrDraftId.unsafeFromString("draft-revenue-new"))
    val edit = command.copy(expectedVersion = 1L, draftRefs = MatchDraftRefs(None, revenue, None))
    for
      (service, matches) <- fixture(current)
      result <- service.run(matchId, edit)
      found <- matches.find(matchId)
    yield
      val expected = current.copy(
        matchNoInEvent = MatchNoInEvent.unsafeFromInt(2),
        layoutFamily = "world",
        playedAt = command.playedAt,
        revenueDraftId = revenue,
        analysisRevision = 2L,
      )
      assertEquals(assertRight(result), expected)
      assertEquals(found, Some(expected))

  test("rejects duplicate match numbers without changing either match"):
    val other = original.copy(
      id = MatchId.unsafeFromString("match-update-2"),
      matchNoInEvent = MatchNoInEvent.unsafeFromInt(2),
    )
    for
      (service, matches) <- fixture(original)
      _ <- matches.create(other)
      result <- service.run(matchId, command)
      found <- matches.listByHeldEvent(heldEventId)
    yield
      assertAppError(result, "CONFLICT", "already exists for held event")
      assertEquals(found, List(original, other))

  test("reports a stale version as a conflict and preserves the newer match"):
    val current = original.copy(analysisRevision = 2L)
    for
      (service, matches) <- fixture(current)
      result <- service.run(matchId, command.copy(expectedVersion = 1L))
      found <- matches.find(matchId)
    yield
      assertAppError(result, "CONFLICT", "match changed")
      assertEquals(found, Some(current))

  List(
    "mapMasterId" -> command.copy(mapMasterId = otherMapId),
    "players.rank" -> command.copy(players = MatchFixtures.duplicateRankPlayerInputs(members)),
  ).foreach { (field, invalid) =>
    test(s"rejects invalid $field without changing the match"):
      for
        (service, matches) <- fixture(original)
        result <- service.run(matchId, invalid)
        found <- matches.find(matchId)
      yield
        assertAppError(result, "VALIDATION_FAILED", field)
        assertEquals(found, Some(original))
  }
