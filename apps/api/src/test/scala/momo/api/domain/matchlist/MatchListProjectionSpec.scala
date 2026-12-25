package momo.api.domain.matchlist

import munit.FunSuite

import momo.api.domain.{
  MatchDraftStatus as Draft,
  MatchListKindFilter as Kind,
  MatchListStatusFilter as Status
}

final class MatchListProjectionSpec extends FunSuite:
  test("pre-confirm work excludes active OCR and both terminal draft states"):
    assertEquals(
      MatchListProjection.preConfirmStatuses,
      Set(Draft.DraftReady, Draft.NeedsReview, Draft.OcrFailed),
    )

  List(
    (Kind.All, Status.All, true, true),
    (Kind.All, Status.Confirmed, true, false),
    (Kind.All, Status.Incomplete, false, true),
    (Kind.MatchDraft, Status.All, false, true),
    (Kind.Match, Status.All, true, false),
  ).foreach { (kind, status, matches, drafts) =>
    test(s"list sources for kind=${kind.wire} and status=${status.wire}"):
      assertEquals(MatchListProjection.includeMatches(kind, status), matches)
      assertEquals(MatchListProjection.includeDrafts(kind, status), drafts)
  }
