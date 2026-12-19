package momo.api.http

import java.time.Instant

import io.circe.Json
import org.http4s.circe.*
import org.http4s.implicits.*
import org.http4s.{Status, Uri}

import momo.api.domain.GameTitle
import momo.api.domain.ids.GameTitleId
import momo.api.http.HttpAssertions.{assertProblem, expectOk, expectResponse, jsonField}
import momo.api.integration.PostgresHttpAppTestFixtures

final class SeriesPlayerRadarHttpSpec extends PostgresHttpAppTestFixtures:
  private val title = GameTitleId.unsafeFromString("title-radar-http")
  private val stateUri =
    Uri.unsafeFromString(s"/api/admin/series-analysis/radar?gameTitleId=${title.value}")
  private val operationsUri = uri"/api/admin/series-analysis/radar/operations"
  private val app = ResourceFunFixture(seededWiredHttpAppResource(
    "radar-http",
    runtime =>
      runtime.gameTitles.createWithNextDisplayOrder(GameTitle(
        title,
        "レーダー作品",
        "momotetsu_2",
        1,
        Instant.parse("2026-09-29T00:00:00Z")
      )).map(result => assert(result.isRight))
  ))

  app.test(
    "a lost candidate response is replayed and remains inspectable after leaving the screen"
  ) { http =>
    val command = Json.obj(
      "gameTitleId" -> Json.fromString(title.value),
      "kind" -> Json.fromString("candidate")
    )
    val request = writePost(operationsUri, command, Some("radar-replay"))
    for
      first <- http.expectResponse[Json](request, Status.Accepted)
      repeated <- http.expectResponse[Json](request, Status.Accepted)
      state <- http.expectOk[Json](readGet(stateUri))
      operationId = jsonField[String](first, "operationId")
      observed <- http.expectOk[Json](readGet(uri"/api/admin/series-analysis/radar/operation"
        .withQueryParam("gameTitleId", title.value).withQueryParam("operationId", operationId)))
      candidateId = jsonField[String](first, "candidateId")
      guarded <- http.run(writePost(
        operationsUri,
        command.mapObject(_.add("kind", Json.fromString("withdraw"))
          .add("candidateId", Json.fromString(candidateId))
          .add("originOperationId", Json.fromString(operationId))),
        Some("radar-guarded-withdraw")
      ))
      _ <- assertProblem(guarded, Status.Conflict, "CONFLICT")
      retained <- http.expectOk[Json](readGet(stateUri))
      _ <- http.expectResponse[Json](
        writePost(
          operationsUri,
          command.mapObject(_.add("kind", Json.fromString("withdraw"))
            .add("candidateId", Json.fromString(candidateId))),
          Some("radar-withdraw")
        ),
        Status.Accepted
      )
      after <- http.expectOk[Json](readGet(stateUri))
    yield
      assertEquals(repeated, first)
      assertEquals(observed, first)
      assertEquals(
        state.hcursor.downField("candidate").get[String]("candidateId"),
        Right(candidateId)
      )
      assertEquals(state.hcursor.get[List[Json]]("operations").map(_.size), Right(1))
      assertEquals(state.hcursor.downField("currentBasis").focus, Some(Json.Null))
      assertEquals(retained.hcursor.downField("candidate").get[String]("status"), Right("pending"))
      assertEquals(after.hcursor.downField("candidate").get[String]("status"), Right("withdrawn"))
      assertEquals(after.hcursor.downField("currentBasis").focus, Some(Json.Null))
  }

  app.test("scope resolution is a member read and reports empty separately from invalid identity") {
    http =>
      val base = uri"/api/analytics/series-comparison/v2/scope-status".withQueryParam(
        "gameTitleId",
        title.value
      )
      for
        empty <- http.expectOk[Json](readGet(base, "account_akane_mami"))
        invalid <- http.expectOk[Json](readGet(base.withQueryParam("mapMasterId", "unknown-map")))
      yield
        assertEquals(jsonField[String](empty, "state"), "empty")
        assertEquals(jsonField[String](invalid, "state"), "invalid")
        assertEquals(invalid.hcursor.get[List[String]]("invalidFields"), Right(List("mapMasterId")))
  }
