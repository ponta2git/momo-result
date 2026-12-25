package momo.api.endpoints.codec

import java.time.{Instant, LocalDate}

import munit.FunSuite

import momo.api.domain.ids.{MapMasterId, MemberId}
import momo.api.domain.{
  MatchListKindFilter,
  MatchListRecordCriterion,
  MatchListRecordField,
  MatchListRecordRange,
  MatchListSearchCriteria
}
import momo.api.errors.AppError
import momo.api.testing.AppErrorAssertions.{assertRight, assertValidationFailed as assertRejected}
import momo.api.usecases.matches.ListMatchesCommand

final class MatchListCodecSpec extends FunSuite:
  private val empty = MatchListCodec.SearchParams.empty

  private def parse(
      search: MatchListCodec.SearchParams,
      kind: Option[String],
  ): Either[AppError, ListMatchesCommand] = MatchListCodec.toListCommand(
    heldEventId = None,
    gameTitleId = None,
    seasonMasterId = None,
    status = None,
    kind = kind,
    pageSize = None,
    cursor = None,
    sort = None,
    search = search,
  )

  private def matchSearch(search: MatchListCodec.SearchParams) = parse(search, Some("match"))
    .map(_.search)

  test("keeps the draft list contract when no search criterion is present"):
    val command = assertRight(parse(empty, Some("match_draft")))
    assertEquals(command.kind, MatchListKindFilter.MatchDraft)
    assert(command.search.isEmpty)

  test("parses every confirmed-match criterion and defaults recordRange to gte"):
    val parsed = assertRight(matchSearch(empty.copy(
      mapMasterId = Some("map_east"),
      from = Some("2026-04-01"),
      to = Some("2026-04-30"),
      q = Some("　100%_Note "),
      memberId = Some("member_ponta"),
      record = Some("suri_no_ginji"),
      recordValue = Some(0),
    )))
    assertEquals(
      parsed,
      MatchListSearchCriteria(
        mapMasterId = Some(MapMasterId.unsafeFromString("map_east")),
        from = Some(LocalDate.parse("2026-04-01")),
        to = Some(LocalDate.parse("2026-04-30")),
        noteQuery = Some("100%_Note"),
        record = Some(MatchListRecordCriterion(
          MatchListRecordField.SuriNoGinji,
          0,
          MatchListRecordRange.Gte,
          Some(MemberId.unsafeFromString("member_ponta")),
        )),
      ),
    )
    assertEquals(parsed.heldFromInclusive, Some(Instant.parse("2026-03-31T15:00:00Z")))
    assertEquals(parsed.heldToExclusive, Some(Instant.parse("2026-04-30T15:00:00Z")))

  test("allows negative revenue with an explicit upper bound"):
    assertEquals(
      matchSearch(empty.copy(
        record = Some("revenue"),
        recordValue = Some(-30),
        recordRange = Some("lte")
      ))
        .map(_.record),
      Right(Some(MatchListRecordCriterion(
        MatchListRecordField.Revenue,
        -30,
        MatchListRecordRange.Lte,
        None,
      ))),
    )

  test("requires record and recordValue together and rejects dependents without record"):
    assertRejected(matchSearch(empty.copy(record = Some("destination"))), "recordValue")
    assertRejected(matchSearch(empty.copy(recordValue = Some(1))), "recordValue requires record")
    assertRejected(
      matchSearch(empty.copy(recordRange = Some("lte"))),
      "recordRange requires record"
    )
    assertRejected(
      matchSearch(empty.copy(memberId = Some("member_ponta"))),
      "memberId requires record"
    )

  test("rejects unknown record fields, ranges, and negative incident counts"):
    assertRejected(matchSearch(empty.copy(record = Some("rank"), recordValue = Some(1))), "record")
    assertRejected(
      matchSearch(empty.copy(
        record = Some("revenue"),
        recordValue = Some(1),
        recordRange = Some("eq")
      )),
      "recordRange",
    )
    assertRejected(
      matchSearch(empty.copy(record = Some("card_shop"), recordValue = Some(-1))),
      "0 or greater",
    )

  test("rejects confirmed-match criteria unless kind is match"):
    val criterion = empty.copy(mapMasterId = Some("map_east"))
    List(None, Some("all"), Some("match_draft")).foreach(kind =>
      assertRejected(parse(criterion, kind), "kind must be match")
    )
end MatchListCodecSpec
