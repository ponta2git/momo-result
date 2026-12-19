package momo.api.http

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import org.http4s.circe.*
import org.http4s.implicits.*
import org.http4s.{Method, Request, Status}

import momo.api.MomoCatsEffectSuite
import momo.api.config.ResourceLimitsConfig
import momo.api.http.HttpAssertions.{assertProblem, expectOk, jsonField}

final class IdempotencyIntegrationSpec extends MomoCatsEffectSuite with HttpAppTestFixtures:

  private val app = ResourceFunFixture(httpAppResource("momo-api-idempotency"))
  private val mutationRateLimitApp = ResourceFunFixture(configuredHttpAppResource(
    "momo-api-mutation-rate-limit",
    _.copy(resourceLimits = ResourceLimitsConfig.defaults.copy(mutationRateLimitPerMinute = 0)),
  ))
  private val activeKeyLimitApp = ResourceFunFixture(configuredHttpAppResource(
    "momo-api-idempotency-active-key-limit",
    _.copy(resourceLimits =
      ResourceLimitsConfig.defaults
        .copy(mutationRateLimitPerMinute = 100, idempotencyActiveKeyLimitPerAccount = 1)
    ),
  ))

  private def eventIds(http: TestHttpApp)(using munit.Location): IO[List[String]] =
    http.expectOk[Json](readGet(uri"/api/held-events?limit=50")).map { body =>
      jsonField[List[Json]](body, "items").map(jsonField[String](_, "id"))
    }

  private def heldEventReq(idemKey: Option[String], heldAt: String): Request[IO] = writePost(
    uri"/api/held-events",
    HttpRequestBodies.Matches.createHeldEvent(heldAt),
    idempotencyKey = idemKey,
  )

  app.test("a conflicting payload leaves the original replay and event intact") { http =>
    val key = Some("key-1")
    val original = heldEventReq(key, "2024-01-01T00:00:00Z")
    for
      first <- http.expectOk[Json](original)
      conflict <- http.run(heldEventReq(key, "2024-02-01T00:00:00Z"))
      _ <- assertProblem(conflict, Status.Conflict, "IDEMPOTENCY_PAYLOAD_MISMATCH")
      replay <- http.expectOk[Json](original)
      ids <- eventIds(http)
    yield
      assertEquals(replay, first)
      assertEquals(ids, List(jsonField[String](first, "id")))
  }

  mutationRateLimitApp.test(
    "idempotency: JSON mutations without a key still use the common mutation rate limit"
  ) { httpApp =>
    httpApp.run(heldEventReq(None, "2024-02-02T00:00:00Z")).flatMap { response =>
      assertProblem(response, Status.TooManyRequests, "TOO_MANY_REQUESTS")
    }
  }

  activeKeyLimitApp.test("idempotency and the active key limit are isolated per account") { http =>
    def create(account: String) = writePost(
      uri"/api/held-events",
      HttpRequestBodies.Matches.createHeldEvent("2024-02-03T00:00:00Z"),
      account,
      Some("key-limit-a"),
    )
    val original = create(DefaultAccountId)
    for
      first <- http.expectOk[Json](original)
      blocked <- http.run(heldEventReq(Some("key-limit-b"), "2024-02-04T00:00:00Z"))
      _ <- assertProblem(blocked, Status.TooManyRequests, "TOO_MANY_REQUESTS")
      other <- http.expectOk[Json](create("account_eu"))
      replay <- http.expectOk[Json](original)
      ids <- eventIds(http)
    yield
      assertEquals(replay, first)
      val firstId = jsonField[String](first, "id")
      val otherId = jsonField[String](other, "id")
      assertNotEquals(firstId, otherId)
      assertEquals(ids.sorted, List(firstId, otherId).sorted)
  }

  app.test("DELETE replays terminal success after the event is gone") { http =>
    for
      id <- createEvent(http)
      delete = writeRequest(Method.DELETE, uri"/api/held-events" / id, Some("key-delete"))
      first <- http.expectOk[Json](delete)
      remaining <- eventIds(http)
      replay <- http.expectOk[Json](delete)
    yield
      assertEquals(remaining, Nil)
      assertEquals(jsonField[String](first, "heldEventId"), id)
      assertEquals(jsonField[Boolean](first, "deleted"), true)
      assertEquals(replay, first)
  }

  app.test("reusing a cancel key for another draft leaves that draft untouched") { http =>
    def cancel(id: String) =
      writeRequest(Method.POST, uri"/api/match-drafts" / id / "cancel", Some("key-cancel"))
    for
      first <- createMatchDraft(http)
      second <- createMatchDraft(http)
      cancelled <- http.expectOk[Json](cancel(first))
      conflict <- http.run(cancel(second))
      _ <- assertProblem(conflict, Status.Conflict, "IDEMPOTENCY_PAYLOAD_MISMATCH")
      remaining <- http.expectOk[Json](readGet(uri"/api/match-drafts" / second))
    yield
      assertEquals(jsonField[String](cancelled, "matchDraftId"), first)
      assertEquals(jsonField[String](cancelled, "status"), "cancelled")
      assertEquals(jsonField[String](remaining, "matchDraftId"), second)
      assertEquals(jsonField[String](remaining, "status"), "draft_ready")
  }

  app.test("idempotency: malformed and oversized keys are rejected before side effects") {
    httpApp =>
      for
        _ <- List("bad key", "a" * 129).traverse_ { key =>
          httpApp.run(heldEventReq(Some(key), "2024-06-01T00:00:00Z")).flatMap { response =>
            assertProblem(response, Status.UnprocessableContent, "VALIDATION_FAILED")
          }
        }
        items <- eventIds(httpApp)
      yield assertEquals(items, Nil)
  }
