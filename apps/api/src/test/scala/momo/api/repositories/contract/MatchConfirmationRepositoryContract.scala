package momo.api.repositories.contract

import java.time.Instant

import cats.effect.IO
import munit.CatsEffectSuite

import momo.api.domain.MatchDraftStatus
import momo.api.domain.ids.{MatchId, OcrDraftId}
import momo.api.errors.AppError
import momo.api.repositories.{MatchConfirmationResult, MatchDraftConfirmation}

/** Shared state and snapshot guards; transaction rollback remains in the Postgres suite. */
trait MatchConfirmationRepositoryContract:
  this: CatsEffectSuite =>

  import MatchConfirmationRepositoryContract.{Fixture as ConfirmationFixture, State}

  protected def confirmationFixture(status: MatchDraftStatus): IO[ConfirmationFixture]

  List(MatchDraftStatus.DraftReady, MatchDraftStatus.NeedsReview, MatchDraftStatus.OcrFailed)
    .foreach { status =>
      test(s"confirmation accepts ${status.wire} and links the stored match"):
        for
          f <- confirmationFixture(status)
          result <- f.confirm(f.snapshot)
          state <- f.readState
        yield
          assertEquals(result, Right(MatchConfirmationResult.Confirmed))
          assertEquals(
            state,
            State(MatchDraftStatus.Confirmed, Some(f.matchId), f.confirmedAt, true)
          )
    }

  List(MatchDraftStatus.OcrRunning, MatchDraftStatus.Cancelled).foreach { status =>
    test(s"confirmation rejects ${status.wire} without saving a match or changing the draft"):
      assertRejected(status, identity)
  }

  test("confirmation rejects a stale timestamp without changing stored state"):
    assertRejected(
      MatchDraftStatus.DraftReady,
      snapshot =>
        snapshot.copy(updatedAt = snapshot.updatedAt.minusSeconds(1))
    )

  test("confirmation rejects different OCR references without changing stored state"):
    assertRejected(
      MatchDraftStatus.DraftReady,
      _.copy(totalAssetsDraftId =
        Some(OcrDraftId.unsafeFromString("other-ocr"))
      )
    )

  private def assertRejected(
      status: MatchDraftStatus,
      change: MatchDraftConfirmation => MatchDraftConfirmation,
  )(using munit.Location): IO[Unit] =
    for
      f <- confirmationFixture(status)
      before <- f.readState
      result <- f.confirm(change(f.snapshot))
      after <- f.readState
    yield
      assertEquals(before.status, status)
      assertEquals(before.matchExists, false)
      assertEquals(result, Right(MatchConfirmationResult.DraftSnapshotMismatch))
      assertEquals(after, before)

object MatchConfirmationRepositoryContract:
  final case class State(
      status: MatchDraftStatus,
      confirmedMatchId: Option[MatchId],
      updatedAt: Instant,
      matchExists: Boolean,
  )

  final case class Fixture(
      snapshot: MatchDraftConfirmation,
      matchId: MatchId,
      confirmedAt: Instant,
      confirm: MatchDraftConfirmation => IO[Either[AppError, MatchConfirmationResult]],
      readState: IO[State],
  )
