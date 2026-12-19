package momo.api.http

import cats.effect.IO
import org.http4s.implicits.*
import org.http4s.{Response, Status}
import org.typelevel.ci.CIString

import momo.api.http.HttpAssertions.headerValue
import momo.api.integration.PostgresHttpAppTestFixtures

final class MatchExportHttpSpec extends PostgresHttpAppTestFixtures:
  private val app = ResourceFunFixture(matchHttpAppResource("momo-match-export"))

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
