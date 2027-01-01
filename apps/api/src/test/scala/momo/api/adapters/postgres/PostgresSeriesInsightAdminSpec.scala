package momo.api.adapters.postgres

import java.util.UUID

import cats.effect.IO
import cats.syntax.all.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.domain.SeriesInsight.*
import momo.api.domain.ids.{AccountId, MapMasterId, SeasonMasterId}
import momo.api.domain.{MapMaster, SeriesAnalysisScope, SeriesInsightSettlement}
import momo.api.errors.AppError
import momo.api.testing.AppErrorAssertions.assertRight
import momo.api.testing.TestTags
import momo.api.util.Sha256

final class PostgresSeriesInsightAdminSpec extends PostgresSeriesInsightAdminFixtures:
  override protected def databaseTag: munit.Tag = TestTags.CanonicalDbIntegration
  override protected def identitySchema: PostgresIdentities = PostgresIdentities.Canonical

  private val manual = Configure(
    title,
    None,
    ocrEnabled = false,
    manualEnabled = true,
    dispatchEnabled = true,
    readingEnabled = false,
  )
  private def fill(view: Overview): Request =
    Request(title, "fill", view.fill.quote, view.fill.targets, view.fill.maxMicros, false)
  private def rebuild(view: Overview): Request =
    Request(
      title,
      "rebuild",
      view.rebuild.quote,
      view.rebuild.targets,
      view.rebuild.maxMicros,
      true
    )
  private def overview: IO[Overview] =
    PostgresSeriesInsightAdminOps.overview(title).transact(transactor).map(assertRight)
  private def configure(cmd: Configure, actor: AccountId): IO[Either[AppError, Controls]] =
    PostgresSeriesInsightAdminOps.configure(cmd, actor).transact(transactor)
  private def request(cmd: Request, actor: AccountId, key: String): IO[Either[AppError, Accepted]] =
    PostgresSeriesInsightAdminOps.request(cmd, actor, key).transact(transactor)
  private def enable: IO[Controls] = configure(manual, admin).map(assertRight)
  private def ready: IO[Overview] = seedSeason *> enable *> overview
  private def preview(map: String): IO[ReservationEstimate] =
    val scope = SeriesAnalysisScope.SeasonMap(
      SeasonMasterId.unsafeFromString("summer"),
      MapMasterId.unsafeFromString(map),
    )
    PostgresSeriesInsightAdminOps.preview(title, scope).transact(transactor).map(assertRight)
  private def maps = new PostgresMapMastersRepository[IO](transactor, identitySchema)
  private def west: IO[MapMaster] =
    maps.find(MapMasterId.unsafeFromString("west")).map(_.getOrElse(fail("missing west map")))
  private def requestCount: IO[Int] =
    sql"SELECT count(*)::int FROM series_insight_requests".query[Int].unique.transact(transactor)

  private def mutation = PostgresSeriesAnalysisMutationOps.enqueueMatchMutation(List(title))
  private def reserve =
    (mutation *> sql"""
      INSERT INTO series_insight_requests(
        id, game_title_id, requested_by, operation, idempotency_key_hash, request_hash,
        analysis_request_id, input_revision)
      SELECT gen_random_uuid(), j.game_title_id, a.id, 'ocr', j.legacy_id, j.legacy_id, j.id, j.input_revision
      FROM series_analysis_job_requests j JOIN series_analysis_title_states USING (game_title_id, input_revision)
      JOIN momo_login_accounts a ON a.legacy_id = ${user.value}
      WHERE j.legacy_game_title_id = ${title.value}
    """.update.run).transact(transactor).map(rows => assertEquals(rows, 1))

  test(
    "the pinned pre-ledger database stays unavailable while an installed ledger starts disabled"
  ):
    for
      _ <- seedTitles
      installed <- ledgerInstalled
      detected <- PostgresInsightSchema.available.transact(transactor)
      _ = assertEquals(detected, installed)
      result <- PostgresSeriesInsightAdminOps.overview(title).transact(transactor)
      _ <-
        if installed then IO(assertEquals(assertRight(result).controls, disabled))
        else
          for
            write <- configure(manual, admin)
            submit <- request(Request(title, "fill", "old", 1, 140000L, false), admin, "a" * 64)
            _ <- seedSeason
            map <- west
            _ <- maps.update(map.copy(name = "東日本編")).map(assertRight)
            renamed <- west
          yield
            assertEquals(renamed.name, "東日本編")
            assertEquals(result.left.map(_.code), Left("SERVICE_UNAVAILABLE"))
            assertEquals(write.left.map(_.code), Left("SERVICE_UNAVAILABLE"))
            assertEquals(submit.left.map(_.code), Left("SERVICE_UNAVAILABLE"))
    yield ()

  test("only administrators change versioned controls and rejected changes leave no audit event"):
    withLedger {
      for
        initial <- overview
        world <- PostgresSeriesInsightAdminOps.overview(other).transact(transactor).map(assertRight)
        unsupported <- configure(manual.copy(gameTitleId = other), admin)
        forbidden <- configure(manual, operator)
        enabled <- configure(manual.copy(dispatchEnabled = false), admin).map(assertRight)
        stale <- configure(manual, admin)
        changed <- configure(
          manual.copy(expectedVersion = enabled.version, ocrEnabled = true, readingEnabled = true),
          admin,
        ).map(assertRight)
        overwritten <- configure(manual.copy(expectedVersion = enabled.version), admin)
        current <- overview
        audit <- sql"""
          SELECT a.legacy_id, e.code FROM series_insight_events e
          JOIN momo_login_accounts a ON a.id = e.actor_id
          ORDER BY e.code
        """.query[(String, String)].to[List].transact(transactor)
      yield
        assert(initial.supported)
        assertEquals(initial.controls, disabled)
        assert(!world.supported)
        assertEquals(unsupported.left.map(_.code), Left("FORBIDDEN"))
        assertEquals(forbidden.left.map(_.code), Left("FORBIDDEN"))
        assert(enabled.version.nonEmpty)
        assertEquals(enabled, Controls(enabled.version, false, true, false, false))
        assertEquals(stale.left.map(_.code), Left("CONFLICT"))
        assertNotEquals(changed.version, enabled.version)
        assertEquals(changed, Controls(changed.version, true, true, true, true))
        assertEquals(overwritten.left.map(_.code), Left("CONFLICT"))
        assertEquals(current.controls, changed)
        assertEquals(
          audit,
          List(
            admin.value -> "ocr_off_manual_on_dispatch_off_reading_off",
            admin.value -> "ocr_on_manual_on_dispatch_on_reading_on",
          )
        )
    }

  test("stopping dispatch fences a concurrent batch even when immediately re-enabled"):
    withLedger {
      val batch = UUID.randomUUID()
      for
        initial <- ready
        accepted <- request(fill(initial), operator, "a" * 64).map(assertRight)
        pending <- request(fill(initial), admin, "b" * 64).map(assertRight)
        stop = manual.copy(expectedVersion = initial.controls.version, dispatchEnabled = false)
        // The Worker has taken its writer lock but has not yet reserved any money.
        result <- commitWhileBlocked(
          xa => sql"SELECT pg_advisory_xact_lock(19790514, 2)".query[Unit].unique.transact(xa),
          configure(stop, admin),
          xa => xa.rawTrans.apply(startBatch(accepted.requestId, batch, 3, "overall")),
        )
        stopped = assertRight(result._2)
        _ <- configure(manual.copy(expectedVersion = stopped.version), admin).map(assertRight)
        resumed <- overview
        waiting <-
          sql"SELECT status FROM series_insight_requests WHERE id = ${pending.requestId}::uuid"
            .query[String].unique.transact(transactor)
        events <- sql"""
          SELECT count(DISTINCT a.id) FROM series_insight_attempts a
          JOIN series_insight_events e ON e.attempt_id = a.id
          WHERE a.batch_id = $batch AND a.status = 'cancelled' AND e.code = 'dispatch_revoked'
        """.query[Long].unique.transact(transactor)
        // Only the provider call already in flight can post a charge.
        _ <-
        (sql"""
          UPDATE series_insight_attempts SET status = 'failed', charged_micros = 12000,
            failure_code = 'dispatch_revoked', lease_id = NULL, lease_until = NULL, finished_at = now()
          WHERE batch_id = $batch AND status = 'sending'
        """.update.run *> sql"""
          UPDATE series_insight_batches SET status = 'failed', finished_at = now() WHERE id = $batch
        """.update.run).transact(transactor)
        settled <- overview
      yield
        assertEquals(waiting, "ready")
        assertEquals(events, 2L)
        assertEquals(resumed.latestBatch.map(_.status), Some("running"))
        assertEquals(resumed.inProgress, 1)
        assertEquals(resumed.budget.reservedMicros, 140000L)
        assertEquals(settled.latestBatch.map(_.cancelled), Some(2))
        assertEquals(settled.budget.reservedMicros, 0L)
        assertEquals(settled.budget.spentMicros, 12000L)
    }

  test("a stopped batch without a call in flight closes and releases its budget immediately"):
    withLedger {
      for
        initial <- ready
        accepted <- request(fill(initial), operator, "a" * 64).map(assertRight)
        _ <- startFullBatch(accepted.requestId)
        _ <- sql"""
          UPDATE series_insight_attempts SET status = 'succeeded', charged_micros = 12000,
            lease_id = NULL, lease_until = NULL, finished_at = now() WHERE status = 'sending'
        """.update.run.transact(transactor)
        // Pausing intake alone must leave the accepted work intact.
        paused <- configure(
          manual.copy(expectedVersion = initial.controls.version, manualEnabled = false),
          admin
        ).map(assertRight)
        busy <- overview
        _ <- configure(
          manual.copy(expectedVersion = paused.version, dispatchEnabled = false),
          admin
        ).map(assertRight)
        stopped <- overview
      yield
        assertEquals(busy.inProgress, 31)
        assertEquals(stopped.latestBatch.map(_.status), Some("partial"))
        assertEquals(stopped.latestBatch.map(_.cancelled), Some(31))
        assertEquals(stopped.budget.reservedMicros, 0L)
        assertEquals(stopped.budget.spentMicros, 12000L)
    }

  test("an unsupported configuration still allows shutdown but never accepts or enables work"):
    withLedger {
      for
        _ <- seedSeason
        enabled <- configure(manual.copy(ocrEnabled = true), admin).map(assertRight)
        _ <- useConfig("fixture-next")
        future <- overview
        upgrade <-
          configure(manual.copy(expectedVersion = enabled.version, confirmUpgrade = true), admin)
        denied <- request(fill(future), operator, "a" * 64)
        stopped <- configure(
          manual.copy(
            expectedVersion = enabled.version,
            manualEnabled = false,
            dispatchEnabled = false
          ),
          admin
        ).map(assertRight)
        restart <- configure(manual.copy(expectedVersion = stopped.version), admin)
        latest <- overview
        count <- requestCount
      yield
        assert(!future.supported)
        assertEquals(future.upgradeAvailable, None)
        assertEquals(upgrade.left.map(_.code), Left("CONFLICT"))
        assertEquals(future.controls, enabled)
        assertEquals(denied.left.map(_.code), Left("FORBIDDEN"))
        assertEquals(stopped, disabled.copy(version = stopped.version))
        assertEquals(restart.left.map(_.code), Left("CONFLICT"))
        assert(!latest.supported)
        assertEquals(latest.controls, stopped)
        assertEquals(count, 0)
    }

  test("explicit upgrade keeps the chosen permissions but never carries old work forward"):
    withLedger {
      for
        _ <- seedSeason
        settings = manual.copy(ocrEnabled = true)
        _ <- configure(settings, admin).map(assertRight)
        initial <- overview
        accepted <- request(fill(initial), operator, "a" * 64).map(assertRight)
        _ <- startFullBatch(accepted.requestId)
        _ <- reserve
        _ <- useConfig("review-insight-v2")
        previous <- overview
        upgrade = settings.copy(expectedVersion = previous.controls.version, confirmUpgrade = true)
        forbidden <- configure(upgrade, operator)
        saved <- configure(upgrade, admin).map(assertRight)
        stale <- configure(upgrade, admin)
        current <- overview
        repeated <- configure(upgrade.copy(expectedVersion = saved.version), admin)
      yield
        assertEquals(forbidden.left.map(_.code), Left("FORBIDDEN"))
        assertEquals(stale.left.map(_.code), Left("CONFLICT"))
        assertEquals(repeated.left.map(_.code), Left("CONFLICT"))
        assertEquals(saved, previous.controls.copy(version = saved.version))
        assert(current.supported)
        assertEquals(current.upgradeAvailable, None)
        assertEquals(current.pendingRequests, 0)
        assertEquals(current.latestBatch.map(_.cancelled), Some(31))
        assertEquals(current.budget.reservedMicros, 140000L)
        assertEquals(current.budget.spentMicros, previous.budget.spentMicros)
    }

  previousConfigs.foreach { previous =>
    test(s"$previous retires waiting OCR and manual requests only on restart after full shutdown"):
      restartAfterShutdown(previous)
  }

  private def restartAfterShutdown(previous: String): IO[Unit] =
    withLedger {
      def key = sql"SELECT config_key FROM series_insight_controls".query[String].unique.transact(
        transactor
      )
      for
        _ <- seedSeason
        _ <-
          configure(manual.copy(ocrEnabled = true, readingEnabled = true), admin).map(assertRight)
        initial <- overview
        accepted <- request(fill(initial), operator, "a" * 64).map(assertRight)
        _ <- reserve
        _ <- useConfig(previous)
        old <- overview
        blocked <- preview("east")
        denied <- request(fill(old), operator, "b" * 64)
        // Stopping intake and dispatch still leaves the previous reader enabled.
        partial <-
          configure(Configure(title, old.controls.version, false, false, false, true), admin)
            .map(assertRight)
        early <- configure(manual.copy(expectedVersion = partial.version), admin)
        stopped <-
          configure(Configure(title, partial.version, false, false, false, false), admin)
            .map(assertRight)
        before <- key
        paused <- overview
        stamp <- sql"SELECT extract(epoch FROM changed_at)::text FROM series_insight_controls"
          .query[String].unique.transact(transactor)
        // Since v4 the form version includes the release. Keep the timestamp unchanged.
        legacyVersion = previous match
          case "review-insight-v2" | "review-insight-v3" => stamp
          case _ => Sha256.hexUtf8(s"$previous|$stamp")
        stale <- configure(manual.copy(expectedVersion = Some(legacyVersion)), admin)
        resume = manual.copy(expectedVersion = paused.controls.version, ocrEnabled = true)
        forbidden <- configure(resume, operator)
        enabled <- configure(resume, admin).map(assertRight)
        after <- key
        current <- overview
        estimate <- preview("east")
        replay <- request(fill(initial), operator, "a" * 64).map(assertRight)
        cancelled <- sql"""
          SELECT r.operation FROM series_insight_requests r JOIN series_insight_events e
            ON e.request_id = r.id AND r.reason_code = e.code
          WHERE r.status = 'cancelled' AND e.code = 'configuration_changed' ORDER BY r.operation
        """.query[String].to[List].transact(transactor)
        staleQuote <- request(fill(old), operator, "b" * 64)
        fresh <- request(fill(current), operator, "c" * 64).map(assertRight)
      yield
        assert(!old.supported)
        assertEquals(old.upgradeAvailable, Some(true))
        assertEquals(paused.upgradeAvailable, None)
        assertEquals(blocked, ReservationEstimate.unavailable)
        assertEquals(denied.left.map(_.code), Left("FORBIDDEN"))
        assertEquals(early.left.map(_.code), Left("CONFLICT"))
        assertEquals(before, previous)
        assert(paused.supported)
        assertEquals(paused.controls, stopped)
        assertEquals(paused.pendingRequests, 2)
        assertEquals(stale.left.map(_.code), Left("CONFLICT"))
        assertEquals(forbidden.left.map(_.code), Left("FORBIDDEN"))
        assertEquals(after, "review-insight-v12")
        assertEquals(current.controls, enabled)
        assertEquals(current.pendingRequests, 0)
        assertEquals(current.latestRequestStatus, Some("cancelled"))
        assertEquals(current.budget, initial.budget)
        assert(estimate.available && !estimate.pendingReservation)
        assertEquals(replay, accepted)
        assertEquals(cancelled, List("fill", "ocr"))
        assertEquals(old.fill.targets, current.fill.targets)
        assertEquals(old.fill.maxMicros, current.fill.maxMicros)
        assertEquals(staleQuote.left.map(_.code), Left("CONFLICT"))
        assertEquals(fresh.status, "waiting")
    }

  test("counts only populated scopes and rejects stale or unconfirmed work without side effects"):
    withLedger {
      for
        _ <- enable
        empty <- overview
        noGames <- request(fill(empty), admin, "a" * 64)
        _ <- seedSeason
        view <- overview
        command = fill(view)
        bad = List(
          command.copy(mode = "unknown"),
          command.copy(confirmedTargets = command.confirmedTargets - 1),
          command.copy(confirmedMaxMicros = command.confirmedMaxMicros - 1L),
          command.copy(quote = view.rebuild.quote),
          command.copy(confirmRebuild = true),
          command.copy(gameTitleId = other),
          rebuild(view).copy(confirmRebuild = false),
        )
        denied <- request(command, user, "b" * 64)
        rejected <- bad.traverse(cmd => request(cmd, operator, "c" * 64))
        _ <- configure(
          manual.copy(expectedVersion = view.controls.version, manualEnabled = false),
          admin
        ).map(assertRight)
        stopped <- request(command, admin, "d" * 64)
        count <- requestCount
      yield
        assertEquals(empty.targets, 0)
        assert(noGames.isLeft)
        assertEquals(view.targets, 32)
        assertEquals(view.reusable, 0)
        assertEquals(view.fill.targets, 32)
        assertEquals(view.fill.maxMicros, 4480000L)
        assertEquals(view.budget.limitMicros, 20000000L)
        assertEquals(view.budget.availableMicros, 20000000L)
        assertEquals(denied.left.map(_.code), Left("FORBIDDEN"))
        assert(rejected.forall(_.isLeft))
        assertEquals(stopped.left.map(_.code), Left("FORBIDDEN"))
        assertEquals(count, 0)
    }

  test("OCR distinguishes a running generation from coverage of the next update"):
    withLedger {
      for
        _ <- seedSeason
        _ <- configure(manual.copy(ocrEnabled = true), admin).map(assertRight)
        view <- overview
        accepted <- request(fill(view), operator, "e" * 64).map(assertRight)
        _ <- startFullBatch(accepted.requestId)
        estimate <- preview("east")
        _ <- expireSendingAttempt
        interrupted <- preview("east")
        // A second call already sent by an older dispatcher still incurs its own charge.
        _ <- sql"UPDATE series_insight_attempts SET status='sending' WHERE status='leased'"
          .update.run.transact(transactor)
        inFlight <- preview("east")
      yield
        assertEquals(estimate, ReservationEstimate(true, 32, 4480000L, false, true))
        assertEquals(interrupted, estimate.copy(generating = false))
        assertEquals(inFlight, estimate)
    }

  test("OCR estimates count a new season and map pair once, without persisting a request"):
    withLedger {
      for
        _ <- seedSeason
        closed <- preview("west")
        _ <-
          configure(manual.copy(ocrEnabled = true, manualEnabled = false), admin).map(assertRight)
        existing <- preview("east")
        extra <- preview("west")
        invalid <- preview("unknown")
        _ <- useConfig("fixture-next")
        unsupported <- preview("east")
        count <- requestCount
      yield
        assertEquals(closed, ReservationEstimate(false, 0, 0L, false, false))
        assertEquals(existing, ReservationEstimate(true, 32, 4480000L, false, false))
        assertEquals(extra, ReservationEstimate(true, 36, 5040000L, false, false))
        assertEquals(invalid, closed)
        assertEquals(unsupported, closed)
        assertEquals(count, 0)
    }

  test("an oversized legacy name cannot authorize generation even when it trims to a valid region"):
    withLedger {
      def rename(padding: Int) =
        sql"""UPDATE map_masters SET name = repeat('　', $padding) || '東日本'
          WHERE legacy_id = 'east'""".update.run.transact(transactor)
      for
        _ <- seedSeason
        _ <- configure(manual.copy(ocrEnabled = true), admin).map(assertRight)
        _ <- rename(253)
        valid <- preview("east")
        quote <- overview
        _ <- rename(254)
        blocked <- preview("east")
        denied <- overview
        stale <- request(fill(quote), operator, "q" * 64)
        count <- requestCount
      yield
        assert(valid.available)
        assertEquals(quote.analysisStatus, "current")
        assert(!blocked.available)
        assertEquals(denied.analysisStatus, "unavailable")
        assertEquals(stale.left.map(_.code), Left("CONFLICT"))
        assertEquals(count, 0)
    }

  test("only maps in the requested population affect availability, including the unconfirmed pair"):
    withLedger {
      for
        _ <- seedSeason
        enabled <- configure(manual.copy(ocrEnabled = true), admin).map(assertRight)
        _ <- sql"""
          INSERT INTO map_masters(id, legacy_id, game_title_id, name, display_order)
          SELECT gen_random_uuid(), 'unused:' || legacy_id, id, '未使用', 3
          FROM game_titles WHERE legacy_id IN (${title.value}, ${other.value})
        """.update.run.transact(transactor)
        current <- overview
        existing <- preview("east")
        candidate <- preview(s"unused:${title.value}")
        map <- west
        _ <- maps.update(map.copy(name = "未分類")).map(assertRight)
        blocked <- overview
        stale <- request(fill(current), admin, "m" * 64)
        afterRename <- preview("east")
        _ <- sql"""
          UPDATE series_analysis_title_states SET pending_work = true WHERE current_artifact_id = $publication
        """.update.run.transact(transactor)
        pending <- overview
        rejected <- request(rebuild(pending), operator, "n" * 64)
        _ <- maps.update(map.copy(name = "\u0085\u2003西日本編\u202f")).map(assertRight)
        restored <- overview
        again <- preview("east")
        count <- requestCount
      yield
        assertEquals(current.analysisStatus, "current")
        assert(existing.available)
        assert(!candidate.available)
        assertEquals(blocked.analysisStatus, "unavailable")
        assertEquals(blocked.controls, enabled)
        assert(blocked.supported)
        assertEquals(stale.left.map(_.code), Left("CONFLICT"))
        assert(!afterRename.available)
        assertEquals(pending.analysisStatus, "unavailable")
        assertEquals(rejected.left.map(_.code), Left("CONFLICT"))
        assertEquals(restored.analysisStatus, "updating")
        assertEquals(again, existing)
        assertEquals(count, 0)
    }

  test(
    "a changed region retires every reading that used the map, including a concurrent publication"
  ):
    withLedger {
      def accept =
        overview.flatMap(view =>
          request(fill(view), admin, UUID.randomUUID().toString).map(assertRight)
        )
      def publish(scope: String) =
        accept.flatMap(a => recordAttempt(a.requestId, scope, None))
      for
        _ <- ready
        map <- west
        _ <- publish("overall") *> publish("season:spring:east") *>
          publish("season_map:spring:east:west")
        _ <- republish
        _ <- publish("overall") *> publish("map:east") *> publish("map:west")
        _ <- publish("season:spring:east") *> publish("season:summer") *>
          publish("season_map:summer:east")
        _ <- maps.update(map.copy(name = "\u00a0西日本編　")).map(assertRight)
        alias <- overview
        inFlight <- accept
        result <- commitWhileBlocked(
          xa =>
            recordAttemptTx(inFlight.requestId, "season_map:spring:east:west", None).transact(xa),
          maps.update(map.copy(name = "東日本編"))
        )
        latest <- overview
        untouched <- sql"SELECT scope_key FROM series_insight_readings ORDER BY scope_key"
          .query[String].to[List].transact(transactor)
        revision <-
          sql"SELECT input_revision FROM series_analysis_title_states WHERE previous_artifact_id = $publication"
            .query[Long].unique.transact(transactor)
      yield
        assertEquals(alias.reusable, 6)
        assertEquals(assertRight(result._2), ())
        assertEquals(untouched, List("map:east", "season:summer", "season_map:summer:east"))
        assertEquals(latest.reusable, 3)
        assertEquals(latest.fill.targets, 29)
        assertEquals(latest.budget.spentMicros, 120000L)
        assertEquals(revision, 1L)
        assertEquals(latest.analysisStatus, "current")
    }

  test("a concurrent retry reuses one operation while independent fills can wait for one batch"):
    withLedger {
      for
        view <- ready
        command = fill(view)
        key = "a" * 64
        results <- commitWhileBlocked(
          xa => PostgresSeriesInsightAdminOps.request(command, operator, key).transact(xa),
          request(command, operator, key),
        )
        accepted = assertRight(results._1)
        replay = assertRight(results._2)
        mismatch <- request(command.copy(confirmedTargets = 1), operator, key)
        again <- request(command, operator, "b" * 64).map(assertRight)
        conflict <- request(rebuild(view), admin, "c" * 64)
        latest <- overview
        rows <- sql"""
          SELECT artifact_id, operation, max_targets, max_micros FROM series_insight_requests
        """.query[(java.util.UUID, String, Int, Long)].to[List].transact(transactor)
      yield
        assertEquals(accepted.status, "ready")
        assertEquals(replay, accepted)
        assertEquals(mismatch.left.map(_.code), Left("IDEMPOTENCY_PAYLOAD_MISMATCH"))
        assertNotEquals(again.requestId, accepted.requestId)
        assert(conflict.isLeft)
        assertEquals(latest.pendingRequests, 2)
        assertEquals(latest.budget.reservedMicros, 0L)
        assertEquals(rows, List.fill(2)((publication, "fill", 32, 4480000L)))
    }

  test("a matching fill joins queued, leased and sending attempts even with no remaining budget"):
    withLedger {
      for
        _ <- setBudget(4480000L)
        initial <- ready
        accepted <- request(fill(initial), admin, "a" * 64).map(assertRight)
        _ <- startFullBatch(accepted.requestId)
        busy <- overview
        stale <- request(fill(initial), operator, "b" * 64)
        joined <- request(fill(busy), operator, "c" * 64).map(assertRight)
        otherActor <- request(fill(busy), admin, "c" * 64).map(assertRight)
        latest <- overview
        audit <- sql"""
          SELECT a.legacy_id, r.max_targets, r.max_micros, r.status, r.reason_code, e.code
          FROM series_insight_requests r
          JOIN momo_login_accounts a ON a.id = r.requested_by
          JOIN series_insight_events e ON e.request_id = r.id AND e.actor_id = r.requested_by
          WHERE r.id <> ${accepted.requestId}::uuid ORDER BY a.legacy_id, e.code
        """.query[(String, Int, Long, String, String, String)].to[List].transact(transactor)
        batches <- sql"""
          SELECT r.id::text, b.status FROM series_insight_batches b
          LEFT JOIN series_insight_requests r ON r.batch_id = b.id
        """.query[(String, String)].to[List].transact(transactor)
        _ <- useConfig("fixture-next")
        changed <- overview
        _ <- useConfig(PostgresInsightSchema.ConfigKey)
        _ <- republish
        next <- overview
        replay <- request(fill(busy), operator, "c" * 64).map(assertRight)
      yield
        assertEquals(busy.inProgress, 32)
        assertEquals(busy.reusable, 0)
        assertEquals(busy.fill.targets, 0)
        assertEquals(busy.fill.maxMicros, 0L)
        assertEquals(busy.fill.shortfallMicros, 0L)
        assertEquals(busy.rebuild.targets, 32)
        assertEquals(busy.budget.availableMicros, 0L)
        assertEquals(stale.left.map(_.code), Left("CONFLICT"))
        assertEquals(joined.status, "ready")
        assertEquals(replay, joined)
        assertNotEquals(otherActor.requestId, joined.requestId)
        val expected =
          for
            actor <- List(admin.value, operator.value).sorted
            code <- List("covered_by_fill", "manual_ready")
          yield (actor, 0, 0L, "cancelled", "covered_by_fill", code)
        assertEquals(audit, expected)
        assertEquals(latest.latestRequestStatus, Some("attached"))
        assertEquals(latest.pendingRequests, 0)
        assertEquals(latest.inProgress, 32)
        assertEquals(latest.latestBatch, busy.latestBatch)
        assertEquals(batches, List(accepted.requestId -> "running"))
        assertEquals(latest.budget, busy.budget)
        assertEquals(changed.inProgress, 0)
        assertEquals(changed.fill.targets, 32)
        assertEquals(next.inProgress, 0)
        assertEquals(next.latestBatch.map(_.status), Some("running"))
        assertEquals(next.fill.targets, 32)
        assertEquals(next.fill.shortfallMicros, 4480000L)
    }

  test("a covered fill never retries a later failure without a new positive quote"):
    withLedger {
      for
        initial <- ready
        accepted <- request(fill(initial), admin, "a" * 64).map(assertRight)
        _ <- startFullBatch(accepted.requestId)
        busy <- overview
        joined <- request(fill(busy), operator, "b" * 64).map(assertRight)
        _ <-
          sql"""
          UPDATE series_insight_attempts SET status = 'failed', charged_micros = 0,
            failure_code = 'dispatch_revoked', lease_id = NULL, lease_until = NULL, finished_at = now()
          WHERE status = 'sending'
        """.update.run.transact(transactor)
        replay <- request(fill(busy), operator, "b" * 64).map(assertRight)
        stale <- request(fill(busy), operator, "c" * 64)
        progress <- overview
        retry <- request(fill(progress), operator, "d" * 64).map(assertRight)
        latest <- overview
        queued <-
          sql"""
          SELECT id::text, max_targets, max_micros FROM series_insight_requests WHERE status = 'ready'
        """.query[(String, Int, Long)].to[List].transact(transactor)
      yield
        assertEquals(replay, joined)
        assertEquals(stale.left.map(_.code), Left("CONFLICT"))
        assertEquals(progress.inProgress, 31)
        assertEquals(progress.latestBatch.map(_.failed), Some(1))
        assertEquals(progress.latestRequestStatus, Some("attached"))
        assertEquals(progress.pendingRequests, 0)
        assertEquals(progress.fill.targets, 1)
        assertEquals(queued, List((retry.requestId, 1, 140000L)))
        assertEquals(latest.latestRequestStatus, Some("ready"))
        assertEquals(latest.pendingRequests, 1)
        assertEquals(latest.budget, progress.budget)
    }

  test(
    "an OCR reservation covered by a rebuild shows its status but a real cancellation remains visible"
  ):
    withLedger {
      def cancel(reason: String) =
        sql"""
          UPDATE series_insight_requests SET status = 'cancelled', reason_code = $reason
          WHERE operation = 'ocr' AND status IN ('waiting','ready')
        """.update.run.transact(transactor).map(rows => assertEquals(rows, 1))
      for
        _ <- seedSeason
        _ <- configure(manual.copy(ocrEnabled = true), admin).map(assertRight)
        _ <- mutation.transact(transactor)
        waiting <- overview
        accepted <- request(rebuild(waiting), operator, "r" * 64).map(assertRight)
        _ <- reserve
        _ <- republish
        _ <- sql"""
          UPDATE series_insight_requests r SET status = 'ready', artifact_id = s.current_artifact_id
          FROM series_analysis_title_states s WHERE s.game_title_id = r.game_title_id
        """.update.run.transact(transactor)
        _ <- startFullBatch(accepted.requestId)
        _ <- cancel("covered_by_rebuild")
        covered <- overview
        _ <- reserve
        _ <- cancel("permission_revoked")
        revoked <- overview
      yield
        assertEquals(covered.latestRequestStatus, Some("attached"))
        assertEquals(covered.pendingRequests, 0)
        assert(covered.rebuildPending)
        assertEquals(revoked.latestRequestStatus, Some("cancelled"))
    }

  private def assertUnavailable(change: => IO[Unit]): IO[Unit] =
    withLedger {
      for
        _ <- ready
        _ <- change
        current <- overview
        rejected <- request(fill(current), operator, "e" * 64)
        count <- requestCount
      yield
        assertEquals(current.analysisStatus, "unavailable")
        assertEquals(rejected.left.map(_.code), Left("CONFLICT"))
        assertEquals(count, 0)
    }

  test("a stale publication without queued analysis never creates an open-ended reservation"):
    assertUnavailable {
      sql"""
        UPDATE series_analysis_title_states SET input_revision = input_revision + 1,
          pending_work = false WHERE current_artifact_id = $publication
      """.update.run.transact(transactor).void
    }

  test("a failed radar update cannot reuse an older publication with the same input revision"):
    assertUnavailable {
      sql"""
        INSERT INTO series_radar_title_states(game_title_id, generation)
        SELECT game_title_id, 2 FROM series_analysis_title_states WHERE current_artifact_id = $publication
      """.update.run.transact(transactor).void
    }

  test("an unsupported contract is not current even when artifact and title versions match"):
    assertUnavailable {
      sql"""
        UPDATE series_analysis_title_states
        SET validation_contract_id = 'previous-reader-contract', current_artifact_id = NULL
        WHERE current_artifact_id = $publication
      """.update.run.transact(transactor) *> republish
    }

  test("a replacement rebuild retires a disabled sponsor only after validating the new quote"):
    withLedger {
      def login(enabled: Boolean) =
        sql"""UPDATE momo_login_accounts SET login_enabled=$enabled
          WHERE legacy_id=${operator.value}""".update.run.transact(transactor)
      for
        _ <- ready
        _ <- sql"""UPDATE series_analysis_title_states SET pending_work=true
          WHERE current_artifact_id=$publication""".update.run.transact(transactor)
        initial <- overview
        old <- request(rebuild(initial), operator, "a" * 64).map(assertRight)
        _ <- login(false)
        available <- overview
        command = rebuild(available)
        rejected <- request(command.copy(confirmedTargets = 0), admin, "b" * 64)
        unchanged <- sql"""SELECT status FROM series_insight_requests
          WHERE id=${old.requestId}::uuid""".query[String].unique.transact(transactor)
        replacement <- request(command, admin, "c" * 64).map(assertRight)
        _ <- login(true)
        replay <- request(rebuild(initial), operator, "a" * 64).map(assertRight)
        restored <- overview
        history <- sql"""SELECT r.status, e.code FROM series_insight_requests r
          JOIN series_insight_events e ON e.request_id=r.id AND e.code=r.reason_code
          WHERE r.id=${old.requestId}::uuid""".query[(String, String)].to[List].transact(transactor)
      yield
        assertEquals(available.pendingRequests, 0)
        assert(!available.rebuildPending)
        assertEquals(available.latestRequestStatus, None)
        assertEquals(rejected.left.map(_.code), Left("CONFLICT"))
        assertEquals(unchanged, "waiting")
        assertEquals(replacement.status, "waiting")
        assertEquals(replay, old)
        assertEquals(restored.pendingRequests, 1)
        assert(restored.rebuildPending)
        assertEquals(history, List(("cancelled", "permission_revoked")))
    }

  test("a concurrent restoration of a ready fill sponsor blocks a conflicting rebuild"):
    withLedger {
      for
        initial <- ready
        _ <- request(fill(initial), operator, "a" * 64).map(assertRight)
        _ <- sql"""UPDATE momo_login_accounts SET role='user'
          WHERE legacy_id=${operator.value}""".update.run.transact(transactor)
        available <- overview
        result <- commitWhileBlocked(
          xa => sql"""UPDATE momo_login_accounts SET role='operator'
            WHERE legacy_id=${operator.value}""".update.run.transact(xa),
          request(rebuild(available), admin, "b" * 64)
        )
        restored <- overview
        requests <- sql"SELECT operation,status FROM series_insight_requests"
          .query[(String, String)].to[List].transact(transactor)
      yield
        assertEquals(available.pendingRequests, 0)
        assertEquals(available.latestRequestStatus, None)
        assertEquals(result._2.left.map(_.code), Left("CONFLICT"))
        assertEquals(restored.pendingRequests, 1)
        assertEquals(restored.latestRequestStatus, Some("ready"))
        assertEquals(requests, List(("fill", "ready")))
    }

  List("fill", "rebuild").foreach { mode =>
    test(s"a ready $mode blocks competing work only until its publication is replaced"):
      withLedger {
        val rebuilding = mode == "rebuild"
        for
          initial <- ready
          command = if rebuilding then rebuild(initial) else fill(initial)
          original <- request(command, operator, "a" * 64).map(assertRight)
          _ <-
            sql"""
            UPDATE series_analysis_title_states SET pending_work = true, input_revision = input_revision + 1
            WHERE current_artifact_id = $publication
          """.update.run.transact(transactor)
          updating <- overview
          blocked <- request(rebuild(updating), admin, "b" * 64)
          // Publication has moved on, but the insight worker has not retired the old request yet.
          _ <- republish
          current <- overview
          accepted <-
            request(if rebuilding then fill(current) else rebuild(current), admin, "c" * 64)
          replay <- request(command, operator, "a" * 64).map(assertRight)
          latest <- overview
        yield
          assertEquals(updating.analysisStatus, "updating")
          assertEquals(updating.pendingRequests, 1)
          assertEquals(updating.rebuildPending, rebuilding)
          assertEquals(updating.latestRequestStatus, Some("ready"))
          assertEquals(blocked.left.map(_.code), Left("CONFLICT"))
          assertEquals(current.analysisStatus, "current")
          assertEquals(current.pendingRequests, 0)
          assert(!current.rebuildPending)
          assertEquals(current.latestRequestStatus, None)
          assertEquals(assertRight(accepted).status, "ready")
          assertEquals(replay, original)
          assertEquals(latest.pendingRequests, 1)
          assertEquals(latest.rebuildPending, !rebuilding)
      }
  }

  test("a rebuild waiting for normal analysis never binds to the previous success"):
    withLedger {
      for
        before <- ready
        _ <- sql"""
          UPDATE series_analysis_title_states SET pending_work = true WHERE current_artifact_id = $publication
        """.update.run.transact(transactor)
        stale <- request(rebuild(before), operator, "a" * 64)
        waiting <- overview
        accepted <- request(rebuild(waiting), operator, "b" * 64).map(assertRight)
        latest <- overview
        rejected <- request(fill(latest), admin, "c" * 64)
        target <- sql"""
          SELECT operation, artifact_id IS NULL FROM series_insight_requests
        """.query[(String, Boolean)].unique.transact(transactor)
      yield
        assertEquals(before.analysisStatus, "current")
        assert(stale.isLeft)
        assertEquals(waiting.analysisStatus, "updating")
        assertEquals(accepted.status, "waiting")
        assertEquals(target, ("rebuild", true))
        assert(latest.rebuildPending)
        assertEquals(latest.latestRequestStatus, Some("waiting"))
        assert(rejected.isLeft)
    }

  test(
    "reserving exactly the remaining amount is allowed while a one-microdollar shortfall stops intake"
  ):
    withLedger {
      for
        initial <- ready
        _ <- setBudget(initial.fill.maxMicros - 1L)
        short <- overview
        declined <- request(fill(short), operator, "a" * 64)
        _ <- setBudget(initial.fill.maxMicros)
        exact <- overview
        accepted <- request(fill(exact), operator, "b" * 64).map(assertRight)
        count <- requestCount
      yield
        assertEquals(short.fill.shortfallMicros, 1L)
        assertEquals(declined.left.map(_.code), Left("CONFLICT"))
        assertEquals(exact.fill.shortfallMicros, 0L)
        assertEquals(accepted.status, "ready")
        assertEquals(count, 1)
    }

  test("a fill accepted after settlement must not look like an earlier unresolved request"):
    withLedger {
      for
        initial <- ready
        original <- request(fill(initial), operator, "a" * 64).map(assertRight)
        _ <- recordAttempt(original.requestId, "overall", Some("delivery_unknown"))
        blocked <- overview
        _ = assertEquals(blocked.blockingUnknown, 1)
        _ = assertEquals(blocked.fill.quote, initial.fill.quote)
        page <- PostgresSeriesInsightSettlements.read(
          SeriesInsightSettlement.Query(Some(title), "unknown", None),
          admin
        ).transact(transactor).map(assertRight)
        ref = page.items.headOption.map(_.attemptRef).getOrElse(fail("missing unresolved charge"))
        decision =
          SeriesInsightSettlement.Command(
            ref,
            "resolve",
            "no_delivery",
            0L,
            "provider_not_received"
          )
        // Settlement and manual intake serialize on this administrator's idempotency lock.
        // Start intake first, then settle before it can revalidate the unchanged fill quote.
        result <- commitWhileBlocked(
          xa =>
            sql"""SELECT pg_advisory_xact_lock(hashtext(id::text), 5)
            FROM momo_login_accounts WHERE legacy_id=${admin.value}""".query[Unit].unique.transact(
              xa
            ),
          request(fill(initial), admin, "b" * 64),
          finishFirst = xa =>
            xa.rawTrans.apply(
              PostgresSeriesInsightSettlements.decide(decision, admin, "c" * 64)
            ).map(assertRight).void
        )
        accepted = assertRight(result._2)
        after <- overview
        // Worker retirement stops every request created at or before the settlement.
        ordering <-
          sql"""
          SELECT r.created_at > a.finished_at, r.updated_at = r.created_at, e.occurred_at = r.created_at
          FROM series_insight_requests r
          JOIN series_insight_events e ON e.request_id = r.id AND e.code = 'manual_ready'
          JOIN series_insight_attempts a ON a.artifact_id = r.artifact_id AND a.status = 'settled'
          WHERE r.id = ${accepted.requestId}::uuid
        """.query[(Boolean, Boolean, Boolean)].unique.transact(transactor)
      yield
        assertEquals(accepted.status, "ready")
        assertEquals(after.blockingUnknown, 0)
        assertEquals(after.fill.quote, initial.fill.quote)
        assertEquals(ordering, (true, true, true))
    }

  test("an unknown charge stays reserved but only blocks work on the same publication"):
    withLedger {
      for
        initial <- ready
        accepted <- request(fill(initial), admin, "a" * 64).map(assertRight)
        _ <- recordAttempt(accepted.requestId, "overall", Some("delivery_unknown"))
        view <- overview
        replay <- request(fill(initial), admin, "a" * 64).map(assertRight)
        rejected <-
          List(fill(view), rebuild(view)).traverse(command => request(command, admin, "b" * 64))
        count <- requestCount
        _ <- republish
        next <- overview
        renewed <- request(rebuild(next), admin, "c" * 64).map(assertRight)
      yield
        assertEquals(view.pendingRequests, 0)
        assertEquals(view.unknown, 1)
        assertEquals(view.blockingUnknown, 1)
        assertEquals(view.latestBatch.map(_.unknown), Some(1))
        assertEquals(view.budget.reservedMicros, 140000L)
        assertEquals(view.budget.spentMicros, 0L)
        assertEquals(view.budget.availableMicros, 19860000L)
        assertEquals(replay, accepted)
        assert(rejected.forall(_.isLeft))
        assertEquals(count, 1)
        assertEquals(next.unknown, 1)
        assertEquals(next.blockingUnknown, 0)
        assertEquals(next.budget, view.budget)
        assertEquals(renewed.status, "ready")
    }

  test("before dispatch a budget refusal reports the full quote even without attempts"):
    withLedger {
      for
        initial <- ready
        _ <- sql"""
          INSERT INTO series_insight_batches (
            id, game_title_id, artifact_id, config_key, mode, target_count, required_micros,
            status, available_micros, finished_at
          )
          SELECT gen_random_uuid(), game_title_id, $publication, config_key, 'fill',
                 ${initial.fill.targets}, ${initial.fill.maxMicros}, 'insufficient', 170000, now()
          FROM series_insight_controls
        """.update.run.transact(transactor)
        view <- overview
      yield
        val batch = view.latestBatch.getOrElse(fail("missing refused batch"))
        assertEquals(batch.requiredMicros, initial.fill.maxMicros)
        assertEquals(batch.availableMicros, Some(170000L))
        assertEquals(batch.cancelled, 0)
    }

  test("month rollover compares only the two unsent attempts against the next month's balance"):
    withLedger {
      val batchId = UUID.randomUUID()
      for
        initial <- ready
        accepted <- request(fill(initial), admin, "a" * 64).map(assertRight)
        _ <- startBatch(accepted.requestId, batchId, 3, "overall").transact(transactor)
        // One attempt was charged in the original month. The remaining two could not roll over.
        _ <-
        (sql"""
          UPDATE series_insight_attempts SET status = 'succeeded', charged_micros = 12000,
            lease_id = NULL, lease_until = NULL, finished_at = now()
          WHERE batch_id = $batchId AND status = 'sending'
        """.update.run *> sql"""
          UPDATE series_insight_attempts SET status = 'cancelled', charged_micros = 0,
            lease_id = NULL, lease_until = NULL, finished_at = now()
          WHERE batch_id = $batchId AND status IN ('leased','queued')
        """.update.run *> sql"""
          UPDATE series_insight_batches SET status = 'insufficient',
            available_micros = 170000, finished_at = now() WHERE id = $batchId
        """.update.run).transact(transactor)
        view <- overview
        stored <- sql"SELECT required_micros FROM series_insight_batches WHERE id = $batchId"
          .query[Long].unique.transact(transactor)
      yield
        val batch = view.latestBatch.getOrElse(fail("missing rollover refusal"))
        assertEquals(stored, 420000L)
        assertEquals(batch.requiredMicros, 280000L)
        assertEquals(batch.availableMicros, Some(170000L))
        assertEquals(batch.targets, 3)
        assertEquals(batch.succeeded, 1)
        assertEquals(batch.cancelled, 2)
        assertEquals(view.budget.spentMicros, 12000L)
        assertEquals(view.budget.reservedMicros, 0L)
    }

  test("a current success reduces fill only and keeps the final charge after a setting change"):
    withLedger {
      for
        initial <- ready
        accepted <- request(fill(initial), admin, "a" * 64).map(assertRight)
        _ <- recordAttempt(accepted.requestId, "overall", None)
        view <- overview
        stale <- request(fill(initial), admin, "b" * 64)
        _ <- useConfig("fixture-next")
        changed <- overview
      yield
        assertEquals(view.pendingRequests, 0)
        assertEquals(view.reusable, 1)
        assertEquals(view.latestBatch.map(_.succeeded), Some(1))
        assertEquals(view.fill.targets, 31)
        assertEquals(view.fill.maxMicros, 4340000L)
        assertEquals(view.rebuild.targets, 32)
        assertEquals(view.rebuild.maxMicros, 4480000L)
        assertEquals(view.budget.spentMicros, 12000L)
        assertEquals(view.budget.reservedMicros, 0L)
        assert(stale.isLeft)
        assertEquals(changed.reusable, 0)
        assertEquals(changed.fill.targets, 32)
        assertEquals(changed.budget.spentMicros, 12000L)
    }

  test("a retained reading covers only the last known input for its target"):
    withLedger {
      def start(accepted: Accepted, binding: String) =
        val batch = UUID.randomUUID()
        startBatch(accepted.requestId, batch, 1, "overall", binding).transact(transactor).as(batch)
      def failedRebuild(view: Overview, binding: String) =
        for
          accepted <- request(rebuild(view), admin, UUID.randomUUID().toString).map(assertRight)
          batch <- start(accepted, binding)
          _ <-
          (sql"""
              UPDATE series_insight_attempts SET status = 'failed', charged_micros = 0,
                failure_code = 'dispatch_revoked', lease_id = NULL, lease_until = NULL, finished_at = now()
              WHERE batch_id = $batch
            """.update.run *>
            sql"""
              UPDATE series_insight_batches SET status = 'failed', finished_at = now() WHERE id = $batch
            """.update.run).transact(transactor)
          result <- overview
        yield result
      for
        initial <- ready
        accepted <- request(fill(initial), admin, "a" * 64).map(assertRight)
        _ <- recordAttempt(accepted.requestId, "overall", None)
        current <- overview
        same <- failedRebuild(current, "fixture")
        changed <- failedRebuild(same, "revised")
        retained <-
          sql"SELECT count(*) FROM series_insight_readings".query[Long].unique.transact(transactor)
        reverted <- failedRebuild(changed, "fixture")
        revised <- failedRebuild(reverted, "revised")
        unrelated <- request(fill(revised), admin, "b" * 64).map(assertRight)
        _ <- recordAttempt(unrelated.requestId, "map:east", None)
        otherScope <- overview
        retry <- request(fill(otherScope), admin, "c" * 64).map(assertRight)
        _ <- start(retry, "revised")
        busy <- overview
      yield
        assertEquals(same.reusable, 1)
        assertEquals(changed.reusable, 0)
        assertEquals(changed.fill.targets, 32)
        assertEquals(retained, 1L)
        assertEquals(reverted.reusable, 1)
        assertEquals(otherScope.reusable, 1)
        assertEquals(busy.reusable, 1)
        assertEquals(busy.inProgress, 1)
        assertEquals(busy.fill.targets, 30)
    }

  test("an interrupted fill cannot cover unsent targets before or after settlement"):
    withLedger {
      for
        initial <- ready
        accepted <- request(fill(initial), operator, "a" * 64).map(assertRight)
        _ <- startFullBatch(accepted.requestId) *> expireSendingAttempt
        unknown <- overview
        _ <-
          sql"""
          INSERT INTO series_insight_settlements(attempt_id, action, basis, amount_micros, decided_by, reason_code)
          SELECT t.id, 'resolve', 'no_delivery', 0, a.id, 'provider_not_received'
          FROM series_insight_attempts t JOIN momo_login_accounts a ON a.legacy_id = ${admin.value}
          WHERE t.status = 'unknown'
        """.update.run.transact(transactor)
        settled <- overview
        retry <- request(fill(settled), admin, "b" * 64).map(assertRight)
        quote <- sql"""
          SELECT max_targets, max_micros FROM series_insight_requests WHERE id = ${retry.requestId}::uuid
        """.query[(Int, Long)].unique.transact(transactor)
      yield
        assertEquals(unknown.blockingUnknown, 1)
        assertEquals(settled.blockingUnknown, 0)
        assertEquals(unknown.budget.reservedMicros, 4480000L)
        assertEquals(settled.budget.reservedMicros, 4340000L)
        assertEquals(quote, (32, 4480000L))
        List(unknown, settled).foreach { view =>
          assertEquals(view.latestBatch.map(_.status), Some("running"))
          assertEquals(view.inProgress, 0)
          assertEquals(view.fill.targets, 32)
          assertEquals(view.fill.maxMicros, 4480000L)
        }
    }
