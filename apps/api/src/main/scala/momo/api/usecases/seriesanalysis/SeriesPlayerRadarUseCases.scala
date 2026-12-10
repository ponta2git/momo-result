package momo.api.usecases.seriesanalysis

import momo.api.domain.ids.AccountId
import momo.api.domain.{
  SeriesPlayerRadarCommand as Command,
  SeriesPlayerRadarManualInput,
  SeriesPlayerRadarOperation
}
import momo.api.errors.AppError
import momo.api.repositories.SeriesPlayerRadarRepository
import momo.api.util.Sha256

final class SeriesPlayerRadarReads[F[_]](repository: SeriesPlayerRadarRepository[F]):
  export repository.{radarState, radarHistory, radarRevision, radarPreview, radarOperation}

final class RequestSeriesPlayerRadarOperation[F[_]](
    repository: SeriesPlayerRadarRepository[F]
):
  def run(
      command: Command,
      requestedBy: AccountId,
      idempotencyKey: String,
  ): F[Either[AppError, SeriesPlayerRadarOperation]] =
    repository.requestRadarOperation(
      command,
      requestedBy,
      Sha256.hexUtf8(idempotencyKey),
      fingerprint(command)
    )

  // Preserve the positional wire encoding used by previously saved operations.
  private def fingerprint(command: Command): String =
    // The common slots are candidate, preview, expected basis, origin and evidence, in that order.
    val operationFields = command match
      case _: Command.Candidate => List.fill(5)(None)
      case c: Command.Manual =>
        List(
          None,
          None,
          c.expectedCurrentBasisId,
          None,
          None,
          c.expectedCandidateId,
          Some(c.sourceBasisId),
          c.sourceCandidateId,
          Some(encodeManual(c.manualInput))
        )
      case Command.Preview(_, candidate) => List(Some(candidate), None, None, None, None)
      case Command.Apply(_, candidate, preview, basis) =>
        List(Some(candidate), Some(preview), basis, None, None)
      case Command.Withdraw(_, candidate, origin) => List(Some(candidate), None, None, origin, None)
      case Command.Restore(_, basis) => List(None, None, basis, None, None)
      case Command.Acknowledge(_, evidence) => List(None, None, None, None, Some(evidence))
      case Command.Retry(_, origin) => List(None, None, None, Some(origin), None)
    val all = Some(command.gameTitleId.value) :: Some(command.kind.wire) :: operationFields
    Sha256.hexUtf8(all.map(_.fold("-")(value => s"${value.length}:$value")).mkString("|"))

  private def encodeManual(input: SeriesPlayerRadarManualInput): String =
    input.axes.map(axis =>
      axis.axisId + ":" + axis.thresholds.map(java.lang.Double.toHexString).mkString(",")
    ).mkString("|") + input.achievementCurve.fold("")(curve =>
      "|achievementPoints:" + curve.pointThresholds.map(java.lang.Double.toHexString).mkString(",")
    )
