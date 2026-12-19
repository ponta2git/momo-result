package momo.api.usecases.masters

import cats.effect.IO

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.inmemory.InMemoryGameTitlesRepository
import momo.api.domain.constraints.TextLimits
import momo.api.domain.ids.{GameTitleId, MapMasterId, SeasonMasterId}
import momo.api.testing.AppErrorAssertions.{assertAppError, assertRight, assertValidationFailed}
import momo.api.usecases.testing.MatchReferences.*

final class CreateMasterSpec extends MomoCatsEffectSuite:
  private val now = IO.pure(createdAt)
  private val boundary = "🍑" * TextLimits.NameMaxCodePoints
  private val tooLong = boundary + "x"

  test("invalid layouts cannot create or overwrite a game title"):
    for
      titles <- InMemoryGameTitlesRepository.create[IO]
      create = CreateGameTitle[IO](titles, now)
      invalid <- create.run(CreateGameTitleCommand(otherTitleId, "Invalid", "auto"))
      original <- create.run(CreateGameTitleCommand(titleId, "World", "world")).map(assertRight)
      rejected <-
        UpdateGameTitle[IO](titles).run(UpdateGameTitleCommand(titleId, "Edit", "World DX"))
      saved <- titles.list
    yield
      assertValidationFailed(invalid, "layoutFamily")
      assertValidationFailed(rejected, "layoutFamily")
      assertEquals(saved, List(original))

  test("game title writes canonicalize known old-client layout spellings"):
    for
      titles <- InMemoryGameTitlesRepository.create[IO]
      created <- CreateGameTitle[IO](titles, now)
        .run(CreateGameTitleCommand(titleId, "Title", " MoMoTeTsU2\t")).map(assertRight)
      updated <- UpdateGameTitle[IO](titles)
        .run(UpdateGameTitleCommand(titleId, "Title", " MOMOTETSU_REIWA ")).map(assertRight)
      saved <- titles.find(titleId)
    yield
      assertEquals(created.layoutFamily, "momotetsu_2")
      assertEquals(updated.layoutFamily, "reiwa")
      assertEquals(saved, Some(updated))

  test("map creation requires an existing game title"):
    for
      refs <- empty
      result <- CreateMapMaster[IO](refs.gameTitles, refs.mapMasters, now)
        .run(CreateMapMasterCommand(mapId, GameTitleId.unsafeFromString("missing_title"), "East"))
      saved <- refs.mapMasters.list(None)
    yield
      assertAppError(result, "NOT_FOUND", "game_title was not found")
      assertEquals(saved, Nil)

  test("game title names accept the Unicode limit after trimming and reject one extra character"):
    for
      titles <- InMemoryGameTitlesRepository.create[IO]
      create = CreateGameTitle[IO](titles, now)
      original <-
        create.run(CreateGameTitleCommand(titleId, s" $boundary ", "world")).map(assertRight)
      rejected <- create.run(CreateGameTitleCommand(otherTitleId, tooLong, "world"))
      update <- UpdateGameTitle[IO](titles).run(UpdateGameTitleCommand(titleId, tooLong, "reiwa"))
      saved <- titles.list
    yield
      assertEquals(original.name, boundary)
      assertValidationFailed(rejected, "at most 256")
      assertValidationFailed(update, "at most 256")
      assertEquals(saved, List(original))

  test("overlong map names neither insert a row nor change an existing map"):
    for
      refs <- seeded
      before <- refs.mapMasters.list(None)
      rejected <- CreateMapMaster[IO](refs.gameTitles, refs.mapMasters, now)
        .run(CreateMapMasterCommand(MapMasterId.unsafeFromString("map_long"), titleId, tooLong))
      update <- UpdateMapMaster[IO](refs.mapMasters).run(UpdateMapMasterCommand(mapId, tooLong))
      saved <- refs.mapMasters.list(None)
    yield
      assertValidationFailed(rejected, "at most 256")
      assertValidationFailed(update, "at most 256")
      assertEquals(saved, before)

  test("overlong season names neither insert a row nor change an existing season"):
    for
      refs <- seeded
      before <- refs.seasonMasters.list(None)
      rejected <- CreateSeasonMaster[IO](refs.gameTitles, refs.seasonMasters, now)
        .run(CreateSeasonMasterCommand(
          SeasonMasterId.unsafeFromString("season_long"),
          titleId,
          tooLong
        ))
      update <-
        UpdateSeasonMaster[IO](refs.seasonMasters).run(UpdateSeasonMasterCommand(seasonId, tooLong))
      saved <- refs.seasonMasters.list(None)
    yield
      assertValidationFailed(rejected, "at most 256")
      assertValidationFailed(update, "at most 256")
      assertEquals(saved, before)
