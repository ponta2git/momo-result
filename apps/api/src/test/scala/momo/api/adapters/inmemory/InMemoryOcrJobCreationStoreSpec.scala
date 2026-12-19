package momo.api.adapters.inmemory

import java.time.Instant

import cats.effect.IO

import momo.api.MomoCatsEffectSuite
import momo.api.domain.ids.*
import momo.api.domain.{
  MatchDraft,
  OcrJobHints,
  OcrJobInput,
  OcrSubmission,
  OcrSubmissionMember,
  ScreenType,
  StoredImageLocation
}
import momo.api.repositories.contract.OcrJobCreationStoreContract
import momo.api.repositories.contract.OcrJobCreationStoreContract.{CreationFixture, CreationState}
import momo.api.repositories.{OcrJobCreationPlan, OcrJobSubmissionBinding}
import momo.api.testing.AppErrorAssertions.assertRight
import momo.api.usecases.testing.MatchFixtures

final class InMemoryOcrJobCreationStoreSpec
    extends MomoCatsEffectSuite with OcrJobCreationStoreContract:
  override protected def freshCreationFixture(admissionDeadline: Instant): IO[CreationFixture] =
    val now = Instant.parse("2026-05-15T00:00:00Z")
    val binding = OcrJobSubmissionBinding(
      "00000000-0000-4000-8000-000000000001",
      AccountId.unsafeFromString("account_ponta")
    )
    val matchDraftId = MatchDraftId.unsafeFromString("match-draft-ocr-create")
    val input = OcrJobInput(
      jobId = OcrJobId.unsafeFromString("ocr-job-contract"),
      draftId = OcrDraftId.unsafeFromString("ocr-draft-contract"),
      imageId = ImageId.unsafeFromString("image-ocr-create"),
      imageLocation =
        StoredImageLocation.unsafeFromString("/tmp/momo-result/uploads/image-ocr-create.png"),
      imageSha256 = "ab" * 32,
      imageByteLength = 1L,
      imageMediaType = "image/png",
      requestedScreenType = ScreenType.TotalAssets,
      hints = OcrJobHints.empty,
      requestId = None,
    )

    val draft =
      MatchDraft.DraftReady(MatchFixtures.draftCommon(matchDraftId, binding.ownerAccountId, now))
    val submission = OcrSubmission(
      binding.submissionId,
      binding.ownerAccountId,
      matchDraftId,
      input.hints,
      "open",
      admissionDeadline,
      now,
      None,
      List(OcrSubmissionMember.Input(
        input.requestedScreenType,
        "a" * 64,
        input.imageSha256,
        1
      ).pending)
    )
    for
      drafts <- InMemoryOcrDraftsRepository.create[IO]
      jobs <- InMemoryOcrJobsRepository.create[IO]
      matchDrafts <- InMemoryMatchDraftsRepository.create[IO]
      _ <- matchDrafts.create(draft).map(assertRight)
      submissions <- InMemoryOcrSubmissionsRepository.create[IO](matchDrafts)
      _ <- submissions.put(submission).map(assertRight)
    yield CreationFixture(
      InMemoryOcrJobCreationStore[IO](
        drafts,
        drafts.create,
        jobs,
        jobs.createWithInput,
        matchDrafts,
        jobs.existsActiveByDraft,
        submissions,
        IO.realTimeInstant,
      ),
      OcrJobCreationPlan(binding, matchDraftId, input, now, activeJobLimit = 10),
      for
        savedJob <- jobs.find(input.jobId)
        savedDraft <- drafts.find(input.draftId)
        sourceDraft <- matchDrafts.find(matchDraftId)
        savedSubmission <- submissions.find(binding.submissionId, binding.ownerAccountId)
      yield CreationState(savedJob, savedDraft, sourceDraft, savedSubmission)
    )
