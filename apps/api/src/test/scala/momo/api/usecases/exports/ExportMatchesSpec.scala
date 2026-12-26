package momo.api.usecases.exports

import java.time.Instant

import cats.effect.IO

import momo.api.MomoCatsEffectSuite
import momo.api.domain.ids.{HeldEventId, MatchId, SeasonMasterId}
import momo.api.domain.{IncidentCounts, MatchExportFormat, MatchExportRow, MatchExportScope}
import momo.api.repositories.MatchExportsRepository
import momo.api.repositories.MatchExportsRepository.Selection
import momo.api.testing.AppErrorAssertions.{assertAppError, assertRight}

final class ExportMatchesSpec extends MomoCatsEffectSuite:
  private val limits = ExportMatches.Limits(maxRows = 4, maxBytes = 4096L)
  private val firstPlayer = MatchExportRow(
    seasonName = "Spring",
    seasonNo = 2,
    ownerName = "ponta",
    mapName = "East",
    playedAt = Instant.parse("2026-05-06T20:00:00Z"),
    gameTitleMatchNo = 4,
    playOrder = 1,
    playerName = "ponta",
    rank = 1,
    totalAssetsManYen = 100,
    revenueManYen = 50,
    incidents = IncidentCounts.unsafeFromInts(0, 0, 0, 0, 0, 0),
  )
  private val matchRows = List(
    firstPlayer,
    firstPlayer.copy(playOrder = 2, playerName = "akane-mami", rank = 2),
    firstPlayer.copy(playOrder = 3, playerName = "otaka", rank = 3),
    firstPlayer.copy(playOrder = 4, playerName = "eu", rank = 4),
  )

  test("returns not found for an unknown match scope"):
    val id = MatchId.unsafeFromString("missing")
    val usecase = withProjection(Selection(matchId = Some(id), limit = 2), Nil, limits)
    usecase.run(MatchExportFormat.Csv, MatchExportScope.Match(id)).map { result =>
      assertAppError(result, "NOT_FOUND", "match was not found")
    }

  test("exports four projected rows with their season and title numbers in a scoped TSV"):
    val id = MatchId.unsafeFromString("match-1")
    val usecase = withProjection(Selection(matchId = Some(id), limit = 2), matchRows, limits)
    usecase.run(MatchExportFormat.Tsv, MatchExportScope.Match(id)).map { result =>
      val file = assertRight(result)
      assertEquals(file.fileName, "momo-results-match-match-1.tsv")
      assertEquals(file.contentType, "text/tab-separated-values; charset=utf-8")
      val dataLines = file.body.linesIterator.drop(1).toList
      assertEquals(
        dataLines.map(_.split("\t").lift(7)),
        List("ponta", "akane-mami", "otaka", "eu").map(Some(_)),
      )
      assertEquals(
        dataLines.head,
        "Spring\t2\tponta\tEast\t2026-05-07\t4\t1\tponta\t1\t100\t50\t0\t0\t0\t0\t0\t0",
      )
    }

  private def exportScopes =
    val season = SeasonMasterId.unsafeFromString("spring")
    val event = HeldEventId.unsafeFromString("opening")
    List(
      (
        MatchExportScope.Season(season),
        Selection(seasonMasterId = Some(season), limit = 2),
        "momo-results-season-spring.csv"
      ),
      (
        MatchExportScope.HeldEvent(event),
        Selection(heldEventId = Some(event), limit = 2),
        "momo-results-held-event-opening.csv"
      ),
    )

  exportScopes.foreach { (scope, selection, filename) =>
    test(s"selects $scope and names the export for that scope"):
      withProjection(selection, matchRows, limits).run(MatchExportFormat.Csv, scope).map { result =>
        val file = assertRight(result)
        assertEquals(file.fileName, filename)
        assertEquals(file.body.linesIterator.drop(1).size, 4)
      }
  }

  test("rejects an export when rendered rows exceed the configured row limit"):
    val nextMatch = matchRows.map(_.copy(seasonNo = 3, gameTitleMatchNo = 5))
    val usecase =
      withProjection(Selection(limit = 2), matchRows ++ nextMatch, limits.copy(maxRows = 5))
    usecase.run(MatchExportFormat.Csv, MatchExportScope.All).map { result =>
      assertAppError(result, "PAYLOAD_TOO_LARGE", "exceeds the configured limit of 5 rows")
    }

  test("the largest supported row limit still requests a positive overflow sentinel"):
    val usecase = withProjection(
      Selection(limit = 536870912),
      matchRows,
      limits.copy(maxRows = Int.MaxValue)
    )
    usecase.run(MatchExportFormat.Csv, MatchExportScope.All).map { result =>
      assertEquals(assertRight(result).body.linesIterator.drop(1).size, 4)
    }

  test("rejects an export when rendered bytes exceed the configured byte limit"):
    val usecase = withProjection(Selection(limit = 2), matchRows, limits.copy(maxBytes = 10L))
    usecase.run(MatchExportFormat.Csv, MatchExportScope.All).map { result =>
      assertAppError(result, "PAYLOAD_TOO_LARGE", "configured limit of 10 bytes")
    }

  private def withProjection(
      expected: Selection,
      rows: List[MatchExportRow],
      exportLimits: ExportMatches.Limits,
  )(using munit.Location): ExportMatches[IO] =
    val repository: MatchExportsRepository[IO] = selection =>
      IO {
        assertEquals(selection, expected)
        rows
      }
    ExportMatches(repository, exportLimits)
