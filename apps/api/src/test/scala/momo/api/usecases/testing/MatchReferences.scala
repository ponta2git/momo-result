package momo.api.usecases.testing

import java.time.Instant

import cats.effect.IO

import momo.api.adapters.inmemory.{
  InMemoryGameTitlesRepository,
  InMemoryHeldEventsRepository,
  InMemoryMapMastersRepository,
  InMemorySeasonMastersRepository
}
import momo.api.domain.ids.*
import momo.api.domain.{GameTitle, MapMaster, SeasonMaster}
import momo.api.testing.AppErrorAssertions.assertRight
import momo.api.testing.MatchFixtures
import momo.api.usecases.matchdrafts.MatchDraftInput

private[usecases] final case class MatchReferences(
    heldEvents: InMemoryHeldEventsRepository[IO],
    gameTitles: InMemoryGameTitlesRepository[IO],
    mapMasters: InMemoryMapMastersRepository[IO],
    seasonMasters: InMemorySeasonMastersRepository[IO],
)

private[usecases] object MatchReferences:
  val createdAt: Instant = Instant.parse("2026-05-08T10:00:00Z")
  val heldEventId = HeldEventId.unsafeFromString("held-match")
  val titleId = GameTitleId.unsafeFromString("title_world")
  val mapId = MapMasterId.unsafeFromString("map_east")
  val seasonId = SeasonMasterId.unsafeFromString("season_spring")
  val otherTitleId = GameTitleId.unsafeFromString("title_japan")
  val otherMapId = MapMasterId.unsafeFromString("map_west")
  val otherSeasonId = SeasonMasterId.unsafeFromString("season_winter")

  val blankDraft = MatchDraftInput(
    heldEventId = None,
    matchNoInEvent = None,
    gameTitleId = None,
    layoutFamily = None,
    seasonMasterId = None,
    ownerMemberId = None,
    mapMasterId = None,
    playedAt = None,
    status = None,
  )

  def empty: IO[MatchReferences] =
    for
      heldEvents <- InMemoryHeldEventsRepository.create[IO]
      gameTitles <- InMemoryGameTitlesRepository.create[IO]
      mapMasters <- InMemoryMapMastersRepository.create[IO]
      seasonMasters <- InMemorySeasonMastersRepository.create[IO]
    yield MatchReferences(heldEvents, gameTitles, mapMasters, seasonMasters)

  // Independently valid titles let the tests change a single reference without triggering a 404.
  def seeded: IO[MatchReferences] =
    for
      refs <- empty
      _ <- MatchFixtures.seedWorldPrereqs(
        refs.heldEvents,
        refs.gameTitles,
        refs.mapMasters,
        refs.seasonMasters,
        heldEventId,
        titleId,
        mapId,
        seasonId,
        createdAt,
      )
      _ <- refs.gameTitles
        .createWithNextDisplayOrder(GameTitle(otherTitleId, "Japan", "reiwa", 2, createdAt))
        .map(assertRight)
      _ <- refs.mapMasters
        .createWithNextDisplayOrder(MapMaster(otherMapId, otherTitleId, "West", 1, createdAt))
        .map(assertRight)
      _ <- refs.seasonMasters
        .createWithNextDisplayOrder(SeasonMaster(
          otherSeasonId,
          otherTitleId,
          "Winter",
          1,
          createdAt
        ))
        .map(assertRight)
    yield refs
