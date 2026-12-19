package momo.api.http

import java.time.Instant

import cats.syntax.all.*
import io.circe.Json
import org.http4s.Status
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.implicits.*

import momo.api.MomoCatsEffectSuite
import momo.api.endpoints.{
  DeleteMasterResponse,
  GameTitleListResponse,
  GameTitleResponse,
  IncidentMasterListResponse,
  IncidentMasterResponse,
  MapMasterListResponse,
  MapMasterResponse,
  MemberAliasListResponse,
  MemberAliasResponse,
  SeasonMasterListResponse,
  SeasonMasterResponse
}
import momo.api.http.HttpAssertions.{assertProblem, expectOk}
import momo.api.http.HttpRequestBodies.Master

final class MasterEndpointsSpec extends MomoCatsEffectSuite with HttpAppTestFixtures:

  private val app = ResourceFunFixture(httpAppResource("momo-api-master"))

  private val titles = uri"/api/game-titles"
  private val maps = uri"/api/map-masters"
  private val seasons = uri"/api/season-masters"

  app.test("GET /api/incident-masters returns 6 fixed incidents") { http =>
    http.expectOk[IncidentMasterListResponse](readGet(uri"/api/incident-masters")).map { body =>
      assertEquals(
        body.items,
        List(
          IncidentMasterResponse("incident_destination", "destination", "目的地", 1),
          IncidentMasterResponse("incident_plus_station", "plus_station", "プラス駅", 2),
          IncidentMasterResponse("incident_minus_station", "minus_station", "マイナス駅", 3),
          IncidentMasterResponse("incident_card_station", "card_station", "カード駅", 4),
          IncidentMasterResponse("incident_card_shop", "card_shop", "カード売り場", 5),
          IncidentMasterResponse("incident_suri_no_ginji", "suri_no_ginji", "スリの銀次", 6),
        ),
      )
    }
  }

  app.test("an unused game title keeps its identity when renamed and disappears on deletion") {
    http =>
      val path = titles / "title_world"
      val rename = Json.obj(
        "name" -> Json.fromString("桃太郎電鉄ワールドDX"),
        "layoutFamily" -> Json.fromString("world")
      )
      for
        created <- http.expectOk[GameTitleResponse](writePost(titles, Master.gameTitleWorld))
        _ = assertEquals(
          created,
          GameTitleResponse(
            "title_world",
            "桃太郎電鉄ワールド",
            "world",
            1,
            Instant.parse(created.createdAt).toString
          )
        )
        listed <- http.expectOk[GameTitleListResponse](readGet(titles))
        _ = assertEquals(listed.items, List(created))
        updated <- http.expectOk[GameTitleResponse](writePatch(path, rename))
        _ = assertEquals(updated, created.copy(name = "桃太郎電鉄ワールドDX"))
        afterRename <- http.expectOk[GameTitleListResponse](readGet(titles))
        _ = assertEquals(afterRename.items, List(updated))
        deleted <- http.expectOk[DeleteMasterResponse](writeDelete(path))
        afterDelete <- http.expectOk[GameTitleListResponse](readGet(titles))
      yield
        assertEquals(deleted, DeleteMasterResponse(created.id, true))
        assertEquals(afterDelete.items, Nil)
  }

  app.test("POST /api/game-titles rejects invalid id") { http =>
    val req = writePost(
      uri"/api/game-titles",
      Master.createGameTitle("Title-World", "x", "world"),
    )
    http.run(req).flatMap(r => assertProblem(r, Status.UnprocessableContent, "VALIDATION_FAILED"))
  }

  app.test("UUID master creation replays the same identities and preserves legacy references") {
    http =>
      val titleId = "46ae0b20-1929-4c42-b601-5989f110ac19"
      val mapId = "780bfcf9-7e18-4ac1-bb80-e81b5f77478e"
      val seasonId = "4c35a86d-01cc-49dd-a70f-4590133e85fd"
      val title =
        writePost(titles, Master.createGameTitle(titleId, "名前と独立した作品", "world"), Some(titleId))
      val map =
        writePost(maps, Master.createMapMasterForTitle(mapId, titleId, "新しいマップ"), Some(mapId))
      val season =
        writePost(seasons, Master.createSeasonMaster(seasonId, "新しいシーズン"), Some(seasonId))
      for
        _ <- http.expectOk[GameTitleResponse](writePost(titles, Master.gameTitleWorld))
        created <- http.expectOk[GameTitleResponse](title)
        replayed <- http.expectOk[GameTitleResponse](title)
        createdMap <- http.expectOk[MapMasterResponse](map)
        replayedMap <- http.expectOk[MapMasterResponse](map)
        createdSeason <- http.expectOk[SeasonMasterResponse](season)
        replayedSeason <- http.expectOk[SeasonMasterResponse](season)
        listed <- http.expectOk[GameTitleListResponse](readGet(titles))
      yield
        assertEquals(created.id, titleId)
        assertEquals(replayed, created)
        assertEquals(createdMap.id, mapId)
        assertEquals(createdMap.gameTitleId, titleId)
        assertEquals(replayedMap, createdMap)
        assertEquals(createdSeason.id, seasonId)
        assertEquals(createdSeason.gameTitleId, "title_world")
        assertEquals(replayedSeason, createdSeason)
        assertEquals(listed.items.map(_.id), List("title_world", titleId))
  }

  app.test("non-admin title creation is forbidden and leaves the directory unchanged") { http =>
    for
      denied <- http.run(writePost(titles, Master.gameTitleWorld, accountId = "account_eu"))
      _ <- assertProblem(denied, Status.Forbidden, "FORBIDDEN")
      listed <- http.expectOk[GameTitleListResponse](readGet(titles))
    yield assertEquals(listed.items, Nil)
  }

  app.test("map and season display orders are independent within the same title") { http =>
    for
      _ <- http.expectOk[GameTitleResponse](writePost(titles, Master.gameTitleWorld))
      east <- http.expectOk[MapMasterResponse](writePost(
        maps,
        Master.createMapMaster("map_east", "東日本編")
      ))
      west <- http.expectOk[MapMasterResponse](writePost(
        maps,
        Master.createMapMaster("map_west", "西日本編")
      ))
      spring <- http.expectOk[SeasonMasterResponse](writePost(
        seasons,
        Master.createSeasonMaster("season_2024_spring", "2024春")
      ))
      listedMaps <- http.expectOk[MapMasterListResponse](readGet(maps.withQueryParam(
        "gameTitleId",
        "title_world"
      )))
      listedSeasons <- http.expectOk[SeasonMasterListResponse](readGet(seasons.withQueryParam(
        "gameTitleId",
        "title_world"
      )))
    yield
      assertEquals(
        east,
        MapMasterResponse(
          "map_east",
          "title_world",
          "東日本編",
          1,
          Instant.parse(east.createdAt).toString
        )
      )
      assertEquals(
        west,
        MapMasterResponse(
          "map_west",
          "title_world",
          "西日本編",
          2,
          Instant.parse(west.createdAt).toString
        )
      )
      assertEquals(
        spring,
        SeasonMasterResponse(
          "season_2024_spring",
          "title_world",
          "2024春",
          1,
          Instant.parse(spring.createdAt).toString
        )
      )
      assertEquals(listedMaps.items, List(east, west))
      assertEquals(listedSeasons.items, List(spring))
  }

  ResourceFunFixture(matchHttpAppResource("momo-api-referenced-masters"))
    .test("an active draft prevents master deletion without losing its references") { http =>
      val draft = HttpRequestBodies.Matches.matchDraftForMasters(
        gameTitleId = "title_world",
        layoutFamily = "world",
        seasonMasterId = "season_2024_spring",
        ownerMemberId = "member_ponta",
        mapMasterId = "map_east",
      )
      for
        _ <- http.expectOk[Json](writePost(uri"/api/match-drafts", draft))
        _ <-
          List(maps / "map_east", seasons / "season_2024_spring", titles / "title_world").traverse_ {
            path =>
              http.run(writeDelete(path)).flatMap(assertProblem(_, Status.Conflict, "CONFLICT"))
          }
        keptMaps <- http.expectOk[MapMasterListResponse](readGet(maps.withQueryParam(
          "gameTitleId",
          "title_world"
        )))
        keptSeasons <- http.expectOk[SeasonMasterListResponse](readGet(seasons.withQueryParam(
          "gameTitleId",
          "title_world"
        )))
        keptTitles <- http.expectOk[GameTitleListResponse](readGet(titles))
      yield
        assertEquals(keptMaps.items.map(_.id), List("map_east"))
        assertEquals(keptSeasons.items.map(_.id), List("season_2024_spring"))
        assertEquals(keptTitles.items.map(_.id), List("title_world"))
    }

  app.test("member alias CRUD persists both the player and the alias") { http =>
    val aliases = uri"/api/member-aliases"
    def body(member: String, alias: String) =
      Json.obj("memberId" -> Json.fromString(member), "alias" -> Json.fromString(alias))
    for
      created <-
        http.expectOk[MemberAliasResponse](writePost(aliases, body("member_akane_mami", "NO11社長")))
      _ = assertEquals((created.memberId, created.alias), ("member_akane_mami", "NO11社長"))
      listed <- http.expectOk[MemberAliasListResponse](readGet(aliases))
      _ = assertEquals(listed.items, List(created))
      path = aliases / created.id
      updated <-
        http.expectOk[MemberAliasResponse](writePatch(path, body("member_otaka", "オータカ社長")))
      _ = assertEquals(updated, created.copy(memberId = "member_otaka", alias = "オータカ社長"))
      afterUpdate <- http.expectOk[MemberAliasListResponse](readGet(aliases))
      _ = assertEquals(afterUpdate.items, List(updated))
      deleted <- http.expectOk[DeleteMasterResponse](writeDelete(path))
      empty <- http.expectOk[MemberAliasListResponse](readGet(aliases))
    yield
      assertEquals(deleted, DeleteMasterResponse(created.id, true))
      assertEquals(empty.items, Nil)
  }
