package momo.api.http

import cats.effect.{IO, Resource}
import cats.syntax.all.*
import fs2.Stream
import io.circe.Json
import org.http4s.circe.*
import org.http4s.implicits.*
import org.http4s.{Header, Method, Request, Status, Uri}
import org.typelevel.ci.CIString

import momo.api.MomoCatsEffectSuite
import momo.api.config.{AppEnv, ResourceLimitsConfig}
import momo.api.http.HttpAssertions.{assertProblem, expectOk, expectStatus, jsonField}

final class HttpAttemptAdmissionSpec extends MomoCatsEffectSuite with HttpAppTestFixtures:
  private def appWith(limits: ResourceLimitsConfig): Resource[IO, TestHttpApp] =
    configuredHttpAppResource("momo-api-attempt", _.copy(resourceLimits = limits))

  private def sessionApp(limits: ResourceLimitsConfig) =
    sessionAppResource(AppEnv.Prod, limits)

  test("authenticated reads share one admission across previously limited and unlimited routes") {
    appWith(ResourceLimitsConfig.defaults.copy(readApiRateLimitPerMinute = 2)).use { app =>
      for
        _ <- app.expectStatus(readGet(uri"/api/matches"), Status.Ok)
        _ <- app.expectStatus(readGet(uri"/api/game-titles"), Status.Ok)
        blocked <- app.run(readGet(uri"/api/held-events"))
        _ <- assertProblem(blocked, Status.TooManyRequests, "TOO_MANY_REQUESTS")
        _ <- app.expectStatus(readGet(uri"/api/game-titles", "account_otaka"), Status.Ok)
        _ <- createEvent(app)
      yield ()
    }
  }

  test("read admission covers all business route families before domain parsing and I/O") {
    val paths = List(
      "/api/matches",
      "/api/matches/missing",
      "/api/matches/missing/identity",
      "/api/held-events",
      "/api/held-events/missing/summary",
      "/api/match-drafts/missing",
      "/api/match-drafts/missing/review",
      "/api/match-drafts/missing/source-images",
      "/api/match-drafts/missing/source-images/total_assets",
      "/api/match-drafts/missing/source-images.zip",
      "/api/game-titles",
      "/api/admin/login-accounts",
      "/api/admin/notification-settings",
      "/api/ocr-jobs/missing",
      "/api/ocr-drafts/missing",
      "/api/ocr-submissions/missing",
      "/api/analytics/series-comparison/v2/options",
      "/api/admin/series-analysis/overview",
      "/api/admin/series-analysis/radar/revisions",
      "/api/exports/matches?format=csv",
    )
    appWith(ResourceLimitsConfig.defaults.copy(readApiRateLimitPerMinute = 0)).use { app =>
      paths.traverse_(path =>
        app.expectStatus(readGet(Uri.unsafeFromString(path)), Status.TooManyRequests)
      )
    }
  }

  test(
    "session mutation attempts precede CSRF and body; unauthenticated requests do not consume them"
  ) {
    sessionApp(ResourceLimitsConfig.defaults.copy(mutationAttemptRateLimitPerMinute = 1)).use {
      fixture =>
        for
          pulled <- IO.ref(0)
          body = Stream.eval(pulled.update(_ + 1)).drain ++
            Stream.emits("invalid JSON".getBytes).covary[IO]
          request = Request[IO](Method.POST, uri"/api/held-events")
            .withEntity(Json.obj()).withBodyStream(body)
          _ <- fixture.app.expectStatus(request, Status.Unauthorized)
          _ <- fixture.app.expectStatus(request.putHeaders(fixture.cookie), Status.Forbidden)
          _ <- fixture.app.expectStatus(
            request.putHeaders(fixture.cookie, fixture.csrf),
            Status.TooManyRequests
          )
          multipart = Request[IO](Method.POST, uri"/api/uploads/images")
            .putHeaders(
              fixture.cookie,
              fixture.csrf,
              Header.Raw(CIString("Content-Type"), "multipart/form-data; boundary=attempt-boundary")
            )
            .withBodyStream(Stream.eval(pulled.update(_ + 1)).drain ++ Stream.emits(
              "--attempt-boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"test.png\"\r\nContent-Type: image/png\r\n\r\nimage\r\n--attempt-boundary--\r\n".getBytes
            ).covary[IO])
          _ <- fixture.app.expectStatus(multipart, Status.TooManyRequests)
          pulls <- pulled.get
          _ <- fixture.app.expectStatus(
            Request[IO](Method.GET, uri"/api/game-titles").putHeaders(fixture.cookie),
            Status.Ok
          )
        yield assertEquals(pulls, 0)
    }
  }

  test("development account mutations also consume attempts before CSRF and body") {
    appWith(ResourceLimitsConfig.defaults.copy(mutationAttemptRateLimitPerMinute = 1)).use { app =>
      val missingCsrf = readRequest(Method.POST, uri"/api/held-events").withEntity(Json.obj())
      for
        _ <- app.expectStatus(missingCsrf, Status.Forbidden)
        _ <- app.expectStatus(writePost(uri"/api/held-events", Json.obj()), Status.TooManyRequests)
      yield ()
    }
  }

  test("malformed JSON consumes an attempt without consuming the fresh mutation budget") {
    appWith(ResourceLimitsConfig.defaults.copy(
      mutationAttemptRateLimitPerMinute = 2,
      mutationRateLimitPerMinute = 1,
    )).use { app =>
      val malformed = writeRequest(Method.POST, uri"/api/held-events").withEntity(Json.obj())
        .withBodyStream(Stream.emits("{".getBytes).covary[IO])
      for
        _ <- app.expectStatus(malformed, Status.BadRequest)
        _ <- createEvent(app)
        _ <- app.expectStatus(malformed, Status.TooManyRequests)
      yield ()
    }
  }

  test("replays consume attempts but remain available after fresh mutation quota is exhausted") {
    appWith(ResourceLimitsConfig.defaults.copy(
      mutationAttemptRateLimitPerMinute = 4,
      mutationRateLimitPerMinute = 1,
    )).use { app =>
      val heldAt = "2024-01-01T00:00:00Z"
      val request = writePost(
        uri"/api/held-events",
        HttpRequestBodies.Matches.createHeldEvent(heldAt),
        Some("attempt-replay")
      )
      val body = HttpRequestBodies.Matches.createHeldEvent("2024-02-01T00:00:00Z")
      for
        first <- app.expectOk[Json](request)
        _ <- List(Some("attempt-new"), None).traverse_ { key =>
          app.run(writePost(uri"/api/held-events", body, key))
            .flatMap(assertProblem(_, Status.TooManyRequests, "TOO_MANY_REQUESTS"))
        }
        replay <- app.expectOk[Json](request)
        _ <- app.expectStatus(request, Status.TooManyRequests)
        events <- app.expectOk[Json](readGet(uri"/api/held-events"))
      yield
        assertEquals(replay, first)
        val saved = jsonField[List[Json]](events, "items").map { event =>
          jsonField[String](event, "id") -> jsonField[String](event, "heldAt")
        }
        assertEquals(saved, List(jsonField[String](first, "id") -> heldAt))
    }
  }

  test(
    "auth session operations have their own shared account budget and logout checks it before CSRF"
  ) {
    sessionApp(ResourceLimitsConfig.defaults.copy(
      readApiRateLimitPerMinute = 0,
      mutationAttemptRateLimitPerMinute = 0,
      authSessionRateLimitPerMinute = 2,
    )).use { fixture =>
      for
        _ <- fixture.app.expectStatus(
          Request[IO](Method.GET, uri"/api/game-titles").putHeaders(fixture.cookie),
          Status.TooManyRequests
        )
        _ <- fixture.app.expectStatus(
          Request[IO](Method.GET, uri"/api/auth/me").putHeaders(fixture.cookie),
          Status.Ok
        )
        _ <- fixture.app.expectStatus(
          Request[IO](Method.POST, uri"/api/auth/logout").putHeaders(fixture.cookie),
          Status.Forbidden
        )
        _ <- fixture.app.expectStatus(
          Request[IO](Method.POST, uri"/api/auth/logout").putHeaders(fixture.cookie),
          Status.TooManyRequests
        )
        _ <- fixture.app.expectStatus(Request[IO](Method.GET, uri"/healthz"), Status.Ok)
        _ <- fixture.app.expectStatus(
          Request[IO](Method.GET, uri"/healthz/details").putHeaders(fixture.cookie),
          Status.TooManyRequests
        )
      yield ()
    }
  }

  test("logout remains available when business quotas are exhausted") {
    sessionApp(ResourceLimitsConfig.defaults.copy(
      readApiRateLimitPerMinute = 0,
      mutationAttemptRateLimitPerMinute = 0,
      authSessionRateLimitPerMinute = 1,
    )).use { fixture =>
      for
        _ <- fixture.app.expectStatus(
          Request[IO](Method.POST, uri"/api/auth/logout")
            .putHeaders(fixture.cookie, fixture.csrf),
          Status.NoContent
        )
        _ <- fixture.app.expectStatus(
          Request[IO](Method.GET, uri"/api/auth/me").putHeaders(fixture.cookie),
          Status.Unauthorized
        )
      yield ()
    }
  }

  test(
    "OCR submission replay skips fresh admission but conflicting and new requests remain guarded"
  ) {
    appWith(ResourceLimitsConfig.defaults.copy(ocrJobCreateRateLimitPerMinute = 1)).use { app =>
      val id = java.util.UUID.randomUUID().toString
      val uri = Uri.unsafeFromString(s"/api/ocr-submissions/$id")
      for
        draftId <- createMatchDraft(app)
        body = Json.obj(
          "matchDraftId" -> Json.fromString(draftId),
          "members" -> Json.arr(uploadMember(
            "total_assets",
            java.util.UUID.randomUUID().toString,
            Array[Byte](1)
          )),
        )
        request = writeRequest(Method.PUT, uri).withEntity(body)
        first <- app.expectOk[Json](request)
        replay <- app.expectOk[Json](request)
        _ <- app.expectStatus(
          writeRequest(Method.PUT, uri).withEntity(
            body.deepMerge(Json.obj("matchDraftId" -> Json.fromString("different-draft")))
          ),
          Status.Conflict
        )
        _ <- app.expectStatus(
          writeRequest(Method.PUT, uri, "account_otaka").withEntity(body),
          Status.Conflict
        )
        _ <- app.expectStatus(
          writeRequest(
            Method.PUT,
            Uri.unsafeFromString(s"/api/ocr-submissions/${java.util.UUID.randomUUID()}")
          )
            .withEntity(body),
          Status.TooManyRequests
        )
      yield assertEquals(replay, first)
    }
  }
