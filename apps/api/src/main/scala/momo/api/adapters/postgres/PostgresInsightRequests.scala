package momo.api.adapters.postgres

import java.util.UUID

import cats.syntax.all.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*
import org.typelevel.doobie.{ConnectionIO, Fragment}

/** Eligibility for unstarted work, shared by OCR confirmation, public status and manual intake. */
private[postgres] object PostgresInsightRequests:
  private val pending = fr"q.status IN ('waiting','ready')"
  // Match Worker admission. Closing intake does not revoke previously accepted work.
  private val authorized =
    fr"a.login_enabled AND (q.operation = 'ocr' OR a.role IN ('admin','operator'))"

  val eligible: Fragment = fr"""(
    SELECT q.id, q.game_title_id, q.artifact_id, q.operation, q.status
    FROM series_insight_requests q JOIN momo_login_accounts a ON a.id = q.requested_by
    WHERE $pending AND $authorized
  )"""

  // The caller holds the writer gate and title lock. Include disabled sponsors so a
  // concurrent restoration cannot revive a second rebuild after quote validation.
  def lockSponsors(title: UUID): ConnectionIO[Unit] =
    sql"""
      SELECT a.id FROM momo_login_accounts a
      WHERE EXISTS (SELECT 1 FROM series_insight_requests q
        WHERE q.game_title_id = $title AND $pending AND q.requested_by = a.id)
      ORDER BY a.id FOR SHARE OF a
    """.query[UUID].stream.compile.drain

  def cancelRevoked(title: UUID): ConnectionIO[Unit] =
    sql"""
      WITH stopped AS (
        UPDATE series_insight_requests q SET status = 'cancelled', reason_code = 'permission_revoked',
          updated_at = clock_timestamp()
        FROM momo_login_accounts a
        WHERE q.game_title_id = $title AND $pending AND a.id = q.requested_by AND NOT ($authorized)
        RETURNING q.id, q.reason_code, q.updated_at
      )
      INSERT INTO series_insight_events(id,game_title_id,request_id,code,occurred_at)
      SELECT gen_random_uuid(), $title, id, reason_code, updated_at FROM stopped
    """.update.run.void
