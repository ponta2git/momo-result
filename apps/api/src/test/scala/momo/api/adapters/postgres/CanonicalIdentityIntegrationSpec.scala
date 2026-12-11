package momo.api.adapters.postgres

import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID

import cats.effect.{IO, Ref, Resource}
import cats.syntax.all.*
import doobie.implicits.*
import doobie.postgres.implicits.*
import doobie.util.log.{LogEvent, LogHandler}
import doobie.{ConnectionIO, Transactor}
import io.circe.{parser, Json, Printer}
import org.http4s.circe.*
import org.http4s.{Header, Method, Request, Status, Uri}
import org.typelevel.ci.CIString

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.auth.SessionCookieCodec
import momo.api.bootstrap.ApiApp
import momo.api.config.{AppConfig, AppEnv, AuthConfig, SeriesAnalysisReadConfig}
import momo.api.domain.*
import momo.api.domain.ids.*
import momo.api.errors.AppError
import momo.api.http.HttpAssertions.jsonField
import momo.api.http.{HttpAppTestFixtures, HttpRequestBodies}
import momo.api.integration.PublishedArtifactInsertContract
import momo.api.repositories.*
import momo.api.testing.{JsonSchemaAssertions, TestImages, TestTags}
import momo.api.usecases.seriesanalysis.RequestSeriesPlayerRadarOperation
import momo.api.usecases.testing.MatchFixtures

