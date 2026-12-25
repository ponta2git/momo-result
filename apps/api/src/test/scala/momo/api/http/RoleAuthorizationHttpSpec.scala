package momo.api.http

import java.time.Instant

import cats.syntax.all.*
import io.circe.Json
import org.http4s.circe.*
import org.http4s.implicits.*
import org.http4s.{Method, Status, Uri}

import momo.api.domain.ids.{AccountId, GameTitleId, UserId}
import momo.api.domain.{AccountRole, GameTitle}
import momo.api.http.HttpAssertions.{assertProblem, expectOk, expectResponse, jsonField}
import momo.api.integration.PostgresHttpAppTestFixtures
import momo.api.repositories.CreateLoginAccountData

final class RoleAuthorizationHttpSpec extends PostgresHttpAppTestFixtures:
  private val operator = "account_operator"
  private val otherOperator = "account_other_operator"
  private val managingAdmin = "account_managing_admin"
  private val user = "account_akane_mami"
  private val title = "title_role_authorization"
  private val overviewUri = uri"/api/admin/series-analysis/overview"
  private val titleRecalculationUri = uri"/api/admin/series-analysis/recalculations"
  private val allRecalculationUri = uri"/api/admin/series-analysis/recalculations/all"
  private val operationsUri = uri"/api/admin/series-analysis/radar/operations"
  private val radarStateUri = Uri.unsafeFromString(
    s"/api/admin/series-analysis/radar?gameTitleId=$title"
  )
  private val titleBody = Json.obj("gameTitleId" -> Json.fromString(title))
  private val allBody = Json.obj("confirmation" -> Json.fromString("all_titles"))
  private val candidateBody = titleBody.mapObject(_.add("kind", Json.fromString("candidate")))

  private val app = ResourceFunFixture(seededWiredHttpAppResource(
    "momo-api-role-authorization",
    runtime =>
      val now = Instant.parse("2026-10-12T00:00:00Z")
      List(
        (operator, "123456789012345671", AccountRole.Operator),
        (otherOperator, "123456789012345672", AccountRole.Operator),
        (managingAdmin, "123456789012345673", AccountRole.Admin),
      ).traverse_ { case (id, discordId, role) =>
        runtime.loginAccounts.create(CreateLoginAccountData(
          AccountId.unsafeFromString(id),
          UserId.unsafeFromString(discordId),
          id,
          None,
          true,
          role,
          now,
          now,
        )).map(result => assert(result.isRight))
      } *> runtime.gameTitles.createWithNextDisplayOrder(GameTitle(
        GameTitleId.unsafeFromString(title),
        "Role authorization",
        "momotetsu_2",
        1,
        now,
      )).map(result => assert(result.isRight)),
  ))

  app.test("operators can maintain map and season masters while users cannot mutate them") { http =>
    List("map-masters", "season-masters").traverse_ { resource =>
      val id = if resource == "map-masters" then "map_role" else "season_role"
      val collection = Uri.unsafeFromString(s"/api/$resource")
      val item = Uri.unsafeFromString(s"/api/$resource/$id")
      val create = Json.obj(
        "id" -> Json.fromString(id),
        "gameTitleId" -> Json.fromString(title),
        "name" -> Json.fromString("Original"),
      )
      val update = Json.obj("name" -> Json.fromString("Updated"))
      def identities(body: Json) =
        jsonField[List[Json]](body, "items").map(item =>
          jsonField[String](item, "id") -> jsonField[String](item, "name")
        )
      for
        deniedCreate <- http.run(writePost(collection, create, user))
        _ <- assertProblem(deniedCreate, Status.Forbidden, "FORBIDDEN")
        created <- http.expectOk[Json](writePost(collection, create, operator))
        deniedUpdate <- http.run(writePatch(item, update, user))
        _ <- assertProblem(deniedUpdate, Status.Forbidden, "FORBIDDEN")
        unchanged <- http.expectOk[Json](readGet(collection, user))
        _ = assertEquals(identities(unchanged), List(id -> "Original"))
        updatedBody <- http.expectOk[Json](writePatch(item, update, operator))
        deniedDelete <- http.run(writeDelete(item, user))
        _ <- assertProblem(deniedDelete, Status.Forbidden, "FORBIDDEN")
        listed <- http.expectOk[Json](readGet(collection, user))
        _ <- http.expectOk[Json](writeDelete(item, operator))
        after <- http.expectOk[Json](readGet(collection, user))
      yield
        assertEquals(jsonField[String](created, "id"), id)
        assertEquals(jsonField[String](created, "name"), "Original")
        assertEquals(jsonField[String](updatedBody, "name"), "Updated")
        assertEquals(identities(listed), List(id -> "Updated"))
        assertEquals(jsonField[List[Json]](after, "items"), Nil)
    }
  }

  app.test(
    "operators cannot mutate titles, aliases, accounts, global notifications, or all titles"
  ) { http =>
    val titleForm = Json.obj(
      "id" -> Json.fromString("title_denied"),
      "name" -> Json.fromString("Denied"),
      "layoutFamily" -> Json.fromString("momotetsu2"),
    )
    val aliasForm = Json.obj(
      "memberId" -> Json.fromString("member_ponta"),
      "alias" -> Json.fromString("Denied"),
    )
    val accountForm = Json.obj(
      "discordUserId" -> Json.fromString("123456789012345674"),
      "displayName" -> Json.fromString("Denied"),
      "loginEnabled" -> Json.True,
      "role" -> Json.fromString("admin"),
    )
    val notification = Json.obj(
      "enabled" -> Json.False,
      "expectedGeneration" -> Json.fromString("0"),
    )
    val requests = List(
      writePost(uri"/api/game-titles", titleForm, operator),
      writePatch(Uri.unsafeFromString(s"/api/game-titles/$title"), titleForm, operator),
      writeDelete(Uri.unsafeFromString(s"/api/game-titles/$title"), operator),
      writePost(uri"/api/member-aliases", aliasForm, operator),
      writePatch(uri"/api/member-aliases/alias_denied", aliasForm, operator),
      writeDelete(uri"/api/member-aliases/alias_denied", operator),
      readGet(uri"/api/admin/login-accounts", operator),
      writePost(uri"/api/admin/login-accounts", accountForm, operator),
      writePatch(
        uri"/api/admin/login-accounts/account_ponta",
        Json.obj("role" -> Json.fromString("user")),
        operator
      ),
      readGet(uri"/api/admin/notification-settings", operator),
      writeRequest(Method.PUT, uri"/api/admin/notification-settings", operator).withEntity(Json.obj(
        "ocrCompleted" -> notification,
        "analysisCompleted" -> notification,
      )),
      writePost(allRecalculationUri, allBody, operator, Some("operator-all-denied")),
    )
    requests.traverse_ { request =>
      http.run(request).flatMap(response =>
        assertProblem(response, Status.Forbidden, "FORBIDDEN")
      )
    }
  }

  app.test("operators can inspect analysis and request one title; users cannot") { http =>
    val previewUri = Uri.unsafeFromString(
      s"/api/admin/series-analysis/radar/preview?gameTitleId=$title&previewId=missing-preview"
    )
    val operationUri = Uri.unsafeFromString(
      s"/api/admin/series-analysis/radar/operation?gameTitleId=$title&operationId=missing-operation"
    )
    val history = uri"/api/admin/series-analysis/radar/revisions"
    val revision = history / "missing-revision"
    for
      _ <- List(overviewUri, radarStateUri, previewUri, operationUri, history, revision).traverse_ {
        uri =>
          http.run(readGet(uri, user)).flatMap(response =>
            assertProblem(response, Status.Forbidden, "FORBIDDEN")
          )
      }
      overviewBody <- http.expectOk[Json](readGet(overviewUri, operator))
      stateBody <- http.expectOk[Json](readGet(radarStateUri, operator))
      revisions <- http.expectOk[Json](readGet(history, operator))
      limited <- http.expectOk[Json](readGet(history.withQueryParam("limit", 50), operator))
      _ <- List(previewUri, operationUri, revision).traverse_ { target =>
        http.run(readGet(target, operator)).flatMap(assertProblem(_, Status.NotFound, "NOT_FOUND"))
      }
      denied <-
        http.run(writePost(titleRecalculationUri, titleBody, user, Some("user-title-denied")))
      _ <- assertProblem(denied, Status.Forbidden, "FORBIDDEN")
      noCsrf <-
        http.run(readRequest(Method.POST, titleRecalculationUri, operator).withEntity(titleBody))
      _ <- assertProblem(noCsrf, Status.Forbidden, "FORBIDDEN")
      body <- http.expectResponse[Json](
        writePost(titleRecalculationUri, titleBody, operator, Some("operator-title")),
        Status.Accepted
      )
    yield
      assertEquals(jsonField[List[Json]](revisions, "items"), Nil)
      assertEquals(jsonField[List[Json]](limited, "items"), Nil)
      assertEquals(
        overviewBody.hcursor.downField("titleOptions").downArray.get[String]("gameTitleId"),
        Right(title),
      )
      assertEquals(jsonField[String](stateBody, "gameTitleId"), title)
      assertEquals(jsonField[Int](body, "targetCount"), 1)
      assertEquals(body.hcursor.downField("target").get[String]("gameTitleId"), Right(title))
  }

  app.test("operators may handle another operator's saved radar candidate") { http =>
    for
      first <- http.expectResponse[Json](
        writePost(operationsUri, candidateBody, operator, Some("operator-candidate")),
        Status.Accepted
      )
      candidate = jsonField[String](first, "candidateId")
      operation = jsonField[String](first, "operationId")
      observed <- http.expectOk[Json](readGet(
        Uri.unsafeFromString(
          s"/api/admin/series-analysis/radar/operation?gameTitleId=$title&operationId=$operation"
        ),
        otherOperator
      ))
      withdrawn <- http.expectResponse[Json](
        writePost(
          operationsUri,
          candidateBody.mapObject(
            _.add(
              "kind",
              Json.fromString("withdraw")
            ).add("candidateId", Json.fromString(candidate))
          ),
          otherOperator,
          Some("other-operator-withdraw")
        ),
        Status.Accepted
      )
      state <- http.expectOk[Json](readGet(radarStateUri, otherOperator))
    yield
      assertEquals(observed, first)
      assertEquals(jsonField[String](withdrawn, "status"), "succeeded")
      assertEquals(state.hcursor.downField("candidate").get[String]("status"), Right("withdrawn"))
  }

  app.test(
    "demotion rejects saved and new mutation keys while retaining accepted analysis and radar state"
  ) { http =>
    for
      _ <- http.expectResponse[Json](
        writePost(allRecalculationUri, allBody, managingAdmin, Some("saved-all")),
        Status.Accepted
      )
      _ <- http.expectResponse[Json](
        writePost(titleRecalculationUri, titleBody, operator, Some("saved-title")),
        Status.Accepted
      )
      _ <- http.expectResponse[Json](
        writePost(operationsUri, candidateBody, operator, Some("saved-radar")),
        Status.Accepted
      )
      overviewBefore <- http.expectOk[Json](readGet(overviewUri))
      radarBefore <- http.expectOk[Json](readGet(radarStateUri))
      _ <- List(managingAdmin -> "operator", operator -> "user").traverse_ { case (account, role) =>
        http.expectOk[Json](writePatch(
          Uri.unsafeFromString(s"/api/admin/login-accounts/$account"),
          Json.obj("role" -> Json.fromString(role))
        )).map(body => assertEquals(jsonField[String](body, "role"), role))
      }
      _ <- List("saved-all", "new-all").traverse_ { key =>
        http.run(writePost(allRecalculationUri, allBody, managingAdmin, Some(key))).flatMap(
          response =>
            assertProblem(response, Status.Forbidden, "FORBIDDEN")
        )
      }
      _ <- List(
        (titleRecalculationUri, titleBody, "saved-title"),
        (titleRecalculationUri, titleBody, "new-title"),
        (operationsUri, candidateBody, "saved-radar"),
        (operationsUri, candidateBody, "new-radar"),
      ).traverse_ { case (uri, body, key) =>
        http.run(writePost(uri, body, operator, Some(key))).flatMap(response =>
          assertProblem(response, Status.Forbidden, "FORBIDDEN")
        )
      }
      overviewAfter <- http.expectOk[Json](readGet(overviewUri))
      radarAfter <- http.expectOk[Json](readGet(radarStateUri))
    yield
      assertEquals(overviewAfter, overviewBefore)
      assertEquals(radarAfter, radarBefore)
  }
