package momo.api.domain

import java.time.Instant

import momo.api.domain.ids.*

enum OcrJobStatus(val wire: String) derives CanEqual:
  case Queued extends OcrJobStatus("queued")
  case Running extends OcrJobStatus("running")
  case Succeeded extends OcrJobStatus("succeeded")
  case Failed extends OcrJobStatus("failed")
  case Cancelled extends OcrJobStatus("cancelled")

final case class OcrFailure(
    code: FailureCode,
    message: String,
    retryable: Boolean,
    userAction: Option[String],
)

/**
 * Lifecycle of an OCR job, modelled as a sealed ADT so that unrepresentable states (e.g. a
 * `Succeeded` job without `finishedAt` or a `Queued` job with a `failure`) are eliminated at the
 * type level.
 *
 * The HTTP job view reads the detected screen and failure across states. PostgreSQL reads each
 * stored row into its lifecycle case and creates new jobs in the queued state.
 */
sealed trait OcrJob derives CanEqual:
  def id: OcrJobId
  def draftId: OcrDraftId
  def imageId: ImageId
  def imageLocation: StoredImageLocation
  def requestedScreenType: ScreenType
  def status: OcrJobStatus
  def attemptCount: Int
  def createdAt: Instant
  def updatedAt: Instant

object OcrJob:
  def detectedScreenType(job: OcrJob): Option[ScreenType] = job match
    case _: Queued => None
    case _: Running => None
    case value: Succeeded => Some(value.succeededDetectedScreenType)
    case value: Failed => value.failedDetectedScreenType
    case _: Cancelled => None

  def failure(job: OcrJob): Option[OcrFailure] = job match
    case value: Failed => Some(value.failedFailure)
    case _ => None

  /** Newly created job sitting in the queue, awaiting a worker to claim it. */
  final case class Queued(
      id: OcrJobId,
      draftId: OcrDraftId,
      imageId: ImageId,
      imageLocation: StoredImageLocation,
      requestedScreenType: ScreenType,
      attemptCount: Int,
      createdAt: Instant,
      updatedAt: Instant,
  ) extends OcrJob:
    val status: OcrJobStatus = OcrJobStatus.Queued

  /** Job that has been claimed by a worker and is in flight. */
  final case class Running(
      id: OcrJobId,
      draftId: OcrDraftId,
      imageId: ImageId,
      imageLocation: StoredImageLocation,
      requestedScreenType: ScreenType,
      attemptCount: Int,
      runningWorkerId: String,
      runningStartedAt: Instant,
      createdAt: Instant,
      updatedAt: Instant,
  ) extends OcrJob:
    val status: OcrJobStatus = OcrJobStatus.Running

  /** Successfully completed job. The detected screen type is authoritative. */
  final case class Succeeded(
      id: OcrJobId,
      draftId: OcrDraftId,
      imageId: ImageId,
      imageLocation: StoredImageLocation,
      requestedScreenType: ScreenType,
      succeededDetectedScreenType: ScreenType,
      attemptCount: Int,
      succeededWorkerId: Option[String],
      succeededStartedAt: Instant,
      succeededFinishedAt: Instant,
      succeededDurationMs: Int,
      createdAt: Instant,
      updatedAt: Instant,
  ) extends OcrJob:
    val status: OcrJobStatus = OcrJobStatus.Succeeded

  /** Job that has terminated with a failure. Always has [[OcrFailure]] populated. */
  final case class Failed(
      id: OcrJobId,
      draftId: OcrDraftId,
      imageId: ImageId,
      imageLocation: StoredImageLocation,
      requestedScreenType: ScreenType,
      failedDetectedScreenType: Option[ScreenType],
      attemptCount: Int,
      failedWorkerId: Option[String],
      failedFailure: OcrFailure,
      failedStartedAt: Option[Instant],
      failedFinishedAt: Instant,
      failedDurationMs: Option[Int],
      createdAt: Instant,
      updatedAt: Instant,
  ) extends OcrJob:
    val status: OcrJobStatus = OcrJobStatus.Failed

  /** Cancelled job; only queued jobs may transition here. */
  final case class Cancelled(
      id: OcrJobId,
      draftId: OcrDraftId,
      imageId: ImageId,
      imageLocation: StoredImageLocation,
      requestedScreenType: ScreenType,
      attemptCount: Int,
      cancelledFinishedAt: Instant,
      createdAt: Instant,
      updatedAt: Instant,
  ) extends OcrJob:
    val status: OcrJobStatus = OcrJobStatus.Cancelled

end OcrJob
