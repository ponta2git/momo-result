package momo.api.adapters.postgres

import cats.MonadThrow
import cats.syntax.all.*
import org.typelevel.doobie.*
import org.typelevel.doobie.enumerated.SqlState
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.sqlstate

import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.domain.MatchDraftStatus
import momo.api.domain.ids.MatchDraftId
import momo.api.errors.{AppError, AppException}

private[postgres] val RestrictViolationSqlState = "23001"

private[postgres] def isForeignKeyViolation(state: SqlState): Boolean =
  state.value == sqlstate.class23.FOREIGN_KEY_VIOLATION.value ||
    state.value == RestrictViolationSqlState

private[postgres] def isUniqueViolation(state: SqlState): Boolean = state.value ==
  sqlstate.class23.UNIQUE_VIOLATION.value

private[postgres] def appError[A](error: AppError): ConnectionIO[A] = MonadThrow[ConnectionIO]
  .raiseError[A](new AppException(error))

private[postgres] def conflict[A](message: String): ConnectionIO[A] =
  appError(AppError.Conflict(message))

private[postgres] def notFound[A](resource: String, id: String): ConnectionIO[A] =
  appError(AppError.NotFound(resource, id))

private[postgres] def deleteDiscardedDrafts(where: Fragment)(using
    ids: PostgresIdentities): ConnectionIO[List[MatchDraftId]] =
  val eligible = where ++ fr"""AND (
    status = ${MatchDraftStatus.Cancelled}
    OR (status = ${MatchDraftStatus.Confirmed} AND confirmed_match_id IS NULL)
  )"""
  (fr"SELECT ${ids.wireId("match_drafts")} FROM match_drafts WHERE" ++ eligible ++
    fr"ORDER BY ${ids.wireId("match_drafts")} FOR UPDATE")
    .query[MatchDraftId].to[List] *>
    (fr"DELETE FROM match_drafts WHERE" ++ eligible ++ fr"RETURNING ${ids.wireId("match_drafts")}")
      .query[MatchDraftId].to[List]
