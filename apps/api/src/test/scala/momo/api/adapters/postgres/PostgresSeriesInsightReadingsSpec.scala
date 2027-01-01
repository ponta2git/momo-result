package momo.api.adapters.postgres

import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.UUID

import cats.effect.{IO, Resource}
import cats.syntax.all.*
import io.circe.Json
import io.circe.parser.parse
import org.http4s.circe.*
import org.http4s.implicits.*
import org.http4s.{Status, Uri}
import org.typelevel.doobie.ConnectionIO
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.bootstrap.ApiApp
import momo.api.config.AppConfig
import momo.api.domain.SeriesInsight.{Configure, Request}
import momo.api.domain.ids.{AccountId, MapMasterId}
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
    reviewBytes(None, None)

  private def reviewBytes(
      mapId: Option[String],
      seasonId: Option[String]
  ): ConnectionIO[(Array[Byte], Int)] =
    val source = Files.readString(
      repositoryFile("docs/schemas/fixtures/series-analysis/review-payload-v8.json")
    )
    val doc = parse(source).fold(error => fail(error.message), identity)
    val player = doc.hcursor.downField("playbookByPlayer").downArray.focus.get.noSpaces
    for
      members <- sql"SELECT legacy_id FROM members ORDER BY legacy_id".query[String].to[List]
      count <-
        sql"""SELECT count(*)::int FROM matches m JOIN map_masters p ON p.id = m.map_master_id
        JOIN season_masters s ON s.id = m.season_master_id
        WHERE p.legacy_id = coalesce($mapId, p.legacy_id)
          AND s.legacy_id = coalesce($seasonId, s.legacy_id)""".query[Int].unique
    yield
      val players = members.map(id =>
        parse(player.replace("member-1", id)).fold(error => fail(error.message), identity)
      )
      val kind = (seasonId, mapId) match
        case (Some(_), Some(_)) => "season_map"
        case (Some(_), None) => "season"
        case (None, Some(_)) => "map"
        case _ => "overall"
      val scope = Json.obj(
        "kind" -> Json.fromString(kind),
        "seasonMasterId" -> seasonId.fold(Json.Null)(Json.fromString),
        "mapMasterId" -> mapId.fold(Json.Null)(Json.fromString),
        "matchCount" -> Json.fromInt(count)
      ).dropNullValues
      val json =
        doc.mapObject(_.add("scope", scope).add("playbookByPlayer", Json.fromValues(players)))
      (json.noSpaces.getBytes(StandardCharsets.UTF_8), depth(json))

  private def configure: IO[Unit] =
    PostgresSeriesInsightAdminOps.configure(
      Configure(title, None, true, true, true, true),
      admin
    ).transact(transactor).map(assertRight).void

  private def request(rebuild: Boolean): IO[String] = request(rebuild, admin)

  private def request(rebuild: Boolean, actor: AccountId): IO[String] =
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
        PostgresSeriesInsightAdminOps.request(command, actor, UUID.randomUUID().toString)
          .transact(transactor).map(result => assertRight(result).requestId)
    }

  private def succeed(id: String, body: Json): IO[Unit] = succeed(id, body, 0, "overall")

  private def succeed(id: String, body: Json, memberOffset: Int, scope: String): IO[Unit] =
    recordAttemptTx(
      id,
      scope,
      None,
      body.noSpaces.replace("cited", "insight-match-1"),
      memberOffset
    ).transact(transactor)

  private def rejectEstimate(id: String): IO[Unit] =
    sql"""
      UPDATE series_insight_requests SET status='failed', reason_code='estimate_unavailable',
        updated_at=clock_timestamp() WHERE id=$id::uuid
    """.update.run.transact(transactor).void

  private def addGame: IO[UUID] = publishGame(publication, 5)

  private def insertGame(number: Int, template: String): ConnectionIO[Unit] =
    val matchId = number.toString.padTo(128, 'a')
    (sql"""
      INSERT INTO matches(
        id,legacy_id,held_event_id,legacy_held_event_id,match_no_in_event,game_title_id,
        layout_family,season_master_id,map_master_id,owner_member_id,created_by_account_id,played_at
      )
      SELECT gen_random_uuid(),$matchId,held_event_id,legacy_held_event_id,$number,game_title_id,
        layout_family,season_master_id,map_master_id,owner_member_id,created_by_account_id,played_at + $number * interval '1 hour'
      FROM matches WHERE legacy_id = $template
    """.update.run *>
      sql"""
      INSERT INTO match_players(match_id,member_id,play_order,rank,total_assets_man_yen,revenue_man_yen)
      SELECT n.id, p.member_id,p.play_order,p.rank,p.total_assets_man_yen,p.revenue_man_yen
      FROM match_players p JOIN matches o ON o.id = p.match_id CROSS JOIN matches n
      WHERE o.legacy_id = $template AND n.legacy_id = $matchId
    """.update.run).void

  private def publishGame(after: UUID, number: Int): IO[UUID] =
    (insertGame(number, "insight-match-1") *>
      sql"""
      UPDATE series_analysis_title_states SET input_revision = input_revision + 1 WHERE current_artifact_id = $after
    """.update.run).transact(transactor) *> republish *>
      sql"SELECT current_artifact_id FROM series_analysis_title_states WHERE previous_artifact_id = $after"
        .query[UUID].unique.transact(transactor)

  private def readPlayers(app: TestHttpApp, target: Uri): IO[List[Json]] =
    app.expectOk[Json](readGet(target, user.value)).map { response =>
      val players =
        response.hcursor.get[List[Json]]("players").fold(error => fail(error.message), identity)
      assertEquals(players.length, 4)
      assert(!response.noSpaces.contains("playbookByPlayer"))
      assert(!response.noSpaces.contains("opponentComparisons"))
      assert(!response.noSpaces.contains("attempt"))
      players
    }

  private def first(app: TestHttpApp, id: UUID, state: String): IO[Json] =
    readPlayers(app, path(id)).map { players =>
      assertEquals(players.head.hcursor.get[String]("status"), Right(state))
      players.head
    }

  private def setup: IO[Unit] =
    seedSeason *> configure *>
      request(rebuild = false).flatMap(succeed(_, PostgresSeriesReviewExamples.proposal))

  test("an empty season-map pair cannot borrow published analysis or readings with the same key"):
    withLedger {
      httpAppResource("insight-pair").use { app =>
        val key = "season_map:spring:east:east"
        val status = uri"/api/analytics/series-comparison/v2/scope-status"
        val season = UUID.randomUUID()
        val map = UUID.randomUUID()
        def scoped(base: Uri, id: UUID, seasonId: String, mapId: String) =
          base.withQueryParam("gameTitleId", title.value).withQueryParam("artifactId", id.toString)
            .withQueryParam("seasonMasterId", seasonId).withQueryParam("mapMasterId", mapId)
        for
          _ <- seedSeason *> configure
          id <- reviewBytes(Some("east"), Some("spring:east")).flatMap((bytes, depth) =>
            publishReview(key, bytes, depth)
          ).transact(transactor)
          _ <- request(false).flatMap(succeed(_, PostgresSeriesReviewExamples.hold, 0, key))
          _ <-
          (sql"""INSERT INTO season_masters(id, legacy_id, game_title_id, name, display_order)
              SELECT $season, 'spring', id, '別の春', 3 FROM game_titles WHERE legacy_id = ${title.value}
            """.update.run *>
            sql"""INSERT INTO map_masters(id, legacy_id, game_title_id, name, display_order)
              SELECT $map, 'east:east', id, '別の地域', 3 FROM game_titles WHERE legacy_id = ${title.value}
            """.update.run).transact(transactor)
          observed <-
            app.expectOk[Json](readGet(scoped(status, id, "spring:east", "east"), user.value))
          players <- readPlayers(app, scoped(review, id, "spring:east", "east"))
          absent <-
            app.expectOk[Json](readGet(scoped(status, id, "spring", "east:east"), user.value))
          context <- app.expectOk[Json](readGet(
            scoped(
              uri"/api/analytics/series-comparison/v3/match-context",
              id,
              "spring",
              "east:east"
            )
              .withQueryParam("matchId", "insight-match-1"),
            user.value
          ))
          _ <- List(
            review,
            uri"/api/analytics/series-comparison/v5/aggregate",
            uri"/api/analytics/series-comparison/v2/drilldown?memberId=member_ponta&metricId=rank.averageHistory"
          ).traverse_(endpoint =>
            app.expectStatus(
              readGet(scoped(endpoint, id, season.toString, map.toString), user.value),
              Status.Conflict
            )
          )
        yield
          assertEquals(observed.hcursor.get[String]("state"), Right("available"))
          assert(players.head.hcursor.downField("current").focus.exists(!_.isNull))
          assertEquals(absent.hcursor.get[String]("state"), Right("empty"))
          assertEquals(absent.hcursor.get[Boolean]("publishedHasMatches"), Right(false))
          assertEquals(
            context.hcursor.downField("inclusion").get[String]("status"),
            Right("not_in_scope")
          )
          assertEquals(context.hcursor.downField("match").focus, Some(Json.Null))
      }
    }

  previousConfigs.foreach { previous =>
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
          _ <- change(Configure(
            title,
            old.controls.version,
            false,
            true,
            false,
            true,
            confirmUpgrade = true
          ))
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

  List(true -> "reserved", false -> "generating").foreach { (updating, status) =>
    test(s"a $status request needs an eligible sponsor even when intake is paused"):
      withLedger {
        httpAppResource("insight-sponsor").use { app =>
          for
            _ <- seedSeason *> configure
            _ <- sql"""UPDATE series_analysis_title_states SET pending_work=$updating
              WHERE current_artifact_id=$publication""".update.run.transact(transactor)
            _ <- request(false, operator)
            eligible <- readPlayers(app, path(publication))
            _ <- sql"""UPDATE momo_login_accounts SET role='user'
              WHERE legacy_id=${operator.value}""".update.run.transact(transactor)
            demoted <- readPlayers(app, path(publication))
            _ <- sql"""UPDATE momo_login_accounts SET role='operator',login_enabled=false
              WHERE legacy_id=${operator.value}""".update.run.transact(transactor)
            disabled <- readPlayers(app, path(publication))
            _ <- sql"""UPDATE momo_login_accounts SET login_enabled=true
              WHERE legacy_id=${operator.value}""".update.run.transact(transactor)
            _ <- request(false)
            _ <- sql"""UPDATE momo_login_accounts SET login_enabled=false
              WHERE legacy_id=${operator.value}""".update.run.transact(transactor)
            _ <- sql"UPDATE series_insight_controls SET manual_enabled=false".update.run.transact(
              transactor
            )
            covered <- readPlayers(app, path(publication))
          yield
            assertWithheld(eligible, status)
            assertWithheld(demoted, "not_generated")
            assertWithheld(disabled, "not_generated")
            assertWithheld(covered, status)
        }
      }
  }

  test("disabling a sponsor leaves their published answer available"):
    withLedger {
      httpAppResource("insight-published").use { app =>
        for
          _ <- seedSeason *> configure
          _ <- request(false, operator).flatMap(succeed(_, PostgresSeriesReviewExamples.proposal))
          before <- first(app, publication, "ready")
          _ <- sql"""UPDATE momo_login_accounts SET login_enabled=false
            WHERE legacy_id=${operator.value}""".update.run.transact(transactor)
          after <- first(app, publication, "ready")
        yield assertEquals(after, before)
      }
    }

  test("a charge interruption ends generation for every unsent player"):
    withLedger {
      httpAppResource("insight-interrupted").use { app =>
        for
          _ <- seedSeason *> configure
          _ <- request(false).flatMap(startFullBatch)
          active <- readPlayers(app, path(publication))
          _ <- expireSendingAttempt
          stopped <- readPlayers(app, path(publication))
        yield
          assertWithheld(active, "generating")
          assertWithheld(stopped, "failed")
      }
    }

  test("withdrawing a newer hold never revives a superseded proposal for that player"):
    withLedger {
      httpAppResource("insight-superseded").use { app =>
        val scope = "season:summer"
        def summer = reviewBytes(None, Some("summer")).flatMap((bytes, depth) =>
          publishReview(scope, bytes, depth)
        ).transact(transactor)
        def publishAnswer(body: Json, member: Int) = request(false).flatMap(id =>
          recordAttemptTx(
            id,
            scope,
            None,
            body.noSpaces.replace("cited", "insight-match-4"),
            member
          )
            .transact(transactor)
        )
        def players(artifact: UUID) =
          readPlayers(app, path(artifact).withQueryParam("seasonMasterId", "summer"))
        for
          _ <- seedSeason *> configure
          initial <- summer
          _ <- publishAnswer(PostgresSeriesReviewExamples.proposal, 0)
          _ <- publishAnswer(PostgresSeriesReviewExamples.proposal, 1)
          // Only the new summer publication includes the western map.
          _ <-
          (insertGame(5, "insight-match-4") *>
            sql"""UPDATE matches SET map_master_id=(SELECT id FROM map_masters WHERE legacy_id='west')
              WHERE match_no_in_event=5""".update.run *>
            sql"""UPDATE series_analysis_title_states SET input_revision = input_revision + 1
              WHERE current_artifact_id = $initial""".update.run).transact(transactor)
          latest <- summer
          prior <- players(latest)
          _ <- publishAnswer(PostgresSeriesReviewExamples.hold, 0)
          held <- players(latest)
          _ <- PostgresInsightMaps.invalidateReadings(MapMasterId.unsafeFromString("west"))
            .transact(transactor)
          withdrawn <- players(latest)
        yield
          assertEquals(prior.head.hcursor.downField("previous").get[Int]("matchCount"), Right(1))
          assertEquals(
            held.head.hcursor.downField("current").downField("answer").get[String]("status"),
            Right("hold")
          )
          assertEquals(withdrawn(1).hcursor.downField("previous").get[Int]("matchCount"), Right(1))
          assertWithheld(withdrawn.take(1), "not_generated")
      }
    }

  test("withdrawn readings are unavailable without turning successful deliveries into failures"):
    withLedger {
      httpAppResource("insight-withdrawn").use { app =>
        for
          _ <- setup
          _ <- request(false).flatMap(succeed(_, PostgresSeriesReviewExamples.hold, 1, "overall"))
          _ <- first(app, publication, "ready")
          _ <- PostgresInsightMaps.invalidateReadings(MapMasterId.unsafeFromString("west"))
            .transact(transactor)
          withdrawn <- readPlayers(app, path(publication))
          // An unreadable answer still present in storage is a genuine failure.
          _ <- request(false).flatMap(recordAttempt(_, "overall", None))
          _ <- first(app, publication, "failed")
        yield assertWithheld(withdrawn, "not_generated")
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
          saved <- first(app, newer, "not_generated")
          _ = assertEquals(
            saved.hcursor.downField("previous").downField("reading").focus,
            current.hcursor.downField("current").focus
          )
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

  test("a cancelled radar change permits only identical publications at the same input revision"):
    withLedger {
      httpAppResource("insight-unchanged").use { app =>
        for
          _ <- setup
          current <- first(app, publication, "ready")
          same <- republishAfterRadarCancellation(2L, identical = true)
          saved <- first(app, same, "not_generated")
          different <- republishAfterRadarCancellation(4L, identical = false)
          rejected <- first(app, different, "not_generated")
        yield
          assertEquals(
            saved.hcursor.downField("previous").downField("reading").focus,
            current.hcursor.downField("current").focus
          )
          assertEquals(rejected.hcursor.downField("previous").focus, Some(Json.Null))
      }
    }

  test("ordinary publications retain each member's last success and never bill for reading it"):
    withLedger {
      httpAppResource("insight-continuity").use { app =>
        def overview =
          PostgresSeriesInsightAdminOps.overview(title).transact(transactor).map(assertRight)
        for
          _ <- setup
          fifth <- addGame
          _ <-
            request(false).flatMap(succeed(_, PostgresSeriesReviewExamples.proposal, 1, "overall"))
          sixth <- publishGame(fifth, 6)
          _ <- request(false).flatMap(succeed(_, PostgresSeriesReviewExamples.hold))
          seventh <- publishGame(sixth, 7)
          latest <- publishGame(seventh, 8)
          _ <- app.expectStatus(readGet(path(sixth), user.value), Status.Gone)
          before <- overview
          players <- readPlayers(app, path(latest))
          after <- overview
          old = players.map(_.hcursor.downField("previous"))
          _ <-
            sql"UPDATE matches SET analysis_revision = analysis_revision + 1 WHERE legacy_id = 'insight-match-2'"
              .update.run.transact(transactor)
          corrected <- first(app, latest, "not_generated")
        yield
          assertEquals(
            players.flatMap(_.hcursor.get[String]("status").toOption),
            List.fill(4)("not_generated")
          )
          assertEquals(old.flatMap(_.get[Int]("matchCount").toOption), List(6, 5))
          assertEquals(
            old.flatMap(_.downField("artifact").get[String]("artifactId").toOption),
            List(sixth.toString, fifth.toString)
          )
          assertEquals(
            old.flatMap(_.downField("reading").downField("answer").get[String]("status").toOption),
            List("hold", "proposal")
          )
          assertEquals(corrected.hcursor.downField("previous").focus, Some(Json.Null))
          assertEquals(after.budget, before.budget)
          assertEquals(after.reusable, 0)
          assertEquals(after.fill.targets, 32)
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

  private def matchChange(change: ConnectionIO[Unit]): IO[Unit] =
    (change *> PostgresSeriesAnalysisMutationOps.enqueueMatchMutation(List(title))).transact(
      transactor
    )

  private def assertWithheld(players: List[Json], state: String): Unit =
    players.foreach { player =>
      assertEquals(player.hcursor.get[String]("status"), Right(state))
      assertEquals(player.hcursor.downField("current").focus, Some(Json.Null))
      assertEquals(player.hcursor.downField("previous").focus, Some(Json.Null))
    }

  test("pending additions keep both saved generations until a separate achievement mutation"):
    withLedger {
      httpAppResource("insight-unpublished").use { app =>
        for
          _ <- setup
          active <- addGame
          _ <- request(false).flatMap(succeed(_, PostgresSeriesReviewExamples.hold, 1, "overall"))
          published <- readPlayers(app, path(active))
          _ <- matchChange(insertGame(6, "insight-match-1"))
          _ <- matchChange(insertGame(7, "insight-match-3"))
          added <- readPlayers(app, path(active))
          _ <- PostgresSeriesAnalysisMutationOps.enqueueAchievementMutation(
            List(title)
          ).transact(transactor)
          changed <- readPlayers(app, path(active))
          _ <- request(false)
          reserved <- readPlayers(app, path(active))
        yield
          assert(published.head.hcursor.downField("previous").focus.exists(!_.isNull))
          assert(published(1).hcursor.downField("current").focus.exists(!_.isNull))
          assertEquals(added, published)
          assertWithheld(changed, "not_generated")
          assertWithheld(reserved, "reserved")
      }
    }

  List(
    "correction" -> sql"""UPDATE matches SET analysis_revision = analysis_revision + 1
      WHERE legacy_id = 'insight-match-3'""".update.run.void,
    "deletion" -> sql"DELETE FROM matches WHERE legacy_id = 'insight-match-3'".update.run.void
  ).foreach { (mutation, change) =>
    test(s"a pending $mutation on another map invalidates the reading before republication"):
      withLedger {
        httpAppResource("insight-map").use { app =>
          for
            _ <- seedSeason *> configure
            east <- reviewBytes(Some("east"), None).flatMap((bytes, depth) =>
              publishReview("map:east", bytes, depth)
            ).transact(transactor)
            target = path(east).withQueryParam("mapMasterId", "east")
            _ <-
              request(false).flatMap(succeed(_, PostgresSeriesReviewExamples.hold, 0, "map:east"))
            _ <- matchChange(insertGame(5, "insight-match-3"))
            added <- readPlayers(app, target)
            _ <- matchChange(change)
            changed <- readPlayers(app, target)
          yield
            assert(added.head.hcursor.downField("current").focus.exists(!_.isNull))
            assertWithheld(changed, "not_generated")
        }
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

  private def refuseBudget(artifact: UUID): IO[Unit] =
    sql"""
      INSERT INTO series_insight_batches(id,game_title_id,artifact_id,config_key,mode,status,target_count,
        required_micros,available_micros,finished_at)
      SELECT gen_random_uuid(),game_title_id,$artifact,config_key,'fill','insufficient',32,4480000,0,now()
      FROM series_insight_controls
    """.update.run.transact(transactor).void

  List("failed", "budget_shortfall").foreach { previousStatus =>
    test(s"a new reservation takes precedence over $previousStatus while its sponsor is eligible"):
      withLedger {
        httpAppResource("insight-retry").use { app =>
          for
            _ <- setup
            active <- addGame
            _ <- if previousStatus == "failed" then request(false).flatMap(rejectEstimate)
            else refuseBudget(active)
            prior <- first(app, active, previousStatus)
            _ <- matchChange(insertGame(6, "insight-match-1"))
            _ <- request(false, operator)
            reserved <- first(app, active, "reserved")
            _ <- sql"""UPDATE momo_login_accounts SET login_enabled=false
              WHERE legacy_id=${operator.value}""".update.run.transact(transactor)
            inactive <- first(app, active, previousStatus)
          yield
            assertEquals(reserved.hcursor.downField("previous").get[Int]("matchCount"), Right(4))
            assertEquals(inactive, prior)
        }
      }
  }

  test("budget refusal preserves the last reading and an uncited edit revokes it"):
    withLedger {
      httpAppResource("insight-fallback").use { app =>
        for
          _ <- setup
          newer <- addGame
          _ <- refuseBudget(newer)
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
