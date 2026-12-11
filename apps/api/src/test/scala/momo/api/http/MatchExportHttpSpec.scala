package momo.api.http

import java.time.Instant

import cats.effect.IO
import io.circe.Json
import org.http4s.circe.*
import org.http4s.implicits.*
import org.http4s.{Response, Status}
import org.typelevel.ci.CIString

import momo.api.domain.ids.{GameTitleId, MapMasterId, SeasonMasterId}
import momo.api.http.HttpAssertions.{headerValue, jsonField}
import momo.api.integration.PostgresHttpAppTestFixtures
import momo.api.usecases.testing.MatchFixtures

final class MatchExportHttpSpec extends PostgresHttpAppTestFixtures:
  private val app = ResourceFunFixture(seededWiredHttpAppResource(
    "momo-match-export",
    handles =>
      MatchFixtures.seedWorldMasters(
        handles.gameTitles,
        handles.mapMasters,
        handles.seasonMasters,
        GameTitleId.unsafeFromString("title_world"),
        MapMasterId.unsafeFromString("map_east"),
        SeasonMasterId.unsafeFromString("season_2024_spring"),
        Instant.parse("2024-01-01T00:00:00Z"),
      ),
  ))

  app.test("all-match CSV downloads the confirmed players and their saved results") { http =>
    for
      eventId <- createEvent(http)
      _ <- confirmMatch(http, eventId, 1)
      response <- http.run(readGet(uri"/api/exports/matches?format=csv"))
      _ <- assertDownload(response, "momo-results-all.csv", "text/csv", expectedCsv(1))
    yield ()
  }

  app.test("match-scoped TSV downloads only the selected confirmed match") { http =>
    for
      eventId <- createEvent(http)
      _ <- confirmMatch(http, eventId, 1)
      matchId <- confirmMatch(http, eventId, 2)
      target = uri"/api/exports/matches?format=tsv".withQueryParam("matchId", matchId)
      response <- http.run(readGet(target))
      _ <- assertDownload(
        response,
        s"momo-results-match-$matchId.tsv",
        "text/tab-separated-values",
        expectedCsv(2).replace(',', '\t'),
      )
    yield ()
  }

  private def createEvent(http: TestHttpApp): IO[String] = http.run(writePost(
    uri"/api/held-events",
    HttpRequestBodies.Matches.createHeldEvent("2024-01-01T00:00:00Z"),
  )).flatMap { response =>
    assertEquals(response.status, Status.Ok)
    response.as[Json].map(jsonField[String](_, "id"))
  }

  private def confirmMatch(http: TestHttpApp, eventId: String, matchNo: Int): IO[String] =
    val body = HttpRequestBodies.Matches.confirmMatchWithNo(eventId, matchNo)
    http.run(writePost(uri"/api/matches", body)).flatMap { response =>
      assertEquals(response.status, Status.Ok)
      response.as[Json].map(jsonField[String](_, "matchId"))
    }

  private def assertDownload(
      response: Response[IO],
      filename: String,
      mediaType: String,
      expectedBody: String,
  ): IO[Unit] = response.as[String].map { body =>
    assertEquals(response.status, Status.Ok)
    assertEquals(
      headerValue(response, CIString("Content-Disposition")),
      s"""attachment; filename="$filename"""",
    )
    assertEquals(headerValue(response, CIString("Content-Type")).takeWhile(_ != ';'), mediaType)
    assertEquals(body, expectedBody)
  }

  private def expectedCsv(no: Int): String = List(
    "シーズン,シーズンNo.,オーナー,マップ,対戦日,対戦No.,プレー順,プレーヤー名,順位,総資産,収益,目的地,プラス駅,マイナス駅,カード駅,カード売り場,スリの銀次",
    s"Spring,$no,ぽんた,East,2024-01-02,$no,1,ぽんた,1,100,50,1,0,0,0,0,0",
    s"Spring,$no,ぽんた,East,2024-01-02,$no,2,あかねまみ,2,100,50,1,0,0,0,0,0",
    s"Spring,$no,ぽんた,East,2024-01-02,$no,3,おーたか,3,100,50,1,0,0,0,0,0",
    s"Spring,$no,ぽんた,East,2024-01-02,$no,4,いーゆー,4,100,50,1,0,0,0,0,0",
  ).mkString("", "\r\n", "\r\n")
