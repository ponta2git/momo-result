package momo.api.endpoints.codec

import java.time.LocalDate

import munit.FunSuite

import momo.api.endpoints.codec.ListSearchCodec.{parseDateRange, parseNoteQuery}
import momo.api.testing.AppErrorAssertions.assertValidationFailed

final class ListSearchCodecSpec extends FunSuite:
  test("list filters accept a single day but reject invalid ISO dates or a reversed range"):
    val day = Some(LocalDate.parse("2026-04-01"))
    assertEquals(parseDateRange(Some("2026-04-01"), Some("2026-04-01")), Right((day, day)))
    assertValidationFailed(parseDateRange(Some("2026-4-01"), None), "from")
    assertValidationFailed(parseDateRange(Some("+12026-01-01"), None), "from")
    assertValidationFailed(parseDateRange(None, Some("2026-02-30")), "to")
    assertValidationFailed(
      parseDateRange(Some("2026-04-02"), Some("2026-04-01")),
      "from must be on or before to",
    )

  test(
    "note filters trim browser whitespace before counting code points and reject internal controls"
  ):
    val whitespace = " \u3000\u00a0\ufeff\u2028\t\r\n"
    val query = "𠮷" * 50
    assertEquals(parseNoteQuery(Some(whitespace)), Right(None))
    assertEquals(parseNoteQuery(Some(whitespace + query + whitespace)), Right(Some(query)))
    assertValidationFailed(parseNoteQuery(Some(query + "𠮷")), "q must be at most 50")
    assertValidationFailed(parseNoteQuery(Some("a\u0000b")), "control characters")
