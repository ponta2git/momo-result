package momo.api.http

import cats.effect.{IO, Ref, Resource}
import cats.syntax.all.*
import io.circe.Json
import org.http4s.circe.*
import org.http4s.implicits.*
import org.http4s.{Header, Headers, Method, Request, Status, Uri}
import org.typelevel.ci.CIString

import momo.api.MomoCatsEffectSuite
import momo.api.auth.SessionCookieCodec
import momo.api.bootstrap.HttpTestRuntime
import momo.api.config.{AppConfig, AppEnv, ResourceLimitsConfig}
import momo.api.domain.ids.AccountId
import momo.api.errors.AppError
import momo.api.http.HttpAssertions.{
  assertProblem,
  expectOk,
  headerValue,
  jsonField,
  optionalHeaderValue
}
import momo.api.testing.TestImages

final class HttpAppSpec extends MomoCatsEffectSuite with HttpAppTestFixtures:
  private final case class SessionBackedHttpApp(
      app: TestHttpApp,
      sessionCookie: String,
      csrfToken: String,
  )

  private val app = ResourceFunFixture(httpAppResource("momo-api-http"))
  private val prodHttpApp = ResourceFunFixture(prodHttpAppResource("momo-api-prod-http"))
  private val sessionBackedApp = ResourceFunFixture(
    tempDirectory("momo-api-session-auth").flatMap { dir =>
      HttpTestRuntime.wiredWithHandles[IO](AppConfig(
        appEnv = AppEnv.Test,
        httpHost = "127.0.0.1",
        httpPort = 0,
        imageTmpDir = dir,
        devMemberIds = List("member_ponta", "member_akane_mami", "member_otaka", "member_eu"),
      )).evalMap { wired =>
        for
          account <-
            wired.handles.loginAccounts.find(AccountId.unsafeFromString("account_ponta")).flatMap {
              case Some(value) => IO.pure(value)
              case None => IO.raiseError(new IllegalStateException("account_ponta is missing"))
            }
          created <- wired.handles.createSession(account)
          tokens <- IO
            .fromOption(SessionCookieCodec.decode(created.cookieValue))(new IllegalStateException(
              "session cookie could not be decoded"
            ))
        yield SessionBackedHttpApp(wired.runtime.app, created.cookieValue, tokens.csrfToken)
      }
    }
  )
  private def limitedApp(prefix: String, limits: ResourceLimitsConfig) =
    ResourceFunFixture(configuredHttpAppResource(prefix, _.copy(resourceLimits = limits)))

  private val uploadLimitApp = limitedApp(
    "momo-api-upload-limit",
    ResourceLimitsConfig.defaults.copy(uploadRequestMaxBytes = 1L)
  )
  private val uploadStorageQuotaApp = ResourceFunFixture(
    Resource.eval(Ref.of[
      IO,
      Option[AppError]
    ](Some(AppError.TooManyRequests("Upload quota reached."))))
      .flatMap(next =>
        httpAppWithImageFailure("momo-api-upload-storage-quota", next.getAndSet(None))
      )
  )
  private val uploadStorageDiskFullApp = limitedApp(
    "momo-api-upload-storage-disk-full",
    ResourceLimitsConfig.defaults.copy(imageUploadStorageMinFreeBytes = Long.MaxValue)
  )
  private val requestLimitApp =
    limitedApp("momo-api-request-limit", ResourceLimitsConfig.defaults.copy(requestMaxBytes = 1L))
  private val exportRateLimitApp = limitedApp(
    "momo-api-export-rate",
    ResourceLimitsConfig.defaults.copy(exportRateLimitPerMinute = 0)
  )
  private val exportAllRateLimitApp = limitedApp(
    "momo-api-export-all-rate",
    ResourceLimitsConfig.defaults.copy(exportAllRateLimitPerMinute = 0)
  )
  private val exportSizeLimitApp =
    limitedApp("momo-api-export-size", ResourceLimitsConfig.defaults.copy(exportMaxBytes = 1L))
  private val sourceImageDownloadRateLimitApp = limitedApp(
    "momo-api-source-image-download-rate",
    ResourceLimitsConfig.defaults.copy(sourceImageDownloadRateLimitPerMinute = 0)
  )
  private val readRateLimitApp = limitedApp(
    "momo-api-read-rate",
    ResourceLimitsConfig.defaults.copy(readApiRateLimitPerMinute = 0)
  )
  private val ocrActiveLimitApp = limitedApp(
    "momo-api-ocr-active-limit",
    ResourceLimitsConfig.defaults.copy(ocrActiveJobLimit = 0)
  )
  private val ocrRateLimitApp = limitedApp(
    "momo-api-ocr-rate",
    ResourceLimitsConfig.defaults.copy(
      ocrJobCreateRateLimitPerMinute = 1,
      ocrJobCreateGlobalRateLimitPerMinute = 2,
    )
  )

  app.test("GET /healthz reports readiness with a generated request id") { httpApp =>
    for
      response <- httpApp.run(Request[IO](Method.GET, uri"/healthz"))
      body <- response.as[Json]
    yield
      assertEquals(response.status, Status.Ok)
      assertEquals(jsonField[String](body, "status"), "ok")
      assert(headerValue(response, CIString("X-Request-Id")).matches("^[A-Za-z0-9_-]{1,64}$"))
  }

  app.test("GET /healthz/details reports disabled optional dependencies in in-memory mode") {
    httpApp =>
      httpApp.expectOk[Json](Request[IO](Method.GET, uri"/healthz/details")).map { body =>
        assertEquals(jsonField[String](body, "status"), "ok")
        assertEquals(jsonField[String](body, "database"), "disabled")
        assertEquals(jsonField[String](body, "ocrAdmission"), "disabled")
      }
  }

  app.test("GET /api/auth/me authenticates fixed dev member") { httpApp =>
    val request = readGet(uri"/api/auth/me")
    httpApp.run(request).flatMap { response =>
      response.as[Json].map { body =>
        assertEquals(response.status, Status.Ok)
        assertEquals(jsonField[String](body, "accountId"), "account_ponta")
        assertEquals(jsonField[String](body, "memberId"), "member_ponta")
        assertEquals(jsonField[String](body, "role"), "admin")
        assertEquals(jsonField[String](body, "csrfToken"), "dev")
        assertEquals(headerValue(response, CIString("Cache-Control")), "private, no-store")
      }
    }
  }

  app.test("encoded API route literals retain authentication and private cache policy") { httpApp =>
    httpApp.run(readGet(uri"/%61pi/auth/%6de")).flatMap { response =>
      response.as[Json].map { body =>
        assertEquals(response.status, Status.Ok)
        assertEquals(jsonField[String](body, "accountId"), "account_ponta")
        assertEquals(headerValue(response, CIString("Cache-Control")), "private, no-store")
      }
    }
  }

  app.test("only silent login requests prompt=none") { httpApp =>
    val login = uri"/api/auth/login"
    def prompts(path: Uri) = httpApp.run(Request[IO](Method.GET, path)).map { response =>
      assertEquals(response.status, Status.Found)
      assertEquals(headerValue(response, CIString("Cache-Control")), "private, no-store")
      val redirect = Uri.fromString(headerValue(response, CIString("Location")))
        .getOrElse(fail("invalid redirect location"))
      redirect.query.multiParams.get("prompt")
    }
    for
      ordinary <- prompts(login)
      silent <- prompts(login.withQueryParam("silent", "1"))
    yield
      assertEquals(ordinary, None)
      assertEquals(silent.map(_.toList), Some(List("none")))
  }

  app.test("silent OAuth callback failure falls back to interactive login") { httpApp =>
    httpApp.run(Request[IO](Method.GET, uri"/api/auth/login?silent=1")).flatMap { loginResponse =>
      val stateCookie = loginResponse.cookies.find(_.name == "momo_result_oauth_state")
        .getOrElse(fail("missing oauth state cookie"))
      val callbackRequest = Request[IO](
        Method.GET,
        uri"/api/auth/callback".withQueryParam("error", "access_denied")
          .withQueryParam("state", stateCookie.content),
      ).putHeaders(Header.Raw(CIString("Cookie"), s"${stateCookie.name}=${stateCookie.content}"))

      httpApp.run(callbackRequest).map { callbackResponse =>
        assertEquals(callbackResponse.status, Status.Found)
        assertEquals(headerValue(callbackResponse, CIString("Location")), "/api/auth/login")
        val cleared = callbackResponse.cookies.find(_.name == "momo_result_oauth_state")
          .getOrElse(fail("missing cleared oauth state cookie"))
        assertEquals(cleared.content, "")
        assertEquals(cleared.maxAge, Some(0L))
      }
    }
  }

  app.test("silent OAuth callback failure preserves a safe next path") { httpApp =>
    val loginRequest = Request[IO](
      Method.GET,
      uri"/api/auth/login".withQueryParam("silent", "1")
        .withQueryParam("next", "/exports?format=tsv"),
    )
    httpApp.run(loginRequest).flatMap { loginResponse =>
      val stateCookie = loginResponse.cookies.find(_.name == "momo_result_oauth_state")
        .getOrElse(fail("missing oauth state cookie"))
      val callbackRequest = Request[IO](
        Method.GET,
        uri"/api/auth/callback".withQueryParam("error", "login_required")
          .withQueryParam("state", stateCookie.content),
      ).putHeaders(Header.Raw(CIString("Cookie"), s"${stateCookie.name}=${stateCookie.content}"))

      httpApp.run(callbackRequest).map { callbackResponse =>
        assertEquals(callbackResponse.status, Status.Found)
        assertEquals(
          headerValue(callbackResponse, CIString("Location")),
          "/api/auth/login?next=%2Fexports%3Fformat%3Dtsv",
        )
      }
    }
  }

  sessionBackedApp.test("GET /api/auth/me accepts a session cookie in test env") { fixture =>
    val request = Request[IO](Method.GET, uri"/api/auth/me")
      .putHeaders(sessionCookieHeader(fixture.sessionCookie))
    fixture.app.run(request).flatMap { response =>
      response.as[Json].map { body =>
        assertEquals(response.status, Status.Ok)
        assertEquals(jsonField[String](body, "accountId"), "account_ponta")
        assertEquals(jsonField[String](body, "csrfToken"), fixture.csrfToken)
      }
    }
  }

  sessionBackedApp.test("ambiguous session cookies fail closed on auth and protected routes") {
    fixture =>
      val cookie = sessionCookieHeader(fixture.sessionCookie)
      val duplicateHeaders = List(
        Headers(Header.Raw(CIString("Cookie"), s"${cookie.value}; ${cookie.value}")),
        Headers(cookie, cookie),
      )
      for
        _ <- List(uri"/api/auth/me", uri"/api/matches").traverse_ { uri =>
          duplicateHeaders.traverse_ { headers =>
            fixture.app.run(Request[IO](Method.GET, uri).withHeaders(headers)).flatMap { response =>
              assertEquals(headerValue(response, CIString("Cache-Control")), "private, no-store")
              assertProblem(response, Status.Unauthorized, "UNAUTHORIZED")
            }
          }
        }
      yield ()
  }

  sessionBackedApp
    .test("admin mutation accepts session auth and session CSRF in test env") { fixture =>
      val request = Request[IO](Method.POST, uri"/api/admin/login-accounts").putHeaders(
        sessionCookieHeader(fixture.sessionCookie),
        Header.Raw(CIString("X-CSRF-Token"), fixture.csrfToken),
      ).withEntity(Json.obj(
        "discordUserId" -> Json.fromString("123456789012345678"),
        "displayName" -> Json.fromString("operator-from-session"),
        "playerMemberId" -> Json.Null,
        "loginEnabled" -> Json.fromBoolean(true),
        "role" -> Json.fromString("user"),
      ))
      fixture.app.run(request).flatMap { response =>
        response.as[Json].map { body =>
          assertEquals(response.status, Status.Ok)
          assertEquals(jsonField[String](body, "displayName"), "operator-from-session")
        }
      }
    }

  sessionBackedApp.test("admin login disable revokes the account's active sessions") { fixture =>
    val sessionHeaders: List[Header.ToRaw] = List(
      sessionCookieHeader(fixture.sessionCookie),
      Header.Raw(CIString("X-CSRF-Token"), fixture.csrfToken),
    )
    val createBackupAdmin = Request[IO](Method.POST, uri"/api/admin/login-accounts")
      .putHeaders(sessionHeaders*).withEntity(Json.obj(
        "discordUserId" -> Json.fromString("323456789012345678"),
        "displayName" -> Json.fromString("backup-admin"),
        "playerMemberId" -> Json.Null,
        "loginEnabled" -> Json.fromBoolean(true),
        "role" -> Json.fromString("admin"),
      ))
    val disableCurrentAccount =
      Request[IO](Method.PATCH, uri"/api/admin/login-accounts/account_ponta")
        .putHeaders(sessionHeaders*).withEntity(Json.obj("loginEnabled" -> Json.fromBoolean(false)))
    val readCurrentSession = Request[IO](Method.GET, uri"/api/auth/me")
      .putHeaders(sessionCookieHeader(fixture.sessionCookie))

    for
      createResponse <- fixture.app.run(createBackupAdmin)
      _ <- createResponse.as[Json].map { body =>
        assertEquals(createResponse.status, Status.Ok)
        assertEquals(jsonField[String](body, "role"), "admin")
      }
      disableResponse <- fixture.app.run(disableCurrentAccount)
      _ <- disableResponse.as[Json].map { body =>
        assertEquals(disableResponse.status, Status.Ok)
        assertEquals(jsonField[Boolean](body, "loginEnabled"), false)
      }
      meResponse <- fixture.app.run(readCurrentSession)
      _ <- assertProblem(meResponse, Status.Unauthorized, "UNAUTHORIZED")
    yield ()
  }

  app.test("GET /api/admin/login-accounts is restricted to administrator accounts") { httpApp =>
    val request = readGet(uri"/api/admin/login-accounts", accountId = "account_akane_mami")
    httpApp.run(request).flatMap(response =>
      assertProblem(response, Status.Forbidden, "FORBIDDEN")
    )
  }

  app.test("admin login account mutations reject blank ids at the HTTP boundary") { httpApp =>
    val create = writePost(
      uri"/api/admin/login-accounts",
      Json.obj(
        "discordUserId" -> Json.fromString(" "),
        "displayName" -> Json.fromString("operator"),
        "playerMemberId" -> Json.Null,
        "loginEnabled" -> Json.fromBoolean(true),
        "role" -> Json.fromString("user"),
      ),
    )
    val update = writePatch(
      uri"/api/admin/login-accounts/account_ponta",
      Json.obj("playerMemberId" -> Json.fromString(" ")),
    )
    for
      createResponse <- httpApp.run(create)
      _ <- assertProblem(createResponse, Status.UnprocessableContent, "VALIDATION_FAILED")
      updateResponse <- httpApp.run(update)
      _ <- assertProblem(updateResponse, Status.UnprocessableContent, "VALIDATION_FAILED")
    yield ()
  }

  app.test("PATCH /api/admin/login-accounts keeps at least one enabled administrator") { httpApp =>
    val request = writePatch(
      uri"/api/admin/login-accounts/account_ponta",
      Json.obj("loginEnabled" -> Json.fromBoolean(false)),
    )
    httpApp.run(request).flatMap(response =>
      assertProblem(response, Status.Conflict, "LAST_ENABLED_ADMIN_REQUIRED")
    )
  }

  app.test("mutation without development CSRF token is rejected") { httpApp =>
    val request = readRequest(Method.POST, uri"/api/ocr-jobs")
      .withEntity(HttpRequestBodies.Matches.createOcrJob("missing", "auto", "missing-match-draft"))
    httpApp.run(request).flatMap(response =>
      assertProblem(response, Status.Forbidden, "FORBIDDEN")
    )
  }

  private def jobRequest(screen: String, account: String) = writePost(
    uri"/api/ocr-jobs",
    HttpRequestBodies.Matches.createOcrJob(
      "image-1",
      screen,
      "00000000-0000-4000-8000-000000000099"
    ),
    account,
  )

  app.test("new OCR requests reject retired and unknown screen types with a valid submission id") {
    http =>
      List("auto", "unknown").traverse_ { screen =>
        http.run(jobRequest(screen, DefaultAccountId)).flatMap(assertProblem(
          _,
          Status.UnprocessableContent,
          "VALIDATION_FAILED"
        ))
      }
  }

  app.test("protected endpoint without auth header returns 401") { httpApp =>
    httpApp.run(Request[IO](Method.GET, uri"/api/auth/me")).flatMap(response =>
      assertProblem(response, Status.Unauthorized, "UNAUTHORIZED")
    )
  }

  app.test("non-production responses include security headers and preserve safe request ids") {
    httpApp =>
      val request = Request[IO](
        Method.GET,
        uri"/healthz"
      ).putHeaders(Header.Raw(CIString("X-Request-Id"), "abc-123_DEF"))
      httpApp.run(request).map { response =>
        def header(name: String): Option[String] =
          optionalHeaderValue(response, CIString(name))
        assertEquals(header("X-Request-Id"), Some("abc-123_DEF"))
        assertEquals(header("X-Content-Type-Options"), Some("nosniff"))
        assertEquals(header("X-Frame-Options"), Some("DENY"))
        assertEquals(header("Referrer-Policy"), Some("no-referrer"))
        assert(header("Permissions-Policy").exists(_.contains("camera=(self)")))
        val csp = headerValue(response, CIString("Content-Security-Policy"))
        assert(csp.contains("default-src 'self'"), s"missing default-src in $csp")
        assert(csp.contains("frame-ancestors 'none'"), s"missing frame-ancestors in $csp")
        assert(csp.contains("object-src 'none'"), s"missing object-src in $csp")
        assertEquals(header("Strict-Transport-Security"), None, "HSTS must not be set outside prod")
      }
  }

  prodHttpApp.test("HSTS is set on prod responses") { httpApp =>
    httpApp.run(Request[IO](Method.GET, uri"/healthz")).map { response =>
      val value = headerValue(response, CIString("Strict-Transport-Security"))
      assert(value.contains("max-age=31536000"), s"unexpected HSTS value: $value")
      assert(value.contains("includeSubDomains"), s"unexpected HSTS value: $value")
    }
  }

  app.test("malicious X-Request-Id values are replaced with a generated id") { httpApp =>
    val request = Request[IO](Method.GET, uri"/healthz").putHeaders(
      org.http4s.Header
        .Raw(CIString("X-Request-Id"), "bad value with spaces\nand newline")
    )
    httpApp.run(request).map { response =>
      val value = headerValue(response, CIString("X-Request-Id"))
      assert(
        value != "bad value with spaces\nand newline",
        "unsafe X-Request-Id should not be echoed verbatim",
      )
      assert(value.matches("^[A-Za-z0-9_-]{1,64}$"))
    }
  }

  prodHttpApp
    .test("prod protected endpoint rejects external account header without session cookie") {
      httpApp =>
        val request = readGet(uri"/api/held-events")
        httpApp.run(request).flatMap(response =>
          assertProblem(response, Status.Unauthorized, "UNAUTHORIZED")
        )
    }

  app.test("GET /openapi.yaml is not served by API routes") { httpApp =>
    val request = readGet(uri"/openapi.yaml")
    httpApp.run(request).map(response => assertEquals(response.status, Status.NotFound))
  }

  prodHttpApp.test("prod /healthz/details is protected by session middleware") { httpApp =>
    httpApp.run(Request[IO](Method.GET, uri"/healthz/details")).flatMap(response =>
      assertProblem(response, Status.Unauthorized, "UNAUTHORIZED")
    )
  }

  uploadLimitApp
    .test("oversized upload requests are rejected before multipart decoding") { httpApp =>
      val request = Request[IO](Method.POST, uri"/api/uploads/images")
        .putHeaders(Header.Raw(CIString("Content-Length"), "2")).withEntity("xx")
      httpApp.run(request).flatMap(response =>
        assertProblem(response, Status.PayloadTooLarge, "PAYLOAD_TOO_LARGE")
      )
    }

  uploadStorageQuotaApp.test(
    "a temporarily full upload quota keeps the OCR member pending for retry"
  ) { httpApp =>
    val id = java.util.UUID.randomUUID().toString
    val submission = Uri.unsafeFromString(s"/api/ocr-submissions/$id")
    val revenueKey = java.util.UUID.randomUUID().toString
    val bytes = momo.api.testing.TestImages.png1x1
    for
      draft <- createMatchDraft(httpApp)
      body = Json.obj(
        "matchDraftId" -> Json.fromString(draft),
        "members" -> Json.arr(
          uploadMember("revenue", revenueKey, bytes),
        ),
      )
      _ <- httpApp.expectOk[Json](writeRequest(Method.PUT, submission).withEntity(body))
      refused <- uploadPngRequestWithIdempotency(revenueKey).flatMap(httpApp.run)
      _ <- assertProblem(refused, Status.TooManyRequests, "TOO_MANY_REQUESTS")
      state <- httpApp.expectOk[Json](readGet(submission))
      _ = assert(jsonField[List[Json]](state, "members").exists(member =>
        jsonField[String](member, "screenType") == "revenue" &&
          jsonField[String](member, "status") == "pending"
      ))
      retry <- uploadPngRequestWithIdempotency(revenueKey)
      retried <- httpApp.expectOk[Json](retry)
    yield assert(jsonField[String](retried, "imageId").nonEmpty)
  }

  uploadStorageDiskFullApp.test("upload endpoint rejects disk waterline overflow") { httpApp =>
    uploadPngRequest().flatMap(request =>
      httpApp.run(request).flatMap(response =>
        assertProblem(response, Status.ServiceUnavailable, "SERVICE_UNAVAILABLE")
      )
    )
  }

  app.test("a conflicting upload leaves the original image replayable with the same key") { http =>
    def upload(bytes: Array[Byte]) = uploadPngRequestWithIdempotency("upload-replay-key", bytes)
    for
      firstRequest <- upload(TestImages.blackPixelPng)
      original <- http.expectOk[Json](firstRequest)
      different <- upload(TestImages.whitePixelPng).flatMap(http.run)
      _ <- assertProblem(different, Status.Conflict, "IDEMPOTENCY_PAYLOAD_MISMATCH")
      retry <- upload(TestImages.blackPixelPng)
      replay <- http.expectOk[Json](retry)
    yield
      assert(jsonField[String](original, "imageId").nonEmpty)
      assertEquals(replay, original)
  }

  app.test("upload endpoint rejects ambiguous multiple file parts") { httpApp =>
    uploadPngRequest(filePartCount = 2).flatMap(request =>
      httpApp.run(request).flatMap(response =>
        assertProblem(response, Status.UnprocessableContent, "VALIDATION_FAILED")
      )
    )
  }

  requestLimitApp
    .test("oversized mutation requests are rejected before endpoint decoding") { httpApp =>
      val request = writeRequest(Method.POST, uri"/api/match-drafts")
        .putHeaders(Header.Raw(CIString("Content-Length"), "2")).withEntity("xx")
      httpApp.run(request).flatMap(response =>
        assertProblem(response, Status.PayloadTooLarge, "PAYLOAD_TOO_LARGE")
      )
    }

  exportRateLimitApp.test("scoped export endpoint applies per-member rate limits") { httpApp =>
    val request = readGet(uri"/api/exports/matches?format=tsv&matchId=match-1")
    httpApp.run(request).flatMap(response =>
      assertProblem(response, Status.TooManyRequests, "TOO_MANY_REQUESTS")
    )
  }

  exportAllRateLimitApp.test("blocking all-match exports leaves scoped exports available") { http =>
    for
      all <- http.run(readGet(uri"/api/exports/matches?format=tsv"))
      _ <- assertProblem(all, Status.TooManyRequests, "TOO_MANY_REQUESTS")
      scoped <- http.run(readGet(uri"/api/exports/matches?format=tsv&matchId=missing"))
      _ <- assertProblem(scoped, Status.NotFound, "NOT_FOUND")
    yield ()
  }

  exportSizeLimitApp
    .test("export endpoint rejects responses above configured byte limit") { httpApp =>
      val request = readGet(uri"/api/exports/matches?format=csv")
      httpApp.run(request).flatMap(response =>
        assertProblem(response, Status.PayloadTooLarge, "PAYLOAD_TOO_LARGE")
      )
    }

  readRateLimitApp.test("matches list endpoint applies per-member read rate limits") { httpApp =>
    val request = readGet(uri"/api/matches")
    httpApp.run(request).flatMap(response =>
      assertProblem(response, Status.TooManyRequests, "TOO_MANY_REQUESTS")
    )
  }

  sourceImageDownloadRateLimitApp
    .test("source image download endpoints apply per-member rate limits") { httpApp =>
      val paths = List(
        "/api/match-drafts/rate-limited-draft/source-images/total_assets",
        "/api/match-drafts/rate-limited-draft/source-images.zip",
      )
      paths.traverse_ { path =>
        httpApp.run(readGet(Uri.unsafeFromString(path))).flatMap(assertProblem(
          _,
          Status.TooManyRequests,
          "TOO_MANY_REQUESTS"
        ))
      }
    }

  private def prepareOcrJob(http: TestHttpApp)(using munit.Location): IO[Json] =
    for
      draftId <- createMatchDraft(http)
      submissionId <- admitOcrSubmission(http, draftId)
      imageId <- uploadOcrPng(http, draftId)
    yield HttpRequestBodies.Matches.createOcrJob(imageId, "total_assets", submissionId)

  ocrActiveLimitApp.test("OCR create endpoint returns 503 when the active queue is full") { http =>
    for
      body <- prepareOcrJob(http)
      response <- http.run(writePost(uri"/api/ocr-jobs", body))
      _ <- assertProblem(response, Status.ServiceUnavailable, "SERVICE_UNAVAILABLE")
    yield ()
  }

  ocrRateLimitApp
    .test("OCR replay is free and account limits are separate from the global limit") { httpApp =>
      for
        body <- prepareOcrJob(httpApp)
        request = writePost(uri"/api/ocr-jobs", body, idempotencyKey = Some("ocr-replay-key"))
        first <- httpApp.expectOk[Json](request)
        replay <- httpApp.expectOk[Json](request)
        limited <- httpApp.run(jobRequest("total_assets", DefaultAccountId))
        _ <- assertProblem(limited, Status.TooManyRequests, "TOO_MANY_REQUESTS")
        // A different account reaches the submission lookup and uses the remaining global slot.
        admitted <- httpApp.run(jobRequest("total_assets", "account_eu"))
        _ <- assertProblem(admitted, Status.NotFound, "NOT_FOUND")
        exhausted <- httpApp.run(jobRequest("total_assets", "account_otaka"))
        _ <- assertProblem(exhausted, Status.TooManyRequests, "TOO_MANY_REQUESTS")
      yield
        assert(jsonField[String](first, "jobId").nonEmpty)
        assertEquals(replay, first)
    }

  app.test("immutable upload rejection closes only its matching submission member") { httpApp =>
    val id = java.util.UUID.randomUUID().toString
    val key = java.util.UUID.randomUUID().toString
    val bytes = Array[Byte](1, 2, 3)
    for
      draftId <- createMatchDraft(httpApp)
      body = Json.obj(
        "matchDraftId" -> Json.fromString(draftId),
        "members" -> Json.arr(
          uploadMember("total_assets", key, bytes),
          uploadMember("revenue", java.util.UUID.randomUUID().toString, bytes),
        ),
      )
      submission = uri"/api/ocr-submissions" / id
      admit = writeRequest(Method.PUT, submission).withEntity(body)
      _ <- httpApp.expectOk[Json](admit)
      upload <- uploadPngRequestWithIdempotency(key, bytes)
      rejected <- httpApp.run(upload)
      _ <- assertProblem(rejected, Status.UnsupportedMediaType, "UNSUPPORTED_MEDIA_TYPE")
      state <- httpApp.expectOk[Json](readGet(submission))
      foreign <- httpApp.run(readGet(submission, "account_eu"))
      _ <- assertProblem(foreign, Status.NotFound, "NOT_FOUND")
      duplicateBody <- httpApp.expectOk[Json](admit)
    yield
      val members = jsonField[List[Json]](state, "members").map { member =>
        jsonField[String](member, "screenType") -> (
          jsonField[String](member, "status"),
          jsonField[Option[String]](member, "jobId"),
          jsonField[Option[String]](member, "failureCode"),
        )
      }.toMap
      assertEquals(
        members,
        Map(
          "total_assets" -> ("failed", None, Some("admission_failed")),
          "revenue" -> ("pending", None, None),
        )
      )
      assertEquals(
        jsonField[List[Json]](duplicateBody, "members"),
        jsonField[List[Json]](state, "members")
      )
      assertEquals(jsonField[String](state, "status"), "open")
      assertEquals(
        jsonField[String](duplicateBody, "admissionDeadline"),
        jsonField[String](state, "admissionDeadline")
      )
  }

  app.test(
    "OCR cancellation rejects another account and leaves the queued job available to its creator"
  ) { httpApp =>
    for
      job <- prepareOcrJob(httpApp)
      body <- httpApp.expectOk[Json](writePost(uri"/api/ocr-jobs", job))
      jobId = jsonField[String](body, "jobId")
      jobUri = Uri.unsafeFromString(s"/api/ocr-jobs/$jobId")
      rejected <- httpApp.run(writeDelete(jobUri, accountId = "account_eu"))
      _ <- assertProblem(rejected, Status.Forbidden, "FORBIDDEN")
      unchanged <- httpApp.expectOk[Json](readGet(jobUri))
      canceledBody <- httpApp.expectOk[Json](writeDelete(jobUri))
      after <- httpApp.expectOk[Json](readGet(jobUri))
    yield
      assertEquals(jsonField[String](unchanged, "status"), "queued")
      assertEquals(jsonField[String](canceledBody, "status"), "cancelled")
      assertEquals(jsonField[String](after, "status"), "cancelled")
  }
