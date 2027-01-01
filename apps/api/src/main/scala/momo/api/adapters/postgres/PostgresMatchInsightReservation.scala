package momo.api.adapters.postgres

import cats.MonadThrow
import cats.syntax.all.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.{ConnectionIO, Fragment}

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.adapters.postgres.PostgresSeriesAnalysisMutationOps.MatchRequest
import momo.api.domain.{MatchRecord, OcrLayoutFamily}
import momo.api.errors.{AppError, AppException}
import momo.api.repositories.{InsightReservationStatus, OcrInsightReservation}

/** Called only inside draft confirmation, after the ordinary analysis requests are recorded. */
private[postgres] object PostgresMatchInsightReservation:
  import InsightReservationStatus.*

  // A ready request already belongs to an earlier publication. A manual quote may
  // require reconfirmation if this game adds a scope, so only promise OCR coverage.
  def pending(title: Fragment): Fragment =
    fr"""EXISTS (
    SELECT 1 FROM ${PostgresInsightRequests.eligible} i
    JOIN series_insight_controls active USING (game_title_id)
    WHERE i.game_title_id = $title AND i.operation = 'ocr' AND i.status = 'waiting'
      AND active.config_key = ${PostgresInsightSchema.ConfigKey}
  )"""

  // Recheck under the title lock acquired by enqueueMatchRequests. A preview can become
  // stale before confirmation, and an unchecked box must never create a new reservation.
  def included(record: MatchRecord)(using ids: PostgresIdentities): ConnectionIO[Boolean] =
    PostgresInsightSchema.available.flatMap {
      case false => false.pure[ConnectionIO]
      case true =>
        sql"SELECT ${pending(ids.lookup(Entity.GameTitles, record.gameTitleId.value))}".query[
          Boolean
        ].unique
    }

  def reserve(
      record: MatchRecord,
      requests: List[MatchRequest],
      intent: OcrInsightReservation,
  )(using ids: PostgresIdentities): ConnectionIO[InsightReservationStatus] =
    PostgresInsightSchema.available.flatMap {
      case false => Unavailable.pure[ConnectionIO]
      case true =>
        // Hold the intake setting until commit, including when a concurrent pause wins the race.
        sql"""
          SELECT c.ocr_enabled AND c.config_key = ${PostgresInsightSchema.ConfigKey}
                 AND ${PostgresInsightMaps.supportsMatches(fr"c.game_title_id")},
                 g.layout_family, a.login_enabled
          FROM series_insight_controls c
          JOIN game_titles g ON g.id = c.game_title_id
          JOIN momo_login_accounts a ON a.id = ${ids.lookup(
            Entity.Accounts,
            record.createdByAccountId.value
          )}
          WHERE c.game_title_id = ${ids.lookup(Entity.GameTitles, record.gameTitleId.value)}
          FOR SHARE OF c, g, a
        """.query[(Boolean, String, Boolean)].option.flatMap {
          case Some((_, _, false)) => MonadThrow[ConnectionIO].raiseError(
              AppException(AppError.Forbidden("The confirming account is disabled."))
            )
          case Some((true, layout, true))
              if OcrLayoutFamily.fromLegacy(layout).contains(OcrLayoutFamily.Momotetsu2) =>
            ids.normalize(Entity.GameTitles, record.gameTitleId.value).flatMap { title =>
              requests.find(_.gameTitleId.value == title) match
                case Some(request) => save(record, request, intent)
                case None => MonadThrow[ConnectionIO].raiseError(
                    AppException(
                      AppError.Internal("Missing analysis request for OCR confirmation.")
                    )
                  )
            }
          case _ => Unavailable.pure[ConnectionIO]
        }
    }

  private def save(
      record: MatchRecord,
      request: MatchRequest,
      intent: OcrInsightReservation,
  )(using ids: PostgresIdentities): ConnectionIO[InsightReservationStatus] =
    // A coalesced job can serve several revisions. Bind to this title's immutable request instead.
    sql"""
      WITH reserved AS (
        INSERT INTO series_insight_requests (
          id, game_title_id, requested_by, operation, idempotency_key_hash, request_hash,
          analysis_request_id, input_revision
        )
        SELECT gen_random_uuid(), r.game_title_id, ${ids.lookup(
        Entity.Accounts,
        record.createdByAccountId.value
      )},
          'ocr', ${intent.idempotencyKeyHash}, ${intent.requestHash}, r.id, r.input_revision
        FROM series_analysis_job_requests r
        WHERE r.legacy_id = ${request.legacyId}
          AND r.game_title_id = ${ids.lookup(Entity.GameTitles, request.gameTitleId.value)}
          AND r.input_revision = ${request.inputRevision}
        RETURNING id, game_title_id, requested_by
      )
      INSERT INTO series_insight_events(id, game_title_id, actor_id, request_id, code)
      SELECT gen_random_uuid(), game_title_id, requested_by, id, 'ocr_reserved' FROM reserved
    """.update.run.flatMap {
      case 1 => Reserved.pure[ConnectionIO]
      case _ => MonadThrow[ConnectionIO].raiseError(
          AppException(AppError.Internal("Missing analysis request for OCR confirmation."))
        )
    }.exceptSomeSqlState {
      case state if isUniqueViolation(state) =>
        MonadThrow[ConnectionIO].raiseError(
          AppException(
            AppError.IdempotencyPayloadMismatch("This reservation was already recorded.")
          )
        )
    }
