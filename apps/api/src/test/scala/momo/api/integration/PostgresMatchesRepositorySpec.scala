package momo.api.integration

import java.sql.SQLException
import java.time.Instant

import scala.concurrent.duration.DurationInt

import cats.effect.{Deferred, IO, Resource}
import cats.syntax.all.*
import org.typelevel.doobie.Transactor
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.*
import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.adapters.storage.local.LocalSourceImageObjectStorage
import momo.api.adapters.storage.objectstore.{
  ObjectBackedImageStore,
  SourceImageObjectReconciler,
  SourceImageObjectReconcilerConfig
}
import momo.api.domain.*
import momo.api.domain.ids.*
import momo.api.errors.AppError
import momo.api.ports.storage.{ImageUpload, SourceImageObjectFailure}
import momo.api.repositories.contract.MatchConfirmationRepositoryContract
import momo.api.repositories.contract.MatchConfirmationRepositoryContract.{
  Fixture as ConfirmationFixture,
  State
}
import momo.api.repositories.{
  MatchConfirmationResult,
  MatchDraftConfirmation,
  MatchExportsRepository,
  MatchListReadModel,
  SourceImageQuota,
  SourceImageStatus
}
import momo.api.testing.AppErrorAssertions.{assertAppError, assertAppException}
import momo.api.testing.TestImages
import momo.api.usecases.matchdrafts.{GetMatchDraftSourceImages, MatchDraftSourceImageKind}
import momo.api.usecases.matches.{
  ConfirmMatch,
  ConfirmMatchCommand,
  MatchDraftRefs,
  UpdateMatch,
  UpdateMatchCommand
}
import momo.api.usecases.testing.MatchFixtures

