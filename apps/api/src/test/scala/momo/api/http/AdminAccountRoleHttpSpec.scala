package momo.api.http

import cats.syntax.all.*
import io.circe.Json
import org.http4s.Status
import org.http4s.circe.*
import org.http4s.implicits.*

import momo.api.MomoCatsEffectSuite
import momo.api.http.HttpAssertions.{expectOk, expectStatus, jsonField}

final class AdminAccountRoleHttpSpec extends MomoCatsEffectSuite with HttpAppTestFixtures:
  private val app = ResourceFunFixture(httpAppResource("momo-api-account-roles"))
  private val accountsUri = uri"/api/admin/login-accounts"
  private val targetUri = uri"/api/admin/login-accounts/account_akane_mami"

  private val roles = List("user", "operator", "admin")

  private def createBody(role: String, index: Int): Json = Json.obj(
    "discordUserId" -> Json.fromString(s"12345678901234567$index"),
    "displayName" -> Json.fromString(s"role-account-$index"),
    "playerMemberId" -> Json.Null,
    "loginEnabled" -> Json.True,
    "role" -> Json.fromString(role),
  )

  app.test("creation and the account directory expose each role without isAdmin") { http =>
    for
      created <- roles.zipWithIndex.traverse { (role, index) =>
        http.expectOk[Json](writePost(accountsUri, createBody(role, index))).map { body =>
          assertEquals(jsonField[String](body, "role"), role)
          assert(!body.hcursor.downField("isAdmin").succeeded)
          jsonField[String](body, "accountId") -> role
        }
      }
      listed <- http.expectOk[Json](readGet(accountsUri))
    yield
      val items = jsonField[List[Json]](listed, "items")
      assert(items.forall(!_.hcursor.downField("isAdmin").succeeded))
      created.foreach { (id, role) =>
        val matches = items.filter(item => jsonField[String](item, "accountId") == id)
        assertEquals(matches.map(jsonField[String](_, "role")), List(role), role)
      }
  }

  app.test("missing roles and unexpected create fields cannot create an account") { http =>
    val valid = createBody("operator", 0)
    val invalid = List(
      valid.mapObject(_.remove("role")),
      valid.mapObject(_.add("role", Json.fromString("Operator"))),
      valid.mapObject(_.add("isAdmin", Json.False)),
      valid.mapObject(_.add("unexpected", Json.True)),
    )
    for
      before <- http.expectOk[Json](readGet(accountsUri))
      _ <- invalid.traverse_(body =>
        http.expectStatus(writePost(accountsUri, body), Status.BadRequest)
      )
      after <- http.expectOk[Json](readGet(accountsUri))
    yield assertEquals(after, before)
  }

  app.test("an invalid role or unexpected patch field rejects the entire update") { http =>
    val rename = Json.obj("displayName" -> Json.fromString("must-not-change"))
    val invalid = List(
      rename.mapObject(_.add("role", Json.Null)),
      rename.mapObject(_.add("role", Json.fromString("owner"))),
      rename.mapObject(_.add("isAdmin", Json.True)),
      rename.mapObject(_.add("unexpected", Json.True)),
    )
    for
      before <- http.expectOk[Json](readGet(accountsUri))
      _ <-
        invalid.traverse_(body => http.expectStatus(writePatch(targetUri, body), Status.BadRequest))
      after <- http.expectOk[Json](readGet(accountsUri))
    yield assertEquals(after, before)
  }

  app.test("patch role omission retains the existing role and explicit roles change it") { http =>
    for
      created <- http.expectOk[Json](writePost(accountsUri, createBody("operator", 0)))
      path = accountsUri / jsonField[String](created, "accountId")
      renamed <-
        http.expectOk[Json](writePatch(path, Json.obj("displayName" -> Json.fromString("renamed"))))
      updated <- roles.traverse { role =>
        http.expectOk[Json](writePatch(path, Json.obj("role" -> Json.fromString(role))))
          .map(json => jsonField[String](json, "role"))
      }
    yield
      assertEquals(jsonField[String](renamed, "role"), "operator")
      assertEquals(jsonField[String](renamed, "displayName"), "renamed")
      assertEquals(updated, roles)
  }
