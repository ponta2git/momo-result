package momo.api.http

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import org.http4s.circe.*
import org.http4s.implicits.*
import org.http4s.{Method, Request, Status}

import momo.api.MomoCatsEffectSuite
import momo.api.http.HttpAssertions.{assertProblem, expectOk, expectStatus}

final class NotificationSettingsHttpSpec extends MomoCatsEffectSuite with HttpAppTestFixtures:
  private val app = ResourceFunFixture(httpAppResource("momo-api-notification-settings"))
  private val uri = uri"/api/admin/notification-settings"

  private def setting(enabled: Boolean, generation: String) = Json.obj(
    "enabled" -> Json.fromBoolean(enabled),
    "expectedGeneration" -> Json.fromString(generation),
  )

  private def request(ocr: Boolean, analysis: Boolean): Json = Json.obj(
    "ocrCompleted" -> setting(ocr, "0"),
    "analysisCompleted" -> setting(analysis, "0"),
  )

  app.test(
    "only administrators can read and save global notification settings; writes require CSRF"
  ) { http =>
    for
      before <- http.expectOk[Json](readGet(uri))
      anonymous <- http.run(Request[IO](Method.GET, uri))
      _ <- assertProblem(anonymous, Status.Unauthorized, "UNAUTHORIZED")
      reader <- http.run(readGet(uri, "account_eu"))
      _ <- assertProblem(reader, Status.Forbidden, "FORBIDDEN")
      writer <-
        http.run(writeRequest(Method.PUT, uri, "account_eu").withEntity(request(false, false)))
      _ <- assertProblem(writer, Status.Forbidden, "FORBIDDEN")
      noCsrf <- http.run(readRequest(Method.PUT, uri).withEntity(request(false, false)))
      _ <- assertProblem(noCsrf, Status.Forbidden, "FORBIDDEN")
      saved <- http.expectOk[Json](readGet(uri))
    yield assertEquals(saved, before)
  }

  app.test("save returns both confirmed settings, persists on the next read, and safely replays") {
    http =>
      val write = writeRequest(
        Method.PUT,
        uri,
        Some("notification-settings-save")
      ).withEntity(request(false, true))
      for
        body <- http.expectOk[Json](write)
        replay <- http.expectOk[Json](write)
        read <- http.expectOk[Json](readGet(uri))
      yield
        assertEquals(
          body,
          Json.obj(
            "ocrCompleted" ->
              Json.obj("enabled" -> Json.False, "generation" -> Json.fromString("1")),
            "analysisCompleted" ->
              Json.obj("enabled" -> Json.True, "generation" -> Json.fromString("0")),
          )
        )
        assertEquals(replay, body)
        assertEquals(read, body)
  }

  app.test("a generation conflict on either setting rejects the entire update") { http =>
    val write = writeRequest(Method.PUT, uri)
    for
      saved <- http.expectOk[Json](write.withEntity(request(false, true)))
      // Only OCR changed, so the current generations are OCR 1 and analysis 0.
      _ <- List("0", "1").traverse_ { generation =>
        val body = Json.obj(
          "ocrCompleted" -> setting(true, generation),
          "analysisCompleted" -> setting(false, generation),
        )
        http.run(write.withEntity(body)).flatMap(
          assertProblem(_, Status.Conflict, "NOTIFICATION_SETTINGS_VERSION_CONFLICT")
        )
      }
      after <- http.expectOk[Json](readGet(uri))
    yield assertEquals(after, saved)
  }

  app.test("invalid generation and incomplete or incorrectly typed forms cannot save settings") {
    http =>
      val write = writeRequest(Method.PUT, uri)
      val valid = request(false, false)
      val malformed = List(
        valid.mapObject(_.remove("analysisCompleted")),
        valid.deepMerge(Json.obj("ocrCompleted" ->
          Json.obj("enabled" -> Json.fromString("false")))),
      )
      for
        before <- http.expectOk[Json](readGet(uri))
        _ <-
          malformed.traverse_(body => http.expectStatus(write.withEntity(body), Status.BadRequest))
        _ <- List("-1", "01", "1.0", "9223372036854775808").traverse_ { generation =>
          val body = valid.mapObject(_.add("ocrCompleted", setting(false, generation)))
          http.run(write.withEntity(body)).flatMap(
            assertProblem(_, Status.UnprocessableContent, "VALIDATION_FAILED")
          )
        }
        after <- http.expectOk[Json](readGet(uri))
      yield assertEquals(after, before)
  }
end NotificationSettingsHttpSpec
