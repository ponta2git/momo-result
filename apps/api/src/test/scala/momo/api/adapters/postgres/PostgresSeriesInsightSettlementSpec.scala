package momo.api.adapters.postgres

import java.util.UUID

import cats.effect.{IO, Resource}
import cats.syntax.all.*
import io.circe.Json
import org.http4s.Status
import org.http4s.circe.*
import org.http4s.implicits.*
import org.typelevel.ci.CIString
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.bootstrap.ApiApp
import momo.api.config.AppConfig
import momo.api.domain.SeriesInsight.{Configure, Request}
import momo.api.domain.SeriesInsightSettlement.{Command, Query}
import momo.api.http.HttpAppTestFixtures
import momo.api.http.HttpAssertions.{expectOk, expectStatus, headerValue, jsonField}
import momo.api.testing.AppErrorAssertions.assertRight
import momo.api.testing.TestTags

final class PostgresSeriesInsightSettlementSpec extends PostgresSeriesInsightAdminFixtures
    with HttpAppTestFixtures:
  override protected def databaseTag: munit.Tag = TestTags.CanonicalDbIntegration
  override protected def identitySchema: PostgresIdentities = PostgresIdentities.Canonical
  override protected def runtimeResource(config: AppConfig): Resource[IO, ApiApp.WiredRuntime[IO]] =
    ApiApp.wiredWithHandles[IO](config.copy(database = Some(dbFixture().databaseConfig)))

  private val path = uri"/api/admin/series-analysis/insights/settlements"
  private val unknown = Query(Some(title), "unknown", None)
  private val max = 140000L
  private def fresh: String = UUID.randomUUID().toString
  private def estimate(ref: String) =
    Command(ref, "resolve", "maximum", max, "records_inconclusive")
  private def body(command: Command): Json = Json.obj(
    "attemptRef" -> Json.fromString(command.attemptRef),
    "action" -> Json.fromString(command.action),
    "basis" -> Json.fromString(command.basis),
    "amountMicros" -> Json.fromLong(command.amountMicros),
    "reasonCode" -> Json.fromString(command.reasonCode),
  )

  private def pending: IO[String] =
    for
      _ <- seedSeason
      _ <- PostgresSeriesInsightAdminOps.configure(
        Configure(title, None, false, true, true, false),
        admin
      ).transact(transactor).map(assertRight)
      overview <-
        PostgresSeriesInsightAdminOps.overview(title).transact(transactor).map(assertRight)
      e = overview.fill
      accepted <- PostgresSeriesInsightAdminOps.request(
        Request(title, "fill", e.quote, e.targets, e.maxMicros, false),
        admin,
        fresh
      ).transact(transactor).map(assertRight)
    yield accepted.requestId

  private def uncertain: IO[String] =
    for
      request <- pending
      _ <- recordAttempt(request, "overall", Some("delivery_unknown"))
      page <-
        PostgresSeriesInsightSettlements.read(unknown, admin).transact(transactor).map(assertRight)
    yield page.items.headOption.map(_.attemptRef).getOrElse(fail("missing unresolved charge"))

  private def decide(command: Command, key: String) =
    PostgresSeriesInsightSettlements.decide(command, admin, key).transact(transactor)

  private def totals: IO[(Long, Long)] = sql"""
    SELECT b.reserved_micros, b.spent_micros FROM series_insight_budgets b
    JOIN series_insight_attempts a ON a.month = b.month
  """.query[(Long, Long)].unique.transact(transactor)

  test("the fixed database rejects both routes and the new ledger rejects a nonexistent charge"):
    ledgerInstalled.flatMap { installed =>
      httpAppResource("charge-availability").use { app =>
        for
          _ <- app.expectStatus(
            readGet(path, admin.value),
            if installed then Status.Ok else Status.ServiceUnavailable
          )
          _ <- app.expectStatus(
            writePost(path, body(estimate("a" * 64)), admin.value, Some(fresh)),
            if installed then Status.Conflict else Status.ServiceUnavailable
          )
        yield ()
      }
    }

  test(
    "only administrators can inspect or settle an uncertain charge and must identify the evidence"
  ):
    withLedger {
      httpAppResource("charge-access").use { app =>
        for
          ref <- uncertain
          command = estimate(ref)
          _ <- List(operator, user).traverse_ { account =>
            app.expectStatus(readGet(path, account.value), Status.Forbidden) *>
              app.expectStatus(
                writePost(path, body(command), account.value, Some(fresh)),
                Status.Forbidden
              )
          }
          _ <- app.expectStatus(
            writePost(path, body(command), admin.value),
            Status.UnprocessableContent
          )
          denied <-
            PostgresSeriesInsightSettlements.decide(command, operator, fresh).transact(transactor)
          hidden <- PostgresSeriesInsightSettlements.read(unknown, operator).transact(transactor)
          _ = assertEquals(denied.left.map(_.code), Left("FORBIDDEN"))
          _ = assertEquals(hidden.left.map(_.code), Left("FORBIDDEN"))
          response <- app.run(readGet(path.withQueryParam("gameTitleId", title.value), admin.value))
          _ = assertEquals(response.status, Status.Ok)
          _ = assertEquals(headerValue(response, CIString("Cache-Control")), "private, no-store")
          raw <- response.as[Json]
          items = jsonField[List[Json]](raw, "items")
          _ = assertEquals(items.size, 1)
          row = items.headOption.getOrElse(fail("missing charge"))
          _ = assertEquals(
            row.asObject.map(_.keys.toSet),
            Some(Set(
              "attemptRef",
              "gameTitleName",
              "memberName",
              "scopeKind",
              "sentAt",
              "month",
              "maxMicros",
              "cause"
            ))
          )
          _ = assertEquals(jsonField[String](row, "attemptRef"), ref)
          _ = assert(ref.matches("[0-9a-f]{64}"))
          _ = assertEquals(jsonField[String](row, "cause"), "unconfirmed")
          _ = assertEquals(jsonField[Long](row, "maxMicros"), max)
          _ <-
            List(path.withQueryParam("after", ref), path.withQueryParam("gameTitleId", other.value))
              .traverse_(uri =>
                app.expectOk[Json](readGet(uri, admin.value)).map(result =>
                  assertEquals(jsonField[List[Json]](result, "items"), Nil)
                )
              )
          bad = List(
            command.copy(amountMicros = max - 1),
            command.copy(attemptRef = "invalid"),
            command.copy(reasonCode = "billing_record"),
            command.copy(basis = "usage", amountMicros = max + 1, reasonCode = "provider_usage"),
            command.copy(
              basis = "no_delivery",
              amountMicros = 1L,
              reasonCode = "provider_not_received"
            ),
          )
          _ <- bad.traverse_(cmd =>
            app.expectStatus(
              writePost(path, body(cmd), admin.value, Some(fresh)),
              Status.UnprocessableContent
            )
          )
          balance <- totals
          count <- sql"SELECT count(*) FROM series_insight_settlements".query[Long].unique.transact(
            transactor
          )
        yield
          assertEquals(balance, (max, 0L))
          assertEquals(count, 0L)
      }
    }

  test("billing uses the published scope even with delimiters and never invents it after cleanup"):
    withLedger {
      def attempt = PostgresSeriesInsightSettlements.read(unknown, admin)
        .transact(
          transactor
        ).map(assertRight).map(_.items.headOption.getOrElse(fail("missing charge")))
      for
        id <- pending
        _ <- recordAttempt(id, "season_map:spring:east:west", Some("usage_unknown"))
        sent <- attempt
        _ <- republish *> republish
        _ <- sql"DELETE FROM series_analysis_artifacts WHERE id = ${publication.toString}"
          .update.run.transact(transactor)
        expired <- attempt
        result <- decide(estimate(sent.attemptRef), fresh)
      yield
        assertEquals(sent.cause, "unconfirmed")
        assertEquals(sent.scopeKind, "season_map")
        assertEquals(sent.seasonName, Some("春"))
        assertEquals(sent.mapName, Some("西日本"))
        assertEquals(expired, sent.copy(seasonName = None, mapName = None))
        assertEquals(assertRight(result).amountMicros, max)
    }

  test("a maximum is corrected once on the original month even after shutdown and republication"):
    withLedger {
      httpAppResource("charge-correct").use { app =>
        val key = fresh
        def submit(command: Command, id: String) =
          writePost(path, body(command), admin.value, Some(id))
        def history(state: String) = app.expectOk[Json](readGet(
          path.withQueryParam("state", state),
          admin.value
        )).map(jsonField[List[Json]](_, "items"))
        for
          ref <- uncertain
          _ <- republish
          _ <-
            sql"UPDATE series_insight_controls SET enabled = false, manual_enabled = false".update.run.transact(
              transactor
            )
          _ <-
            sql"""INSERT INTO series_insight_budgets(month)
            SELECT (month + interval '1 month')::date FROM series_insight_attempts""".update.run.transact(
              transactor
            )
          command = estimate(ref)
          correction = Command(ref, "correct", "usage", 12345L, "billing_record")
          _ <- app.expectStatus(submit(correction, fresh), Status.Conflict)
          paid <- app.expectOk[Json](submit(command, key))
          duplicate <- app.expectOk[Json](submit(command, key))
          _ = assertEquals(duplicate, paid)
          _ <- app.expectStatus(submit(correction, key), Status.Conflict)
          estimated <- history("estimated")
          _ = assertEquals(estimated.size, 1)
          _ <- totals.map(balance => assertEquals(balance, (0L, max)))
          corrected <- app.expectOk[Json](submit(correction, fresh))
          _ = assertEquals(jsonField[String](corrected, "month"), jsonField[String](paid, "month"))
          _ <- app.expectStatus(submit(correction, fresh), Status.Conflict)
          // The ledger receipt remains identical after HTTP replay expires and a correction exists.
          _ <-
            sql"DELETE FROM idempotency_keys WHERE key=${UUID.fromString(key)}".update.run.transact(
              transactor
            )
          _ <- app.expectStatus(submit(correction, key), Status.Conflict)
          replay <- app.expectOk[Json](submit(command, key.replace("-", "")))
          _ = assertEquals(replay, paid)
          _ <- List("unknown", "estimated").traverse_(state =>
            history(state).map(rows => assertEquals(rows, Nil))
          )
          resolved <- history("resolved")
          row = resolved.headOption.getOrElse(fail("missing history"))
          original = jsonField[Json](row, "original")
          changed = jsonField[Json](row, "correction")
          _ = assertEquals(jsonField[String](original, "basis"), "maximum")
          _ = assertEquals(jsonField[Long](original, "amountMicros"), max)
          _ = assertEquals(jsonField[Long](changed, "amountMicros"), 12345L)
          _ = assertEquals(jsonField[String](changed, "reasonCode"), "billing_record")
          _ = assert(jsonField[String](original, "decidedBy").nonEmpty)
          _ = assertEquals(
            jsonField[String](original, "decidedAt"),
            jsonField[String](paid, "decidedAt")
          )
          _ <- totals.map(balance => assertEquals(balance, (0L, 12345L)))
          audit <- sql"""SELECT e.code FROM series_insight_events e
            JOIN series_insight_settlements s ON s.attempt_id = e.attempt_id
              AND s.decided_by = e.actor_id AND s.decided_at = e.occurred_at
            JOIN momo_login_accounts a ON a.id = e.actor_id
            WHERE a.legacy_id = ${admin.value} ORDER BY e.code""".query[String].to[List].transact(
            transactor
          )
          counts <-
            sql"""SELECT
            (SELECT count(*) FROM series_insight_requests),
            (SELECT count(*) FROM series_insight_attempts),
            (SELECT count(*) FROM series_insight_batches WHERE status = 'failed'),
            (SELECT reserved_micros + spent_micros FROM series_insight_budgets ORDER BY month DESC LIMIT 1)
          """.query[(Long, Long, Long, Long)].unique.transact(transactor)
        yield
          assertEquals(audit, List("charge_correct", "charge_resolve"))
          assertEquals(counts, (1L, 1L, 1L, 0L))
      }
    }

  test(
    "concurrent retries return a single receipt for confirmed non-delivery and release the hold"
  ):
    withLedger {
      val key = fresh
      for
        ref <- uncertain
        cmd = Command(ref, "resolve", "no_delivery", 0L, "provider_not_received")
        result <- commitWhileBlocked(
          xa => PostgresSeriesInsightSettlements.decide(cmd, admin, key).transact(xa),
          decide(cmd, key),
        )
        retry <- decide(estimate(ref), key)
        change <- decide(Command(ref, "correct", "usage", 1L, "provider_usage"), fresh)
        balance <- totals
        count <- sql"SELECT count(*) FROM series_insight_events WHERE attempt_id IS NOT NULL"
          .query[Long].unique.transact(transactor)
      yield
        assertEquals(assertRight(result._1), assertRight(result._2))
        assertEquals(retry.left.map(_.code), Left("IDEMPOTENCY_PAYLOAD_MISMATCH"))
        assertEquals(change.left.map(_.code), Left("CONFLICT"))
        assertEquals(balance, (0L, 0L))
        assertEquals(count, 1L)
    }

  test("two administrators cannot resolve the same charge twice, nor correct verified usage"):
    withLedger {
      for
        ref <- uncertain
        _ <- sql"UPDATE momo_login_accounts SET role='admin' WHERE legacy_id=${operator.value}"
          .update.run.transact(transactor)
        cmd = Command(ref, "resolve", "usage", 99L, "provider_usage")
        result <- commitWhileBlocked(
          xa => PostgresSeriesInsightSettlements.decide(cmd, admin, fresh).transact(xa),
          PostgresSeriesInsightSettlements.decide(
            estimate(ref),
            operator,
            fresh
          ).transact(transactor)
        )
        change <- decide(cmd.copy(action = "correct", amountMicros = 77L), fresh)
        balance <- totals
      yield
        assertEquals(assertRight(result._1).amountMicros, 99L)
        assertEquals(result._2.left.map(_.code), Left("CONFLICT"))
        assertEquals(change.left.map(_.code), Left("CONFLICT"))
        assertEquals(balance, (0L, 99L))
    }

  test("active sends and unsent attempts are never displayed or settled"):
    withLedger {
      for
        request <- pending
        _ <- startFullBatch(request)
        refs <- sql"""SELECT DISTINCT ON (status) encode(sha256(uuid_send(id)), 'hex')
          FROM series_insight_attempts""".query[String].to[List].transact(transactor)
        blocked <- refs.traverse(ref => decide(estimate(ref), fresh))
        page <- PostgresSeriesInsightSettlements.read(
          unknown,
          admin
        ).transact(transactor).map(assertRight)
        counts <- sql"SELECT reserved_micros,spent_micros FROM series_insight_budgets"
          .query[(Long, Long)].unique.transact(transactor)
      yield
        assertEquals(refs.size, 3)
        assert(blocked.forall(_.isLeft))
        assertEquals(page.items, Nil)
        assertEquals(counts, (max * 32, 0L))
    }
