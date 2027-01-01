package momo.api.adapters.postgres

import java.time.Instant
import java.util.UUID

import cats.effect.{IO, Resource}
import cats.syntax.all.*
import io.circe.Json
import org.http4s.circe.*
import org.http4s.{Status, Uri}
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.bootstrap.ApiApp
import momo.api.config.AppConfig
import momo.api.http.HttpAssertions.{expectOk, expectStatus, jsonField}
import momo.api.http.{HttpAppTestFixtures, HttpRequestBodies}
import momo.api.integration.IntegrationSuite
import momo.api.testing.TestTags

final class PostgresMatchInsightReservationSpec extends IntegrationSuite with HttpAppTestFixtures:
  override protected def databaseTag: munit.Tag = TestTags.CanonicalDbIntegration
  override protected def identitySchema: PostgresIdentities = PostgresIdentities.Canonical
  override protected def runtimeResource(config: AppConfig): Resource[IO, ApiApp.WiredRuntime[IO]] =
    ApiApp.wiredWithHandles[IO](config.copy(database = Some(dbFixture().databaseConfig)))

  private val path = Uri.unsafeFromString("/api/matches")
  private val actor = "account_eu"
  private val held = "insight-event"
  private val now = Instant.parse("2026-10-01T00:00:00Z")
  private def fresh = UUID.randomUUID().toString

  private final case class Title(id: UUID, legacy: String, layout: String):
    def manual(number: Int): Json =
      HttpRequestBodies.Matches.confirmMatchWithNo(held, number).mapObject(
        _.add("gameTitleId", Json.fromString(id.toString))
          .add("seasonMasterId", Json.fromString(s"season-$legacy"))
          .add("mapMasterId", Json.fromString(s"map-$legacy"))
          .remove("reserveInsight")
      )

  private def seedTitle(legacy: String, layout: String, order: Int): IO[Title] =
    val id = UUID.randomUUID()
    (sql"""INSERT INTO game_titles(id, legacy_id, name, layout_family, display_order)
      VALUES ($id, $legacy, $legacy, $layout, $order)""".update.run *>
      sql"""INSERT INTO series_analysis_title_states(game_title_id,algorithm_version,
        artifact_schema_version,validation_contract_id,notification_baseline_state)
        SELECT $id,algorithm_version,artifact_schema_version,validation_contract_id,'initial'
        FROM series_analysis_release_state WHERE singleton_key='current'""".update.run *>
      sql"""INSERT INTO map_masters(id,legacy_id,game_title_id,name,display_order)
        VALUES (gen_random_uuid(),${s"map-$legacy"},$id,'東日本',1)""".update.run *>
      sql"""INSERT INTO season_masters(id,legacy_id,game_title_id,name,display_order)
        VALUES (gen_random_uuid(),${s"season-$legacy"},$id,'春',1)""".update.run)
      .transact(transactor).as(Title(id, legacy, layout))

  private def setup: IO[(Title, Boolean)] =
    for
      _ <- sql"""INSERT INTO held_events(id,legacy_id,held_date_iso,start_at)
        VALUES (gen_random_uuid(),$held,'2026-10-01',$now)""".update.run.transact(transactor)
      title <- seedTitle(s"momo-two-$fresh", "momotetsu_2", 1)
      migrated <- sql"""SELECT to_regclass('public.series_insight_requests') IS NOT NULL"""
        .query[Boolean].unique.transact(transactor)
      available <- PostgresInsightSchema.available.transact(transactor)
      _ = assertEquals(available, migrated)
      _ <- if migrated then
        sql"""INSERT INTO series_insight_controls(game_title_id,changed_by,config_key,ocr_enabled)
          SELECT ${title.id},id,${PostgresInsightSchema.ConfigKey},true FROM momo_login_accounts
          WHERE legacy_id='account_ponta'""".update.run.transact(transactor).void
      else IO.unit
    yield title -> migrated

  private def draft(title: Title, number: Int, ocr: Boolean): IO[Json] =
    val id = UUID.randomUUID()
    val retained = Option.when(ocr)(UUID.randomUUID())
    val alias = retained.map(_.toString)
    sql"""INSERT INTO match_drafts(id,legacy_id,created_by_account_id,game_title_id,
      layout_family,revenue_draft_id,legacy_revenue_draft_id,status,created_at,updated_at)
      SELECT $id,${s"draft-$id"},id,${title.id},${title.layout},$retained,$alias,'draft_ready',$now,$now
      FROM momo_login_accounts WHERE legacy_id='account_ponta'""".update.run.transact(
      transactor
    ).as(
      title.manual(number).mapObject(_.add("matchDraftId", Json.fromString(id.toString))
        .add("draftIds", Json.obj("revenue" -> alias.fold(Json.Null)(Json.fromString)))
        .add("reserveInsight", Json.True))
    )

  private def save(app: TestHttpApp, body: Json, key: String): IO[Json] =
    app.expectOk[Json](writePost(path, body, actor, Some(key)))

  private def preview(app: TestHttpApp, title: Title, reader: String): IO[Json] =
    app.expectOk[Json](readGet(
      Uri.unsafeFromString("/api/analytics/series-comparison/v2/insight-reservation")
        .withQueryParam("gameTitleId", title.id.toString)
        .withQueryParam("seasonMasterId", s"season-${title.legacy}")
        .withQueryParam("mapMasterId", s"map-${title.legacy}"),
      reader
    ))

  test(
    "only the confirmed OCR title is reserved, even with coalesced jobs and another affected title"
  ):
    httpAppResource("ocr-reservation").use { app =>
      val key = fresh
      val manualKey = fresh
      for
        (title, migrated) <- setup
        other <- seedTitle("other", "world", 2)
        manual <- save(app, other.manual(1), manualKey)
        optOut <-
          save(app, other.manual(1).mapObject(_.add("reserveInsight", Json.False)), manualKey)
        _ = assertEquals(manual, optOut)
        _ = assertEquals(manual.hcursor.downField("insightReservation").focus, None)
        first <- draft(title, 2, true)
        receipt <- save(app, first, key)
        replay <- save(app, first, key)
        _ = assertEquals(receipt, replay)
        _ = assertEquals(
          jsonField[String](receipt, "insightReservation"),
          if migrated then "reserved" else "unavailable"
        )
        _ <- app.expectStatus(
          writePost(path, first.mapObject(_.remove("reserveInsight")), actor, Some(key)),
          Status.Conflict
        )
        reservation <- preview(app, title, actor)
        _ = assertEquals(jsonField[Boolean](reservation, "pendingReservation"), migrated)
        _ = assertEquals(jsonField[Boolean](reservation, "generating"), false)
        next <- draft(title, 3, true)
        normal <- save(app, next.mapObject(_.remove("reserveInsight")), fresh)
        _ = assertEquals(
          normal.hcursor.get[String]("insightReservation").toOption,
          Option.when(migrated)("included")
        )
        requests <-
          sql"""SELECT legacy_game_title_id,input_revision FROM series_analysis_job_requests
          ORDER BY legacy_game_title_id,input_revision""".query[(
              String,
              Long
          )].to[List].transact(transactor)
        _ = assertEquals(
          requests,
          List(
            title.legacy -> 1L,
            title.legacy -> 2L,
            other.legacy -> 1L,
            other.legacy -> 2L,
            other.legacy -> 3L
          )
        )
        _ <- if migrated then
          sql"""SELECT r.legacy_game_title_id,i.input_revision,i.status,a.legacy_id,e.code,j.input_revision
            FROM series_insight_requests i JOIN series_analysis_job_requests r
              ON (r.id,r.game_title_id,r.input_revision)=(i.analysis_request_id,i.game_title_id,i.input_revision)
            JOIN series_analysis_jobs j ON j.id=r.assigned_job_id
            JOIN momo_login_accounts a ON a.id=i.requested_by
            JOIN series_insight_events e ON e.request_id=i.id
            WHERE i.operation='ocr' AND i.game_title_id=${title.id}"""
            .query[(String, Long, String, String, String, Long)].to[List]
            .transact(transactor).map(rows =>
              assertEquals(
                rows,
                List((title.legacy, 1L, "waiting", actor, "ocr_reserved", 2L))
              )
            )
        else IO.unit
      yield ()
    }

  test("only an enabled OCR sponsor promises coverage in both preview and confirmation"):
    httpAppResource("ocr-reservation-sponsor").use { app =>
      def login(enabled: Boolean): IO[Unit] =
        sql"UPDATE momo_login_accounts SET login_enabled=$enabled WHERE legacy_id=$actor"
          .update.run.transact(transactor).void
      def confirm(title: Title, number: Int, reserve: Boolean): IO[Json] =
        draft(title, number, true).flatMap { body =>
          val payload = body.mapObject(_.add("reserveInsight", Json.fromBoolean(reserve)))
          app.expectOk[Json](writePost(path, payload, Some(fresh)))
        }
      (for
        (title, migrated) <- setup
        _ = assume(migrated, "Requires the momo-db insight ledger migrations")
        first <- draft(title, 1, true)
        _ <- save(app, first, fresh)
        _ <- login(false)
        missing <- preview(app, title, DefaultAccountId)
        optedOut <- confirm(title, 2, reserve = false)
        replacement <- confirm(title, 3, reserve = true)
        pending <- preview(app, title, DefaultAccountId)
        _ <- sql"""UPDATE series_insight_controls SET ocr_enabled=false
          WHERE game_title_id=${title.id}""".update.run.transact(transactor)
        included <- confirm(title, 4, reserve = false)
      yield
        assertEquals(jsonField[Boolean](missing, "pendingReservation"), false)
        assertEquals(optedOut.hcursor.downField("insightReservation").focus, None)
        assertEquals(jsonField[String](replacement, "insightReservation"), "reserved")
        assertEquals(jsonField[Boolean](pending, "pendingReservation"), true)
        assertEquals(jsonField[String](included, "insightReservation"), "included")
      ).guarantee(login(true))
    }

  test("a pending reservation from the previous generator does not promise OCR coverage"):
    httpAppResource("ocr-reservation-upgrade").use { app =>
      for
        (title, migrated) <- setup
        _ = assume(migrated, "Requires the momo-db insight ledger migrations")
        first <- draft(title, 1, true)
        _ <- save(app, first, fresh)
        _ <- sql"""UPDATE series_insight_controls SET config_key = 'review-insight-v4'
          WHERE game_title_id = ${title.id}""".update.run.transact(transactor)
        next <- draft(title, 2, true)
        receipt <- save(app, next.mapObject(_.remove("reserveInsight")), fresh)
      yield assertEquals(receipt.hcursor.downField("insightReservation").focus, None)
    }

  test(
    "the durable request prevents key reuse after replay expiry and rolls back the whole confirmation"
  ):
    httpAppResource("ocr-reservation-rollback").use { app =>
      val key = fresh
      for
        (title, migrated) <- setup
        original <- draft(title, 1, true)
        _ <- save(app, original, key)
        // Simulate expiry of this one synthetic HTTP replay without deleting the ledger entry.
        expired <- sql"DELETE FROM idempotency_keys WHERE key=${UUID.fromString(key)}"
          .update.run.transact(transactor)
        _ = assertEquals(expired, 1)
        another <- draft(title, 2, true)
        sameKey = key.replace("-", "")
        _ <- if migrated then
          app.expectStatus(writePost(path, another, actor, Some(sameKey)), Status.Conflict)
        else save(app, another, sameKey).void
        counts <- sql"""SELECT
          (SELECT count(*) FROM matches),
          (SELECT count(*) FROM match_drafts WHERE status='draft_ready'),
          (SELECT count(*) FROM series_analysis_job_requests),
          input_revision FROM series_analysis_title_states WHERE game_title_id=${title.id}"""
          .query[(Long, Long, Long, Long)].unique.transact(transactor)
      yield assertEquals(counts, if migrated then (1L, 1L, 1L, 1L) else (2L, 0L, 2L, 2L))
    }

  test("an unavailable intake still confirms the match and replay cannot schedule it later"):
    httpAppResource("ocr-reservation-paused").use { app =>
      val key = fresh
      for
        (title, migrated) <- setup
        body <- draft(title, 1, true)
        receipt <- if migrated then
          commitWhileBlocked(
            xa => sql"""UPDATE series_insight_controls SET ocr_enabled=false
              WHERE game_title_id=${title.id}""".update.run.transact(xa),
            save(app, body, key)
          ).map(_._2)
        else save(app, body, key)
        _ <- if migrated then sql"""UPDATE series_insight_controls SET ocr_enabled=true
          WHERE game_title_id=${title.id}""".update.run.transact(transactor).void else IO.unit
        replay <- save(app, body, key)
        confirmed <-
          sql"""SELECT count(*) FROM matches m JOIN match_drafts d ON d.confirmed_match_id=m.id
          WHERE d.status='confirmed'""".query[Long].unique.transact(transactor)
        count <- if migrated then sql"""SELECT count(*) FROM series_insight_requests
          WHERE game_title_id=${title.id}""".query[Long].unique.transact(transactor)
        else IO.pure(0L)
      yield
        assertEquals(receipt, replay)
        assertEquals(jsonField[String](receipt, "insightReservation"), "unavailable")
        assertEquals(confirmed, 1L)
        assertEquals(count, 0L)
    }

  private def assertUnavailableReservation(change: Title => IO[Unit]): IO[Unit] =
    httpAppResource("ocr-reservation-unavailable").use { app =>
      for
        (title, migrated) <- setup
        _ = assume(migrated, "Requires the momo-db insight ledger migrations")
        body <- draft(title, 1, true)
        _ <- change(title)
        saved <- save(app, body, fresh)
        counts <- sql"""SELECT (SELECT count(*) FROM matches),
          (SELECT count(*) FROM series_analysis_job_requests),
          (SELECT count(*) FROM series_insight_requests WHERE game_title_id=${title.id})"""
          .query[(Long, Long, Long)].unique.transact(transactor)
      yield
        assertEquals(jsonField[String](saved, "insightReservation"), "unavailable")
        assertEquals(counts, (1L, 1L, 0L))
    }

  test("a newer insight configuration preserves the match without scheduling incompatible work"):
    assertUnavailableReservation { title =>
      sql"""UPDATE series_insight_controls SET config_key='fixture-next'
        WHERE game_title_id=${title.id}""".update.run.transact(transactor).void
    }

  test("confirmation checks the newly inserted match even when its map had no previous matches"):
    assertUnavailableReservation { title =>
      sql"""UPDATE map_masters SET name='未分類'
        WHERE game_title_id=${title.id}""".update.run.transact(transactor).void
    }

  test("a reservation rejects missing keys, manual drafts, unsupported and mismatched titles"):
    httpAppResource("ocr-reservation-validation").use { app =>
      def rejects(body: Json) =
        app.expectStatus(writePost(path, body, actor, Some(fresh)), Status.UnprocessableContent)
      for
        (title, _) <- setup
        other <- seedTitle("other", "world", 2)
        ocr <- draft(title, 1, true)
        _ <- app.expectStatus(writePost(path, ocr, actor, None), Status.UnprocessableContent)
        _ <- rejects(title.manual(1).mapObject(_.add("reserveInsight", Json.True)))
        manual <- draft(title, 1, false)
        _ <- rejects(manual)
        unsupported <- draft(other, 1, true)
        _ <- rejects(unsupported)
        mismatch = title.manual(1).deepMerge(unsupported.mapObject(
          _.remove("gameTitleId").remove("mapMasterId").remove("seasonMasterId")
        ))
        _ <- rejects(mismatch)
        _ <- rejects(ocr.mapObject(_.add("draftIds", Json.obj())))
        count <- sql"SELECT count(*) FROM matches".query[Long].unique.transact(transactor)
        changed <- sql"""SELECT count(*) FROM match_drafts WHERE status<>'draft_ready'"""
          .query[Long].unique.transact(transactor)
      yield
        assertEquals(count, 0L)
        assertEquals(changed, 0L)
    }
