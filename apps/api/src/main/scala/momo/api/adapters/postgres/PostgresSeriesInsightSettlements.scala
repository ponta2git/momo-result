package momo.api.adapters.postgres

import java.nio.charset.StandardCharsets
import java.util.UUID

import cats.data.EitherT
import cats.syntax.all.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*
import org.typelevel.doobie.{ConnectionIO, Fragment}

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.domain.SeriesInsightSettlement.*
import momo.api.domain.constraints.TextLimits.NameMaxCodePoints
import momo.api.domain.ids.AccountId
import momo.api.errors.AppError

/** Settlement history survives publication cleanup. Never enqueue work or edit a batch here. */
private[postgres] object PostgresSeriesInsightSettlements:
  private val PageSize = 50
  // Only the opaque reference crosses the HTTP boundary. No input binding or provider detail.
  private val reference = fr"encode(sha256(uuid_send(a.id)), 'hex')"

  def read(query: Query, actor: AccountId)(using PostgresIdentities)
      : ConnectionIO[Either[AppError, Page]] =
    (for
      _ <- PostgresSeriesInsightAdminOps.administrator(actor, lock = false)
      valid <- EitherT.fromEither[ConnectionIO](query.validate)
      rows <- EitherT.liftF(list(valid))
    yield
      val items = rows.take(PageSize)
      val next = if rows.size > PageSize then items.lastOption.map(_.attemptRef) else None
      Page(query.state, items, next)
    ).value

  private def list(query: Query)(using ids: PostgresIdentities): ConnectionIO[List[Attempt]] =
    val byTitle = query.title.fold(Fragment.empty)(title =>
      fr"AND a.game_title_id = ${ids.lookup(Entity.GameTitles, title.value)}"
    )
    val byState = query.state match
      case "unknown" => fr"a.status = 'unknown'"
      case "estimated" => fr"a.status = 'settled' AND r.basis = 'maximum' AND c.action IS NULL"
      case _ => fr"a.status = 'settled' AND (r.basis <> 'maximum' OR c.action IS NOT NULL)"
    // A previous page's last attempt may have been resolved since the user opened it.
    val after = query.after.fold(Fragment.empty)(ref =>
      fr"""AND (a.sent_at,a.id) < (SELECT a.sent_at,a.id FROM series_insight_attempts a
            WHERE a.status IN ('unknown','settled') AND $reference = $ref)"""
    )
    // Scope keys are opaque beyond the kind prefix. The original typed fields can
    // contain colons. If the publication has expired, don't guess a pair of names.
    sql"""
      SELECT $reference, LEFT(g.name,$NameMaxCodePoints), LEFT(m.display_name,$NameMaxCodePoints),
        CASE WHEN split_part(a.scope_key,':',1) IN ('overall','season','map','season_map')
          THEN split_part(a.scope_key,':',1) ELSE 'other' END,
        LEFT(s.name,$NameMaxCodePoints), LEFT(p.name,$NameMaxCodePoints),
        a.sent_at, to_char(a.month,'YYYY-MM'), a.max_micros,
        CASE WHEN a.failure_code = 'dispatch_expired' THEN 'timeout'
          WHEN a.failure_code IN ('delivery_unknown','usage_unknown','charge_unconfirmed') THEN 'unconfirmed'
          WHEN a.failure_code = 'charge_out_of_range' THEN 'amount_mismatch' ELSE 'other' END,
        r.basis, r.amount_micros, r.reason_code, r.decided_at, LEFT(initial.display_name,$NameMaxCodePoints),
        c.basis, c.amount_micros, c.reason_code, c.decided_at, LEFT(revised.display_name,$NameMaxCodePoints)
      FROM series_insight_attempts a
      LEFT JOIN series_insight_settlements r ON r.attempt_id = a.id AND r.action = 'resolve'
      LEFT JOIN series_insight_settlements c ON c.attempt_id = a.id AND c.action = 'correct'
      LEFT JOIN momo_login_accounts initial ON initial.id = r.decided_by
      LEFT JOIN momo_login_accounts revised ON revised.id = c.decided_by
      LEFT JOIN game_titles g ON g.id = a.game_title_id
      LEFT JOIN members m ON m.id = a.member_id
      LEFT JOIN series_analysis_artifact_identities i
        ON (i.id,i.game_title_id) = (a.artifact_id,a.game_title_id)
      LEFT JOIN series_analysis_scope_aggregate_artifacts scope
        ON (scope.artifact_id,scope.scope_key) = (i.legacy_id,a.scope_key)
      LEFT JOIN season_masters s
        ON (s.game_title_id,s.legacy_id) = (a.game_title_id,scope.season_master_id)
      LEFT JOIN map_masters p
        ON (p.game_title_id,p.legacy_id) = (a.game_title_id,scope.map_master_id)
      WHERE $byState $byTitle $after
      ORDER BY a.sent_at DESC, a.id DESC LIMIT ${PageSize + 1}
    """.query[Attempt].to[List].map(_.map(row =>
      row.copy(
        original = row.original.map(publicDecision),
        correction = row.correction.map(publicDecision)
      )
    ))

  private def publicDecision(decision: Decision): Decision =
    if reasons.contains(decision.reasonCode) then decision else decision.copy(reasonCode = "other")

  def decide(command: Command, actor: AccountId, keyHash: String)(using PostgresIdentities)
      : ConnectionIO[Either[AppError, Receipt]] =
    (for
      account <- PostgresSeriesInsightAdminOps.administrator(actor, lock = true)
      valid <- EitherT.fromEither[ConnectionIO](command.validate)
      // The immutable audit event is also the durable operation identity after HTTP replay expires.
      event = CanonicalIdentity.nameBasedUuid8(account, keyHash.getBytes(StandardCharsets.UTF_8))
      prior <- EitherT.liftF(previous(event, account))
      receipt <- prior match
        case Some(saved) =>
          val original = Command(
            saved.attemptRef,
            saved.action,
            saved.basis,
            saved.amountMicros,
            saved.reasonCode
          )
          EitherT.cond[ConnectionIO](
            original == valid,
            saved,
            AppError.IdempotencyPayloadMismatch("This key was used for another charge decision.")
          )
        case None =>
          for
            row <- EitherT.fromOptionF(
              lockAttempt(valid.attemptRef),
              AppError.Conflict("The charge is not available for settlement.")
            )
            _ <- EitherT.fromEither[ConnectionIO](valid.validateAgainst(
              row.status,
              row.maxMicros,
              row.originalBasis,
              row.corrected
            ))
            recorded <- EitherT.fromOptionF(
              save(row, valid, account, event),
              AppError.Conflict("This charge decision has already been recorded.")
            )
          yield recorded
    yield receipt).value

  private def previous(event: UUID, account: UUID): ConnectionIO[Option[Receipt]] =
    sql"SELECT pg_advisory_xact_lock(hashtext($account::text), 5)".query[Unit].unique *>
      sql"""
        SELECT $reference, to_char(a.month,'YYYY-MM'), s.action, s.basis,
               s.amount_micros, s.reason_code, s.decided_at
        FROM series_insight_events e
        JOIN series_insight_attempts a ON a.id = e.attempt_id
        JOIN series_insight_settlements s ON s.attempt_id = a.id AND s.decided_by = e.actor_id
          AND e.code = 'charge_' || s.action
        WHERE e.id = $event AND e.actor_id = $account
      """.query[Receipt].option

  private final case class Locked(
      id: UUID,
      title: UUID,
      month: String,
      status: String,
      maxMicros: Long,
      originalBasis: Option[String],
      corrected: Boolean,
  )

  private def lockAttempt(ref: String): ConnectionIO[Option[Locked]] =
    sql"""
      SELECT a.id, a.game_title_id, to_char(a.month,'YYYY-MM'), a.status, a.max_micros,
             r.basis, c.action IS NOT NULL
      FROM series_insight_attempts a
      LEFT JOIN series_insight_settlements r ON r.attempt_id = a.id AND r.action = 'resolve'
      LEFT JOIN series_insight_settlements c ON c.attempt_id = a.id AND c.action = 'correct'
      WHERE a.status IN ('unknown','settled') AND $reference = $ref
      FOR UPDATE OF a
    """.query[Locked].option

  // The ledger trigger locks and posts the delta to the dispatch month, preserving the original.
  private def save(row: Locked, cmd: Command, account: UUID, event: UUID)
      : ConnectionIO[Option[Receipt]] =
    sql"""
      WITH decision AS (
        INSERT INTO series_insight_settlements (
          attempt_id, action, basis, amount_micros, decided_by, reason_code, decided_at
        ) VALUES (
          ${row.id}, ${cmd.action}, ${cmd.basis}, ${cmd.amountMicros}, $account,
          ${cmd.reasonCode}, clock_timestamp()
        ) ON CONFLICT (attempt_id, action) DO NOTHING
        RETURNING attempt_id, action, basis, amount_micros, decided_by, reason_code, decided_at
      ), audit AS (
        INSERT INTO series_insight_events (id, game_title_id, actor_id, attempt_id, code, occurred_at)
        SELECT $event, ${row.title}, decided_by, attempt_id, 'charge_' || action, decided_at
        FROM decision RETURNING attempt_id
      )
      SELECT ${cmd.attemptRef}::text, ${row.month}::text, action, basis, amount_micros, reason_code, decided_at
      FROM decision JOIN audit USING (attempt_id)
    """.query[Receipt].option
