package momo.api.http

import java.nio.file.Path
import java.time.Instant

import cats.effect.{IO, Resource}
import fs2.Stream
import io.circe.Json
import org.http4s.circe.*
import org.http4s.headers.`Content-Type`
import org.http4s.implicits.*
import org.http4s.multipart.{Multiparts, Part}
import org.http4s.{Header, HttpApp as Http4sApp, MediaType, Method, Request, Uri}
import org.typelevel.ci.CIString

import momo.api.MomoCatsEffectSuite
import momo.api.auth.{AuthHeaderNames, SessionCookieCodec}
import momo.api.bootstrap.{ApiApp, HttpTestRuntime}
import momo.api.config.{AppConfig, AppEnv, AuthConfig, ResourceLimitsConfig}
import momo.api.domain.ids.{AccountId, GameTitleId, MapMasterId, SeasonMasterId}
import momo.api.errors.AppError
import momo.api.http.HttpAssertions.{expectOk, jsonField}
import momo.api.testing.{MatchFixtures, TestImages}

trait HttpAppTestFixtures:
  this: MomoCatsEffectSuite =>

  protected def runtimeResource(config: AppConfig): Resource[IO, ApiApp.WiredRuntime[IO]] =
    HttpTestRuntime.wiredWithHandles[IO](config)

  protected type TestHttpApp = Http4sApp[IO]

  protected val DefaultAccountId = "account_ponta"

  protected def httpAppResource(prefix: String): Resource[IO, TestHttpApp] =
    configuredHttpAppResource(prefix, identity)

  protected def prodHttpAppResource(prefix: String): Resource[IO, TestHttpApp] =
    wiredRuntime(prefix, AppEnv.Prod, identity).map(_.runtime.app)

  protected def configuredHttpAppResource(
      prefix: String,
      configure: AppConfig => AppConfig,
  ): Resource[IO, TestHttpApp] = wiredRuntime(prefix, AppEnv.Test, configure).map(_.runtime.app)

  protected def httpAppWithImageFailure(
      prefix: String,
      failure: IO[Option[AppError]]
  ): Resource[IO, TestHttpApp] =
    tempDirectory(prefix).flatMap(dir =>
      HttpTestRuntime.wiredWithHandles(defaultConfig(dir, AppEnv.Test), failure).map(_.runtime.app)
    )

  protected def seededWiredHttpAppResource(
      prefix: String,
      seed: ApiApp.RuntimeHandles[IO] => IO[Unit],
  ): Resource[IO, TestHttpApp] = wiredRuntime(prefix, AppEnv.Test, identity)
    .evalTap(wired => seed(wired.handles)).map(_.runtime.app)

  protected def matchHttpAppResource(prefix: String): Resource[IO, TestHttpApp] =
    seededWiredHttpAppResource(
      prefix,
      handles =>
        MatchFixtures.seedWorldMasters(
          handles.gameTitles,
          handles.mapMasters,
          handles.seasonMasters,
          GameTitleId.unsafeFromString("title_world"),
          MapMasterId.unsafeFromString("map_east"),
          SeasonMasterId.unsafeFromString("season_2024_spring"),
          Instant.parse("2024-01-01T00:00:00Z"),
        )
    )

  protected def createEvent(http: TestHttpApp)(using munit.Location): IO[String] =
    createEvent(http, "2024-01-01T00:00:00Z")

  protected def createEvent(
      http: TestHttpApp,
      heldAt: String,
  )(using munit.Location): IO[String] =
    http.expectOk[Json](writePost(
      uri"/api/held-events",
      HttpRequestBodies.Matches.createHeldEvent(heldAt)
    ))
      .map(jsonField[String](_, "id"))

  protected def createMatchDraft(http: TestHttpApp)(using munit.Location): IO[String] =
    http.expectOk[Json](writePost(
      uri"/api/match-drafts",
      HttpRequestBodies.Matches.emptyMatchDraft
    ))
      .map(jsonField[String](_, "matchDraftId"))

  protected def confirmMatch(
      http: TestHttpApp,
      eventId: String,
      matchNo: Int,
  )(using munit.Location): IO[String] =
    http.expectOk[Json](writePost(
      uri"/api/matches",
      HttpRequestBodies.Matches.confirmMatchWithNo(eventId, matchNo)
    ))
      .map(jsonField[String](_, "matchId"))

  protected def devReadHeader(accountId: String): Header.Raw = Header
    .Raw(CIString(AuthHeaderNames.AccountId), accountId)

  protected def readRequest(method: Method, uri: Uri): Request[IO] =
    readRequest(method, uri, DefaultAccountId)

  protected def readRequest(method: Method, uri: Uri, accountId: String): Request[IO] =
    Request[IO](method, uri).putHeaders(devReadHeader(accountId))

  protected def writeRequest(method: Method, uri: Uri): Request[IO] =
    writeRequest(method, uri, DefaultAccountId, None)

  protected def writeRequest(
      method: Method,
      uri: Uri,
      idempotencyKey: Option[String],
  ): Request[IO] = writeRequest(method, uri, DefaultAccountId, idempotencyKey)

  protected def writeRequest(method: Method, uri: Uri, accountId: String): Request[IO] =
    writeRequest(method, uri, accountId, None)

  protected def writeRequest(
      method: Method,
      uri: Uri,
      accountId: String,
      idempotencyKey: Option[String],
  ): Request[IO] = Request[IO](method, uri).putHeaders(devWriteHeaders(accountId, idempotencyKey)*)

  protected def readGet(uri: Uri): Request[IO] = readGet(uri, DefaultAccountId)

  protected def readGet(uri: Uri, accountId: String): Request[IO] =
    readRequest(Method.GET, uri, accountId)

  protected def writePost(uri: Uri, body: Json): Request[IO] =
    writePost(uri, body, DefaultAccountId, None)

  protected def writePost(uri: Uri, body: Json, accountId: String): Request[IO] =
    writePost(uri, body, accountId, None)

  protected def writePost(uri: Uri, body: Json, idempotencyKey: Option[String]): Request[IO] =
    writePost(uri, body, DefaultAccountId, idempotencyKey)

  protected def writePost(
      uri: Uri,
      body: Json,
      accountId: String,
      idempotencyKey: Option[String],
  ): Request[IO] = writeRequest(Method.POST, uri, accountId, idempotencyKey).withEntity(body)

  protected def writePatch(uri: Uri, body: Json): Request[IO] =
    writePatch(uri, body, DefaultAccountId)

  protected def writePatch(uri: Uri, body: Json, accountId: String): Request[IO] =
    writeRequest(Method.PATCH, uri, accountId).withEntity(body)

  protected def writeDelete(uri: Uri): Request[IO] = writeDelete(uri, DefaultAccountId)

  protected def writeDelete(uri: Uri, accountId: String): Request[IO] =
    writeRequest(Method.DELETE, uri, accountId)

  protected final class SessionApp(
      val app: TestHttpApp,
      val cookie: Header.Raw,
      val csrf: Header.Raw
  )

  protected def sessionAppResource(
      env: AppEnv,
      limits: ResourceLimitsConfig,
  ): Resource[IO, SessionApp] =
    val auth = AuthConfig.defaults(env)
    wiredRuntime("momo-api-session", env, _.copy(auth = auth, resourceLimits = limits)).evalMap {
      wired =>
        for
          account <- wired.handles.loginAccounts.find(AccountId.unsafeFromString(DefaultAccountId))
            .flatMap(IO.fromOption(_)(new IllegalStateException("missing test account")))
          created <- wired.handles.createSession(account)
          tokens <- IO.fromOption(SessionCookieCodec.decode(created.cookieValue))(
            new IllegalStateException("invalid test session")
          )
        yield new SessionApp(
          wired.runtime.app,
          Header.Raw(CIString("Cookie"), s"${auth.sessionCookieName}=${created.cookieValue}"),
          Header.Raw(CIString("X-CSRF-Token"), tokens.csrfToken),
        )
    }

  protected def uploadPngRequest(): IO[Request[IO]] = uploadPngRequest(1)

  protected def uploadPngRequestWithIdempotency(key: String): IO[Request[IO]] =
    uploadPngRequestWithIdempotency(key, TestImages.png1x1)

  protected def uploadPngRequestWithIdempotency(
      key: String,
      bytes: Array[Byte],
  ): IO[Request[IO]] = uploadPngRequest(1, Some(key), bytes)

  protected def uploadPngRequest(filePartCount: Int): IO[Request[IO]] =
    uploadPngRequest(filePartCount, None, TestImages.png1x1)

  private def uploadPngRequest(
      filePartCount: Int,
      idempotencyKey: Option[String],
      bytes: Array[Byte],
  ): IO[Request[IO]] =
    val parts = Vector.tabulate(filePartCount) { index =>
      Part.fileData[IO](
        "file",
        s"source-${index + 1}.png",
        Stream.emits(bytes).covary[IO],
        `Content-Type`(MediaType.image.png),
      )
    }
    for
      multiparts <- Multiparts.forSync[IO]
      multipart <- multiparts.multipart(parts)
    yield writeRequest(
      Method.POST,
      uri = Uri.unsafeFromString("/api/uploads/images"),
      idempotencyKey = idempotencyKey,
    )
      .putHeaders(multipart.headers).withEntity(multipart)

  private def ocrUploadKey(draftId: String, screen: String): String =
    java.util.UUID.nameUUIDFromBytes(
      s"$draftId/$screen".getBytes(java.nio.charset.StandardCharsets.UTF_8)
    ).toString

  protected def uploadOcrPng(httpApp: TestHttpApp, draftId: String)(using
      munit.Location): IO[String] =
    uploadOcrPng(httpApp, draftId, "total_assets", TestImages.png1x1)

  protected def uploadOcrPng(
      httpApp: TestHttpApp,
      draftId: String,
      screen: String,
      bytes: Array[Byte],
  )(using munit.Location): IO[String] =
    for
      request <- uploadPngRequestWithIdempotency(ocrUploadKey(draftId, screen), bytes)
      body <- httpApp.expectOk[Json](request)
    yield jsonField[String](body, "imageId")

  protected def uploadMember(screenType: String, key: String, bytes: Array[Byte]): Json = Json.obj(
    "screenType" -> Json.fromString(screenType),
    "uploadIdempotencyKey" -> Json.fromString(key),
    "imageSha256" -> Json.fromString(momo.api.ports.storage.Sha256Hex.digest(bytes).value),
    "imageByteLength" -> Json.fromInt(bytes.length),
  )

  protected def admitOcrSubmission(httpApp: TestHttpApp, matchDraftId: String)(using
      munit.Location): IO[String] =
    admitOcrSubmission(httpApp, matchDraftId, List("total_assets" -> TestImages.png1x1))

  protected def admitOcrSubmission(
      httpApp: TestHttpApp,
      matchDraftId: String,
      images: List[(String, Array[Byte])],
  )(using munit.Location): IO[String] =
    val id = java.util.UUID.randomUUID().toString
    val body = Json.obj(
      "matchDraftId" -> Json.fromString(matchDraftId),
      "members" -> Json.fromValues(images.map { (screen, bytes) =>
        uploadMember(screen, ocrUploadKey(matchDraftId, screen), bytes)
      }),
    )
    httpApp.expectOk[Json](writeRequest(
      Method.PUT,
      uri"/api/ocr-submissions" / id
    ).withEntity(body))
      .map { response =>
        assertEquals(jsonField[String](response, "submissionId"), id)
        id
      }

  private def wiredRuntime(
      prefix: String,
      appEnv: AppEnv,
      configure: AppConfig => AppConfig,
  ): Resource[IO, ApiApp.WiredRuntime[IO]] = tempDirectory(prefix)
    .flatMap(dir => runtimeResource(configure(defaultConfig(dir, appEnv))))

  private def devWriteHeaders(
      accountId: String,
      idempotencyKey: Option[String],
  ): List[Header.ToRaw] =
    val base = List[Header.ToRaw](
      devReadHeader(accountId),
      Header.Raw(CIString(AuthHeaderNames.CsrfToken), "dev"),
    )
    idempotencyKey.fold(base)(key =>
      base :+ (Header.Raw(CIString(AuthHeaderNames.IdempotencyKey), key): Header.ToRaw)
    )

  private def defaultConfig(dir: Path, appEnv: AppEnv): AppConfig = AppConfig(
    appEnv = appEnv,
    httpHost = "127.0.0.1",
    httpPort = 0,
    imageTmpDir = dir,
    devMemberIds = List("member_ponta", "member_akane_mami", "member_otaka", "member_eu"),
  )
