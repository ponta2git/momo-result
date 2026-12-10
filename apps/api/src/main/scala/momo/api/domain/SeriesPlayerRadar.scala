package momo.api.domain

import java.time.Instant

import momo.api.domain.ids.GameTitleId
import momo.api.errors.AppError

enum SeriesPlayerRadarOperationKind(val wire: String) derives CanEqual:
  case Candidate extends SeriesPlayerRadarOperationKind("candidate")
  case Manual extends SeriesPlayerRadarOperationKind("manual")
  case Preview extends SeriesPlayerRadarOperationKind("preview")
  case Apply extends SeriesPlayerRadarOperationKind("apply")
  case Withdraw extends SeriesPlayerRadarOperationKind("withdraw")
  case Restore extends SeriesPlayerRadarOperationKind("restore")
  case Acknowledge extends SeriesPlayerRadarOperationKind("acknowledge")
  case Retry extends SeriesPlayerRadarOperationKind("retry")

object SeriesPlayerRadarOperationKind:
  def fromWire(value: String): Option[SeriesPlayerRadarOperationKind] = values.find(_.wire == value)

final case class SeriesPlayerRadarManualAxis(axisId: String, thresholds: List[Double])
final case class SeriesPlayerRadarAchievementCurve(pointThresholds: List[Double]):
  def valid: Boolean = pointThresholds.size == 9 &&
    pointThresholds.forall(value => value.isFinite && value >= 0 && value <= 102400) &&
    pointThresholds.sliding(2).forall {
      case List(left, right) => left < right
      case _ => true
    }

/** A normalized manual input can be constructed only after checking the complete set of axes. */
final case class SeriesPlayerRadarManualInput private (
    axes: List[SeriesPlayerRadarManualAxis],
    achievementCurve: Option[SeriesPlayerRadarAchievementCurve],
)

object SeriesPlayerRadarManualInput:
  private val axisIds = List(
    "averageRank",
    "revenueP90",
    "revenueAverage",
    "totalAssetsP10",
    "totalAssetsMedian",
    "totalAssetsP90"
  )

  def from(
      axes: List[SeriesPlayerRadarManualAxis],
      achievementCurve: Option[SeriesPlayerRadarAchievementCurve],
  ): Either[AppError, SeriesPlayerRadarManualInput] =
    val valid = achievementCurve.forall(_.valid) && axes.map(_.axisId) == axisIds &&
      axes.forall { axis =>
        val bounds = axis.thresholds
        bounds.size == 9 && bounds.forall(_.isFinite) &&
        bounds.sliding(2).forall {
          case List(left, right) =>
            if axis.axisId == "averageRank" then left > right else left < right
          case _ => true
        } && (axis.axisId != "averageRank" || bounds.lastOption.exists(_ >= 1))
      }
    Either.cond(
      valid,
      SeriesPlayerRadarManualInput(
        achievementCurve = achievementCurve.map(curve =>
          curve.copy(pointThresholds =
            curve.pointThresholds.map(bound => if bound == 0 then 0.0 else bound)
          )
        ),
        axes =
          axes.map(axis =>
            axis.copy(thresholds = axis.thresholds.map(bound => if bound == 0 then 0.0 else bound))
          )
      ),
      AppError.ValidationFailed(
        "Manual radar boundaries require the six axes in order, nine finite strictly ordered values per axis, and an average-rank 10-point boundary of at least 1. Achievement points require nine finite, strictly increasing values between 0 and 102400."
      )
    )

/** Commands accepted for a new operation. Persisted retry state is owned by the repository. */
enum SeriesPlayerRadarCommand(val kind: SeriesPlayerRadarOperationKind):
  def gameTitleId: GameTitleId

  case Candidate(gameTitleId: GameTitleId)
      extends SeriesPlayerRadarCommand(SeriesPlayerRadarOperationKind.Candidate)
  case Manual(
      gameTitleId: GameTitleId,
      sourceBasisId: String,
      manualInput: SeriesPlayerRadarManualInput,
      sourceCandidateId: Option[String] = None,
      expectedCandidateId: Option[String] = None,
      expectedCurrentBasisId: Option[String] = None,
  ) extends SeriesPlayerRadarCommand(SeriesPlayerRadarOperationKind.Manual)
  case Preview(gameTitleId: GameTitleId, candidateId: String)
      extends SeriesPlayerRadarCommand(SeriesPlayerRadarOperationKind.Preview)
  case Apply(
      gameTitleId: GameTitleId,
      candidateId: String,
      previewId: String,
      expectedCurrentBasisId: Option[String]
  ) extends SeriesPlayerRadarCommand(SeriesPlayerRadarOperationKind.Apply)
  case Withdraw(
      gameTitleId: GameTitleId,
      candidateId: String,
      originOperationId: Option[String] = None
  ) extends SeriesPlayerRadarCommand(SeriesPlayerRadarOperationKind.Withdraw)
  case Restore(gameTitleId: GameTitleId, expectedCurrentBasisId: Option[String])
      extends SeriesPlayerRadarCommand(SeriesPlayerRadarOperationKind.Restore)
  case Acknowledge(gameTitleId: GameTitleId, evidenceKey: String)
      extends SeriesPlayerRadarCommand(SeriesPlayerRadarOperationKind.Acknowledge)
  case Retry(gameTitleId: GameTitleId, originOperationId: String)
      extends SeriesPlayerRadarCommand(SeriesPlayerRadarOperationKind.Retry)

final case class SeriesPlayerRadarHistoryRequest(
    gameTitleId: Option[GameTitleId],
    limit: Int,
    cursor: Option[String],
)

final case class SeriesPlayerRadarOperation(
    operationId: String,
    gameTitleId: GameTitleId,
    kind: String,
    status: String,
    candidateId: Option[String],
    previewId: Option[String],
    basisId: Option[String],
    originOperationId: Option[String],
    safeFailureCode: Option[String],
    requestedAt: Instant,
    finishedAt: Option[Instant],
)

final case class SeriesPlayerRadarPreviewRequest(
    gameTitleId: GameTitleId,
    previewId: String,
    scope: SeriesAnalysisScope,
)

/** API projection of validated Worker-owned JSON. It contains no private calculation snapshot. */
final case class SeriesPlayerRadarDocument(payload: Array[Byte])
