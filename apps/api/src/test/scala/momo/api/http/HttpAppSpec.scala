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
import momo.api.http.HttpAssertions.{assertProblem, headerValue, jsonField, optionalHeaderValue}

final class HttpAppSpec extends MomoCatsEffectSuite with HttpAppTestFixtures:
  private final case class SessionBackedHttpApp(
      app: TestHttpApp,
      sessionCookie: String,
      csrfToken: String,
  )

  private val app = ResourceFunFixture(httpAppResource("momo-api-http"))
  private val prodHstsApp = ResourceFunFixture(prodHttpAppResource("momo-api-prod-hsts"))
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
  private val uploadLimitApp = ResourceFunFixture(configuredHttpAppResource(
    "momo-api-upload-limit",
    _.copy(resourceLimits = ResourceLimitsConfig.defaults.copy(uploadRequestMaxBytes = 1L)),
  ))
  private val uploadStorageQuotaApp = ResourceFunFixture(
    Resource.eval(Ref.of[
      IO,
      Option[AppError]
    ](Some(AppError.TooManyRequests("Upload quota reached."))))
      .flatMap(next =>
        httpAppWithImageFailure("momo-api-upload-storage-quota", next.getAndSet(None))
      )
  )
  private val uploadStorageDiskFullApp = ResourceFunFixture(configuredHttpAppResource(
    "momo-api-upload-storage-disk-full",
    _.copy(resourceLimits =
      ResourceLimitsConfig.defaults.copy(imageUploadStorageMinFreeBytes = Long.MaxValue)
    ),
  ))
  private val requestLimitApp = ResourceFunFixture(configuredHttpAppResource(
    "momo-api-request-limit",
    _.copy(resourceLimits = ResourceLimitsConfig.defaults.copy(requestMaxBytes = 1L)),
  ))
  private val exportRateLimitApp = ResourceFunFixture(configuredHttpAppResource(
    "momo-api-export-rate",
    _.copy(resourceLimits = ResourceLimitsConfig.defaults.copy(exportRateLimitPerMinute = 0)),
  ))
  private val exportAllRateLimitApp = ResourceFunFixture(configuredHttpAppResource(
    "momo-api-export-all-rate",
    _.copy(resourceLimits = ResourceLimitsConfig.defaults.copy(exportAllRateLimitPerMinute = 0)),
  ))
  private val exportSizeLimitApp = ResourceFunFixture(configuredHttpAppResource(
    "momo-api-export-size",
    _.copy(resourceLimits = ResourceLimitsConfig.defaults.copy(exportMaxBytes = 1L)),
  ))
  private val sourceImageDownloadRateLimitApp = ResourceFunFixture(configuredHttpAppResource(
    "momo-api-source-image-download-rate",
    _.copy(resourceLimits =
      ResourceLimitsConfig.defaults.copy(sourceImageDownloadRateLimitPerMinute = 0)
    ),
  ))
  private val readRateLimitApp = ResourceFunFixture(configuredHttpAppResource(
    "momo-api-read-rate",
    _.copy(resourceLimits = ResourceLimitsConfig.defaults.copy(readApiRateLimitPerMinute = 0)),
  ))
  private val ocrAccountRateLimitApp = ResourceFunFixture(configuredHttpAppResource(
    "momo-api-ocr-account-rate",
    _.copy(resourceLimits = ResourceLimitsConfig.defaults.copy(ocrJobCreateRateLimitPerMinute = 0)),
  ))
  private val ocrGlobalRateLimitApp = ResourceFunFixture(configuredHttpAppResource(
    "momo-api-ocr-global-rate",
    _.copy(resourceLimits =
      ResourceLimitsConfig.defaults.copy(ocrJobCreateGlobalRateLimitPerMinute = 0)
    ),
  ))
  private val ocrActiveLimitApp = ResourceFunFixture(configuredHttpAppResource(
    "momo-api-ocr-active-limit",
    _.copy(resourceLimits = ResourceLimitsConfig.defaults.copy(ocrActiveJobLimit = 0)),
  ))
  private val ocrReplayRateLimitApp = ResourceFunFixture(configuredHttpAppResource(
    "momo-api-ocr-replay-rate",
    _.copy(resourceLimits = ResourceLimitsConfig.defaults.copy(ocrJobCreateRateLimitPerMinute = 1)),
  ))

  app.test("GET /healthz returns ok") { httpApp =>
    httpApp.run(Request[IO](Method.GET, uri"/healthz")).flatMap { response =>
      response.as[Json].map { body =>
        assertEquals(response.status, Status.Ok)
        assertEquals(jsonField[String](body, "status"), "ok")
      }
    }
  }

  app.test("GET /healthz/details reports disabled optional dependencies in in-memory mode") {
    httpApp =>
      httpApp.run(Request[IO](Method.GET, uri"/healthz/details")).flatMap { response =>
        response.as[Json].map { body =>
          assertEquals(response.status, Status.Ok)
          assertEquals(jsonField[String](body, "status"), "ok")
          assertEquals(jsonField[String](body, "database"), "disabled")
          assertEquals(jsonField[String](body, "ocrAdmission"), "disabled")
        }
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

  app.test("GET /api/auth/login?silent=1 requests Discord prompt=none") { httpApp =>
    httpApp.run(Request[IO](Method.GET, uri"/api/auth/login?silent=1")).map { response =>
      assertEquals(response.status, Status.Found)
      assertEquals(headerValue(response, CIString("Cache-Control")), "private, no-store")
      val location = headerValue(response, CIString("Location"))
      assert(location.contains("prompt=none"), s"expected prompt=none in redirect: $location")
    }
  }

  app.test("GET /api/auth/login without silent omits Discord prompt") { httpApp =>
    httpApp.run(Request[IO](Method.GET, uri"/api/auth/login")).map { response =>
      assertEquals(response.status, Status.Found)
      val location = headerValue(response, CIString("Location"))
      assert(!location.contains("prompt="), s"did not expect prompt in redirect: $location")
    }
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
              assertProblem(
                response,
                Status.Unauthorized,
                "UNAUTHORIZED",
                "Authentication is required."
              )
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
      _ <- assertProblem(
        meResponse,
        Status.Unauthorized,
        "UNAUTHORIZED",
        "Authentication is required.",
      )
    yield ()
  }

  app.test("GET /api/admin/login-accounts is restricted to administrator accounts") { httpApp =>
    val request = readGet(uri"/api/admin/login-accounts", accountId = "account_akane_mami")
    httpApp.run(request).flatMap(response =>
      assertProblem(
        response,
        Status.Forbidden,
        "FORBIDDEN",
        "Administrator access is required.",
      )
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
      _ <- assertProblem(
        createResponse,
        Status.UnprocessableContent,
        "VALIDATION_FAILED",
        "discordUserId must not be blank.",
      )
      updateResponse <- httpApp.run(update)
      _ <- assertProblem(
        updateResponse,
        Status.UnprocessableContent,
        "VALIDATION_FAILED",
        "playerMemberId must not be blank.",
      )
    yield ()
  }

  app.test("PATCH /api/admin/login-accounts keeps at least one enabled administrator") { httpApp =>
    val request = writePatch(
      uri"/api/admin/login-accounts/account_ponta",
      Json.obj("loginEnabled" -> Json.fromBoolean(false)),
    )
    httpApp.run(request).flatMap(response =>
      assertProblem(
        response,
        Status.Conflict,
        "LAST_ENABLED_ADMIN_REQUIRED",
        "At least one enabled administrator account is required.",
      )
    )
  }

  app.test("mutation without development CSRF token is rejected") { httpApp =>
    val request = readRequest(Method.POST, uri"/api/ocr-jobs")
      .withEntity(HttpRequestBodies.Matches.createOcrJob("missing", "auto", "missing-match-draft"))
    httpApp.run(request).flatMap(response =>
      assertProblem(
        response,
        Status.Forbidden,
        "FORBIDDEN",
        "Development CSRF token is required. Use X-CSRF-Token: dev.",
      )
    )
  }

  app.test("new OCR requests reject the retired auto screen type before image lookup") { httpApp =>
    val request = writePost(
      uri"/api/ocr-jobs",
      HttpRequestBodies.Matches.createOcrJob("missing", "auto", "missing-match-draft"),
    )
    httpApp.run(request).flatMap(response =>
      assertProblem(
        response,
        Status.UnprocessableContent,
        "VALIDATION_FAILED",
        "requestedScreenType must be total_assets, revenue, or incident_log.",
      )
    )
  }

  app.test("protected endpoint without auth header returns 401") { httpApp =>
    httpApp.run(Request[IO](Method.GET, uri"/api/auth/me")).flatMap(response =>
      assertProblem(
        response,
        Status.Unauthorized,
        "UNAUTHORIZED",
        "Authentication is required.",
      )
    )
  }

  app.test("analysis endpoints are inside the authenticated read surface") {
    httpApp =>
      val requests = List(
        uri"/api/analytics/series-comparison/v2/options",
        uri"/api/analytics/series-comparison/v2/status?gameTitleId=title_momotetsu_2",
      )
      requests.foldLeft(IO.unit) { (acc, uri) =>
        acc.flatMap(_ =>
          httpApp.run(Request[IO](Method.GET, uri)).flatMap(response =>
            assertProblem(
              response,
              Status.Unauthorized,
              "UNAUTHORIZED",
              "Authentication is required.",
            )
          )
        )
      }
  }

  app.test("an unknown drilldown metric returns a validation problem before reading an artifact") {
    http =>
      val uri =
        uri"/api/analytics/series-comparison/v2/drilldown?gameTitleId=title&artifactId=missing&memberId=member_ponta&metricId=rank.unknown"
      http.run(readGet(uri)).flatMap(
        assertProblem(
          _,
          Status.UnprocessableContent,
          "VALIDATION_FAILED",
          "metricId must be one of"
        )
      )
  }

  app.test("radar commands check operator access before requiring an idempotency key") { http =>
    val path = uri"/api/admin/series-analysis/radar/operations"
    val candidate =
      Json.obj("gameTitleId" -> Json.fromString("title"), "kind" -> Json.fromString("candidate"))
    for
      denied <- http.run(writePost(path, candidate, "account_akane_mami"))
      _ <- assertProblem(denied, Status.Forbidden, "FORBIDDEN", "Operator access")
      missingKey <- http.run(writePost(path, candidate))
      _ <- assertProblem(
        missingKey,
        Status.UnprocessableContent,
        "VALIDATION_FAILED",
        "Idempotency-Key is required"
      )
    yield ()
  }

  app.test("radar commands reject an apply without a preview and a preview on candidate creation") {
    http =>
      val path = uri"/api/admin/series-analysis/radar/operations"
      val commands = List(
        ("apply", "candidateId", "candidate-without-preview"),
        ("candidate", "previewId", "unrelated-preview"),
      )
      commands.traverse_ { (kind, field, value) =>
        val body = Json.obj(
          "gameTitleId" -> Json.fromString("title"),
          "kind" -> Json.fromString(kind),
          field -> Json.fromString(value),
        )
        http.run(writePost(path, body, Some(s"invalid-$kind"))).flatMap(
          assertProblem(_, Status.UnprocessableContent, "VALIDATION_FAILED", "Invalid fields")
        )
      }
  }

  app.test("removed analysis endpoints have no runtime routes") { httpApp =>
    val requests = List(
      uri"/api/analytics/series-comparison/v2/aggregate?gameTitleId=title_momotetsu_2&artifactId=old",
      uri"/api/analytics/series-comparison/v3/aggregate?gameTitleId=title_momotetsu_2&artifactId=old",
      uri"/api/analytics/series-comparison/v2/review?gameTitleId=title_momotetsu_2&artifactId=old",
      uri"/api/analytics/series-comparison/options",
      uri"/api/analytics/series-comparison?gameTitleId=title_momotetsu_2",
      uri"/api/analytics/series-comparison/review?gameTitleId=title_momotetsu_2",
      uri"/api/analytics/series-comparison/drilldown?gameTitleId=title_momotetsu_2",
    )
    requests.foldLeft(IO.unit) { (result, uri) =>
      result.flatMap(_ =>
        httpApp.run(readGet(uri)).flatMap(response =>
          response.body.compile.drain.as(assertEquals(response.status, Status.NotFound))
        )
      )
    }
  }

  app.test("security headers baseline is present on responses (non-prod)") { httpApp =>
    httpApp.run(Request[IO](Method.GET, uri"/healthz")).map { response =>
      def header(name: String): Option[String] =
        optionalHeaderValue(response, org.typelevel.ci.CIString(name))
      assertEquals(header("X-Content-Type-Options"), Some("nosniff"))
      assertEquals(header("X-Frame-Options"), Some("DENY"))
      assertEquals(header("Referrer-Policy"), Some("no-referrer"))
      assert(header("Permissions-Policy").exists(_.contains("camera=(self)")))
      val csp = headerValue(response, org.typelevel.ci.CIString("Content-Security-Policy"))
      assert(csp.contains("default-src 'self'"), s"missing default-src in $csp")
      assert(csp.contains("frame-ancestors 'none'"), s"missing frame-ancestors in $csp")
      assert(csp.contains("object-src 'none'"), s"missing object-src in $csp")
      assertEquals(header("Strict-Transport-Security"), None, "HSTS must not be set outside prod")
    }
  }

  prodHstsApp.test("HSTS is set on prod responses") { httpApp =>
    httpApp.run(Request[IO](Method.GET, uri"/healthz")).map { response =>
      val value = headerValue(response, org.typelevel.ci.CIString("Strict-Transport-Security"))
      assert(value.contains("max-age=31536000"), s"unexpected HSTS value: $value")
      assert(value.contains("includeSubDomains"), s"unexpected HSTS value: $value")
    }
  }

  app.test("X-Request-Id is generated when not provided and echoed in the response") { httpApp =>
    httpApp.run(Request[IO](Method.GET, uri"/healthz")).map { response =>
      val value = headerValue(response, org.typelevel.ci.CIString("X-Request-Id"))
      assert(value.matches("^[A-Za-z0-9_-]{1,64}$"), s"expected UUID-like id, got: $value")
    }
  }

  app
    .test("X-Request-Id from the client is preserved when it matches the safe pattern") { httpApp =>
      val request = Request[IO](Method.GET, uri"/healthz")
        .putHeaders(org.http4s.Header.Raw(org.typelevel.ci.CIString("X-Request-Id"), "abc-123_DEF"))
      httpApp.run(request).map { response =>
        assertEquals(
          optionalHeaderValue(response, org.typelevel.ci.CIString("X-Request-Id")),
          Some("abc-123_DEF"),
        )
      }
    }

  app.test("malicious X-Request-Id values are replaced with a generated id") { httpApp =>
    val request = Request[IO](Method.GET, uri"/healthz").putHeaders(
      org.http4s.Header
        .Raw(org.typelevel.ci.CIString("X-Request-Id"), "bad value with spaces\nand newline")
    )
    httpApp.run(request).map { response =>
      val value = headerValue(response, org.typelevel.ci.CIString("X-Request-Id"))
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
          assertProblem(
            response,
            Status.Unauthorized,
            "UNAUTHORIZED",
            "Authentication is required.",
          )
        )
    }

  app.test("GET /openapi.yaml is not served by API routes") { httpApp =>
    val request = readGet(uri"/openapi.yaml")
    httpApp.run(request).map(response => assertEquals(response.status, Status.NotFound))
  }

  prodHttpApp.test("prod /healthz/details is protected by session middleware") { httpApp =>
    httpApp.run(Request[IO](Method.GET, uri"/healthz/details")).flatMap(response =>
      assertProblem(
        response,
        Status.Unauthorized,
        "UNAUTHORIZED",
        "Authentication is required.",
      )
    )
  }

  uploadLimitApp
    .test("oversized upload requests are rejected before multipart decoding") { httpApp =>
      val request = Request[IO](Method.POST, uri"/api/uploads/images")
        .putHeaders(org.http4s.Header.Raw(CIString("Content-Length"), "2")).withEntity("xx")
      httpApp.run(request).flatMap(response =>
        assertProblem(response, Status.PayloadTooLarge, "PAYLOAD_TOO_LARGE", "Upload request")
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
      accepted <- httpApp.run(writeRequest(Method.PUT, submission).withEntity(body))
      _ = assertEquals(accepted.status, Status.Ok)
      refused <- uploadPngRequestWithIdempotency(revenueKey).flatMap(httpApp.run)
      _ <- assertProblem(
        refused,
        Status.TooManyRequests,
        "TOO_MANY_REQUESTS",
        "Upload quota reached."
      )
      state <- httpApp.run(readGet(submission)).flatMap(_.as[Json])
      _ = assert(jsonField[List[Json]](state, "members").exists(member =>
        jsonField[String](member, "screenType") == "revenue" &&
          jsonField[String](member, "status") == "pending"
      ))
      retried <- uploadPngRequestWithIdempotency(revenueKey).flatMap(httpApp.run)
    yield assertEquals(retried.status, Status.Ok)
  }

  uploadStorageDiskFullApp.test("upload endpoint rejects disk waterline overflow") { httpApp =>
    uploadPngRequest().flatMap(request =>
      httpApp.run(request).flatMap(response =>
        assertProblem(
          response,
          Status.ServiceUnavailable,
          "SERVICE_UNAVAILABLE",
          "Image upload storage is temporarily unavailable",
        )
      )
    )
  }

  app.test("upload replay returns the original image ID") { httpApp =>
    for
      firstRequest <- uploadPngRequestWithIdempotency("upload-replay-key")
      firstResponse <- httpApp.run(firstRequest)
      firstBody <- firstResponse.as[Json]
      secondRequest <- uploadPngRequestWithIdempotency("upload-replay-key")
      secondResponse <- httpApp.run(secondRequest)
      secondBody <- secondResponse.as[Json]
    yield
      assertEquals(firstResponse.status, Status.Ok)
      assertEquals(secondResponse.status, Status.Ok)
      assertEquals(
        jsonField[String](firstBody, "imageId"),
        jsonField[String](secondBody, "imageId")
      )
  }

  app.test("an upload key cannot be reused for different image bytes") { httpApp =>
    for
      firstRequest <- uploadPngRequestWithIdempotency("upload-conflict-key")
      firstResponse <- httpApp.run(firstRequest)
      secondRequest <- uploadPngRequestWithIdempotency(
        "upload-conflict-key",
        momo.api.testing.TestImages.png(width = 2, height = 1),
      )
      secondResponse <- httpApp.run(secondRequest)
      _ <- assertProblem(
        secondResponse,
        Status.Conflict,
        "IDEMPOTENCY_PAYLOAD_MISMATCH",
        "Idempotency-Key",
      )
    yield assertEquals(firstResponse.status, Status.Ok)
  }

  app.test("upload endpoint rejects ambiguous multiple file parts") { httpApp =>
    uploadPngRequest(filePartCount = 2).flatMap(request =>
      httpApp.run(request).flatMap(response =>
        assertProblem(
          response,
          Status.UnprocessableContent,
          "VALIDATION_FAILED",
          "Multipart field 'file' must be provided once.",
        )
      )
    )
  }

  requestLimitApp
    .test("oversized mutation requests are rejected before endpoint decoding") { httpApp =>
      val request = writeRequest(Method.POST, uri"/api/match-drafts")
        .putHeaders(Header.Raw(CIString("Content-Length"), "2")).withEntity("xx")
      httpApp.run(request).flatMap(response =>
        assertProblem(response, Status.PayloadTooLarge, "PAYLOAD_TOO_LARGE", "Request body")
      )
    }

  exportRateLimitApp.test("scoped export endpoint applies per-member rate limits") { httpApp =>
    val request = readGet(uri"/api/exports/matches?format=tsv&matchId=match-1")
    httpApp.run(request).flatMap(response =>
      assertProblem(response, Status.TooManyRequests, "TOO_MANY_REQUESTS", "Too many exports")
    )
  }

  exportAllRateLimitApp
    .test("all-match export endpoint uses a separate per-member rate limit") { httpApp =>
      val request = readGet(uri"/api/exports/matches?format=tsv")
      httpApp.run(request).flatMap(response =>
        assertProblem(response, Status.TooManyRequests, "TOO_MANY_REQUESTS", "Too many exports")
      )
    }

  exportAllRateLimitApp
    .test("all-match export rate limit does not block scoped exports") { httpApp =>
      val request = readGet(uri"/api/exports/matches?format=tsv&matchId=missing")
      httpApp.run(request).flatMap(response =>
        assertProblem(response, Status.NotFound, "NOT_FOUND", "match was not found")
      )
    }

  exportSizeLimitApp
    .test("export endpoint rejects responses above configured byte limit") { httpApp =>
      val request = readGet(uri"/api/exports/matches?format=csv")
      httpApp.run(request).flatMap(response =>
        assertProblem(
          response,
          Status.PayloadTooLarge,
          "PAYLOAD_TOO_LARGE",
          "exceeding the configured limit of 1 bytes",
        )
      )
    }

  readRateLimitApp.test("matches list endpoint applies per-member read rate limits") { httpApp =>
    val request = readGet(uri"/api/matches")
    httpApp.run(request).flatMap(response =>
      assertProblem(response, Status.TooManyRequests, "TOO_MANY_REQUESTS", "Too many API requests")
    )
  }

  sourceImageDownloadRateLimitApp
    .test("source image download endpoints apply per-member rate limits") { httpApp =>
      val paths = List(
        "/api/match-drafts/rate-limited-draft/source-images/total_assets",
        "/api/match-drafts/rate-limited-draft/source-images.zip",
      )
      paths.foldLeft(IO.unit) { (checked, path) =>
        checked.flatMap(_ =>
          httpApp.run(readGet(Uri.unsafeFromString(path))).flatMap(response =>
            assertProblem(response, Status.TooManyRequests, "TOO_MANY_REQUESTS", "元画像の取得")
          )
        )
      }
    }

  ocrAccountRateLimitApp.test("OCR create endpoint applies per-account rate limits") { httpApp =>
    val request = writePost(
      uri"/api/ocr-jobs",
      HttpRequestBodies.Matches.createOcrJob(
        "image-1",
        "total_assets",
        "00000000-0000-4000-8000-000000000099"
      ),
    )
    httpApp.run(request).flatMap(response =>
      assertProblem(response, Status.TooManyRequests, "TOO_MANY_REQUESTS", "Too many OCR jobs")
    )
  }

  ocrGlobalRateLimitApp.test("OCR create endpoint applies global rate limits") { httpApp =>
    val request = writePost(
      uri"/api/ocr-jobs",
      HttpRequestBodies.Matches.createOcrJob(
        "image-1",
        "total_assets",
        "00000000-0000-4000-8000-000000000099"
      ),
    )
    httpApp.run(request).flatMap(response =>
      assertProblem(
        response,
        Status.TooManyRequests,
        "TOO_MANY_REQUESTS",
        "Too many OCR jobs are being created",
      )
    )
  }

  ocrActiveLimitApp.test("OCR create endpoint returns 503 when the active queue is full") { httpApp =>
    for
      matchDraftId <- createMatchDraft(httpApp)
      imageId <- uploadOcrPng(httpApp, matchDraftId)
      submissionId <- admitOcrSubmission(httpApp, matchDraftId)
      response <- httpApp.run(writePost(
        uri"/api/ocr-jobs",
        HttpRequestBodies.Matches.createOcrJob(imageId, "total_assets", submissionId),
      ))
      _ <- assertProblem(
        response,
        Status.ServiceUnavailable,
        "SERVICE_UNAVAILABLE",
        "OCR queue is currently full",
      )
    yield ()
  }

  ocrReplayRateLimitApp
    .test("OCR idempotency replay does not consume another create rate-limit token") { httpApp =>
      for
        matchDraftId <- createMatchDraft(httpApp)
        imageId <- uploadOcrPng(httpApp, matchDraftId)
        submissionId <- admitOcrSubmission(httpApp, matchDraftId)
        request = writePost(
          uri"/api/ocr-jobs",
          HttpRequestBodies.Matches.createOcrJob(imageId, "total_assets", submissionId),
          idempotencyKey = Some("ocr-replay-key"),
        )
        first <- httpApp.run(request)
        firstBody <- first.as[Json]
        second <- httpApp.run(request)
        secondBody <- second.as[Json]
      yield
        assertEquals(first.status, Status.Ok)
        assertEquals(second.status, Status.Ok)
        assertEquals(jsonField[String](secondBody, "jobId"), jsonField[String](firstBody, "jobId"))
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
      accepted <- httpApp.run(writeRequest(
        Method.PUT,
        Uri.unsafeFromString(s"/api/ocr-submissions/$id")
      ).withEntity(body))
      _ = assertEquals(accepted.status, Status.Ok)
      _ <- accepted.as[Json]
      upload <- uploadPngRequestWithIdempotency(key, bytes)
      rejected <- httpApp.run(upload)
      _ = assertEquals(rejected.status, Status.UnsupportedMediaType)
      _ <- rejected.as[Json]
      state <-
        httpApp.run(readGet(Uri.unsafeFromString(s"/api/ocr-submissions/$id"))).flatMap(_.as[Json])
      foreign <-
        httpApp.run(readGet(Uri.unsafeFromString(s"/api/ocr-submissions/$id"), "account_eu"))
      duplicate <- httpApp.run(writeRequest(
        Method.PUT,
        Uri.unsafeFromString(s"/api/ocr-submissions/$id")
      ).withEntity(body))
      duplicateBody <- duplicate.as[Json]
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
      assertEquals(foreign.status, Status.NotFound)
      assertEquals(duplicate.status, Status.Ok)
      assertEquals(
        jsonField[String](duplicateBody, "admissionDeadline"),
        jsonField[String](state, "admissionDeadline")
      )
  }

  app.test(
    "OCR cancellation rejects another account and leaves the queued job available to its creator"
  ) { httpApp =>
    for
      draftId <- createMatchDraft(httpApp)
      submissionId <- admitOcrSubmission(httpApp, draftId)
      imageId <- uploadOcrPng(httpApp, draftId)
      created <- httpApp.run(writePost(
        uri"/api/ocr-jobs",
        HttpRequestBodies.Matches.createOcrJob(imageId, "total_assets", submissionId),
      ))
      _ = assertEquals(created.status, Status.Ok)
      body <- created.as[Json]
      jobId = jsonField[String](body, "jobId")
      jobUri = Uri.unsafeFromString(s"/api/ocr-jobs/$jobId")
      rejected <- httpApp.run(writeDelete(jobUri, accountId = "account_eu"))
      _ <- assertProblem(rejected, Status.Forbidden, "FORBIDDEN", "creator")
      unchanged <- httpApp.run(readGet(jobUri)).flatMap(_.as[Json])
      canceled <- httpApp.run(writeDelete(jobUri))
      canceledBody <- canceled.as[Json]
    yield
      assertEquals(jsonField[String](unchanged, "status"), "queued")
      assertEquals(canceled.status, Status.Ok)
      assertEquals(jsonField[String](canceledBody, "status"), "cancelled")
  }

  private def uploadMember(screenType: String, key: String, bytes: Array[Byte]): Json = Json.obj(
    "screenType" -> Json.fromString(screenType),
    "uploadIdempotencyKey" -> Json.fromString(key),
    "imageSha256" -> Json.fromString(momo.api.ports.storage.Sha256Hex.digest(bytes).value),
    "imageByteLength" -> Json.fromInt(bytes.length),
  )

  private def createMatchDraft(httpApp: TestHttpApp): IO[String] = httpApp
    .run(writePost(uri"/api/match-drafts", HttpRequestBodies.Matches.emptyMatchDraft))
    .flatMap { response =>
      assertEquals(response.status, Status.Ok)
      response.as[Json].map(jsonField[String](_, "matchDraftId"))
    }
