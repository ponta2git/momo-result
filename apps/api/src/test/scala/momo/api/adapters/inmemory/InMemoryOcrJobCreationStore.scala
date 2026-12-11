package momo.api.adapters.inmemory

import java.time.Instant

import cats.MonadThrow
import cats.data.EitherT
import cats.effect.Async
import cats.syntax.all.*

import momo.api.domain.ids.{MatchDraftId, OcrDraftId}
import momo.api.domain.{OcrDraft, OcrJob, OcrJobInput, OcrSubmissionMember, ScreenType}
import momo.api.errors.{AppError, AppException}
import momo.api.repositories.OcrJobCreationStore.OcrJobCreationRejection
import momo.api.repositories.{
  MatchDraftAttachmentResult,
  MatchDraftsRepository,
  OcrDraftsRepository,
  OcrJobAcceptance,
  OcrJobCreationPlan,
  OcrJobCreationStore,
  OcrJobsRepository,
  StoredOcrJob
}

final class InMemoryOcrJobCreationStore[F[_]: Async](
    drafts: OcrDraftsRepository[F],
    createDraft: OcrDraft => F[Unit],
    jobs: OcrJobsRepository[F],
    createJob: (OcrJob, OcrJobInput) => F[Unit],
    matchDrafts: MatchDraftsRepository[F],
    activeJobForDraft: OcrDraftId => F[Boolean],
    submissions: InMemoryOcrSubmissionsRepository[F],
    now: F[Instant],
) extends OcrJobCreationStore[F]:
  override def store(plan: OcrJobCreationPlan): F[OcrJobCreationStore.OcrJobCreationResult] =
    submissions.serialized(storeSerialized(plan))

  private def storeSerialized(plan: OcrJobCreationPlan)
      : F[OcrJobCreationStore.OcrJobCreationResult] =
    submissions.find(plan.submission.submissionId, plan.submission.ownerAccountId).flatMap {
      case None => OcrJobCreationRejection.SubmissionRejected.asLeft[StoredOcrJob].pure[F]
      case Some(submission) if submission.matchDraftId == plan.matchDraftId =>
        submission.member(plan.input.requestedScreenType) match
          case Some(OcrSubmissionMember(_, OcrSubmissionMember.Outcome.Registered(jobId))) =>
            (for
              job <- EitherT(
                jobs.findAcceptance(jobId).map(_.toRight(OcrJobCreationRejection.InvalidPlan))
              )
              _ <- EitherT.cond[F](
                job.imageId == plan.input.imageId,
                (),
                OcrJobCreationRejection.SubmissionRejected
              )
            yield StoredOcrJob(job, false)).value
          case Some(OcrSubmissionMember(member, OcrSubmissionMember.Outcome.Pending))
              if member.imageSha256 == plan.input.imageSha256 &&
                member.imageByteLength.toLong ==
                plan.input.imageByteLength =>
            (now, matchDrafts.find(plan.matchDraftId)).tupled.flatMap {
              case (currentTime, Some(draft))
                  if submission.canAdmit(member.screenType, currentTime) &&
                    draft.createdByAccountId == plan.submission.ownerAccountId =>
                create(plan)
              case _ => OcrJobCreationRejection.SubmissionRejected.asLeft[StoredOcrJob].pure[F]
            }
          case _ => OcrJobCreationRejection.SubmissionRejected.asLeft[StoredOcrJob].pure[F]
      case Some(_) => OcrJobCreationRejection.SubmissionRejected.asLeft[StoredOcrJob].pure[F]
    }

  private def create(plan: OcrJobCreationPlan): F[OcrJobCreationStore.OcrJobCreationResult] =
    val draft = plan.initialDraft
    val job = plan.queuedJob
    (for
      _ <- EitherT(activeLimitGuard(plan))
      _ <- EitherT.liftF(rejectDuplicateOcrRecords(draft, job))
      _ <- EitherT(rejectActiveSlot(plan.matchDraftId, job.requestedScreenType))
      _ <- EitherT(attachMatchDraft(plan))
      _ <- EitherT.liftF(createDraft(draft))
      _ <- EitherT.liftF(createJob(job, plan.input))
      _ <- EitherT.liftF(submissions.register(
        plan.submission.submissionId,
        job.requestedScreenType,
        job.id
      ))
    yield StoredOcrJob(OcrJobAcceptance.fromJob(job), true)).value

  private def activeLimitGuard(
      plan: OcrJobCreationPlan
  ): F[Either[OcrJobCreationRejection, Unit]] = jobs.backlogSnapshot(plan.createdAt).map { backlog =>
    if backlog.activeCount >= plan.activeJobLimit.toLong then
      OcrJobCreationRejection.ActiveJobLimitExceeded(plan.activeJobLimit).asLeft
    else ().asRight
  }

  private def attachMatchDraft(
      plan: OcrJobCreationPlan
  ): F[Either[OcrJobCreationRejection, Unit]] = matchDrafts.attachOcrArtifacts(
    draftId = plan.matchDraftId,
    screenType = plan.input.requestedScreenType,
    sourceImageId = plan.input.imageId,
    ocrDraftId = plan.input.draftId,
    updatedAt = plan.createdAt,
  ).map {
    case MatchDraftAttachmentResult.Attached => ().asRight
    case MatchDraftAttachmentResult.NotAttachable =>
      OcrJobCreationRejection.MatchDraftAttachmentRejected(plan.matchDraftId).asLeft
  }

  private def rejectDuplicateOcrRecords(draft: OcrDraft, job: OcrJob): F[Unit] =
    (drafts.find(draft.id), jobs.find(job.id)).mapN {
      case (Some(_), _) =>
        Some(new AppException(AppError.Conflict(s"ocr draft already exists: ${draft.id.value}")))
      case (_, Some(_)) =>
        Some(new AppException(AppError.Conflict(s"ocr job already exists: ${job.id.value}")))
      case _ => None
    }.flatMap {
      case Some(error) => MonadThrow[F].raiseError(error)
      case None => MonadThrow[F].unit
    }

  private def rejectActiveSlot(
      draftId: MatchDraftId,
      screenType: ScreenType,
  ): F[Either[OcrJobCreationRejection, Unit]] =
    matchDrafts.find(draftId).flatMap { draft =>
      draft.flatMap(_.ocrDraftId(screenType)).fold(false.pure[F])(activeJobForDraft)
    }.map {
      case true => OcrJobCreationRejection.MatchDraftAttachmentRejected(draftId).asLeft
      case false => ().asRight
    }
