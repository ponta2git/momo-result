package momo.api.usecases.matches

import java.time.Instant

import cats.Monad
import cats.data.EitherT
import cats.syntax.all.*

import momo.api.domain.ids.*
import momo.api.domain.{
  AddMatchAchievement,
  MatchDraftConfirmability,
  MatchNote,
  MatchNoteBody,
  MatchNoteVersion,
  MatchPolicy,
  MatchRecord,
  OcrLayoutFamily,
  PlayerResult
}
import momo.api.errors.AppError
import momo.api.repositories.{
  EntityReferenceResolver,
  GameTitlesRepository,
  HeldEventsRepository,
  InsightReservationStatus,
  MapMastersRepository,
  MatchConfirmationRepository,
  MatchConfirmationResult,
  MatchDraftConfirmation,
  MatchDraftsRepository,
  MatchesRepository,
  OcrInsightReservation,
  SeasonMastersRepository
}
import momo.api.usecases.common.{MatchReferenceValidation, ReferenceNormalization}
import momo.api.usecases.syntax.UseCaseSyntax.*

final case class MatchDraftRefs(
    totalAssets: Option[OcrDraftId],
    revenue: Option[OcrDraftId],
    incidentLog: Option[OcrDraftId],
)

final case class ConfirmMatchCommand(
    heldEventId: HeldEventId,
    matchNoInEvent: Int,
    gameTitleId: GameTitleId,
    seasonMasterId: SeasonMasterId,
    ownerMemberId: MemberId,
    mapMasterId: MapMasterId,
    playedAt: Instant,
    matchDraftId: Option[MatchDraftId],
    draftRefs: MatchDraftRefs,
    players: List[PlayerResult.Input],
    noteBody: Option[MatchNoteBody] = None,
    achievements: List[AddMatchAchievement] = Nil,
    reservation: Option[OcrInsightReservation] = None,
)

final case class ConfirmedMatch(record: MatchRecord, reservation: Option[InsightReservationStatus])

