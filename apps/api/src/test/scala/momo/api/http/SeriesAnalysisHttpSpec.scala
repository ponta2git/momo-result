package momo.api.http

import java.time.Instant

import cats.syntax.all.*
import io.circe.Json
import org.http4s.circe.*
import org.http4s.implicits.*
import org.http4s.{Status, Uri}
import org.typelevel.ci.CIString

import momo.api.domain.GameTitle
import momo.api.domain.ids.GameTitleId
import momo.api.http.HttpAssertions.{assertProblem, expectResponse, jsonField, optionalHeaderValue}
import momo.api.integration.PostgresHttpAppTestFixtures

final class SeriesAnalysisHttpSpec extends PostgresHttpAppTestFixtures:
  private val titleId = GameTitleId.unsafeFromString("title-http-analysis")
  private val app = ResourceFunFixture(seededWiredHttpAppResource(
    "momo-series-analysis-http",
    runtime =>
      runtime.gameTitles.createWithNextDisplayOrder(
        GameTitle(
          titleId,
          "分析HTTP作品",
          "momotetsu_2",
          1,
          Instant.parse("2026-08-09T00:00:00Z"),
        )
      ).map(result => assert(result.isRight)),
  ))

  app.test("v2 options and status are lightweight no-store reads") { httpApp =>
    for
      options <- httpApp.run(readGet(uri"/api/analytics/series-comparison/v2/options"))
      optionsBody <- options.as[Json]
      status <- httpApp.run(readGet(Uri.unsafeFromString(
        s"/api/analytics/series-comparison/v2/status?gameTitleId=${titleId.value}"
      )))
      statusBody <- status.as[Json]
    yield
      assertEquals(options.status, Status.Ok)
      assertEquals(
        optionalHeaderValue(options, CIString("Cache-Control")),
        Some("private, no-store"),
      )
      assertEquals(
        optionsBody.hcursor.downField("titles").downArray.get[String]("gameTitleId").toOption,
        Some(titleId.value),
      )
      assertEquals(jsonField[Int](optionsBody, "schemaVersion"), 1)
      assertEquals(status.status, Status.Ok)
      assertEquals(
        optionalHeaderValue(status, CIString("Cache-Control")),
        Some("private, no-store"),
      )
      assertEquals(jsonField[Int](statusBody, "schemaVersion"), 1)
      assertEquals(jsonField[String](statusBody, "gameTitleId"), titleId.value)
      assertEquals(jsonField[String](statusBody, "artifactFreshness"), "unavailable")
      assertEquals(
        statusBody.hcursor.downField("desired").get[String]("algorithmVersion"),
        Right("series-analysis-v20"),
      )
  }

  app.test(
    "member reads of missing aggregates and outlook resources return the expired artifact problem"
  ) {
    http =>
      List(
        "v5/aggregate" -> "",
        "v1/outlook-summary" -> "",
        "v1/outlook-window" -> "&memberId=member_ponta&windowSize=50",
        "v1/outlook-examples" -> "&memberId=member_ponta",
      ).traverse_ { (resource, suffix) =>
        val path = Uri.unsafeFromString(
          s"/api/analytics/series-comparison/$resource?gameTitleId=${titleId.value}&artifactId=missing$suffix"
        )
        http.run(readGet(path, "account_akane_mami")).flatMap(
          assertProblem(_, Status.Gone, "ANALYSIS_ARTIFACT_EXPIRED")
        )
      }
  }

  app.test("title recalculation requires Idempotency-Key and replays the accepted contract") {
    httpApp =>
      val uri = uri"/api/admin/series-analysis/recalculations"
      val body = Json.obj("gameTitleId" -> Json.fromString(titleId.value))
      val request = writePost(uri, body, Some("analysis-http-idempotency"))
      for
        missing <- httpApp.run(writePost(uri, body))
        _ <- assertProblem(missing, Status.UnprocessableContent, "VALIDATION_FAILED")
        firstBody <- httpApp.expectResponse[Json](request, Status.Accepted)
        replayBody <- httpApp.expectResponse[Json](request, Status.Accepted)
      yield
        assertEquals(replayBody, firstBody)
        assertEquals(jsonField[Int](firstBody, "schemaVersion"), 1)
        assertEquals(jsonField[Int](firstBody, "targetCount"), 1)
        assertEquals(
          firstBody.hcursor.downField("target").get[String]("gameTitleId"),
          Right(titleId.value),
        )
        assertEquals(
          firstBody.hcursor.downField("target").get[String]("requestDisposition"),
          Right("created_job"),
        )
  }

end SeriesAnalysisHttpSpec
