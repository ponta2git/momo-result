package momo.api.integration

import java.time.{Instant, LocalDate}

import cats.effect.IO
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.*
import momo.api.domain.*
import momo.api.domain.ids.*
import momo.api.domain.matchlist.MatchListProjection
import momo.api.repositories.MatchListReadModel
import momo.api.testing.AppErrorAssertions.assertRight
import momo.api.usecases.testing.MatchFixtures

final class PostgresMatchListReadModelSpec extends PostgresMatchFixtures:
  private val westMapId = MapMasterId.unsafeFromString("map_west")
  // 2026-05-01 00:00 and 2026-04-30 23:59:59 in Asia/Tokyo.
  private val jstMayFirstEventId = HeldEventId.unsafeFromString("held_jst_may_first")
  private val jstAprilLastEventId = HeldEventId.unsafeFromString("held_jst_april_last")

  private def matchList = PostgresMatchListReadModel[IO](transactor)

  private def createDraft(draft: MatchDraft)(using munit.Location): IO[Unit] =
    PostgresMatchDraftsRepository[IO](transactor).create(draft).map(assertRight)

  private def sampleMatch(id: String, matchNo: Int, playedAt: Instant): MatchRecord =
    recordedMatch(id, heldEventId, matchNo, playedAt, rankedPlayers((1, 2, 3, 4)))

  private def sampleDraft(
      id: String,
      status: MatchDraftStatus,
      updatedAt: Instant,
      playedAt: Option[Instant] = None, // scalafix:ok DisableSyntax.defaultArgs
  ): MatchDraft =
    val member = MemberId.unsafeFromString("member_ponta")
    val common = MatchFixtures.draftCommon(
      MatchDraftId.unsafeFromString(id),
      AccountId.unsafeFromString("account_ponta"),
      updatedAt.minusSeconds(60),
    ).copy(
      createdByMemberId = Some(member),
      heldEventId = Some(heldEventId),
      matchNoInEvent = Some(MatchNoInEvent.unsafeFromInt(2)),
      gameTitleId = Some(gameTitleId),
      layoutFamily = Some("world"),
      seasonMasterId = Some(seasonMasterId),
      ownerMemberId = Some(member),
      mapMasterId = Some(mapMasterId),
      playedAt = playedAt,
      updatedAt = updatedAt,
    )
    status match
      case MatchDraftStatus.Cancelled => MatchDraft.Cancelled(common)
      case other =>
        MatchDraft.editable(common, other).getOrElse(fail(s"invalid draft status $other"))

  test("default list reads ordered match and draft rows, labels and ranks in one snapshot"):
    for
      _ <- seedPrereqs
      _ <- createMatch(sampleMatch("display-list", 1, baseTime.plusSeconds(3600))
        .copy(players = rankedPlayers((3, 1, 4, 2))))
      _ <- createDraft(sampleDraft(
        "display-draft",
        MatchDraftStatus.DraftReady,
        baseTime.plusSeconds(7200)
      ))
      page <- assertReadSnapshot(xa =>
        PostgresMatchListReadModel[IO](xa).list(MatchListReadModel.Filter())
      )
    yield
      assertEquals(page.totalItems, 2)
      assertEquals(
        page.items.map(item => item.id -> item.kind),
        List(
          "display-draft" -> MatchListItemKind.MatchDraft,
          "display-list" -> MatchListItemKind.Match,
        )
      )
      page.items.foreach: item =>
        assertEquals(item.heldAt, Some(baseTime), item.id)
        assertEquals(
          item.labels,
          MatchLabels(Some("桃太郎電鉄ワールド"), Some("2024-spring"), Some("東日本編")),
          item.id
        )
      assertEquals(page.items.head.ranks, Nil)
      assertEquals(
        page.items.last.ranks.map(r => (r.memberId.value, r.playOrder.value, r.rank.value)),
        List(
          ("member_ponta", 1, 3),
          ("member_akane_mami", 2, 1),
          ("member_otaka", 3, 4),
          ("member_eu", 4, 2),
        )
      )

  test("filters confirmed matches and active drafts by kind and status"):
    for
      _ <- seedPrereqs
      _ <- createMatch(sampleMatch(
        "match_confirmed",
        1,
        Instant.parse("2026-04-30T01:00:00Z"),
      ))
      _ <- createDraft(sampleDraft(
        "draft_ready",
        MatchDraftStatus.DraftReady,
        Instant.parse("2026-04-30T02:00:00Z"),
      ))
      _ <- createDraft(sampleDraft(
        "draft_cancelled",
        MatchDraftStatus.Cancelled,
        Instant.parse("2026-04-30T03:00:00Z"),
      ))
      _ <- createDraft(sampleDraft("draft_running", MatchDraftStatus.OcrRunning, baseTime))
      confirmed <-
        matchList.list(MatchListReadModel.Filter(status = MatchListStatusFilter.Confirmed))
      running <-
        matchList.list(MatchListReadModel.Filter(status = MatchListStatusFilter.OcrRunning))
      draftsOnly <- matchList.list(MatchListReadModel.Filter(kind = MatchListKindFilter.MatchDraft))
    yield
      assertEquals(confirmed.items.map(_.id), List("match_confirmed"))
      assertEquals(running.items.map(_.id), List("draft_running"))
      assertEquals(draftsOnly.items.map(_.id), List("draft_running", "draft_ready"))

  test("uses persisted draft status even when terminal OCR rows are intentionally inconsistent"):
    val now = Instant.parse("2026-04-30T05:00:00Z")
    for
      _ <- sql"""
        INSERT INTO ocr_drafts (
          id, job_id, requested_screen_type, payload_json, warnings_json, timings_ms_json,
          created_at, updated_at
        ) VALUES (
          'draft-persisted-status-slot', 'job-persisted-status-slot', 'total_assets',
          '{}', '[]', '{}', $now, $now
        )
      """.update.run.transact(transactor)
      _ <- sql"""
        INSERT INTO match_drafts (
          id, created_by_account_id, created_by_member_id, status, total_assets_draft_id,
          created_at, updated_at
        ) VALUES (
          'match-draft-persisted-status', 'account_ponta', 'member_ponta', 'ocr_running',
          'draft-persisted-status-slot', $now, $now
        )
      """.update.run.transact(transactor)
      _ <- sql"""
        INSERT INTO ocr_jobs (
          id, draft_id, image_id, image_path, requested_screen_type, status, attempt_count,
          created_at, updated_at
        ) VALUES (
          'job-persisted-status-slot', 'draft-persisted-status-slot',
          'image-persisted-status-slot', '/tmp/persisted-status.png', 'total_assets', 'failed', 1,
          $now, $now
        )
      """.update.run.transact(transactor)
      page <- matchList.list(MatchListReadModel.Filter(
        status = MatchListStatusFilter.OcrRunning,
        kind = MatchListKindFilter.MatchDraft,
      ))
    yield
      assertEquals(page.items.map(_.id), List("match-draft-persisted-status"))
      assertEquals(page.items.map(_.status), List("ocr_running"))

  test("orders by status before pagination and keeps the first count across cursor navigation"):
    for
      _ <- seedPrereqs
      _ <- createMatch(sampleMatch("match_middle", 1, Instant.parse("2026-04-30T02:00:00Z")))
      _ <- createDraft(sampleDraft(
        "draft_latest",
        MatchDraftStatus.DraftReady,
        Instant.parse("2026-04-30T03:00:00Z"),
      ))
      _ <- createDraft(sampleDraft(
        "draft_old_played",
        MatchDraftStatus.NeedsReview,
        Instant.parse("2026-04-30T04:00:00Z"),
        playedAt = Some(Instant.parse("2026-04-30T01:00:00Z")),
      ))
      firstPage <- matchList.list(MatchListReadModel.Filter(
        page = MatchListReadModel.CursorPageRequest(pageSize = 2)
      ))
      _ = assertEquals(firstPage.items.map(_.id), List("draft_old_played", "draft_latest"))
      _ = assertEquals(firstPage.totalItems, 3)
      _ = assertEquals(firstPage.totalPages, 2)
      _ <- createMatch(sampleMatch(
        "match-after-snapshot",
        3,
        Instant.parse("2026-04-30T00:30:00Z"),
      ))
      secondCursor = firstPage.nextCursor.getOrElse(fail("next cursor missing"))
      secondPage <- matchList.list(MatchListReadModel.Filter(
        page = MatchListReadModel.CursorPageRequest(pageSize = 2, cursor = Some(secondCursor))
      ))
      previousCursor = secondPage.previousCursor.getOrElse(fail("previous cursor missing"))
      firstAgain <- matchList.list(MatchListReadModel.Filter(
        page = MatchListReadModel.CursorPageRequest(pageSize = 2, cursor = Some(previousCursor))
      ))
    yield
      assertEquals(secondPage.items.map(_.id), List("match_middle"))
      assertEquals(secondPage.totalItems, 3)
      assertEquals(secondPage.totalPages, 2)
      assertEquals(secondPage.page, 2)
      assertEquals(firstAgain.items.map(_.id), firstPage.items.map(_.id))
      assertEquals(firstAgain.totalItems, 3)
      assertEquals(firstAgain.page, 1)

  test("jumps to and navigates around a 503-row tie-heavy last page without an offset"):
    val timestamp = Instant.parse("2026-04-30T06:00:00Z")
    def page(cursor: Option[MatchListReadModel.Cursor]) = matchList.list(MatchListReadModel.Filter(
      kind = MatchListKindFilter.MatchDraft,
      sort = MatchListSort.UpdatedDesc,
      page = MatchListReadModel.CursorPageRequest(pageSize = 25, cursor = cursor),
    ))
    for
      _ <- sql"""
        INSERT INTO match_drafts (
          id, created_by_account_id, created_by_member_id, status, created_at, updated_at
        )
        SELECT
          'deep-draft-' || lpad(series::text, 4, '0'),
          'account_ponta',
          'member_ponta',
          'draft_ready',
          $timestamp,
          $timestamp
        FROM generate_series(1, 503) AS series
      """.update.run.transact(transactor)
      first <- page(None)
      last <- page(Some(first.lastCursor.getOrElse(fail("last cursor missing"))))
      previous <- page(Some(last.previousCursor.getOrElse(fail("previous cursor missing"))))
      lastAgain <- page(Some(previous.nextCursor.getOrElse(fail("next cursor missing"))))
    yield
      assertEquals(first.totalItems, 503)
      assertEquals(first.page, 1)
      assertEquals(first.items.map(_.id).take(2), List("deep-draft-0001", "deep-draft-0002"))
      assertEquals(last.page, 21)
      assertEquals(
        last.items.map(_.id),
        List("deep-draft-0501", "deep-draft-0502", "deep-draft-0503"),
      )
      assertEquals(previous.page, 20)
      assertEquals(previous.items.map(_.id), (476 to 500).toList.map(n => f"deep-draft-$n%04d"))
      assertEquals(lastAgain.items.map(_.id), last.items.map(_.id))

  private def singleRowPage(
      kind: MatchListKindFilter,
      sort: MatchListSort,
      cursor: Option[MatchListReadModel.Cursor]
  ) =
    matchList.list(MatchListReadModel.Filter(
      kind = kind,
      sort = sort,
      page = MatchListReadModel.CursorPageRequest(pageSize = 1, cursor = cursor),
    ))

  private def readInOrder(kind: MatchListKindFilter, sort: MatchListSort): IO[List[String]] =
    def read(cursor: Option[MatchListReadModel.Cursor], expectedPage: Int): IO[List[String]] =
      singleRowPage(kind, sort, cursor).flatMap: page =>
        assertEquals(page.page, expectedPage, sort.toString)
        assertEquals(page.items.size, 1, sort.toString)
        assertEquals(page.nextCursor.nonEmpty, expectedPage < page.totalItems, sort.toString)
        page.nextCursor match
          case None => IO.pure(page.items.map(_.id))
          case Some(next) => read(Some(next), expectedPage + 1).map(page.items.map(_.id) ++ _)
    read(None, 1)

  test("preserves sub-millisecond ordering for every sort across cursor boundaries"):
    val earliest = Instant.parse("2026-04-30T08:00:00Z")
    val middle = earliest.plusNanos(200_000L)
    val latest = middle.plusNanos(200_000L)
    val a = sampleDraft("sort-a", MatchDraftStatus.NeedsReview, earliest).withCommon(_.copy(
      heldEventId = None,
      matchNoInEvent = None,
      playedAt = Some(latest),
    ))
    val b = sampleDraft("sort-b", MatchDraftStatus.DraftReady, latest).withCommon(_.copy(
      heldEventId = None,
      matchNoInEvent = Some(MatchNoInEvent.unsafeFromInt(3)),
      playedAt = Some(earliest),
    ))
    val c = sampleDraft("sort-c", MatchDraftStatus.OcrFailed, middle).withCommon(_.copy(
      heldEventId = None,
      matchNoInEvent = Some(MatchNoInEvent.unsafeFromInt(1)),
      playedAt = Some(middle),
    ))

    for
      _ <- seedPrereqs
      _ <- createDraft(a)
      _ <- createDraft(b)
      _ <- createDraft(c)
      statusPriority <- readInOrder(MatchListKindFilter.MatchDraft, MatchListSort.StatusPriority)
      updatedDesc <- readInOrder(MatchListKindFilter.MatchDraft, MatchListSort.UpdatedDesc)
      heldDesc <- readInOrder(MatchListKindFilter.MatchDraft, MatchListSort.HeldDesc)
      heldAsc <- readInOrder(MatchListKindFilter.MatchDraft, MatchListSort.HeldAsc)
      matchNoAsc <- readInOrder(MatchListKindFilter.MatchDraft, MatchListSort.MatchNoAsc)
    yield
      assertEquals(statusPriority, List("sort-a", "sort-b", "sort-c"))
      assertEquals(updatedDesc, List("sort-b", "sort-c", "sort-a"))
      assertEquals(heldDesc, List("sort-a", "sort-c", "sort-b"))
      assertEquals(heldAsc, List("sort-b", "sort-c", "sort-a"))
      assertEquals(matchNoAsc, List("sort-c", "sort-b", "sort-a"))

  test("reapplies filters when an unsigned cursor position is tampered"):
    val firstTime = Instant.parse("2026-04-30T07:00:00Z")
    val boundaryTime = firstTime.minusSeconds(1)
    for
      _ <- seedPrereqs
      _ <- createDraft(sampleDraft(
        "inside-filter-first",
        MatchDraftStatus.NeedsReview,
        firstTime,
      ))
      _ <- createDraft(sampleDraft(
        "inside-filter-second",
        MatchDraftStatus.NeedsReview,
        firstTime.minusSeconds(3),
      ))
      _ <- createDraft(sampleDraft(
        "outside-filter-boundary",
        MatchDraftStatus.DraftReady,
        boundaryTime,
      ))
      _ <- createDraft(sampleDraft(
        "outside-filter-after-boundary",
        MatchDraftStatus.DraftReady,
        firstTime.minusSeconds(2),
      ))
      first <- matchList.list(MatchListReadModel.Filter(
        status = MatchListStatusFilter.NeedsReview,
        kind = MatchListKindFilter.MatchDraft,
        sort = MatchListSort.UpdatedDesc,
        page = MatchListReadModel.CursorPageRequest(pageSize = 1),
      ))
      issued = first.nextCursor.getOrElse(fail("next cursor missing"))
      tampered = issued.copy(position =
        issued.position.map(_.copy(
          statusPriority = MatchListProjection.displayPriority(MatchDraftStatus.DraftReady),
          updatedAt = boundaryTime,
          heldAt = boundaryTime,
          kind = "match_draft",
          id = "outside-filter-boundary",
        ))
      )
      page <- matchList.list(MatchListReadModel.Filter(
        status = MatchListStatusFilter.NeedsReview,
        kind = MatchListKindFilter.MatchDraft,
        sort = MatchListSort.UpdatedDesc,
        page = MatchListReadModel.CursorPageRequest(pageSize = 1, cursor = Some(tampered)),
      ))
    yield
      assertEquals(first.items.map(_.id), List("inside-filter-first"))
      assertEquals(page.items.map(_.id), List("inside-filter-second"))

  test("summarizes active draft work independently of pagination"):
    for
      _ <- seedPrereqs
      _ <- createMatch(sampleMatch(
        "match_confirmed",
        1,
        Instant.parse("2026-04-30T01:00:00Z"),
      ))
      _ <- createDraft(sampleDraft(
        "draft_ready",
        MatchDraftStatus.DraftReady,
        Instant.parse("2026-04-30T02:00:00Z"),
      ))
      _ <- createDraft(sampleDraft(
        "draft_needs_review",
        MatchDraftStatus.NeedsReview,
        Instant.parse("2026-04-30T03:00:00Z"),
      ))
      _ <- createDraft(sampleDraft("draft_running", MatchDraftStatus.OcrRunning, baseTime))
      _ <- createDraft(sampleDraft("draft_failed", MatchDraftStatus.OcrFailed, baseTime))
      _ <- createDraft(sampleDraft("draft_cancelled", MatchDraftStatus.Cancelled, baseTime))
      _ <- createDraft(MatchDraft.Confirmed(
        sampleDraft("draft_confirmed", MatchDraftStatus.DraftReady, baseTime).common,
        MatchId.unsafeFromString("match_confirmed"),
      ))
      _ <- createDraft(sampleDraft("draft_outside", MatchDraftStatus.NeedsReview, baseTime)
        .withCommon(_.copy(heldEventId = None, gameTitleId = None, seasonMasterId = None)))
      summary <- matchList.summarize(MatchListReadModel.SummaryFilter(
        heldEventId = Some(heldEventId),
        gameTitleId = Some(gameTitleId),
        seasonMasterId = Some(seasonMasterId),
      ))
      all <- matchList.summarize(MatchListReadModel.SummaryFilter())
    yield
      assertEquals(summary.incompleteCount, 4)
      assertEquals(summary.ocrRunningCount, 1)
      assertEquals(summary.preConfirmCount, 3)
      assertEquals(summary.needsReviewCount, 1)
      assertEquals(all, MatchListSummary(5, 1, 4, 2))

  test("lists all active drafts for one held event in match-number order"):
    val fourth = sampleDraft(
      "draft_fourth",
      MatchDraftStatus.NeedsReview,
      Instant.parse("2026-04-30T04:00:00Z"),
    ).withCommon(_.copy(matchNoInEvent = Some(MatchNoInEvent.unsafeFromInt(4))))
    for
      _ <- seedPrereqs
      _ <- createDraft(fourth)
      _ <- createDraft(sampleDraft(
        "draft_second",
        MatchDraftStatus.DraftReady,
        Instant.parse("2026-04-30T02:00:00Z"),
      ))
      _ <- createDraft(sampleDraft(
        "draft_cancelled",
        MatchDraftStatus.Cancelled,
        Instant.parse("2026-04-30T01:00:00Z"),
      ))
      items <- matchList.listDraftsByHeldEvent(heldEventId)
    yield
      assertEquals(items.map(_.id), List("draft_second", "draft_fourth"))
      assertEquals(items.map(_.matchNoInEvent.map(_.value)), List(Some(2), Some(4)))

  private def seedSearchPrereqs: IO[Unit] =
    for
      _ <- seedPrereqs
      _ <- mapMasters
        .createWithNextDisplayOrder(MapMaster(
          westMapId,
          gameTitleId,
          "西日本編",
          2,
          baseTime
        )).map(assertRight)
      _ <- heldEvents
        .create(HeldEvent(
          jstMayFirstEventId,
          Instant.parse("2026-04-30T15:00:00Z")
        )).map(assertRight)
      _ <- heldEvents
        .create(HeldEvent(
          jstAprilLastEventId,
          Instant.parse("2026-04-30T14:59:59Z")
        )).map(assertRight)
    yield ()

  private def search(
      criteria: MatchListSearchCriteria,
      sort: MatchListSort = MatchListSort.MatchNoAsc, // scalafix:ok DisableSyntax.defaultArgs
  ): IO[List[String]] = matchList.list(MatchListReadModel.Filter(
    kind = MatchListKindFilter.Match,
    sort = sort,
    search = criteria,
  )).map(_.items.map(_.id))

  private def record(
      field: MatchListRecordField,
      value: Int,
      range: MatchListRecordRange,
      memberId: Option[String],
  ): MatchListSearchCriteria = MatchListSearchCriteria(record =
    Some(MatchListRecordCriterion(field, value, range, memberId.map(MemberId.unsafeFromString)))
  )

  test("searches notes as a case-insensitive literal and returns the saved note body"):
    for
      _ <- seedPrereqs
      _ <- createMatch(withNote(sampleMatch("note-percent", 1, baseTime), "Big 100% WIN"))
      _ <- createMatch(withNote(sampleMatch("note-plain", 2, baseTime), "100x win"))
      _ <- createMatch(withNote(sampleMatch("note-underscore", 3, baseTime), "a_b"))
      _ <- createMatch(withNote(sampleMatch("note-ab", 4, baseTime), "aXb"))
      _ <- createMatch(sampleMatch("note-none", 5, baseTime))
      _ <- createDraft(sampleDraft("note-draft", MatchDraftStatus.DraftReady, baseTime))
      percent <- search(MatchListSearchCriteria(noteQuery = Some("100%")))
      caseless <- search(MatchListSearchCriteria(noteQuery = Some("win")))
      underscore <- search(MatchListSearchCriteria(noteQuery = Some("_")))
      all <- matchList.list(MatchListReadModel.Filter(sort = MatchListSort.MatchNoAsc))
    yield
      assertEquals(percent, List("note-percent"))
      assertEquals(caseless, List("note-percent", "note-plain"))
      assertEquals(underscore, List("note-underscore"))
      val bodies = all.items.map(item => item.id -> (item.hasNote, item.noteBody)).toMap
      assertEquals(bodies("note-percent"), (Some(true), Some("Big 100% WIN")))
      assertEquals(bodies("note-none"), (Some(false), None))
      assertEquals(bodies("note-draft"), (None, None))

  test("compares a member's incident count with a missing count row as zero"):
    for
      _ <- seedPrereqs
      _ <- createMatch(sampleMatch("incident-absent", 1, baseTime))
      _ <- createMatch(sampleMatch("incident-two", 2, baseTime))
      _ <- sql"""
        DELETE FROM match_incidents
        WHERE match_id = 'incident-absent' AND member_id = 'member_ponta'
          AND incident_master_id = (SELECT id FROM incident_masters WHERE key = 'suri_no_ginji')
      """.update.run.transact(transactor)
      _ <- sql"""
        UPDATE match_incidents SET count = 2
        WHERE match_id = 'incident-two' AND member_id = 'member_eu'
          AND incident_master_id = (SELECT id FROM incident_masters WHERE key = 'suri_no_ginji')
      """.update.run.transact(transactor)
      anyAtLeastOne <- search(record(
        MatchListRecordField.SuriNoGinji,
        1,
        MatchListRecordRange.Gte,
        None,
      ))
      euAtLeastTwo <- search(record(
        MatchListRecordField.SuriNoGinji,
        2,
        MatchListRecordRange.Gte,
        Some("member_eu"),
      ))
      pontaAtMostZero <- search(record(
        MatchListRecordField.SuriNoGinji,
        0,
        MatchListRecordRange.Lte,
        Some("member_ponta"),
      ))
      pontaAtLeastZero <- search(record(
        MatchListRecordField.SuriNoGinji,
        0,
        MatchListRecordRange.Gte,
        Some("member_ponta"),
      ))
      pontaAtLeastOne <- search(record(
        MatchListRecordField.SuriNoGinji,
        1,
        MatchListRecordRange.Gte,
        Some("member_ponta"),
      ))
    yield
      assertEquals(anyAtLeastOne, List("incident-two"))
      assertEquals(euAtLeastTwo, List("incident-two"))
      assertEquals(pontaAtMostZero, List("incident-absent", "incident-two"))
      assertEquals(pontaAtLeastZero, List("incident-absent", "incident-two"))
      assertEquals(pontaAtLeastOne, Nil)

  test("matches negative revenue on any player or only the selected member"):
    for
      _ <- seedPrereqs
      _ <- createMatch(sampleMatch("revenue-positive", 1, baseTime))
      _ <- createMatch(sampleMatch("revenue-negative", 2, baseTime))
      _ <- sql"""
        UPDATE match_players SET revenue_man_yen = -250
        WHERE match_id = 'revenue-negative' AND member_id = 'member_otaka'
      """.update.run.transact(transactor)
      anyLoss <- search(record(MatchListRecordField.Revenue, -100, MatchListRecordRange.Lte, None))
      deeperLoss <-
        search(record(MatchListRecordField.Revenue, -300, MatchListRecordRange.Lte, None))
      pontaLoss <- search(record(
        MatchListRecordField.Revenue,
        -100,
        MatchListRecordRange.Lte,
        Some("member_ponta"),
      ))
      topAssets <- search(record(
        MatchListRecordField.TotalAssets,
        9_000,
        MatchListRecordRange.Gte,
        Some("member_ponta"),
      ))
    yield
      assertEquals(anyLoss, List("revenue-negative"))
      assertEquals(deeperLoss, Nil)
      assertEquals(pontaLoss, Nil)
      assertEquals(topAssets, List("revenue-positive", "revenue-negative"))

  test("filters inclusive Asia/Tokyo held dates and the map"):
    for
      _ <- seedSearchPrereqs
      _ <- createMatch(sampleMatch("date-april-morning", 1, baseTime))
      _ <- createMatch(sampleMatch("date-april-last", 1, baseTime).copy(
        heldEventId = jstAprilLastEventId,
        mapMasterId = westMapId,
      ))
      _ <- createMatch(sampleMatch("date-may-first", 1, baseTime).copy(
        heldEventId = jstMayFirstEventId,
      ))
      april <- search(
        MatchListSearchCriteria(
          from = Some(LocalDate.parse("2026-04-30")),
          to = Some(LocalDate.parse("2026-04-30")),
        ),
        MatchListSort.HeldAsc
      )
      may <- search(MatchListSearchCriteria(from = Some(LocalDate.parse("2026-05-01"))))
      untilApril <- search(MatchListSearchCriteria(to = Some(LocalDate.parse("2026-04-30"))))
      west <- search(MatchListSearchCriteria(mapMasterId = Some(westMapId)))
      eastInMay <- search(MatchListSearchCriteria(
        mapMasterId = Some(mapMasterId),
        from = Some(LocalDate.parse("2026-05-01")),
      ))
    yield
      assertEquals(april, List("date-april-morning", "date-april-last"))
      assertEquals(may, List("date-may-first"))
      assertEquals(untilApril.toSet, Set("date-april-morning", "date-april-last"))
      assertEquals(west, List("date-april-last"))
      assertEquals(eastInMay, List("date-may-first"))

  test("orders held-at sorts by match number within one held event across cursor pages"):
    def page(sort: MatchListSort, cursor: Option[MatchListReadModel.Cursor]) =
      singleRowPage(MatchListKindFilter.Match, sort, cursor)
    def lastAndPrevious(sort: MatchListSort): IO[List[String]] =
      for
        first <- page(sort, None)
        last <- page(sort, Some(first.lastCursor.getOrElse(fail("last cursor missing"))))
        previous <- page(sort, Some(last.previousCursor.getOrElse(fail("previous cursor missing"))))
      yield (last.items ++ previous.items).map(_.id)
    for
      _ <- seedSearchPrereqs
      // Updated order deliberately disagrees with match numbers.
      _ <- createMatch(sampleMatch("held-third", 3, baseTime.plusSeconds(10)))
      _ <- createMatch(sampleMatch("held-first", 1, baseTime.plusSeconds(30)))
      _ <- createMatch(sampleMatch("held-second", 2, baseTime.plusSeconds(20)))
      _ <-
        createMatch(sampleMatch("held-later", 1, baseTime).copy(heldEventId = jstMayFirstEventId))
      heldDesc <- readInOrder(MatchListKindFilter.Match, MatchListSort.HeldDesc)
      heldAsc <- readInOrder(MatchListKindFilter.Match, MatchListSort.HeldAsc)
      heldDescBack <- lastAndPrevious(MatchListSort.HeldDesc)
      heldAscBack <- lastAndPrevious(MatchListSort.HeldAsc)
    yield
      assertEquals(heldDesc, List("held-later", "held-first", "held-second", "held-third"))
      assertEquals(heldAsc, List("held-first", "held-second", "held-third", "held-later"))
      assertEquals(heldDescBack, List("held-third", "held-second"))
      assertEquals(heldAscBack, List("held-later", "held-third"))

end PostgresMatchListReadModelSpec
