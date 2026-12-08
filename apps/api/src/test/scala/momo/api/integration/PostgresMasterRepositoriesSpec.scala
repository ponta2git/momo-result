package momo.api.integration

import java.time.Instant

import cats.effect.{Deferred, IO, Resource}
import doobie.implicits.*
import doobie.postgres.implicits.*

import momo.api.adapters.postgres.*
import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.domain.*
import momo.api.domain.ids.*
import momo.api.errors.AppError
import momo.api.usecases.masters.*

final class PostgresMasterRepositoriesSpec extends IntegrationSuite:

  private val now = Instant.parse("2026-05-01T00:00:00Z")
  private val titleId = GameTitleId.unsafeFromString("title_test")
  private val mapId = MapMasterId.unsafeFromString("map_test")
  private val seasonId = SeasonMasterId.unsafeFromString("season_test")

  private def gameTitles = new PostgresGameTitlesRepository[IO](transactor)
  private def mapMasters = new PostgresMapMastersRepository[IO](transactor)
  private def seasonMasters = new PostgresSeasonMastersRepository[IO](transactor)
  private def memberAliases = new PostgresMemberAliasesRepository[IO](transactor)
  private def members = new PostgresMembersRepository[IO](transactor)

  private def seedTitle: IO[Unit] = gameTitles
    .createWithNextDisplayOrder(GameTitle(titleId, "テストタイトル", "world", 1, now)).void

  private def seedScopedMasters: IO[Unit] =
    for
      _ <- seedTitle
      _ <- mapMasters.createWithNextDisplayOrder(MapMaster(mapId, titleId, "テストマップ", 1, now))
      _ <- seasonMasters
        .createWithNextDisplayOrder(SeasonMaster(seasonId, titleId, "テスト期間", 1, now))
    yield ()

  test("new game titles record a known empty notification baseline atomically"):
    for
      _ <- seedTitle
      baseline <- sql"""
        SELECT notification_baseline_state, notification_baseline_artifact_id
        FROM series_analysis_title_states WHERE game_title_id = $titleId
      """.query[(String, Option[String])].unique.transact(transactor)
    yield assertEquals(baseline, ("initial", None))

  List("title", "map", "season").foreach { kind =>
    test(s"$kind display order allocation observes a concurrent creator after its lock wait") {
      val (lockKey, firstInsert, createSecond) = kind match
        case "title" => (
            "momo:game_titles:display_order",
            """INSERT INTO game_titles (id, name, layout_family, display_order, created_at)
              |SELECT 'title-concurrent-first', 'First concurrent title', 'world',
              |       COALESCE(MAX(display_order), 0) + 1, now() FROM game_titles
              |RETURNING display_order""".stripMargin,
            gameTitles.createWithNextDisplayOrder(GameTitle(
              GameTitleId.unsafeFromString("title-concurrent-second"),
              "Second concurrent title",
              "world",
              1,
              now
            )).map(_.map(_.displayOrder)),
          )
        case "map" => (
            s"momo:map_masters:${titleId.value}:display_order",
            """INSERT INTO map_masters (id, game_title_id, name, display_order, created_at)
              |SELECT 'map-concurrent-first', 'title_test', 'First concurrent map',
              |       COALESCE(MAX(display_order), 0) + 1, now()
              |FROM map_masters WHERE game_title_id = 'title_test'
              |RETURNING display_order""".stripMargin,
            mapMasters.createWithNextDisplayOrder(MapMaster(
              MapMasterId.unsafeFromString("map-concurrent-second"),
              titleId,
              "Second concurrent map",
              1,
              now
            )).map(_.map(_.displayOrder)),
          )
        case _ => (
            s"momo:season_masters:${titleId.value}:display_order",
            """INSERT INTO season_masters (id, game_title_id, name, display_order, created_at)
              |SELECT 'season-concurrent-first', 'title_test', 'First concurrent season',
              |       COALESCE(MAX(display_order), 0) + 1, now()
              |FROM season_masters WHERE game_title_id = 'title_test'
              |RETURNING display_order""".stripMargin,
            seasonMasters.createWithNextDisplayOrder(SeasonMaster(
              SeasonMasterId.unsafeFromString("season-concurrent-second"),
              titleId,
              "Second concurrent season",
              1,
              now
            )).map(_.map(_.displayOrder)),
          )
      for
        _ <- seedTitle
        locked <- Deferred[IO, (Int, Int)]
        release <- Deferred[IO, Unit]
        first <- holdDisplayOrderAllocation(lockKey, firstInsert, locked, release).start
        observed <- locked.get
        (backend, firstOrder) = observed
        second <- createSecond.start
        result <-
        (awaitBackendBlockedBy(backend) *> release.complete(()) *>
          first.joinWithNever *> second.joinWithNever).guarantee(release.complete(()).void)
      yield assertEquals(result, Right(firstOrder + 1))
    }
  }

  test("game titles update and delete unused rows"):
    val update = new UpdateGameTitle[IO](gameTitles)
    val delete = new DeleteGameTitle[IO](gameTitles)
    for
      _ <- seedTitle
      updated <- update.run(UpdateGameTitleCommand(titleId, "更新済み", "momotetsu_2"))
      foundAfterUpdate <- gameTitles.find(titleId)
      deleted <- delete.run(titleId)
      foundAfterDelete <- gameTitles.find(titleId)
    yield
      assertEquals(updated.map(_.name), Right("更新済み"))
      assertEquals(foundAfterUpdate.map(_.layoutFamily), Some("momotetsu_2"))
      assertEquals(deleted, Right(()))
      assertEquals(foundAfterDelete, None)

  test("map and season masters update and delete unused rows"):
    val updateMap = new UpdateMapMaster[IO](mapMasters)
    val deleteMap = new DeleteMapMaster[IO](mapMasters)
    val updateSeason = new UpdateSeasonMaster[IO](seasonMasters)
    val deleteSeason = new DeleteSeasonMaster[IO](seasonMasters)
    for
      _ <- seedScopedMasters
      updatedMap <- updateMap.run(UpdateMapMasterCommand(mapId, "更新マップ"))
      updatedSeason <- updateSeason.run(UpdateSeasonMasterCommand(seasonId, "更新期間"))
      deletedMap <- deleteMap.run(mapId)
      deletedSeason <- deleteSeason.run(seasonId)
      maps <- mapMasters.list(Some(titleId))
      seasons <- seasonMasters.list(Some(titleId))
    yield
      assertEquals(updatedMap.map(_.name), Right("更新マップ"))
      assertEquals(updatedSeason.map(_.name), Right("更新期間"))
      assertEquals(deletedMap, Right(()))
      assertEquals(deletedSeason, Right(()))
      assertEquals(maps, Nil)
      assertEquals(seasons, Nil)

  test("display-only master mutations do not invalidate analysis input"):
    val updateTitle = new UpdateGameTitle[IO](gameTitles)
    val updateMap = new UpdateMapMaster[IO](mapMasters)
    val updateSeason = new UpdateSeasonMaster[IO](seasonMasters)
    for
      _ <- seedScopedMasters
      _ <- updateTitle.run(UpdateGameTitleCommand(titleId, "表示名更新", "momotetsu_2"))
      _ <- updateMap.run(UpdateMapMasterCommand(mapId, "表示マップ更新"))
      _ <- updateSeason.run(UpdateSeasonMasterCommand(seasonId, "表示期間更新"))
      state <- sql"""
        SELECT input_revision, pending_work
        FROM series_analysis_title_states
        WHERE game_title_id = $titleId
      """.query[(Long, Boolean)].unique.transact(transactor)
      intentCount <- sql"""
        SELECT COUNT(*)::int FROM series_analysis_job_requests
        WHERE game_title_id = $titleId
      """.query[Int].unique.transact(transactor)
    yield
      assertEquals(state, (0L, false))
      assertEquals(intentCount, 0)

  test("master updates report conflicts when unique names collide"):
    val otherTitleId = GameTitleId.unsafeFromString("title_other")
    val otherMapId = MapMasterId.unsafeFromString("map_other")
    val otherSeasonId = SeasonMasterId.unsafeFromString("season_other")
    val updateTitle = new UpdateGameTitle[IO](gameTitles)
    val updateMap = new UpdateMapMaster[IO](mapMasters)
    val updateSeason = new UpdateSeasonMaster[IO](seasonMasters)
    for
      _ <- seedScopedMasters
      _ <- gameTitles
        .createWithNextDisplayOrder(GameTitle(otherTitleId, "別タイトル", "world", 2, now))
      _ <- mapMasters
        .createWithNextDisplayOrder(MapMaster(otherMapId, titleId, "別マップ", 2, now))
      _ <- seasonMasters
        .createWithNextDisplayOrder(SeasonMaster(otherSeasonId, titleId, "別期間", 2, now))
      titleConflict <- updateTitle.run(UpdateGameTitleCommand(otherTitleId, "テストタイトル", "world"))
      mapConflict <- updateMap.run(UpdateMapMasterCommand(otherMapId, "テストマップ"))
      seasonConflict <- updateSeason.run(UpdateSeasonMasterCommand(otherSeasonId, "テスト期間"))
    yield
      assertEquals(
        titleConflict,
        Left(AppError.Conflict("game_title already exists: title_other or テストタイトル")),
      )
      assertEquals(
        mapConflict,
        Left(AppError.Conflict("map_master already exists: map_other or テストマップ")),
      )
      assertEquals(
        seasonConflict,
        Left(AppError.Conflict("season_master already exists: season_other or テスト期間")),
      )

  test("delete title reports conflict when scoped masters still reference it"):
    val delete = new DeleteGameTitle[IO](gameTitles)
    for
      _ <- seedScopedMasters
      result <- delete.run(titleId)
    yield assertEquals(result, Left(AppError.Conflict("game title is still referenced.")))

  test("an unused legacy master can be deleted even when its old label exceeds the read budget"):
    for
      _ <- seedScopedMasters
      _ <- sql"UPDATE map_masters SET name = repeat('x', 4096) WHERE id = $mapId"
        .update.run.transact(transactor)
      deleted <- new DeleteMapMaster[IO](mapMasters).run(mapId)
      remaining <- mapMasters.find(mapId)
    yield
      assertEquals(deleted, Right(()))
      assertEquals(remaining, None)

  test("discarded match drafts no longer block scoped master deletion"):
    val draftId = MatchDraftId.unsafeFromString("draft_master_delete")
    val deleteTitle = new DeleteGameTitle[IO](gameTitles)
    val deleteMap = new DeleteMapMaster[IO](mapMasters)
    val deleteSeason = new DeleteSeasonMaster[IO](seasonMasters)
    for
      _ <- seedScopedMasters
      _ <- sql"""
        INSERT INTO match_drafts (
          id, created_by_account_id, created_by_member_id, status,
          game_title_id, layout_family, season_master_id, map_master_id,
          created_at, updated_at
        ) VALUES (
          $draftId, 'account_ponta', 'member_ponta', 'needs_review',
          $titleId, 'world', $seasonId, $mapId,
          $now, $now
        )
      """.update.run.transact(transactor)
      blocked <- deleteMap.run(mapId)
      discarded <- sql"DELETE FROM match_drafts WHERE id = $draftId".update.run.transact(transactor)
      deletedMap <- deleteMap.run(mapId)
      deletedSeason <- deleteSeason.run(seasonId)
      deletedTitle <- deleteTitle.run(titleId)
    yield
      assertEquals(blocked, Left(AppError.Conflict("map master is still referenced.")))
      assertEquals(discarded, 1)
      assertEquals(deletedMap, Right(()))
      assertEquals(deletedSeason, Right(()))
      assertEquals(deletedTitle, Right(()))

  test("legacy cancelled drafts are cleaned up before scoped master deletion"):
    val deleteTitle = new DeleteGameTitle[IO](gameTitles)
    val deleteMap = new DeleteMapMaster[IO](mapMasters)
    val deleteSeason = new DeleteSeasonMaster[IO](seasonMasters)
    for
      _ <- seedScopedMasters
      _ <- sql"""
        INSERT INTO match_drafts (
          id, created_by_account_id, created_by_member_id, status,
          game_title_id, layout_family, season_master_id, map_master_id,
          created_at, updated_at
        ) VALUES (
          'draft_master_delete_legacy', 'account_ponta', 'member_ponta', 'cancelled',
          $titleId, 'world', $seasonId, $mapId,
          $now, $now
        )
      """.update.run.transact(transactor)
      _ <- ResultNotificationFixture.seed(
        "match_draft",
        "draft_master_delete_legacy",
        now
      ).transact(transactor)
      deletedMap <- deleteMap.run(mapId)
      deletedSeason <- deleteSeason.run(seasonId)
      deletedTitle <- deleteTitle.run(titleId)
      legacyExists <- sql"""
        SELECT EXISTS(SELECT 1 FROM match_drafts WHERE id = 'draft_master_delete_legacy')
      """.query[Boolean].unique.transact(transactor)
      notification <- ResultNotificationFixture.state(transactor)
    yield
      assertEquals(notification, ResultNotificationFixture.cancelled("draft_unavailable"))
      assertEquals(deletedMap, Right(()))
      assertEquals(deletedSeason, Right(()))
      assertEquals(deletedTitle, Right(()))
      assertEquals(legacyExists, false)

  test("master row writes report NotFound when the target row disappeared"):
    val missingTitle =
      GameTitle(GameTitleId.unsafeFromString("title_missing"), "missing", "world", 1, now)
    val missingMap =
      MapMaster(MapMasterId.unsafeFromString("map_missing"), titleId, "missing", 1, now)
    val missingSeason =
      SeasonMaster(SeasonMasterId.unsafeFromString("season_missing"), titleId, "missing", 1, now)
    val missingAlias = MemberAlias(
      id = MemberAliasId.unsafeFromString("alias-missing"),
      memberId = MemberId.unsafeFromString("member_ponta"),
      alias = "missing",
      createdAt = now,
    )
    for
      updateTitle <- gameTitles.update(missingTitle)
      deleteTitle <- gameTitles.delete(missingTitle.id)
      updateMap <- mapMasters.update(missingMap)
      deleteMap <- mapMasters.delete(missingMap.id)
      updateSeason <- seasonMasters.update(missingSeason)
      deleteSeason <- seasonMasters.delete(missingSeason.id)
      updateAlias <- memberAliases.update(missingAlias)
      deleteAlias <- memberAliases.delete(missingAlias.id)
    yield
      assertEquals(updateTitle, Left(AppError.NotFound("game title", missingTitle.id.value)))
      assertEquals(deleteTitle, Left(AppError.NotFound("game title", missingTitle.id.value)))
      assertEquals(updateMap, Left(AppError.NotFound("map master", missingMap.id.value)))
      assertEquals(deleteMap, Left(AppError.NotFound("map master", missingMap.id.value)))
      assertEquals(updateSeason, Left(AppError.NotFound("season master", missingSeason.id.value)))
      assertEquals(deleteSeason, Left(AppError.NotFound("season master", missingSeason.id.value)))
      assertEquals(updateAlias, Left(AppError.NotFound("member alias", missingAlias.id.value)))
      assertEquals(deleteAlias, Left(AppError.NotFound("member alias", missingAlias.id.value)))

  test("member aliases create, list, update, reject duplicates, and delete"):
    val create = new CreateMemberAlias[IO](
      memberAliases,
      members,
      IO.pure(now),
      IO.pure(MemberAliasId.unsafeFromString("alias-ponta")),
    )
    val createDuplicateId = new CreateMemberAlias[IO](
      memberAliases,
      members,
      IO.pure(now),
      IO.pure(MemberAliasId.unsafeFromString("alias-otaka")),
    )
    val update = new UpdateMemberAlias[IO](memberAliases, members)
    val delete = new DeleteMemberAlias[IO](memberAliases)
    for
      created <- create
        .run(CreateMemberAliasCommand(MemberId.unsafeFromString("member_ponta"), "  ポン太社長  "))
      duplicate <- createDuplicateId
        .run(CreateMemberAliasCommand(MemberId.unsafeFromString("member_otaka"), "ポン太社長"))
      duplicateDirect <- memberAliases.create(MemberAlias(
        id = MemberAliasId.unsafeFromString("alias-otaka"),
        memberId = MemberId.unsafeFromString("member_otaka"),
        alias = "ポン太社長",
        createdAt = now,
      ))
      list <- memberAliases.list(Some(MemberId.unsafeFromString("member_ponta")))
      updated <- update.run(UpdateMemberAliasCommand(
        MemberAliasId.unsafeFromString("alias-ponta"),
        MemberId.unsafeFromString("member_otaka"),
        "おたか社長",
      ))
      found <- memberAliases.find(MemberAliasId.unsafeFromString("alias-ponta"))
      deleted <- delete.run(MemberAliasId.unsafeFromString("alias-ponta"))
      afterDelete <- memberAliases.find(MemberAliasId.unsafeFromString("alias-ponta"))
    yield
      assertEquals(created.map(_.alias), Right("ポン太社長"))
      assertEquals(duplicate, Left(AppError.Conflict("member alias already exists: ポン太社長")))
      assertEquals(
        duplicateDirect,
        Left(AppError.Conflict("member alias already exists: ポン太社長")),
      )
      assertEquals(list.map(_.id.value), List("alias-ponta"))
      assertEquals(updated.map(_.memberId), Right(MemberId.unsafeFromString("member_otaka")))
      assertEquals(found.map(_.alias), Some("おたか社長"))
      assertEquals(deleted, Right(()))
      assertEquals(afterDelete, None)

  test("member alias repository update rejects aliases used by another member"):
    for
      _ <- memberAliases.create(MemberAlias(
        id = MemberAliasId.unsafeFromString("alias-ponta"),
        memberId = MemberId.unsafeFromString("member_ponta"),
        alias = "ポン太社長",
        createdAt = now,
      ))
      _ <- memberAliases.create(MemberAlias(
        id = MemberAliasId.unsafeFromString("alias-otaka"),
        memberId = MemberId.unsafeFromString("member_otaka"),
        alias = "おたか社長",
        createdAt = now,
      ))
      duplicate <- memberAliases.update(MemberAlias(
        id = MemberAliasId.unsafeFromString("alias-otaka"),
        memberId = MemberId.unsafeFromString("member_otaka"),
        alias = "ポン太社長",
        createdAt = now,
      ))
    yield assertEquals(
      duplicate,
      Left(AppError.Conflict("member alias already exists: ポン太社長")),
    )

  private def holdDisplayOrderAllocation(
      lockKey: String,
      insertSql: String,
      locked: Deferred[IO, (Int, Int)],
      release: Deferred[IO, Unit],
  ): IO[Unit] =
    Resource.fromAutoCloseable(IO.blocking(dataSource.getConnection)).use { connection =>
      val insert = IO.blocking {
        connection.setAutoCommit(false)
        val lock = connection.prepareStatement(
          "SELECT pg_advisory_xact_lock(hashtext(?)::bigint), pg_backend_pid()"
        )
        val backend = try
          lock.setString(1, lockKey)
          val rows = lock.executeQuery()
          try
            if !rows.next() then fail("advisory lock did not return a backend")
            rows.getInt(2)
          finally rows.close()
        finally lock.close()
        val statement = connection.createStatement()
        val order = try
          val rows = statement.executeQuery(insertSql)
          try
            if !rows.next() then fail("concurrent creator did not insert a master")
            rows.getInt(1)
          finally rows.close()
        finally statement.close()
        (backend, order)
      }
      (insert.flatMap(locked.complete) *> release.get *> IO.blocking(connection.commit()))
        .onError(_ => IO.blocking(connection.rollback()))
    }

end PostgresMasterRepositoriesSpec
