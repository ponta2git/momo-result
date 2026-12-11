package momo.api.adapters.inmemory
import java.time.Instant

import cats.effect.IO

import momo.api.MomoCatsEffectSuite
import momo.api.domain.ids.*
import momo.api.domain.{
  MatchDraft,
  MatchDraftStatus,
  OcrJobHints,
  OcrJobInput,
  OcrSubmission,
  OcrSubmissionMember,
  ScreenType,
  StoredImageLocation
}
import momo.api.repositories.OcrJobCreationStore.OcrJobCreationRejection
import momo.api.repositories.contract.OcrJobCreationStoreContract
import momo.api.repositories.contract.OcrJobCreationStoreContract.{CreationFixture, CreationState}
import momo.api.repositories.{OcrJobCreationPlan, OcrJobSubmissionBinding}
import momo.api.testing.AppErrorAssertions.assertAppException

final class InMemoryOcrJobCreationStoreSpec
    extends MomoCatsEffectSuite with OcrJobCreationStoreContract:
  private def now = Instant.parse("2026-05-15T00:00:00Z")
  private def matchDraftId = MatchDraftId.unsafeFromString("match-draft-ocr-create")
  private def imageId = ImageId.unsafeFromString("image-ocr-create")
  private def imageLocation =
    StoredImageLocation.unsafeFromString("/tmp/momo-result/uploads/image-ocr-create.png")

  test("store rejects duplicate OCR drafts before attaching match draft artifacts"):
    for
      fixture <- newFixture
      admission = plan("ocr-job-new", "ocr-draft-duplicate")
      _ <- fixture.drafts.create(admission.initialDraft)
      result <- fixture.store.store(admission).attempt
      matchDraft <- fixture.matchDrafts.find(matchDraftId)
    yield
      assertAppException(result, "CONFLICT", "ocr draft already exists")
      assertEquals(matchDraft.flatMap(_.totalAssetsDraftId), None)
      assertEquals(matchDraft.flatMap(_.totalAssetsImageId), None)

  test("store refuses a submission whose source draft was deleted without inserting OCR records"):
    for
      fixture <- newFixture
      _ <- fixture.matchDrafts.takeForCancellation(
        matchDraftId,
        AccountId.unsafeFromString("account_ponta")
      )
      admission = plan("ocr-job-attach-failed", "ocr-draft-attach-failed")
      result <- fixture.store.store(admission)
      storedDraft <- fixture.drafts.find(admission.input.draftId)
      storedJob <- fixture.jobs.find(admission.input.jobId)
    yield
      assertEquals(result, Left(OcrJobCreationRejection.SubmissionRejected))
      assertEquals(storedDraft, None)
      assertEquals(storedJob, None)

  override protected def freshCreationFixture(admissionDeadline: Instant): IO[CreationFixture] =
    for
      fixture <- newFixture(admissionDeadline)
      admission = plan("ocr-job-contract", "ocr-draft-contract")
    yield CreationFixture(
      fixture.store,
      admission,
      for
        savedJob <- fixture.jobs.find(admission.input.jobId)
        savedDraft <- fixture.drafts.find(admission.input.draftId)
        sourceDraft <- fixture.matchDrafts.find(matchDraftId)
        submission <- fixture.submissions.find(
          "00000000-0000-4000-8000-000000000001",
          AccountId.unsafeFromString("account_ponta"),
        )
      yield CreationState(savedJob, savedDraft, sourceDraft, submission),
    )

  private def newFixture: IO[Fixture] = IO.realTimeInstant
    .flatMap(time => newFixture(time.plusSeconds(3600)))

  private def newFixture(admissionDeadline: Instant): IO[Fixture] =
    for
      drafts <- InMemoryOcrDraftsRepository.create[IO]
      jobs <- InMemoryOcrJobsRepository.create[IO]
      matchDrafts <- InMemoryMatchDraftsRepository.create[IO]
      _ <- matchDrafts.create(editableMatchDraft)
      submissions <- InMemoryOcrSubmissionsRepository.create[IO](matchDrafts)
      _ <- submissions.put(OcrSubmission(
        "00000000-0000-4000-8000-000000000001",
        AccountId.unsafeFromString("account_ponta"),
        matchDraftId,
        OcrJobHints.empty,
        "open",
        admissionDeadline,
        now,
        None,
        List(OcrSubmissionMember.Input(ScreenType.TotalAssets, "a" * 64, "ab" * 32, 1).pending)
      ))
      store =
        InMemoryOcrJobCreationStore[IO](
          drafts,
          drafts.create,
          jobs,
          jobs.createWithInput,
          matchDrafts,
          jobs.existsActiveByDraft,
          submissions,
          IO.realTimeInstant,
        )
    yield Fixture(drafts, jobs, matchDrafts, submissions, store)

  private def editableMatchDraft: MatchDraft = MatchDraft.fromInputs(
    id = matchDraftId,
    createdByAccountId = AccountId.unsafeFromString("account_ponta"),
    createdByMemberId = Some(MemberId.unsafeFromString("member_ponta")),
    status = MatchDraftStatus.DraftReady,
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
    confirmedMatchId = None,
    createdAt = now,
    updatedAt = now,
  ).getOrElse(fail("test fixture draft should be valid"))

  private def plan(jobId: String, draftId: String): OcrJobCreationPlan = OcrJobCreationPlan(
    submission = OcrJobSubmissionBinding(
      "00000000-0000-4000-8000-000000000001",
      AccountId.unsafeFromString("account_ponta")
    ),
    matchDraftId = matchDraftId,
    input = OcrJobInput(
      jobId = OcrJobId.unsafeFromString(jobId),
      draftId = OcrDraftId.unsafeFromString(draftId),
      imageId = imageId,
      imageLocation = imageLocation,
      imageSha256 = "ab" * 32,
      imageByteLength = 1L,
      imageMediaType = "image/png",
      requestedScreenType = ScreenType.TotalAssets,
      hints = OcrJobHints.empty,
      requestId = None,
    ),
    createdAt = now,
    activeJobLimit = 10,
  )

  private final case class Fixture(
      drafts: InMemoryOcrDraftsRepository[IO],
      jobs: InMemoryOcrJobsRepository[IO],
      matchDrafts: InMemoryMatchDraftsRepository[IO],
      submissions: InMemoryOcrSubmissionsRepository[IO],
      store: InMemoryOcrJobCreationStore[IO],
  )
