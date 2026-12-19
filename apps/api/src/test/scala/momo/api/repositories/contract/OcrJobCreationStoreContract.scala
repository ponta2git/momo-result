package momo.api.repositories.contract

import java.time.Instant

import cats.effect.IO
import io.circe.Json
import io.circe.parser.parse
import munit.CatsEffectSuite

import momo.api.domain.ids.{AccountId, ImageId, MatchDraftId}
import momo.api.domain.{
  MatchDraft,
  OcrDraft,
  OcrJob,
  OcrJobStatus,
  OcrSubmission,
  OcrSubmissionMember
}
import momo.api.repositories.OcrJobCreationStore.OcrJobCreationRejection
import momo.api.repositories.{
  OcrJobAcceptance,
  OcrJobCreationPlan,
  OcrJobCreationStore,
  StoredOcrJob
}

/**
 * Shared admission and replay semantics for the HTTP test adapter and the durable adapter.
 * Reads use repository ports, so successful creation and rejected writes are observable through
 * the same boundary as their consumers. SQL locking, rollback and durable job input stay in DB specs.
 */
trait OcrJobCreationStoreContract:
  this: CatsEffectSuite =>

  import OcrJobCreationStoreContract.*

  protected def freshCreationFixture(admissionDeadline: Instant): IO[CreationFixture]

  private def fixture: IO[CreationFixture] = IO.realTimeInstant
    .flatMap(now => freshCreationFixture(now.plusSeconds(3600)))

  test("creation links the same job, OCR draft and submission member to the source draft"):
    for
      f <- fixture
      created <- f.store.store(f.plan)
      saved <- f.readState
    yield
      val input = f.plan.input
      val createdAt = f.plan.createdAt
      val screen = input.requestedScreenType
      val receipt = OcrJobAcceptance(input.jobId, input.draftId, input.imageId, OcrJobStatus.Queued)
      assertEquals(created, Right(StoredOcrJob(receipt, true)))
      assertEquals(
        saved.job,
        Some(OcrJob.Queued(
          input.jobId,
          input.draftId,
          input.imageId,
          input.imageLocation,
          screen,
          0,
          createdAt,
          createdAt
        ))
      )
      val draft = saved.ocrDraft.getOrElse(fail("accepted OCR draft is missing"))
      assertEquals(
        (draft.id, draft.jobId, draft.requestedScreenType),
        (input.draftId, input.jobId, screen)
      )
      assertEquals((draft.createdAt, draft.updatedAt), (createdAt, createdAt))
      assertEquals(draft.detectedScreenType, None)
      assertEquals(draft.profileId, None)
      assertEquals(
        parse(draft.payloadJson),
        Right(Json.obj(
          "requested_screen_type" -> Json.fromString(screen.wire),
          "detected_screen_type" -> Json.Null,
          "profile_id" -> Json.Null,
          "players" -> Json.arr(),
          "category_payload" -> Json.obj(),
          "warnings" -> Json.arr(),
          "raw_snippets" -> Json.Null,
        ))
      )
      assertEquals(parse(draft.warningsJson), Right(Json.arr()))
      assertEquals(parse(draft.timingsMsJson), Right(Json.obj()))
      assertEquals(saved.matchDraft.flatMap(_.sourceImageId(screen)), Some(input.imageId))
      assertEquals(saved.matchDraft.flatMap(_.ocrDraftId(screen)), Some(input.draftId))
      assertEquals(saved.matchDraft.map(_.updatedAt), Some(createdAt))
      assertEquals(
        saved.submission.toList.flatMap(_.members).map(m => (m.input.screenType, m.outcome)),
        List((screen, OcrSubmissionMember.Outcome.Registered(input.jobId)))
      )

  test("active admission limit rejects creation without changing the source or submission"):
    assertRejectedWithoutMutation(
      _.copy(activeJobLimit = 0),
      OcrJobCreationRejection.ActiveJobLimitExceeded(0)
    )

  test("a submission cannot register a job against another source draft"):
    assertRejectedWithoutMutation(otherSourceDraft, OcrJobCreationRejection.SubmissionRejected)

  test("a submission cannot be used by another account"):
    assertRejectedWithoutMutation(
      p =>
        p.copy(submission =
          p.submission.copy(
            ownerAccountId = AccountId.unsafeFromString("account_eu")
          )
        ),
      OcrJobCreationRejection.SubmissionRejected,
    )

  test("a registered job replays without taking quota but retains its original source binding"):
    for
      f <- fixture
      first <- f.store.store(f.plan).map(_.fold(
        reason => fail(s"initial admission failed: $reason"),
        identity
      ))
      before <- f.readState
      replay <- f.store.store(f.plan.copy(activeJobLimit = 0))
      wrongDraft <- f.store.store(otherSourceDraft(f.plan))
      wrongImage <- f.store.store(f.plan.copy(input =
        f.plan.input.copy(
          imageId = ImageId.unsafeFromString("another-image")
        )
      ))
      after <- f.readState
    yield
      assert(first.created)
      assertEquals(replay, Right(first.copy(created = false)))
      assertEquals(wrongDraft, Left(OcrJobCreationRejection.SubmissionRejected))
      assertEquals(wrongImage, Left(OcrJobCreationRejection.SubmissionRejected))
      assertEquals(after, before)

  test("expired admission rejects an old request even when its creation time preceded expiry"):
    for
      now <- IO.realTimeInstant
      f <- freshCreationFixture(now.minusSeconds(3600))
      before <- f.readState
      result <- f.store.store(f.plan)
      after <- f.readState
    yield
      assert(f.plan.createdAt.isBefore(now.minusSeconds(3600)))
      assertEquals(result, Left(OcrJobCreationRejection.SubmissionRejected))
      assertEquals(after, before)

  private def assertRejectedWithoutMutation(
      change: OcrJobCreationPlan => OcrJobCreationPlan,
      expected: OcrJobCreationRejection,
  )(using munit.Location): IO[Unit] =
    for
      f <- fixture
      before <- f.readState
      result <- f.store.store(change(f.plan))
      after <- f.readState
    yield
      assertEquals(result, Left(expected))
      assertEquals(after, before)

  private def otherSourceDraft(plan: OcrJobCreationPlan): OcrJobCreationPlan =
    plan.copy(matchDraftId = MatchDraftId.unsafeFromString("other-match-draft"))

object OcrJobCreationStoreContract:
  final case class CreationState(
      job: Option[OcrJob],
      ocrDraft: Option[OcrDraft],
      matchDraft: Option[MatchDraft],
      submission: Option[OcrSubmission],
  )

  final case class CreationFixture(
      store: OcrJobCreationStore[IO],
      plan: OcrJobCreationPlan,
      readState: IO[CreationState],
  )
