package momo.api.adapters.postgres

import java.util.UUID

import cats.effect.{IO, Resource}
import io.circe.Json
import org.http4s.Status
import org.http4s.circe.*
import org.http4s.implicits.*
import org.typelevel.doobie.implicits.*

import momo.api.bootstrap.ApiApp
import momo.api.config.AppConfig
import momo.api.http.HttpAppTestFixtures
import momo.api.http.HttpAssertions.{expectOk, expectResponse, expectStatus, jsonField}
import momo.api.testing.TestTags

final class PostgresSeriesInsightHttpSpec extends PostgresSeriesInsightAdminFixtures
    with HttpAppTestFixtures:
  override protected def databaseTag: munit.Tag = TestTags.CanonicalDbIntegration
  override protected def identitySchema: PostgresIdentities = PostgresIdentities.Canonical
  override protected def runtimeResource(config: AppConfig): Resource[IO, ApiApp.WiredRuntime[IO]] =
    ApiApp.wiredWithHandles[IO](config.copy(database = Some(dbFixture().databaseConfig)))

  private val path = uri"/api/admin/series-analysis/insights"
  private val view = path.withQueryParam("gameTitleId", title.value)
  private val preview = uri"/api/analytics/series-comparison/v2/insight-reservation"
    .withQueryParam("gameTitleId", title.value)
    .withQueryParam("seasonMasterId", "summer")
    .withQueryParam("mapMasterId", "west")
  private def key = Some(UUID.randomUUID().toString)
  private val configure = Json.obj(
    "gameTitleId" -> Json.fromString(title.value),
    "manualEnabled" -> Json.True,
    "ocrEnabled" -> Json.True,
    "dispatchEnabled" -> Json.False,
    "readingEnabled" -> Json.False,
  )

  test("intake and control changes have distinct permissions, replay and no billing side effects"):
    withLedger {
      httpAppResource("insight-intake").use { app =>
        val enable = writePost(path / "controls", configure, admin.value, key)
        for
          _ <- seedSeason
          _ <- app.expectStatus(readGet(view, user.value), Status.Forbidden)
          _ <- app.expectStatus(
            writePost(path / "controls", configure, operator.value, key),
            Status.Forbidden
          )
          _ <-
            app.expectStatus(writePost(path / "controls", configure), Status.UnprocessableContent)
          initial <- app.expectOk[Json](readGet(view, operator.value))
          _ = assertEquals(initial.hcursor.downField("controls").downField("version").focus, None)
          _ = assertEquals(initial.hcursor.downField("latestBatch").focus, None)
          _ = assertEquals(initial.hcursor.downField("latestRequestStatus").focus, None)
          changed <- app.expectOk[Json](enable)
          again <- app.expectOk[Json](enable)
          _ = assertEquals(again, changed)
          _ <- app.expectStatus(
            writePost(path / "controls", configure, admin.value, key),
            Status.Conflict
          )
          hint <- app.expectOk[Json](readGet(preview, user.value))
          _ = assertEquals(
            hint,
            Json.obj(
              "available" -> Json.True,
              "targets" -> Json.fromInt(36),
              "maxMicros" -> Json.fromLong(5040000L),
              "pendingReservation" -> Json.False,
              "generating" -> Json.False
            )
          )
          current <- app.expectOk[Json](readGet(view, operator.value))
          fill = jsonField[Json](current, "fill")
          body = Json.obj(
            "gameTitleId" -> Json.fromString(title.value),
            "mode" -> Json.fromString("fill"),
            "quote" -> jsonField[Json](fill, "quote"),
            "confirmedTargets" -> jsonField[Json](fill, "targets"),
            "confirmedMaxMicros" -> jsonField[Json](fill, "maxMicros"),
            "confirmRebuild" -> Json.False,
          )
          _ <-
            app.expectStatus(writePost(path / "requests", body, user.value, key), Status.Forbidden)
          _ <- app.expectStatus(
            writePost(path / "requests", body, operator.value),
            Status.UnprocessableContent
          )
          submitKey = key
          submit = writePost(path / "requests", body, operator.value, submitKey)
          accepted <- app.expectResponse[Json](submit, Status.Accepted)
          pending <- app.expectOk[Json](readGet(view, operator.value))
          replay <- app.expectResponse[Json](submit, Status.Accepted)
          different = body.mapObject(_.add("confirmRebuild", Json.True))
          _ <- app.expectStatus(
            writePost(path / "requests", different, operator.value, submitKey),
            Status.Conflict
          )
          counts <- sql"""
            SELECT (SELECT count(*) FROM series_insight_requests),
                   (SELECT count(*) FROM series_insight_events),
                   (SELECT count(*) FROM series_insight_attempts),
                   (SELECT count(*) FROM series_insight_budgets)
          """.query[(Long, Long, Long, Long)].unique.transact(transactor)
        yield
          assertEquals(jsonField[String](accepted, "status"), "ready")
          assertEquals(jsonField[Int](pending, "pendingRequests"), 1)
          assertEquals(accepted, replay)
          assertEquals(counts, (1L, 2L, 0L, 0L))
      }
    }

  test("an administrator can confirm the previous settings unchanged in one request"):
    withLedger {
      httpAppResource("insight-upgrade").use { app =>
        for
          _ <- seedSeason
          _ <- app.expectOk[Json](writePost(path / "controls", configure, admin.value, key))
          _ <- useConfig("review-insight-v10")
          old <- app.expectOk[Json](readGet(view, operator.value))
          controls = jsonField[Json](old, "controls")
          upgrade =
            configure.mapObject(_.add("expectedVersion", jsonField[Json](controls, "version"))
              .add("confirmUpgrade", Json.True))
          submit = writePost(path / "controls", upgrade, admin.value, key)
          saved <- app.expectOk[Json](submit)
          replay <- app.expectOk[Json](submit)
          current <- app.expectOk[Json](readGet(view, operator.value))
          hint <- app.expectOk[Json](readGet(preview, user.value))
        yield
          assertEquals(jsonField[Boolean](old, "upgradeAvailable"), true)
          assertEquals(jsonField[Boolean](old, "supported"), false)
          assertEquals(replay, saved)
          assertEquals(jsonField[Boolean](current, "supported"), true)
          assertEquals(jsonField[Int](current, "pendingRequests"), 0)
          assertEquals(current.hcursor.downField("upgradeAvailable").focus, None)
          assertEquals(jsonField[Boolean](hint, "available"), true)
          assertEquals(jsonField[Boolean](saved, "dispatchEnabled"), false)
      }
    }
