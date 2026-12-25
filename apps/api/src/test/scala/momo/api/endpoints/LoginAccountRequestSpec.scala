package momo.api.endpoints

import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite

import momo.api.domain.AccountRole

final class LoginAccountRequestSpec extends FunSuite:
  private val create = CreateLoginAccountRequest(
    "123456789012345678",
    "role-account",
    None,
    true,
    AccountRole.Operator
  ).asJson

  test("both account codecs require a role value to be a known case-sensitive string") {
    val invalid = List(
      Json.Null,
      Json.fromString("owner"),
      Json.fromString("ADMIN"),
      Json.False,
      Json.fromInt(1),
      Json.arr(),
      Json.obj()
    )
    invalid.foreach { role =>
      assert(create.mapObject(_.add("role", role)).as[CreateLoginAccountRequest].isLeft, role)
      assert(Json.obj("role" -> role).as[UpdateLoginAccountRequest].isLeft, role)
    }
  }

  test("legacy isAdmin cannot substitute for or override role") {
    val legacy = Json.obj("isAdmin" -> Json.True)
    assert(
      create.mapObject(_.remove("role")).deepMerge(legacy).as[CreateLoginAccountRequest].isLeft
    )
    assert(legacy.as[UpdateLoginAccountRequest].isLeft)
    assert(legacy.mapObject(_.add(
      "role",
      Json.fromString("user")
    )).as[UpdateLoginAccountRequest].isLeft)
  }

  test("an absent patch role stays absent in idempotency encoding without dropping other nulls") {
    val encoded = UpdateLoginAccountRequest(
      displayName = Some("renamed"),
      playerMemberId = Some(None),
    ).asJson
    assert(!encoded.hcursor.downField("role").succeeded)
    assertEquals(encoded.hcursor.downField("playerMemberId").focus, Some(Json.Null))
    assertEquals(encoded.as[UpdateLoginAccountRequest].map(_.role), Right(None))
  }
