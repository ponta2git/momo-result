package momo.api.usecases.matchdrafts

import java.time.Instant

import cats.Monad
import cats.data.EitherT
import cats.syntax.all.*

import momo.api.domain.ids.*
import momo.api.domain.{MatchDraft, MatchDraftEdit, MatchDraftStatus}
import momo.api.errors.AppError
import momo.api.repositories.{
  EntityReferenceResolver,
  GameTitlesRepository,
  HeldEventsRepository,
  MapMastersRepository,
  MatchDraftUpdateResult,
  MatchDraftsRepository,
  SeasonMastersRepository
}
import momo.api.usecases.common.{MatchReferenceValidation, ReferenceNormalization, UseCaseField}
import momo.api.usecases.syntax.UseCaseSyntax.*

final case class UpdateMatchDraftCommand(
    heldEventId: Option[HeldEventId],
    matchNoInEvent: Option[Int],
    gameTitleId: Option[GameTitleId],
    layoutFamily: Option[String],
    seasonMasterId: Option[SeasonMasterId],
    ownerMemberId: Option[MemberId],
    mapMasterId: Option[MapMasterId],
    playedAt: Option[Instant],
    status: Option[MatchDraftStatus],
)

final class UpdateMatchDraft[F[_]: Monad](
    heldEvents: HeldEventsRepository[F],
    gameTitles: GameTitlesRepository[F],
    mapMasters: MapMastersRepository[F],
    seasonMasters: SeasonMastersRepository[F],
    matchDrafts: MatchDraftsRepository[F],
    now: F[Instant],
    references: Option[EntityReferenceResolver[F]] = None,
):
  private val referenceValidation =
    MatchReferenceValidation(heldEvents, gameTitles, mapMasters, seasonMasters)

  def run(
      draftId: MatchDraftId,
      command: UpdateMatchDraftCommand,
      actorAccountId: AccountId,
  ): F[Either[AppError, MatchDraft]] = ReferenceNormalization.updateDraft(
    command,
    references.getOrElse(EntityReferenceResolver.preserve[F])
  )
    .flatMap(normalized => runResolved(draftId, normalized, actorAccountId))

  private def runResolved(
      draftId: MatchDraftId,
      command: UpdateMatchDraftCommand,
      actorAccountId: AccountId
  ): F[Either[AppError, MatchDraft]] = (for
    existing <- matchDrafts.find(draftId).orNotFound("match draft", draftId.value)
    _ <- EitherT.cond[F](
      existing.createdByAccountId == actorAccountId,
      (),
      AppError.Forbidden("Only the creator can update this match draft."),
    )
    _ <- EitherT.cond[F](
      MatchDraftStatus.userEditable(existing.status).isDefined,
      (),
      AppError.Conflict(s"match draft in status=${existing.status.wire} cannot be edited."),
    )
    matchNoInEvent <-
      EitherT.fromEither[F](UseCaseField.optionalMatchNoInEvent(command.matchNoInEvent))
    layoutFamily <- EitherT
      .fromEither[F](
        UseCaseField.optionalLayoutFamily(command.layoutFamily.orElse(existing.layoutFamily))
      )
    refs = MatchReferenceValidation.Input(
      heldEventId = command.heldEventId.orElse(existing.heldEventId),
      gameTitleId = command.gameTitleId.orElse(existing.gameTitleId),
      mapMasterId = command.mapMasterId.orElse(existing.mapMasterId),
      seasonMasterId = command.seasonMasterId.orElse(existing.seasonMasterId),
    )
    _ <- referenceValidation.validateOptional(refs)
    requested = command.status.getOrElse(existing.status)
    status <- EitherT.fromOption[F][AppError, MatchDraftStatus.UserEditable](
      MatchDraftStatus.userEditable(requested),
      AppError.Conflict(s"status ${requested.wire} cannot be set from this endpoint."),
    )
    at <- EitherT.liftF(now)
    edit = MatchDraftEdit(
      draftId = existing.id,
      actorAccountId = actorAccountId,
      expectedUpdatedAt = existing.updatedAt,
      updatedAt = at,
      status = status,
      heldEventId = refs.heldEventId,
      matchNoInEvent = matchNoInEvent.orElse(existing.matchNoInEvent),
      gameTitleId = refs.gameTitleId,
      layoutFamily = layoutFamily,
      seasonMasterId = refs.seasonMasterId,
      ownerMemberId = command.ownerMemberId.orElse(existing.ownerMemberId),
      mapMasterId = refs.mapMasterId,
      playedAt = command.playedAt.orElse(existing.playedAt),
    )
    saved <- EitherT.liftF(matchDrafts.update(edit))
    _ <- EitherT.fromEither[F](saved match
      case MatchDraftUpdateResult.Updated => Right(())
      case MatchDraftUpdateResult.NotEditableOrChanged =>
        Left(AppError.Conflict(
          "match draft was changed to a terminal status before the update could be saved."
        ))
      case MatchDraftUpdateResult.PrerequisitesChanged =>
        Left(AppError.Conflict("Match draft prerequisites changed before the update completed.")))
  yield edit.applyTo(existing.common)).value
