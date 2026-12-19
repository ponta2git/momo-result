package momo.api.usecases.matches

import java.nio.charset.StandardCharsets
import java.time.{Instant, LocalDate}
import java.util.Base64

import munit.FunSuite

import momo.api.domain.ids.*
import momo.api.domain.{
  MatchListKindFilter,
  MatchListRecordCriterion,
  MatchListRecordField,
  MatchListRecordRange,
  MatchListSearchCriteria,
  MatchListSort,
  MatchListStatusFilter
}
import momo.api.errors.AppError
import momo.api.repositories.MatchListReadModel

final class MatchListCursorCodecSpec extends FunSuite:
  private val scope = MatchListCursorCodec.Scope(
    accountId = AccountId.unsafeFromString("account-1"),
    heldEventId = Some(HeldEventId.unsafeFromString("event-1")),
    gameTitleId = Some(GameTitleId.unsafeFromString("title-1")),
    seasonMasterId = Some(SeasonMasterId.unsafeFromString("season-1")),
    status = MatchListStatusFilter.NeedsReview,
    kind = MatchListKindFilter.MatchDraft,
    sort = MatchListSort.HeldAsc,
    pageSize = 25,
    search = MatchListSearchCriteria(
      mapMasterId = Some(MapMasterId.unsafeFromString("map-1")),
      from = Some(LocalDate.parse("2026-08-01")),
      to = Some(LocalDate.parse("2026-08-31")),
      noteQuery = Some("100%_メモ"),
      record = Some(MatchListRecordCriterion(
        MatchListRecordField.Revenue,
        -500,
        MatchListRecordRange.Lte,
        Some(MemberId.unsafeFromString("member-1")),
      )),
    ),
  )
  private val cursor = MatchListReadModel.Cursor(
    direction = MatchListReadModel.CursorDirection.After,
    page = 3,
    totalItems = 72,
    position = Some(MatchListReadModel.CursorPosition(
      statusPriority = 1,
      updatedAt = Instant.parse("2026-08-14T12:34:56.123456Z"),
      heldAt = Instant.parse("2026-08-01T00:00:00Z"),
      matchNoIsNull = false,
      matchNoSort = 7,
      kind = "match_draft",
      id = "draft-7",
    )),
  )

  test("round-trips the full request scope and accepts the published v2 cursor"):
    val encoded = MatchListCursorCodec.encode(scope, cursor)
    assert(encoded.length <= 4096)
    assertEquals(MatchListCursorCodec.decode(encoded, scope), Right(cursor))
    assertEquals(MatchListCursorCodec.decode(encodeJson(rawJson()), scope), Right(cursor))

  test("normalizes server-issued timestamps to PostgreSQL microsecond precision"):
    val nanosecondCursor = cursor.copy(position =
      cursor.position.map(position =>
        position.copy(
          updatedAt = position.updatedAt.plusNanos(789),
          heldAt = position.heldAt.plusNanos(789),
        )
      )
    )
    val encoded = MatchListCursorCodec.encode(scope, nanosecondCursor)
    assertEquals(MatchListCursorCodec.decode(encoded, scope), Right(cursor))

  test("rejects a cursor when any request-scope or page-size field changes"):
    val encoded = MatchListCursorCodec.encode(scope, cursor)
    val search = scope.search
    val record = search.record.getOrElse(fail("missing record filter"))
    val changedScopes = List(
      scope.copy(heldEventId = None),
      scope.copy(gameTitleId = None),
      scope.copy(seasonMasterId = None),
      scope.copy(accountId = AccountId.unsafeFromString("account-2")),
      scope.copy(status = MatchListStatusFilter.All),
      scope.copy(kind = MatchListKindFilter.All),
      scope.copy(sort = MatchListSort.UpdatedDesc),
      scope.copy(pageSize = 50),
    )
    val changedSearch = List(
      search.copy(mapMasterId = None),
      search.copy(from = Some(LocalDate.parse("2026-08-02"))),
      search.copy(to = None),
      search.copy(noteQuery = Some("100%_めも")),
      search.copy(record = None),
      search.copy(record = Some(record.copy(range = MatchListRecordRange.Gte))),
      search.copy(record = Some(record.copy(value = -499))),
      search.copy(record = Some(record.copy(memberId = None))),
      search.copy(record = Some(record.copy(field = MatchListRecordField.TotalAssets))),
    )
    (changedScopes ++ changedSearch.map(value => scope.copy(search = value))).foreach { changed =>
      assertInvalid(MatchListCursorCodec.decode(encoded, changed), changed.toString)
    }

  test("rejects oversized and malformed base64url values before JSON decoding"):
    assertInvalid(MatchListCursorCodec.decode("x" * 4097, scope), "oversized cursor")
    assertInvalid(MatchListCursorCodec.decode("%%%", scope), "malformed base64url")

  test("rejects unknown versions, enums, malformed IDs, numbers, and instants"):
    val valid = rawJson()
    List(
      valid.replace("\"version\":2", "\"version\":1"),
      valid.replace("\"from\":\"2026-08-01\"", "\"from\":\"2026-13-01\""),
      valid.replace("\"field\":\"revenue\"", "\"field\":\"unknown\""),
      valid.replace("\"direction\":\"after\"", "\"direction\":\"sideways\""),
      valid.replace("\"status\":\"needs_review\"", "\"status\":\"unknown\""),
      valid.replace("\"heldEventId\":\"event-1\"", "\"heldEventId\":\"\""),
      valid.replace("\"statusPriority\":1", "\"statusPriority\":99"),
      valid.replace("\"id\":\"draft-7\"", "\"id\":\"   \""),
      valid.replace("\"matchNoSort\":7", "\"matchNoSort\":0"),
      valid.replace("\"matchNoIsNull\":false", "\"matchNoIsNull\":true"),
      valid.replace("\"updatedAt\":\"2026-08-14T12:34:56.123456Z\"", "\"updatedAt\":\"nope\""),
      valid.replace(
        "\"updatedAt\":\"2026-08-14T12:34:56.123456Z\"",
        "\"updatedAt\":\"+10000-01-01T00:00:00Z\"",
      ),
      valid.replace(
        "\"updatedAt\":\"2026-08-14T12:34:56.123456Z\"",
        "\"updatedAt\":\"2026-08-14T12:34:56.123456789Z\"",
      ),
      valid.replace("\"page\":3", "\"page\":0"),
      valid.replace("\"totalItems\":72", "\"totalItems\":-1"),
    ).zipWithIndex.foreach { (json, index) =>
      assertInvalid(
        MatchListCursorCodec.decode(encodeJson(json), scope),
        s"invalid v2 example $index"
      )
    }

  test("only a backwards jump to the final page can omit its position"):
    val after = cursor.copy(position = None)
    val last = after.copy(direction = MatchListReadModel.CursorDirection.Before)
    def decode(value: MatchListReadModel.Cursor) =
      MatchListCursorCodec.decode(MatchListCursorCodec.encode(scope, value), scope)
    assertEquals(decode(last), Right(last))
    assertInvalid(decode(last.copy(page = 2)), "jump to a non-final page without a position")
    assertInvalid(decode(after), "forward cursor without a position")
    assertInvalid(decode(cursor.copy(page = 1)), "forward cursor on the first page")

  private def rawJson(): String =
    s"""{"version":2,"scope":{"accountId":"account-1","heldEventId":"event-1","gameTitleId":"title-1","seasonMasterId":"season-1","status":"needs_review","kind":"match_draft","sort":"held_asc","pageSize":25,"mapMasterId":"map-1","from":"2026-08-01","to":"2026-08-31","q":"100%_メモ","record":{"field":"revenue","value":-500,"range":"lte","memberId":"member-1"}},"direction":"after","page":3,"totalItems":72,"position":$positionJson}"""

  private def positionJson: String =
    """{"statusPriority":1,"updatedAt":"2026-08-14T12:34:56.123456Z","heldAt":"2026-08-01T00:00:00Z","matchNoIsNull":false,"matchNoSort":7,"kind":"match_draft","id":"draft-7"}"""

  private def encodeJson(value: String): String = Base64.getUrlEncoder.withoutPadding
    .encodeToString(value.getBytes(StandardCharsets.UTF_8))

  private def assertInvalid(
      result: Either[AppError, MatchListReadModel.Cursor],
      clue: String,
  )(using munit.Location): Unit =
    result match
      case Left(_: AppError.BadRequest) => ()
      case other => fail(s"$clue expected BadRequest, got $other")
end MatchListCursorCodecSpec
