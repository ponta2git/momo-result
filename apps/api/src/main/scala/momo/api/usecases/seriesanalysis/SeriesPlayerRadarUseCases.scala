package momo.api.usecases.seriesanalysis

import cats.Monad
import cats.syntax.all.*

import momo.api.domain.ids.AccountId
import momo.api.domain.{
  SeriesPlayerRadarCommand,
  SeriesPlayerRadarOperation,
  SeriesPlayerRadarOperationKind
}
import momo.api.errors.AppError
import momo.api.repositories.SeriesPlayerRadarRepository
import momo.api.util.Sha256

final class SeriesPlayerRadarReads[F[_]](repository: SeriesPlayerRadarRepository[F]):
  export repository.{radarState, radarHistory, radarRevision, radarPreview, radarOperation}

final class RequestSeriesPlayerRadarOperation[F[_]: Monad](
    repository: SeriesPlayerRadarRepository[F]
):
  def run(
      command: SeriesPlayerRadarCommand,
      requestedBy: AccountId,
      idempotencyKey: String,
  ): F[Either[AppError, SeriesPlayerRadarOperation]] = command.validated match
    case Left(error) => error.asLeft[SeriesPlayerRadarOperation].pure[F]
    case Right(validated) => repository.requestRadarOperation(
        validated,
        requestedBy,
        Sha256.hexUtf8(idempotencyKey),
        fingerprint(validated),
      )

  private def fingerprint(command: SeriesPlayerRadarCommand): String =
    val fields = List(
      Some(command.gameTitleId.value),
      Some(command.kind.wire),
      command.candidateId,
      command.previewId,
      command.expectedCurrentBasisId,
      command.originOperationId,
      command.evidenceKey,
    ) ++
      (if command.kind == SeriesPlayerRadarOperationKind.Manual then
         List(
           command.expectedCandidateId,
           command.sourceBasisId,
           command.sourceCandidateId,
           command.manualInput.map(input =>
             input.axes.map(axis =>
               axis.axisId + ":" + axis.thresholds.map(java.lang.Double.toHexString).mkString(",")
             ).mkString("|") + input.achievementCurve.fold("")(curve =>
               "|achievementPoints:" +
                 curve.pointThresholds.map(java.lang.Double.toHexString).mkString(",")
             )
           ),
         )
       else Nil)
    Sha256.hexUtf8(fields.map(_.fold("-")(value => s"${value.length}:$value")).mkString("|"))
