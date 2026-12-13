package momo.api.integration

import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.security.MessageDigest
import java.time.Instant

import cats.effect.{Deferred, IO, Resource}
import cats.syntax.all.*
import io.circe.{parser, Json}
import org.typelevel.doobie
import org.typelevel.doobie.Transactor
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.adapters.postgres.{
  PostgresGameTitles,
  PostgresGameTitlesRepository,
  PostgresMatchNotesRepository,
  PostgresMatchesRepository,
  PostgresSeriesAnalysisRepositories,
  PostgresSeriesAnalysisRepository
}
import momo.api.config.SeriesAnalysisReadConfig
import momo.api.domain.ids.{AccountId, GameTitleId, MatchId, MemberId, SeasonMasterId}
import momo.api.domain.{
  GameTitle,
  MatchNoteBody,
  MatchNoteVersion,
  SeriesAnalysisChunk,
  SeriesAnalysisChunkKind,
  SeriesAnalysisChunkRequest,
  SeriesAnalysisDrilldownMetric,
  SeriesAnalysisScope
}
import momo.api.errors.AppError
import momo.api.testing.{JsonSchemaAssertions, SeriesAnalysisPublicationFixtures}
import momo.api.usecases.testing.MatchFixtures

final class PostgresSeriesAnalysisRepositorySpec extends IntegrationSuite with JsonSchemaAssertions:
  private val now = Instant.parse("2026-08-09T00:00:00Z")
  private val titleId = GameTitleId.unsafeFromString("title-analysis-contract")
  private val accountId = AccountId.unsafeFromString("account_ponta")

  private def seedTitle: IO[Unit] =
    val activateRelease = sql"""
      UPDATE series_analysis_release_state
      SET algorithm_version = 'series-analysis-v15',
          artifact_schema_version = 11,
          validation_contract_id = 'series-analysis-artifact-v11-full-validation-v2',
          updated_at = clock_timestamp()
      WHERE singleton_key = 'current'
    """.update.run.void.transact(transactor)
    activateRelease *> new PostgresGameTitlesRepository[IO](transactor)
      .createWithNextDisplayOrder(GameTitle(titleId, "分析契約作品", "momotetsu_2", 1, now)).void

  private def repository: IO[PostgresSeriesAnalysisRepository[IO]] =
    PostgresSeriesAnalysisRepositories.create[IO](
      transactor,
      SeriesAnalysisReadConfig.defaults
    ).map(_.analysis)

  test("new title has an unavailable status without invoking synchronous analysis"):
    for
      _ <- seedTitle
      repo <- repository
      result <- repo.status(titleId)
    yield result match
      case Right(status) =>
        assertEquals(status.desired.inputRevision, 0L)
        assertEquals(status.artifactFreshness, "unavailable")
        assertEquals(status.currentArtifact, None)
        assertEquals(status.calculation, None)
      case Left(error) => fail(s"expected status, got $error")

  test("options preserve empty titles and count only observed season-map combinations"):
    for
      repo <- repository
      empty <- repo.options
      emptyAdmin <- repo.adminOverview(None)
      _ <- seedTitle
      _ <- new PostgresGameTitlesRepository[IO](transactor).createWithNextDisplayOrder(
        GameTitle(GameTitleId.unsafeFromString("title-empty"), "未記録作品", "momotetsu_2", 2, now)
      )
      unplayed <- repo.options
      unplayedAdmin <- repo.adminOverview(None)
      // The title with the latest match can follow an unplayed one in display order.
      _ <- sql"UPDATE game_titles SET display_order = 3 WHERE id = $titleId".update.run.transact(
        transactor
      )
      _ <-
      (sql"""
        INSERT INTO season_masters (id, game_title_id, name, display_order)
        VALUES ('analysis-season-a', $titleId, '年度A', 2),
               ('analysis-season-b', $titleId, '年度B', 1)
      """.update.run *> sql"""
        INSERT INTO map_masters (id, game_title_id, name, display_order)
        VALUES ('analysis-map-a', $titleId, '地図A', 1),
               ('analysis-map-b', $titleId, '地図B', 2)
      """.update.run *> sql"""
        INSERT INTO held_events (id, held_date_iso, start_at)
        VALUES ('event-options', '2026-08-09', $now)
      """.update.run *> sql"""
        INSERT INTO matches (
          id, held_event_id, match_no_in_event, game_title_id, layout_family,
          season_master_id, owner_member_id, map_master_id, played_at, created_by_account_id
        )
        SELECT 'match-options-' || n, 'event-options', n, $titleId, 'momotetsu_2',
          CASE WHEN n = 1 THEN 'analysis-season-a' ELSE 'analysis-season-b' END,
          'member_ponta', CASE WHEN n = 1 THEN 'analysis-map-a' ELSE 'analysis-map-b' END,
          $now, $accountId
        FROM generate_series(1, 3) n
      """.update.run *>
        sql"""
        INSERT INTO match_players (
          match_id, member_id, play_order, rank, total_assets_man_yen, revenue_man_yen
        )
        SELECT m.id, p.id, p.play_order, p.play_order, 0, 0
        FROM matches m CROSS JOIN (
          VALUES ('member_eu', 1), ('member_ponta', 2), ('member_akane_mami', 3), ('member_otaka', 4)
        ) AS p(id, play_order)
        WHERE m.held_event_id = 'event-options'
      """.update.run).transact(transactor)
      played <- repo.options
      playedAdmin <- repo.adminOverview(None)
    yield
      assertEquals(empty.map(_.titles), Right(Nil))
      assertEquals(emptyAdmin.map(_.titleOptions), Right(Nil))
      assertEquals(unplayed.map(_.defaultGameTitleId), Right(Some(titleId)))
      assertEquals(unplayedAdmin.map(_.selectedTitle.map(_.gameTitleId)), Right(Some(titleId)))
      assertEquals(
        playedAdmin.map(_.selectedTitle.map(_.gameTitleId)),
        played.map(_.defaultGameTitleId)
      )
      assertEquals(
        playedAdmin.map(_.titleOptions.map(row => row.gameTitleId -> row.confirmedMatchCount)),
        played.map(_.titles.map(row => row.gameTitleId -> row.confirmedMatchCount))
      )
      played match
        case Right(options) =>
          assertEquals(options.defaultGameTitleId, Some(titleId))
          assertEquals(options.titles.map(_.confirmedMatchCount), List(0L, 3L))
          val title = options.titles.last
          assertEquals(title.seasons.map(_.displayName), List("年度B", "年度A"))
          assertEquals(title.maps.map(_.displayName), List("地図A", "地図B"))
          assertEquals(
            title.seasonMapPairs.map(pair => pair.seasonMasterId.value -> pair.mapMasterId.value),
            List("analysis-season-b" -> "analysis-map-b", "analysis-season-a" -> "analysis-map-a"),
          )
          assertEquals(options.titles.head.seasonMapPairs, Nil)
        case Left(error) => fail(s"expected options, got $error")

  test(
    "status prioritizes active jobs over pending intent and pending intent over terminal history"
  ):
    val terminalAt = now.minusSeconds(60)
    for
      _ <- seedTitle
      repo <- repository
      missing <- repo.status(GameTitleId.unsafeFromString("title-missing"))
      _ <- sql"""
        INSERT INTO series_analysis_jobs (
          id, game_title_id, input_revision, algorithm_version, artifact_schema_version,
          status, trigger, requested_at, finished_at
        ) VALUES (
          'job-status-terminal', $titleId, 0, 'series-analysis-v15', 11,
          'succeeded', 'match_mutation', $terminalAt, $terminalAt
        )
      """.update.run.transact(transactor)
      terminal <- repo.status(titleId)
      _ <- sql"""
        INSERT INTO series_analysis_job_requests (
          id, game_title_id, input_revision, algorithm_version, artifact_schema_version,
          status, trigger, accepted_at
        ) VALUES (
          'request-status-pending', $titleId, 0, 'series-analysis-v15', 11,
          'pending', 'manual', $now
        )
      """.update.run.transact(transactor)
      pending <- repo.status(titleId)
      _ <- sql"""
        INSERT INTO series_analysis_jobs (
          id, game_title_id, input_revision, algorithm_version, artifact_schema_version,
          status, trigger, requested_at
        ) VALUES (
          'job-status-active', $titleId, 0, 'series-analysis-v15', 11,
          'queued', 'algorithm_update', $now
        )
      """.update.run.transact(transactor)
      active <- repo.status(titleId)
    yield
      assertEquals(missing, Left(AppError.NotFound("game title", "title-missing")))
      assertEquals(terminal.map(_.calculation.map(_.status)), Right(Some("succeeded")))
      assertEquals(
        pending.map(_.calculation.map(value => value.status -> value.trigger)),
        Right(Some("queued" -> "manual"))
      )
      assertEquals(
        active.map(_.calculation.map(value => value.status -> value.trigger)),
        Right(Some("queued" -> "algorithm_update"))
      )
      assertEquals(active.map(_.calculation.flatMap(_.finishedAt)), Right(None))

  test("status chooses the latest terminal completion with a stable job-id tie break"):
    for
      _ <- seedTitle
      _ <- sql"""
        INSERT INTO series_analysis_jobs (
          id, game_title_id, input_revision, algorithm_version, artifact_schema_version,
          status, trigger, requested_at, finished_at
        ) VALUES
          ('job-terminal-a', $titleId, 0, 'series-analysis-v15', 11,
           'succeeded', 'match_mutation', $now, $now),
          ('job-terminal-b', $titleId, 0, 'series-analysis-v15', 11,
           'failed', 'manual', $now, $now),
          ('job-terminal-z', $titleId, 0, 'series-analysis-v15', 11,
           'timed_out', 'algorithm_update', $now, ${now.minusSeconds(1)})
      """.update.run.transact(transactor)
      repo <- repository
      status <- repo.status(titleId)
    yield assertEquals(
      status.map(_.calculation.map(value => value.status -> value.trigger)),
      Right(Some("failed" -> "manual")),
    )

  test("admin history keeps each job's coalesced manual requests separate"):
    val otherTitleId = GameTitleId.unsafeFromString("title-other-audit")
    for
      _ <- seedTitle
      _ <- new PostgresGameTitlesRepository[IO](transactor).createWithNextDisplayOrder(
        GameTitle(otherTitleId, "別作品監査", "momotetsu_2", 2, now)
      )
      repo <- repository
      first <- repo.requestTitleRecalculation(titleId, accountId, "audit-first")
      second <- repo.requestTitleRecalculation(titleId, accountId, "audit-second")
      other <- repo.requestTitleRecalculation(otherTitleId, accountId, "audit-other")
      firstJobId = first.toOption.flatMap(_.target.flatMap(_.jobId))
        .getOrElse(fail("first title request did not create a job"))
      _ <- sql"""
        INSERT INTO series_analysis_job_requests (
          id, game_title_id, input_revision, algorithm_version, artifact_schema_version,
          trigger, status, assigned_job_id, accepted_at
        )
        SELECT 'audit-coalesced-' || n, $titleId, 0, 'series-analysis-v15', 11,
               CASE WHEN n = 2001 THEN 'match_mutation' ELSE 'manual' END,
               'pending', $firstJobId, $now
        FROM generate_series(1, 2001) n
      """.update.run.transact(transactor)
      overview <- repo.adminOverview(Some(titleId))
    yield
      assert(first.isRight && second.isRight && other.isRight)
      overview match
        case Right(value) =>
          val byTitle = value.recentJobs.map(job => job.gameTitleId -> job).toMap
          assertEquals(byTitle(titleId).manualRequestCount, 2002)
          assertEquals(byTitle(titleId).requestedBy, "mixed")
          assertEquals(byTitle(titleId).coalescedTriggers, List("manual", "match_mutation"))
          assertEquals(byTitle(otherTitleId).manualRequestCount, 1)
          assertEquals(byTitle(otherTitleId).requestedBy, "administrator")
          value.recentJobs.foreach(job =>
            assertEquals(job.firstManualRequester.map(_.accountId), Some(accountId))
          )
        case Left(error) => fail(s"expected per-job audit, got $error")

  test("admin overview returns its titles and latest ten jobs in one consistent snapshot"):
    val otherTitleId = GameTitleId.unsafeFromString("title-analysis-contract-other")
    val jobs = List.tabulate(12) { index =>
      val jobId = f"job-admin-recent-$index%02d"
      val jobTitleId = if index % 2 == 0 then titleId else otherTitleId
      val createdAt = now.plusSeconds((index / 2).toLong)
      (jobId, jobTitleId, createdAt)
    }
    for
      _ <- seedTitle
      _ <- new PostgresGameTitlesRepository[IO](transactor)
        .createWithNextDisplayOrder(
          GameTitle(otherTitleId, "別の分析契約作品", "momotetsu_2", 2, now)
        )
        .void
      _ <- jobs.traverse_ { case (jobId, jobTitleId, createdAt) =>
        sql"""
          INSERT INTO series_analysis_jobs (
            id, game_title_id, input_revision, algorithm_version,
            artifact_schema_version, status, trigger, requested_at, available_at,
            finished_at, result_disposition, created_at
          ) VALUES (
            $jobId, $jobTitleId, 0, 'series-analysis-v15',
            2, 'succeeded', 'match_mutation', $createdAt, $createdAt,
            ${createdAt.plusSeconds(1)}, 'published', $createdAt
          )
        """.update.run.transact(transactor).void
      }
      result <- assertReadSnapshot(xa =>
        PostgresSeriesAnalysisRepositories.create[IO](
          xa,
          SeriesAnalysisReadConfig.defaults
        ).map(_.analysis)
          .flatMap(_.adminOverview(Some(titleId)))
      )
    yield result match
      case Right(overview) =>
        assertEquals(overview.titleOptions.map(_.gameTitleId).toSet, Set(titleId, otherTitleId))
        assertEquals(overview.selectedTitle.map(_.gameTitleId), Some(titleId))
        assertEquals(overview.recentJobs.map(_.jobId), jobs.reverse.take(10).map(_._1))
        assertEquals(
          overview.recentJobs.map(_.gameTitleId).distinct.toSet,
          Set(titleId, otherTitleId)
        )
      case Left(error) => fail(s"expected admin overview, got $error")

  test("admin overview counts running jobs across titles and reports attempt timing"):
    val otherTitle = GameTitleId.unsafeFromString("title-analysis-other-running")
    for
      _ <- seedTitle
      _ <- new PostgresGameTitlesRepository[IO](transactor)
        .createWithNextDisplayOrder(GameTitle(otherTitle, "別の実行中の作品", "momotetsu_2", 2, now))
      _ <- sql"""
        INSERT INTO series_analysis_jobs (
          id, game_title_id, input_revision, algorithm_version, artifact_schema_version,
          status, trigger, requested_at, started_at, finished_at, elapsed_milliseconds,
          attempt_count, transient_retry_count, lease_owner, lease_attempt_id, lease_fencing_token,
          lease_expires_at
        ) VALUES (
          'timing-finished', $titleId, 0, 'series-analysis-v15', 11,
          'failed', 'manual', $now, ${now.plusSeconds(7)}, ${now.plusSeconds(
          26
        )}, 1234, 2, 1, NULL, NULL, NULL, NULL
        ), (
          'timing-unstarted', $titleId, 0, 'series-analysis-v15', 11,
          'failed', 'manual', $now, NULL, ${now.plusSeconds(26)}, 123, 0, 0, NULL, NULL, NULL, NULL
        ), (
          'timing-running', $titleId, 0, 'series-analysis-v15', 11,
          'running', 'manual', $now, ${now.plusSeconds(
          9
        )}, NULL, 456, 2, 1, 'timing-worker', 'timing-attempt', 1, ${now.plusSeconds(70)}
        ), (
          'timing-running-other', $otherTitle, 0, 'series-analysis-v15', 11,
          'running', 'manual', $now, $now, NULL, NULL, 1, 0, 'other-worker', 'other-attempt', 1,
          ${now.plusSeconds(70)}
        )
      """.update.run.transact(transactor)
      repo <- repository
      result <- repo.adminOverview(Some(titleId))
    yield result match
      case Right(overview) =>
        val times = overview.recentJobs.map(job =>
          job.jobId -> (job.elapsedMilliseconds, job.queueWaitMilliseconds)
        ).toMap
        assertEquals(overview.globalExecution.runningCount, 2)
        assertEquals(times("timing-finished"), (Some(19000L), Some(7000L)))
        assertEquals(times("timing-unstarted"), (None, None))
        assertEquals(times("timing-running"), (None, Some(9000L)))
      case Left(error) => fail(s"expected admin timing, got $error")

  test("validation-contract promotion stays exact in storage and stable on the public wire"):
    val jobId = "job-validation-contract-update"
    for
      _ <- seedTitle
      _ <- sql"""
        UPDATE series_analysis_title_states
        SET algorithm_version = 'series-analysis-v15',
            artifact_schema_version = 11,
            validation_contract_id = 'series-analysis-artifact-v11-full-validation-v2',
            pending_work = true
        WHERE game_title_id = $titleId
      """.update.run.transact(transactor)
      _ <- sql"""
        INSERT INTO series_analysis_jobs (
          id, game_title_id, input_revision, algorithm_version, artifact_schema_version,
          validation_contract_id, status, trigger, requested_at, available_at
        ) VALUES (
          $jobId, $titleId, 0, 'series-analysis-v15', 11,
          'series-analysis-artifact-v11-full-validation-v2', 'queued',
          'validation_contract_update', $now, $now
        )
      """.update.run.transact(transactor)
      _ <- sql"""
        INSERT INTO series_analysis_job_requests (
          id, game_title_id, input_revision, algorithm_version, artifact_schema_version,
          validation_contract_id, trigger, status, assigned_job_id, accepted_at
        ) VALUES (
          'request-validation-contract-update', $titleId, 0, 'series-analysis-v15', 11,
          'series-analysis-artifact-v11-full-validation-v2', 'validation_contract_update',
          'pending', $jobId, $now
        )
      """.update.run.transact(transactor)
      stored <- sql"""
        SELECT trigger, validation_contract_id
        FROM series_analysis_jobs WHERE id = $jobId
        UNION ALL
        SELECT trigger, validation_contract_id
        FROM series_analysis_job_requests WHERE assigned_job_id = $jobId
        ORDER BY trigger
      """.query[(String, Option[String])].to[List].transact(transactor)
      repo <- repository
      status <- repo.status(titleId)
      overview <- repo.adminOverview(Some(titleId))
    yield
      assertEquals(
        stored,
        List.fill(2)(
          ("validation_contract_update", Some("series-analysis-artifact-v11-full-validation-v2"))
        ),
      )
      status match
        case Right(value) =>
          assertEquals(value.calculation.map(_.status), Some("queued"))
          assertEquals(value.calculation.map(_.trigger), Some("artifact_schema_update"))
        case Left(error) => fail(s"expected promotion status, got $error")
      overview match
        case Right(value) =>
          assertEquals(
            value.selectedTitle.flatMap(_.status.calculation).map(_.trigger),
            Some("artifact_schema_update"),
          )
          val recent = value.recentJobs.headOption.getOrElse(fail("promotion job is missing"))
          assertEquals(recent.trigger, "artifact_schema_update")
          assertEquals(recent.coalescedTriggers, List("artifact_schema_update"))
          assertEquals(recent.requestedBy, "system")
        case Left(error) => fail(s"expected promotion admin overview, got $error")

  test("admin overview fails closed when a persisted failure code is not in the wire vocabulary"):
    for
      _ <- seedTitle
      _ <- sql"""
        INSERT INTO series_analysis_jobs (
          id, game_title_id, input_revision, algorithm_version,
          artifact_schema_version, status, trigger, requested_at, available_at,
          finished_at, result_disposition, safe_failure_code
        ) VALUES (
          'job-unknown-failure-code', $titleId, 0, 'series-analysis-v1',
          1, 'failed', 'manual', $now, $now,
          $now, 'none', 'unknown_failure_code'
        )
      """.update.run.transact(transactor)
      repo <- repository
      result <- repo.adminOverview(Some(titleId))
    yield assertEquals(result, Left(AppError.AnalysisStateUnavailable()))

  test("manual title request creates durable operation, job request, ready job"):
    for
      _ <- seedTitle
      _ <- sql"""
        UPDATE series_analysis_title_states
        SET algorithm_version = 'series-analysis-v15',
            artifact_schema_version = 11,
            validation_contract_id = 'series-analysis-artifact-v11-full-validation-v2'
        WHERE game_title_id = $titleId
      """.update.run.transact(transactor)
      repo <- repository
      accepted <- repo.requestTitleRecalculation(titleId, accountId, "hash-title-request")
      counts <-
        sql"""
        SELECT
          (SELECT COUNT(*)::int FROM series_analysis_operation_requests),
          (SELECT COUNT(*)::int FROM series_analysis_job_requests),
          (SELECT COUNT(*)::int FROM series_analysis_jobs WHERE status = 'queued'),
          (SELECT COUNT(*)::int FROM series_analysis_jobs WHERE status = 'queued' AND available_at <= now())
      """.query[(Int, Int, Int, Int)].unique.transact(transactor)
      control <- sql"""
        SELECT operation.id,
               request.status,
               request.assigned_job_id,
               job.id,
               job.status,
               job.trigger,
               request.validation_contract_id,
               job.validation_contract_id
        FROM series_analysis_operation_requests operation
        JOIN series_analysis_job_requests request
          ON request.operation_request_id = operation.id
        JOIN series_analysis_jobs job ON job.id = request.assigned_job_id
      """.query[
        (
            String,
            String,
            Option[String],
            String,
            String,
            String,
            Option[String],
            Option[String]
        )
      ].unique
        .transact(transactor)
      status <- repo.status(titleId)
    yield
      accepted match
        case Right(value) =>
          assertEquals(value.targetCount, 1)
          value.target match
            case Some(target) =>
              assertEquals(target.gameTitleId, titleId)
              assertEquals(target.requestDisposition, "created_job")
              assertEquals(
                control,
                (
                  value.requestId,
                  "pending",
                  target.jobId,
                  target.jobId.getOrElse(fail("created job id is missing")),
                  "queued",
                  "manual",
                  Some("series-analysis-artifact-v11-full-validation-v2"),
                  Some("series-analysis-artifact-v11-full-validation-v2"),
                ),
              )
            case None => fail("accepted title recalculation has no target")
        case Left(error) => fail(s"expected accepted request, got $error")
      assertEquals(counts, (1, 1, 1, 1))
      status match
        case Right(value) =>
          assertEquals(value.gameTitleId, titleId)
          assertEquals(value.calculation.map(_.status), Some("queued"))
          assertEquals(value.calculation.map(_.trigger), Some("manual"))
        case Left(error) => fail(s"expected queued status, got $error")

  test("manual title request advances an existing queued job to the exact desired contract"):
    val queuedJobId = "job-manual-contract-coalescing"
    for
      _ <- seedTitle
      _ <- sql"""
        INSERT INTO series_analysis_jobs (
          id, game_title_id, input_revision, algorithm_version,
          artifact_schema_version, validation_contract_id, status, trigger
        ) VALUES (
          $queuedJobId, $titleId, 0, 'series-analysis-v15', 11, NULL, 'queued', 'match_mutation'
        )
      """.update.run.transact(transactor)
      _ <- sql"""
        UPDATE series_analysis_title_states
        SET algorithm_version = 'series-analysis-v15',
            artifact_schema_version = 11,
            validation_contract_id = 'series-analysis-artifact-v11-full-validation-v2'
        WHERE game_title_id = $titleId
      """.update.run.transact(transactor)
      repo <- repository
      accepted <- repo.requestTitleRecalculation(titleId, accountId, "hash-coalesced-contract")
      stored <- sql"""
        SELECT job.validation_contract_id, request.validation_contract_id,
               request.assigned_job_id
        FROM series_analysis_jobs job
        JOIN series_analysis_job_requests request ON request.assigned_job_id = job.id
        WHERE job.id = $queuedJobId
      """.query[(Option[String], Option[String], Option[String])].unique.transact(transactor)
    yield
      accepted match
        case Right(value) =>
          assertEquals(value.target.flatMap(_.jobId), Some(queuedJobId))
          assertEquals(
            value.target.map(_.requestDisposition),
            Some("coalesced_into_queued_job"),
          )
        case Left(error) => fail(s"expected coalesced title request, got $error")
      assertEquals(
        stored,
        (
          Some("series-analysis-artifact-v11-full-validation-v2"),
          Some("series-analysis-artifact-v11-full-validation-v2"),
          Some(queuedJobId),
        ),
      )

  test("all-title request with no eligible titles does not create partial control state"):
    for
      repo <- repository
      result <- repo.requestAllRecalculation(accountId, "hash-no-titles")
      counts <- sql"""
        SELECT (SELECT COUNT(*)::int FROM series_analysis_operation_requests),
               (SELECT COUNT(*)::int FROM series_analysis_campaigns),
               (SELECT COUNT(*)::int FROM series_analysis_campaign_targets)
      """.query[(Int, Int, Int)].unique.transact(transactor)
    yield
      assertEquals(result, Left(AppError.AnalysisNoEligibleTitles()))
      assertEquals(counts, (0, 0, 0))

  test(
    "all-title request snapshots zero-match titles and replays after the desired contract changes"
  ):
    val secondId = GameTitleId.unsafeFromString("title-analysis-contract-2")
    for
      _ <- seedTitle
      _ <- new PostgresGameTitlesRepository[IO](transactor)
        .createWithNextDisplayOrder(GameTitle(secondId, "分析契約作品2", "momotetsu_2", 2, now))
      _ <- sql"""
        UPDATE series_analysis_title_states
        SET algorithm_version = 'series-analysis-v15',
            artifact_schema_version = 11,
            validation_contract_id = 'series-analysis-artifact-v11-full-validation-v2'
        WHERE game_title_id IN ($titleId, $secondId)
      """.update.run.transact(transactor)
      repo <- repository
      first <- repo.requestAllRecalculation(accountId, "hash-all-request")
      _ <- sql"""
        UPDATE series_analysis_title_states SET artifact_schema_version = 3,
          validation_contract_id = 'series-analysis-artifact-v3-full-validation-v1'
        WHERE game_title_id = $titleId
      """.update.run.transact(transactor)
      replay <- repo.requestAllRecalculation(accountId, "hash-all-request")
      snapshotCounts <-
        sql"""
        SELECT
          (SELECT COUNT(*)::int FROM series_analysis_operation_requests),
          (SELECT COUNT(*)::int FROM series_analysis_campaigns),
          (SELECT COUNT(*)::int FROM series_analysis_campaign_targets),
          (SELECT COUNT(*)::int FROM series_analysis_jobs),
          (SELECT COUNT(*)::int FROM series_analysis_jobs WHERE status = 'queued' AND available_at <= now())
      """.query[(Int, Int, Int, Int, Int)].unique.transact(transactor)
      snapshots <- sql"""
        SELECT game_title_id, input_revision, algorithm_version,
               artifact_schema_version, validation_contract_id, status, job_request_id
        FROM series_analysis_campaign_targets
        ORDER BY game_title_id
      """.query[(String, Long, String, Int, Option[String], String, Option[String])].to[List]
        .transact(transactor)
      campaignContract <- sql"""
        SELECT validation_contract_id FROM series_analysis_campaigns
      """.query[Option[String]].unique.transact(transactor)
    yield
      assertEquals(replay, first)
      first match
        case Right(value) =>
          assertEquals(value.targetCount, 2)
          assertEquals(value.target, None)
          value.campaign match
            case Some(campaign) => assertEquals(campaign.status, "expanding")
            case None => fail("accepted all-title recalculation has no campaign")
        case Left(error) => fail(s"expected accepted all-title request, got $error")
      assertEquals(snapshotCounts, (1, 1, 2, 0, 0))
      assertEquals(campaignContract, Some("series-analysis-artifact-v11-full-validation-v2"))
      assertEquals(
        snapshots,
        List(titleId.value, secondId.value).sorted.map(id =>
          (
            id,
            0L,
            "series-analysis-v15",
            11,
            Some("series-analysis-artifact-v11-full-validation-v2"),
            "pending",
            None,
          )
        ),
      )

  List(
    (2, Some("series-analysis-artifact-v2-full-validation-v1")),
    (3, Some("series-analysis-artifact-v3-full-validation-v1")),
    (7, Some("series-analysis-artifact-v7-full-validation-v1")),
    (4, None),
    (4, Some("unsupported-validator")),
  ).foreach { case (version, contract) =>
    test(
      s"new requests reject unsupported desired contracts without partial control state: $version / $contract"
    ):
      val secondId = GameTitleId.unsafeFromString("title-analysis-unsupported")
      for
        _ <- seedTitle
        _ <- new PostgresGameTitlesRepository[IO](transactor)
          .createWithNextDisplayOrder(GameTitle(secondId, "未対応作品", "momotetsu_2", 2, now))
        _ <- sql"""
          UPDATE series_analysis_title_states SET artifact_schema_version = $version, validation_contract_id = $contract
          WHERE game_title_id = $secondId
        """.update.run.transact(transactor)
        repo <- repository
        title <- repo.requestTitleRecalculation(secondId, accountId, "hash-unsupported-title")
        campaign <- repo.requestAllRecalculation(accountId, "hash-unsupported-all")
        counts <-
          sql"""
          SELECT (SELECT COUNT(*)::int FROM series_analysis_operation_requests),
                 (SELECT COUNT(*)::int FROM series_analysis_campaigns),
                 (SELECT COUNT(*)::int FROM series_analysis_campaign_targets),
                 (SELECT COUNT(*)::int FROM series_analysis_jobs),
                 (SELECT COUNT(*)::int FROM series_analysis_job_requests),
                 (SELECT COUNT(*)::int FROM series_analysis_jobs WHERE status = 'queued' AND available_at <= now())
        """.query[(Int, Int, Int, Int, Int, Int)].unique.transact(transactor)
      yield
        assertEquals(title, Left(AppError.AnalysisStateUnavailable()))
        assertEquals(campaign, Left(AppError.AnalysisStateUnavailable()))
        assertEquals(counts, (0, 0, 0, 0, 0, 0))
  }

  test("deleting a title closes its pending campaign target"):
    val artifactPayload = "{}".getBytes(StandardCharsets.UTF_8)
    for
      _ <- seedTitle
      _ <- insertPublishedArtifact(
        "artifact-analysis-delete",
        artifactPayload,
        0,
        1,
        Some("series-analysis-artifact-v11-full-validation-v2"),
        None,
        11,
        None,
      )
      _ <- pointToArtifacts("artifact-analysis-delete", None)
      analysis <- repository
      _ <- analysis.requestAllRecalculation(accountId, "hash-delete-campaign")
      _ <- new PostgresGameTitlesRepository[IO](transactor).delete(titleId)
      state <-
        sql"""
        SELECT
          (SELECT status FROM series_analysis_campaign_targets),
          (SELECT status FROM series_analysis_campaigns),
          (SELECT terminal_count FROM series_analysis_campaigns),
          (SELECT skipped_count FROM series_analysis_campaigns),
          (SELECT status FROM series_analysis_operation_requests),
          (SELECT COUNT(*)::int FROM series_analysis_job_requests),
          (SELECT COUNT(*)::int FROM series_analysis_jobs),
          (SELECT COUNT(*)::int FROM series_analysis_jobs WHERE status = 'queued' AND available_at <= now()),
          (SELECT COUNT(*)::int FROM series_analysis_artifacts)
      """.query[(String, String, Int, Int, String, Int, Int, Int, Int)].unique
          .transact(transactor)
    yield assertEquals(
      state,
      ("skipped_title_deleted", "terminal", 1, 1, "terminal", 0, 0, 0, 0),
    )

  test("concurrent title deletion counts both campaign targets after a campaign lock wait"):
    val otherTitleId = GameTitleId.unsafeFromString("title-concurrent-campaign")
    val titles = new PostgresGameTitlesRepository[IO](transactor)
    for
      _ <- seedTitle
      _ <- titles.createWithNextDisplayOrder(
        GameTitle(otherTitleId, "並行削除作品", "momotetsu_2", 2, now)
      )
      analysis <- repository
      _ <- analysis.requestAllRecalculation(accountId, "hash-concurrent-delete-campaign")
      locked <- Deferred[IO, Int]
      release <- Deferred[IO, Unit]
      holder <-
        Resource.fromAutoCloseable(IO.blocking(dataSource.getConnection)).use { connection =>
          val xa = Transactor.fromConnection[IO](connection, None)
          (for
            _ <- IO.blocking(connection.setAutoCommit(false))
            _ <- xa.rawTrans.apply(PostgresGameTitles.alg.delete(titleId))
            pid <- xa.rawTrans.apply(sql"SELECT pg_backend_pid()".query[Int].unique)
            _ <- locked.complete(pid)
            _ <- release.get
            _ <- IO.blocking(connection.commit())
          yield ()).onError(_ => IO.blocking(connection.rollback()))
        }.start
      pid <- locked.get
      waiter <- titles.delete(otherTitleId).start
      _ <- awaitBackendBlockedBy(pid).guarantee(release.complete(()).void)
      _ <- holder.joinWithNever
      _ <- waiter.joinWithNever
      state <- sql"""
        SELECT c.status, c.expanded_count, c.terminal_count, c.skipped_count, o.status
        FROM series_analysis_campaigns c
        JOIN series_analysis_operation_requests o ON o.id = c.operation_request_id
      """.query[(String, Int, Int, Int, String)].unique.transact(transactor)
    yield assertEquals(state, ("terminal", 2, 2, 2, "terminal"))

  test("aggregate reader accepts only current or previous bounded checksummed chunk"):
    val payload = Files.readAllBytes(
      repositoryFile("docs/schemas/fixtures/series-analysis/aggregate-payload-v7.json")
    )
    val payloadDepth = parser.parse(new String(payload, StandardCharsets.UTF_8))
      .fold(error => fail(s"invalid shared aggregate fixture: $error"), jsonDepth)
    for
      _ <- seedTitle
      _ <- insertPublishedArtifact(
        "artifact-analysis-previous",
        payload,
        0,
        payloadDepth,
        Some("series-analysis-artifact-v11-full-validation-v2"),
        None,
        11,
        None,
      )
      _ <- insertPublishedArtifact(
        "artifact-analysis-current",
        payload,
        0,
        payloadDepth,
        Some("series-analysis-artifact-v11-full-validation-v2"),
        None,
        11,
        None,
      )
      _ <- pointToArtifacts("artifact-analysis-current", Some("artifact-analysis-previous"))
      repo <- repository
      current <- repo.chunk(SeriesAnalysisChunkRequest(
        SeriesAnalysisChunkKind.Aggregate,
        titleId,
        "artifact-analysis-current",
        SeriesAnalysisScope.Overall,
      ))
      previous <- repo.chunk(SeriesAnalysisChunkRequest(
        SeriesAnalysisChunkKind.Aggregate,
        titleId,
        "artifact-analysis-previous",
        SeriesAnalysisScope.Overall,
      ))
      expired <- repo.chunk(SeriesAnalysisChunkRequest(
        SeriesAnalysisChunkKind.Aggregate,
        titleId,
        "artifact-not-readable",
        SeriesAnalysisScope.Overall,
      ))
    yield
      assertHydratedAggregate(current, "artifact-analysis-current")
      assertHydratedAggregate(previous, "artifact-analysis-previous")
      assertEquals(
        expired,
        Left(AppError.AnalysisArtifactExpired()),
      )

  test("chunk display metadata uses one read-only repeatable-read transaction"):
    val payload = Files.readAllBytes(
      repositoryFile("docs/schemas/fixtures/series-analysis/aggregate-payload-v7.json")
    )
    val depth = parser.parse(new String(payload, StandardCharsets.UTF_8))
      .fold(error => fail(s"invalid aggregate fixture: $error"), jsonDepth)
    val transactions = new java.util.concurrent.atomic.AtomicInteger(0)
    val after =
      for
        isolation <- sql"SHOW transaction_isolation".query[String].unique
        readOnly <- sql"SHOW transaction_read_only".query[String].unique
        _ <- doobie.free.connection.delay {
          if transactions.incrementAndGet() == 2 then
            assertEquals(isolation, "repeatable read")
            assertEquals(readOnly, "on")
        }
        _ <- doobie.free.connection.commit
      yield ()
    for
      _ <- seedTitle
      _ <- insertPublishedArtifact(
        "artifact-metadata-snapshot",
        payload,
        0,
        depth,
        Some("series-analysis-artifact-v11-full-validation-v2"),
        None,
        11,
        None,
      )
      _ <- pointToArtifacts("artifact-metadata-snapshot", None)
      repo <- PostgresSeriesAnalysisRepositories.create[IO](
        Transactor.after.set(transactor, after),
        SeriesAnalysisReadConfig.defaults,
      ).map(_.analysis)
      result <- repo.chunk(SeriesAnalysisChunkRequest(
        SeriesAnalysisChunkKind.Aggregate,
        titleId,
        "artifact-metadata-snapshot",
        SeriesAnalysisScope.Overall,
      ))
    yield
      assertHydratedAggregate(result, "artifact-metadata-snapshot")
      assertEquals(transactions.get(), 2)

  (List(2, 3, 7).map(version =>
    version -> s"series-analysis-artifact-v$version-full-validation-v1"
  ) :+ (9 -> "series-analysis-artifact-v9-full-validation-v4")).foreach {
    case (obsoleteVersion, contract) =>
      test(
        s"reader rejects stored generation $obsoleteVersion / $contract without deleting history"
      ):
        // Keep payload constant to isolate the publication metadata guard.
        val payload = Files.readAllBytes(
          repositoryFile("docs/schemas/fixtures/series-analysis/aggregate-payload-v7.json")
        )
        val depth = parser.parse(new String(payload, StandardCharsets.UTF_8))
          .fold(error => fail(s"invalid fixture: $error"), jsonDepth)
        for
          _ <- seedTitle
          _ <-
            insertPublishedArtifact(
              "old",
              payload,
              0,
              depth,
              Some(contract),
              None,
              obsoleteVersion,
              None
            )
          _ <- sql"""
          UPDATE series_analysis_title_states
          SET artifact_schema_version = $obsoleteVersion, validation_contract_id = $contract,
              current_artifact_id = 'old', pending_work = false
          WHERE game_title_id = $titleId
        """.update.run.transact(transactor)
          _ <- sql"""
          UPDATE series_analysis_title_states
          SET artifact_schema_version = 11,
              validation_contract_id = 'series-analysis-artifact-v11-full-validation-v2',
              pending_work = true
          WHERE game_title_id = $titleId
        """.update.run.transact(transactor)
          repo <- repository
          status <- repo.status(titleId)
          chunk <- repo.chunk(SeriesAnalysisChunkRequest(
            SeriesAnalysisChunkKind.Aggregate,
            titleId,
            "old",
            SeriesAnalysisScope.Overall
          ))
          retained <- sql"SELECT COUNT(*)::int FROM series_analysis_artifacts WHERE id = 'old'"
            .query[Int].unique.transact(transactor)
        yield
          assertEquals(status, Left(AppError.AnalysisStateUnavailable()))
          assertEquals(chunk, Left(AppError.AnalysisArtifactExpired()))
          assertEquals(retained, 1)
  }

  test("bounded reads distinguish invalid scopes, corrupted indexed chunks and oversized material"):
    val payload = Files.readAllBytes(
      repositoryFile("docs/schemas/fixtures/series-analysis/aggregate-payload-v7.json")
    )
    val depth =
      parser.parse(new String(payload, StandardCharsets.UTF_8)).toOption.map(jsonDepth).get
    val request = SeriesAnalysisChunkRequest(
      SeriesAnalysisChunkKind.Aggregate,
      titleId,
      "artifact-bounded",
      SeriesAnalysisScope.Overall,
    )
    for
      _ <- seedTitle
      _ <- insertPublishedArtifact(
        request.artifactId,
        payload,
        0,
        depth,
        Some("series-analysis-artifact-v11-full-validation-v2"),
        None,
        11,
        None,
      )
      _ <- pointToArtifacts(request.artifactId, None)
      repo <- repository
      absent <- repo.chunk(request.copy(kind = SeriesAnalysisChunkKind.Review))
      missing <- repo.chunk(request.copy(scope =
        SeriesAnalysisScope.Season(
          SeasonMasterId.unsafeFromString("absent-season")
        )
      ))
      bounded <- PostgresSeriesAnalysisRepositories.create[IO](
        transactor,
        SeriesAnalysisReadConfig.defaults.copy(maxEncodedBytes = payload.length.toLong - 1)
      ).map(_.analysis)
      oversized <- bounded.chunk(request)
    yield
      assertEquals(
        absent,
        Left(AppError.Internal("A published analysis scope resource is missing."))
      )
      assertEquals(missing, Left(AppError.AnalysisScopeNotFound()))
      assertEquals(oversized, Left(AppError.Internal("Invalid analysis artifact metadata.")))

  test("match context classifies live identity and pinned content in one snapshot"):
    val aggregate = Files.readAllBytes(
      repositoryFile("docs/schemas/fixtures/series-analysis/aggregate-payload-v7.json")
    )
    val depth =
      parser.parse(new String(aggregate, StandardCharsets.UTF_8)).toOption.map(jsonDepth).get
    val context = Files.readString(
      repositoryFile("docs/schemas/fixtures/series-analysis/match-context-payload-v1.json")
    ).replace("member-1", "member_ponta").getBytes(StandardCharsets.UTF_8)
    val request = SeriesAnalysisChunkRequest(
      SeriesAnalysisChunkKind.MatchContext,
      titleId,
      "artifact-context",
      SeriesAnalysisScope.Overall,
      matchId = Some(MatchId.unsafeFromString("match-1"))
    )
    def inclusion(result: Either[AppError, momo.api.domain.SeriesAnalysisChunk]) =
      result.flatMap(chunk =>
        parser.parse(new String(chunk.payload, StandardCharsets.UTF_8)).flatMap(
          _.hcursor.downField("inclusion").get[String]("status")
        ).leftMap(_ => AppError.Internal("invalid context response"))
      )
    for
      _ <- seedTitle
      _ <-
      (sql"""INSERT INTO season_masters (id, game_title_id, name, display_order)
          VALUES ('context-season', $titleId, '年度', 1), ('different-season', $titleId, '別年度', 2)""".update.run *>
        sql"""INSERT INTO map_masters (id, game_title_id, name, display_order)
          VALUES ('context-map', $titleId, '地図', 1)""".update.run *>
        sql"""INSERT INTO held_events (id, held_date_iso, start_at)
          VALUES ('context-event', '2026-08-09', $now)""".update.run *>
        sql"""INSERT INTO matches (id, held_event_id, match_no_in_event, game_title_id,
          layout_family, season_master_id, owner_member_id, map_master_id, played_at,
          created_by_account_id, analysis_revision)
          VALUES ('match-1', 'context-event', 1, $titleId, 'momotetsu_2', 'context-season',
            'member_ponta', 'context-map', $now, $accountId, 1)""".update.run *>
        sql"""INSERT INTO match_players (match_id, member_id, play_order, rank,
          total_assets_man_yen, revenue_man_yen)
          SELECT 'match-1', p.id, p.n, p.n, 0, 0 FROM (
            VALUES ('member_eu', 1), ('member_ponta', 2), ('member_akane_mami', 3), ('member_otaka', 4)
          ) p(id, n)""".update.run).transact(transactor)
      _ <- insertPublishedArtifact(
        request.artifactId,
        aggregate,
        0,
        depth,
        Some("series-analysis-artifact-v11-full-validation-v2"),
        Some(context),
        11,
        None,
      )
      _ <- pointToArtifacts(request.artifactId, None)
      repo <- repository
      included <- repo.chunk(request)
      missing <- repo.chunk(request.copy(matchId = Some(MatchId.unsafeFromString("missing-match"))))
      expired <- repo.chunk(request.copy(artifactId = "expired-artifact"))
      outside <- repo.chunk(request.copy(scope =
        SeriesAnalysisScope.Season(
          SeasonMasterId.unsafeFromString("different-season")
        )
      ))
      noChunk <- repo.chunk(request.copy(scope =
        SeriesAnalysisScope.Season(
          SeasonMasterId.unsafeFromString("context-season")
        )
      ))
      matches = new PostgresMatchesRepository[IO](transactor)
      saved <- matches.find(MatchId.unsafeFromString("match-1"))
      record = saved.getOrElse(fail("seeded match is missing"))
      _ <- matches.update(
        record.id,
        MatchFixtures.update(record.copy(ownerMemberId = MemberId.unsafeFromString("member_eu"))),
        now.plusSeconds(1)
      )
      revised <- sql"SELECT owner_member_id, analysis_revision FROM matches WHERE id = 'match-1'"
        .query[(String, Long)].unique.transact(transactor)
      changed <- repo.chunk(request)
    yield
      assertEquals(inclusion(included), Right("included"))
      assertEquals(missing, Left(AppError.NotFound("match", "missing-match")))
      assertEquals(expired, Left(AppError.AnalysisArtifactExpired()))
      assertEquals(inclusion(outside), Right("not_in_scope"))
      assertEquals(inclusion(noChunk), Right("not_in_artifact"))
      assertEquals(inclusion(changed), Right("match_changed_since_artifact"))
      assertEquals(revised, ("member_eu", 2L))
      val includedJson = included.toOption.flatMap(chunk =>
        parser.parse(new String(chunk.payload, StandardCharsets.UTF_8)).toOption
      ).get
      assertEquals(
        includedJson.hcursor.downField("match").get[String]("ownerMemberId"),
        Right("member_ponta")
      )
      val changedJson = changed.toOption.flatMap(chunk =>
        parser.parse(new String(chunk.payload, StandardCharsets.UTF_8)).toOption
      ).get
      assertEquals(changedJson.hcursor.downField("match").focus, Some(Json.Null))
      assertEquals(
        changedJson.hcursor.downField("match").get[String]("ownerMemberId").toOption,
        None
      )

  test("exact reader fails closed when the active release still points to a legacy artifact"):
    val payload = Files.readAllBytes(
      repositoryFile("docs/schemas/fixtures/series-analysis/aggregate-payload-v7.json")
    )
    val payloadDepth = parser.parse(new String(payload, StandardCharsets.UTF_8))
      .fold(error => fail(s"invalid shared aggregate fixture: $error"), jsonDepth)
    val artifactId = "artifact-analysis-legacy"
    for
      _ <- seedTitle
      _ <- sql"""
        UPDATE series_analysis_title_states
        SET artifact_schema_version = 2, validation_contract_id = NULL
        WHERE game_title_id = $titleId
      """.update.run.transact(transactor)
      _ <- insertPublishedArtifact(
        artifactId,
        payload,
        itemCount = 0,
        nestingDepth = payloadDepth,
        validationContractId = None,
        contextPayload = None,
        2,
        None,
      )
      _ <- sql"""
        UPDATE series_analysis_title_states
        SET current_artifact_id = $artifactId, pending_work = false
        WHERE game_title_id = $titleId
      """.update.run.transact(transactor)
      repo <- repository
      status <- repo.status(titleId)
      chunk <- repo.chunk(SeriesAnalysisChunkRequest(
        SeriesAnalysisChunkKind.Aggregate,
        titleId,
        artifactId,
        SeriesAnalysisScope.Overall,
      ))
    yield
      assertEquals(status, Left(AppError.AnalysisStateUnavailable()))
      assertEquals(chunk, Left(AppError.AnalysisArtifactExpired()))

  test("pinned evidence reads current notes without changing its selection or stored payload"):
    val aggregate = Files.readAllBytes(
      repositoryFile("docs/schemas/fixtures/series-analysis/aggregate-payload-v7.json")
    )
    val evidence = Files.readString(repositoryFile(
      "docs/schemas/fixtures/series-analysis/expected-rank-gap-evidence-drilldown-payload-v4.json"
    )).replace("member-1", "member_ponta").getBytes(StandardCharsets.UTF_8)
    val request = SeriesAnalysisChunkRequest(
      SeriesAnalysisChunkKind.Drilldown,
      titleId,
      "artifact-evidence-notes",
      SeriesAnalysisScope.Overall,
      memberId = Some(MemberId.unsafeFromString("member_ponta")),
      metric = Some(SeriesAnalysisDrilldownMetric.ExpectedRankGapEvidence),
    )
    val matchId = MatchId.unsafeFromString("match-31")
    val maximumNote = "😀" * MatchNoteBody.MaximumCodePoints
    def rows(result: Either[AppError, SeriesAnalysisChunk]): List[Json] =
      val chunk = result.fold(error => fail(s"failed to read evidence: $error"), identity)
      assertEquals(chunk.artifact.artifactId, request.artifactId)
      parser.parse(new String(chunk.payload, StandardCharsets.UTF_8))
        .flatMap(_.hcursor.downField("payload").get[List[Json]]("above"))
        .fold(error => fail(s"invalid evidence response: $error"), identity)
    for
      _ <- seedTitle
      _ <-
      (sql"""INSERT INTO season_masters (id, game_title_id, name, display_order)
          VALUES ('evidence-season', $titleId, '年度', 1)""".update.run *>
        sql"""INSERT INTO map_masters (id, game_title_id, name, display_order)
          VALUES ('evidence-map', $titleId, '地図', 1)""".update.run *>
        sql"""INSERT INTO held_events (id, held_date_iso, start_at)
          VALUES ('evidence-event', '2026-08-09', $now)""".update.run *>
        sql"""INSERT INTO matches (id, held_event_id, match_no_in_event, game_title_id,
          layout_family, season_master_id, owner_member_id, map_master_id, played_at,
          created_by_account_id)
          VALUES ($matchId, 'evidence-event', 1, $titleId, 'momotetsu_2', 'evidence-season',
            'member_ponta', 'evidence-map', $now, $accountId)""".update.run *>
        sql"""INSERT INTO match_players (match_id, member_id, play_order, rank,
          total_assets_man_yen, revenue_man_yen)
          SELECT $matchId, p.id, p.n, p.n, 0, 0 FROM (
            VALUES ('member_eu', 1), ('member_ponta', 2), ('member_akane_mami', 3), ('member_otaka', 4)
          ) p(id, n)""".update.run).transact(transactor)
      _ <- insertPublishedArtifact(
        request.artifactId,
        aggregate,
        0,
        parser.parse(new String(aggregate, StandardCharsets.UTF_8)).toOption.map(jsonDepth).get,
        Some("series-analysis-artifact-v11-full-validation-v2"),
        None,
        11,
        Some(evidence),
      )
      _ <- pointToArtifacts(request.artifactId, None)
      notes = new PostgresMatchNotesRepository[IO](transactor)
      _ <- notes.replace(
        matchId,
        MatchNoteVersion.Initial,
        MatchNoteBody.fromString(maximumNote).toOption.flatten,
        accountId,
        now
      )
      repo <- repository
      first <- repo.chunk(request)
      _ <- notes.replace(
        matchId,
        MatchNoteVersion.Initial.next,
        MatchNoteBody.fromString("更新したメモ").toOption.flatten,
        accountId,
        now.plusSeconds(1)
      )
      updated <- repo.chunk(request)
      _ <- sql"DELETE FROM matches WHERE id = $matchId".update.run.transact(transactor)
      deleted <- repo.chunk(request)
      stored <- sql"""SELECT payload FROM series_analysis_drilldown_artifacts
        WHERE artifact_id = ${request.artifactId}""".query[Array[Byte]].unique.transact(transactor)
    yield
      val firstRows = rows(first)
      val updatedRows = rows(updated)
      val deletedRows = rows(deleted)
      assertEquals(firstRows.head.hcursor.get[String]("note"), Right(maximumNote))
      assertEquals(updatedRows.head.hcursor.get[String]("note"), Right("更新したメモ"))
      assert(deletedRows.forall(_.hcursor.downField("note").focus.contains(Json.Null)))
      assert(firstRows.tail.forall(_.hcursor.downField("note").focus.contains(Json.Null)))
      def withoutNotes(values: List[Json]) = values.map(_.mapObject(_.remove("note")))
      assertEquals(withoutNotes(firstRows), withoutNotes(updatedRows))
      assertEquals(withoutNotes(firstRows), withoutNotes(deletedRows))
      assertEquals(stored.toList, evidence.toList)

  private def insertPublishedArtifact(
      artifactId: String,
      payload: Array[Byte],
      itemCount: Int,
      nestingDepth: Int,
      validationContractId: Option[String],
      contextPayload: Option[Array[Byte]],
      artifactSchemaVersion: Int,
      drilldownPayload: Option[Array[Byte]],
  ): IO[Unit] =
    val algorithmVersion = "series-analysis-v15"
    val length = payload.length
    val checksum = sha256(payload)
    val outlookInventory = if artifactSchemaVersion == 11 then
      SeriesAnalysisPublicationFixtures.addUnreadOutlookInventory(artifactId)
    else ().pure[doobie.ConnectionIO]
    (sql"""
      INSERT INTO series_analysis_artifacts (
        id, game_title_id, input_revision, algorithm_version,
        artifact_schema_version, validation_contract_id, source_input_checksum, root_checksum,
        status, aggregate_chunk_count, review_chunk_count,
        drilldown_chunk_count, match_context_chunk_count,
        encoded_bytes, decoded_bytes, published_at, scope_keys
      ) VALUES (
        $artifactId, $titleId, 0, $algorithmVersion,
        $artifactSchemaVersion, NULL,
        'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
        'sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
        'staging', 1, 0, ${drilldownPayload.size}, ${contextPayload.size}, $length, $length, NULL, ARRAY['overall']
      )
    """.update.run.void *> sql"""
      INSERT INTO series_analysis_scope_aggregate_artifacts (
        artifact_id, scope_key, scope_kind, payload,
        encoded_bytes, decoded_bytes, item_count, nesting_depth, checksum
      ) VALUES (
        $artifactId, 'overall', 'overall', $payload,
        $length, $length, $itemCount, $nestingDepth, $checksum
      )
    """.update.run.void *> contextPayload.traverse_ { context =>
      val size = context.length
      val checksum = sha256(context)
      val depth =
        parser.parse(new String(context, StandardCharsets.UTF_8)).toOption.map(jsonDepth).get
      sql"""INSERT INTO series_analysis_match_context_artifacts (
        artifact_id, scope_key, scope_kind, match_id, source_match_revision, payload,
        encoded_bytes, decoded_bytes, item_count, nesting_depth, checksum
      ) VALUES ($artifactId, 'overall', 'overall', 'match-1', 1, $context,
        $size, $size, 1, $depth, $checksum)""".update.run.void
    } *> drilldownPayload.traverse_ { drilldown =>
      val size = drilldown.length
      val checksum = sha256(drilldown)
      val depth = parser.parse(new String(drilldown, StandardCharsets.UTF_8))
        .toOption.map(jsonDepth).get
      sql"""INSERT INTO series_analysis_drilldown_artifacts (
        artifact_id, scope_key, scope_kind, member_id, metric_id, payload,
        encoded_bytes, decoded_bytes, item_count, nesting_depth, checksum
      ) VALUES ($artifactId, 'overall', 'overall', 'member_ponta',
        ${SeriesAnalysisDrilldownMetric.ExpectedRankGapEvidence.id}, $drilldown,
        $size, $size, 40, $depth, $checksum)""".update.run.void
    } *> outlookInventory *> validationContractId.traverse_(contractId => sql"""
      UPDATE series_analysis_artifacts
      SET validation_contract_id = $contractId
      WHERE id = $artifactId AND status = 'staging'
    """.update.run.void) *> sql"""
      UPDATE series_analysis_artifacts
      SET status = 'published', published_at = now()
      WHERE id = $artifactId AND status = 'staging'
    """.update.run.void).transact(transactor)

  private def pointToArtifacts(currentId: String, previousId: Option[String]): IO[Unit] = sql"""
      UPDATE series_analysis_title_states
      SET algorithm_version = 'series-analysis-v15',
          artifact_schema_version = 11,
          validation_contract_id = 'series-analysis-artifact-v11-full-validation-v2',
          current_artifact_id = $currentId,
          previous_artifact_id = $previousId,
          pending_work = false
      WHERE game_title_id = $titleId
    """.update.run.void.transact(transactor)

  private def assertHydratedAggregate(
      result: Either[AppError, momo.api.domain.SeriesAnalysisChunk],
      artifactId: String,
  ): Unit = result match
    case Right(chunk) =>
      val payload = parser.parse(new String(chunk.payload, StandardCharsets.UTF_8))
        .fold(error => fail(s"expected JSON analysis payload, got $error"), identity)
      val cursor = payload.hcursor
      assertEquals(cursor.get[Int]("schemaVersion"), Right(7))
      assertEquals(cursor.downField("artifact").get[String]("artifactId"), Right(artifactId))
      assertEquals(cursor.downField("scope").get[String]("displayName"), Right("総合"))
    case Left(error) => fail(s"expected hydrated aggregate $artifactId, got $error")

  private def jsonDepth(value: Json): Int = value.arrayOrObject(
    1,
    values => 1 + values.map(jsonDepth).maxOption.getOrElse(0),
    fields => 1 + fields.values.map(jsonDepth).maxOption.getOrElse(0),
  )

  private def sha256(bytes: Array[Byte]): String =
    val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
    s"sha256:${digest.map(value => f"${value & 0xff}%02x").mkString}"
end PostgresSeriesAnalysisRepositorySpec