final class CanonicalIdentityIntegrationSpec extends PublishedArtifactInsertContract
    with HttpAppTestFixtures
    with JsonSchemaAssertions:
  override protected def databaseTag: munit.Tag = TestTags.CanonicalDbIntegration
  override protected def identitySchema: PostgresIdentities = PostgresIdentities.Canonical
  private val identities = PostgresIdentities.Canonical
  private val now = Instant.parse("2026-10-18T00:00:00Z")
  private val account = AccountId.unsafeFromString("account_ponta")
  private val title = "title_world"
  private val map = "map_east"
  private val season = "season_2024_spring"
  private val held = "held-canonical-existing"
  private def fresh: String = UUID.randomUUID().toString
  private def canonical(entity: Entity, legacy: String): UUID =
    CanonicalIdentity.structured(entity, legacy).fold(error => fail(error.toString), identity)

  private def radarDocument(value: Either[AppError, SeriesPlayerRadarDocument]): Json =
    val document = value.fold(error => fail(error.toString), identity)
    parser.parse(new String(document.payload, StandardCharsets.UTF_8))
      .fold(error => fail(error.toString), identity)

  override protected def runtimeResource(config: AppConfig): Resource[IO, ApiApp.WiredRuntime[IO]] =
    ApiApp.wiredWithHandles[IO](config.copy(database = Some(dbFixture().databaseConfig)))

  private def seedMasters: IO[Unit] =
    val titleId = canonical(Entity.GameTitles, title)
    val mapId = canonical(Entity.MapMasters, map)
    val seasonId = canonical(Entity.SeasonMasters, season)
    val heldId = canonical(Entity.HeldEvents, held)
    (sql"""
      INSERT INTO game_titles(id, legacy_id, name, layout_family, display_order)
      VALUES ($titleId, $title, 'World', 'world', 1)
    """.update.run *>
      sql"""
      INSERT INTO series_analysis_title_states(game_title_id, algorithm_version, artifact_schema_version, validation_contract_id, notification_baseline_state)
      SELECT $titleId, algorithm_version, artifact_schema_version, validation_contract_id, 'initial'
      FROM series_analysis_release_state WHERE singleton_key = 'current'
    """.update.run *>
      sql"""
      INSERT INTO map_masters(id, legacy_id, game_title_id, name, display_order)
      VALUES ($mapId, $map, $titleId, 'East', 1)
    """.update.run *>
      sql"""
      INSERT INTO season_masters(id, legacy_id, game_title_id, name, display_order)
      VALUES ($seasonId, $season, $titleId, 'Spring', 1)
    """.update.run *>
      sql"""
      INSERT INTO held_events(id, legacy_id, held_date_iso, start_at)
      VALUES ($heldId, $held, '2026-10-18', $now)
    """.update.run).transact(transactor).void

  private def json(app: TestHttpApp, request: Request[IO]): IO[Json] = json(app, request, Status.Ok)
  private def json(app: TestHttpApp, request: Request[IO], status: Status): IO[Json] =
    app.run(request).flatMap(response =>
      response.as[Json].map { body =>
        assertEquals(response.status, status, body.noSpaces)
        body
      }
    )
  private def get(app: TestHttpApp, path: String): IO[Json] =
    json(app, readGet(Uri.unsafeFromString(path)))
  private def post(app: TestHttpApp, path: String, body: Json): IO[Json] =
    post(app, path, body, fresh)
  private def post(app: TestHttpApp, path: String, body: Json, key: String): IO[Json] =
    json(app, writePost(Uri.unsafeFromString(path), body, Some(key)))

  test("startup accepts the complete canonical schema and rejects partial or reordered contracts"):
    for
      shape <- PostgresIdentitySchema.inspect.transact(transactor)
    yield
      assertEquals(PostgresIdentitySchema.classify(shape), Right(identities))
      assert(!shape.retainedChecks.exists(_.name == "sessions_status_check"))
      assert(!shape.navigationIndexes.exists(_.name == "idx_sessions_status_deadline"))
      val missingAlias = shape.copy(columns =
        shape.columns.filterNot(column =>
          column.table == "members" && column.column == "legacy_id"
        )
      )
      val nullableAlias = shape.copy(columns =
        shape.columns.map(column =>
          if column.table == "members" && column.column == "legacy_id" then
            column.copy(notNull = false)
          else column
        )
      )
      val missingAnchor =
        shape.copy(columns = shape.columns.filterNot(_.table == "series_radar_basis_identities"))
      val wrongReplayKey = shape.copy(keys =
        shape.keys.map(key =>
          if key.table == "idempotency_keys" && key.primary then
            key.copy(columns = "account_id,key,endpoint")
          else key
        )
      )
      val wrongScope = shape.copy(foreignKeys =
        shape.foreignKeys.filterNot(key =>
          key.table == "series_radar_candidates" && key.columns == "basis_id,game_title_id"
        )
      )
      val wrongOrder =
        shape.copy(navigationIndexes = shape.navigationIndexes.filterNot(_.table == "matches"))
      List(missingAlias, nullableAlias, missingAnchor, wrongReplayKey, wrongScope, wrongOrder)
        .foreach(value => assert(PostgresIdentitySchema.classify(value).isLeft))
      val optional = shape.copy(
        columns = shape.columns.filterNot(_.table == "worker_execution_slots"),
        keys = shape.keys.filterNot(_.table == "worker_execution_slots"),
        foreignKeys = shape.foreignKeys.filterNot(_.table == "worker_execution_slots")
      )
      assertEquals(PostgresIdentitySchema.classify(optional), Right(identities))

  test("startup rejects incomplete attendance multiplicity and weekly ownership contracts"):
    for
      shape <- PostgresIdentitySchema.inspect.transact(transactor)
    yield
      val partialNames = Set(
        "sessions_candidate_date_unique",
        "sessions_active_unique",
        "sessions_weekly_auto_unique",
      )
      val checks = Set(
        "sessions_source_check",
        "sessions_origin_check",
        "sessions_date_occupancy_check",
        "sessions_parent_not_self_check",
        "weekly_ask_schedules_outcome_check",
        "weekly_ask_schedules_actor_check",
        "discord_attendance_owner_check",
      )
      partialNames.foreach { name =>
        val missing = shape.copy(partialUniqueIndexes =
          shape.partialUniqueIndexes.filterNot(_.name == name)
        )
        val wrongPredicate = shape.copy(partialUniqueIndexes =
          shape.partialUniqueIndexes.map(index =>
            if index.name == name then index.copy(predicate = "false") else index
          )
        )
        val wrongExpression = shape.copy(partialUniqueIndexes =
          shape.partialUniqueIndexes.map(index =>
            if index.name == name then index.copy(columns = List("id")) else index
          )
        )
        List(missing, wrongPredicate, wrongExpression).foreach(value =>
          assert(PostgresIdentitySchema.classify(value).isLeft, name)
        )
      }
      checks.foreach { name =>
        val missing = shape.copy(retainedChecks = shape.retainedChecks.filterNot(_.name == name))
        val weakened = shape.copy(retainedChecks =
          shape.retainedChecks.map(check =>
            if check.name == name then check.copy(expression = "true") else check
          )
        )
        List(missing, weakened).foreach(value =>
          assert(PostgresIdentitySchema.classify(value).isLeft, name)
        )
      }
      val missingWeek = shape.copy(columns =
        shape.columns.filterNot(_.table == "weekly_ask_schedules")
      )
      val missingParent = shape.copy(foreignKeys =
        shape.foreignKeys.filterNot(key =>
          key.table == "sessions" && key.columns == "parent_session_id"
        )
      )
      val missingOwner = shape.copy(foreignKeys =
        shape.foreignKeys.filterNot(key =>
          key.table == "discord_notification_attendance" && key.columns == "week_key"
        )
      )
      val retainedWeekLimit = shape.copy(keys =
        PostgresIdentitySchema.Key("sessions", "week_key,postpone_count", false, false) ::
          shape.keys
      )
      List(missingWeek, missingParent, missingOwner, retainedWeekLimit).foreach(value =>
        assert(PostgresIdentitySchema.classify(value).isLeft)
      )

  test("production sessions keep the legacy principal, roster and nullable member snapshot"):
    val auth = AuthConfig.defaults(AppEnv.Prod)
    tempDirectory("canonical-session").flatMap(directory =>
      runtimeResource(AppConfig(
        appEnv = AppEnv.Prod,
        httpHost = "127.0.0.1",
        httpPort = 0,
        imageTmpDir = directory,
        devMemberIds = List("member_ponta", "member_akane_mami", "member_otaka", "member_eu"),
        auth = auth
      ))
    ).use { wired =>
      for
        saved <- wired.handles.loginAccounts.find(AccountId.unsafeFromString(canonical(
          Entity.Accounts,
          account.value
        ).toString))
        principal = saved.getOrElse(fail("seed account missing through UUID lookup"))
        _ = assertEquals(principal.id, account)
        _ = assertEquals(principal.playerMemberId.map(_.value), Some("member_ponta"))
        session <- wired.handles.createSession(principal)
        tokens = SessionCookieCodec.decode(session.cookieValue).getOrElse(fail("invalid session"))
        me <- json(
          wired.runtime.app,
          Request[IO](Method.GET, Uri.unsafeFromString("/api/auth/me"))
            .putHeaders(Header.Raw(
              CIString("Cookie"),
              s"${auth.sessionCookieName}=${session.cookieValue}"
            ))
        )
        snapshot <-
          sql"SELECT legacy_member_id FROM app_sessions".query[Option[String]].unique.transact(
            transactor
          )
        members <- new PostgresMembersRepository[IO](transactor, identities).list
        _ =
          assertEquals(jsonField[String](me, "accountId"), account.value)
          assertEquals(jsonField[String](me, "memberId"), "member_ponta")
          assertEquals(snapshot, Some("member_ponta"))
          assertEquals(
            members.map(_.id.value).toSet,
            Set("member_ponta", "member_akane_mami", "member_otaka", "member_eu")
          )
          assert(tokens.csrfToken.nonEmpty)
      yield ()
    }

  test("member alias writes and replays return the public member ID used by the catalog"):
    httpAppResource("canonical-member-alias").use { app =>
      val path = "/api/member-aliases"
      def body(member: String): Json = Json.obj(
        "memberId" -> Json.fromString(canonical(Entity.Members, member).toString),
        "alias" -> Json.fromString("別名")
      )
      def listed(id: String): IO[Json] = get(app, path).map(result =>
        jsonField[List[Json]](result, "items").find(jsonField[String](_, "id") == id)
          .getOrElse(fail("saved member alias is missing from the catalog"))
      )
      val createKey = fresh
      val original = body("member_ponta")
      for
        created <- post(app, path, original, createKey)
        id = jsonField[String](created, "id")
        first <- listed(id)
        patch = writeRequest(Method.PATCH, Uri.unsafeFromString(s"$path/$id"), Some(fresh))
          .withEntity(body("member_otaka"))
        updated <- json(app, patch)
        second <- listed(id)
        replayedCreate <- post(app, path, original, createKey)
        replayedUpdate <- json(app, patch)
      yield
        assertEquals(jsonField[String](created, "memberId"), "member_ponta")
        assertEquals(jsonField[String](updated, "memberId"), "member_otaka")
        assertEquals(jsonField[String](first, "memberId"), jsonField[String](created, "memberId"))
        assertEquals(jsonField[String](second, "memberId"), jsonField[String](updated, "memberId"))
        assertEquals(replayedCreate, created)
        assertEquals(replayedUpdate, updated)
    }

  test("fresh master UUIDs and both reference forms work; unknown nullable parents are rejected"):
    seedMasters *> httpAppResource("canonical-masters").use { app =>
      val mapId = fresh
      val newTitle = fresh
      for
        created <- post(
          app,
          "/api/game-titles",
          HttpRequestBodies.Master.createGameTitle(newTitle, "New", " MOMOTETSU_WORLD ")
        )
        mapped <- post(
          app,
          "/api/map-masters",
          HttpRequestBodies.Master.createMapMasterForTitle(
            mapId,
            canonical(Entity.GameTitles, title).toString,
            "Canonical parent"
          )
        )
        _ =
          assertEquals(jsonField[String](created, "id"), newTitle)
          assertEquals(jsonField[String](created, "layoutFamily"), "world")
          assertEquals(jsonField[String](mapped, "gameTitleId"), title)
        _ <- json(
          app,
          writePost(
            Uri.unsafeFromString("/api/game-titles"),
            HttpRequestBodies.Master.createGameTitle("new-slug", "Invalid", "world"),
            Some(fresh)
          ),
          Status.UnprocessableContent
        )
        _ <- json(
          app,
          writePost(
            Uri.unsafeFromString("/api/match-drafts"),
            HttpRequestBodies.Matches.emptyMatchDraft.mapObject(_.add(
              "heldEventId",
              Json.fromString(fresh)
            )),
            Some(fresh)
          ),
          Status.NotFound
        )
        count <- sql"SELECT count(*)::int FROM match_drafts".query[Int].unique.transact(transactor)
      yield assertEquals(count, 0)
    }

  test(
    "canonical body references preserve legacy match responses, navigation, notifications and raw replay conflicts"
  ):
    seedMasters *> httpAppResource("canonical-records").use { app =>
      val key = fresh
      val body = HttpRequestBodies.Matches.confirmMatchWithPlayers(
        canonical(Entity.HeldEvents, held).toString,
        1,
        List("member_ponta", "member_akane_mami", "member_otaka", "member_eu").zipWithIndex.map(
          (member, index) =>
            HttpRequestBodies.Matches.player(
              canonical(Entity.Members, member).toString,
              index + 1,
              index + 1
            )
        )
      ).mapObject(_.add(
        "gameTitleId",
        Json.fromString(canonical(Entity.GameTitles, title).toString)
      )
        .add("mapMasterId", Json.fromString(canonical(Entity.MapMasters, map).toString))
        .add("seasonMasterId", Json.fromString(canonical(Entity.SeasonMasters, season).toString))
        .add("ownerMemberId", Json.fromString(canonical(Entity.Members, "member_ponta").toString)))
      for
        first <- post(app, "/api/matches", body, key)
        replay <- post(app, "/api/matches", body, key)
        _ = assertEquals(first, replay)
        matchId = jsonField[String](first, "matchId")
        _ = assertEquals(jsonField[String](first, "heldEventId"), held)
        _ <- json(
          app,
          writePost(
            Uri.unsafeFromString("/api/matches"),
            body.mapObject(_.add("heldEventId", Json.fromString(held))),
            Some(key)
          ),
          Status.Conflict
        )
        direct <- new PostgresMatchDetailReadModel[IO](
          transactor,
          PostgresPublicIds.Available,
          identities
        ).find(MatchId.unsafeFromString(matchId))
        _ = assert(direct.nonEmpty)
        detail <- get(app, s"/api/matches/$matchId")
        event <- get(app, s"/api/held-events/${canonical(Entity.HeldEvents, held)}")
        listed <- get(app, s"/api/matches?heldEventId=${canonical(Entity.HeldEvents, held)}")
        publicId = jsonField[String](detail, "publicId")
        public <- get(app, s"/api/public/matches/$publicId")
        _ =
          assertEquals(jsonField[String](detail, "gameTitleId"), title)
          assertEquals(jsonField[String](public, "matchId"), matchId)
          assertEquals(jsonField[String](event, "id"), held)
          assertEquals(jsonField[List[Json]](listed, "items").size, 1)
        changed <- json(
          app,
          writePost(
            Uri.unsafeFromString(s"/api/matches/$matchId"),
            body.mapObject(_.add("matchNoInEvent", Json.fromInt(2))
              .add("expectedVersion", Json.fromString(jsonField[String](detail, "version")))),
            Some(fresh)
          ).withMethod(Method.PUT)
        )
        _ <- momo.api.integration.ResultNotificationFixture.seed(
          "match",
          matchId,
          now
        ).transact(transactor)
        _ = assertEquals(jsonField[Int](changed, "matchNoInEvent"), 2)
        deleted <- app.run(writeRequest(
          Method.DELETE,
          Uri.unsafeFromString(s"/api/matches/$matchId"),
          Some(fresh)
        ))
        _ = assertEquals(deleted.status, Status.Ok)
        _ <- deleted.body.compile.drain
        notification <-
          sql"SELECT status FROM discord_notifications WHERE id = 'result:test:notification'".query[
            String
          ].unique.transact(transactor)
      yield assertEquals(notification, "CANCELLED")
    }

  private def headerRecord(number: Int): MatchRecord = MatchFixtures.matchRecord(
    MatchId.unsafeFromString(fresh),
    HeldEventId.unsafeFromString(held),
    number,
    GameTitleId.unsafeFromString(title),
    SeasonMasterId.unsafeFromString(season),
    MapMasterId.unsafeFromString(map),
    now,
    now,
    MatchFixtures.DbMemberValues,
    None,
    None,
    None,
  ).copy(createdByAccountId = account, createdByMemberId = None)

  test("confirming through either held-event ID enforces the same match number"):
    val repo = new PostgresMatchConfirmationRepository[IO](transactor, identities)
    val alias = HeldEventId.unsafeFromString(canonical(Entity.HeldEvents, held).toString)
    for
      _ <- seedMasters
      first <- repo.confirm(headerRecord(1), None, now)
      duplicate <- repo.confirm(headerRecord(1).copy(heldEventId = alias), None, now)
    yield
      assertEquals(first, Right(MatchConfirmationResult.Confirmed))
      assertEquals(
        duplicate,
        Left(AppError.Conflict(
          s"matchNoInEvent 1 already exists for held event ${alias.value}."
        ))
      )

  test(
    "one header read resolves exact legacy and native aliases, retaining absent and opaque OCR references"
  ):
    val alias = canonical(Entity.HeldEvents, held).toString
    val aliasTarget = UUID.randomUUID()
    val knownDraft = UUID.randomUUID()
    val job = UUID.randomUUID()
    val unknownUuid = fresh.toUpperCase(java.util.Locale.ROOT)
    val minimum = headerRecord(1)
    val full = headerRecord(2).copy(
      heldEventId = HeldEventId.unsafeFromString(alias),
      ownerMemberId = MemberId.unsafeFromString(canonical(Entity.Members, "member_eu").toString),
      totalAssetsDraftId = Some(OcrDraftId.unsafeFromString(knownDraft.toString)),
      revenueDraftId = Some(OcrDraftId.unsafeFromString("retired-ocr-draft")),
      incidentLogDraftId = Some(OcrDraftId.unsafeFromString(unknownUuid)),
      createdByMemberId = Some(MemberId.unsafeFromString("member_otaka")),
      note = MatchNote(
        MatchNoteBody.fromRequiredString("header note").toOption,
        MatchNoteVersion.fromLong(1).toOption.get,
        Some(AccountId.unsafeFromString(canonical(Entity.Accounts, account.value).toString)),
        Some(now)
      ),
    )

    def statementsThrough(verb: String, action: ConnectionIO[Unit]): IO[List[String]] =
      Resource.fromAutoCloseable(IO.blocking(dataSource.getConnection)).use { connection =>
        for
          statements <- Ref.of[IO, List[String]](Nil)
          logger = new LogHandler[IO]:
            def run(event: LogEvent): IO[Unit] =
              statements.update(event.sql.stripLeading.takeWhile(_.isLetter) :: _)
          xa = Transactor.fromConnection[IO](connection, Some(logger))
          _ <- action.transact(xa)
          verbs <- statements.get.map(_.reverse)
        yield verbs.take(verbs.indexOf(verb) + 1)
      }
    def insert(record: MatchRecord) =
      statementsThrough("INSERT", PostgresMatchWriteOps.insertMatchCascade(record, now))
    def update(record: MatchRecord) =
      statementsThrough("UPDATE", PostgresMatchWriteOps.updateHeader(record, now).void)
    for
      _ <- seedMasters
      _ <- sql"""INSERT INTO held_events(id, legacy_id, held_date_iso, start_at)
        VALUES ($aliasTarget, $alias, '2026-10-18', $now)""".update.run.transact(transactor)
      _ <- sql"""INSERT INTO ocr_drafts(id, legacy_id, job_id, legacy_job_id, requested_screen_type)
        VALUES ($knownDraft, 'existing-ocr-draft', $job, ${job.toString}, 'total_assets')""".update.run.transact(
        transactor
      )
      minimumReads <- insert(minimum)
      fullReads <- insert(full)
      minimumUpdate <- update(minimum)
      fullUpdate <- update(full.copy(matchNoInEvent = MatchNoInEvent.unsafeFromInt(3)))
      stored <-
        sql"""SELECT held_event_id, legacy_held_event_id, owner_member_id, total_assets_draft_id,
        revenue_draft_id, incident_log_draft_id, created_by_member_id, note_updated_by_account_id
        FROM matches WHERE legacy_id = ${full.id.value}""".query[(
            UUID,
            String,
            UUID,
            String,
            String,
            String,
            UUID,
            UUID
        )].unique.transact(transactor)
      absent <-
        sql"""SELECT total_assets_draft_id, revenue_draft_id, incident_log_draft_id, created_by_member_id, note_updated_by_account_id
        FROM matches WHERE legacy_id = ${minimum.id.value}""".query[(
            Option[String],
            Option[String],
            Option[String],
            Option[UUID],
            Option[UUID]
        )].unique.transact(transactor)
    yield
      assertEquals(minimumReads, List("SELECT", "INSERT"))
      assertEquals(fullReads, List("SELECT", "INSERT"))
      assertEquals(minimumUpdate, List("SELECT", "UPDATE"))
      assertEquals(fullUpdate, List("SELECT", "UPDATE"))
      assertEquals(
        stored,
        (
          aliasTarget,
          alias,
          canonical(Entity.Members, "member_eu"),
          "existing-ocr-draft",
          "retired-ocr-draft",
          unknownUuid,
          canonical(Entity.Members, "member_otaka"),
          canonical(Entity.Accounts, account.value)
        )
      )
      assertEquals(absent, (None, None, None, None, None))

  test("missing supplied header references keep their error order and never create a match"):
    val record = headerRecord(1)
    val raw = "missing-header-reference"
    val author = record.copy(note =
      record.note.copy(updatedByAccountId = Some(AccountId.unsafeFromString(raw)))
    )
    val creatorMember = author.copy(createdByMemberId = Some(MemberId.unsafeFromString(raw)))
    val creator = creatorMember.copy(createdByAccountId = AccountId.unsafeFromString(raw))
    val gameMap = creator.copy(mapMasterId = MapMasterId.unsafeFromString(raw))
    val owner = gameMap.copy(ownerMemberId = MemberId.unsafeFromString(raw))
    val gameSeason = owner.copy(seasonMasterId = SeasonMasterId.unsafeFromString(raw))
    val game = gameSeason.copy(gameTitleId = GameTitleId.unsafeFromString(raw))
    val event = game.copy(heldEventId = HeldEventId.unsafeFromString(raw))
    for
      _ <- seedMasters
      _ <- List(
        event -> Entity.HeldEvents,
        game -> Entity.GameTitles,
        gameSeason -> Entity.SeasonMasters,
        owner -> Entity.Members,
        gameMap -> Entity.MapMasters,
        creator -> Entity.Accounts,
        creatorMember -> Entity.Members,
        author -> Entity.Accounts
      ).traverse_ { case (invalid, entity) =>
        RepositoryResult.capture(PostgresMatchWriteOps.insertMatchCascade(
          invalid,
          now
        ).transact(transactor))
          .map(result => assertEquals(result, Left(AppError.NotFound(entity.table, raw))))
      }
      _ <- List(
        event -> Entity.HeldEvents,
        game -> Entity.GameTitles,
        gameSeason -> Entity.SeasonMasters,
        owner -> Entity.Members,
        gameMap -> Entity.MapMasters
      ).traverse_ { case (invalid, entity) =>
        RepositoryResult.capture(PostgresMatchWriteOps.updateHeader(
          invalid,
          now
        ).transact(transactor))
          .map(result => assertEquals(result, Left(AppError.NotFound(entity.table, raw))))
      }
      count <- sql"SELECT COUNT(*)::int FROM matches".query[Int].unique.transact(transactor)
    yield assertEquals(count, 0)

  test("old record URLs, evidence notes, cursor ties and export numbering retain legacy identity"):
    val firstEvent = "legacy-a"
    val secondEvent = "legacy-x"
    val firstMatch = "legacy-a"
    val secondMatch = "legacy-b"
    val opaqueDraft = "historical-deleted-ocr-draft"
    def seedRecord(event: String, record: String, destinations: Int): IO[Unit] =
      val eventId = canonical(Entity.HeldEvents, event)
      val matchId = canonical(Entity.Matches, record)
      (sql"""INSERT INTO held_events(id, legacy_id, held_date_iso, start_at)
        VALUES ($eventId, $event, '2026-10-18', $now)""".update.run *>
        sql"""INSERT INTO matches(
          id, legacy_id, held_event_id, legacy_held_event_id, match_no_in_event,
          game_title_id, layout_family, season_master_id, owner_member_id, map_master_id,
          played_at, total_assets_draft_id, created_by_account_id, created_by_member_id,
          created_at, updated_at)
        VALUES ($matchId, $record, $eventId, $event, 1,
          ${canonical(
            Entity.GameTitles,
            title
          )}, 'world', ${canonical(Entity.SeasonMasters, season)},
          ${canonical(Entity.Members, "member_ponta")}, ${canonical(Entity.MapMasters, map)},
          $now, $opaqueDraft, ${canonical(Entity.Accounts, account.value)},
          ${canonical(Entity.Members, "member_ponta")}, $now, $now)""".update.run *>
        sql"""INSERT INTO match_players(
          match_id, member_id, play_order, rank, total_assets_man_yen, revenue_man_yen)
        SELECT $matchId, member.id, player.position, player.position, 500 - player.position * 100, 0
        FROM unnest(ARRAY['member_ponta', 'member_akane_mami', 'member_otaka', 'member_eu'])
          WITH ORDINALITY player(legacy_id, position)
        JOIN members member ON member.legacy_id = player.legacy_id""".update.run *>
        sql"""INSERT INTO match_incidents(match_id, member_id, incident_master_id, count)
        SELECT $matchId, ${canonical(Entity.Members, "member_ponta")}, id, $destinations
        FROM incident_masters WHERE key = 'destination'""".update.run).transact(transactor).void
    for
      _ <- seedMasters *> seedRecord(firstEvent, firstMatch, 2) *>
        seedRecord(secondEvent, secondMatch, 5)
      _ <- new PostgresMatchNotesRepository[IO](transactor, identities).replace(
        MatchId.unsafeFromString(firstMatch),
        MatchNoteVersion.Initial,
        MatchNoteBody.fromString("先頭の試合のメモ").toOption.flatten,
        account,
        now,
      )
      evidenceNotes <- PostgresSeriesAnalysisEvidenceNotes.read(List(firstMatch, secondMatch))
        .transact(transactor)
      _ = assertEquals(evidenceNotes, Right(Map(firstMatch -> "先頭の試合のメモ")))
      _ <- httpAppResource("canonical-old-records").use { app =>
        val firstUuid = canonical(Entity.Matches, firstMatch).toString
        val secondUuid = canonical(Entity.Matches, secondMatch).toString
        for
          old <- get(app, s"/api/matches/$firstMatch")
          byUuid <- get(app, s"/api/matches/$firstUuid")
          public <- get(app, s"/api/public/matches/${jsonField[String](old, "publicId")}")
          event <- get(app, s"/api/held-events/${canonical(Entity.HeldEvents, firstEvent)}")
          context <-
            get(app, s"/api/held-events/${canonical(Entity.HeldEvents, firstEvent)}/record-context")
          latest <- get(app, "/api/held-events/lookup/latest")
          firstPage <- get(app, "/api/matches?sort=held_asc&pageSize=1")
          cursor = jsonField[String](jsonField[Json](firstPage, "pagination"), "nextCursor")
          nextPage <- json(
            app,
            readGet(Uri.unsafeFromString("/api/matches")
              .withQueryParam("sort", "held_asc").withQueryParam("pageSize", "1")
              .withQueryParam("cursor", cursor))
          )
          searched <- json(
            app,
            readGet(Uri.unsafeFromString("/api/matches")
              .withQueryParam("kind", "match").withQueryParam("sort", "held_asc")
              .withQueryParam("mapMasterId", canonical(Entity.MapMasters, map).toString)
              .withQueryParam("memberId", canonical(Entity.Members, "member_ponta").toString)
              .withQueryParam("record", "suri_no_ginji").withQueryParam("recordValue", "0")
              .withQueryParam("recordRange", "lte")
              .withQueryParam("from", "2026-10-18").withQueryParam("to", "2026-10-18"))
          )
          heldSearch <- json(
            app,
            readGet(Uri.unsafeFromString("/api/held-events")
              .withQueryParam("sort", "held_asc")
              .withQueryParam("gameTitleId", canonical(Entity.GameTitles, title).toString)
              .withQueryParam("seasonMasterId", canonical(Entity.SeasonMasters, season).toString)
              .withQueryParam("mapMasterId", canonical(Entity.MapMasters, map).toString)
              .withQueryParam("memberId", canonical(Entity.Members, "member_ponta").toString)
              .withQueryParam("metric", "rank1_count").withQueryParam("metricValue", "1")
              .withQueryParam("from", "2026-10-18").withQueryParam("to", "2026-10-18"))
          )
          exports = new PostgresMatchExportsRepository[IO](transactor, identities)
          exported <- exports.project(MatchExportsRepository.Selection(limit = 20))
          single <- exports.project(
            MatchExportsRepository.Selection(
              matchId = Some(MatchId.unsafeFromString(secondUuid)),
              limit = 20
            )
          )
          csv <- app.run(
            readGet(Uri.unsafeFromString(s"/api/exports/matches?format=csv&matchId=$secondUuid"))
          )
            .flatMap(response => response.as[String].map(body => response.status -> body))
          _ =
            assertEquals(byUuid, old)
            assertEquals(public, old)
            assertEquals(jsonField[String](old, "totalAssetsDraftId"), opaqueDraft)
            assertEquals(
              jsonField[String](
                jsonField[Json](jsonField[Json](old, "navigation"), "next"),
                "matchId"
              ),
              secondMatch
            )
            assertEquals(
              jsonField[String](
                jsonField[Json](jsonField[Json](event, "navigation"), "next"),
                "id"
              ),
              secondEvent
            )
            assertEquals(
              jsonField[List[Json]](firstPage, "items").map(jsonField[String](_, "id")),
              List(firstMatch)
            )
            assertEquals(
              jsonField[List[Json]](nextPage, "items").map(jsonField[String](_, "id")),
              List(secondMatch)
            )
            assertEquals(
              jsonField[List[Json]](searched, "items").map(jsonField[String](_, "id")),
              List(firstMatch, secondMatch)
            )
            val heldItems = jsonField[List[Json]](heldSearch, "items")
            assertEquals(heldItems.map(jsonField[String](_, "id")), List(firstEvent, secondEvent))
            assertEquals(jsonField[String](heldSearch, "latestHeldEventId"), secondEvent)
            assertEquals(jsonField[String](latest, "latestHeldEventId"), secondEvent)
            assertEquals(
              jsonField[String](latest, "publicId"),
              jsonField[String](heldItems.last, "publicId")
            )
            assertEquals(jsonField[String](jsonField[Json](context, "event"), "id"), firstEvent)
            val previousSetup = jsonField[Json](context, "previousMatch")
            assertEquals(jsonField[String](previousSetup, "gameTitleId"), title)
            assertEquals(jsonField[String](previousSetup, "seasonMasterId"), season)
            assertEquals(jsonField[String](previousSetup, "mapMasterId"), map)
            assertEquals(
              jsonField[List[Json]](heldItems.head, "playerResults")
                .map(result =>
                  jsonField[String](result, "memberId") ->
                    jsonField[List[Int]](result, "rankCounts")
                ).toMap.get("member_ponta"),
              Some(List(1, 0, 0, 0)),
            )
            assertEquals(exported.map(_.seasonNo), List.fill(4)(1) ++ List.fill(4)(2))
            assertEquals(exported.map(_.gameTitleMatchNo), List.fill(4)(1) ++ List.fill(4)(2))
            assertEquals(exported.map(_.playOrder), List(1, 2, 3, 4, 1, 2, 3, 4))
            assertEquals(exported.map(_.incidents.destination.value), List(2, 0, 0, 0, 5, 0, 0, 0))
            assertEquals(single, exported.takeRight(4))
            assertEquals(csv._1, Status.Ok)
            assertEquals(csv._2.linesIterator.size, 5)
          update = HttpRequestBodies.Matches.confirmMatchWithNo(
            canonical(Entity.HeldEvents, firstEvent).toString,
            2
          )
            .mapObject(_.add("playedAt", Json.fromString(now.toString))
              .add("expectedVersion", Json.fromString(jsonField[String](old, "version"))).add(
                "draftIds",
                Json.obj(
                  "totalAssets" -> Json.fromString(opaqueDraft),
                  "revenue" -> Json.Null,
                  "incidentLog" -> Json.Null
                )
              ))
          key = fresh
          updated <- json(
            app,
            writePost(
              Uri.unsafeFromString(s"/api/matches/$firstUuid"),
              update,
              Some(key)
            ).withMethod(Method.PUT)
          )
          replay <- json(
            app,
            writePost(
              Uri.unsafeFromString(s"/api/matches/$firstUuid"),
              update,
              Some(key)
            ).withMethod(Method.PUT)
          )
          refreshed <- get(app, s"/api/matches/$firstMatch")
          equivalent <- json(
            app,
            writePost(
              Uri.unsafeFromString(s"/api/matches/$firstMatch"),
              update.mapObject(_.add("heldEventId", Json.fromString(firstEvent))
                .add("expectedVersion", Json.fromString(jsonField[String](refreshed, "version")))),
              Some(fresh)
            ).withMethod(Method.PUT)
          )
          afterEquivalent <- get(app, s"/api/matches/$firstMatch")
        yield
          assertEquals(updated, replay)
          assertEquals(equivalent, updated)
          assertEquals(
            jsonField[String](afterEquivalent, "version"),
            jsonField[String](refreshed, "version")
          )
          assertEquals(jsonField[String](updated, "matchId"), firstMatch)
          assertEquals(jsonField[String](updated, "heldEventId"), firstEvent)
          assertEquals(jsonField[String](refreshed, "totalAssetsDraftId"), opaqueDraft)
      }
    yield ()

  test("raw legacy replay wins, UUID aliases conflict, and both namespaces share capacity"):
    val repository = new PostgresIdempotencyRepository[IO](transactor, identities)
    val response = IdempotencyResponse(
      200,
      Map("Content-Type" -> "application/json"),
      "{\"id\":\"old-slug\"}".getBytes.toVector
    )
    val entry = IdempotencyRecord(
      "old raw key !",
      account,
      "POST /legacy",
      Vector(1.toByte, 2.toByte),
      response,
      now,
      now.plusSeconds(60)
    )
    val legacyUuid = fresh.toUpperCase
    def seed(record: IdempotencyRecord): IO[Unit] =
      import doobie.postgres.circe.jsonb.implicits.*
      val headers =
        Json.obj(record.response.headers.toList.map((key, value) => key -> Json.fromString(value))*)
      val bytes = record.response.body.toArray
      val hash = record.requestHash.toArray
      sql"""INSERT INTO idempotency_keys_legacy
        (key, account_id, endpoint, request_hash, response_status, response_headers, response_body, created_at, expires_at)
        VALUES (${record.key}, ${record.accountId.value}, ${record.endpoint}, $hash, ${record.response.status}, $headers, $bytes, ${record.createdAt}, ${record.expiresAt})
      """.update.run.transact(transactor).void
    for
      _ <- seed(entry)
      _ <- seed(entry.copy(key = legacyUuid))
      old <- repository.lookup(entry.key, account, entry.endpoint)
      replay <- repository.reserveWithinAccountLimit(entry, now, 0)
      conflict <-
        repository.reserveWithinAccountLimit(entry.copy(requestHash = Vector(3.toByte)), now, 0)
      alias <-
        repository.reserveWithinAccountLimit(entry.copy(key = legacyUuid.toLowerCase), now, 100)
      limited <- repository.reserveWithinAccountLimit(entry.copy(key = fresh), now, 2)
      invalid <- repository.reserveWithinAccountLimit(entry.copy(key = "fresh-slug"), now, 100)
      key = fresh
      pending = entry.copy(key = key, response = IdempotencyResponse(0, Map.empty, Vector.empty))
      reserved <- repository.reserveWithinAccountLimit(pending, now, 3)
      busy <- repository.reserveWithinAccountLimit(pending, now, 0)
      _ <- repository.complete(key, account, entry.endpoint, pending.requestHash, response)
      saved <- repository.lookup("{" + key.toUpperCase + "}", account, entry.endpoint)
      limitedBoth <- repository.reserveWithinAccountLimit(entry.copy(key = fresh), now, 3)
    yield
      assertEquals(old, Some(entry))
      assertEquals(replay, IdempotencyReservation.Replay(response))
      assertEquals(conflict, IdempotencyReservation.Conflict)
      assertEquals(alias, IdempotencyReservation.LegacyAliasConflict)
      assertEquals(limited, IdempotencyReservation.AccountLimitExceeded)
      assert(invalid match
        case IdempotencyReservation.InvalidKey(_) => true
        case _ => false)
      assertEquals(reserved, IdempotencyReservation.Reserved)
      assertEquals(busy, IdempotencyReservation.InProgress)
      assertEquals(saved.map(_.response), Some(response))
      assertEquals(limitedBoth, IdempotencyReservation.AccountLimitExceeded)

  test(
    "canonical analysis requests coalesce, campaign targets retain identities, and radar candidates stay inspectable"
  ):
    for
      _ <- seedMasters
      readers <- PostgresSeriesAnalysisRepositories.create[IO](
        transactor,
        SeriesAnalysisReadConfig.defaults,
        identities
      )
      analysis = readers.analysis
      empty <-
        analysis.status(GameTitleId.unsafeFromString(canonical(Entity.GameTitles, title).toString))
      options <- analysis.options
      requested <- analysis.requestTitleRecalculation(
        GameTitleId.unsafeFromString(canonical(Entity.GameTitles, title).toString),
        account,
        "canonical-request"
      )
      replay <- analysis.requestTitleRecalculation(
        GameTitleId.unsafeFromString(title),
        account,
        "canonical-request"
      )
      all <- analysis.requestAllRecalculation(account, "canonical-all")
      allReplay <- analysis.requestAllRecalculation(account, "canonical-all")
      overview <- analysis.adminOverview(Some(GameTitleId.unsafeFromString(canonical(
        Entity.GameTitles,
        title
      ).toString)))
      status <- analysis.status(GameTitleId.unsafeFromString(title))
      scope <- analysis.scopeStatus(SeriesAnalysisScopeStatusRequest(
        GameTitleId.unsafeFromString(canonical(Entity.GameTitles, title).toString),
        None,
        SeriesAnalysisScope.Overall
      ))
      radar = readers.radar
      command = SeriesPlayerRadarCommand.Candidate(GameTitleId.unsafeFromString(canonical(
        Entity.GameTitles,
        title
      ).toString))
      candidate <-
        RequestSeriesPlayerRadarOperation[IO](radar).run(command, account, "canonical-candidate")
      candidateReplay <-
        RequestSeriesPlayerRadarOperation[IO](radar).run(command, account, "canonical-candidate")
      state <- radar.radarState(GameTitleId.unsafeFromString(title))
      history <- radar.radarHistory(SeriesPlayerRadarHistoryRequest(
        Some(GameTitleId.unsafeFromString(canonical(Entity.GameTitles, title).toString)),
        20,
        None
      ))
      storedTargets <- sql"""
        SELECT r.legacy_game_title_id, t.legacy_game_title_id, gt.legacy_id, c.legacy_id
        FROM series_analysis_job_requests r
        JOIN game_titles gt ON gt.id = r.game_title_id
        JOIN series_analysis_campaign_targets t ON t.game_title_id = gt.id
        JOIN series_analysis_campaigns c ON c.id = t.campaign_id
      """.query[(String, String, String, String)].to[List].transact(transactor)
    yield
      assertEquals(
        empty.map(s => (s.gameTitleId.value, s.artifactFreshness)),
        Right((title, "unavailable"))
      )
      assertEquals(options.map(_.defaultGameTitleId.map(_.value)), Right(Some(title)))
      val accepted = requested.fold(error => fail(error.toString), identity)
      val target = accepted.target.getOrElse(fail("single-title request has no target"))
      val job = target.jobId.getOrElse(fail("single-title request has no job"))
      assertEquals((target.gameTitleId.value, target.requestDisposition), (title, "created_job"))
      assertEquals(replay.map(_.requestId), Right(accepted.requestId))
      assertEquals(replay.map(_.target.flatMap(_.jobId)), Right(Some(job)))
      val campaign = all.fold(error => fail(error.toString), identity)
      val campaignId =
        campaign.campaign.getOrElse(fail("all-title request has no campaign")).campaignId
      assertEquals(campaign.targetCount, 1)
      assertEquals(storedTargets, List((title, title, title, campaignId)))
      assertEquals(allReplay, all)
      assertEquals(overview.map(_.selectedTitle.map(_.gameTitleId.value)), Right(Some(title)))
      assertEquals(
        status.map(s => (s.gameTitleId.value, s.calculation.map(_.status))),
        Right((title, Some("queued")))
      )
      assertEquals(scope.map(s => (s.gameTitleId.value, s.state)), Right((title, "empty")))
      val operation = candidate.fold(error => fail(error.toString), identity)
      val candidateId =
        operation.candidateId.getOrElse(fail("candidate operation has no candidate"))
      assertEquals((operation.gameTitleId.value, operation.status), (title, "pending"))
      assertEquals(candidateReplay, candidate)
      val savedState = radarDocument(state)
      assertEquals(jsonField[String](savedState, "gameTitleId"), title)
      assertEquals(
        savedState.hcursor.downField("candidate").get[String]("candidateId"),
        Right(candidateId)
      )
      assertEquals(jsonField[List[Json]](radarDocument(history), "items"), Nil)

  test(
    "existing immutable radar basis, preview and history retain bytes across canonical apply and withdrawal"
  ):
    val radarTitle = "title"
    val titleId = canonical(Entity.GameTitles, radarTitle)
    val basisId = "radar-basis-ready"
    val candidateId = "radar-candidate-ready"
    val previewId = "radar-preview-ready"
    val basisUuid = canonical(Entity.RadarBases, basisId)
    val candidateUuid = canonical(Entity.RadarCandidates, candidateId)
    val previewUuid = canonical(Entity.RadarPreviews, previewId)
    def fixture(kind: String): Json = parser.parse(
      Files.readString(repositoryFile(s"docs/schemas/fixtures/series-analysis/radar-$kind-v1.json"))
    ).fold(error => fail(error.toString), identity)
    val basis = fixture("basis").noSpaces
    val source = fixture("source").noSpaces
    val emptyAchievements = parser.parse(Files.readString(repositoryFile(
      "docs/schemas/fixtures/series-analysis/achievements-empty-payload-v2.json"
    ))).fold(error => fail(error.toString), identity)
    val memberIds =
      List("a", "b", "c", "d").zip(List("member-1", "member-2", "member-3", "member-4")).toMap
    val achievementSummaries =
      jsonField[List[Json]](emptyAchievements, "summaries").map { summary =>
        val players = jsonField[List[Json]](summary, "players").map(player =>
          player.mapObject(_.add(
            "memberId",
            Json.fromString(memberIds(jsonField[String](player, "memberId")))
          ))
        )
        summary.mapObject(_.add("players", Json.fromValues(players)))
      }
    val achievements =
      emptyAchievements.mapObject(_.add("summaries", Json.fromValues(achievementSummaries)))
    val previewSource = fixture("source").mapObject(_.add("achievements", achievements)).noSpaces
    val candidate = fixture("candidate").noSpaces
    val evaluation = fixture("evaluation")
    val checksum = jsonField[String](evaluation, "basisChecksum")
    val sourceChecksum =
      jsonField[String](jsonField[Json](fixture("basis"), "source"), "sourceChecksum")
    val payload = Json.obj(
      "before" -> Json.Null,
      "after" -> evaluation,
      "beforeAchievements" -> Json.Null,
      "afterAchievements" -> Json.obj(
        "achievementCurve" -> jsonField[Json](achievements, "achievementCurve"),
        "summary" -> achievementSummaries.head
      )
    ).noSpaces
    val seed =
      (sql"""INSERT INTO game_titles(id, legacy_id, name, layout_family, display_order)
      VALUES ($titleId, $radarTitle, 'Old radar title', 'momotetsu_2', 1)""".update.run *>
        sql"""INSERT INTO series_analysis_title_states(game_title_id, algorithm_version, artifact_schema_version, validation_contract_id, notification_baseline_state)
      SELECT $titleId, algorithm_version, artifact_schema_version, validation_contract_id, 'initial'
      FROM series_analysis_release_state WHERE singleton_key = 'current'""".update.run *>
        sql"INSERT INTO series_radar_title_states(game_title_id) VALUES ($titleId)".update.run *>
        sql"""INSERT INTO series_radar_bases(id, game_title_id, checksum, payload, source_snapshot, source_checksum, source_input_revision)
        VALUES ($basisId, $radarTitle, $checksum, $basis::jsonb, $source::jsonb, $sourceChecksum, 0)""".update.run *>
        sql"""INSERT INTO series_radar_basis_identities(id, legacy_id, game_title_id, legacy_game_title_id)
        VALUES ($basisUuid, $basisId, $titleId, $radarTitle)""".update.run *>
        sql"""INSERT INTO series_radar_candidates(id, legacy_id, game_title_id, legacy_game_title_id, basis_id, status, result, source_input_revision)
        VALUES ($candidateUuid, $candidateId, $titleId, $radarTitle, $basisUuid, 'ready', $candidate::jsonb, 0)""".update.run *>
        sql"""INSERT INTO series_radar_previews(id, legacy_id, game_title_id, candidate_id, before_basis_id, input_revision, status, evaluation_snapshot, scope_keys)
        VALUES ($previewUuid, $previewId, $titleId, $candidateUuid, NULL, 0, 'ready', $previewSource::jsonb, ARRAY['overall'])""".update.run *>
        sql"""INSERT INTO series_radar_preview_scopes(preview_id, scope_key, payload)
        VALUES ($previewUuid, 'overall', $payload::jsonb)""".update.run).transact(transactor).void
    for
      _ <- seed
      _ <- List("history-a", "history-b", "history-c").traverse_ { legacy =>
        val operationId = canonical(Entity.RadarOperations, legacy)
        val accountId = canonical(Entity.Accounts, account.value)
        (sql"""INSERT INTO series_radar_operations(id, legacy_id, game_title_id, legacy_game_title_id, kind, status,
          candidate_id, preview_id, basis_id, requested_by, legacy_requested_by, requested_by_display_name,
          idempotency_key_hash, request_fingerprint, finished_at)
          VALUES ($operationId, $legacy, $titleId, $radarTitle, 'apply', 'succeeded',
            $candidateUuid, $previewUuid, $basisUuid, $accountId, ${account.value}, 'Historical actor', $legacy, $legacy, $now)""".update.run *>
          sql"""INSERT INTO series_radar_revisions(operation_id, game_title_id, candidate_id, after_basis_id, change_kind,
            requested_by, requested_by_display_name, published_at)
            VALUES ($legacy, $radarTitle, $candidateId, $basisId, 'generated', ${account.value}, 'Historical actor', $now)""".update.run).transact(
          transactor
        ).void
      }
      before <-
        sql"SELECT payload::text, source_snapshot::text FROM series_radar_bases WHERE id = $basisId".query[
          (String, String)
        ].unique.transact(transactor)
      readers <- PostgresSeriesAnalysisRepositories.create[IO](
        transactor,
        SeriesAnalysisReadConfig.defaults,
        identities
      )
      radar = readers.radar
      analysis = readers.analysis
      requested <- analysis.requestTitleRecalculation(
        GameTitleId.unsafeFromString(titleId.toString),
        account,
        "radar-queued"
      )
      preview <- radar.radarPreview(SeriesPlayerRadarPreviewRequest(
        GameTitleId.unsafeFromString(titleId.toString),
        previewUuid.toString,
        SeriesAnalysisScope.Overall
      ))
      command = SeriesPlayerRadarCommand.Apply(
        GameTitleId.unsafeFromString(titleId.toString),
        candidateUuid.toString,
        previewUuid.toString,
        None
      )
      applied <- RequestSeriesPlayerRadarOperation[IO](radar).run(command, account, "radar-apply")
      replay <- RequestSeriesPlayerRadarOperation[IO](radar).run(command, account, "radar-apply")
      state <- radar.radarState(GameTitleId.unsafeFromString(radarTitle))
      withdrawn <- RequestSeriesPlayerRadarOperation[IO](radar).run(
        SeriesPlayerRadarCommand.Withdraw(command.gameTitleId, candidateUuid.toString),
        account,
        "radar-withdraw"
      )
      desired <-
        sql"SELECT desired_basis_id::text, active_operation_id::text FROM series_radar_title_states WHERE game_title_id = $titleId".query[
          (Option[String], Option[String])
        ].unique.transact(transactor)
      after <-
        sql"SELECT payload::text, source_snapshot::text FROM series_radar_bases WHERE id = $basisId".query[
          (String, String)
        ].unique.transact(transactor)
      history <- radar.radarHistory(SeriesPlayerRadarHistoryRequest(
        Some(GameTitleId.unsafeFromString(titleId.toString)),
        2,
        None
      ))
      next <- radar.radarHistory(SeriesPlayerRadarHistoryRequest(
        Some(GameTitleId.unsafeFromString(titleId.toString)),
        2,
        Some(canonical(Entity.RadarOperations, "history-b").toString)
      ))
      detail <- radar.radarRevision(canonical(Entity.RadarOperations, "history-c").toString)
    yield
      assertEquals(requested.map(_.target.map(_.gameTitleId.value)), Right(Some(radarTitle)))
      val savedPreview = radarDocument(preview)
      assertEquals(jsonField[String](savedPreview, "gameTitleId"), radarTitle)
      assertEquals(jsonField[String](savedPreview, "previewId"), previewId)
      assertEquals(jsonField[String](savedPreview, "candidateId"), candidateId)
      assertEquals(
        applied.map(op => (op.gameTitleId.value, op.candidateId, op.previewId, op.basisId)),
        Right((radarTitle, Some(candidateId), Some(previewId), Some(basisId)))
      )
      assertEquals(replay, applied)
      assertEquals(
        radarDocument(state).hcursor.downField("candidate").get[String]("candidateId"),
        Right(candidateId)
      )
      assertEquals(withdrawn.map(_.status), Right("succeeded"))
      assertEquals(desired, None -> None)
      assertEquals(after, before)
      val firstPage = radarDocument(history)
      assertEquals(jsonField[String](firstPage, "nextCursor"), "history-b")
      def revisionIds(page: Json): List[String] =
        jsonField[List[Json]](page, "items").map(jsonField[String](_, "revisionId"))
      assertEquals(revisionIds(firstPage), List("history-c", "history-b"))
      assertEquals(revisionIds(radarDocument(next)), List("history-a"))
      val revision = radarDocument(detail).hcursor
      assertEquals(
        revision.downField("revision").downField("appliedBy").get[String]("displayName"),
        Right("Historical actor")
      )
      assertEquals(revision.downField("afterBasis").focus, Some(fixture("basis")))

  test("canonical source-image scans page by wire aliases within a fixed cutoff"):
    val updatedAt = now.minusSeconds(60)
    val first = ImageId.unsafeFromString("canonical-source-a")
    val second = ImageId.unsafeFromString("canonical-source-b")
    val newer = ImageId.unsafeFromString("canonical-source-c")
    val owner = canonical(Entity.Accounts, account.value)
    val repository = PostgresSourceImagesRepository[IO](transactor, identities)
    // Storage UUID order is intentionally opposite the public alias order.
    val rows = List(
      (UUID.fromString("00000000-0000-4000-8000-000000000003"), first, updatedAt),
      (UUID.fromString("00000000-0000-4000-8000-000000000002"), second, updatedAt),
      (UUID.fromString("00000000-0000-4000-8000-000000000001"), newer, now.plusSeconds(1)),
    )

    def assertPages(
        load: Option[SourceImageScanCursor] => IO[List[SourceImageRecord]]
    ): IO[Unit] =
      for
        firstPage <- load(None)
        _ = assertEquals(firstPage.map(row => row.id -> row.updatedAt), List(first -> updatedAt))
        secondPage <- load(firstPage.lastOption.map(row =>
          SourceImageScanCursor(row.updatedAt, row.id)
        ))
        _ = assertEquals(secondPage.map(row => row.id -> row.updatedAt), List(second -> updatedAt))
        finished <- load(secondPage.lastOption.map(row =>
          SourceImageScanCursor(row.updatedAt, row.id)
        ))
      yield assertEquals(finished, Nil)

    for
      _ <- rows.traverse_ { case (id, alias, at) =>
        sql"""
          INSERT INTO source_images (
            id, legacy_id, owner_account_id, object_key, idempotency_key_hash, status,
            media_type, byte_length, sha256_hex, width, height, created_at, updated_at
          ) VALUES (
            $id, ${alias.value}, $owner, ${s"source-images/${alias.value}.png"},
            md5(${alias.value}) || md5(${alias.value}), 'RESERVED',
            'image/png', 128, repeat('b', 64), 1, 1, $at, $at
          )
        """.update.run.transact(transactor)
      }
      _ <- assertPages(after => repository.reconciliationCandidates(now, 1, after))
      _ <- rows.traverse_ { case (_, alias, at) =>
        repository.markAvailable(alias, None, at).map(marked => assert(marked))
      }
      _ <- assertPages(after => repository.orphanCandidates(now, 1, after))
    yield ()

  test("draft creation and partial edits resolve UUID and legacy references to the same fields"):
    seedMasters *> httpAppResource("canonical-draft-input").use { app =>
      val member = "member_eu"
      val refs = List(
        ("heldEventId", Entity.HeldEvents, held),
        ("gameTitleId", Entity.GameTitles, title),
        ("seasonMasterId", Entity.SeasonMasters, season),
        ("ownerMemberId", Entity.Members, member),
        ("mapMasterId", Entity.MapMasters, map)
      )
      val create = Json.obj(refs.map((field, kind, id) =>
        field -> Json.fromString(canonical(kind, id).toString)
      )*)
      val edit = Json.obj(
        "gameTitleId" -> Json.fromString(canonical(Entity.GameTitles, title).toString),
        "mapMasterId" -> Json.fromString(map),
        "matchNoInEvent" -> Json.fromInt(2)
      )
      for
        created <- post(app, "/api/match-drafts", create)
        path = s"/api/match-drafts/${jsonField[String](created, "matchDraftId")}"
        before <- get(app, path)
        _ <- json(app, writePatch(Uri.unsafeFromString(path), edit))
        after <- get(app, path)
      yield
        refs.foreach { (field, _, id) =>
          assertEquals(jsonField[String](before, field), id)
          assertEquals(jsonField[String](after, field), id)
        }
        assertEquals(jsonField[String](after, "status"), "draft_ready")
        assertEquals(jsonField[Int](after, "matchNoInEvent"), 2)
    }

  test("a manual draft PATCH preserves retained OCR identities, source images and retention dates"):
    import doobie.postgres.circe.jsonb.implicits.*

    val draftId = UUID.randomUUID()
    val alias = "existing-manual-draft"
    val actor = canonical(Entity.Accounts, account.value)
    val creatorMember = canonical(Entity.Members, "member_ponta")
    val nextOwner = canonical(Entity.Members, "member_eu")
    val legacyOcrDraft = "historical-revenue-draft"
    val assets = UUID.randomUUID()
    val incidents = UUID.randomUUID()
    val path = Uri.unsafeFromString(s"/api/match-drafts/$draftId")
    val patch = writeRequest(Method.PATCH, path, Some(fresh)).withEntity(Json.obj(
      "matchNoInEvent" -> Json.fromInt(7),
      "ownerMemberId" -> Json.fromString(nextOwner.toString),
      "status" -> Json.fromString("needs_review"),
    ))
    def preserved = sql"""
      SELECT to_jsonb(d) - ARRAY['match_no_in_event', 'owner_member_id', 'status', 'updated_at']
      FROM match_drafts d WHERE id = $draftId
    """.query[Json].unique.transact(transactor)

    seedMasters *> httpAppResource("canonical-draft-edit").use { app =>
      for
        _ <-
          sql"""
          INSERT INTO match_drafts (
            id, legacy_id, created_by_account_id, created_by_member_id, status, held_event_id,
            match_no_in_event, owner_member_id, played_at,
            total_assets_image_id, revenue_image_id, incident_log_image_id,
            total_assets_draft_id, legacy_total_assets_draft_id, revenue_draft_id, legacy_revenue_draft_id,
            incident_log_draft_id, legacy_incident_log_draft_id,
            source_images_retained_until, source_images_deleted_at, created_at, updated_at
          ) VALUES (
            $draftId, $alias, $actor, $creatorMember, 'ocr_failed', ${canonical(
              Entity.HeldEvents,
              held
            )},
            1, $creatorMember, $now, 'historical-assets-image', 'historical-revenue-image', 'historical-incidents-image',
            $assets, ${assets.toString}, ${canonical(
              Entity.OcrDrafts,
              legacyOcrDraft
            )}, $legacyOcrDraft,
            $incidents, ${incidents.toString}, $now, $now, $now, $now
          )
        """.update.run.transact(transactor)
        before <- preserved
        edited <- json(app, patch)
        at = Instant.parse(jsonField[String](edited, "updatedAt"))
        saved <- sql"""
          SELECT match_no_in_event, owner_member_id, status
          FROM match_drafts WHERE id = $draftId AND updated_at = $at
        """.query[(Int, UUID, String)].unique.transact(transactor)
        replay <- json(app, patch)
        after <- preserved
      yield
        assertEquals(
          edited,
          Json.obj(
            "matchDraftId" -> Json.fromString(alias),
            "status" -> Json.fromString("needs_review"),
            "createdAt" -> Json.fromString(now.toString),
            "updatedAt" -> Json.fromString(at.toString),
          )
        )
        assert(at.isAfter(now))
        assertEquals(saved, (7, nextOwner, "needs_review"))
        assertEquals(replay, edited)
        assertEquals(after, before)
    }

  test(
    "canonical OCR admission preserves opaque image IDs and retained draft-job pairs through cancellation"
  ):
    seedMasters *> httpAppResource("canonical-ocr").use { app =>
      val uploadKey = fresh
      val submissionId = fresh
      for
        draft <- post(
          app,
          "/api/match-drafts",
          HttpRequestBodies.Matches.matchDraftForHeldEvent(canonical(
            Entity.HeldEvents,
            held
          ).toString)
        )
        draftId = jsonField[String](draft, "matchDraftId")
        statuses <- get(app, s"/api/held-events/$held/draft-statuses")
        byUuid <- get(app, s"/api/held-events/${canonical(Entity.HeldEvents, held)}/draft-statuses")
        _ =
          assertEquals(
            statuses,
            Json.arr(Json.obj(
              "matchDraftId" -> Json.fromString(draftId),
              "status" -> Json.fromString(jsonField[String](draft, "status")),
            ))
          )
          assertEquals(byUuid, statuses)
        upload <- uploadPngRequestWithIdempotency(uploadKey)
        image <- json(app, upload)
        imageId = jsonField[String](image, "imageId")
        opaqueImage = "historical-image-object"
        _ <-
          sql"UPDATE source_images SET legacy_id = $opaqueImage WHERE id = ${UUID.fromString(imageId)}".update.run.transact(
            transactor
          )
        submission = Json.obj(
          "matchDraftId" -> Json.fromString(draftId),
          "members" -> Json.arr(Json.obj(
            "screenType" -> Json.fromString("total_assets"),
            "uploadIdempotencyKey" -> Json.fromString(uploadKey),
            "imageSha256" ->
              Json.fromString(momo.api.ports.storage.Sha256Hex.digest(TestImages.png1x1).value),
            "imageByteLength" -> Json.fromInt(TestImages.png1x1.length)
          ))
        )
        _ <- json(
          app,
          writeRequest(
            Method.PUT,
            Uri.unsafeFromString(s"/api/ocr-submissions/$submissionId")
          ).withEntity(submission)
        )
        body = HttpRequestBodies.Matches.createOcrJob(imageId, "total_assets", submissionId)
        accepted <- json(
          app,
          writePost(Uri.unsafeFromString("/api/ocr-jobs"), body, Some(fresh)),
          Status.Ok
        )
        replay <- json(
          app,
          writePost(Uri.unsafeFromString("/api/ocr-jobs"), body, Some(fresh)),
          Status.Ok
        )
        _ = assertEquals(replay, accepted)
        jobId = jsonField[String](accepted, "jobId")
        registered <- get(app, s"/api/ocr-submissions/$submissionId")
        _ =
          val member = jsonField[List[Json]](registered, "members").head
          assertEquals(jsonField[String](member, "status"), "registered")
          assertEquals(jsonField[String](member, "jobId"), jobId)
          assertEquals(jsonField[Option[String]](member, "failureCode"), None)
        stored <-
          sql"SELECT image_id, image_path, legacy_draft_id FROM ocr_jobs WHERE legacy_id = $jobId".query[(
              String,
              String,
              String
          )].unique.transact(transactor)
        pair <- sql"SELECT legacy_job_id FROM ocr_drafts WHERE legacy_id = ${stored._3}".query[
          String
        ].unique.transact(transactor)
        reviewed <- get(app, s"/api/match-drafts/$draftId/review")
        _ =
          assertEquals(stored._1, opaqueImage)
          assertEquals(pair, jobId)
          assert(reviewed.isObject)
        cancelled <- app.run(writeRequest(
          Method.POST,
          Uri.unsafeFromString(s"/api/match-drafts/$draftId/cancel"),
          Some(fresh)
        ))
        _ = assertEquals(cancelled.status, Status.Ok)
        _ <- cancelled.body.compile.drain
        remaining <- get(app, s"/api/held-events/$held/draft-statuses")
        _ = assertEquals(remaining, Json.arr())
        state <- sql"SELECT status FROM ocr_submissions WHERE legacy_id = $submissionId".query[
          String
        ].unique.transact(transactor)
      yield assertEquals(state, "aborted")
    }

  test(
    "HTTP replays a retained non-UUID master request before fresh validation and preserves stored bytes"
  ):
    httpAppResource("canonical-old-replay").use { app =>
      val key = "old master key !"
      val body = HttpRequestBodies.Master.createGameTitle("historical-title", "Historical", "world")
      val requestHash = MessageDigest.getInstance("SHA-256").digest(Printer(
        dropNullValues = false,
        indent = "",
        sortKeys = true
      ).print(body).getBytes(StandardCharsets.UTF_8))
      val response = Json.obj(
        "id" -> Json.fromString("historical-title"),
        "name" -> Json.fromString("Historical"),
        "layoutFamily" -> Json.fromString("world"),
        "displayOrder" -> Json.fromInt(1),
        "createdAt" -> Json.fromString("2024-01-01T00:00:00Z")
      )
      val responseBytes = ("  " + response.spaces2 + "\n").getBytes(StandardCharsets.UTF_8)
      for
        timestamp <- IO.realTimeInstant
        _ <-
          sql"""INSERT INTO idempotency_keys_legacy
          (key, account_id, endpoint, request_hash, response_status, response_headers, response_body, created_at, expires_at)
          VALUES ($key, 'account_ponta', 'POST /api/game-titles', $requestHash, 200, '{"Content-Type":"application/json"}'::jsonb,
            $responseBytes, $timestamp, ${timestamp.plusSeconds(
              3600
            )})""".update.run.transact(transactor)
        replay <- post(app, "/api/game-titles", body, key)
        _ <- json(
          app,
          writePost(
            Uri.unsafeFromString("/api/game-titles"),
            body.mapObject(_.add("id", Json.fromString(fresh))),
            Some(key)
          ),
          Status.Conflict
        )
        _ <- json(
          app,
          writePost(Uri.unsafeFromString("/api/game-titles"), body, Some("new master key !")),
          Status.UnprocessableContent
        )
        stored <-
          sql"SELECT response_body FROM idempotency_keys_legacy WHERE key = $key".query[Array[
            Byte
          ]].unique.transact(transactor)
        effects <- sql"SELECT count(*)::int FROM game_titles".query[Int].unique.transact(transactor)
      yield
        assertEquals(replay, response)
        assertEquals(stored.toVector, responseBytes.toVector)
        assertEquals(effects, 0)
    }

  test("canonical artifact anchors serve immutable aggregate bytes and legacy scope identities"):
    val artifactId = "artifact-existing-before-cutover"
    val artifactUuid = canonical(Entity.AnalysisArtifacts, artifactId)
    val titleId = canonical(Entity.GameTitles, title)
    val payload = Files.readAllBytes(
      repositoryFile("docs/schemas/fixtures/series-analysis/aggregate-payload-v7.json")
    )
    val size = payload.length
    def checksum(value: Array[Byte]): String = "sha256:" +
      MessageDigest.getInstance("SHA-256").digest(value).map(byte => f"${byte & 0xff}%02x").mkString
    def depth(value: Json): Int = value.arrayOrObject(
      1,
      values => 1 + values.map(depth).maxOption.getOrElse(0),
      fields => 1 + fields.values.map(depth).maxOption.getOrElse(0)
    )
    val nesting = parser.parse(new String(payload, StandardCharsets.UTF_8)).fold(
      error => fail(error.toString),
      depth
    )
    val hash = checksum(payload)
    val inventoryPayload = "{}".getBytes(StandardCharsets.UTF_8)
    val inventoryHash = checksum(inventoryPayload)
    for
      _ <- seedMasters
      _ <-
      (sql"""INSERT INTO series_analysis_artifacts(
        id, game_title_id, input_revision, algorithm_version, artifact_schema_version,
        validation_contract_id, source_input_checksum, root_checksum, status,
        aggregate_chunk_count, review_chunk_count, drilldown_chunk_count, match_context_chunk_count,
        outlook_summary_chunk_count, outlook_reference_chunk_count, encoded_bytes, decoded_bytes, scope_keys)
        VALUES ($artifactId, $title, 0, 'series-analysis-v15', 11, NULL,
          ${"sha256:" + "c" * 64}, ${"sha256:" + "d" * 64}, 'staging',
          1, 0, 0, 0, 1, 4, ${size + 10}, ${size + 10}, ARRAY['overall'])""".update.run *>
        sql"""INSERT INTO series_analysis_scope_aggregate_artifacts
          (artifact_id, scope_key, scope_kind, payload, encoded_bytes, decoded_bytes, item_count, nesting_depth, checksum)
          VALUES ($artifactId, 'overall', 'overall', $payload, $size, $size, 0, $nesting, $hash)""".update.run *>
        sql"""INSERT INTO series_analysis_outlook_summary_artifacts
          (artifact_id, scope_key, scope_kind, payload, encoded_bytes, decoded_bytes, item_count, nesting_depth, checksum)
          VALUES ($artifactId, 'overall', 'overall', $inventoryPayload, 2, 2, 0, 1, $inventoryHash)""".update.run *>
        sql"""INSERT INTO series_analysis_outlook_reference_artifacts
          (artifact_id, scope_key, scope_kind, member_id, payload, encoded_bytes, decoded_bytes, item_count, nesting_depth, checksum)
          SELECT $artifactId, 'overall', 'overall', legacy_id, $inventoryPayload, 2, 2, 1, 1, $inventoryHash FROM members""".update.run *>
        sql"""UPDATE series_analysis_artifacts SET validation_contract_id = 'series-analysis-artifact-v11-full-validation-v2'
          WHERE id = $artifactId AND status = 'staging'""".update.run *>
        sql"""UPDATE series_analysis_artifacts SET status = 'published', published_at = now()
          WHERE id = $artifactId AND status = 'staging'""".update.run *>
        sql"""INSERT INTO series_analysis_artifact_identities(id, legacy_id, game_title_id, legacy_game_title_id)
          VALUES ($artifactUuid, $artifactId, $titleId, $title)""".update.run *>
        sql"""UPDATE series_analysis_title_states SET current_artifact_id = $artifactUuid, pending_work = false
          WHERE game_title_id = $titleId""".update.run).transact(transactor)
      _ <- assertPublishedChunkInsertsRejected(artifactId)
      analysis <- PostgresSeriesAnalysisRepositories.create[IO](
        transactor,
        SeriesAnalysisReadConfig.defaults,
        identities
      ).map(_.analysis)
      status <- analysis.status(GameTitleId.unsafeFromString(titleId.toString))
      chunk <- analysis.chunk(SeriesAnalysisChunkRequest(
        SeriesAnalysisChunkKind.Aggregate,
        GameTitleId.unsafeFromString(titleId.toString),
        artifactUuid.toString,
        SeriesAnalysisScope.Overall
      ))
      scope <- analysis.scopeStatus(SeriesAnalysisScopeStatusRequest(
        GameTitleId.unsafeFromString(titleId.toString),
        Some(artifactUuid.toString),
        SeriesAnalysisScope.Overall
      ))
      stored <-
        sql"SELECT payload FROM series_analysis_scope_aggregate_artifacts WHERE artifact_id = $artifactId".query[
          Array[Byte]
        ].unique.transact(transactor)
    yield
      assertEquals(
        status.map(_.currentArtifact.map(a => (a.gameTitleId.value, a.artifactId))),
        Right(Some((title, artifactId)))
      )
      assertEquals(
        scope.map(s => (s.gameTitleId.value, s.artifactId, s.scope)),
        Right((title, Some(artifactId), SeriesAnalysisScope.Overall))
      )
      val hydrated = chunk.toOption.map(value =>
        parser.parse(new String(value.payload, StandardCharsets.UTF_8)).fold(
          error => fail(error.toString),
          identity
        )
      ).getOrElse(fail(chunk.toString))
      assertEquals(
        hydrated.hcursor.downField("artifact").get[String]("artifactId"),
        Right(artifactId)
      )
      assertEquals(stored.toVector, payload.toVector)
