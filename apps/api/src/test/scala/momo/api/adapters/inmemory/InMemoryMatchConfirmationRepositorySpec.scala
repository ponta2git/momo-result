package momo.api.adapters.inmemory

import java.time.Instant

import cats.effect.IO

import momo.api.MomoCatsEffectSuite
import momo.api.domain.ids.*
import momo.api.domain.{MatchDraft, MatchDraftStatus}
import momo.api.repositories.MatchDraftConfirmation
import momo.api.repositories.contract.MatchConfirmationRepositoryContract
import momo.api.repositories.contract.MatchConfirmationRepositoryContract.{
  Fixture as ConfirmationFixture,
  State
}
import momo.api.testing.AppErrorAssertions.assertRight
import momo.api.usecases.testing.MatchFixtures

final class InMemoryMatchConfirmationRepositorySpec
    extends MomoCatsEffectSuite with MatchConfirmationRepositoryContract:
  override protected def confirmationFixture(status: MatchDraftStatus): IO[ConfirmationFixture] =
    val now = Instant.parse("2026-05-15T00:00:00Z")
    val draftId = MatchDraftId.unsafeFromString("draft-in-memory-confirmation")
    val record = MatchFixtures.matchRecord(
      id = MatchId.unsafeFromString("match-contract"),
      heldEventId = HeldEventId.unsafeFromString("held-in-memory-confirmation"),
      matchNoInEvent = 1,
      titleId = GameTitleId.unsafeFromString("title-in-memory-confirmation"),
      seasonId = SeasonMasterId.unsafeFromString("season-in-memory-confirmation"),
      mapId = MapMasterId.unsafeFromString("map-in-memory-confirmation"),
      playedAt = now,
      createdAt = now,
      memberValues = MatchFixtures.DevMemberValues,
    )

    val common = MatchFixtures.draftCommon(draftId, record.createdByAccountId, now).copy(
      createdByMemberId = record.createdByMemberId,
      heldEventId = Some(record.heldEventId),
      matchNoInEvent = Some(record.matchNoInEvent),
      gameTitleId = Some(record.gameTitleId),
      layoutFamily = Some(record.layoutFamily),
      seasonMasterId = Some(record.seasonMasterId),
      ownerMemberId = Some(record.ownerMemberId),
      mapMasterId = Some(record.mapMasterId),
      playedAt = Some(record.playedAt)
    )
    val draft = status match
      case MatchDraftStatus.Cancelled => MatchDraft.Cancelled(common)
      case _ => MatchDraft.editable(common, status).fold(error => fail(error.message), identity)
    val confirmedAt = now.plusSeconds(60)
    for
      matches <- InMemoryMatchesRepository.create[IO]
      drafts <- InMemoryMatchDraftsRepository.create[IO]
      confirmations = InMemoryMatchConfirmationRepository[IO](matches, matches.create, drafts)
      _ <- drafts.create(draft).map(assertRight)
    yield ConfirmationFixture(
      snapshot = MatchDraftConfirmation.from(draft),
      matchId = record.id,
      confirmedAt = confirmedAt,
      confirm = expected => confirmations.confirm(record, Some(expected), confirmedAt),
      readState =
        for
          saved <- drafts.find(draftId).map(_.getOrElse(fail("draft disappeared")))
          found <- matches.find(record.id)
        yield State(saved.status, saved.confirmedMatchId, saved.updatedAt, found.nonEmpty),
    )
