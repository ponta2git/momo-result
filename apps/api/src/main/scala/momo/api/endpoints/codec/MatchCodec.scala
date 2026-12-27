package momo.api.endpoints.codec

import java.time.Instant
import java.time.format.DateTimeParseException

import cats.syntax.all.*
import io.circe.syntax.*

import momo.api.domain.ids.*
import momo.api.domain.{IncidentCounts, MatchNoteBody, MatchNoteVersion, PlayerResult}
import momo.api.endpoints.{
  ConfirmMatchRequest,
  PlayerResultRequest,
  ReplaceMatchNoteRequest,
  UpdateMatchRequest
}
import momo.api.errors.AppError
import momo.api.repositories.OcrInsightReservation
import momo.api.usecases.matches.{
  ConfirmMatchCommand,
  MatchDraftRefs,
  ReplaceMatchNoteCommand,
  UpdateMatchCommand
}
import momo.api.util.{IdempotencyKey, Sha256}

/** DTO ↔ usecase command conversions for `MatchesEndpoints`. */
object MatchCodec:
  private def parseInstant(field: String, value: String): Either[AppError, Instant] = Either
    .catchOnly[DateTimeParseException](Instant.parse(value))
    .leftMap(_ => AppError.ValidationFailed(s"$field must be ISO8601 instant."))

  def toPlayerResult(player: PlayerResultRequest): Either[AppError, PlayerResult.Input] = BoundaryId
    .required("players.memberId", player.memberId)(MemberId.fromString).map { memberId =>
      PlayerResult.Input(
        memberId = memberId,
        playOrder = player.playOrder,
        rank = player.rank,
        totalAssetsManYen = player.totalAssetsManYen,
        revenueManYen = player.revenueManYen,
        incidents = IncidentCounts.Input(
          destination = player.incidents.destination,
          plusStation = player.incidents.plusStation,
          minusStation = player.incidents.minusStation,
          cardStation = player.incidents.cardStation,
          cardShop = player.incidents.cardShop,
          suriNoGinji = player.incidents.suriNoGinji,
        ),
      )
    }

  def toConfirmCommand(
      request: ConfirmMatchRequest,
      idempotencyKey: Option[String],
  ): Either[AppError, ConfirmMatchCommand] =
    for
      heldEventId <- BoundaryId.required("heldEventId", request.heldEventId)(HeldEventId.fromString)
      gameTitleId <- BoundaryId.required("gameTitleId", request.gameTitleId)(GameTitleId.fromString)
      seasonMasterId <- BoundaryId
        .required("seasonMasterId", request.seasonMasterId)(SeasonMasterId.fromString)
      ownerMemberId <- BoundaryId
        .required("ownerMemberId", request.ownerMemberId)(MemberId.fromString)
      mapMasterId <- BoundaryId.required("mapMasterId", request.mapMasterId)(MapMasterId.fromString)
      matchDraftId <- BoundaryId
        .optional("matchDraftId", request.matchDraftId)(MatchDraftId.fromString)
      playedAt <- parseInstant("playedAt", request.playedAt)
      totalAssetsDraftId <- BoundaryId
        .optional("draftIds.totalAssets", request.draftIds.totalAssets)(OcrDraftId.fromString)
      revenueDraftId <- BoundaryId
        .optional("draftIds.revenue", request.draftIds.revenue)(OcrDraftId.fromString)
      incidentLogDraftId <- BoundaryId
        .optional("draftIds.incidentLog", request.draftIds.incidentLog)(OcrDraftId.fromString)
      players <- request.players.traverse(toPlayerResult)
      noteBody <- request.noteBody.fold(Right(None))(MatchNoteBody.fromString)
        .leftMap(AppError.ValidationFailed.apply)
      achievements <- AchievementCodec.additions(request.achievements.getOrElse(Nil))
      reservation <- request.reserveInsight.filter(identity).traverse { _ =>
        idempotencyKey.filterNot(_.isBlank).toRight(
          AppError.ValidationFailed("Idempotency-Key is required for reserveInsight.")
        ).map { key =>
          OcrInsightReservation(
            Sha256.hexUtf8("POST /api/matches\u001f" + IdempotencyKey.canonical(key)),
            Sha256.hexUtf8(request.asJson.noSpacesSortKeys),
          )
        }
      }
    yield ConfirmMatchCommand(
      heldEventId = heldEventId,
      matchNoInEvent = request.matchNoInEvent,
      gameTitleId = gameTitleId,
      seasonMasterId = seasonMasterId,
      ownerMemberId = ownerMemberId,
      mapMasterId = mapMasterId,
      playedAt = playedAt,
      matchDraftId = matchDraftId,
      draftRefs = MatchDraftRefs(
        totalAssets = totalAssetsDraftId,
        revenue = revenueDraftId,
        incidentLog = incidentLogDraftId,
      ),
      players = players,
      noteBody = noteBody,
      achievements = achievements,
      reservation = reservation,
    )

  def toReplaceNoteCommand(
      request: ReplaceMatchNoteRequest
  ): Either[AppError, ReplaceMatchNoteCommand] =
    for
      body <- request.body.fold(Right(None))(MatchNoteBody.fromString)
        .leftMap(AppError.ValidationFailed.apply)
      version <- MatchNoteVersion.fromWire(request.expectedVersion)
        .leftMap(AppError.ValidationFailed.apply)
    yield ReplaceMatchNoteCommand(body, version)

  def toUpdateCommand(request: UpdateMatchRequest): Either[AppError, UpdateMatchCommand] =
    for
      expectedVersion <- AchievementCodec.requiredMatchVersion(request.expectedVersion)
      heldEventId <- BoundaryId.required("heldEventId", request.heldEventId)(HeldEventId.fromString)
      gameTitleId <- BoundaryId.required("gameTitleId", request.gameTitleId)(GameTitleId.fromString)
      seasonMasterId <- BoundaryId
        .required("seasonMasterId", request.seasonMasterId)(SeasonMasterId.fromString)
      ownerMemberId <- BoundaryId
        .required("ownerMemberId", request.ownerMemberId)(MemberId.fromString)
      mapMasterId <- BoundaryId.required("mapMasterId", request.mapMasterId)(MapMasterId.fromString)
      playedAt <- parseInstant("playedAt", request.playedAt)
      totalAssetsDraftId <- BoundaryId
        .optional("draftIds.totalAssets", request.draftIds.totalAssets)(OcrDraftId.fromString)
      revenueDraftId <- BoundaryId
        .optional("draftIds.revenue", request.draftIds.revenue)(OcrDraftId.fromString)
      incidentLogDraftId <- BoundaryId
        .optional("draftIds.incidentLog", request.draftIds.incidentLog)(OcrDraftId.fromString)
      players <- request.players.traverse(toPlayerResult)
      achievements <- AchievementCodec.additions(request.achievements.getOrElse(Nil))
    yield UpdateMatchCommand(
      heldEventId = heldEventId,
      matchNoInEvent = request.matchNoInEvent,
      gameTitleId = gameTitleId,
      seasonMasterId = seasonMasterId,
      ownerMemberId = ownerMemberId,
      mapMasterId = mapMasterId,
      playedAt = playedAt,
      draftRefs = MatchDraftRefs(
        totalAssets = totalAssetsDraftId,
        revenue = revenueDraftId,
        incidentLog = incidentLogDraftId,
      ),
      players = players,
      expectedVersion = expectedVersion,
      achievements = achievements,
    )
end MatchCodec
