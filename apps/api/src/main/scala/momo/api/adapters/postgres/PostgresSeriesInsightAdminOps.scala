package momo.api.adapters.postgres

import java.util.UUID

import cats.data.EitherT
import cats.syntax.all.*
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.adapters.postgres.PostgresInsightSchema.ConfigKey
import momo.api.adapters.postgres.PostgresSeriesInsightOverview.Snapshot
import momo.api.domain.SeriesInsight.*
import momo.api.domain.ids.{AccountId, GameTitleId}
import momo.api.domain.{OcrLayoutFamily, SeriesAnalysisScope}
import momo.api.errors.AppError
import momo.api.util.Sha256

private[postgres] object PostgresSeriesInsightAdminOps:
  private type Result[A] = EitherT[ConnectionIO, AppError, A]
  private final case class Title(id: UUID, supported: Boolean)

  // Match the Worker's gate before taking a title lock and retiring pending requests.
  private val writerGate = sql"SELECT pg_advisory_xact_lock(19790514, 2)".query[Unit].unique

  private def available: Result[Unit] =
    EitherT(PostgresInsightSchema.available.map(ok =>
      Either.cond(
        ok,
        (),
        AppError.ServiceUnavailable("Insight administration is unavailable.")
      )
    ))

  private def titleRow(id: GameTitleId, lock: Boolean)(using
      ids: PostgresIdentities): Result[Title] =
    val query =
      fr"""SELECT id, layout_family FROM game_titles
        WHERE id = ${ids.lookup(Entity.GameTitles, id.value)}""" ++
        (if lock then fr"FOR SHARE" else Fragment.empty)
    EitherT.fromOptionF(
      query.query[(UUID, String)].option,
      AppError.NotFound("game title", id.value)
    )
      .map { (uuid, layout) =>
        Title(uuid, OcrLayoutFamily.fromLegacy(layout).contains(OcrLayoutFamily.Momotetsu2))
      }

  def administrator(actor: AccountId, lock: Boolean)(using PostgresIdentities)
      : EitherT[ConnectionIO, AppError, UUID] =
    available *> authorize(actor, adminOnly = true, lock = lock)

  private def authorize(actor: AccountId, adminOnly: Boolean, lock: Boolean)(using
      ids: PostgresIdentities): Result[UUID] =
    EitherT.fromOptionF(
      (fr"""
      SELECT id FROM momo_login_accounts WHERE id = ${ids.lookup(Entity.Accounts, actor.value)}
        AND login_enabled AND (role = 'admin' OR (role = 'operator' AND NOT $adminOnly))
    """ ++ (if lock then fr"FOR SHARE" else Fragment.empty)).query[UUID].option,
      AppError.Forbidden("Insufficient insight permissions.")
    )

  private def lockTitle(id: GameTitleId)(using PostgresIdentities): Result[UUID] =
    for
      title <- titleRow(id, lock = true)
      _ <- EitherT.cond[ConnectionIO](
        title.supported,
        (),
        AppError.Forbidden("Unsupported game title.")
      )
      // Serialize first-time configuration too, before the controls row exists.
      _ <- EitherT.liftF(
        sql"SELECT pg_advisory_xact_lock(hashtext(${title.id}::text), 6)".query[Unit].unique
      )
      _ <- EitherT.liftF(sql"""SELECT input_revision FROM series_analysis_title_states
            WHERE game_title_id = ${title.id} FOR UPDATE""".query[Long].option)
    yield title.id

  def preview(title: GameTitleId, scope: SeriesAnalysisScope)(using PostgresIdentities)
      : ConnectionIO[Either[AppError, ReservationEstimate]] =
    (for
      row <- titleRow(title, lock = false)
      installed <- EitherT.liftF(PostgresInsightSchema.available)
      estimate <- EitherT.liftF(
        if installed && row.supported then PostgresSeriesInsightOverview.preview(row.id, scope)
        else ReservationEstimate.unavailable.pure[ConnectionIO]
      )
    yield estimate).value

  def overview(title: GameTitleId)(using
      PostgresIdentities): ConnectionIO[Either[AppError, Overview]] =
    (for
      _ <- available
      row <- titleRow(title, lock = false)
      view <- EitherT.liftF(PostgresSeriesInsightOverview.read(row.id, row.supported))
    yield view.overview).value

  def configure(command: Configure, actor: AccountId)(using PostgresIdentities)
      : ConnectionIO[Either[AppError, Controls]] =
    (for
      _ <- EitherT.liftF(writerGate.whenA(!command.dispatchEnabled || command.confirmUpgrade))
      account <- administrator(actor, lock = true)
      title <- lockTitle(command.gameTitleId)
      current <- EitherT.liftF(PostgresSeriesInsightOverview.controls(title))
      (flags, key) = current
      _ <- EitherT.cond[ConnectionIO](
        flags.version == command.expectedVersion,
        (),
        AppError.Conflict("Review the updated insight controls.")
      )
      enabling = command.enablesNewFeatures(flags)
      _ <- EitherT.cond[ConnectionIO](
        if command.confirmUpgrade then
          PostgresInsightSchema.upgradeAvailable(key, flags) && command.enablesNewFeatures(disabled)
        else !enabling || PostgresInsightSchema.configurable(key, flags),
        (),
        AppError.Conflict("The active insight configuration is unsupported.")
      )
      // Perform the same shutdown and restart under one writer lock. Never transfer
      // pending authorizations or unsent attempts to the new generator.
      _ <- EitherT.liftF(
        saveControls(
          Configure(command.gameTitleId, flags.version, false, false, false, false),
          title,
          account,
          key
        )
          .whenA(command.confirmUpgrade)
      )
      nextKey = if enabling || command.confirmUpgrade then ConfigKey else key
      saved <- EitherT.liftF(saveControls(command, title, account, nextKey))
      _ <- EitherT.liftF(cancelPreviousRequests(title, account).whenA(nextKey != key))
      _ <- EitherT.liftF(
        cancelUnsent(title, account).whenA(flags.dispatchEnabled &&
          (!saved.dispatchEnabled || command.confirmUpgrade))
      )
    yield saved).value

  // Unattached requests have no configuration key. Retire them atomically with the
  // explicit upgrade so neither an OCR reservation nor an old quote authorizes a new send.
  private def cancelPreviousRequests(title: UUID, actor: UUID): ConnectionIO[Unit] =
    sql"""
      WITH stopped AS (
        UPDATE series_insight_requests SET status = 'cancelled', reason_code = 'configuration_changed',
          updated_at = clock_timestamp()
        WHERE game_title_id = $title AND status IN ('waiting','ready')
        RETURNING id, reason_code, updated_at
      )
      INSERT INTO series_insight_events(id,game_title_id,actor_id,request_id,code,occurred_at)
      SELECT gen_random_uuid(), $title, $actor, id, reason_code, updated_at FROM stopped
      -- Mark the generation boundary even when there were no pending requests.
      UNION ALL SELECT gen_random_uuid(), $title, $actor, NULL::uuid, 'configuration_changed', clock_timestamp()
    """.update.run.void

  // Make the stop durable even if dispatch resumes before the next scan. Leave
  // waiting requests for admission and in-flight calls for the Worker's settlement.
  // Each cancelled attempt releases its own reservation through the ledger trigger.
  private def cancelUnsent(title: UUID, actor: UUID): ConnectionIO[Unit] =
    sql"""
      WITH stopped AS (
        UPDATE series_insight_attempts a SET status = 'cancelled', charged_micros = 0,
          lease_id = NULL, lease_until = NULL, finished_at = clock_timestamp()
        FROM series_insight_batches b
        WHERE b.game_title_id = $title AND b.status = 'running' AND a.batch_id = b.id
          AND a.status IN ('queued','leased')
        RETURNING a.id
      )
      INSERT INTO series_insight_events(id,game_title_id,actor_id,attempt_id,code)
      SELECT gen_random_uuid(), $title, $actor, id, 'dispatch_revoked' FROM stopped
    """.update.run *> sql"""
      WITH terminal AS (
        SELECT b.id, CASE
          WHEN bool_and(a.status = 'succeeded') THEN 'succeeded'
          WHEN bool_or(a.status = 'succeeded') THEN 'partial'
          WHEN bool_and(a.status = 'cancelled') THEN 'cancelled'
          ELSE 'failed' END AS outcome
        FROM series_insight_batches b JOIN series_insight_attempts a ON a.batch_id = b.id
        WHERE b.game_title_id = $title AND b.status = 'running'
        GROUP BY b.id HAVING NOT bool_or(a.status IN ('queued','leased','sending'))
      )
      UPDATE series_insight_batches b SET status = t.outcome, finished_at = clock_timestamp()
      FROM terminal t WHERE b.id = t.id
    """.update.run.void

  private def saveControls(
      command: Configure,
      title: UUID,
      actor: UUID,
      key: String
  ): ConnectionIO[Controls] =
    import command.*
    val flags = List(ocrEnabled, manualEnabled, dispatchEnabled, readingEnabled)
      .map(enabled => if enabled then "on" else "off")
    val event = List("ocr", "manual", "dispatch", "reading").zip(flags)
      .map((key, value) => s"${key}_$value").mkString("_")
    for
      saved <-
        sql"""
        INSERT INTO series_insight_controls AS c (
          game_title_id, config_key, ocr_enabled, manual_enabled, enabled, reading_enabled, changed_by
        ) VALUES ($title, $key, $ocrEnabled, $manualEnabled, $dispatchEnabled, $readingEnabled, $actor)
        ON CONFLICT (game_title_id) DO UPDATE SET config_key = excluded.config_key, ocr_enabled = excluded.ocr_enabled,
          manual_enabled = excluded.manual_enabled, enabled = excluded.enabled,
          reading_enabled = excluded.reading_enabled, changed_by = excluded.changed_by,
          changed_at = greatest(clock_timestamp(), c.changed_at + interval '1 microsecond')
        RETURNING extract(epoch FROM changed_at)::text, ocr_enabled, manual_enabled, enabled, reading_enabled
      """.query[Controls].unique
      _ <- sql"""INSERT INTO series_insight_events (id,game_title_id,actor_id,code)
            VALUES (gen_random_uuid(),$title,$actor,$event)""".update.run
    yield PostgresInsightSchema.versioned(saved)

  def request(command: Request, actor: AccountId, keyHash: String)(using PostgresIdentities)
      : ConnectionIO[Either[AppError, Accepted]] =
    val hash = Sha256.hexUtf8(List(
      command.gameTitleId.value,
      command.mode,
      command.quote,
      command.confirmedTargets.toString,
      command.confirmedMaxMicros.toString,
      command.confirmRebuild.toString
    ).map(value => s"${value.length}:$value").mkString)
    (for
      _ <- available
      account <- authorize(actor, adminOnly = false, lock = true)
      previous <- EitherT.liftF(replay(account, keyHash))
      receipt <- previous match
        case Some((original, accepted)) =>
          EitherT.cond[ConnectionIO](
            hash == original,
            accepted,
            AppError.IdempotencyPayloadMismatch("This key was used for another insight request.")
          )
        case None =>
          for
            _ <- EitherT.liftF(writerGate)
            title <- lockTitle(command.gameTitleId)
            _ <- EitherT.liftF(PostgresInsightRequests.lockSponsors(title))
            view <- EitherT.liftF(PostgresSeriesInsightOverview.read(title, supported = true))
            _ <- EitherT.fromEither[ConnectionIO](view.overview.validate(command))
            _ <- EitherT.liftF(PostgresInsightRequests.cancelRevoked(title))
            saved <- EitherT.liftF(saveRequest(title, account, keyHash, hash, command, view))
          yield saved
    yield receipt).value

  // Return the original receipt even if a worker has since changed the request status.
  private def replay(actor: UUID, key: String): ConnectionIO[Option[(String, Accepted)]] =
    sql"SELECT pg_advisory_xact_lock(hashtext($actor::text), 5)".query[Unit].unique *>
      sql"""SELECT r.request_hash, r.id::text,
        CASE WHEN e.code = 'manual_waiting' THEN 'waiting' ELSE 'ready' END
        FROM series_insight_requests r JOIN series_insight_events e ON e.request_id = r.id
        WHERE r.requested_by = $actor AND r.idempotency_key_hash = $key
          AND e.code IN ('manual_waiting','manual_ready')
      """.query[(String, Accepted)].option

  private def saveRequest(
      title: UUID,
      actor: UUID,
      key: String,
      hash: String,
      command: Request,
      view: Snapshot
  ): ConnectionIO[Accepted] =
    val status = if view.artifact.isDefined then "ready" else "waiting"
    // A settlement may have committed while this transaction waited for intake locks.
    // Worker retirement compares its finish time with acceptance, not transaction start.
    sql"""
      WITH accepted AS (
        INSERT INTO series_insight_requests (id, game_title_id, requested_by, operation,
          idempotency_key_hash, request_hash, input_revision, max_targets, max_micros, status, artifact_id,
          created_at, updated_at)
        VALUES (gen_random_uuid(), $title, $actor, ${command.mode}, $key, $hash, ${view.revision},
          ${command.confirmedTargets}, ${command.confirmedMaxMicros}, $status, ${view.artifact},
          statement_timestamp(), statement_timestamp())
        RETURNING id, created_at
      )
      INSERT INTO series_insight_events (id,game_title_id,actor_id,request_id,code,occurred_at)
      SELECT gen_random_uuid(), $title, $actor, id, ${s"manual_$status"}, created_at FROM accepted
      RETURNING request_id::text, $status::text
    """.query[Accepted].unique.flatTap { receipt =>
      // A zero quote cannot sponsor a paid batch. Keep the original receipt for replay,
      // but never leave a second job for the Worker after this matching fill finishes.
      if command.mode == "fill" && command.confirmedTargets == 0 && view.overview.inProgress > 0
      then
        recordCoveredFill(receipt.requestId)
      else ().pure[ConnectionIO]
    }

  private def recordCoveredFill(requestId: String): ConnectionIO[Unit] =
    sql"""
      WITH covered AS (
        UPDATE series_insight_requests SET status = 'cancelled', reason_code = 'covered_by_fill',
          updated_at = clock_timestamp()
        WHERE id = $requestId::uuid AND status = 'ready' AND operation = 'fill' AND max_targets = 0
        RETURNING game_title_id, requested_by, id, reason_code, updated_at
      )
      INSERT INTO series_insight_events (id,game_title_id,actor_id,request_id,code,occurred_at)
      SELECT gen_random_uuid(), game_title_id, requested_by, id, reason_code, updated_at FROM covered
      RETURNING id
    """.query[UUID].unique.void
