package momo.api.adapters.postgres

import java.time.Instant

import cats.effect.IO
import cats.syntax.all.*
import org.typelevel.doobie
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.config.SeriesAnalysisReadConfig
import momo.api.domain.ids.*
import momo.api.domain.{
  GameTitle,
  HeldEvent,
  HeldEventListSearchCriteria,
  HeldEventListSort,
  PageRequest,
  SeriesAnalysisArtifactRef,
  SeriesAnalysisScope,
  SeriesAnalysisScopeStatusRequest
}
import momo.api.integration.IntegrationSuite
import momo.api.repositories.CachedReferenceRepositories
import momo.api.testing.AppErrorAssertions.assertAppException

final class PostgresReadBudgetSpec extends IntegrationSuite:
  private val now = Instant.parse("2026-09-01T00:00:00Z")
  private val titleId = GameTitleId.unsafeFromString("budget_title")
  private val eventId = HeldEventId.unsafeFromString("budget_event")

  test("catalog permits its exact row ceiling and rejects the next row without truncating") {
    val maximum = PostgresReadBudget.CatalogRows
    val titles = PostgresGameTitlesRepository[IO](transactor)
    for
      _ <- sql"""
        INSERT INTO game_titles (id, name, layout_family, display_order, created_at)
        SELECT 'budget_title_' || n, 'Budget title ' || n, 'world', n, $now
        FROM generate_series(1, $maximum) n
      """.update.run.transact(transactor)
      accepted <- titles.list
      adminOptions =
        PostgresSeriesAnalysisReadOps.adminTitleOptions(using PostgresIdentities.Legacy)
          .transact(transactor)
      exactAdmin <- adminOptions
      _ <- titles.createWithNextDisplayOrder(GameTitle(titleId, "Extra", "world", 1, now))
      rejected <- titles.list.attempt
      rejectedAdmin <- adminOptions.attempt
      cached <- CachedReferenceRepositories.gameTitles[IO](titles)
      detail <- cached.find(titleId)
    yield
      assertEquals(detail.map(_.name), Some("Extra"))
      assertEquals(accepted.size, maximum)
      assertEquals(exactAdmin._2.size, maximum)
      assertAppException(rejected, "PAYLOAD_TOO_LARGE", "too many records")
      assertAppException(rejectedAdmin, "PAYLOAD_TOO_LARGE", "too many records")
  }

  test("analysis bounds observed scope rows and names while the admin overview reads only titles") {
    val maximum = PostgresReadBudget.ScopeRows
    val extra = maximum + 1
    val name = "🚀" * PostgresReadBudget.NameCodePoints
    for
      _ <- seedCatalog
      _ <- PostgresHeldEventsRepository[IO](transactor).create(HeldEvent(eventId, now))
      _ <-
      (sql"""
        INSERT INTO map_masters (id, game_title_id, name, display_order)
        SELECT 'scope-map-' || n, $titleId, CASE WHEN n = 1 THEN $name ELSE 'Map ' || n END, n + 1
        FROM generate_series(1, $extra) n
      """.update.run *> sql"""
        INSERT INTO matches (id, held_event_id, match_no_in_event, game_title_id, layout_family,
          season_master_id, owner_member_id, map_master_id, played_at, created_by_account_id)
        SELECT 'scope-match-' || n, $eventId, n, $titleId, 'world', 'budget_season', 'member_ponta',
               'scope-map-' || least(n, $maximum), $now, 'account_ponta'
        FROM generate_series(1, $extra) n
      """.update.run *>
        sql"""
        INSERT INTO match_players (match_id, member_id, play_order, rank, total_assets_man_yen,
          revenue_man_yen)
        SELECT m.id, p.id, p.n, p.n, 0, 0 FROM matches m CROSS JOIN (
          VALUES ('member_eu', 1), ('member_ponta', 2), ('member_akane_mami', 3), ('member_otaka', 4)
        ) AS p(id, n) WHERE m.held_event_id = $eventId
      """.update.run).transact(transactor)
      readers <-
        PostgresSeriesAnalysisRepositories.create[IO](transactor, SeriesAnalysisReadConfig.defaults)
      exact <- readers.analysis.options
      _ <- sql"UPDATE map_masters SET name = name || 'x' WHERE id = 'scope-map-1'".update.run
        .transact(transactor)
      oversizedLabel <- readers.analysis.options.attempt
      _ <-
        sql"UPDATE matches SET map_master_id = ${s"scope-map-$extra"} WHERE id = ${s"scope-match-$extra"}"
          .update.run.transact(transactor)
      oversizedScopes <- readers.analysis.options.attempt
      admin <- readers.analysis.adminOverview(None)
    yield
      assertEquals(exact.map(_.titles.flatMap(_.seasonMapPairs).size), Right(maximum))
      assertEquals(
        exact.map(_.titles.flatMap(_.maps).headOption.map(_.displayName)),
        Right(Some(name))
      )
      assertAppException(oversizedLabel, "PAYLOAD_TOO_LARGE", "oversized stored text")
      assertAppException(oversizedScopes, "PAYLOAD_TOO_LARGE", "too many records")
      assertEquals(admin.map(_.titleOptions.map(_.confirmedMatchCount)), Right(List(extra.toLong)))
  }

  test("analysis scope and map labels are bounded individually before hydration") {
    val exact = "🚀" * PostgresReadBudget.NameCodePoints
    val map = MapMasterId.unsafeFromString("budget_map")
    val season = SeasonMasterId.unsafeFromString("budget_season")
    val pair = SeriesAnalysisScope.SeasonMap(season, map)
    val artifact = SeriesAnalysisArtifactRef("budget", titleId, 0L, "test", 16, now)
    def status(scope: SeriesAnalysisScope) = PostgresSeriesAnalysisScopeStatusOps.read(
      SeriesAnalysisScopeStatusRequest(titleId, None, scope)
    ).transact(transactor)
    def metadata(scope: SeriesAnalysisScope, mapIds: List[String]) =
      PostgresSeriesAnalysisChunkOps.displayMetadata(
        artifact,
        scope,
        Nil,
        SeriesAnalysisReadConfig.defaults,
        mapIds
      ).transact(transactor)
    for
      _ <- seedCatalog
      _ <-
      (sql"UPDATE season_masters SET name = $exact WHERE id = $season".update.run *>
        sql"UPDATE map_masters SET name = $exact WHERE id = $map".update.run).transact(transactor)
      accepted <- status(pair)
      labels <- metadata(pair, List(map.value))
      _ <- sql"UPDATE map_masters SET name = name || 'x' WHERE id = $map".update.run.transact(
        transactor
      )
      mapStatus <- status(pair).attempt
      mapLabel <- metadata(SeriesAnalysisScope.Map(map), Nil).attempt
      pairLabel <- metadata(pair, Nil).attempt
      radarLabel <- metadata(SeriesAnalysisScope.Overall, List(map.value)).attempt
      unrelated <- metadata(SeriesAnalysisScope.Season(season), Nil)
      unknown <-
        status(SeriesAnalysisScope.SeasonMap(season, MapMasterId.unsafeFromString("absent")))
      _ <- sql"UPDATE season_masters SET name = name || 'x' WHERE id = $season".update.run.transact(
        transactor
      )
      seasonStatus <- status(SeriesAnalysisScope.Season(season)).attempt
      seasonLabel <- metadata(SeriesAnalysisScope.Season(season), Nil).attempt
    yield
      assertEquals(
        accepted.map(row => (row.state, row.seasonName, row.mapName)),
        Right(("empty", Some(exact), Some(exact)))
      )
      assertEquals(labels.scopeName, Some(s"$exact / $exact"))
      assertEquals(labels.mapNames, Map(map.value -> exact))
      assertEquals(unrelated.scopeName, Some(exact))
      assertEquals(
        unknown.map(row => row.state -> row.invalidFields),
        Right("invalid" -> List("mapMasterId"))
      )
      List(mapStatus, mapLabel, pairLabel, radarLabel, seasonStatus, seasonLabel).foreach(
        assertAppException(_, "PAYLOAD_TOO_LARGE", "oversized stored text")
      )
  }

  test("catalog text guard counts Unicode code points and preserves an exact-limit name") {
    val name = "🚀" * PostgresReadBudget.NameCodePoints
    val titles = PostgresGameTitlesRepository[IO](transactor)
    for
      _ <- titles.createWithNextDisplayOrder(GameTitle(titleId, name, "world", 1, now))
      accepted <- titles.list
      detail <- titles.find(titleId)
      _ <- sql"UPDATE game_titles SET name = name || 'a' WHERE id = $titleId".update.run
        .transact(transactor)
      rejected <- titles.list.attempt
      rejectedDetail <- titles.find(titleId).attempt
    yield
      assertEquals(detail.map(_.name), Some(name))
      assertAppException(rejectedDetail, "PAYLOAD_TOO_LARGE", "oversized stored text")
      assertEquals(accepted.map(_.name), List(name))
      assertAppException(rejected, "PAYLOAD_TOO_LARGE", "oversized stored text")
  }

  List("title", "map", "season", "incident", "alias").foreach { kind =>
    test(s"$kind catalog rejects a legacy oversized label at its SQL projection boundary") {
      val mutationAndRead: (Fragment, ConnectionIO[Unit]) = kind match
        case "title" => (
            sql"UPDATE game_titles SET name = repeat('x', 4096) WHERE id = $titleId",
            PostgresGameTitles.alg.list.void,
          )
        case "map" => (
            sql"UPDATE map_masters SET name = repeat('x', 4096) WHERE id = 'budget_map'",
            PostgresMapMasters.alg.list(None).void,
          )
        case "season" => (
            sql"UPDATE season_masters SET name = repeat('x', 4096) WHERE id = 'budget_season'",
            PostgresSeasonMasters.alg.list(None).void,
          )
        case "incident" => (
            sql"UPDATE incident_masters SET display_name = repeat('x', 1048576)",
            PostgresIncidentMasters.alg.list.void,
          )
        case _ => (
            sql"UPDATE member_aliases SET alias = repeat('x', 4096) WHERE id = 'budget_alias'",
            PostgresMemberAliases.alg.list(None).void,
          )
      val (mutate, read) = mutationAndRead
      for
        _ <- seedCatalog
        rejected <- (for
          _ <- mutate.update.run
          result <- read.attempt
          // Seeded incident rows are shared with other suites: always restore them.
          _ <- doobie.free.connection.rollback
        yield result).transact(transactor)
      yield assertAppException(rejected, "PAYLOAD_TOO_LARGE", "oversized stored text")
    }
  }

  List("map", "season", "alias").foreach { kind =>
    test(s"$kind detail keeps its text budget without reading unrelated catalog rows") {
      val (mutate, read) = kind match
        case "map" => (
            sql"UPDATE map_masters SET name = repeat('x', 4096) WHERE id = 'budget_map'",
            PostgresMapMasters.alg.find(MapMasterId.unsafeFromString("budget_map")).void,
          )
        case "season" => (
            sql"UPDATE season_masters SET name = repeat('x', 4096) WHERE id = 'budget_season'",
            PostgresSeasonMasters.alg.find(SeasonMasterId.unsafeFromString("budget_season")).void,
          )
        case _ => (
            sql"UPDATE member_aliases SET alias = repeat('x', 4096) WHERE id = 'budget_alias'",
            PostgresMemberAliases.alg.find(MemberAliasId.unsafeFromString("budget_alias")).void,
          )
      for
        _ <- seedCatalog
        _ <- read.transact(transactor)
        _ <- mutate.update.run.transact(transactor)
        rejected <- read.transact(transactor).attempt
      yield assertAppException(rejected, "PAYLOAD_TOO_LARGE", "oversized stored text")
    }
  }

  test(
    "whole-event detail rejects record overflow while the summary and record context remain available"
  ) {
    val maximum = PostgresReadBudget.HeldEventRecords
    val detail = PostgresHeldEventDetailReadModel[IO](transactor)
    for
      _ <- PostgresHeldEventsRepository[IO](transactor).create(HeldEvent(eventId, now))
      empty <- detail.draftStatuses(eventId)
      missing <- detail.draftStatuses(HeldEventId.unsafeFromString("budget_missing"))
      _ <- insertDrafts(1, maximum)
      accepted <- detail.find(eventId)
      statuses <- detail.draftStatuses(eventId)
      _ <- insertDrafts(maximum + 1, maximum + 1)
      rejected <- detail.find(eventId).attempt
      statusOverflow <- detail.draftStatuses(eventId).attempt
      summary <- detail.summary(eventId)
      context <- detail.recordContext(eventId)
    yield
      assertEquals(empty, Some(Nil))
      assertEquals(missing, None)
      assertEquals(statuses.map(_.map(_.id.value)), accepted.map(_.drafts.map(_.id.value).sorted))
      assertAppException(statusOverflow, "PAYLOAD_TOO_LARGE", "too many records")
      assertEquals(accepted.map(_.drafts.size), Some(maximum))
      assertAppException(rejected, "PAYLOAD_TOO_LARGE", "too many records")
      assertEquals(summary.map(_.draftCount), Some(maximum + 1))
      assertEquals(context.map(_.summary), summary)
      assert(context.exists(_.previousMatch.isEmpty))
  }

  test("whole-event detail validates active draft labels and ignores discarded drafts") {
    val name = "🚀" * PostgresReadBudget.NameCodePoints
    val detail = PostgresHeldEventDetailReadModel[IO](transactor)
    for
      _ <- seedCatalog
      _ <- PostgresHeldEventsRepository[IO](transactor).create(HeldEvent(eventId, now))
      _ <- insertDrafts(1, 1)
      _ <- sql"UPDATE match_drafts SET game_title_id = $titleId WHERE held_event_id = $eventId"
        .update.run.transact(transactor)
      _ <- sql"UPDATE game_titles SET name = $name WHERE id = $titleId".update.run
        .transact(transactor)
      accepted <- detail.find(eventId)
      _ <- sql"UPDATE game_titles SET name = name || 'a' WHERE id = $titleId".update.run
        .transact(transactor)
      rejected <- detail.find(eventId).attempt
      _ <- sql"UPDATE match_drafts SET status = 'cancelled' WHERE held_event_id = $eventId"
        .update.run.transact(transactor)
      discarded <- detail.find(eventId)
      remaining <- detail.draftStatuses(eventId)
    yield
      assertEquals(remaining, Some(Nil))
      assertEquals(accepted.toList.flatMap(_.drafts).flatMap(_.labels.gameTitleName), List(name))
      assertAppException(rejected, "PAYLOAD_TOO_LARGE", "oversized stored text")
      assertEquals(discarded.map(_.drafts), Some(Nil))
  }

  test("held-event scope aggregation rejects excessive groups without returning partial counts") {
    val maximum = PostgresReadBudget.ScopeRows
    for
      _ <- PostgresHeldEventsRepository[IO](transactor).create(HeldEvent(eventId, now))
      _ <- sql"""
        INSERT INTO game_titles (id, name, layout_family, display_order, created_at)
        SELECT 'scope_title_' || n, 'Scope title ' || n, 'world', n, $now
        FROM generate_series(1, ${maximum + 1}) n
      """.update.run.transact(transactor)
      _ <- sql"""
        INSERT INTO match_drafts (id, created_by_account_id, status, held_event_id,
          game_title_id, created_at, updated_at)
        SELECT 'scope_draft_' || n, 'account_ponta', 'needs_review', $eventId,
          'scope_title_' || n, $now, $now FROM generate_series(1, ${maximum + 1}) n
      """.update.run.transact(transactor)
      rejected <- PostgresHeldEventListReadModel[IO](transactor)
        .list(
          HeldEventListSearchCriteria.empty,
          HeldEventListSort.HeldDesc,
          PageRequest(1, 1)
        ).attempt
    yield assertAppException(rejected, "PAYLOAD_TOO_LARGE", "too many records")
  }

  test("whole-event detail applies one combined budget before loading match children") {
    for
      _ <- seedCatalog
      _ <- PostgresHeldEventsRepository[IO](transactor).create(HeldEvent(eventId, now))
      _ <- insertDrafts(1, PostgresReadBudget.HeldEventRecords)
      _ <- sql"""
        INSERT INTO matches (id, held_event_id, match_no_in_event, game_title_id, layout_family,
          season_master_id, owner_member_id, map_master_id, played_at,
          created_by_account_id, created_by_member_id, created_at)
        VALUES ('budget_match', $eventId, 1, $titleId, 'world', 'budget_season', 'member_ponta',
          'budget_map', $now, 'account_ponta', 'member_ponta', $now)
      """.update.run.transact(transactor)
      _ <- sql"UPDATE game_titles SET name = repeat('x', 4096) WHERE id = $titleId".update.run
        .transact(transactor)
      // Count overflow takes precedence over oversized text and the parent's missing child rows.
      rejected <- PostgresHeldEventDetailReadModel[IO](transactor).find(eventId).attempt
    yield assertAppException(rejected, "PAYLOAD_TOO_LARGE", "too many records")
  }

  private def seedCatalog: IO[Unit] =
    for
      _ <- PostgresGameTitlesRepository[IO](transactor)
        .createWithNextDisplayOrder(GameTitle(titleId, "Budget", "world", 1, now))
      _ <- sql"""INSERT INTO map_masters (id, game_title_id, name, display_order, created_at)
        VALUES ('budget_map', $titleId, 'Map', 1, $now)""".update.run.transact(transactor)
      _ <- sql"""INSERT INTO season_masters (id, game_title_id, name, display_order, created_at)
        VALUES ('budget_season', $titleId, 'Season', 1, $now)""".update.run.transact(transactor)
      _ <- sql"""INSERT INTO member_aliases (id, member_id, alias, created_at)
        VALUES ('budget_alias', 'member_ponta', 'Alias', $now)""".update.run.transact(transactor)
    yield ()

  private def insertDrafts(from: Int, to: Int): IO[Unit] =
    sql"""
    INSERT INTO match_drafts (id, created_by_account_id, status, held_event_id, created_at, updated_at)
    SELECT 'budget_draft_' || n, 'account_ponta', 'needs_review', $eventId, $now, $now
    FROM generate_series($from, $to) n
  """.update.run.transact(transactor).void
