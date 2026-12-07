package momo.api.adapters.inmemory

import cats.effect.{Ref, Sync}
import cats.syntax.all.*

import momo.api.domain.ids.*
import momo.api.domain.{
  HeldEventScope,
  MatchNoInEvent,
  MatchNote,
  MatchNoteBody,
  MatchNoteVersion,
  MatchRecord,
  MatchUpdate
}
import momo.api.errors.{AppError, AppException}
import momo.api.repositories.{MatchNotesRepository, ReplaceMatchNoteResult}

final class InMemoryMatchesRepository[F[_]: Sync] private (ref: Ref[F, Map[MatchId, MatchRecord]])
    extends MatchFixtureStore[F], MatchNotesRepository[F]:
  def create(record: MatchRecord): F[Unit] = ref.modify { current =>
    if current.contains(record.id) || containsMatchNo(current, record, excluding = None) then
      (current, Left(conflict(record)))
    else (current.updated(record.id, record), Right(()))
  }.flatMap(complete)

  override def update(
      id: MatchId,
      change: MatchUpdate,
      updatedAt: java.time.Instant,
  ): F[Either[AppError, MatchRecord]] = ref.modify { current =>
    current.get(id) match
      case None => (current, Left(AppError.NotFound("match", id.value)))
      case Some(existing) if change.expectedVersion.exists(_ != existing.analysisRevision) =>
        (current, Left(AppError.Conflict("The match changed. Refresh before saving.")))
      case Some(_) if change.achievements.nonEmpty =>
        (
          current,
          Left(AppError.ValidationFailed("Achievement persistence requires a PostgreSQL fixture."))
        )
      case Some(existing) =>
        val record = change.changedResult(existing).getOrElse(existing)
        if containsMatchNo(current, record, excluding = Some(id)) then
          (current, Left(conflictError(record)))
        else (current.updated(id, record), Right(record))
  }

  override def delete(id: MatchId, actor: Option[AccountId]): F[Boolean] = ref
    .modify(m => if m.contains(id) then (m - id, true) else (m, false))

  override def replace(
      matchId: MatchId,
      expectedVersion: MatchNoteVersion,
      body: Option[MatchNoteBody],
      updatedBy: AccountId,
      updatedAt: java.time.Instant,
  ): F[ReplaceMatchNoteResult] = ref.modify { current =>
    current.get(matchId) match
      case None => (current, ReplaceMatchNoteResult.NotFound)
      case Some(record) if record.note.version != expectedVersion =>
        (current, ReplaceMatchNoteResult.VersionConflict)
      case Some(record) if record.note.body == body =>
        (current, ReplaceMatchNoteResult.Unchanged(record.note))
      case Some(record) =>
        val note =
          MatchNote(Some(body).flatten, expectedVersion.next, Some(updatedBy), Some(updatedAt))
        (current.updated(matchId, record.copy(note = note)), ReplaceMatchNoteResult.Updated(note))
  }

  override def find(id: MatchId): F[Option[MatchRecord]] = ref.get.map(_.get(id))

  override def list(filter: MatchFixtureStore.ListFilter): F[List[MatchRecord]] = ref.get.map { m =>
    val filtered = m.values.filter { r =>
      filter.heldEventId.forall(_ == r.heldEventId) &&
      filter.gameTitleId.forall(_ == r.gameTitleId) &&
      filter.seasonMasterId.forall(_ == r.seasonMasterId) && filter.matchId.forall(_ == r.id)
    }.toList.sortBy(r => (-r.playedAt.toEpochMilli, -r.createdAt.toEpochMilli))
    filter.limit.fold(filtered)(filtered.take)
  }

  override def listByHeldEvent(heldEventId: HeldEventId): F[List[MatchRecord]] = ref.get
    .map(_.values.filter(_.heldEventId == heldEventId).toList.sortBy(_.matchNoInEvent.value))

  override def existsMatchNo(heldEventId: HeldEventId, matchNoInEvent: MatchNoInEvent): F[Boolean] =
    ref.get
      .map(_.values.exists(r => r.heldEventId == heldEventId && r.matchNoInEvent == matchNoInEvent))

  override def existsMatchNoExcept(
      heldEventId: HeldEventId,
      matchNoInEvent: MatchNoInEvent,
      excludeMatchId: MatchId,
  ): F[Boolean] = ref.get.map(_.values.exists(r =>
    r.heldEventId == heldEventId && r.matchNoInEvent == matchNoInEvent && r.id != excludeMatchId
  ))

  override def statsByHeldEvents(
      heldEventIds: List[HeldEventId]
  ): F[Map[HeldEventId, MatchFixtureStore.HeldEventStats]] = ref.get.map { records =>
    val ids = heldEventIds.toSet
    val grouped = records.values.filter(record => ids.contains(record.heldEventId)).toList
      .groupBy(_.heldEventId)
    heldEventIds.map { id =>
      val scoped = grouped.getOrElse(id, Nil)
      id -> MatchFixtureStore.HeldEventStats(
        matchCount = scoped.size,
        maxMatchNo = scoped.map(_.matchNoInEvent.value).maxOption.getOrElse(0),
        scopes = scoped.map(record =>
          HeldEventScope(Some(record.gameTitleId), Some(record.seasonMasterId))
        ).filter(_.isDefined).distinct,
      )
    }.toMap
  }

  private def containsMatchNo(
      current: Map[MatchId, MatchRecord],
      record: MatchRecord,
      excluding: Option[MatchId],
  ): Boolean = current.values.exists(r =>
    !excluding.contains(r.id) && r.heldEventId == record.heldEventId &&
      r.matchNoInEvent == record.matchNoInEvent
  )

  private def conflict(record: MatchRecord): AppException =
    new AppException(conflictError(record))

  private def conflictError(record: MatchRecord): AppError = AppError.Conflict(
    s"matchNoInEvent ${record.matchNoInEvent.value.toString} already exists for held event ${record
        .heldEventId.value}."
  )

  private def complete(result: Either[AppException, Unit]): F[Unit] = result match
    case Right(()) => Sync[F].unit
    case Left(error) => Sync[F].raiseError(error)

