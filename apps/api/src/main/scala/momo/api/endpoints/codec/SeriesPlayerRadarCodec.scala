package momo.api.endpoints.codec

import cats.syntax.all.*

import momo.api.domain.*
import momo.api.domain.{SeriesPlayerRadarCommand as Command, SeriesPlayerRadarOperationKind as Kind}
import momo.api.endpoints.SeriesPlayerRadarOperationRequest
import momo.api.errors.AppError

object SeriesPlayerRadarCodec:
  def opaqueId(field: String, value: String): Either[AppError, String] = BoundaryId
    .nonBlank(field, value).flatMap(id =>
      Either.cond(
        id.matches("^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),
        id,
        AppError.ValidationFailed(s"$field is invalid."),
      )
    )

  def command(value: SeriesPlayerRadarOperationRequest)
      : Either[AppError, SeriesPlayerRadarCommand] =
    for
      title <- SeriesAnalysisCodec.gameTitleId(value.gameTitleId)
      kind <- Kind.fromWire(value.kind)
        .toRight(AppError.ValidationFailed("Unknown radar operation kind."))
      candidate <- value.candidateId.traverse(opaqueId("candidateId", _))
      preview <- value.previewId.traverse(opaqueId("previewId", _))
      basis <- value.expectedCurrentBasisId.traverse(opaqueId("expectedCurrentBasisId", _))
      origin <- value.originOperationId.traverse(opaqueId("originOperationId", _))
      evidence <- value.evidenceKey.traverse(opaqueId("evidenceKey", _))
      expectedCandidate <- value.expectedCandidateId.traverse(opaqueId("expectedCandidateId", _))
      sourceBasis <- value.sourceBasisId.traverse(opaqueId("sourceBasisId", _))
      sourceCandidate <- value.sourceCandidateId.traverse(opaqueId("sourceCandidateId", _))
      manual <- value.manualInput.traverse(input =>
        SeriesPlayerRadarManualInput.from(
          input.axes.map(axis => SeriesPlayerRadarManualAxis(axis.axisId, axis.thresholds)),
          input.achievementCurve.map(curve =>
            SeriesPlayerRadarAchievementCurve(curve.pointThresholds)
          ),
        )
      )
      command <- {
        // All other supplied fields must be rejected, even if the selected command does not use them.
        val supplied = List(
          "candidateId" -> candidate,
          "previewId" -> preview,
          "expectedCurrentBasisId" -> basis,
          "originOperationId" -> origin,
          "evidenceKey" -> evidence,
          "expectedCandidateId" -> expectedCandidate,
          "sourceBasisId" -> sourceBasis,
          "sourceCandidateId" -> sourceCandidate,
          "manualInput" -> manual,
        ).collect { case (name, Some(_)) => name }.toSet
        def only(allowed: String*)(build: => Option[Command]): Option[Command] =
          if supplied.subsetOf(allowed.toSet) then build else None
        val decoded = kind match
          case Kind.Candidate => only()(Some(Command.Candidate(title)))
          case Kind.Manual =>
            only(
              "sourceBasisId",
              "manualInput",
              "sourceCandidateId",
              "expectedCandidateId",
              "expectedCurrentBasisId"
            )(
              (
                sourceBasis,
                manual
              ).mapN(Command.Manual(title, _, _, sourceCandidate, expectedCandidate, basis))
            )
          case Kind.Preview => only("candidateId")(candidate.map(Command.Preview(title, _)))
          case Kind.Apply => only("candidateId", "previewId", "expectedCurrentBasisId")(
              (candidate, preview).mapN(Command.Apply(title, _, _, basis))
            )
          case Kind.Withdraw => only(
              "candidateId",
              "originOperationId"
            )(candidate.map(Command.Withdraw(title, _, origin)))
          case Kind.Restore => only("expectedCurrentBasisId")(Some(Command.Restore(title, basis)))
          case Kind.Acknowledge => only("evidenceKey")(evidence.map(Command.Acknowledge(title, _)))
          case Kind.Retry => only("originOperationId")(origin.map(Command.Retry(title, _)))
        decoded.toRight(
          AppError.ValidationFailed(s"Invalid fields for radar ${kind.wire} operation.")
        )
      }
    yield command
