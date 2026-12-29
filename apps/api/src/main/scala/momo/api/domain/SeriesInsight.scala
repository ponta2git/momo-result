package momo.api.domain

import momo.api.domain.ids.GameTitleId
import momo.api.errors.AppError

/** Intake contracts only. A quote never authorizes a send or reserves a monthly balance. */
object SeriesInsight:
  final case class Configure(
      gameTitleId: GameTitleId,
      expectedVersion: Option[String],
      ocrEnabled: Boolean,
      manualEnabled: Boolean,
      dispatchEnabled: Boolean,
      readingEnabled: Boolean,
      confirmUpgrade: Boolean = false,
  ):
    def enablesNewFeatures(current: Controls): Boolean = (ocrEnabled && !current.ocrEnabled) ||
      (manualEnabled && !current.manualEnabled) ||
      (dispatchEnabled && !current.dispatchEnabled) || (readingEnabled && !current.readingEnabled)

  final case class Controls(
      version: Option[String],
      ocrEnabled: Boolean,
      manualEnabled: Boolean,
      dispatchEnabled: Boolean,
      readingEnabled: Boolean,
  )
  val disabled: Controls = Controls(None, false, false, false, false)

  final case class Request(
      gameTitleId: GameTitleId,
      mode: String,
      quote: String,
      confirmedTargets: Int,
      confirmedMaxMicros: Long,
      confirmRebuild: Boolean,
  )
  final case class ReservationEstimate(
      available: Boolean,
      targets: Int,
      maxMicros: Long,
      pendingReservation: Boolean,
      generating: Boolean,
  )
  object ReservationEstimate:
    val unavailable =
      ReservationEstimate(false, 0, 0L, pendingReservation = false, generating = false)
  final case class Accepted(requestId: String, status: String)
  final case class Budget(
      month: String,
      limitMicros: Long,
      reservedMicros: Long,
      spentMicros: Long,
      availableMicros: Long,
  )
  final case class Estimate(quote: String, targets: Int, maxMicros: Long, shortfallMicros: Long)
  final case class Batch(
      status: String,
      targets: Int,
      requiredMicros: Long,
      availableMicros: Option[Long],
      succeeded: Int,
      failed: Int,
      inProgress: Int,
      cancelled: Int,
      unknown: Int,
  )
  final case class Overview(
      controls: Controls,
      supported: Boolean,
      targets: Int,
      reusable: Int,
      inProgress: Int,
      fill: Estimate,
      rebuild: Estimate,
      budget: Budget,
      pendingRequests: Int,
      unknown: Int,
      blockingUnknown: Int,
      analysisStatus: String,
      latestRequestStatus: Option[String],
      latestBatch: Option[Batch],
      rebuildPending: Boolean,
      upgradeAvailable: Option[Boolean] = None,
  ):
    def validate(command: Request): Either[AppError, Unit] =
      val rebuilding = command.mode == "rebuild"
      val estimate = if rebuilding then rebuild else fill
      if !supported || !controls.manualEnabled then
        Left(AppError.Forbidden("Manual insight requests are disabled."))
      else if (!rebuilding && command.mode != "fill") || command.confirmRebuild != rebuilding then
        Left(AppError.ValidationFailed("Choose fill or explicitly confirm a rebuild."))
      else if targets == 0 then Left(AppError.Conflict("There are no matches to analyze."))
      else if analysisStatus == "unavailable" then
        Left(AppError.Conflict("A current analysis or a recalculation in progress is required."))
      else if command.quote != estimate.quote || command.confirmedTargets != estimate.targets ||
        command.confirmedMaxMicros != estimate.maxMicros
      then
        Left(AppError.Conflict("Review the updated insight estimate."))
      else if blockingUnknown > 0 then Left(AppError.Conflict("Resolve outstanding charges first."))
      else if rebuildPending ||
        (rebuilding &&
          (pendingRequests > 0 ||
            latestBatch.exists(b => b.status == "running" || b.status == "preparing")))
      then
        Left(AppError.Conflict("Another insight request is in progress."))
      else if estimate.shortfallMicros > 0 then
        Left(AppError.Conflict("The shared monthly budget is insufficient."))
      else Right(())