object InMemoryMatchesRepository:
  def create[F[_]: Sync]: F[InMemoryMatchesRepository[F]] = Ref
    .of[F, Map[MatchId, MatchRecord]](Map.empty).map(new InMemoryMatchesRepository(_))

  def withConfirmedDraftCleanup[F[_]: Sync](
      matches: InMemoryMatchesRepository[F],
      matchDrafts: InMemoryMatchDraftsRepository[F],
  ): MatchFixtureStore[F] = new MatchFixtureStore[F]:
    override def update(
        id: MatchId,
        change: MatchUpdate,
        updatedAt: java.time.Instant,
    ): F[Either[AppError, MatchRecord]] = matches.update(id, change, updatedAt)

    override def delete(id: MatchId, actor: Option[AccountId]): F[Boolean] =
      matches.delete(id, actor).flatTap {
        case true => matchDrafts.deleteConfirmedByMatchId(id).void
        case false => Sync[F].unit
      }

    override def find(id: MatchId): F[Option[MatchRecord]] = matches.find(id)

    override def list(filter: MatchFixtureStore.ListFilter): F[List[MatchRecord]] = matches
      .list(filter)

    override def listByHeldEvent(heldEventId: HeldEventId): F[List[MatchRecord]] = matches
      .listByHeldEvent(heldEventId)

    override def existsMatchNo(
        heldEventId: HeldEventId,
        matchNoInEvent: MatchNoInEvent,
    ): F[Boolean] = matches.existsMatchNo(heldEventId, matchNoInEvent)

    override def existsMatchNoExcept(
        heldEventId: HeldEventId,
        matchNoInEvent: MatchNoInEvent,
        excludeMatchId: MatchId,
    ): F[Boolean] = matches.existsMatchNoExcept(heldEventId, matchNoInEvent, excludeMatchId)

    override def statsByHeldEvents(
        heldEventIds: List[HeldEventId]
    ): F[Map[HeldEventId, MatchFixtureStore.HeldEventStats]] =
      matches.statsByHeldEvents(heldEventIds)
