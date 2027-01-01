package momo.api.adapters.postgres

import java.nio.file.Files
import java.time.Instant

import scala.concurrent.duration.DurationInt

import cats.effect.{Deferred, IO}
import cats.syntax.all.*
import io.circe.{parser, Json}
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.config.SeriesAnalysisReadConfig
import momo.api.db.Database
import momo.api.domain.*
import momo.api.domain.SeriesPlayerRadarCommand as Command
import momo.api.domain.ids.*
import momo.api.errors.AppError
import momo.api.integration.IntegrationSuite
import momo.api.repositories.MatchConfirmationResult
import momo.api.testing.AppErrorAssertions.assertRight
import momo.api.testing.SeriesAnalysisPublicationFixtures.radarDocument
import momo.api.testing.{JsonSchemaAssertions, MatchFixtures, SeriesAnalysisPublicationFixtures}
import momo.api.usecases.seriesanalysis.RequestSeriesPlayerRadarOperation

final class PostgresSeriesPlayerRadarRepositorySpec extends IntegrationSuite
    with JsonSchemaAssertions:
  private val title = GameTitleId.unsafeFromString("title")
  private val account = AccountId.unsafeFromString("account_ponta")
  private val now = Instant.parse("2026-09-29T00:00:00Z")
  private val candidateId = "radar-candidate-ready"
  private val basisId = "radar-basis-ready"
  private val previewId = "radar-preview-ready"
  private val manualPreviewId = "manual-comparison-preview"

  private def readers =
    PostgresSeriesAnalysisRepositories.create[IO](transactor, SeriesAnalysisReadConfig.defaults)
  private def repo = readers.map(_.radar)
  private def seedTitle(using
      munit.Location): IO[Unit] = new PostgresGameTitlesRepository[IO](transactor)
    .createWithNextDisplayOrder(GameTitle(
      title,
      "レーダー契約作品",
      "momotetsu_2",
      1,
      now
    )).map(assertRight).void

  private def confirm(record: MatchRecord)(using munit.Location): IO[Unit] =
    new PostgresMatchConfirmationRepository[IO](transactor).confirm(record, None, now)
      .map(result => assertEquals(result, Right(MatchConfirmationResult.Confirmed)))

  private def candidateOf(operation: SeriesPlayerRadarOperation)(using munit.Location): String =
    operation.candidateId.getOrElse(fail(s"operation ${operation.operationId} has no candidate"))

  private def fixture(kind: String): Json = parser.parse(Files.readString(repositoryFile(
    s"docs/schemas/fixtures/series-analysis/radar-$kind-v1.json"
  )))
    .fold(error => fail(s"Invalid Rust fixture: $error"), identity)

  private def legacyBasis: Json = fixture("basis").mapObject(fields =>
    fields.remove("achievementCurve").remove("achievementGenerationSource")
  )

  /** Stored Worker output is the fixture here; these tests exercise acceptance, never recalculate it. */
  private def seedReady: IO[Unit] = seedReadyWithBasis(fixture("basis"))

  private def seedReadyWithBasis(basisPayload: Json): IO[Unit] =
    val basis = basisPayload.noSpaces
    val emptyAchievements = parser.parse(Files.readString(repositoryFile(
      "docs/schemas/fixtures/series-analysis/achievements-empty-payload-v2.json"
    ))).toOption.getOrElse(fail("Invalid achievement fixture"))
    val memberIds =
      List("a", "b", "c", "d").zip(List("member-1", "member-2", "member-3", "member-4")).toMap
    val achievementSummaries =
      emptyAchievements.hcursor.get[List[Json]](
        "summaries"
      ).getOrElse(fail("invalid summaries in radar fixture")).map { summary =>
        val players = summary.hcursor.get[List[Json]](
          "players"
        ).getOrElse(fail("invalid players in radar fixture")).map(player =>
          player.mapObject(_.add(
            "memberId",
            Json.fromString(memberIds(player.hcursor.get[String](
              "memberId"
            ).getOrElse(fail("invalid memberId in radar fixture"))))
          ))
        )
        summary.mapObject(_.add("players", Json.fromValues(players)))
      }
    val achievements =
      emptyAchievements.mapObject(_.add("summaries", Json.fromValues(achievementSummaries)))
    val source = fixture("source").mapObject(_.add("achievements", achievements)).noSpaces
    val result = fixture("candidate").noSpaces
    val after = fixture("evaluation")
    val checksum =
      after.hcursor.get[String]("basisChecksum").getOrElse(fail("missing basis checksum"))
    val sourceChecksum = fixture("basis").hcursor.downField("source").get[String]("sourceChecksum")
      .getOrElse(fail("missing source checksum"))
    val payload = Json.obj(
      "before" -> Json.Null,
      "after" -> after,
      "beforeAchievements" -> Json.Null,
      "afterAchievements" -> Json.obj(
        "achievementCurve" -> achievements.hcursor.downField("achievementCurve").focus.get,
        "summary" -> achievementSummaries.head
      )
    ).noSpaces
    (sql"""
      INSERT INTO series_radar_title_states(game_title_id) VALUES ($title)
      ON CONFLICT (game_title_id) DO NOTHING
    """.update.run *>
      sql"""
      INSERT INTO series_radar_bases
        (id, game_title_id, checksum, payload, source_snapshot, source_checksum, source_input_revision)
      SELECT $basisId, $title, $checksum, $basis::jsonb, $source::jsonb, $sourceChecksum, input_revision
      FROM series_analysis_title_states WHERE game_title_id = $title
    """.update.run *>
      sql"""
      INSERT INTO series_radar_candidates(id, game_title_id, basis_id, status, result, source_input_revision)
      SELECT $candidateId, $title, $basisId, 'ready', $result::jsonb, input_revision
      FROM series_analysis_title_states WHERE game_title_id = $title
    """.update.run *>
      sql"""
      INSERT INTO series_radar_previews
        (id, game_title_id, candidate_id, before_basis_id, input_revision, status, evaluation_snapshot, scope_keys)
      SELECT $previewId, $title, $candidateId, NULL, input_revision, 'ready', $source::jsonb, ARRAY['overall']
      FROM series_analysis_title_states WHERE game_title_id = $title
    """.update.run *> sql"""
      INSERT INTO series_radar_preview_scopes(preview_id, scope_key, payload)
      VALUES ($previewId, 'overall', $payload::jsonb)
    """.update.run).transact(transactor).void

  test(
    "radar materialization holds the shared analysis permit while freeing the sole database connection"
  ):
    val config =
      SeriesAnalysisReadConfig.defaults.copy(decodeConcurrency = 1, readTimeout = 30.seconds)
    val request = SeriesPlayerRadarPreviewRequest(title, previewId, SeriesAnalysisScope.Overall)
    val chunk = SeriesAnalysisChunkRequest(
      SeriesAnalysisChunkKind.Aggregate,
      title,
      "unused-artifact",
      SeriesAnalysisScope.Overall
    )
    Database.transactor[IO](dbFixture().databaseConfig.copy(poolSize = 1)).use { single =>
      for
        _ <- seedTitle *> seedMatchPrerequisites
        _ <- confirm(matchRecord)
        _ <- seedReady
        readers <- PostgresSeriesAnalysisRepositories.create[IO](single, config)
        materializing <- Deferred[IO, Unit]
        observed <- readers.radar.read(PostgresSeriesPlayerRadarReadOps.preview(request)) {
          (_: String) =>
            materializing.complete(()) *> IO.never[Either[AppError, SeriesPlayerRadarDocument]]
        }.background.use { _ =>
          for
            _ <- materializing.get.timeout(5.seconds)
            busy <- readers.analysis.chunk(chunk)
            ordinary <-
              new PostgresMatchesRepository[IO](single).find(matchRecord.id).timeout(5.seconds)
          yield (busy.left.toOption, ordinary.map(_.id))
        }
        // Exiting background.use cancelled the paused read and returned its permit.
        recovered <- readers.radar.radarPreview(request)
      yield
        assertEquals(
          observed,
          (Some(AppError.AnalysisReadBusy(config.busyRetryAfterSeconds)), Some(matchRecord.id))
        )
        assert(recovered.isRight, recovered.toString)
    }

  test("radar previews distinguish an oversized map label from an invalid scope"):
    def preview(id: String) = SeriesPlayerRadarPreviewRequest(
      title,
      previewId,
      SeriesAnalysisScope.Map(MapMasterId.unsafeFromString(id))
    )
    for
      _ <- seedTitle *> seedMatchPrerequisites *> seedReady
      repository <- repo
      _ <- sql"UPDATE map_masters SET name = repeat('x', 4096) WHERE id='east'".update.run.transact(
        transactor
      )
      oversized <- repository.radarPreview(preview("east"))
      absent <- repository.radarPreview(preview("absent"))
    yield
      assertEquals(oversized.left.toOption.map(_.code), Some("PAYLOAD_TOO_LARGE"))
      assertEquals(absent.left.toOption, Some(AppError.AnalysisScopeNotFound()))

  test("an empty season-map pair cannot borrow a saved radar preview with the same key"):
    def target(season: String, map: String) = SeriesPlayerRadarPreviewRequest(
      title,
      previewId,
      SeriesAnalysisScope.SeasonMap(
        SeasonMasterId.unsafeFromString(season),
        MapMasterId.unsafeFromString(map)
      )
    )
    val observed = target("winter:west", "east")
    val absent = target("winter", "west:east")
    val key = observed.scope.key
    for
      _ <- seedTitle *> seedMatchPrerequisites *> seedReady
      _ <-
      (sql"INSERT INTO season_masters(id, game_title_id, name, display_order) VALUES ('winter:west', $title, '冬後半', 2)".update.run *>
        sql"INSERT INTO map_masters(id, game_title_id, name, display_order) VALUES ('west:east', $title, '東西', 2)".update.run *>
        sql"UPDATE series_radar_previews SET scope_keys = array_append(scope_keys, $key) WHERE id = $previewId".update.run *>
        sql"""INSERT INTO series_radar_preview_scopes(preview_id, scope_key, payload)
          SELECT $previewId, $key, jsonb_build_object(
            'before', scores, 'after', scores, 'beforeAchievements', points, 'afterAchievements', points)
          FROM (
            SELECT jsonb_set(payload->'after', '{sample,mapCounts}', '[{"mapMasterId":"east","matchCount":40}]') scores,
              jsonb_set(payload->'afterAchievements', '{summary,mapMasterId}', '"east"') points
            FROM series_radar_preview_scopes WHERE preview_id = $previewId AND scope_key = 'overall'
          ) sample""".update.run).transact(transactor)
      repository <- repo
      actual <- repository.radarPreview(observed).map(radarDocument)
      empty <- repository.radarPreview(absent).map(radarDocument)
      _ <-
        sql"""UPDATE series_radar_preview_scopes
        SET payload = jsonb_set(payload, '{after,sample,mapCounts,0,mapMasterId}', '"winter:west:east"')
        WHERE preview_id = $previewId AND scope_key = $key""".update.run.transact(transactor)
      malformed <- repository.radarPreview(absent)
      _ <-
        sql"DELETE FROM series_radar_preview_scopes WHERE preview_id = $previewId AND scope_key = $key"
          .update.run.transact(transactor)
      missing <- repository.radarPreview(observed)
    yield
      assertEquals(absent.scope.key, key)
      assertEquals(actual.hcursor.downField("scope").get[String]("state"), Right("available"))
      assertEquals(empty.hcursor.downField("scope").get[String]("state"), Right("empty"))
      List("before", "after", "beforeAchievements", "afterAchievements").foreach { field =>
        assert(actual.hcursor.downField(field).focus.exists(!_.isNull))
        assertEquals(empty.hcursor.downField(field).focus, Some(Json.Null))
      }
      assertEquals(malformed.left.toOption.map(_.code), Some("INTERNAL_ERROR"))
      assertEquals(missing.left.toOption.map(_.code), Some("INTERNAL_ERROR"))

  test("the radar deadline includes materialization after the snapshot and returns the permit"):
    val config =
      SeriesAnalysisReadConfig.defaults.copy(decodeConcurrency = 1, readTimeout = 2.seconds)
    for
      _ <- seedTitle
      repository <- PostgresSeriesAnalysisRepositories.create[IO](transactor, config).map(_.radar)
      materializing <- Deferred[IO, Unit]
      expired <- repository.read(PostgresSeriesPlayerRadarReadOps.state(title)) { (_: String) =>
        materializing.complete(()) *> IO.never[Either[AppError, SeriesPlayerRadarDocument]]
      }.timeout(10.seconds)
      started <- materializing.tryGet
      recovered <- repository.radarState(title)
    yield
      assertEquals(started, Some(()))
      assertEquals(
        expired.left.toOption,
        Some(AppError.AnalysisReadBusy(config.busyRetryAfterSeconds))
      )
      assert(recovered.isRight, recovered.toString)

  test("concurrent retries retain one operation and candidate after the HTTP replay cache expires"):
    for
      _ <- seedTitle
      repository <- repo
      useCase = RequestSeriesPlayerRadarOperation[IO](repository)
      request = Command.Candidate(title)
      results <- (
        useCase.run(request, account, "same-candidate"),
        useCase.run(request, account, "same-candidate")
      ).parTupled
      counts <- sql"""
        SELECT (SELECT count(*)::int FROM series_radar_candidates),
          (SELECT count(*)::int FROM series_radar_operations)
      """.query[(Int, Int)].unique.transact(transactor)
      state <- repository.radarState(title)
    yield
      assertEquals(results._1, results._2)
      assertEquals(results._1.map(_.status), Right("pending"))
      assertEquals(counts, (1, 1))
      val pending = radarDocument(state)
      assertEquals(pending.hcursor.downField("currentBasis").focus, Some(Json.Null))
      assertEquals(
        pending.hcursor.downField("candidate").downField("achievementCurve").focus,
        Some(Json.Null)
      )

  List(
    "omitted legacy curve" -> None,
    "explicit legacy curve" -> Some(Json.obj(
      "thresholds" -> Json.fromValues(List(0, 15, 30, 60, 90).map(Json.fromInt))
    )),
    "point curve" -> Some(Json.obj(
      "pointThresholds" ->
        Json.fromValues(List(5, 15, 25, 40, 60, 90, 120, 180, 300).map(Json.fromInt))
    ))
  ).foreach { case (label, curve) =>
    test(s"pending generated candidates do not assume the current basis $label"):
      val basis = legacyBasis.mapObject(fields =>
        curve.fold(fields.remove("achievementCurve"))(fields.add("achievementCurve", _))
      )
      for
        _ <- seedTitle *> seedReadyWithBasis(basis)
        _ <-
        (sql"""UPDATE series_radar_title_states SET current_basis_id=$basisId,
            desired_basis_id=$basisId, current_applied_at=$now WHERE game_title_id=$title""".update.run *>
          sql"""UPDATE series_radar_candidates SET status='applied' WHERE id=$candidateId""".update.run)
          .transact(transactor)
        repository <- repo
        useCase = RequestSeriesPlayerRadarOperation[IO](repository)
        accepted <- useCase.run(
          Command.Candidate(title),
          account,
          "generated-with-current-basis"
        )
        document <- repository.radarState(title)
      yield
        assertEquals(accepted.map(_.status), Right("pending"))
        val state = radarDocument(document)
        val candidate = state.hcursor.downField("candidate")
        assertEquals(candidate.get[String]("originKind"), Right("generated"))
        assertEquals(candidate.downField("basisId").focus, Some(Json.Null))
        assertEquals(candidate.downField("sourceBasisId").focus, Some(Json.Null))
        assertEquals(candidate.downField("result").focus, Some(Json.Null))
        assertEquals(
          candidate.downField("achievementCurve").focus,
          Some(Json.Null)
        )
  }

  test(
    "withdrawal before job materialization fences the desired basis and retains a durable normal recovery"
  ):
    for
      _ <- seedTitle *> seedReady
      repository <- repo
      useCase = RequestSeriesPlayerRadarOperation[IO](repository)
      accepted <- useCase.run(
        Command.Apply(title, candidateId, previewId, None),
        account,
        "apply"
      )
      replay <- useCase.run(
        Command.Apply(title, candidateId, previewId, None),
        account,
        "apply"
      )
      requested <- titleState
      jobsBeforeWithdrawal <-
        sql"SELECT count(*)::int FROM series_analysis_jobs WHERE game_title_id = $title"
          .query[Int].unique.transact(transactor)
      withdrawn <- useCase.run(
        Command.Withdraw(title, candidateId),
        account,
        "withdraw"
      )
      finalState <- titleState
      original <- accepted.traverse(value => repository.radarOperation(title, value.operationId))
      pending <-
        sql"SELECT pending_work FROM series_analysis_title_states WHERE game_title_id = $title"
          .query[Boolean].unique.transact(transactor)
      recovery <- sql"""
        SELECT status, assigned_job_id FROM series_analysis_job_requests
        WHERE game_title_id = $title
      """.query[(String, Option[String])].to[List].transact(transactor)
    yield
      assertEquals(accepted, replay)
      assertEquals(accepted.map(_.status), Right("pending"))
      assertEquals(requested._1, Some(basisId))
      assertEquals(requested._2, None)
      assertEquals(requested._3, 1L)
      assertEquals(jobsBeforeWithdrawal, 0)
      assertEquals(withdrawn.map(_.status), Right("succeeded"))
      assertEquals(finalState, (None, None, 2L, None))
      assertEquals(original.toOption.flatMap(_.toOption).map(_.status), Some("withdrawn"))
      assertEquals(recovery, List(("pending", None)))
      assert(pending)

  test("application and withdrawal explicitly rebind an already queued ordinary job"):
    for
      _ <- seedTitle *> seedReady
      analysis <- readers.map(_.analysis)
      queued <- analysis.requestTitleRecalculation(title, account, "queued-before-apply")
      repository <- repo
      useCase = RequestSeriesPlayerRadarOperation[IO](repository)
      accepted <- useCase.run(
        Command.Apply(title, candidateId, previewId, None),
        account,
        "apply-queued"
      )
      applied <- queuedRadar
      withdrawal <- useCase.run(
        Command.Withdraw(title, candidateId),
        account,
        "withdraw-queued"
      )
      withdrawn <- queuedRadar
    yield
      assertEquals(assertRight(queued).target.map(_.gameTitleId), Some(title))
      assertEquals(accepted.map(_.status), Right("pending"))
      assertEquals(withdrawal.map(_.status), Right("succeeded"))
      assertEquals(applied, (Some(basisId), 1L))
      assertEquals(withdrawn, (None, 2L))

  test(
    "a stale comparison cannot be applied and a missing nonempty preview is not reported as empty"
  ):
    for
      _ <- seedTitle *> seedMatchPrerequisites *> seedReady
      repository <- repo
      initial <- repository.radarPreview(SeriesPlayerRadarPreviewRequest(
        title,
        previewId,
        SeriesAnalysisScope.Overall
      ))
      _ <- confirm(matchRecord)
      refused <- RequestSeriesPlayerRadarOperation[IO](repository).run(
        Command.Apply(title, candidateId, previewId, None),
        account,
        "stale-apply"
      )
      _ <-
      (sql"UPDATE series_radar_previews SET status = 'ready' WHERE id = $previewId".update.run *>
        sql"DELETE FROM series_radar_preview_scopes WHERE preview_id = $previewId".update.run).transact(
        transactor
      )
      missing <- repository.radarPreview(SeriesPlayerRadarPreviewRequest(
        title,
        previewId,
        SeriesAnalysisScope.Overall
      ))
      unchanged <- titleState
    yield
      assert(initial.isRight, initial.toString)
      assertEquals(refused.left.toOption.map(_.code), Some("CONFLICT"))
      assertEquals(missing.left.toOption.map(_.code), Some("INTERNAL_ERROR"))
      assertEquals(unchanged, (None, None, 0L, None))

  test("a new match carries the accepted basis into analysis but deleting a source still stops it"):
    for
      _ <- seedTitle *> seedMatchPrerequisites *> confirm(matchRecord) *> seedReady
      repository <- repo
      accepted <- RequestSeriesPlayerRadarOperation[IO](repository).run(
        Command.Apply(title, candidateId, previewId, None),
        account,
        "apply-before-confirmation"
      ).map(assertRight)
      _ <- confirm(nextMatch)
      active <- repository.radarOperation(title, accepted.operationId).map(assertRight)
      retained <- titleState
      queued <- queuedRadar
      preview <-
        sql"""
        SELECT p.status, p.evaluation_snapshot IS NOT NULL, j.input_revision - p.input_revision
        FROM series_radar_previews p JOIN series_analysis_jobs j ON j.game_title_id = p.game_title_id
        WHERE p.id = $previewId AND j.status = 'queued' AND j.work_kind = 'analysis'
      """.query[(String, Boolean, Long)].unique.transact(transactor)
      deleted <- new PostgresMatchesRepository[IO](transactor).delete(matchRecord.id)
      stopped <- repository.radarOperation(title, accepted.operationId).map(assertRight)
      rebound <- queuedRadar
    yield
      assertEquals(active.status, "pending")
      assertEquals(retained, (Some(basisId), None, 1L, Some(accepted.operationId)))
      assertEquals(queued, (Some(basisId), 1L))
      assertEquals(preview, ("stale", true, 1L))
      assert(deleted)
      assertEquals(stopped.status -> stopped.safeFailureCode, "failed" -> Some("source_changed"))
      assertEquals(rebound, (None, 2L))

  test("a different title joining the event still invalidates the accepted comparison"):
    val other = GameTitleId.unsafeFromString("other-title")
    for
      _ <- seedTitle *> seedMatchPrerequisites *> confirm(matchRecord) *> seedReady
      _ <- new PostgresGameTitlesRepository[IO](transactor)
        .createWithNextDisplayOrder(GameTitle(other, "別作品", "momotetsu_2", 2, now)).map(assertRight)
      _ <-
      (sql"INSERT INTO map_masters(id, game_title_id, name) VALUES ('west', $other, '西')".update.run *>
        sql"INSERT INTO season_masters(id, game_title_id, name) VALUES ('spring', $other, '春')".update.run)
        .transact(transactor)
      repository <- repo
      accepted <- RequestSeriesPlayerRadarOperation[IO](repository).run(
        Command.Apply(title, candidateId, previewId, None),
        account,
        "apply-before-event-change"
      ).map(assertRight)
      _ <- confirm(nextMatch.copy(
        gameTitleId = other,
        mapMasterId = MapMasterId.unsafeFromString("west"),
        seasonMasterId = SeasonMasterId.unsafeFromString("spring")
      ))
      stopped <- repository.radarOperation(title, accepted.operationId).map(assertRight)
      rebound <- queuedRadar
    yield
      assertEquals(
        stopped.status -> stopped.safeFailureCode,
        "failed" -> Some("evaluation_changed")
      )
      assertEquals(rebound, (None, 2L))

  test(
    "owner-only edits keep the comparison usable but a source result edit stops an accepted application"
  ):
    val original = matchRecord
    val ownerEdit = original.copy(ownerMemberId = MemberId.unsafeFromString("member_eu"))
    val resultEdit = ownerEdit.copy(playedAt = now.plusSeconds(1))
    for
      _ <- seedTitle *> seedMatchPrerequisites
      _ <- confirm(original)
      _ <- seedReady
      repository <- repo
      matches = new PostgresMatchesRepository[IO](transactor)
      savedOwner <-
        matches.update(ownerEdit.id, MatchFixtures.update(ownerEdit), now.plusSeconds(1))
      retained <- sql"""
        SELECT c.status, p.status FROM series_radar_candidates c
        JOIN series_radar_previews p ON p.candidate_id = c.id WHERE c.id = $candidateId
      """.query[(String, String)].unique.transact(transactor)
      accepted <- RequestSeriesPlayerRadarOperation[IO](repository).run(
        Command.Apply(title, candidateId, previewId, None),
        account,
        "owner-safe-apply"
      ).map(assertRight)
      _ <- matches.update(
        resultEdit.id,
        MatchFixtures.update(resultEdit).copy(expectedVersion =
          savedOwner.fold(error => fail(error.toString), _.analysisRevision)
        ),
        now.plusSeconds(2)
      ).map(assertRight)
      candidate <- sql"SELECT status FROM series_radar_candidates WHERE id = $candidateId"
        .query[String].unique.transact(transactor)
      application <- repository.radarOperation(title, accepted.operationId).map(assertRight)
      restored <- titleState
      rebound <- queuedRadar
    yield
      assertEquals(retained, ("ready", "ready"))
      assertEquals(candidate, "invalid")
      assertEquals(
        application.status -> application.safeFailureCode,
        "failed" -> Some("source_changed")
      )
      assertEquals(restored, (None, None, 2L, None))
      assertEquals(rebound, (None, 2L))

  test("incident-only edits stop an accepted application without invalidating its candidate"):
    val original = matchRecord
    val corrected = original.copy(players =
      FourPlayers.fromTrustedRow(
        original.players.toList.map(player =>
          player.copy(incidents = IncidentCounts.unsafeFromInts(1, 0, 0, 0, 0, 0))
        )
      ).fold(errors => fail(errors.toString), identity)
    )
    for
      _ <- seedTitle *> seedMatchPrerequisites
      _ <- confirm(original)
      _ <- seedReady
      repository <- repo
      accepted <- RequestSeriesPlayerRadarOperation[IO](repository).run(
        Command.Apply(title, candidateId, previewId, None),
        account,
        "incident-change-apply"
      ).map(assertRight)
      _ <- new PostgresMatchesRepository[IO](transactor)
        .update(corrected.id, MatchFixtures.update(corrected), now.plusSeconds(1)).map(assertRight)
      retained <- sql"""
        SELECT c.status, c.basis_id, p.status FROM series_radar_candidates c
        JOIN series_radar_previews p ON p.candidate_id = c.id WHERE c.id = $candidateId
      """.query[(String, Option[String], String)].unique.transact(transactor)
      operation <- repository.radarOperation(title, accepted.operationId).map(assertRight)
      restored <- titleState
      rebound <- queuedRadar
      refused <- RequestSeriesPlayerRadarOperation[IO](repository).run(
        Command.Apply(title, candidateId, previewId, None),
        account,
        "incident-change-stale-apply"
      )
      retried <- RequestSeriesPlayerRadarOperation[IO](repository).run(
        Command.Retry(title, accepted.operationId),
        account,
        "incident-change-retry"
      )
    yield
      assertEquals(retained, ("ready", Some(basisId), "stale"))
      assertEquals(
        operation.status -> operation.safeFailureCode,
        "failed" -> Some("evaluation_changed")
      )
      assertEquals(restored, (None, None, 2L, None))
      assertEquals(rebound, (None, 2L))
      assertEquals(refused.left.toOption.map(_.code), Some("CONFLICT"))
      assertEquals(retried.left.toOption.map(_.code), Some("CONFLICT"))

  test("a queued preparation never absorbs a normal manual or match-mutation request"):
    for
      _ <- seedTitle
      radar <- repo
      accepted <- RequestSeriesPlayerRadarOperation[IO](radar).run(
        Command.Candidate(title),
        account,
        "prepare"
      )
      operationId =
        accepted.toOption.map(_.operationId).getOrElse(fail("missing preparation operation"))
      _ <-
        sql"""
        INSERT INTO series_analysis_jobs(id, game_title_id, input_revision, algorithm_version,
          artifact_schema_version, validation_contract_id, status, trigger, work_kind, radar_operation_id)
        VALUES ('radar-prepare-job', $title, 0, 'series-analysis-v24', 16,
          'series-analysis-artifact-v16-full-validation-v1', 'queued', 'manual', 'radar_prepare', $operationId)
      """.update.run.transact(transactor)
      analysis <- readers.map(_.analysis)
      manual <- analysis.requestTitleRecalculation(title, account, "normal-during-prepare")
      _ <- PostgresSeriesAnalysisMutationOps.enqueueMatchMutation(List(title)).transact(transactor)
      assigned <-
        sql"SELECT assigned_job_id FROM series_analysis_job_requests WHERE game_title_id = $title"
          .query[Option[String]].to[List].transact(transactor)
      job <-
        sql"SELECT work_kind, input_revision FROM series_analysis_jobs WHERE id = 'radar-prepare-job'"
          .query[(String, Long)].unique.transact(transactor)
    yield
      assertEquals(manual.map(_.target.flatMap(_.jobId)), Right(None))
      assertEquals(assigned, List(None, None))
      assertEquals(job, ("radar_prepare", 0L))

  test(
    "valid empty scopes retain names, new records wait for analysis, and indexed missing chunks fail closed"
  ):
    val scope = SeriesAnalysisScope.SeasonMap(
      SeasonMasterId.unsafeFromString("winter"),
      MapMasterId.unsafeFromString("east")
    )
    for
      _ <- seedTitle *> seedMatchPrerequisites
      analysis <- readers.map(_.analysis)
      empty <- analysis.scopeStatus(SeriesAnalysisScopeStatusRequest(title, None, scope))
      _ <- confirm(matchRecord)
      waiting <- analysis.scopeStatus(SeriesAnalysisScopeStatusRequest(title, None, scope))
      _ <-
      (sql"""
        INSERT INTO series_analysis_artifacts(id, game_title_id, input_revision, algorithm_version,
          artifact_schema_version, source_input_checksum, root_checksum, status,
          aggregate_chunk_count, review_chunk_count, drilldown_chunk_count, match_context_chunk_count,
          encoded_bytes, decoded_bytes, scope_keys)
        SELECT 'artifact-scope-proof', $title, input_revision, 'series-analysis-v24', 16,
          'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
          'sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
          'staging', 2, 0, 0, 1, 2, 2, ARRAY['overall', ${scope.key}]
        FROM series_analysis_title_states WHERE game_title_id = $title
      """.update.run *> SeriesAnalysisPublicationFixtures.addUnreadOutlookInventory(
        "artifact-scope-proof"
      ) *> sql"""
        UPDATE series_analysis_artifacts
        SET validation_contract_id = 'series-analysis-artifact-v16-full-validation-v1'
        WHERE id = 'artifact-scope-proof'
      """.update.run *> sql"""
        UPDATE series_analysis_artifacts SET status = 'published', published_at = now()
        WHERE id = 'artifact-scope-proof'
      """.update.run *> sql"""
        UPDATE series_analysis_title_states SET current_artifact_id = 'artifact-scope-proof'
        WHERE game_title_id = $title
      """.update.run).transact(transactor)
      indexed <- analysis.scopeStatus(SeriesAnalysisScopeStatusRequest(
        title,
        Some("artifact-scope-proof"),
        scope
      ))
      missing <- analysis.chunk(SeriesAnalysisChunkRequest(
        SeriesAnalysisChunkKind.Aggregate,
        title,
        "artifact-scope-proof",
        scope
      ))
    yield
      assertEquals(
        empty.map(value => (value.state, value.seasonName, value.mapName)),
        Right(("empty", Some("冬"), Some("東")))
      )
      assertEquals(waiting.map(_.state), Right("awaiting_analysis"))
      assertEquals(indexed.map(_.state), Right("available"))
      assertEquals(missing.left.toOption.map(_.code), Some("INTERNAL_ERROR"))

  private def failPreparation(original: SeriesPlayerRadarOperation): IO[Unit] =
    (sql"""
      UPDATE series_radar_operations SET status = 'failed', finished_at = now(), safe_failure_code = 'calculation_failed'
      WHERE id = ${original.operationId}
    """.update.run *> sql"""
      UPDATE series_radar_candidates SET status = 'failed', safe_failure_code = 'calculation_failed'
      WHERE id = ${original.candidateId}
    """.update.run).transact(transactor).void

  test("retry of a failed manual save previews its saved candidate") {
    for
      _ <- seedTitle *> seedReady
      repository <- repo
      useCase = RequestSeriesPlayerRadarOperation[IO](repository)
      saved <- useCase.run(manualCommand, account, "manual-original")
        .map(assertRight)
      _ <- failPreparation(saved)
      preview <- useCase.run(Command.Retry(title, saved.operationId), account, "manual-retry")
        .map(assertRight)
      _ <- failPreparation(preview)
      compared <- useCase.run(Command.Retry(title, preview.operationId), account, "preview-retry")
    yield
      assertEquals(
        (preview.kind, preview.candidateId, preview.originOperationId),
        ("preview", saved.candidateId, Some(saved.operationId))
      )
      assert(preview.previewId.nonEmpty)
      assertEquals(
        compared.map(value => (value.kind, value.candidateId, value.originOperationId)),
        Right(("preview", saved.candidateId, Some(preview.operationId)))
      )
      assert(compared.exists(_.previewId.exists(id => !preview.previewId.contains(id))))
  }

  test(
    "retry resumes a confirmed failed candidate with a new inspectable operation and the same candidate"
  ):
    for
      _ <- seedTitle
      repository <- repo
      useCase = RequestSeriesPlayerRadarOperation[IO](repository)
      first <- useCase.run(
        Command.Candidate(title),
        account,
        "initial"
      )
      original = first.toOption.getOrElse(fail("candidate was not accepted"))
      retryCommand = Command.Retry(title, original.operationId)
      refused <- useCase.run(retryCommand, account, "retry-pending")
      _ <- failPreparation(original)
      accepted <- useCase.run(retryCommand, account, "retry-failed")
      replay <- useCase.run(retryCommand, account, "retry-failed")
      status <- sql"SELECT status FROM series_radar_candidates WHERE id = ${original.candidateId}"
        .query[String].unique.transact(transactor)
    yield
      assertEquals(refused.left.toOption.map(_.code), Some("CONFLICT"))
      assertEquals(accepted, replay)
      assertEquals(
        accepted.map(value =>
          (value.kind, value.status, value.originOperationId, value.candidateId)
        ),
        Right(("candidate", "pending", Some(original.operationId), original.candidateId))
      )
      assert(accepted.toOption.exists(_.operationId != original.operationId))
      assertEquals(status, "pending")

  test(
    "restoring the previous basis first creates a candidate and cannot silently change the published basis"
  ):
    val current = "radar-current-basis"
    for
      _ <- seedTitle *> seedReady
      _ <-
      (sql"""
        INSERT INTO series_radar_bases
          (id, game_title_id, checksum, payload, source_snapshot, source_checksum, source_input_revision)
        SELECT $current, game_title_id, checksum, payload, source_snapshot, source_checksum, source_input_revision
        FROM series_radar_bases WHERE id = $basisId
      """.update.run *>
        sql"""
        UPDATE series_radar_title_states SET current_basis_id = $current, desired_basis_id = $current,
          previous_basis_id = $basisId, current_applied_at = now(), previous_applied_at = now()
        WHERE game_title_id = $title
      """.update.run *>
        sql"UPDATE series_radar_candidates SET status = 'applied' WHERE id = $candidateId"
          .update.run).transact(transactor)
      repository <- repo
      useCase = RequestSeriesPlayerRadarOperation[IO](repository)
      refused <- useCase.run(
        Command.Restore(title, None),
        account,
        "restore-stale"
      )
      accepted <- useCase.run(
        Command.Restore(title, Some(current)),
        account,
        "restore"
      )
      unchanged <- titleState
      candidate <- accepted.traverse(value => sql"""
        SELECT status, basis_id FROM series_radar_candidates WHERE id = ${value.candidateId}
      """.query[(String, Option[String])].unique.transact(transactor))
      original = accepted.toOption.getOrElse(fail("restore was not accepted"))
      retry = Command.Retry(title, original.operationId)
      _ <- failPreparation(original)
      _ <-
        sql"""UPDATE series_radar_title_states SET previous_basis_id = NULL, previous_applied_at = NULL
        WHERE game_title_id = $title""".update.run.transact(transactor)
      stale <- useCase.run(retry, account, "changed-restore-retry")
      _ <-
        sql"""UPDATE series_radar_title_states SET previous_basis_id = $basisId, previous_applied_at = now()
        WHERE game_title_id = $title""".update.run.transact(transactor)
      retried <- useCase.run(retry, account, "same-restore-retry")
    yield
      assertEquals(refused.left.toOption.map(_.code), Some("CONFLICT"))
      assertEquals(
        accepted.map(value => (value.kind, value.status, value.basisId)),
        Right(("restore", "pending", Some(basisId)))
      )
      assertEquals(candidate, Right(("pending", Some(basisId))))
      assertEquals(unchanged, (Some(current), Some(current), 0L, None))
      assertEquals(stale.left.toOption.map(_.code), Some("CONFLICT"))
      assertEquals(
        retried.map(value =>
          (value.kind, value.candidateId, value.basisId, value.originOperationId)
        ),
        Right(("restore", original.candidateId, Some(basisId), Some(original.operationId)))
      )

  test("review acknowledgment applies only to the displayed evidence and survives a reload"):
    val monitoring = fixture("monitoring")
    val evidence = monitoring.hcursor.downField("reasons").downArray.get[String]("evidenceChecksum")
      .getOrElse(fail("monitoring fixture has no evidence"))
    for
      _ <- seedTitle *> seedReady
      _ <-
        sql"UPDATE series_radar_title_states SET monitor = ${monitoring.noSpaces}::jsonb WHERE game_title_id = $title"
          .update.run.transact(transactor)
      repository <- repo
      useCase = RequestSeriesPlayerRadarOperation[IO](repository)
      refused <- useCase.run(
        Command.Acknowledge(title, "outdated-evidence"),
        account,
        "ack-stale"
      )
      accepted <- useCase.run(
        Command.Acknowledge(title, evidence),
        account,
        "ack-current"
      )
      document <- repository.radarState(title)
    yield
      assertEquals(refused.left.toOption.map(_.code), Some("CONFLICT"))
      assertEquals(accepted.map(_.status), Right("succeeded"))
      val saved = radarDocument(document)
      assertEquals(
        saved.hcursor.get[List[String]]("acknowledgedEvidenceKeys"),
        Right(List(evidence))
      )

  test(
    "editing a captured result stops a manual-basis restore application while preserving its candidate"
  ):
    val manualBasis = fixture("basis").mapObject(_.add(
      "manual",
      Json.obj(
        "sourceBasisId" -> Json.fromString(basisId),
        "sourceCandidateId" -> Json.fromString(candidateId),
        "monitoringSource" ->
          fixture("basis").hcursor.downField("source").focus.getOrElse(Json.Null)
      )
    )).noSpaces
    for
      _ <- seedTitle *> seedMatchPrerequisites
      _ <- confirm(matchRecord)
      _ <- seedReady
      _ <-
      (sql"UPDATE series_radar_candidates SET status='withdrawn' WHERE id=$candidateId".update.run *>
        sql"""INSERT INTO series_radar_bases(id,game_title_id,checksum,payload,source_snapshot,source_checksum,source_input_revision)
          SELECT 'manual-basis',$title,checksum,$manualBasis::jsonb,source_snapshot,source_checksum,source_input_revision
          FROM series_radar_bases WHERE id=$basisId""".update.run *>
        sql"""INSERT INTO series_radar_candidates(id,game_title_id,basis_id,status,origin_kind)
          VALUES ('manual-restore',$title,'manual-basis','ready','restore')""".update.run *>
        sql"""INSERT INTO series_radar_previews(id,game_title_id,candidate_id,before_basis_id,input_revision,status,evaluation_snapshot)
          SELECT 'manual-preview',$title,'manual-restore',before_basis_id,input_revision,'ready',evaluation_snapshot
          FROM series_radar_previews WHERE id=$previewId""".update.run).transact(transactor)
      repository <- repo
      accepted <- RequestSeriesPlayerRadarOperation[IO](repository).run(
        Command.Apply(title, "manual-restore", "manual-preview", None),
        account,
        "manual-restore-apply"
      ).map(assertRight)
      _ <- confirm(nextMatch)
      carried <- repository.radarOperation(title, accepted.operationId).map(assertRight)
      _ <- new PostgresMatchesRepository[IO](transactor).update(
        matchRecord.id,
        MatchFixtures.update(matchRecord.copy(playedAt = now.plusSeconds(1))),
        now.plusSeconds(1)
      ).map(assertRight)
      candidate <- sql"SELECT status FROM series_radar_candidates WHERE id='manual-restore'".query[
        String
      ].unique.transact(transactor)
      operation <- repository.radarOperation(title, accepted.operationId).map(assertRight)
      state <- titleState
      // The Worker's publication fence records this code on the retained candidate as well.
      _ <- sql"""UPDATE series_radar_candidates SET safe_failure_code='evaluation_changed'
        WHERE id='manual-restore'""".update.run.transact(transactor)
      compared <- RequestSeriesPlayerRadarOperation[IO](repository).run(
        Command.Preview(title, "manual-restore"),
        account,
        "manual-restore-recompare"
      )
      failure <-
        sql"SELECT safe_failure_code FROM series_radar_candidates WHERE id='manual-restore'"
          .query[Option[String]].unique.transact(transactor)
    yield
      assertEquals(carried.status, "pending")
      assertEquals(candidate, "ready")
      assertEquals(
        operation.safeFailureCode,
        Some("evaluation_changed")
      )
      assertEquals(state, (None, None, 2L, None))
      assertEquals(compared.map(_.status), Right("pending"))
      assertEquals(failure, None)

  test("pre-manual durable candidate requests retain their idempotency fingerprint"):
    for
      _ <- seedTitle
      _ <-
      (sql"""INSERT INTO series_radar_candidates(id,game_title_id) VALUES ('legacy-candidate',$title)""".update.run *>
        sql"""INSERT INTO series_radar_operations(id,game_title_id,kind,candidate_id,requested_by,idempotency_key_hash,request_fingerprint)
          VALUES ('legacy-operation',$title,'candidate','legacy-candidate',$account,
            '215d8f2b05b32e88b18e3440b7fdd4a6da4764e0b2ebf3bac24d223b3644a269',
            '2bce677318f1469630b38142f57d71cc6b847799989ae95cfc43ba873d87f3e1')""".update.run).transact(
        transactor
      )
      repository <- repo
      result <- RequestSeriesPlayerRadarOperation[IO](repository).run(
        Command.Candidate(title),
        account,
        "legacy-radar-key"
      )
    yield assertEquals(result.map(_.operationId), Right("legacy-operation"))

  private def manualCommand: Command.Manual =
    val axes = fixture("basis").hcursor.get[List[Json]]("axes").toOption.getOrElse(fail("axes"))
      .map { axis =>
        SeriesPlayerRadarManualAxis(
          axis.hcursor.get[String]("axisId").getOrElse(fail("invalid axisId in radar fixture")),
          axis.hcursor.get[List[Double]](
            "thresholds"
          ).getOrElse(fail("invalid thresholds in radar fixture"))
        )
      }
    Command.Manual(
      title,
      expectedCandidateId = Some(candidateId),
      sourceBasisId = basisId,
      sourceCandidateId = Some(candidateId),
      manualInput = assertRight(SeriesPlayerRadarManualInput.from(axes, None))
    )

  test(
    "manual save atomically replaces a candidate, snapshots its actor, replays and fences competing saves"
  ):
    for
      _ <- seedTitle *> seedReady
      repository <- repo
      useCase = RequestSeriesPlayerRadarOperation[IO](repository)
      saved <- useCase.run(manualCommand, account, "manual-save")
      replay <- useCase.run(manualCommand, account, "manual-save")
      conflict <- useCase.run(manualCommand, account, "competing-save")
      rows <-
        sql"SELECT status, origin_kind, saved_by FROM series_radar_candidates ORDER BY created_at, id"
          .query[(String, String, Option[String])].to[List].transact(transactor)
      document <- repository.radarState(title)
      unchanged <- titleState
    yield
      assertEquals(saved.map(_.kind), Right("manual"))
      assertEquals(replay, saved)
      assertEquals(conflict.left.toOption.map(_.code), Some("CONFLICT"))
      assert(rows.contains(("withdrawn", "generated", None)))
      assert(rows.contains(("pending", "manual", Some(account.value))))
      assert(document.isRight, document.toString)
      assertEquals(unchanged, (None, None, 0L, None))

  test("achievement changes preserve manual input and preparation while making comparisons stale"):
    for
      _ <- seedTitle *> seedReady
      repository <- repo
      saved <- RequestSeriesPlayerRadarOperation[IO](repository)
        .run(manualCommand, account, "manual-before-achievement-change")
        .map(assertRight)
      before <-
        sql"SELECT manual_input::text FROM series_radar_candidates WHERE id=${saved.candidateId}"
          .query[String].unique.transact(transactor)
      _ <-
        sql"""INSERT INTO series_radar_previews
        (id,game_title_id,candidate_id,before_basis_id,input_revision,status,evaluation_snapshot,scope_keys)
        SELECT 'manual-achievement-preview',game_title_id,${saved.candidateId},before_basis_id,
          input_revision,'ready',evaluation_snapshot,scope_keys
        FROM series_radar_previews WHERE id=$previewId""".update.run.transact(transactor)
      _ <-
      (PostgresSeriesAnalysisMutationOps.enqueueMatchMutation(List(title)) *>
        PostgresSeriesPlayerRadarMutationOps.changed(List(title), None)).transact(transactor)
      retained <- sql"""SELECT c.status,c.manual_input::text,p.status,o.status
        FROM series_radar_candidates c
        JOIN series_radar_previews p ON p.candidate_id=c.id
        JOIN series_radar_operations o ON o.candidate_id=c.id
        WHERE c.id=${saved.candidateId} AND p.id='manual-achievement-preview'
      """.query[(String, String, String, String)].unique.transact(transactor)
    yield assertEquals(retained, ("pending", before, "stale", "pending"))

  test(
    "changing only achievement points persists the curve while legacy bases retain percentage presentation"
  ):
    val custom = SeriesPlayerRadarAchievementCurve(List(
      0.0, 10.0, 20.0, 30.0, 50.0, 75.0, 100.0, 150.0, 300.0
    ))
    val current = manualCommand.copy(
      expectedCurrentBasisId = Some(basisId),
      sourceCandidateId = None
    )
    def withCurve(curve: SeriesPlayerRadarAchievementCurve) = current.copy(
      manualInput =
        assertRight(SeriesPlayerRadarManualInput.from(current.manualInput.axes, Some(curve)))
    )
    for
      _ <- seedTitle *> seedReadyWithBasis(legacyBasis)
      _ <- sql"""UPDATE series_radar_title_states SET current_basis_id=$basisId,
        desired_basis_id=$basisId, current_applied_at=$now WHERE game_title_id=$title""".update.run.transact(
        transactor
      )
      repository <- repo
      useCase = RequestSeriesPlayerRadarOperation[IO](repository)
      unchanged <-
        useCase.run(current, account, "same-curve")
      saved <- useCase.run(withCurve(custom), account, "custom-curve")
      replay <- useCase.run(withCurve(custom), account, "custom-curve")
      differentPayload <-
        useCase.run(
          withCurve(custom.copy(pointThresholds = custom.pointThresholds.init :+ 200.0)),
          account,
          "custom-curve"
        )
      stored <-
        sql"SELECT manual_input::text FROM series_radar_candidates WHERE origin_kind='manual'"
          .query[String].unique.transact(transactor)
      document <- repository.radarState(title)
    yield
      assertEquals(unchanged.left.toOption.map(_.code), Some("CONFLICT"))
      assertEquals(saved.map(_.status), Right("pending"))
      assertEquals(replay, saved)
      assertEquals(differentPayload.left.toOption.map(_.code), Some("IDEMPOTENCY_PAYLOAD_MISMATCH"))
      assertEquals(
        parser.parse(stored).fold(
          error => fail(error.message),
          identity
        ).hcursor.downField("achievementCurve").get[List[Double]]("pointThresholds"),
        Right(custom.pointThresholds)
      )
      val state = radarDocument(document)
      assertEquals(
        state.hcursor.downField(
          "candidate"
        ).downField("achievementCurve").get[List[Double]]("pointThresholds"),
        Right(custom.pointThresholds)
      )
      assertEquals(
        state.hcursor.downField(
          "currentBasis"
        ).downField("achievementCurve").get[List[Double]]("thresholds"),
        Right(List(0.0, 10.0, 25.0, 50.0, 80.0))
      )
      assertEquals(
        state.hcursor.downField(
          "currentBasis"
        ).downField("basis").downField("achievementCurve").focus,
        None
      )

  test(
    "editing discard requires its actor and exact manual creation, and replay cannot withdraw a newer candidate"
  ):
    for
      _ <- seedTitle *> seedReady
      repository <- repo
      useCase = RequestSeriesPlayerRadarOperation[IO](repository)
      saved <- useCase.run(manualCommand, account, "discard-manual").map(assertRight)
      discard =
        Command.Withdraw(title, candidateOf(saved), Some(saved.operationId)): Command.Withdraw
      wrongActor <-
        useCase.run(discard, AccountId.unsafeFromString("account_akane_mami"), "wrong-actor")
      wrongCandidate <-
        useCase.run(discard.copy(candidateId = candidateId), account, "wrong-candidate")
      wrongOrigin <-
        useCase.run(discard.copy(originOperationId = Some("missing")), account, "wrong-origin")
      untouched <- repository.radarOperation(title, saved.operationId)
      withdrawn <- useCase.run(discard, account, "editing-discard")
      next <- useCase.run(
        Command.Candidate(title),
        account,
        "next-candidate"
      )
      replay <- useCase.run(discard, account, "editing-discard")
      changedKeyPayload <-
        useCase.run(discard.copy(originOperationId = None), account, "editing-discard")
      statuses <- sql"SELECT id, status FROM series_radar_candidates".query[(
          String,
          String
      )].to[List].transact(transactor)
      cancelled <- repository.radarOperation(title, saved.operationId)
      unchanged <- titleState
    yield
      List(wrongActor, wrongCandidate, wrongOrigin).foreach(result =>
        assertEquals(result.left.toOption.map(_.code), Some("CONFLICT"))
      )
      assertEquals(untouched.map(_.status), Right("pending"))
      assertEquals(
        withdrawn.map(value => (value.status, value.originOperationId)),
        Right(("succeeded", Some(saved.operationId)))
      )
      assertEquals(replay, withdrawn)
      assertEquals(
        changedKeyPayload.left.toOption.map(_.code),
        Some("IDEMPOTENCY_PAYLOAD_MISMATCH")
      )
      assertEquals(cancelled.map(_.status), Right("withdrawn"))
      assertEquals(statuses.toMap.get(candidateOf(saved)), Some("withdrawn"))
      assertEquals(statuses.toMap.get(candidateOf(assertRight(next))), Some("pending"))
      assertEquals(unchanged, (None, None, 0L, None))

  /** Materialize a completed manual comparison for application, discard, and publication. */
  private def readyManualComparison: IO[SeriesPlayerRadarOperation] =
    for
      _ <- seedTitle *> seedReady
      repository <- repo
      saved <- RequestSeriesPlayerRadarOperation[IO](repository)
        .run(manualCommand, account, "ready-manual-discard").map(assertRight)
      _ <-
      (sql"""UPDATE series_radar_candidates SET status='ready', basis_id=$basisId
        WHERE id=${saved.candidateId}""".update.run *>
        sql"""UPDATE series_radar_operations SET status='succeeded', finished_at=now()
          WHERE id=${saved.operationId}""".update.run *>
        sql"""INSERT INTO series_radar_previews
          (id,game_title_id,candidate_id,before_basis_id,input_revision,status,evaluation_snapshot,scope_keys)
          SELECT $manualPreviewId,game_title_id,${saved.candidateId},before_basis_id,input_revision,'ready',evaluation_snapshot,scope_keys
          FROM series_radar_previews WHERE id=$previewId""".update.run).transact(transactor)
    yield saved

  test(
    "editing discard never cancels an accepted application, while explicit withdrawal remains available"
  ):
    for
      saved <- readyManualComparison
      repository <- repo
      useCase = RequestSeriesPlayerRadarOperation[IO](repository)
      applied <- useCase.run(
        Command.Apply(title, candidateOf(saved), manualPreviewId, None),
        AccountId.unsafeFromString("account_akane_mami"),
        "another-actor-apply"
      )
      before <- titleState
      discard =
        Command.Withdraw(title, candidateOf(saved), Some(saved.operationId)): Command.Withdraw
      rejected <- useCase.run(discard, account, "discard-after-apply")
      retained <- titleState
      operation <- applied.traverse(value => repository.radarOperation(title, value.operationId))
      explicit <- useCase.run(discard.copy(originOperationId = None), account, "explicit-withdraw")
      // Even a withdrawn application is an accepted application: guarded discard is not rollback.
      stillRejected <- useCase.run(discard, account, "discard-after-explicit-withdraw")
    yield
      assertEquals(applied.map(_.status), Right("pending"))
      assertEquals(rejected.left.toOption.map(_.code), Some("CONFLICT"))
      assertEquals(retained, before)
      assertEquals(operation.toOption.flatMap(_.toOption).map(_.status), Some("pending"))
      assertEquals(explicit.map(_.status), Right("succeeded"))
      assertEquals(stillRejected.left.toOption.map(_.code), Some("CONFLICT"))

  test("an apply waiting for a committed editing discard cannot revive the candidate"):
    for
      saved <- readyManualComparison
      repository <- repo
      id = candidateOf(saved)
      (discarded, applied) <- commitWhileBlocked(
        xa =>
          PostgresSeriesAnalysisRepositories.create[IO](xa, SeriesAnalysisReadConfig.defaults)
            .flatMap(readers =>
              RequestSeriesPlayerRadarOperation[IO](readers.radar).run(
                Command.Withdraw(title, id, Some(saved.operationId)),
                account,
                "racing-discard"
              )
            ),
        RequestSeriesPlayerRadarOperation[IO](repository).run(
          Command.Apply(title, id, manualPreviewId, None),
          AccountId.unsafeFromString("account_akane_mami"),
          "racing-apply"
        ),
      )
      finalState <- titleState
      candidate <- sql"SELECT status FROM series_radar_candidates WHERE id=$id"
        .query[String].unique.transact(transactor)
      applications <- sql"SELECT status FROM series_radar_operations WHERE kind='apply'"
        .query[String].to[List].transact(transactor)
    yield
      assertEquals(discarded.map(_.status), Right("succeeded"))
      assertEquals(applied.left.toOption.map(_.code), Some("CONFLICT"))
      assertEquals(candidate, "withdrawn")
      assertEquals(applications, Nil)
      assertEquals(finalState, (None, None, 0L, None))

  test(
    "history paginates publications and preserves distinct manual saving and applying actors"
  ):
    val appliedBy = AccountId.unsafeFromString("account_akane_mami")
    for
      saved <- readyManualComparison
      _ <- List(
        ("history-a", candidateId, previewId),
        ("history-b", candidateId, previewId),
        ("history-c", candidateOf(saved), manualPreviewId),
      ).traverse_ { (id, candidate, preview) =>
        (sql"""INSERT INTO series_radar_operations(id,game_title_id,kind,status,candidate_id,preview_id,basis_id,
          requested_by,requested_by_display_name,idempotency_key_hash,request_fingerprint,finished_at)
          VALUES ($id,$title,'apply','succeeded',$candidate,$preview,$basisId,$appliedBy,'当時の適用者',$id,$id,$now)""".update.run *>
          sql"""INSERT INTO series_radar_revisions(operation_id,game_title_id,candidate_id,after_basis_id,change_kind,
          requested_by,requested_by_display_name,saved_by,saved_by_display_name,published_at)
          SELECT $id,$title,id,$basisId,origin_kind,$appliedBy,'当時の適用者',saved_by,
                 CASE WHEN saved_by IS NOT NULL THEN '当時の保存者' END,$now
          FROM series_radar_candidates WHERE id = $candidate""".update.run).transact(
          transactor
        ).void
      }
      repository <- repo
      first <- repository.radarHistory(SeriesPlayerRadarHistoryRequest(Some(title), 2, None))
      next <-
        repository.radarHistory(SeriesPlayerRadarHistoryRequest(Some(title), 2, Some("history-b")))
      detail <- repository.radarRevision("history-c")
    yield
      val firstPage = radarDocument(first).hcursor
      val nextPage = radarDocument(next).hcursor
      val revision = radarDocument(detail).hcursor
      assertEquals(firstPage.get[String]("nextCursor"), Right("history-b"))
      def revisionIds(page: io.circe.HCursor) =
        page.get[List[Json]]("items").flatMap(_.traverse(_.hcursor.get[String]("revisionId")))
      assertEquals(revisionIds(firstPage), Right(List("history-c", "history-b")))
      assertEquals(revisionIds(nextPage), Right(List("history-a")))
      assertEquals(nextPage.downField("nextCursor").focus, Some(Json.Null))
      val manual = revision.downField("revision")
      val listed = firstPage.downField("items").downArray
      assertEquals(listed.focus, manual.focus)
      assertEquals(listed.right.downField("savedBy").focus, Some(Json.Null))
      assertEquals(manual.get[String]("kind"), Right("manual"))
      def actor(id: AccountId, name: String) = Json.obj(
        "accountId" -> Json.fromString(id.value),
        "displayName" -> Json.fromString(name)
      )
      assertEquals(manual.get[Json]("savedBy"), Right(actor(account, "当時の保存者")))
      assertEquals(manual.get[Json]("appliedBy"), Right(actor(appliedBy, "当時の適用者")))
      assertEquals(revision.downField("afterBasis").focus, Some(fixture("basis")))

  private def titleState: IO[(Option[String], Option[String], Long, Option[String])] = sql"""
    SELECT desired_basis_id, current_basis_id, generation, active_operation_id
    FROM series_radar_title_states WHERE game_title_id = $title
  """.query[(Option[String], Option[String], Long, Option[String])].unique.transact(transactor)

  private def queuedRadar: IO[(Option[String], Long)] = sql"""
    SELECT radar_basis_id, radar_generation FROM series_analysis_jobs
    WHERE game_title_id = $title AND status = 'queued' AND work_kind = 'analysis'
  """.query[(Option[String], Long)].unique.transact(transactor)

  private def seedMatchPrerequisites: IO[Unit] =
    (sql"INSERT INTO map_masters(id, game_title_id, name, display_order) VALUES ('east', $title, '東', 1)".update.run *>
      sql"INSERT INTO season_masters(id, game_title_id, name, display_order) VALUES ('winter', $title, '冬', 1)".update.run *>
      sql"INSERT INTO held_events(id, held_date_iso, start_at) VALUES ('event-0000', '2026-09-29', $now)".update.run)
      .transact(transactor).void

  private def matchRecord: MatchRecord = MatchFixtures.matchRecord(
    id = MatchId.unsafeFromString("match-0000"),
    heldEventId = HeldEventId.unsafeFromString("event-0000"),
    matchNoInEvent = 1,
    titleId = title,
    seasonId = SeasonMasterId.unsafeFromString("winter"),
    mapId = MapMasterId.unsafeFromString("east"),
    playedAt = now,
    createdAt = now,
    memberValues = MatchFixtures.DbMemberValues,
  ).copy(layoutFamily = "momotetsu_2", createdByAccountId = account)

  private def nextMatch: MatchRecord = matchRecord.copy(
    id = MatchId.unsafeFromString("match-extra"),
    matchNoInEvent = MatchNoInEvent.unsafeFromInt(2),
    playedAt = now.plusSeconds(60)
  )