final class PostgresMatchesRepositorySpec extends IntegrationSuite
    with MatchConfirmationRepositoryContract:

  private def now = Instant.parse("2026-04-30T00:00:00Z")
  private def gameTitleId = GameTitleId.unsafeFromString("title_world")
  private def mapMasterId = MapMasterId.unsafeFromString("map_east")
  private def seasonMasterId = SeasonMasterId.unsafeFromString("season_2024_spring")
  private def heldEventId = HeldEventId.unsafeFromString("held_2026_04_30")
  private def secondGameTitleId = GameTitleId.unsafeFromString("title_world_2")
  private def secondMapMasterId = MapMasterId.unsafeFromString("map_west")
  private def secondSeasonMasterId = SeasonMasterId.unsafeFromString("season_2025_spring")

  private def gameTitles = new PostgresGameTitlesRepository[IO](transactor)
  private def mapMasters = new PostgresMapMastersRepository[IO](transactor)
  private def seasonMasters = new PostgresSeasonMastersRepository[IO](transactor)
  private def heldEvents = new PostgresHeldEventsRepository[IO](transactor)
  private def matches = new PostgresMatchesRepository[IO](transactor)
  private def matchNotes = new PostgresMatchNotesRepository[IO](transactor)
  private def matchExports = new PostgresMatchExportsRepository[IO](transactor)
  private def confirmations = new PostgresMatchConfirmationRepository[IO](transactor)
  private def createMatch(record: MatchRecord): IO[Unit] = confirmations
    .confirm(record, None, record.createdAt)
    .flatMap(_.leftMap(error => new AssertionError(error.toString)).liftTo[IO]).void

  override protected def confirmationFixture(status: MatchDraftStatus): IO[ConfirmationFixture] =
    val draftId = MatchDraftId.unsafeFromString("draft-confirm-contract")
    val rec = sampleMatch("match-confirm-contract", 1)
    for
      _ <- seedPrereqs
      _ <- insertMatchDraft(draftId, now)
      _ <- sql"UPDATE match_drafts SET status = $status WHERE id = $draftId".update.run
        .transact(transactor)
    yield ConfirmationFixture(
      snapshot = MatchDraftConfirmation(draftId, now, None, None, None),
      matchId = rec.id,
      confirmedAt = now.plusSeconds(60),
      confirm = expected => confirmations.confirm(rec, Some(expected), now.plusSeconds(60)),
      readState =
        for
          saved <-
            sql"SELECT status, confirmed_match_id, updated_at FROM match_drafts WHERE id = $draftId"
              .query[(MatchDraftStatus, Option[MatchId], Instant)].unique.transact(transactor)
          found <- matches.find(rec.id)
        yield State(saved._1, saved._2, saved._3, found.nonEmpty),
    )

  /** Insert a complete prerequisite graph: game/map/season/held_event. */
  private def seedPrereqs: IO[Unit] =
    for
      _ <- gameTitles
        .createWithNextDisplayOrder(GameTitle(gameTitleId, "桃太郎電鉄ワールド", "world", 1, now))
      _ <- mapMasters
        .createWithNextDisplayOrder(MapMaster(mapMasterId, gameTitleId, "東日本編", 1, now))
      _ <- seasonMasters
        .createWithNextDisplayOrder(SeasonMaster(
          seasonMasterId,
          gameTitleId,
          "2024-spring",
          1,
          now
        ))
      _ <- heldEvents.create(HeldEvent(heldEventId, now))
    yield ()

  private def seedSecondTitle: IO[Unit] =
    for
      _ <- gameTitles.createWithNextDisplayOrder(
        GameTitle(secondGameTitleId, "桃太郎電鉄ワールド2", "world", 2, now)
      )
      _ <- mapMasters
        .createWithNextDisplayOrder(MapMaster(secondMapMasterId, secondGameTitleId, "西日本編", 1, now))
      _ <- seasonMasters
        .createWithNextDisplayOrder(
          SeasonMaster(secondSeasonMasterId, secondGameTitleId, "2025-spring", 1, now)
        )
    yield ()

  private def player(
      memberId: String,
      playOrder: Int,
      rank: Int,
      totalAssets: Int,
      revenue: Int,
  ): PlayerResult = playerWithIncidents(
    memberId = memberId,
    playOrder = playOrder,
    rank = rank,
    totalAssets = totalAssets,
    revenue = revenue,
    destination = 0,
    plusStation = 0,
  )

  private def playerWithIncidents(
      memberId: String,
      playOrder: Int,
      rank: Int,
      totalAssets: Int,
      revenue: Int,
      destination: Int,
      plusStation: Int,
  ): PlayerResult = PlayerResult.unsafeFromInts(
    memberId = MemberId.unsafeFromString(memberId),
    playOrder = playOrder,
    rank = rank,
    totalAssetsManYen = totalAssets,
    revenueManYen = revenue,
    incidents = IncidentCounts.unsafeFromInts(
      destination = destination,
      plusStation = plusStation,
      minusStation = 0,
      cardStation = 0,
      cardShop = 0,
      suriNoGinji = 0,
    ),
  )

  private def sampleMatch(id: String, matchNo: Int): MatchRecord = MatchRecord(
    id = MatchId.unsafeFromString(id),
    heldEventId = heldEventId,
    matchNoInEvent = MatchNoInEvent.unsafeFromInt(matchNo),
    gameTitleId = gameTitleId,
    layoutFamily = "world",
    seasonMasterId = seasonMasterId,
    ownerMemberId = MemberId.unsafeFromString("member_ponta"),
    mapMasterId = mapMasterId,
    playedAt = now,
    totalAssetsDraftId = None,
    revenueDraftId = None,
    incidentLogDraftId = None,
    players = FourPlayers(
      playerWithIncidents("member_ponta", 1, 1, 12000, 3000, destination = 5, plusStation = 2),
      player("member_akane_mami", 2, 2, 9000, 1500),
      player("member_otaka", 3, 3, 6500, 800),
      player("member_eu", 4, 4, 4000, 200),
    ),
    createdByAccountId = AccountId.unsafeFromString("account_ponta"),
    createdByMemberId = Some(MemberId.unsafeFromString("member_ponta")),
    createdAt = now,
  )

  test("create persists matches + 4 players + 24 incident rows atomically"):
    val rec = sampleMatch("match_001", 1)
    for
      _ <- seedPrereqs
      _ <- createMatch(rec)
      found <- matches.find(MatchId.unsafeFromString("match_001"))
    yield
      val got = found.getOrElse(fail("match_001 not found after create"))
      assertEquals(got.id, rec.id)
      assertEquals(got.players.toList.size, 4)
      assertEquals(got.players.byPlayOrder.map(_.playOrder.value), List(1, 2, 3, 4))
      assertEquals(got.players.toList.map(_.rank.value).sorted, List(1, 2, 3, 4))
      val ponta = got.players.toList.find(_.memberId == MemberId.unsafeFromString("member_ponta"))
        .get
      assertEquals(ponta.totalAssetsManYen.value, 12000)
      assertEquals(ponta.incidents.destination.value, 5)
      assertEquals(ponta.incidents.plusStation.value, 2)
      assertEquals(ponta.incidents.suriNoGinji.value, 0)

  test("fixed incident keys preserve every count with unrelated UUID master IDs"):
    val record = sampleMatch("match-incident-semantic-keys", 1)
    val countedPlayers = record.players.toList.zipWithIndex.map { case (p, index) =>
      val offset = index * 6
      p.copy(incidents =
        IncidentCounts.unsafeFromInts(
          destination = offset + 1,
          plusStation = offset + 2,
          minusStation = offset + 3,
          cardStation = offset + 4,
          cardShop = offset + 5,
          suriNoGinji = offset + 6,
        )
      )
    }
    val counted = record.copy(players = FourPlayers.fromTrustedRow(countedPlayers).toOption.get)
    val catalog = Resource.make(
      (for
        rows <- sql"SELECT id, key FROM incident_masters ORDER BY key"
          .query[(String, String)].to[List]
        replacements = rows.zipWithIndex.map { case ((id, key), index) =>
          (id, key, s"00000000-0000-4000-8000-${f"${index + 1}%012d"}")
        }
        _ <- replacements.traverse_ { case (id, _, replacement) =>
          sql"UPDATE incident_masters SET id = $replacement WHERE id = $id".update.run
        }
      yield replacements).transact(transactor)
    )(rows =>
      dbFixture().cleanup() *> rows.traverse_ { case (id, key, replacement) =>
        sql"UPDATE incident_masters SET id = $id, key = $key WHERE id = $replacement".update.run
          .transact(transactor)
      }
    )
    catalog.use { replacements =>
      for
        _ <- seedPrereqs
        _ <- createMatch(counted)
        found <- matches.find(counted.id)
        _ = assertEquals(found.map(_.players), Some(counted.players))
        storedIds <- sql"SELECT DISTINCT incident_master_id FROM match_incidents"
          .query[String].to[List].transact(transactor)
        _ = assertEquals(storedIds.toSet, replacements.map(_._3).toSet)
        _ <- matches.update(counted.id, MatchFixtures.update(record), now.plusSeconds(1))
        updated <- matches.find(counted.id)
        _ = assertEquals(updated.map(_.players), Some(record.players))
        _ <- sql"UPDATE incident_masters SET key = 'unrecognized' WHERE key = 'destination'"
          .update.run.transact(transactor)
        rejectedRead <- matches.find(counted.id).attempt
        rejected <- createMatch(counted.copy(
          id = MatchId.unsafeFromString("rejected-catalog"),
          matchNoInEvent = MatchNoInEvent.unsafeFromInt(2)
        )).attempt
        count <- sql"SELECT COUNT(*)::int FROM matches".query[Int].unique.transact(transactor)
      yield
        assert(rejectedRead.isLeft)
        assert(rejected.isLeft)
        assertEquals(count, 1)
    }

  test("confirmed-match mutations atomically advance title and match revisions with durable work"):
    val rec = sampleMatch("match_analysis_intent", 1)
    val moved = rec.copy(
      gameTitleId = secondGameTitleId,
      mapMasterId = secondMapMasterId,
      seasonMasterId = secondSeasonMasterId,
    )
    for
      _ <- seedPrereqs
      _ <- seedSecondTitle
      _ <- sql"""
        UPDATE series_analysis_title_states
        SET algorithm_version = 'series-analysis-v15',
            artifact_schema_version = 11,
            validation_contract_id = 'series-analysis-artifact-v11-full-validation-v2'
        WHERE game_title_id IN ($gameTitleId, $secondGameTitleId)
      """.update.run.transact(transactor)
      _ <- createMatch(rec)
      _ <- matches.update(moved.id, MatchFixtures.update(moved), now.plusSeconds(1))
      matchRevision <- sql"SELECT analysis_revision FROM matches WHERE id = ${rec.id}"
        .query[Long].unique.transact(transactor)
      deleted <- matches.delete(rec.id)
      titleRevisions <- sql"""
        SELECT game_title_id, input_revision
        FROM series_analysis_title_states
        WHERE game_title_id IN ($gameTitleId, $secondGameTitleId)
        ORDER BY game_title_id
      """.query[(GameTitleId, Long)].to[List].transact(transactor)
      counts <-
        sql"""
        SELECT
          (SELECT COUNT(*)::int FROM series_analysis_jobs WHERE status = 'queued'),
          (SELECT COUNT(*)::int FROM series_analysis_job_requests),
          (SELECT COUNT(*)::int FROM series_analysis_jobs WHERE status = 'queued' AND available_at <= now()),
          (SELECT COUNT(*)::int FROM matches WHERE id = ${rec.id}),
          (SELECT bool_and(validation_contract_id = 'series-analysis-artifact-v11-full-validation-v2') FROM series_analysis_jobs),
          (SELECT bool_and(validation_contract_id = 'series-analysis-artifact-v11-full-validation-v2') FROM series_analysis_job_requests)
      """.query[(Int, Int, Int, Int, Boolean, Boolean)].unique.transact(transactor)
    yield
      assertEquals(deleted, true)
      assertEquals(matchRevision, 1L)
      assertEquals(titleRevisions.toMap.get(gameTitleId), Some(2L))
      assertEquals(titleRevisions.toMap.get(secondGameTitleId), Some(2L))
      assertEquals(counts, (2, 4, 2, 0, true, true))

  List(
    (2, Some("series-analysis-artifact-v2-full-validation-v1")),
    (3, Some("series-analysis-artifact-v3-full-validation-v1")),
    (4, None),
    (4, Some("unsupported-validator")),
  ).foreach { case (version, contract) =>
    test(
      s"unsupported analysis contract rolls back confirmation and revision: $version / $contract"
    ):
      val record = sampleMatch("unsupported-analysis", 1)
      for
        _ <- seedPrereqs
        _ <- sql"""
          UPDATE series_analysis_title_states
          SET artifact_schema_version = $version, validation_contract_id = $contract
          WHERE game_title_id = $gameTitleId
        """.update.run.transact(transactor)
        result <- confirmations.confirm(record, None, now)
        revision <-
          sql"SELECT input_revision FROM series_analysis_title_states WHERE game_title_id = $gameTitleId"
            .query[Long].unique.transact(transactor)
        counts <-
          sql"""
          SELECT (SELECT COUNT(*)::int FROM matches),
                 (SELECT COUNT(*)::int FROM match_players),
                 (SELECT COUNT(*)::int FROM match_incidents),
                 (SELECT COUNT(*)::int FROM series_analysis_jobs),
                 (SELECT COUNT(*)::int FROM series_analysis_job_requests),
                 (SELECT COUNT(*)::int FROM series_analysis_jobs WHERE status = 'queued' AND available_at <= now())
        """.query[(Int, Int, Int, Int, Int, Int)].unique.transact(transactor)
      yield
        assertEquals(result, Left(AppError.AnalysisStateUnavailable()))
        assertEquals(revision, 0L)
        assertEquals(counts, (0, 0, 0, 0, 0, 0))
  }

  test(
    "held-event detail reads ordered results, notes and active drafts in one read-only snapshot"
  ):
    val detail = new PostgresHeldEventDetailReadModel[IO](transactor)
    val absentId = HeldEventId.unsafeFromString("held_absent")
    val otherId = HeldEventId.unsafeFromString("held_other")
    val body = MatchNoteBody.fromRequiredString("開催内の試合メモ\n2行目").toOption.get
    for
      _ <- seedPrereqs
      absent <- detail.find(absentId)
      empty <- detail.find(heldEventId)
      missingSummary <- detail.summary(absentId)
      emptySummary <- detail.summary(heldEventId)
      missingContext <- detail.recordContext(absentId)
      emptyContext <- detail.recordContext(heldEventId)
      _ <- heldEvents.create(HeldEvent(otherId, now))
      _ <- seedSecondTitle
      _ <- createMatch(sampleMatch("detail-second", 2).copy(
        gameTitleId = secondGameTitleId,
        seasonMasterId = secondSeasonMasterId,
        mapMasterId = secondMapMasterId,
      ))
      _ <- createMatch(sampleMatch("detail-first", 1))
      _ <- createMatch(sampleMatch("detail-other", 9).copy(heldEventId = otherId))
      _ <- matchNotes.replace(
        MatchId.unsafeFromString("detail-first"),
        MatchNoteVersion.Initial,
        Some(body),
        AccountId.unsafeFromString("account_ponta"),
        now.plusSeconds(1),
      )
      _ <- sql"""
        INSERT INTO match_drafts (
          id, held_event_id, match_no_in_event, status,
          created_by_account_id, created_by_member_id, created_at, updated_at
        ) VALUES
          ('detail-ready', $heldEventId, 4, 'draft_ready', 'account_ponta', 'member_ponta', $now, $now),
          ('detail-review', $heldEventId, 3, 'needs_review', 'account_ponta', 'member_ponta', $now, $now),
          ('detail-unnumbered', $heldEventId, NULL, 'ocr_running', 'account_ponta', 'member_ponta', $now, $now),
          ('detail-cancelled', $heldEventId, 90, 'cancelled', 'account_ponta', 'member_ponta', $now, $now),
          ('detail-confirmed', $heldEventId, 91, 'confirmed', 'account_ponta', 'member_ponta', $now, $now),
          ('detail-outside', $otherId, 92, 'draft_ready', 'account_ponta', 'member_ponta', $now, $now)
      """.update.run.transact(transactor)
      summary <- detail.summary(heldEventId)
      context <- detail.recordContext(heldEventId)
      snapshot <-
        assertReadSnapshot(xa => PostgresHeldEventDetailReadModel[IO](xa).find(heldEventId))
    yield
      assertEquals(absent, None)
      assertEquals(missingSummary, None)
      assertEquals(missingContext, None)
      assertEquals(emptySummary, Some(HeldEventSummary(HeldEvent(heldEventId, now), 0, 0, 1)))
      assertEquals(emptyContext, emptySummary.map(HeldEventRecordContext(_, None)))
      assertEquals(summary, Some(HeldEventSummary(HeldEvent(heldEventId, now), 2, 3, 5)))
      assertEquals(
        context,
        summary.map(HeldEventRecordContext(
          _,
          Some(HeldEventMatchSetup(secondGameTitleId, secondSeasonMasterId, secondMapMasterId))
        ))
      )
      assertEquals(empty.map(_.nextMatchNo), Some(1))
      assertEquals(empty.map(_.matches), Some(Nil))
      assertEquals(empty.map(_.drafts), Some(Nil))
      val result = snapshot.getOrElse(fail("held-event detail missing"))
      assertEquals(result.event, HeldEvent(heldEventId, now))
      assertEquals(result.matches.map(_.id.value), List("detail-first", "detail-second"))
      assertEquals(result.matches.map(_.noteBody), List(Some(body.value), None))
      assertEquals(result.matches.head.players.map(_.playOrder.value), List(1, 2, 3, 4))
      assertEquals(
        result.matches.head.players.map(_.totalAssetsManYen.value),
        List(12000, 9000, 6500, 4000)
      )
      assertEquals(
        result.drafts.map(_.id.value),
        List("detail-review", "detail-ready", "detail-unnumbered")
      )
      assertEquals(
        result.drafts.map(_.status),
        List(MatchDraftStatus.NeedsReview, MatchDraftStatus.DraftReady, MatchDraftStatus.OcrRunning)
      )
      assertEquals(
        result.matches.head.labels,
        MatchLabels(Some("桃太郎電鉄ワールド"), Some("2024-spring"), Some("東日本編"))
      )
      assertEquals(result.drafts.head.labels, MatchLabels.empty)
      assertEquals(result.nextMatchNo, 5)

  test("match display metadata and note attribution belong to the result snapshot"):
    val record = sampleMatch("display-snapshot", 1).copy(playedAt = now.plusSeconds(3600))
    val details = new PostgresMatchDetailReadModel[IO](transactor)
    val noteEditor = AccountId.unsafeFromString("account_akane_mami")
    for
      _ <- seedPrereqs
      _ <- createMatch(record)
      editorName <- sql"SELECT display_name FROM momo_login_accounts WHERE id = $noteEditor"
        .query[String].unique.transact(transactor)
      _ <- matchNotes.replace(
        record.id,
        MatchNoteVersion.Initial,
        MatchNoteBody.fromRequiredString("note").toOption,
        noteEditor,
        now.plusSeconds(1)
      )
      identity <- details.identity(record.id)
      missing <- details.identity(MatchId.unsafeFromString("missing-identity"))
      snapshot <- assertReadSnapshot(xa => PostgresMatchDetailReadModel[IO](xa).find(record.id))
    yield
      val detail = snapshot.getOrElse(fail("match detail missing"))
      assertEquals(detail.heldAt, Some(now))
      assertEquals(detail.record.playedAt, now.plusSeconds(3600))
      assertEquals(detail.labels, MatchLabels(Some("桃太郎電鉄ワールド"), Some("2024-spring"), Some("東日本編")))
      assertEquals(detail.record.note.updatedByAccountId, Some(noteEditor))
      assertEquals(detail.noteUpdatedByDisplayName, Some(editorName))
      assertEquals(
        identity,
        Some(MatchIdentity(
          record.id,
          record.matchNoInEvent,
          record.playedAt,
          Some("桃太郎電鉄ワールド"),
          Some("2024-spring"),
          gameTitleId = record.gameTitleId,
          mapMasterId = record.mapMasterId,
          analysisRevision = record.analysisRevision,
        ))
      )
      assertEquals(missing, None)

  test("match neighbours follow the complete global order and changed live records"):
    val details = new PostgresMatchDetailReadModel[IO](transactor)
    val bmpEvent = HeldEvent(HeldEventId.unsafeFromString("adjacent_\uE000"), now.plusSeconds(90))
    val supplementaryEvent =
      HeldEvent(HeldEventId.unsafeFromString("adjacent_\uD800\uDC00"), now.minusSeconds(90))
    val first = sampleMatch("adjacent-first", 1).copy(heldEventId = supplementaryEvent.id)
    val second = sampleMatch(
      "adjacent-second",
      1
    ).copy(heldEventId = bmpEvent.id, playedAt = now.plusNanos(1000))
    val gap = second.copy(
      id = MatchId.unsafeFromString("adjacent-gap"),
      matchNoInEvent = MatchNoInEvent.unsafeFromInt(3)
    )
    val otherScope = sampleMatch("adjacent-other-scope", 5).copy(
      heldEventId = supplementaryEvent.id,
      playedAt = now.plusNanos(1000),
      gameTitleId = secondGameTitleId,
      seasonMasterId = secondSeasonMasterId,
      mapMasterId = secondMapMasterId,
    )
    val last = sampleMatch("adjacent-last", 9).copy(playedAt = now.plusNanos(2000))
    val ordered = List(first, second, gap, otherScope, last)
    for
      _ <- seedPrereqs
      _ <- seedSecondTitle
      _ <- heldEvents.create(bmpEvent)
      _ <- heldEvents.create(supplementaryEvent)
      _ <- createMatch(first)
      single <- details.find(first.id)
      _ <- ordered.tail.reverse.traverse_(createMatch)
      all <- ordered.traverse(record => details.find(record.id))
      _ <- matches.delete(gap.id)
      afterDelete <- details.find(second.id)
      _ <- matches.update(
        otherScope.id,
        MatchFixtures.update(otherScope.copy(playedAt = now.minusNanos(1000))),
        now
      )
      afterMove <- details.find(first.id)
      missing <- details.find(gap.id)
    yield
      assertEquals(single.map(_.navigation), Some(RecordNavigation(None, None)))
      all.zipWithIndex.foreach { case (detail, index) =>
        val navigation = detail.getOrElse(fail("match missing")).navigation
        assertEquals(navigation.previous.map(_.matchId), ordered.lift(index - 1).map(_.id))
        assertEquals(navigation.next.map(_.matchId), ordered.lift(index + 1).map(_.id))
      }
      assertEquals(
        all.head.flatMap(_.navigation.next),
        Some(AdjacentMatch(
          second.id,
          bmpEvent.id,
          second.playedAt,
          bmpEvent.heldAt,
          second.matchNoInEvent
        ))
      )
      assertEquals(afterDelete.flatMap(_.navigation.next).map(_.matchId), Some(otherScope.id))
      assertEquals(afterMove.flatMap(_.navigation.previous).map(_.matchId), Some(otherScope.id))
      assertEquals(missing, None)

  test("held-event neighbours include empty events and agree with the list read model"):
    val details = new PostgresHeldEventDetailReadModel[IO](transactor)
    val reader = new PostgresHeldEventListReadModel[IO](transactor)
    val bmp = HeldEvent(HeldEventId.unsafeFromString("neighbour_\uE000"), now)
    val supplementary = HeldEvent(HeldEventId.unsafeFromString("neighbour_\uD800\uDC00"), now)
    val later = HeldEvent(HeldEventId.unsafeFromString("neighbour_A"), now.plusNanos(1000))
    val ordered = List(bmp, supplementary, later)
    for
      _ <- heldEvents.create(bmp)
      single <- details.find(bmp.id)
      _ <- heldEvents.create(later)
      _ <- heldEvents.create(supplementary)
      all <- ordered.traverse(event => details.find(event.id))
      list <- reader.list(
        HeldEventListSearchCriteria.empty,
        HeldEventListSort.HeldDesc,
        PageRequest(1, 10)
      )
    yield
      assertEquals(single.map(_.navigation), Some(RecordNavigation(None, None)))
      all.zipWithIndex.foreach { case (detail, index) =>
        val value = detail.getOrElse(fail("event missing"))
        assertEquals(value.navigation.previous, ordered.lift(index - 1))
        assertEquals(value.navigation.next, ordered.lift(index + 1))
        assertEquals(value.matches, Nil)
        assertEquals(value.drafts, Nil)
      }
      assertEquals(list.page.items.map(_.event.id), ordered.reverse.map(_.id))

  test("held-event pages project only their scopes while totals cover all matching events"):
    val latestId = HeldEventId.unsafeFromString("held_latest")
    val emptyId = HeldEventId.unsafeFromString("held_empty")
    val reader = new PostgresHeldEventListReadModel[IO](transactor)
    for
      _ <- seedPrereqs
      _ <- seedSecondTitle
      _ <- heldEvents.create(HeldEvent(latestId, now.plusSeconds(7200)))
      _ <- heldEvents.create(HeldEvent(emptyId, now.plusSeconds(3600)))
      _ <- createMatch(sampleMatch("held-list-first", 1))
      _ <- createMatch(sampleMatch("held-list-third", 3))
      _ <- createMatch(sampleMatch("held-list-other", 1).copy(
        heldEventId = latestId,
        gameTitleId = secondGameTitleId,
        seasonMasterId = secondSeasonMasterId,
        mapMasterId = secondMapMasterId,
      ))
      _ <- sql"""
        INSERT INTO match_drafts (
          id, held_event_id, match_no_in_event, status, game_title_id, season_master_id,
          created_by_account_id, created_at, updated_at
        ) VALUES
          ('held-list-ready', $heldEventId, 7, 'draft_ready', $gameTitleId, $seasonMasterId, 'account_ponta', $now, $now),
          ('held-list-partial', $heldEventId, 5, 'needs_review', $gameTitleId, NULL, 'account_ponta', $now, $now),
          ('held-list-no-scope', $heldEventId, 9, 'draft_ready', NULL, NULL, 'account_ponta', $now, $now),
          ('held-list-no-number', $heldEventId, NULL, 'ocr_running', NULL, NULL, 'account_ponta', $now, $now),
          ('held-list-cancelled', $heldEventId, 99, 'cancelled', $gameTitleId, $seasonMasterId, 'account_ponta', $now, $now),
          ('held-list-confirmed', $heldEventId, 100, 'confirmed', $gameTitleId, $seasonMasterId, 'account_ponta', $now, $now)
      """.update.run.transact(transactor)
      latest <- assertReadSnapshot(xa =>
        PostgresHeldEventListReadModel[IO](xa).list(
          HeldEventListSearchCriteria.empty,
          HeldEventListSort.HeldDesc,
          PageRequest(1, 1)
        )
      )
      empty <- reader.list(
        HeldEventListSearchCriteria.empty,
        HeldEventListSort.HeldDesc,
        PageRequest(2, 1)
      )
      beyond <- reader.list(
        HeldEventListSearchCriteria.empty,
        HeldEventListSort.HeldDesc,
        PageRequest(4, 1)
      )
      filtered <- reader.list(
        HeldEventListSearchCriteria(gameTitleId = Some(gameTitleId)),
        HeldEventListSort.HeldDesc,
        PageRequest(1, 20),
      )
      missing <- reader.list(
        HeldEventListSearchCriteria(noteQuery = Some("absent")),
        HeldEventListSort.HeldDesc,
        PageRequest(1, 20),
      )
      third <- reader.list(
        HeldEventListSearchCriteria.empty,
        HeldEventListSort.HeldDesc,
        PageRequest(3, 1)
      )
    yield
      assertEquals(latest.page.totalItems, 3)
      assert(latest.page.hasNextPage)
      assertEquals(latest.totalMatchCount, 3)
      assertEquals(latest.page.items.map(_.event.id), List(latestId))
      assertEquals(
        latest.page.items.flatMap(_.scopes).map(_.gameTitleName),
        List(Some("桃太郎電鉄ワールド2"))
      )
      assertEquals(
        empty.page.items.map(item => (item.matchCount, item.draftCount, item.nextMatchNo)),
        List((0, 0, 1))
      )
      assertEquals(beyond.page.items, Nil)
      assertEquals(beyond.totalMatchCount, 3)
      assertEquals(filtered.page.totalItems, 1)
      assertEquals(filtered.totalMatchCount, 2)
      assertEquals(missing.page.items, Nil)
      assertEquals(missing.totalMatchCount, 0)
      val current = third.page.items.headOption.getOrElse(fail("held event missing"))
      assertEquals(current.event.id, heldEventId)
      assertEquals((current.matchCount, current.draftCount, current.nextMatchNo), (2, 4, 10))
      assertEquals(current.scopes.map(_.gameTitleName), List(Some("桃太郎電鉄ワールド"), Some("桃太郎電鉄ワールド")))
      assertEquals(current.scopes.map(_.seasonName), List(None, Some("2024-spring")))

  test("held-event detail rejects missing players instead of emitting a partial lineup"):
    val record = sampleMatch("detail-missing-player", 1)
    for
      _ <- seedPrereqs
      _ <- createMatch(record)
      _ <- sql"DELETE FROM match_incidents WHERE match_id = ${record.id}".update.run.transact(
        transactor
      )
      _ <-
        sql"DELETE FROM match_players WHERE match_id = ${record.id} AND play_order = 4".update.run.transact(
          transactor
        )
      result <- new PostgresHeldEventDetailReadModel[IO](transactor).find(heldEventId).attempt
    yield result match
      case Left(_: PostgresDataIntegrityException) => ()
      case other => fail(s"expected data integrity failure, got $other")

  test("note replacement is versioned without advancing analysis state or jobs"):
    val record = sampleMatch("match_note_versioned", 1)
    val accountId = AccountId.unsafeFromString("account_ponta")
    val body = MatchNoteBody.fromRequiredString("終盤のカード交換が決め手").toOption.get
    for
      _ <- seedPrereqs
      _ <- createMatch(record)
      before <- sql"""
        SELECT
          analysis_revision,
          (SELECT input_revision FROM series_analysis_title_states WHERE game_title_id = $gameTitleId),
          (SELECT COUNT(*)::int FROM series_analysis_jobs WHERE status = 'queued' AND available_at <= now())
        FROM matches WHERE id = ${record.id}
      """.query[(Long, Long, Int)].unique.transact(transactor)
      first <- matchNotes.replace(
        record.id,
        MatchNoteVersion.Initial,
        Some(body),
        accountId,
        now.plusSeconds(1),
      )
      stale <- matchNotes.replace(
        record.id,
        MatchNoteVersion.Initial,
        Some(body),
        accountId,
        now.plusSeconds(2),
      )
      noOp <- matchNotes.replace(
        record.id,
        MatchNoteVersion.Initial.next,
        Some(body),
        accountId,
        now.plusSeconds(3),
      )
      deleted <- matchNotes.replace(
        record.id,
        MatchNoteVersion.Initial.next,
        None,
        accountId,
        now.plusSeconds(4),
      )
      found <- matches.find(record.id)
      after <- sql"""
        SELECT
          analysis_revision,
          (SELECT input_revision FROM series_analysis_title_states WHERE game_title_id = $gameTitleId),
          (SELECT COUNT(*)::int FROM series_analysis_jobs WHERE status = 'queued' AND available_at <= now())
        FROM matches WHERE id = ${record.id}
      """.query[(Long, Long, Int)].unique.transact(transactor)
    yield
      first match
        case momo.api.repositories.ReplaceMatchNoteResult.Updated(note) =>
          assertEquals(note.body.map(_.value), Some(body.value))
        case other => fail(s"expected Updated, got $other")
      assertEquals(stale, momo.api.repositories.ReplaceMatchNoteResult.VersionConflict)
      noOp match
        case momo.api.repositories.ReplaceMatchNoteResult.Unchanged(note) =>
          assertEquals(note.version, MatchNoteVersion.Initial.next)
        case other => fail(s"expected Unchanged, got $other")
      deleted match
        case momo.api.repositories.ReplaceMatchNoteResult.Updated(note) =>
          assertEquals(note.body, None)
        case other => fail(s"expected Updated, got $other")
      assertEquals(found.flatMap(_.note.body).map(_.value), None)
      assertEquals(found.map(_.note.version), Some(MatchNoteVersion.Initial.next.next))
      assertEquals(after, before)

  test("export projection ranks full parent history but loads only selected children"):
    val laterSeasonId = SeasonMasterId.unsafeFromString("season_2024_later")
    val records = (1 to 4).toList.map { index =>
      val playedAt = index match
        case 1 => now.plusMillis(1).plusNanos(800000)
        case 2 => now.plusMillis(1).plusNanos(100000)
        case _ => now.plusSeconds(index.toLong)
      sampleMatch(s"match_export_$index", index).copy(
        seasonMasterId = if index <= 2 then seasonMasterId else laterSeasonId,
        playedAt = playedAt,
        createdAt = now.plusSeconds(index.toLong),
      )
    }
    for
      _ <- seedPrereqs
      _ <- seedSecondTitle
      _ <- createMatch(sampleMatch("match_export_other_title", 5).copy(
        gameTitleId = secondGameTitleId,
        mapMasterId = secondMapMasterId,
        seasonMasterId = secondSeasonMasterId,
        playedAt = now.minusSeconds(10),
      ))
      _ <- seasonMasters.createWithNextDisplayOrder(
        SeasonMaster(laterSeasonId, gameTitleId, "2024-later", 2, now)
      )
      _ <- records.traverse_(createMatch)
      _ <- sql"DELETE FROM match_incidents WHERE match_id = ${records.head.id}".update.run
        .transact(transactor)
      _ <- sql"DELETE FROM match_players WHERE match_id = ${records.head.id}".update.run
        .transact(transactor)
      single <- assertReadSnapshot(xa =>
        PostgresMatchExportsRepository[IO](xa).project(MatchExportsRepository.Selection(
          matchId = Some(records.last.id),
          limit = 2,
        ))
      )
      sameMillisecond <- matchExports.project(
        MatchExportsRepository.Selection(matchId = Some(records(1).id), limit = 2)
      )
      other <- matchExports.project(MatchExportsRepository.Selection(
        seasonMasterId = Some(secondSeasonMasterId),
        limit = 2,
      ))
      absent <- matchExports.project(MatchExportsRepository.Selection(
        matchId = Some(MatchId.unsafeFromString("absent-export-match")),
        limit = 2,
      ))
      recent <- matchExports.project(
        MatchExportsRepository.Selection(limit = 2)
      )
    yield
      assertEquals(other.map(row => row.seasonNo -> row.gameTitleMatchNo), List.fill(4)(1 -> 1))
      assertEquals(absent, Nil)
      assertEquals(single.map(_.playedAt).distinct, List(records.last.playedAt))
      assertEquals(single.map(_.seasonNo), List.fill(4)(2))
      assertEquals(single.map(_.gameTitleMatchNo), List.fill(4)(4))
      assertEquals(single.map(_.playOrder), List(1, 2, 3, 4))
      assertEquals(single.map(_.seasonName).distinct, List("2024-later"))
      assertEquals(single.map(_.mapName).distinct, List("東日本編"))
      assertEquals(single.map(_.ownerName).distinct, List("ぽんた"))
      assertEquals(single.head.playerName, "ぽんた")
      assertEquals(single.head.incidents.destination.value, 5)
      assertEquals(sameMillisecond.map(_.seasonNo), List.fill(4)(2))
      assertEquals(sameMillisecond.map(_.gameTitleMatchNo), List.fill(4)(2))
      assertEquals(recent.map(_.playedAt).distinct, records.takeRight(2).map(_.playedAt))
      assertEquals(recent.map(_.seasonNo), List.fill(4)(1) ++ List.fill(4)(2))
      assertEquals(recent.map(_.gameTitleMatchNo), List.fill(4)(3) ++ List.fill(4)(4))

  test("legacy oversized labels reject bounded views but do not block unrelated export selections"):
    val oversized = sampleMatch("export_budget_a", 1)
    val bounded = sampleMatch("export_budget_z", 2).copy(
      gameTitleId = secondGameTitleId,
      mapMasterId = secondMapMasterId,
      seasonMasterId = secondSeasonMasterId,
    )
    for
      _ <- seedPrereqs
      _ <- seedSecondTitle
      _ <- createMatch(oversized)
      _ <- createMatch(bounded)
      _ <- sql"UPDATE season_masters SET name = repeat('x', 4096) WHERE id = $seasonMasterId"
        .update.run.transact(transactor)
      rejectedExport <- matchExports.project(
        MatchExportsRepository.Selection(matchId = Some(oversized.id), limit = 1)
      ).attempt
      acceptedExport <- matchExports.project(
        MatchExportsRepository.Selection(matchId = Some(bounded.id), limit = 1)
      )
      // Both timestamps tie. The preflight and materialization must select the same stable row.
      tiedSelection <- matchExports.project(MatchExportsRepository.Selection(limit = 1))
      rejectedDetail <- PostgresHeldEventDetailReadModel[IO](transactor).find(heldEventId).attempt
      rejectedEvents <- PostgresHeldEventListReadModel[IO](transactor)
        .list(
          HeldEventListSearchCriteria.empty,
          HeldEventListSort.HeldDesc,
          PageRequest(1, 20)
        ).attempt
      rejectedMatches <- PostgresMatchListReadModel[IO](transactor)
        .list(MatchListReadModel.Filter(heldEventId = Some(heldEventId))).attempt
      acceptedMatches <- PostgresMatchListReadModel[IO](transactor)
        .list(MatchListReadModel.Filter(gameTitleId = Some(secondGameTitleId)))
    yield
      assertAppException(rejectedExport, "PAYLOAD_TOO_LARGE", "oversized stored text")
      assertEquals(acceptedExport.size, 4)
      assertEquals(tiedSelection, acceptedExport)
      assertAppException(rejectedDetail, "PAYLOAD_TOO_LARGE", "oversized stored text")
      assertAppException(rejectedEvents, "PAYLOAD_TOO_LARGE", "oversized stored text")
      assertAppException(rejectedMatches, "PAYLOAD_TOO_LARGE", "oversized stored text")
      assertEquals(acceptedMatches.items.size, 1)

  test("existsMatchNo reflects inserted rows"):
    for
      _ <- seedPrereqs
      empty <- matches.existsMatchNo(heldEventId, MatchNoInEvent.unsafeFromInt(1))
      _ <- createMatch(sampleMatch("match_001", 1))
      _ <- createMatch(sampleMatch("match_003", 3))
      ex1 <- matches.existsMatchNo(heldEventId, MatchNoInEvent.unsafeFromInt(1))
      ex2 <- matches.existsMatchNo(heldEventId, MatchNoInEvent.unsafeFromInt(2))
    yield
      assertEquals(empty, false)
      assertEquals(ex1, true)
      assertEquals(ex2, false)

  test("update changes parent fields and replaces child player rows without deleting the match"):
    val rec = sampleMatch("match_001", 1)
    val updated = rec.copy(
      matchNoInEvent = MatchNoInEvent.unsafeFromInt(2),
      players = FourPlayers(
        playerWithIncidents("member_ponta", 1, 4, 1000, 100, destination = 0, plusStation = 0),
        player("member_akane_mami", 2, 3, 2000, 200),
        player("member_otaka", 3, 2, 3000, 300),
        player("member_eu", 4, 1, 4000, 400),
      ),
    )
    for
      _ <- seedPrereqs
      _ <- createMatch(rec)
      _ <- matches.update(updated.id, MatchFixtures.update(updated), now.plusSeconds(60))
      found <- matches.find(rec.id)
    yield
      val got = found.getOrElse(fail("match_001 not found after update"))
      assertEquals(got.id, rec.id)
      assertEquals(got.createdAt, rec.createdAt)
      assertEquals(got.matchNoInEvent.value, 2)
      assertEquals(
        got.players.toList.sortBy(_.rank.value).map(_.memberId.value),
        List("member_eu", "member_otaka", "member_akane_mami", "member_ponta"),
      )
      val ponta = got.players.toList.find(_.memberId == MemberId.unsafeFromString("member_ponta"))
        .get
      assertEquals(ponta.totalAssetsManYen.value, 1000)
      assertEquals(ponta.incidents.destination.value, 0)

  test("a waiting stale edit conflicts, preserves the committed edit and note, and can refresh"):
    val rec = sampleMatch("match_concurrent_update", 1)
    val precedingRef = OcrDraftId.unsafeFromString("preceding-total-assets")
    val requestedRef = OcrDraftId.unsafeFromString("requested-revenue")
    val note = MatchNoteBody.fromRequiredString("Concurrent note").toOption.get
    val revisions = sql"""
      SELECT m.analysis_revision, s.input_revision,
        (SELECT COUNT(*) FROM series_analysis_job_requests WHERE game_title_id = $gameTitleId)
      FROM matches m
      JOIN series_analysis_title_states s ON s.game_title_id = m.game_title_id
      WHERE m.id = ${rec.id}
    """.query[(Long, Long, Long)].unique.transact(transactor)
    for
      _ <- seedPrereqs
      _ <- createMatch(rec)
      before <- revisions
      ready <- Deferred[IO, Unit]
      save <- Deferred[IO, Unit]
      usecase = UpdateMatch[IO](
        heldEvents,
        matches,
        gameTitles,
        mapMasters,
        seasonMasters,
        ready.complete(()).void *> save.get.as(now.plusSeconds(3)),
        IO.pure(rec.players.toList.map(_.memberId).toSet),
      )
      command = UpdateMatchCommand(
        rec.heldEventId,
        rec.matchNoInEvent.value,
        rec.gameTitleId,
        rec.seasonMasterId,
        rec.ownerMemberId,
        rec.mapMasterId,
        rec.playedAt,
        MatchDraftRefs(None, Some(requestedRef), None),
        MatchFixtures.defaultPlayerInputs(MatchFixtures.DbMemberValues),
        rec.analysisRevision,
      )
      result <- usecase.run(rec.id, command).background.use { completed =>
        val awaitReady = IO.race(ready.get, completed.flatMap(_.embedNever)).flatMap {
          case Left(_) => IO.unit
          case Right(result) => IO.raiseError(new AssertionError(
              s"update completed before reaching the concurrent-write barrier: $result"
            ))
        }
        awaitReady *> Resource.fromAutoCloseable(IO.blocking(dataSource.getConnection))
          .use { connection =>
            val xa = Transactor.fromConnection[IO](connection, None)
            (for
              _ <- IO.blocking(connection.setAutoCommit(false))
              _ <- xa.rawTrans.apply(PostgresMatches.alg.update(
                rec.id,
                MatchFixtures.update(rec).copy(totalAssetsDraftId = Some(precedingRef)),
                now.plusSeconds(1),
              ))
              _ <- xa.rawTrans.apply(PostgresMatchNotes.replace(
                rec.id,
                MatchNoteVersion.Initial,
                Some(note),
                rec.createdByAccountId,
                now.plusSeconds(2),
              ))
              blocker <- xa.rawTrans.apply(sql"SELECT pg_backend_pid()".query[Int].unique)
              _ <- save.complete(())
              _ <- awaitBackendBlockedBy(blocker)
              _ <- IO.blocking(connection.commit())
              saved <- completed.flatMap(_.embedNever)
            yield saved).guarantee(IO.blocking(connection.rollback()))
          }
      }
      persisted <- matches.find(rec.id)
      after <- revisions
      refreshed <- usecase.run(rec.id, command.copy(expectedVersion = after._1))
    yield
      assertEquals(result, Left(AppError.Conflict("The match changed. Refresh before saving.")))
      val committed = persisted.getOrElse(fail("committed match disappeared"))
      assertEquals(committed.totalAssetsDraftId, Some(precedingRef))
      assertEquals(committed.revenueDraftId, rec.revenueDraftId)
      assertEquals(committed.players, rec.players)
      assertEquals(committed.note.body, Some(note))
      assertEquals(committed.note.version, MatchNoteVersion.Initial.next)
      assertEquals(after, (before._1 + 1, before._2 + 1, before._3 + 1))
      val saved = refreshed.fold(error => fail(s"refreshed update rejected: $error"), identity)
      assertEquals(saved.totalAssetsDraftId, Some(precedingRef))
      assertEquals(saved.revenueDraftId, Some(requestedRef))
      assertEquals(saved.note, committed.note)
      assertEquals(saved.analysisRevision, committed.analysisRevision + 1)

  test("a note-only edit preserves the version used to save a match result"):
    val rec = sampleMatch("match_separate_note", 1)
    val body = MatchNoteBody.fromRequiredString("Separate note").toOption.get
    for
      _ <- seedPrereqs
      _ <- createMatch(rec)
      _ <- PostgresMatchNotes.replace(
        rec.id,
        MatchNoteVersion.Initial,
        Some(body),
        rec.createdByAccountId,
        now.plusSeconds(1)
      ).transact(transactor)
      result <- matches.update(
        rec.id,
        MatchFixtures.update(rec.copy(matchNoInEvent = MatchNoInEvent.unsafeFromInt(2))),
        now.plusSeconds(2)
      )
    yield
      val saved = result.fold(error => fail(error.toString), identity)
      assertEquals(saved.analysisRevision, rec.analysisRevision + 1)
      assertEquals(saved.note.version, MatchNoteVersion.Initial.next)
      assertEquals(saved.note.body, Some(body))

  test("equivalent player order and timestamp precision leave the stored result untouched"):
    val rec = sampleMatch("match-unchanged", 1).copy(playedAt = now.plusNanos(999999800L))
    val players = rec.players
    val same = rec.copy(players = FourPlayers(players.p4, players.p3, players.p2, players.p1))
    val state = sql"""SELECT m.updated_at, s.input_revision,
        (SELECT COUNT(*)::int FROM series_analysis_job_requests)
      FROM matches m JOIN series_analysis_title_states s ON s.game_title_id = m.game_title_id
      WHERE m.id = ${rec.id}""".query[(Instant, Long, Int)].unique.transact(transactor)
    for
      _ <- seedPrereqs
      _ <- createMatch(rec)
      stored <- matches.find(rec.id)
      before <- state
      saved <- matches.update(rec.id, MatchFixtures.update(same), now.plusSeconds(10))
      after <- state
    yield
      assertEquals(stored.map(_.playedAt), Some(now.plusSeconds(1)))
      assertEquals(saved.toOption, stored)
      assertEquals(after, before)

  test("update maps concurrently missing match to NotFound"):
    val rec = sampleMatch("match_missing_update", 1)
    for
      _ <- seedPrereqs
      result <- matches.update(rec.id, MatchFixtures.update(rec), now.plusSeconds(60))
    yield assertEquals(result, Left(AppError.NotFound("match", rec.id.value)))

  test("update rejects a disappearing prerequisite without changing players or analysis work"):
    val rec = sampleMatch("match_missing_reference_update", 1)
    val disappearingEventId = HeldEventId.unsafeFromString("held_disappearing_update")
    val analysisState =
      sql"""
      SELECT m.analysis_revision, s.input_revision,
             (SELECT COUNT(*)::int FROM series_analysis_jobs WHERE status = 'queued' AND available_at <= now())
      FROM matches m
      JOIN series_analysis_title_states s ON s.game_title_id = m.game_title_id
      WHERE m.id = ${rec.id}
    """.query[(Long, Long, Int)].unique.transact(transactor)
    for
      _ <- seedPrereqs
      _ <- createMatch(rec)
      _ <- heldEvents.create(HeldEvent(disappearingEventId, now))
      expected <- matches.find(rec.id)
      before <- analysisState
      _ <- sql"DELETE FROM held_events WHERE id = $disappearingEventId".update.run
        .transact(transactor)
      result <- matches.update(
        rec.id,
        MatchFixtures.update(rec.copy(heldEventId = disappearingEventId)),
        now.plusSeconds(60)
      )
      persisted <- matches.find(rec.id)
      after <- analysisState
    yield
      assert(result match
        case Left(AppError.Conflict(_)) => true
        case _ => false)
      assertEquals(persisted, expected)
      assertEquals(after, before)

  test("a concurrent confirmation reserves the number before an edit can use it"):
    val edited = sampleMatch("match-edit-before-conflict", 2)
    val confirmed = sampleMatch("match-winning-number", 1)
    for
      _ <- seedPrereqs
      _ <- createMatch(edited)
      (first, second) <- commitWhileBlocked(
        xa => PostgresMatchConfirmationRepository[IO](xa).confirm(confirmed, None, now),
        matches.update(
          edited.id,
          MatchFixtures.update(edited.copy(matchNoInEvent = confirmed.matchNoInEvent)),
          now.plusSeconds(1)
        )
      )
      persisted <- matches.find(edited.id)
    yield
      assertEquals(first, Right(MatchConfirmationResult.Confirmed))
      assertEquals(
        second,
        Left(AppError.Conflict(
          "matchNoInEvent 1 already exists for held event held_2026_04_30."
        ))
      )
      assertEquals(persisted.map(_.matchNoInEvent), Some(edited.matchNoInEvent))

  test("reusing a match ID for another number propagates the original database failure"):
    val original = sampleMatch("reused-match-id", 1)
    val other = original.copy(matchNoInEvent = MatchNoInEvent.unsafeFromInt(2))
    for
      _ <- seedPrereqs
      _ <- createMatch(original)
      failed <- confirmations.confirm(other, None, now.plusSeconds(1)).attempt
      persisted <- matches.find(original.id)
    yield
      failed match
        case Left(error: SQLException) => assertEquals(error.getSQLState, "23505")
        case _ => fail("The match ID conflict must propagate as a database failure.")
      assertEquals(persisted.map(_.matchNoInEvent), Some(original.matchNoInEvent))

  test("a match number conflict preserves the draft and source image for a corrected confirmation"):
    val existing = sampleMatch("match_confirm_rollback_existing", 1)
    val conflicting = sampleMatch("match_confirm_rollback_conflicting", 1)
    val draftId = MatchDraftId.unsafeFromString("match-draft-confirm-rollback")
    val imageId = ImageId.unsafeFromString("image-confirm-rollback")
    val snapshot = MatchDraftConfirmation(
      draftId = draftId,
      updatedAt = now,
      totalAssetsDraftId = None,
      revenueDraftId = None,
      incidentLogDraftId = None,
    )
    val persistedState =
      sql"""
      SELECT d.status,
             d.confirmed_match_id,
             d.source_images_retained_until,
             d.source_images_deleted_at,
             s.status,
             s.delete_pending_at,
             (SELECT COUNT(*)::int FROM matches),
             (SELECT COUNT(*)::int FROM series_analysis_jobs WHERE status = 'queued' AND available_at <= now())
      FROM match_drafts d
      JOIN source_images s ON s.id = d.total_assets_image_id
      WHERE d.id = $draftId
    """.query[
        (
            MatchDraftStatus,
            Option[MatchId],
            Option[Instant],
            Option[Instant],
            String,
            Option[Instant],
            Int,
            Int,
        )
      ].unique.transact(transactor)
    for
      _ <- seedPrereqs
      _ <- createMatch(existing)
      _ <- insertSourceImage(imageId)
      _ <- insertMatchDraft(draftId, now, Some(imageId))
      _ <- ResultNotificationFixture.seed("match_draft", draftId.value, now).transact(transactor)
      notificationBefore <- ResultNotificationFixture.state(transactor)
      before <- persistedState
      result <- confirmations.confirm(conflicting, Some(snapshot), now.plusSeconds(2))
      after <- persistedState
      conflictingMatch <- matches.find(conflicting.id)
      notificationAfter <- ResultNotificationFixture.state(transactor)
      corrected = conflicting.copy(matchNoInEvent = MatchNoInEvent.unsafeFromInt(2))
      retried <- confirmations.confirm(corrected, Some(snapshot), now.plusSeconds(3))
      saved <- matches.find(corrected.id)
      linked <- draftStatus(draftId)
    yield
      assertEquals(
        result,
        Left(AppError.Conflict(
          "matchNoInEvent 1 already exists for held event held_2026_04_30."
        )),
      )
      assertEquals(after, before)
      assertEquals(
        after,
        (MatchDraftStatus.DraftReady, None, None, None, "AVAILABLE", None, 1, 1),
      )
      assertEquals(conflictingMatch, None)
      assertEquals(notificationAfter, notificationBefore)
      assertEquals(retried, Right(MatchConfirmationResult.Confirmed))
      assertEquals(saved.map(_.matchNoInEvent), Some(corrected.matchNoInEvent))
      assertEquals(linked, (MatchDraftStatus.Confirmed, Some(corrected.id)))

  test("confirmation rolls back source deletion when a prerequisite disappears"):
    val disappearingEventId = HeldEventId.unsafeFromString("held_disappearing_confirm")
    val rec = sampleMatch("match_missing_reference_confirm", 1)
      .copy(heldEventId = disappearingEventId)
    val draftId = MatchDraftId.unsafeFromString("match-draft-missing-reference-confirm")
    val imageId = ImageId.unsafeFromString("image-missing-reference-confirm")
    val snapshot = MatchDraftConfirmation(draftId, now, None, None, None)
    val persistedState =
      sql"""
      SELECT d.status, d.source_images_deleted_at, s.status, s.delete_pending_at,
             (SELECT COUNT(*)::int FROM matches),
             (SELECT COUNT(*)::int FROM series_analysis_jobs WHERE status = 'queued' AND available_at <= now())
      FROM match_drafts d
      JOIN source_images s ON s.id = d.total_assets_image_id
      WHERE d.id = $draftId
    """.query[(MatchDraftStatus, Option[Instant], String, Option[Instant], Int, Int)]
        .unique.transact(transactor)
    for
      _ <- seedPrereqs
      _ <- heldEvents.create(HeldEvent(disappearingEventId, now))
      _ <- insertSourceImage(imageId)
      _ <- insertMatchDraft(draftId, now, Some(imageId))
      _ <- ResultNotificationFixture.seed("match_draft", draftId.value, now).transact(transactor)
      notificationBefore <- ResultNotificationFixture.state(transactor)
      before <- persistedState
      _ <- sql"DELETE FROM held_events WHERE id = $disappearingEventId".update.run
        .transact(transactor)
      result <- confirmations.confirm(rec, Some(snapshot), now.plusSeconds(2))
      after <- persistedState
      notificationAfter <- ResultNotificationFixture.state(transactor)
    yield
      assert(result match
        case Left(AppError.Conflict(_)) => true
        case _ => false)
      assertEquals(after, before)
      assertEquals(notificationAfter, notificationBefore)

  test("competing confirmations of one draft persist one match and one analysis request"):
    val draftId = MatchDraftId.unsafeFromString("match-draft-confirm-success")
    val rec = sampleMatch("match_confirm_success", 1)
    val competing = sampleMatch("match_confirm_competing", 2)
    val snapshot = MatchDraftConfirmation(draftId, now, None, None, None)
    for
      _ <- seedPrereqs
      _ <- insertMatchDraft(draftId, now)
      _ <- ResultNotificationFixture.seed("match_draft", draftId.value, now).transact(transactor)
      (confirmed, rejected) <- commitWhileBlocked(
        xa =>
          PostgresMatchConfirmationRepository[IO](xa)
            .confirm(rec, Some(snapshot), now.plusSeconds(2)),
        confirmations.confirm(competing, Some(snapshot), now.plusSeconds(3)),
      )
      found <- matches.find(rec.id)
      other <- matches.find(competing.id)
      status <- draftStatus(draftId)
      notification <- ResultNotificationFixture.state(transactor)
      analysisIntent <- sql"""
        SELECT s.input_revision,
               s.pending_work,
               j.input_revision,
               j.status,
               j.trigger,
               r.status,
               r.assigned_job_id = j.id
        FROM series_analysis_title_states s
        JOIN series_analysis_jobs j ON j.game_title_id = s.game_title_id
        JOIN series_analysis_job_requests r ON r.assigned_job_id = j.id
        WHERE s.game_title_id = ${rec.gameTitleId}
      """.query[(Long, Boolean, Long, String, String, String, Boolean)].unique
        .transact(transactor)
    yield
      assertEquals(notification, ResultNotificationFixture.cancelled("draft_unavailable"))
      assertEquals(confirmed, Right(MatchConfirmationResult.Confirmed))
      assertEquals(rejected, Right(MatchConfirmationResult.DraftSnapshotMismatch))
      assertEquals(found.map(_.id), Some(rec.id))
      assertEquals(other, None)
      assertEquals(status, (MatchDraftStatus.Confirmed, Some(rec.id)))
      assertEquals(
        analysisIntent,
        (1L, true, 1L, "queued", "match_mutation", "pending", true),
      )

  test("confirmation returns with inaccessible source images until reconciliation frees storage"):
    val draftId = MatchDraftId.unsafeFromString("match-draft-confirm-source-intent")
    val imageId = ImageId.unsafeFromString("image-confirm-source-intent")
    val nextImageId = ImageId.unsafeFromString("image-after-confirm-source-intent")
    val rec = sampleMatch("match_confirm_source_intent", 1)
    val confirmedAt = now.plusSeconds(2)
    val command = ConfirmMatchCommand(
      heldEventId = rec.heldEventId,
      matchNoInEvent = rec.matchNoInEvent.value,
      gameTitleId = rec.gameTitleId,
      seasonMasterId = rec.seasonMasterId,
      ownerMemberId = rec.ownerMemberId,
      mapMasterId = rec.mapMasterId,
      playedAt = rec.playedAt,
      matchDraftId = Some(draftId),
      draftRefs = MatchDraftRefs(None, None, None),
      players = MatchFixtures.defaultPlayerInputs(MatchFixtures.DbMemberValues),
    )
    tempDirectory("momo-confirm-source-images").use { directory =>
      val repository = PostgresSourceImagesRepository[IO](transactor)
      val objects = LocalSourceImageObjectStorage[IO](directory)
      val drafts = PostgresMatchDraftsRepository[IO](transactor)
      val confirm = ConfirmMatch[IO](
        heldEvents = heldEvents,
        matches = matches,
        matchDrafts = drafts,
        confirmations = confirmations,
        gameTitles = gameTitles,
        mapMasters = mapMasters,
        seasonMasters = seasonMasters,
        now = IO.pure(confirmedAt),
        nextId = IO.pure(rec.id),
        allowedMemberIds = IO.pure(MatchFixtures.allowedMembers(MatchFixtures.DbMemberValues)),
      )
      for
        _ <- seedPrereqs
        uploadId <- IO.ref(imageId)
        images = ObjectBackedImageStore[IO](
          repository,
          objects,
          uploadId.get,
          IO.pure(now),
          SourceImageQuota(1, Long.MaxValue),
        )
        uploaded <- images.save(
          rec.createdByAccountId,
          ImageUpload.copyOf(TestImages.png1x1, Some("image/png")),
          None
        )
        _ = assertEquals(uploaded.map(_.imageId), Right(imageId))
        stored <- repository.find(imageId)
        objectKey = stored.getOrElse(fail("uploaded source image was not persisted")).objectKey
        _ <- insertMatchDraft(draftId, now, Some(imageId))
        sources = GetMatchDraftSourceImages[IO](drafts, images)
        visibleBefore <- sources.list(draftId)
        confirmed <- confirm.run(command, rec.createdByAccountId, rec.createdByMemberId)
        found <- matches.find(rec.id)
        draft <- drafts.find(draftId)
        pending <- repository.find(imageId)
        visibleAfter <- sources.list(draftId)
        binaryAfter <-
          sources.preview(draftId, MatchDraftSourceImageKind.TotalAssets, Some(imageId))
        retained <- objects.head(objectKey)
        _ <- uploadId.set(nextImageId)
        blocked <- images.save(
          rec.createdByAccountId,
          ImageUpload.copyOf(TestImages.png1x1, Some("image/png")),
          None
        )
        reconciler <- SourceImageObjectReconciler.create[IO](
          repository,
          objects,
          SourceImageObjectReconcilerConfig(
            staleStateAge = 1.minute,
            orphanAge = 1.hour,
            failedRecordRetention = 1.hour,
            batchSize = 10,
          ),
          IO.pure(confirmedAt.plusSeconds(120)),
        )
        stats <- reconciler.runOnce
        deleted <- repository.find(imageId)
        remaining <- objects.head(objectKey)
        accepted <- images.save(
          rec.createdByAccountId,
          ImageUpload.copyOf(TestImages.png1x1, Some("image/png")),
          None
        )
      yield
        assertEquals(visibleBefore.map(_.map(_.imageId)), Right(List(imageId)))
        assertEquals(confirmed.map(_.id), Right(rec.id))
        assertEquals(found.map(_.id), Some(rec.id))
        assertEquals(draft.flatMap(_.sourceImagesDeletedAt), Some(confirmedAt))
        assertEquals(pending.map(_.status), Some(SourceImageStatus.DeletePending))
        assertEquals(pending.flatMap(_.deletePendingAt), Some(confirmedAt))
        assertEquals(visibleAfter, Right(Nil))
        assertAppError(binaryAfter, "NOT_FOUND", "source image")
        assert(retained.isRight)
        assertAppError(blocked, "TOO_MANY_REQUESTS", "unprocessed image uploads")
        assertEquals(stats.deleted, 1)
        assertEquals(deleted.map(_.status), Some(SourceImageStatus.Deleted))
        assertEquals(remaining, Left(SourceImageObjectFailure.NotFound))
        assertEquals(accepted.map(_.imageId), Right(nextImageId))
    }

  test("delete removes the confirmed draft that produced the match"):
    val draftId = MatchDraftId.unsafeFromString("match-draft-delete-confirmed")
    val rec = sampleMatch("match_delete_confirmed", 1)
    val snapshot = MatchDraftConfirmation(
      draftId = draftId,
      updatedAt = now,
      totalAssetsDraftId = None,
      revenueDraftId = None,
      incidentLogDraftId = None,
    )
    for
      _ <- seedPrereqs
      _ <- insertMatchDraft(draftId, now)
      confirmed <- confirmations.confirm(rec, Some(snapshot), now.plusSeconds(2))
      _ <- ResultNotificationFixture.seed("match", rec.id.value, now).transact(transactor)
      deleted <- matches.delete(rec.id)
      found <- matches.find(rec.id)
      draftStillExists <- draftExists(draftId)
      notification <- ResultNotificationFixture.state(transactor)
    yield
      assertEquals(notification, ResultNotificationFixture.cancelled("match_deleted"))
      assertEquals(confirmed, Right(MatchConfirmationResult.Confirmed))
      assertEquals(deleted, true)
      assertEquals(found, None)
      assertEquals(draftStillExists, false)

  private def insertMatchDraft(
      draftId: MatchDraftId,
      updatedAt: Instant,
  ): IO[Int] = insertMatchDraft(draftId, updatedAt, None)

  private def insertMatchDraft(
      draftId: MatchDraftId,
      updatedAt: Instant,
      totalAssetsImageId: Option[ImageId],
  ): IO[Int] = sql"""
    INSERT INTO match_drafts (
      id, created_by_account_id, created_by_member_id, status,
      total_assets_image_id, created_at, updated_at
    ) VALUES (
      $draftId, 'account_ponta', 'member_ponta', ${MatchDraftStatus.DraftReady},
      $totalAssetsImageId, $now, $updatedAt
    )
  """.update.run.transact(transactor)

  private def insertSourceImage(id: ImageId): IO[Int] = sql"""
    INSERT INTO source_images (
      id, owner_account_id, object_key, idempotency_key_hash, status,
      media_type, byte_length, sha256_hex, width, height, available_at, created_at, updated_at
    ) VALUES (
      $id, 'account_ponta', ${s"source-images/${id.value}.png"}, ${"c" * 64}, 'AVAILABLE',
      'image/png', 128, ${"d" * 64}, 1920, 1080, $now, $now, $now
    )
  """.update.run.transact(transactor)

  private def draftStatus(draftId: MatchDraftId): IO[(MatchDraftStatus, Option[MatchId])] = sql"""
    SELECT status, confirmed_match_id FROM match_drafts WHERE id = $draftId
  """.query[(MatchDraftStatus, Option[MatchId])].unique.transact(transactor)

  private def draftExists(draftId: MatchDraftId): IO[Boolean] = sql"""
    SELECT EXISTS(SELECT 1 FROM match_drafts WHERE id = $draftId)
  """.query[Boolean].unique.transact(transactor)
end PostgresMatchesRepositorySpec
