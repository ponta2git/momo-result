package momo.api.http

import java.io.ByteArrayInputStream
import java.util.zip.ZipInputStream

import cats.effect.{IO, Ref, Resource}
import cats.syntax.all.*
import io.circe.Json
import org.http4s.circe.*
import org.http4s.implicits.*
import org.http4s.{Method, Request, Status, Uri}
import org.typelevel.ci.CIString

import momo.api.MomoCatsEffectSuite
import momo.api.errors.AppError
import momo.api.http.HttpAssertions.{
  assertProblem,
  expectOk,
  headerValue,
  jsonField,
  optionalHeaderValue
}
import momo.api.http.HttpRequestBodies.Matches.confirmMatchWithNo
import momo.api.testing.TestImages

final class HeldEventsAndMatchesSpec extends MomoCatsEffectSuite with HttpAppTestFixtures:
  private val app = ResourceFunFixture(httpAppResource("momo-api-held"))
  private val withMasters = ResourceFunFixture(matchHttpAppResource("momo-api-held-matches"))

  private val pngBytes: Array[Byte] = TestImages.png1x1

  private val preview =
    ResourceFunFixture(Resource.eval(Ref.of[IO, Option[AppError]](None)).flatMap {
      failure =>
        httpAppWithImageFailure("momo-api-preview", failure.getAndSet(None)).tupleRight(failure)
    })

  app.test("POST /api/held-events creates the latest event with an empty recording context") {
    httpApp =>
      val latest = readGet(uri"/api/held-events/lookup/latest")
      for
        empty <- httpApp.expectOk[Json](latest)
        _ = assertEquals(jsonField[Option[String]](empty, "latestHeldEventId"), None)
        id <- createEvent(httpApp)
        latestBody <- httpApp.expectOk[Json](latest)
        _ = assertEquals(jsonField[String](latestBody, "latestHeldEventId"), id)
        context <- httpApp.expectOk[Json](readGet(uri"/api/held-events" / id / "record-context"))
        _ = assertEquals(jsonField[String](jsonField[Json](context, "event"), "id"), id)
        _ = assertEquals(jsonField[Option[Json]](context, "previousMatch"), None)
        listBody <- httpApp.expectOk[Json](readGet(uri"/api/held-events"))
        items = jsonField[List[Json]](listBody, "items")
      yield items match
        case item :: Nil =>
          assertEquals(jsonField[String](item, "id"), id)
          assertEquals(jsonField[Int](item, "draftCount"), 0)
          assertEquals(jsonField[Int](item, "nextMatchNo"), 1)
          assertEquals(jsonField[List[Json]](item, "scopes"), Nil)
        case other => fail(s"expected exactly 1 held event, got ${other.size}")
  }

  withMasters.test(
    "GET /api/held-events/:id orders matches and uses the latest draft number for the next recording"
  ) {
    httpApp =>
      for
        heldEventId <- createEvent(httpApp)
        later <- confirmMatch(httpApp, heldEventId, 3)
        earlier <- confirmMatch(httpApp, heldEventId, 1)
        savedDraft <- httpApp.expectOk[Json](writePost(
          uri"/api/match-drafts",
          HttpRequestBodies.Matches.matchDraftForHeldEvent(heldEventId, matchNo = 5),
        ))
        draftId = jsonField[String](savedDraft, "matchDraftId")
        event = uri"/api/held-events" / heldEventId
        body <- httpApp.expectOk[Json](readGet(event))
        listBody <- httpApp.expectOk[Json](readGet(uri"/api/held-events"))
        statuses <- httpApp.expectOk[Json](readGet(event / "draft-statuses"))
      yield
        val scopes = jsonField[List[Json]](jsonField[List[Json]](listBody, "items").head, "scopes")
        val matches = jsonField[List[Json]](body, "matches")
        val drafts = jsonField[List[Json]](body, "drafts")
        assertEquals(
          statuses,
          Json.arr(Json.obj(
            "matchDraftId" -> Json.fromString(draftId),
            "status" -> Json.fromString("draft_ready")
          )),
        )
        assertEquals(scopes.map(jsonField[String](_, "gameTitleName")), List("World"))
        assertEquals(scopes.map(jsonField[String](_, "seasonName")), List("Spring"))
        assertEquals(jsonField[Int](body, "matchCount"), 2)
        assertEquals(jsonField[Int](body, "draftCount"), 1)
        assertEquals(jsonField[Int](body, "nextMatchNo"), 6)
        assertEquals(matches.map(jsonField[String](_, "matchId")), List(earlier, later))
        assertEquals(matches.map(jsonField[Int](_, "matchNoInEvent")), List(1, 3))
        assertEquals(jsonField[List[Json]](matches.head, "players").size, 4)
        assertEquals(drafts.map(jsonField[String](_, "matchDraftId")), List(draftId))
        assertEquals(drafts.map(jsonField[Int](_, "matchNoInEvent")), List(5))
        assertEquals(drafts.map(jsonField[String](_, "status")), List("draft_ready"))
  }

  app.test("GET /api/held-events/:id returns 404 for a missing event") { httpApp =>
    List(
      uri"/api/held-events/missing-held-event",
      uri"/api/held-events/missing-held-event/draft-statuses",
      uri"/api/held-events/missing-held-event/record-context",
    ).traverse_(path =>
      httpApp.run(readGet(path)).flatMap(res =>
        assertProblem(res, Status.NotFound, "NOT_FOUND")
      )
    )
  }

  app.test("draft status checks require the same authenticated read access as the event") { httpApp =>
    httpApp.run(Request[IO](
      Method.GET,
      uri"/api/held-events/missing-held-event/draft-statuses"
    )).flatMap(res =>
      assertProblem(res, Status.Unauthorized, "UNAUTHORIZED")
    )
  }

  withMasters.test("detail navigation exposes live adjacent identities across held events") {
    httpApp =>
      val laterHeldAt = "2024-01-03T00:00:00Z"
      val firstPlayedAt = "2024-01-02T00:00:00.000001Z"
      val nextPlayedAt = "2024-01-02T00:00:00.000002Z"
      def play(eventId: String, number: Int, playedAt: String) =
        httpApp.expectOk[Json](writePost(
          uri"/api/matches",
          confirmMatchWithNo(eventId, number).deepMerge(Json.obj("playedAt" ->
            Json.fromString(playedAt))),
        )).map(jsonField[String](_, "matchId"))
      def detail(id: String) = httpApp.expectOk[Json](readGet(uri"/api/matches" / id))

      for
        firstEvent <- createEvent(httpApp)
        nextEvent <- createEvent(httpApp, laterHeldAt)
        firstMatch <- play(firstEvent, 4, firstPlayedAt)
        single <- detail(firstMatch)
        nextMatch <- play(nextEvent, 1, nextPlayedAt)
        firstDetail <- detail(firstMatch)
        nextDetail <- detail(nextMatch)
        event <- httpApp.expectOk[Json](readGet(uri"/api/held-events" / firstEvent))
      yield
        val singleNavigation = jsonField[Json](single, "navigation")
        assertEquals(jsonField[Option[Json]](singleNavigation, "previous"), None)
        assertEquals(jsonField[Option[Json]](singleNavigation, "next"), None)
        val firstNavigation = jsonField[Json](firstDetail, "navigation")
        val nextNavigation = jsonField[Json](nextDetail, "navigation")
        assertEquals(jsonField[Option[Json]](firstNavigation, "previous"), None)
        assertEquals(
          jsonField[Json](firstNavigation, "next"),
          Json.obj(
            "matchId" -> Json.fromString(nextMatch),
            "heldEventId" -> Json.fromString(nextEvent),
            "playedAt" -> Json.fromString(nextPlayedAt),
            "heldAt" -> Json.fromString(laterHeldAt),
            "matchNoInEvent" -> Json.fromInt(1),
            "publicId" -> Json.Null,
            "heldEventPublicId" -> Json.Null,
          )
        )
        assertEquals(
          jsonField[String](jsonField[Json](nextNavigation, "previous"), "matchId"),
          firstMatch
        )
        assertEquals(jsonField[Option[Json]](nextNavigation, "next"), None)
        val eventNavigation = jsonField[Json](event, "navigation")
        assertEquals(jsonField[Option[Json]](eventNavigation, "previous"), None)
        assertEquals(
          jsonField[Json](eventNavigation, "next"),
          Json.obj(
            "id" -> Json.fromString(nextEvent),
            "heldAt" -> Json.fromString(laterHeldAt),
            "publicId" -> Json.Null,
          )
        )
  }

  app.test("POST /api/held-events with invalid heldAt returns 422") { httpApp =>
    val req =
      writePost(uri"/api/held-events", HttpRequestBodies.Matches.createHeldEvent("not-an-instant"))
    httpApp.run(req).flatMap { res =>
      assertProblem(res, Status.UnprocessableContent, "VALIDATION_FAILED")
    }
  }

  app.test("GET /api/held-events rejects out-of-range limit") { httpApp =>
    val req = readGet(uri"/api/held-events?limit=101")
    httpApp.run(req)
      .flatMap(res => assertProblem(res, Status.UnprocessableContent, "VALIDATION_FAILED"))
  }

  withMasters.test(
    "GET /api/held-events paginates newest first and projects player and note matches"
  ) {
    httpApp =>
      val swapped = List(
        HttpRequestBodies.Matches.player("member_ponta", 1, 2),
        HttpRequestBodies.Matches.player("member_akane_mami", 2, 1),
        HttpRequestBodies.Matches.player("member_otaka", 3, 3),
        HttpRequestBodies.Matches.player("member_eu", 4, 4),
      )
      def note(body: Json, text: String) = body
        .deepMerge(Json.obj("noteBody" -> Json.fromString(text)))
      def results(item: Json) = jsonField[List[Json]](item, "playerResults").map(result =>
        (
          jsonField[String](result, "memberId"),
          jsonField[Double](result, "averageRank"),
          jsonField[List[Int]](result, "rankCounts"),
        )
      )
      for
        older <- createEvent(httpApp, "2024-01-01T00:00:00Z")
        latest <- createEvent(httpApp, "2024-01-02T00:00:00Z")
        first <- httpApp.expectOk[Json](writePost(
          uri"/api/matches",
          note(confirmMatchWithNo(older, 1), "キングボンビー出現")
        ))
        _ <- httpApp.expectOk[Json](writePost(
          uri"/api/matches",
          note(HttpRequestBodies.Matches.confirmMatchWithPlayers(older, 2, swapped), "またキングボンビー"),
        ))
        firstPage <- httpApp.expectOk[Json](readGet(uri"/api/held-events?page=1&pageSize=1"))
        secondPage <- httpApp.expectOk[Json](readGet(uri"/api/held-events?page=2&pageSize=1"))
        searched <- httpApp.expectOk[Json](readGet(
          uri"/api/held-events".withQueryParam("q", " キングボンビー ").withQueryParam("sort", "held_asc")
        ))
      yield
        val firstMatchId = jsonField[String](first, "matchId")
        val pagination = jsonField[Json](firstPage, "pagination")
        assertEquals(jsonField[Int](pagination, "page"), 1)
        assertEquals(jsonField[Int](pagination, "pageSize"), 1)
        assertEquals(jsonField[Int](pagination, "totalItems"), 2)
        assertEquals(jsonField[Boolean](pagination, "hasNextPage"), true)
        val items = jsonField[List[Json]](firstPage, "items") ++
          jsonField[List[Json]](secondPage, "items")
        assertEquals(jsonField[String](secondPage, "latestHeldEventId"), latest)
        assertEquals(items.map(jsonField[String](_, "id")), List(latest, older))
        assertEquals(results(items.head), Nil)
        assertEquals(
          results(items(1)),
          List(
            ("member_akane_mami", 1.5, List(1, 1, 0, 0)),
            ("member_eu", 4.0, List(0, 0, 0, 2)),
            ("member_otaka", 3.0, List(0, 0, 2, 0)),
            ("member_ponta", 1.5, List(1, 1, 0, 0)),
          ),
        )
        assert(items.forall(jsonField[Option[Json]](_, "noteMatch").isEmpty))
        val hits = jsonField[List[Json]](searched, "items")
        assertEquals(jsonField[String](searched, "latestHeldEventId"), latest)
        assertEquals(hits.map(jsonField[String](_, "id")), List(older))
        val noteMatch = jsonField[Json](hits.head, "noteMatch")
        assertEquals(jsonField[String](noteMatch, "matchId"), firstMatchId)
        assertEquals(jsonField[Int](noteMatch, "matchNoInEvent"), 1)
        assertEquals(jsonField[String](noteMatch, "noteBody"), "キングボンビー出現")
        assertEquals(jsonField[Int](noteMatch, "otherMatchCount"), 1)
  }

  app.test("held-event search reports the missing metric value in its HTTP problem") { httpApp =>
    httpApp.run(readGet(uri"/api/held-events?metric=rank1_count")).flatMap(
      assertProblem(_, Status.UnprocessableContent, "VALIDATION_FAILED")
    )
  }

  app.test("DELETE /api/held-events/:id deletes an empty held event") { httpApp =>
    for
      id <- createEvent(httpApp)
      body <- httpApp.expectOk[Json](writeDelete(uri"/api/held-events" / id))
      listBody <- httpApp.expectOk[Json](readGet(uri"/api/held-events"))
    yield
      assertEquals(jsonField[String](body, "heldEventId"), id)
      assertEquals(jsonField[Boolean](body, "deleted"), true)
      assertEquals(jsonField[List[Json]](listBody, "items"), Nil)
  }

  withMasters.test("DELETE /api/held-events/:id keeps an event with a confirmed match") { httpApp =>
    for
      id <- createEvent(httpApp)
      matchId <- confirmMatch(httpApp, id, 1)
      event = uri"/api/held-events" / id
      res <- httpApp.run(writeDelete(event))
      _ <- assertProblem(res, Status.Conflict, "CONFLICT")
      retained <- httpApp.expectOk[Json](readGet(event))
    yield assertEquals(
      jsonField[List[Json]](retained, "matches").map(jsonField[String](_, "matchId")),
      List(matchId)
    )
  }

  app.test("DELETE /api/held-events/:id keeps an event with an active draft") { httpApp =>
    for
      id <- createEvent(httpApp)
      draft <- httpApp.expectOk[Json](writePost(
        uri"/api/match-drafts",
        HttpRequestBodies.Matches.matchDraftForHeldEvent(id)
      ))
      event = uri"/api/held-events" / id
      res <- httpApp.run(writeDelete(event))
      _ <- assertProblem(res, Status.Conflict, "CONFLICT")
      retained <- httpApp.expectOk[Json](readGet(event))
    yield assertEquals(
      jsonField[List[Json]](retained, "drafts").map(jsonField[String](_, "matchDraftId")),
      List(jsonField[String](draft, "matchDraftId"))
    )
  }

  app.test("POST /api/match-drafts rejects terminal initial statuses") { httpApp =>
    val req = writePost(uri"/api/match-drafts", Json.obj("status" -> Json.fromString("cancelled")))
    httpApp.run(req).flatMap { res =>
      assertProblem(res, Status.UnprocessableContent, "VALIDATION_FAILED")
    }
  }

  app
    .test("PATCH /api/match-drafts/:draftId rejects unknown status at the HTTP boundary") { httpApp =>
      for
        draftId <- createMatchDraft(httpApp)
        req = writePatch(
          Uri.unsafeFromString(s"/api/match-drafts/$draftId"),
          Json.obj("status" -> Json.fromString("not_a_status")),
        )
        res <- httpApp.run(req)
        _ <- assertProblem(res, Status.UnprocessableContent, "VALIDATION_FAILED")
      yield ()
    }

  private def checkDraftOwnership(
      http: TestHttpApp,
      expectedStatus: String,
  )(mutate: (Uri, String) => Request[IO])(using munit.Location): IO[Uri] =
    val owner = "account_eu"
    val drafts = uri"/api/match-drafts"
    for
      created <-
        http.expectOk[Json](writePost(drafts, HttpRequestBodies.Matches.emptyMatchDraft, owner))
      id = jsonField[String](created, "matchDraftId")
      path = drafts / id
      _ <- List(DefaultAccountId, "account_otaka").traverse_ { other =>
        http.run(mutate(path, other)).flatMap(assertProblem(_, Status.Forbidden, "FORBIDDEN"))
      }
      unchanged <- http.expectOk[Json](readGet(path, "account_otaka"))
      _ = assertEquals(jsonField[String](unchanged, "matchDraftId"), id)
      _ = assertEquals(jsonField[String](unchanged, "status"), "draft_ready")
      owned <- http.expectOk[Json](mutate(path, owner))
    yield
      assertEquals(jsonField[String](owned, "matchDraftId"), id)
      assertEquals(jsonField[String](owned, "status"), expectedStatus)
      path

  app.test("drafts are readable across accounts but only the creator can update them") { http =>
    checkDraftOwnership(http, "needs_review") { (path, account) =>
      writePatch(path, Json.obj("status" -> Json.fromString("needs_review")), account)
    }.flatMap(path => http.expectOk[Json](readGet(path))).map { updated =>
      assertEquals(jsonField[String](updated, "status"), "needs_review")
    }
  }

  app.test("only the creator can cancel a draft and cancellation removes the draft") { http =>
    checkDraftOwnership(
      http,
      "cancelled"
    )((path, account) => writeRequest(Method.POST, path / "cancel", account)).flatMap(path =>
      http.run(readGet(path))
    ).flatMap(assertProblem(_, Status.NotFound, "NOT_FOUND"))
  }

  app.test("GET /api/ocr-drafts bulk rejects empty ids") { httpApp =>
    httpApp.run(readGet(uri"/api/ocr-drafts?ids="))
      .flatMap(res => assertProblem(res, Status.UnprocessableContent, "VALIDATION_FAILED"))
  }

  List(
    "missing" -> Json.obj(),
    "null" -> Json.obj("submissionId" -> Json.Null),
    "empty" -> Json.obj("submissionId" -> Json.fromString("")),
    "blank" -> Json.obj("submissionId" -> Json.fromString(" ")),
  ).foreach { (name, submissionField) =>
    app.test(s"POST /api/ocr-jobs rejects $name submissionId at the HTTP boundary") { httpApp =>
      val body = Json.obj(
        "imageId" -> Json.fromString("missing-image"),
        "requestedScreenType" -> Json.fromString("total_assets"),
      ).deepMerge(submissionField)
      httpApp.run(writePost(uri"/api/ocr-jobs", body)).flatMap { response =>
        if name == "missing" || name == "null" then
          response.as[String].map { message =>
            assertEquals(response.status, Status.BadRequest)
            assert(message.contains("submissionId"))
          }
        else
          assertProblem(response, Status.UnprocessableContent, "VALIDATION_FAILED")
      }
    }
  }

  app.test("GET /api/matches rejects unknown filters and invalid search combinations") { httpApp =>
    List(
      uri"/api/matches?status=unknown",
      uri"/api/matches?kind=unknown",
      uri"/api/matches?kind=match_draft&q=memo",
      uri"/api/matches?kind=match&from=2026-05-02&to=2026-05-01",
      uri"/api/matches?pageSize=-1",
    ).traverse_ { path =>
      httpApp.run(readGet(path)).flatMap(assertProblem(
        _,
        Status.UnprocessableContent,
        "VALIDATION_FAILED"
      ))
    }
  }

  app.test("GET /api/ocr-drafts bulk returns 404 when a draft is missing") { httpApp =>
    httpApp.run(readGet(uri"/api/ocr-drafts?ids=missing"))
      .flatMap(res => assertProblem(res, Status.NotFound, "NOT_FOUND"))
  }

  app.test("GET /api/matches rejects malformed cursors with 400") { httpApp =>
    val req = readGet(uri"/api/matches?cursor=%25%25%25")
    httpApp.run(req)
      .flatMap(res => assertProblem(res, Status.BadRequest, "BAD_REQUEST"))
  }

  withMasters.test("GET /api/matches round-trips scoped cursors and rejects a changed sort") {
    http =>
      val page = uri"/api/matches?pageSize=1&sort=match_no_asc"
      def ids(body: Json) =
        jsonField[List[Json]](body, "items").map(jsonField[String](_, "matchId"))
      for
        event <- createEvent(http)
        second <- confirmMatch(http, event, 2)
        first <- confirmMatch(http, event, 1)
        firstPage <- http.expectOk[Json](readGet(page))
        _ = assertEquals(ids(firstPage), List(first))
        cursor = jsonField[String](jsonField[Json](firstPage, "pagination"), "nextCursor")
        nextPage <- http.expectOk[Json](readGet(page.withQueryParam("cursor", cursor)))
        pagination = jsonField[Json](nextPage, "pagination")
        previous = jsonField[String](pagination, "previousCursor")
        returned <- http.expectOk[Json](readGet(page.withQueryParam("cursor", previous)))
        mismatch <- http.run(readGet(
          uri"/api/matches?pageSize=1&sort=updated_desc".withQueryParam("cursor", cursor)
        ))
        _ <- assertProblem(mismatch, Status.BadRequest, "BAD_REQUEST")
      yield
        assertEquals(ids(nextPage), List(second))
        assertEquals(ids(returned), List(first))
        assertEquals(jsonField[Int](pagination, "page"), 2)
        assertEquals(jsonField[Int](pagination, "pageSize"), 1)
        assertEquals(jsonField[Int](pagination, "totalItems"), 2)
        assertEquals(jsonField[Boolean](pagination, "hasPreviousPage"), true)
        assert(jsonField[Option[String]](pagination, "lastCursor").nonEmpty)
  }

  app.test("GET /api/matches/summary returns aggregate draft counts") { httpApp =>
    for
      _ <- createMatchDraft(httpApp)
      body <- httpApp.expectOk[Json](readGet(uri"/api/matches/summary"))
    yield
      assertEquals(jsonField[Int](body, "incompleteCount"), 1)
      assertEquals(jsonField[Int](body, "ocrRunningCount"), 0)
      assertEquals(jsonField[Int](body, "preConfirmCount"), 1)
      assertEquals(jsonField[Int](body, "needsReviewCount"), 0)
  }

  private def zipEntries(bytes: Array[Byte]): List[(String, Vector[Byte])] =
    scala.util.Using.resource(ZipInputStream(ByteArrayInputStream(bytes))) { zip =>
      Iterator.continually(Option(zip.getNextEntry)).takeWhile(_.isDefined).flatten
        .map(entry => entry.getName -> zip.readAllBytes().toVector).toList
    }

  withMasters.test(
    "a stale edit cannot overwrite a shared note or leak its body in a mutation response"
  ) { http =>
    def update(path: Uri, account: String, text: String, key: String) =
      writeRequest(Method.PUT, path / "note", account, Some(key)).withEntity(Json.obj(
        "body" -> Json.fromString(text),
        "expectedVersion" -> Json.fromString("1"),
      ))

    for
      eventId <- createEvent(http)
      created <- http.expectOk[Json](writePost(
        uri"/api/matches",
        confirmMatchWithNo(eventId, 1).deepMerge(Json.obj("noteBody" ->
          Json.fromString("最初の共有メモ"))),
      ))
      matchId = jsonField[String](created, "matchId")
      path = uri"/api/matches" / matchId
      detail <- http.expectOk[Json](readGet(path, "account_eu"))
      note = jsonField[Json](detail, "note")
      _ = assertEquals(jsonField[String](note, "body"), "最初の共有メモ")
      _ = assertEquals(jsonField[String](note, "version"), "1")
      saved <- http.expectOk[Json](update(path, "account_eu", "更新した共有メモ", "match-note-update-1"))
      _ = assertEquals(
        saved,
        Json.obj("matchId" -> Json.fromString(matchId), "version" -> Json.fromString("2"))
      )
      stale <- http.run(update(path, DefaultAccountId, "古い版からの上書き", "match-note-update-stale"))
      _ <- assertProblem(stale, Status.Conflict, "MATCH_NOTE_VERSION_CONFLICT")
      after <- http.expectOk[Json](readGet(path))
      list <- http.expectOk[Json](readGet(uri"/api/matches"))
      held <- http.expectOk[Json](readGet(uri"/api/held-events" / eventId))
    yield
      val retained = jsonField[Json](after, "note")
      assertEquals(jsonField[String](retained, "body"), "更新した共有メモ")
      assertEquals(jsonField[String](retained, "version"), "2")
      assertEquals(
        jsonField[List[Json]](list, "items").map(jsonField[Boolean](_, "hasNote")),
        List(true)
      )
      assertEquals(
        jsonField[List[Json]](held, "matches").map(jsonField[String](_, "noteBody")),
        List("更新した共有メモ")
      )
  }

  withMasters.test("manual match recording and display work with OCR disabled") { http =>
    for
      health <- http.expectOk[Json](Request[IO](Method.GET, uri"/healthz/details"))
      _ = assertEquals(jsonField[String](health, "ocrAdmission"), "disabled")
      eventId <- createEvent(http)
      created <- http.expectOk[Json](writePost(uri"/api/matches", confirmMatchWithNo(eventId, 1)))
      list <- http.expectOk[Json](readGet(uri"/api/matches"))
    yield
      assertEquals(jsonField[String](created, "heldEventId"), eventId)
      assertEquals(jsonField[Int](created, "matchNoInEvent"), 1)
      assertEquals(
        jsonField[List[Json]](list, "items").map(jsonField[String](_, "matchId")),
        List(jsonField[String](created, "matchId")),
      )
  }

  withMasters.test("DELETE /api/matches/:id deletes its confirmed draft") { http =>
    for
      eventId <- createEvent(http)
      draftId <- createMatchDraft(http)
      created <- http.expectOk[Json](writePost(
        uri"/api/matches",
        confirmMatchWithNo(eventId, 1).deepMerge(Json.obj("matchDraftId" ->
          Json.fromString(draftId))),
      ))
      matchPath = uri"/api/matches" / jsonField[String](created, "matchId")
      _ <- http.expectOk[Json](writeDelete(matchPath))
      _ <- http.run(readGet(matchPath)).flatMap(assertProblem(_, Status.NotFound, "NOT_FOUND"))
      draft <- http.run(readGet(uri"/api/match-drafts" / draftId))
      _ <- assertProblem(draft, Status.NotFound, "NOT_FOUND")
    yield ()
  }

  preview.test(
    "GET /api/match-drafts/:draftId/source-images/:kind returns verified bytes or a typed storage error"
  ) { (httpApp, nextFailure) =>
    for
      matchDraftId <- createMatchDraft(httpApp)
      imageId <- uploadOcrPng(httpApp, matchDraftId)
      submissionId <- admitOcrSubmission(httpApp, matchDraftId)
      createJobRes <- httpApp.run(writePost(
        uri"/api/ocr-jobs",
        HttpRequestBodies.Matches.createOcrJob(imageId, "total_assets", submissionId),
      ))
      _ = assertEquals(createJobRes.status, Status.Ok)
      _ <- createJobRes.as[Json]
      sourceImageListRes <- httpApp.run(readGet(
        Uri.unsafeFromString(s"/api/match-drafts/$matchDraftId/source-images"),
        accountId = "account_eu",
      ))
      sourceImageListBody <- sourceImageListRes.as[Json]
      items = jsonField[List[Json]](sourceImageListBody, "items")
      descriptorUrl = jsonField[String](items.head, "imageUrl")
      pinnedImageRes <- httpApp.run(readGet(Uri.unsafeFromString(descriptorUrl)))
      pinnedBody <- pinnedImageRes.as[Array[Byte]]
      mismatchRes <- httpApp.run(readGet(Uri.unsafeFromString(
        s"/api/match-drafts/$matchDraftId/source-images/total_assets?imageId=other-image"
      )))
      _ <- assertProblem(mismatchRes, Status.Conflict, "CONFLICT")
      invalidRes <- httpApp.run(readGet(Uri.unsafeFromString(
        s"/api/match-drafts/$matchDraftId/source-images/total_assets?imageId=%20"
      )))
      _ <-
        assertProblem(invalidRes, Status.UnprocessableContent, "VALIDATION_FAILED")
      unconsumed = AppError.ServiceUnavailable("HEAD must not read storage")
      _ <- nextFailure.set(Some(unconsumed))
      head <- httpApp.run(readRequest(Method.HEAD, Uri.unsafeFromString(descriptorUrl)))
      headBody <- head.body.compile.toVector
      remaining <- nextFailure.getAndSet(None)
      _ = assertEquals(head.status, Status.MethodNotAllowed)
      _ = assertEquals(headBody, Vector.empty[Byte])
      _ = assertEquals(remaining.map(_.code), Some(unconsumed.code))
      _ <- List(
        AppError.NotFound("source image", imageId) -> Status.NotFound,
        AppError.DependencyFailed("stored checksum mismatch") -> Status.ServiceUnavailable,
        AppError.ServiceUnavailable("storage unavailable") -> Status.ServiceUnavailable,
      ).traverse_ { case (error, status) =>
        nextFailure.set(Some(error)) *>
          httpApp.run(readGet(Uri.unsafeFromString(descriptorUrl))).flatMap(response =>
            assertProblem(response, status, error.code)
          )
      }
      sourceImageRes <- httpApp.run(readGet(
        Uri.unsafeFromString(s"/api/match-drafts/$matchDraftId/source-images/total_assets"),
        accountId = "account_eu",
      ))
      body <- sourceImageRes.as[Array[Byte]]
    yield
      assertEquals(sourceImageListRes.status, Status.Ok)
      assertEquals(items.map(item => jsonField[String](item, "kind")), List("total_assets"))
      assertEquals(
        descriptorUrl,
        s"/api/match-drafts/$matchDraftId/source-images/total_assets?imageId=$imageId"
      )
      assertEquals(pinnedImageRes.status, Status.Ok)
      assertEquals(pinnedBody.toVector, pngBytes.toVector)
      assertEquals(sourceImageRes.status, Status.Ok)
      assertEquals(
        optionalHeaderValue(sourceImageRes, CIString("Content-Type")),
        Some("image/png")
      )
      assertEquals(body.toVector, pngBytes.toVector)
  }

  app.test("GET /api/match-drafts/:draftId/source-images.zip downloads source images as zip") {
    httpApp =>
      val images = List(
        "total_assets" -> TestImages.blackPixelPng,
        "revenue" -> TestImages.whitePixelPng,
        "incident_log" -> TestImages.png1x1,
      )
      val filenames = List("01-total-assets.png", "02-revenue.png", "03-incident-log.png")
      val expectedEntries = filenames.zip(images.map(_._2.toVector))
      for
        matchDraftId <- createMatchDraft(httpApp)
        submissionId <- admitOcrSubmission(httpApp, matchDraftId, images)
        uploaded <- images.traverse { (screen, bytes) =>
          for
            imageId <- uploadOcrPng(httpApp, matchDraftId, screen, bytes)
            _ <- httpApp.expectOk[Json](writePost(
              uri"/api/ocr-jobs",
              HttpRequestBodies.Matches.createOcrJob(imageId, screen, submissionId),
            ))
          yield screen -> imageId
        }
        review <- httpApp.expectOk[Json](readGet(uri"/api/match-drafts" / matchDraftId / "review"))
        sources = jsonField[List[Json]](review, "sourceImages")
        revision = jsonField[String](sources.head, "createdAt")
        archive = uri"/api/match-drafts" / matchDraftId / "source-images.zip"
        pinnedBody <-
          httpApp.expectOk[Array[Byte]](readGet(archive.withQueryParam("updatedAt", revision)))
        staleRes <-
          httpApp.run(readGet(archive.withQueryParam("updatedAt", "2000-01-01T00:00:00Z")))
        _ <- assertProblem(staleRes, Status.Conflict, "CONFLICT")
        invalidRes <- httpApp.run(readGet(archive.withQueryParam("updatedAt", "invalid")))
        _ <- assertProblem(invalidRes, Status.UnprocessableContent, "VALIDATION_FAILED")
        archiveRes <- httpApp.run(readGet(archive, accountId = "account_eu"))
        body <- archiveRes.as[Array[Byte]]
      yield
        assertEquals(zipEntries(pinnedBody), expectedEntries)
        assertEquals(zipEntries(body), expectedEntries)
        assertEquals(
          sources.map(jsonField[String](_, "imageUrl")),
          uploaded.map { (screen, imageId) =>
            s"/api/match-drafts/$matchDraftId/source-images/$screen?imageId=$imageId"
          },
        )
        assertEquals(archiveRes.status, Status.Ok)
        assertEquals(headerValue(archiveRes, CIString("Content-Type")), "application/zip")
        assertEquals(headerValue(archiveRes, CIString("Cache-Control")), "private, no-store")
        assertEquals(headerValue(archiveRes, CIString("X-Content-Type-Options")), "nosniff")
        val disposition = headerValue(archiveRes, CIString("Content-Disposition"))
        assert(disposition.startsWith("attachment; filename=\"momo-ocr-images-"))
        assert(disposition.endsWith(".zip\""))
        assert(!disposition.contains(matchDraftId))
  }

  app.test("GET /api/match-drafts/:draftId/source-images/:kind rejects unknown kind") { httpApp =>
    for
      matchDraftId <- createMatchDraft(httpApp)
      sourceImageRes <- httpApp.run(readGet(
        Uri.unsafeFromString(s"/api/match-drafts/$matchDraftId/source-images/unknown")
      ))
      _ <- assertProblem(sourceImageRes, Status.UnprocessableContent, "VALIDATION_FAILED")
    yield ()
  }

  withMasters.test("POST /api/matches rejects duplicate ranks without recording a match") { httpApp =>
    for
      id <- createEvent(httpApp)
      body = HttpRequestBodies.Matches.confirmMatchWithPlayers(
        id,
        1,
        players = List(
          HttpRequestBodies.Matches.player("member_ponta", 1, 1),
          HttpRequestBodies.Matches.player("member_akane_mami", 2, 1),
          HttpRequestBodies.Matches.player("member_otaka", 3, 3),
          HttpRequestBodies.Matches.player("member_eu", 4, 4),
        ),
      )
      res <- httpApp.run(writePost(uri"/api/matches", body))
      _ <- assertProblem(res, Status.UnprocessableContent, "VALIDATION_FAILED")
      list <- httpApp.expectOk[Json](readGet(uri"/api/matches"))
    yield assertEquals(jsonField[List[Json]](list, "items"), Nil)
  }

  app.test("GET /api/exports/matches rejects an unknown format") { httpApp =>
    val invalidFormat = readGet(uri"/api/exports/matches?format=x")
    httpApp.run(invalidFormat).flatMap { res =>
      assertProblem(res, Status.UnprocessableContent, "VALIDATION_FAILED")
    }
  }

  app.test("GET /api/exports/matches rejects invalid scopes at the HTTP boundary") { httpApp =>
    for
      multiScope <- httpApp.run(readGet(
        uri"/api/exports/matches?format=csv&seasonMasterId=season_1&heldEventId=held_1"
      ))
      _ <- assertProblem(multiScope, Status.UnprocessableContent, "VALIDATION_FAILED")
    yield ()
  }
