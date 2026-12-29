package momo.api.adapters.postgres

import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.UUID

import cats.effect.{IO, Resource}
import cats.syntax.all.*
import io.circe.Json
import io.circe.parser.parse
import org.http4s.Status
import org.http4s.circe.*
import org.http4s.implicits.*
import org.typelevel.doobie.ConnectionIO
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.bootstrap.ApiApp
import momo.api.config.AppConfig
import momo.api.domain.SeriesInsight.{Configure, Request}
import momo.api.http.HttpAppTestFixtures
import momo.api.http.HttpAssertions.{expectOk, expectStatus}
import momo.api.testing.AppErrorAssertions.assertRight
import momo.api.testing.{JsonSchemaAssertions, TestTags}

final class PostgresSeriesInsightReadingsSpec extends PostgresSeriesInsightAdminFixtures
    with HttpAppTestFixtures with JsonSchemaAssertions:
  override protected def databaseTag: munit.Tag = TestTags.CanonicalDbIntegration
  override protected def identitySchema: PostgresIdentities = PostgresIdentities.Canonical
  override protected def runtimeResource(config: AppConfig): Resource[IO, ApiApp.WiredRuntime[IO]] =
    ApiApp.wiredWithHandles[IO](config.copy(database = Some(dbFixture().databaseConfig)))

  private val review = uri"/api/analytics/series-comparison/v3/review"
    .withQueryParam("gameTitleId", title.value)
  private def path(id: UUID) = review.withQueryParam("artifactId", id.toString)
  private def depth(value: Json): Int = value.arrayOrObject(
    1,
    values => 1 + values.map(depth).maxOption.getOrElse(0),
    fields => 1 + fields.values.map(depth).maxOption.getOrElse(0)
  )

  override protected def overallReview: ConnectionIO[(Array[Byte], Int)] =
    val source = Files.readString(
      repositoryFile("docs/schemas/fixtures/series-analysis/review-payload-v8.json")
    )
    val doc = parse(source).fold(error => fail(error.message), identity)
    val player = doc.hcursor.downField("playbookByPlayer").downArray.focus.get.noSpaces
    for
      members <- sql"SELECT legacy_id FROM members ORDER BY legacy_id".query[String].to[List]
      count <- sql"SELECT count(*)::int FROM matches".query[Int].unique
    yield
      val players = members.map(id =>
        parse(player.replace("member-1", id)).fold(error => fail(error.message), identity)
      )
      val json =
        doc.hcursor.downField("scope").downField("matchCount").set(Json.fromInt(count)).top.get
          .mapObject(_.add("playbookByPlayer", Json.fromValues(players)))
      (json.noSpaces.getBytes(StandardCharsets.UTF_8), depth(json))

  private def configure: IO[Unit] =
    PostgresSeriesInsightAdminOps.configure(
      Configure(title, None, true, true, true, true),
      admin
    ).transact(transactor).map(assertRight).void

  private def request(rebuild: Boolean): IO[String] =
    PostgresSeriesInsightAdminOps.overview(title).transact(transactor).map(assertRight).flatMap {
      view =>
        val estimate = if rebuild then view.rebuild else view.fill
        val command = Request(
          title,
          if rebuild then "rebuild" else "fill",
          estimate.quote,
          estimate.targets,
          estimate.maxMicros,
          rebuild
        )
        PostgresSeriesInsightAdminOps.request(command, admin, UUID.randomUUID().toString)
          .transact(transactor).map(result => assertRight(result).requestId)
    }

  private def succeed(id: String, body: Json): IO[Unit] =
    recordAttemptTx(
      id,
      "overall",
      None,
      body.noSpaces.replace("cited", "insight-match-1")
    ).transact(transactor)

  private def rejectEstimate(id: String): IO[Unit] =
    sql"""
      UPDATE series_insight_requests SET status='failed', reason_code='estimate_unavailable',
        updated_at=clock_timestamp() WHERE id=$id::uuid
    """.update.run.transact(transactor).void

  private def addGame: IO[UUID] =
    (sql"""
      INSERT INTO matches(
        id,legacy_id,held_event_id,legacy_held_event_id,match_no_in_event,game_title_id,
        layout_family,season_master_id,map_master_id,owner_member_id,created_by_account_id,played_at
      )
      SELECT gen_random_uuid(),repeat('a',128),held_event_id,legacy_held_event_id,5,game_title_id,
        layout_family,season_master_id,map_master_id,owner_member_id,created_by_account_id,played_at + interval '1 day'
      FROM matches WHERE legacy_id = 'insight-match-1'
    """.update.run *>
      sql"""
      INSERT INTO match_players(match_id,member_id,play_order,rank,total_assets_man_yen,revenue_man_yen)
      SELECT n.id, p.member_id,p.play_order,p.rank,p.total_assets_man_yen,p.revenue_man_yen
      FROM match_players p JOIN matches o ON o.id = p.match_id CROSS JOIN matches n
      WHERE o.legacy_id = 'insight-match-1' AND n.legacy_id = repeat('a',128)
    """.update.run *>
      sql"""
      UPDATE series_analysis_title_states SET input_revision = input_revision + 1 WHERE current_artifact_id = $publication
    """.update.run).transact(transactor) *> republish *>
      sql"SELECT current_artifact_id FROM series_analysis_title_states WHERE previous_artifact_id = $publication"
        .query[UUID].unique.transact(transactor)

  private def first(app: TestHttpApp, id: UUID, state: String): IO[Json] =
    app.expectOk[Json](readGet(path(id), user.value)).map { response =>
      val players =
        response.hcursor.get[List[Json]]("players").fold(error => fail(error.message), identity)
      assertEquals(players.length, 4)
      assertEquals(players.head.hcursor.get[String]("status"), Right(state))
      assert(!response.noSpaces.contains("playbookByPlayer"))
      assert(!response.noSpaces.contains("opponentComparisons"))
      assert(!response.noSpaces.contains("attempt"))
      players.head
    }

  private def setup: IO[Unit] =
    seedSeason *> configure *>
      request(rebuild = false).flatMap(succeed(_, PostgresSeriesReviewExamples.proposal))

  List("review-insight-v2", "review-insight-v4", "review-insight-v5").foreach { previous =>
    test(s"$previous successes keep their charge but cannot be reused or shown after upgrade"):
      previousReadings(previous)
  }

  private def previousReadings(previous: String): IO[Unit] =
    withLedger {
      httpAppResource("insight-upgrade").use { app =>
        def overview =
          PostgresSeriesInsightAdminOps.overview(title).transact(transactor).map(assertRight)
        def change(command: Configure) =
          PostgresSeriesInsightAdminOps.configure(
            command,
            admin
          ).transact(transactor).map(assertRight)
        for
          _ <- seedSeason *> configure
          id <- request(rebuild = false)
          rejected <- request(rebuild = false)
          _ <- useConfig(previous)
          _ <- succeed(id, PostgresSeriesReviewExamples.proposal)
          _ <- rejectEstimate(rejected)
          old <- overview
          _ <- first(app, publication, "not_generated")
          stopped <- change(Configure(title, old.controls.version, false, false, false, false))
          _ <- change(Configure(title, stopped.version, false, true, false, true))
          current <- first(app, publication, "not_generated")
          view <- overview
          _ <- request(rebuild = false).flatMap(rejectEstimate)
          _ <- first(app, publication, "failed")
          newer <- addGame
          _ <- request(rebuild = false)
          pending <- first(app, newer, "generating")
        yield
          assertEquals(old.reusable, 0)
          assertEquals(old.budget.spentMicros, 12000L)
          assertEquals(view.budget, old.budget)
          assertEquals(view.reusable, 0)
          assertEquals(view.fill.targets, 32)
          assertEquals(view.fill.maxMicros, 4480000L)
          assert(!view.controls.dispatchEnabled)
          assertEquals(current.hcursor.downField("current").focus, Some(Json.Null))
          assertEquals(pending.hcursor.downField("previous").focus, Some(Json.Null))
      }
    }

  test("same-generation rebuild preserves success and a new hold supersedes the previous proposal"):
    withLedger {
      httpAppResource("insight-read").use { app =>
        for
          _ <- setup
          current <- first(app, publication, "ready")
          _ = assertEquals(
            current.hcursor.downField("current").downField("answer").get[String]("status"),
            Right("proposal")
          )
          newer <- addGame
          _ <- app.expectStatus(readGet(path(publication), user.value), Status.Gone)
          none <- first(app, newer, "not_generated")
          _ = assertEquals(none.hcursor.downField("previous").focus, Some(Json.Null))
          id <- request(rebuild = false)
          pending <- first(app, newer, "generating")
          _ = assertEquals(pending.hcursor.downField("previous").get[Int]("matchCount"), Right(4))
          _ = assertEquals(
            pending.hcursor.downField("previous").downField("reading").focus,
            current.hcursor.downField("current").focus
          )
          _ <- succeed(id, PostgresSeriesReviewExamples.hold)
          held <- first(app, newer, "ready")
          _ = assertEquals(
            held.hcursor.downField("current").downField("answer").get[String]("status"),
            Right("hold")
          )
          _ = assertEquals(held.hcursor.downField("previous").focus, Some(Json.Null))
          _ <- request(true).flatMap(startFullBatch)
          retry <- first(app, newer, "ready")
          _ = assertEquals(retry, held)
          _ <- sql"UPDATE series_insight_controls SET reading_enabled = false".update.run.transact(
            transactor
          )
          hidden <- first(app, newer, "not_generated")
        yield assertEquals(hidden.hcursor.downField("current").focus, Some(Json.Null))
      }
    }

  test("a later publication wins if the prior generation completes after the title switches"):
    withLedger {
      httpAppResource("insight-order").use { app =>
        val batch = UUID.randomUUID()
        for
          _ <- seedSeason *> configure
          id <- request(rebuild = false)
          _ <- startBatch(id, batch, 1, "overall").transact(transactor)
          _ <- first(app, publication, "generating")
          newer <- addGame
          _ <-
            sql"""
            UPDATE series_insight_attempts SET status = 'failed', failure_code = 'stale_publication',
              charged_micros = 12000, lease_id = NULL, lease_until = NULL, finished_at = now()
            WHERE batch_id = $batch AND status = 'sending'
          """.update.run.transact(transactor)
          _ <-
            sql"UPDATE series_insight_batches SET status='failed',finished_at=now() WHERE id=$batch".update.run.transact(
              transactor
            )
          _ <- app.expectStatus(readGet(path(publication), user.value), Status.Gone)
          latest <- first(app, newer, "not_generated")
        yield
          assertEquals(latest.hcursor.downField("current").focus, Some(Json.Null))
          assertEquals(latest.hcursor.downField("previous").focus, Some(Json.Null))
      }
    }

  test("month rollover preserves the failure reason of a player already processed"):
    withLedger {
      httpAppResource("insight-rollover").use { app =>
        val batch = UUID.randomUUID()
        for
          _ <- seedSeason *> configure
          id <- request(rebuild = false)
          _ <- startBatch(id, batch, 4, "overall").transact(transactor)
          _ <-
          (sql"""
            UPDATE series_insight_attempts SET status = 'failed', charged_micros = 12000,
              failure_code = 'invalid_answer', lease_id = NULL, lease_until = NULL, finished_at = now()
            WHERE batch_id = $batch AND status = 'sending'
          """.update.run *> sql"""
            UPDATE series_insight_attempts SET status = 'cancelled', charged_micros = 0,
              lease_id = NULL, lease_until = NULL, finished_at = now()
            WHERE batch_id = $batch AND status IN ('queued','leased')
          """.update.run *> sql"""
            UPDATE series_insight_batches SET status = 'insufficient',
              available_micros = 0, finished_at = now() WHERE id = $batch
          """.update.run).transact(transactor)
          response <- app.expectOk[Json](readGet(path(publication), user.value))
          players =
            response.hcursor.get[List[Json]]("players").fold(error => fail(error.message), identity)
        yield assertEquals(
          players.flatMap(_.hcursor.get[String]("status").toOption).sorted,
          List.fill(3)("budget_shortfall") :+ "failed"
        )
      }
    }

  test("an independent achievement change plus an additional game cannot revive an old proposal"):
    withLedger {
      httpAppResource("insight-change").use { app =>
        for
          _ <- setup
          _ <- sql"""
            UPDATE series_analysis_title_states SET input_revision = input_revision + 1
            WHERE current_artifact_id = $publication
          """.update.run.transact(transactor)
          newer <- addGame
          _ <- request(rebuild = false)
          player <- first(app, newer, "generating")
        yield assertEquals(player.hcursor.downField("previous").focus, Some(Json.Null))
      }
    }

  test("failure before funding still offers the prior proposal until the retry succeeds"):
    withLedger {
      httpAppResource("insight-preparation").use { app =>
        for
          _ <- setup
          newer <- addGame
          _ <- request(rebuild = false).flatMap(rejectEstimate)
          failed <- first(app, newer, "failed")
          _ = assertEquals(failed.hcursor.downField("previous").get[Int]("matchCount"), Right(4))
          _ <- request(rebuild = false).flatMap(succeed(_, PostgresSeriesReviewExamples.proposal))
          restored <- first(app, newer, "ready")
        yield assertEquals(restored.hcursor.downField("previous").focus, Some(Json.Null))
      }
    }

  test("budget refusal exposes only the immediate predecessor and an uncited edit revokes it"):
    withLedger {
      httpAppResource("insight-fallback").use { app =>
        for
          _ <- setup
          newer <- addGame
          _ <-
            sql"""
            INSERT INTO series_insight_batches(id,game_title_id,artifact_id,config_key,mode,status,target_count,
              required_micros,available_micros,finished_at)
            SELECT gen_random_uuid(),game_title_id,$newer,config_key,'fill','insufficient',32,4480000,0,now()
            FROM series_insight_controls
          """.update.run.transact(transactor)
          limited <- first(app, newer, "budget_shortfall")
          _ = assertEquals(
            limited.hcursor.downField("previous").downField("artifact").get[String]("artifactId"),
            Right(publication.toString)
          )
          _ <-
            sql"UPDATE matches SET analysis_revision = analysis_revision + 1 WHERE legacy_id = 'insight-match-2'".update.run.transact(
              transactor
            )
          corrected <- first(app, newer, "budget_shortfall")
        yield assertEquals(corrected.hcursor.downField("previous").focus, Some(Json.Null))
      }
    }