final class ConfirmMatch[F[_]: Monad](
    heldEvents: HeldEventsRepository[F],
    matches: MatchesRepository[F],
    matchDrafts: MatchDraftsRepository[F],
    confirmations: MatchConfirmationRepository[F],
    gameTitles: GameTitlesRepository[F],
    mapMasters: MapMastersRepository[F],
    seasonMasters: SeasonMastersRepository[F],
    now: F[Instant],
    nextId: F[MatchId],
    allowedMemberIds: F[Set[MemberId]],
    references: Option[EntityReferenceResolver[F]] = None,
):
  import ConfirmMatch.*

  private val inputValidation = MatchInputValidation(
    MatchReferenceValidation(heldEvents, gameTitles, mapMasters, seasonMasters)
  )

  def run(
      command: ConfirmMatchCommand,
      createdBy: AccountId,
      playerMemberId: Option[MemberId],
  ): F[Either[AppError, ConfirmedMatch]] = ReferenceNormalization.confirm(
    command,
    references.getOrElse(EntityReferenceResolver.preserve[F])
  )
    .flatMap(normalized => runResolved(normalized, createdBy, playerMemberId))

  private def runResolved(
      command: ConfirmMatchCommand,
      createdBy: AccountId,
      playerMemberId: Option[MemberId]
  ): F[Either[AppError, ConfirmedMatch]] = (for
    allowed <- EitherT.liftF(allowedMemberIds)
    validation <- inputValidation.validate(
      MatchPolicy.Input(
        heldEventId = command.heldEventId,
        matchNoInEvent = command.matchNoInEvent,
        gameTitleId = command.gameTitleId,
        seasonMasterId = command.seasonMasterId,
        ownerMemberId = command.ownerMemberId,
        mapMasterId = command.mapMasterId,
        players = command.players,
      ),
      allowed,
    )
    (validated, title) = validation
    duplicate <- EitherT.liftF(matches.existsMatchNo(command.heldEventId, validated.matchNoInEvent))
    _ <- EitherT.fromEither[F](
      if duplicate then
        Left(AppError.Conflict(s"matchNoInEvent ${command
            .matchNoInEvent} already exists for held event ${command.heldEventId.value}."))
      else Right(())
    )
    id <- EitherT.liftF(nextId)
    createdAt <- EitherT.liftF(now)
    record = toMatchRecord(
      id,
      createdAt,
      command.playedAt,
      title.layoutFamily,
      createdBy,
      playerMemberId,
      command,
      validated,
    )
    maybeDraft <- command.matchDraftId match
      case None => EitherT.rightT[F, AppError](Option.empty[momo.api.domain.MatchDraft])
      case Some(draftId) => matchDrafts.find(draftId).orNotFound("match draft", draftId.value)
          .flatMap { draft =>
            EitherT.fromEither[F](validateDraftForConfirm(draft, command.draftRefs))
              .map(_ => Some(draft))
          }
    _ <- EitherT.fromEither[F](Either.cond(
      command.reservation.isEmpty || (
        title.layoutFamily == OcrLayoutFamily.Momotetsu2.wire &&
          maybeDraft.exists(draft =>
            draft.gameTitleId.contains(record.gameTitleId) &&
              draft.ocrDraftIds.nonEmpty &&
              draft.layoutFamily.forall(value =>
                OcrLayoutFamily.fromLegacy(value).contains(OcrLayoutFamily.Momotetsu2)
              )
          )
      ),
      (),
      AppError.ValidationFailed("reserveInsight requires a matching Momotetsu 2 OCR draft."),
    ))
    confirmation <- EitherT(
      confirmations.confirm(
        record,
        maybeDraft.map(draft =>
          MatchDraftConfirmation.from(draft).copy(reservation = command.reservation)
        ),
        createdAt,
        command.achievements
      )
    )
    receipt <- EitherT.fromEither[F](
      confirmation match
        case MatchConfirmationResult.Confirmed => Right(None)
        case MatchConfirmationResult.ConfirmedWithReservation(result) => Right(Some(result))
        case MatchConfirmationResult.DraftSnapshotMismatch =>
          Left(AppError.Conflict("Failed to confirm match from the draft."))
    )
  yield ConfirmedMatch(record, receipt)).value

object ConfirmMatch:
  private def toMatchRecord(
      id: MatchId,
      createdAt: Instant,
      playedAt: Instant,
      layoutFamily: String,
      createdByAccountId: AccountId,
      createdByMemberId: Option[MemberId],
      command: ConfirmMatchCommand,
      validated: MatchRecord.ValidatedInput,
  ): MatchRecord = MatchRecord(
    id = id,
    heldEventId = validated.heldEventId,
    matchNoInEvent = validated.matchNoInEvent,
    gameTitleId = validated.gameTitleId,
    layoutFamily = layoutFamily,
    seasonMasterId = validated.seasonMasterId,
    ownerMemberId = validated.ownerMemberId,
    mapMasterId = validated.mapMasterId,
    playedAt = playedAt,
    totalAssetsDraftId = command.draftRefs.totalAssets,
    revenueDraftId = command.draftRefs.revenue,
    incidentLogDraftId = command.draftRefs.incidentLog,
    players = validated.players,
    createdByAccountId = createdByAccountId,
    createdByMemberId = createdByMemberId,
    createdAt = createdAt,
    note = command.noteBody.fold(MatchNote.Empty)(body =>
      MatchNote(
        Some(body),
        MatchNoteVersion.Initial.next,
        Some(createdByAccountId),
        Some(createdAt)
      )
    ),
  )

  private def validateDraftForConfirm(
      draft: momo.api.domain.MatchDraft,
      draftRefs: MatchDraftRefs,
  ): Either[AppError, Unit] =
    MatchDraftConfirmability.validate(
      draft,
      draftRefs.totalAssets,
      draftRefs.revenue,
      draftRefs.incidentLog,
    ).leftMap {
      case MatchDraftConfirmability.Rejection.Status(status) =>
        AppError.Conflict(s"match draft in status=${status.wire} cannot be confirmed.")
      case MatchDraftConfirmability.Rejection.TotalAssetsReference =>
        AppError.ValidationFailed("draftIds.totalAssets does not match the match draft snapshot.")
      case MatchDraftConfirmability.Rejection.RevenueReference =>
        AppError.ValidationFailed("draftIds.revenue does not match the match draft snapshot.")
      case MatchDraftConfirmability.Rejection.IncidentLogReference =>
        AppError.ValidationFailed("draftIds.incidentLog does not match the match draft snapshot.")
    }
