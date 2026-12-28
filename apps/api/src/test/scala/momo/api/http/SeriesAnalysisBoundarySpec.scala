package momo.api.http

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import org.http4s.implicits.*
import org.http4s.{Method, Request, Status, Uri}

import momo.api.MomoCatsEffectSuite
import momo.api.http.HttpAssertions.{assertProblem, expectStatus}

/** These requests must be rejected before reaching a saved analysis or radar resource. */
final class SeriesAnalysisBoundarySpec extends MomoCatsEffectSuite with HttpAppTestFixtures:
  private val app = ResourceFunFixture(httpAppResource("momo-analysis-boundary"))

  app.test("analysis endpoints are inside the authenticated read surface") {
    httpApp =>
      val requests = List(
        uri"/api/analytics/series-comparison/v2/options",
        uri"/api/analytics/series-comparison/v2/insight-reservation?gameTitleId=title&seasonMasterId=s&mapMasterId=m",
        uri"/api/admin/series-analysis/insights?gameTitleId=title",
        uri"/api/admin/series-analysis/insights/settlements",
        uri"/api/analytics/series-comparison/v5/aggregate?gameTitleId=title&artifactId=missing",
        uri"/api/analytics/series-comparison/v1/outlook-summary?gameTitleId=title&artifactId=missing",
        uri"/api/analytics/series-comparison/v1/outlook-window?gameTitleId=title&artifactId=missing&memberId=member_ponta&windowSize=50",
        uri"/api/analytics/series-comparison/v1/outlook-examples?gameTitleId=title&artifactId=missing&memberId=member_ponta",
        uri"/api/analytics/series-comparison/v2/status?gameTitleId=title_momotetsu_2",
      )
      requests.traverse_ { path =>
        httpApp.run(Request[IO](
          Method.GET,
          path
        )).flatMap(assertProblem(_, Status.Unauthorized, "UNAUTHORIZED"))
      }
  }

  app.test("an unknown drilldown metric returns a validation problem before reading an artifact") {
    http =>
      val uri =
        uri"/api/analytics/series-comparison/v2/drilldown?gameTitleId=title&artifactId=missing&memberId=member_ponta&metricId=rank.unknown"
      http.run(readGet(uri)).flatMap(
        assertProblem(_, Status.UnprocessableContent, "VALIDATION_FAILED")
      )
  }

  app.test("radar commands check operator access before requiring an idempotency key") { http =>
    val path = uri"/api/admin/series-analysis/radar/operations"
    val candidate =
      Json.obj("gameTitleId" -> Json.fromString("title"), "kind" -> Json.fromString("candidate"))
    for
      denied <- http.run(writePost(path, candidate, "account_akane_mami"))
      _ <- assertProblem(denied, Status.Forbidden, "FORBIDDEN")
      missingKey <- http.run(writePost(path, candidate))
      _ <- assertProblem(missingKey, Status.UnprocessableContent, "VALIDATION_FAILED")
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
          assertProblem(_, Status.UnprocessableContent, "VALIDATION_FAILED")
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
    requests.traverse_(path => httpApp.expectStatus(readGet(path), Status.NotFound))
  }

  app.test("outlook refuses unsupported filters without falling back to overall") { httpApp =>
    List(
      "outlook-summary" -> "&mapMasterId=map-other",
      "outlook-window" -> "&memberId=member_ponta&windowSize=50&seasonMasterId=season-other",
      "outlook-examples" -> "&memberId=member_ponta&mapMasterId=map-other",
    ).traverse_ { case (resource, suffix) =>
      val uri = Uri.unsafeFromString(
        s"/api/analytics/series-comparison/v1/$resource?gameTitleId=title-http-analysis&artifactId=missing$suffix"
      )
      httpApp.run(readGet(uri)).flatMap(response =>
        assertProblem(response, Status.UnprocessableContent, "VALIDATION_FAILED")
      )
    }
  }

  app.test("all-title mutation requires the explicit confirmation phrase") { httpApp =>
    val request = writePost(
      uri"/api/admin/series-analysis/recalculations/all",
      Json.obj("confirmation" -> Json.fromString("yes")),
      Some("analysis-all-invalid-confirmation"),
    )
    httpApp.run(request).flatMap(response =>
      assertProblem(response, Status.UnprocessableContent, "VALIDATION_FAILED")
    )
  }

  app.test("radar history rejects limits outside the supported range") { http =>
    List(0, 51).traverse_ { limit =>
      val history = uri"/api/admin/series-analysis/radar/revisions".withQueryParam("limit", limit)
      http.run(readGet(history)).flatMap(assertProblem(
        _,
        Status.UnprocessableContent,
        "VALIDATION_FAILED"
      ))
    }
  }
