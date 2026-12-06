package momo.api.repositories

import java.time.Instant

import momo.api.codec.OcrDraftInitialPayloads
import momo.api.domain.ids.*
import momo.api.domain.{OcrDraft, OcrJob, OcrJobInput}

final case class OcrJobSubmissionBinding(submissionId: String, ownerAccountId: AccountId)

final case class StoredOcrJob(job: OcrJobAcceptance, created: Boolean)

final case class OcrJobCreationPlan(
    submission: OcrJobSubmissionBinding,
    matchDraftId: MatchDraftId,
    input: OcrJobInput,
    createdAt: Instant,
    activeJobLimit: Int,
):
  def initialDraft: OcrDraft = OcrDraft(
    id = input.draftId,
    jobId = input.jobId,
    requestedScreenType = input.requestedScreenType,
    detectedScreenType = None,
    profileId = None,
    payloadJson = OcrDraftInitialPayloads.payload(input.requestedScreenType),
    warningsJson = OcrDraftInitialPayloads.warnings,
    timingsMsJson = OcrDraftInitialPayloads.timings,
    createdAt = createdAt,
    updatedAt = createdAt,
  )

  def queuedJob: OcrJob.Queued = OcrJob.Queued(
    id = input.jobId,
    draftId = input.draftId,
    imageId = input.imageId,
    imageLocation = input.imageLocation,
    requestedScreenType = input.requestedScreenType,
    attemptCount = 0,
    createdAt = createdAt,
    updatedAt = createdAt,
  )

trait OcrJobCreationStore[F[_]]:
  def store(plan: OcrJobCreationPlan): F[OcrJobCreationStore.OcrJobCreationResult]

object OcrJobCreationStore:
  type OcrJobCreationResult = Either[OcrJobCreationRejection, StoredOcrJob]

  enum OcrJobCreationRejection derives CanEqual:
    case InvalidPlan
    case SubmissionRejected
    case ActiveJobLimitExceeded(limit: Int)
    case MatchDraftAttachmentRejected(draftId: MatchDraftId)
    case SourceImageUnavailable(imageId: ImageId)
