package momo.api.http

import java.nio.file.Path

import cats.effect.{IO, Resource}
import fs2.Stream
import io.circe.Json
import org.http4s.circe.*
import org.http4s.headers.`Content-Type`
import org.http4s.multipart.{Multiparts, Part}
import org.http4s.{Header, HttpApp as Http4sApp, MediaType, Method, Request, Uri}
import org.typelevel.ci.CIString

import momo.api.MomoCatsEffectSuite
import momo.api.auth.AuthHeaderNames
import momo.api.bootstrap.{ApiApp, HttpTestRuntime}
import momo.api.config.{AppConfig, AppEnv}
import momo.api.errors.AppError
import momo.api.testing.TestImages

trait HttpAppTestFixtures:
  this: MomoCatsEffectSuite =>

  protected def runtimeResource(config: AppConfig): Resource[IO, ApiApp.WiredRuntime[IO]] =
    HttpTestRuntime.wiredWithHandles[IO](config)

  protected type TestHttpApp = Http4sApp[IO]

  protected val DefaultAccountId = "account_ponta"

  protected def httpAppResource(prefix: String): Resource[IO, TestHttpApp] =
    httpAppResourceWith(prefix, AppEnv.Test, identity)

  protected def prodHttpAppResource(prefix: String): Resource[IO, TestHttpApp] =
    httpAppResourceWith(prefix, AppEnv.Prod, identity)

  protected def configuredHttpAppResource(
      prefix: String,
      configure: AppConfig => AppConfig,
  ): Resource[IO, TestHttpApp] = httpAppResourceWith(prefix, AppEnv.Test, configure)

  protected def wiredHttpAppResource(prefix: String): Resource[IO, TestHttpApp] =
    wiredHttpAppResourceWith(prefix, identity, _ => IO.unit)

  protected def httpAppWithImageSaveFailure(
      prefix: String,
      failure: IO[Option[AppError]]
  ): Resource[IO, TestHttpApp] =
    tempDirectory(prefix).flatMap(dir =>
      HttpTestRuntime.wiredWithHandles(defaultConfig(dir, AppEnv.Test), failure).map(_.runtime.app)
    )

  protected def seededWiredHttpAppResource(
      prefix: String,
      seed: ApiApp.RuntimeHandles[IO] => IO[Unit],
  ): Resource[IO, TestHttpApp] = wiredHttpAppResourceWith(prefix, identity, seed)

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

  protected def sessionCookieHeader(value: String): Header.Raw = Header
    .Raw(CIString("Cookie"), s"momo_result_session=$value")

  protected def uploadPngRequest(): IO[Request[IO]] = uploadPngRequest(1)

  protected def uploadPngRequestWithIdempotency(key: String): IO[Request[IO]] =
    uploadPngRequest(1, Some(key), TestImages.png1x1)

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

  protected def uploadOcrPng(httpApp: TestHttpApp, draftId: String): IO[String] =
    uploadOcrPng(httpApp, draftId, "total_assets")

  protected def uploadOcrPng(
      httpApp: TestHttpApp,
      draftId: String,
      screen: String
  ): IO[String] =
    for
      request <- uploadPngRequestWithIdempotency(ocrUploadKey(draftId, screen))
      response <- httpApp.run(request)
      body <- response.as[Json]
    yield
      assertEquals(response.status, org.http4s.Status.Ok)
      HttpAssertions.jsonField[String](body, "imageId")

  protected def admitOcrSubmission(httpApp: TestHttpApp, matchDraftId: String): IO[String] =
    admitOcrSubmission(httpApp, matchDraftId, List("total_assets"))

  protected def admitOcrSubmission(
      httpApp: TestHttpApp,
      matchDraftId: String,
      screens: List[String],
  ): IO[String] =
    val id = java.util.UUID.randomUUID().toString
    val bytes = TestImages.png1x1
    val body = Json.obj(
      "matchDraftId" -> Json.fromString(matchDraftId),
      "members" -> Json.fromValues(screens.map(screen =>
        Json.obj(
          "screenType" -> Json.fromString(screen),
          "uploadIdempotencyKey" -> Json.fromString(ocrUploadKey(matchDraftId, screen)),
          "imageSha256" -> Json.fromString(momo.api.ports.storage.Sha256Hex.digest(bytes).value),
          "imageByteLength" -> Json.fromInt(bytes.length),
        )
      )),
    )
    httpApp.run(writeRequest(
      Method.PUT,
      Uri.unsafeFromString(s"/api/ocr-submissions/$id")
    ).withEntity(body))
      .flatMap { response =>
        assertEquals(response.status, org.http4s.Status.Ok)
        response.as[Json].as(id)
      }

  private def httpAppResourceWith(
      prefix: String,
      appEnv: AppEnv,
      configure: AppConfig => AppConfig,
  ): Resource[IO, TestHttpApp] = tempDirectory(prefix)
    .flatMap(dir => runtimeResource(configure(defaultConfig(dir, appEnv))).map(_.runtime.app))

  private def wiredHttpAppResourceWith(
      prefix: String,
      configure: AppConfig => AppConfig,
      seed: ApiApp.RuntimeHandles[IO] => IO[Unit],
  ): Resource[IO, TestHttpApp] = tempDirectory(prefix).flatMap { dir =>
    runtimeResource(configure(defaultConfig(dir, AppEnv.Test)))
      .evalTap(wired => seed(wired.handles)).map(_.runtime.app)
  }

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
