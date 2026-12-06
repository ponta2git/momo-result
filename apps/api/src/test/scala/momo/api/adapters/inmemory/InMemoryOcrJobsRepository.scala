package momo.api.adapters.inmemory

import java.time.Instant

import cats.effect.{Ref, Sync}
import cats.syntax.all.*

import momo.api.domain.ids.*
import momo.api.domain.{OcrJob, OcrJobInput, OcrJobStatus}
import momo.api.errors.{AppError, AppException}
import momo.api.repositories.{
  OcrJobAcceptance,
  OcrJobBacklogSnapshot,
  OcrJobCancellationResult,
  OcrJobsRepository
}

final class InMemoryOcrJobsRepository[F[_]: Sync] private (
    ref: Ref[F, InMemoryOcrJobsRepository.State],
    matchDrafts: Option[MatchDraftFixtureStore[F]],
) extends OcrJobsRepository[F]:
  override def findAcceptance(jobId: OcrJobId): F[Option[OcrJobAcceptance]] =
    find(jobId).map(_.map(OcrJobAcceptance.fromJob))

  def create(job: OcrJob): F[Unit] = createRecord(job, None)

  def createWithInput(job: OcrJob, input: OcrJobInput): F[Unit] = createRecord(job, Some(input))

  def inputs: F[Vector[OcrJobInput]] = ref.get.map(_.inputs.values.toVector.sortBy(_.jobId.value))

  private def createRecord(job: OcrJob, input: Option[OcrJobInput]): F[Unit] = ref.modify { current =>
    if current.jobs.contains(job.id.value) then
      current ->
        Left(new AppException(AppError.Conflict(s"ocr job already exists: ${job.id.value}")))
    else
      current.copy(
        jobs = current.jobs.updated(job.id.value, job),
        inputs = input.fold(current.inputs)(value => current.inputs.updated(job.id.value, value)),
      ) -> Right(())
  }.flatMap(_.liftTo[F])

  override def find(jobId: OcrJobId): F[Option[OcrJob]] = ref.get.map(_.jobs.get(jobId.value))

  override def countActive: F[Long] = ref.get
    .map(_.jobs.values.count(job => isActive(job.status)).toLong)

  override def backlogSnapshot(now: Instant): F[OcrJobBacklogSnapshot] = ref.get.map { state =>
    val queued = state.jobs.values.filter(_.status == OcrJobStatus.Queued).toList
    OcrJobBacklogSnapshot(
      queued.size.toLong,
      state.jobs.values.count(_.status == OcrJobStatus.Running).toLong,
      queued.map(_.createdAt).filterNot(_.isAfter(now)).minOption,
    )
  }

  def activeImageIds: F[Set[ImageId]] = ref.get
    .map(_.jobs.values.collect { case job if isActive(job.status) => job.imageId }.toSet)

  def existsActiveByDraft(draftId: OcrDraftId): F[Boolean] = ref.get
    .map(_.jobs.values.exists(job => job.draftId == draftId && isActive(job.status)))

  override def cancelQueued(jobId: OcrJobId, now: Instant): F[Boolean] = ref.modify { state =>
    state.jobs.get(jobId.value) match
      case Some(queued: OcrJob.Queued) =>
        state.copy(jobs = state.jobs.updated(jobId.value, cancelled(queued, now))) -> true
      case _ => state -> false
  }

  override def cancelQueuedByDraftIds(draftIds: List[OcrDraftId], now: Instant): F[Int] =
    val ids = draftIds.toSet
    ref.modify { state =>
      val changes = state.jobs.collect {
        case (id, queued: OcrJob.Queued) if ids.contains(queued.draftId) =>
          id -> cancelled(queued, now)
      }
      state.copy(jobs = state.jobs ++ changes) -> changes.size
    }

  private def cancelled(queued: OcrJob.Queued, now: Instant): OcrJob.Cancelled = OcrJob.Cancelled(
    id = queued.id,
    draftId = queued.draftId,
    imageId = queued.imageId,
    imageLocation = queued.imageLocation,
    requestedScreenType = queued.requestedScreenType,
    attemptCount = queued.attemptCount,
    cancelledFinishedAt = now,
    createdAt = queued.createdAt,
    updatedAt = now,
  )

  override def cancelQueuedOwned(
      jobId: OcrJobId,
      owner: AccountId,
      now: Instant,
  ): F[OcrJobCancellationResult] = find(jobId).flatMap {
    case None => OcrJobCancellationResult.NotFound.pure[F]
    case Some(job) =>
      matchDrafts.traverse(_.list(MatchDraftFixtureStore.ListFilter())).map(_.toList.flatten.exists(
        draft => draft.createdByAccountId == owner && draft.ocrDraftIds.contains(job.draftId)
      )).flatMap {
        case false => OcrJobCancellationResult.Forbidden.pure[F]
        case true => cancelQueued(jobId, now).map {
            case true => OcrJobCancellationResult.Cancelled
            case false => OcrJobCancellationResult.NotQueued
          }
      }
  }

  private def isActive(status: OcrJobStatus): Boolean = status == OcrJobStatus.Queued ||
    status == OcrJobStatus.Running

object InMemoryOcrJobsRepository:
  private final case class State(
      jobs: Map[String, OcrJob],
      inputs: Map[String, OcrJobInput],
  )
  private val empty = State(Map.empty, Map.empty)

  def create[F[_]: Sync]: F[InMemoryOcrJobsRepository[F]] = create[F](None)

  def create[F[_]: Sync](
      matchDrafts: Option[MatchDraftFixtureStore[F]]
  ): F[InMemoryOcrJobsRepository[F]] = Ref.of[F, State](empty)
    .map(new InMemoryOcrJobsRepository(_, matchDrafts))
