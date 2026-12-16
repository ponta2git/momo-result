package momo.api.http

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import org.http4s.circe.*
import org.http4s.implicits.*
import org.http4s.{Method, Request, Status, Uri}

import momo.api.MomoCatsEffectSuite
import momo.api.config.ResourceLimitsConfig
import momo.api.http.HttpAssertions.{assertProblem, jsonField}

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

  private def heldEvents(httpApp: TestHttpApp): IO[List[Json]] =
    for
      response <- httpApp.run(readGet(uri"/api/held-events?limit=50"))
      _ = assertEquals(response.status, Status.Ok)
      body <- response.as[Json]
    yield jsonField[List[Json]](body, "items")

  private def heldEventReq(idemKey: Option[String], heldAt: String): Request[IO] = writePost(
    uri"/api/held-events",
    HttpRequestBodies.Matches.createHeldEvent(heldAt),
    idempotencyKey = idemKey,
  )

  private def deleteHeldEventReq(idemKey: Option[String], heldEventId: String): Request[IO] =
    writeRequest(
      Method.DELETE,
      Uri.unsafeFromString(s"/api/held-events/$heldEventId"),
      idempotencyKey = idemKey,
    )

  private def createMatchDraftReq: Request[IO] =
    writePost(uri"/api/match-drafts", HttpRequestBodies.Matches.emptyMatchDraft)

  private def cancelMatchDraftReq(idemKey: Option[String], matchDraftId: String): Request[IO] =
    writeRequest(
      Method.POST,
      Uri.unsafeFromString(s"/api/match-drafts/$matchDraftId/cancel"),
      idempotencyKey = idemKey,
    )

  app.test("idempotency: same key + same body replays response and skips side-effect") { httpApp =>
    for
      first <- httpApp.run(heldEventReq(Some("key-1"), "2024-01-01T00:00:00Z"))
      firstBody <- first.as[Json]
      second <- httpApp.run(heldEventReq(Some("key-1"), "2024-01-01T00:00:00Z"))
      secondBody <- second.as[Json]
      items <- heldEvents(httpApp)
    yield
      assertEquals(first.status, Status.Ok)
      assertEquals(second.status, Status.Ok)
      assertEquals(firstBody, secondBody)
      assertEquals(items.size, 1)
  }

  app.test("idempotency: same key + different body returns 409 Conflict") { httpApp =>
    for
      first <- httpApp.run(heldEventReq(Some("key-2"), "2024-02-01T00:00:00Z"))
      _ = assertEquals(first.status, Status.Ok)
      _ <- first.body.compile.drain
      second <- httpApp.run(heldEventReq(Some("key-2"), "2024-03-01T00:00:00Z"))
      _ <- assertProblem(second, Status.Conflict, "IDEMPOTENCY_PAYLOAD_MISMATCH", "Idempotency-Key")
    yield ()
  }

  mutationRateLimitApp.test(
    "idempotency: JSON mutations without a key still use the common mutation rate limit"
  ) { httpApp =>
    httpApp.run(heldEventReq(None, "2024-02-02T00:00:00Z")).flatMap { response =>
      assertProblem(response, Status.TooManyRequests, "TOO_MANY_REQUESTS", "mutation")
    }
  }

  activeKeyLimitApp
    .test("idempotency: active key limit blocks fresh keys but allows replay") { httpApp =>
      for
        first <- httpApp.run(heldEventReq(Some("key-limit-a"), "2024-02-03T00:00:00Z"))
        _ = assertEquals(first.status, Status.Ok)
        firstBody <- first.as[Json]
        replay <- httpApp.run(heldEventReq(Some("key-limit-a"), "2024-02-03T00:00:00Z"))
        replayBody <- replay.as[Json]
        blocked <- httpApp.run(heldEventReq(Some("key-limit-b"), "2024-02-04T00:00:00Z"))
        _ <- assertProblem(blocked, Status.TooManyRequests, "TOO_MANY_REQUESTS", "Idempotency-Key")
        items <- heldEvents(httpApp)
      yield
        assertEquals(replay.status, Status.Ok)
        assertEquals(replayBody, firstBody)
        assertEquals(items.size, 1)
    }

  app.test("idempotency: delete endpoints replay terminal success instead of re-running") {
    httpApp =>
      for
        created <- httpApp.run(heldEventReq(None, "2024-04-03T00:00:00Z"))
        _ = assertEquals(created.status, Status.Ok)
        createdBody <- created.as[Json]
        heldEventId = jsonField[String](createdBody, "id")
        first <- httpApp.run(deleteHeldEventReq(Some("key-delete-held-event"), heldEventId))
        firstBody <- first.as[Json]
        second <- httpApp.run(deleteHeldEventReq(Some("key-delete-held-event"), heldEventId))
        secondBody <- second.as[Json]
      yield
        assertEquals(first.status, Status.Ok)
        assertEquals(second.status, Status.Ok)
        assertEquals(firstBody, secondBody)
  }

  app.test("idempotency: same path mutation key with a different id returns 409") { httpApp =>
    for
      draft1 <- httpApp.run(createMatchDraftReq)
      _ = assertEquals(draft1.status, Status.Ok)
      draft1Body <- draft1.as[Json]
      draft2 <- httpApp.run(createMatchDraftReq)
      _ = assertEquals(draft2.status, Status.Ok)
      draft2Body <- draft2.as[Json]
      draft1Id = jsonField[String](draft1Body, "matchDraftId")
      draft2Id = jsonField[String](draft2Body, "matchDraftId")
      firstCancel <- httpApp.run(cancelMatchDraftReq(Some("key-cancel-draft"), draft1Id))
      _ = assertEquals(firstCancel.status, Status.Ok)
      _ <- firstCancel.body.compile.drain
      secondCancel <- httpApp.run(cancelMatchDraftReq(Some("key-cancel-draft"), draft2Id))
      _ <- assertProblem(
        secondCancel,
        Status.Conflict,
        "IDEMPOTENCY_PAYLOAD_MISMATCH",
        "Idempotency-Key",
      )
      draft2Get <- httpApp.run(readGet(Uri.unsafeFromString(s"/api/match-drafts/$draft2Id")))
      draft2GetBody <- draft2Get.as[Json]
    yield assertEquals(jsonField[String](draft2GetBody, "status"), "draft_ready")
  }

  app.test("idempotency: malformed and oversized keys are rejected before side effects") {
    httpApp =>
      for
        _ <- List("bad key", "a" * 129).traverse_ { key =>
          httpApp.run(heldEventReq(Some(key), "2024-06-01T00:00:00Z")).flatMap { response =>
            assertProblem(
              response,
              Status.UnprocessableContent,
              "VALIDATION_FAILED",
              "Idempotency-Key",
            )
          }
        }
        items <- heldEvents(httpApp)
      yield assertEquals(items, Nil)
  }
