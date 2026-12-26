package momo.api.usecases.exports

import java.nio.charset.StandardCharsets
import java.time.Instant

import munit.FunSuite

import momo.api.domain.{IncidentCounts, MatchExportFormat, MatchExportRow}

final class MatchExportRendererSpec extends FunSuite:
  private val header =
    "シーズン,シーズンNo.,オーナー,マップ,対戦日,対戦No.,プレー順,プレーヤー名,順位,総資産,収益,目的地,プラス駅,マイナス駅,カード駅,カード売り場,スリの銀次"

  private val row = MatchExportRow(
    seasonName = "春,大会",
    seasonNo = 2,
    ownerName = "ぽん\"た",
    mapName = "東日本編",
    playedAt = Instant.parse("2024-01-01T20:00:00Z"),
    gameTitleMatchNo = 7,
    playOrder = 1,
    playerName = "プレイヤー\nA",
    rank = 3,
    totalAssetsManYen = 12000,
    revenueManYen = -3000,
    incidents = IncidentCounts.unsafeFromInts(5, 2, 1, 3, 4, 0),
  )

  private def render(format: MatchExportFormat, rows: List[MatchExportRow])(using munit.Location)
      : MatchExportRenderer.Rendered =
    MatchExportRenderer.render(format, rows, Long.MaxValue)
      .getOrElse(fail("unbounded test rendering unexpectedly failed"))

  private def assertRow(format: MatchExportFormat, input: MatchExportRow, expected: String)(
      using munit.Location
  ): Unit =
    val columns = if format == MatchExportFormat.Csv then header else header.replace(',', '\t')
    assertEquals(render(format, List(input)).body, columns + "\r\n" + expected + "\r\n")

  test("CSV preserves column order, uses the Tokyo date and escapes RFC4180 fields"):
    assertRow(
      MatchExportFormat.Csv,
      row,
      "\"春,大会\",2,\"ぽん\"\"た\",東日本編,2024-01-02,7,1,\"プレイヤー\nA\",3,12000,-3000,5,2,1,3,4,0",
    )

  test("TSV escapes structural tabs, backslashes and newlines"):
    assertRow(
      MatchExportFormat.Tsv,
      row.copy(seasonName = "春\t大会", playerName = "A\\B\r\n🌸C"),
      "春\\t大会\t2\tぽん\"た\t東日本編\t2024-01-02\t7\t1\tA\\\\B\\n\\n🌸C\t3\t12000\t-3000\t5\t2\t1\t3\t4\t0",
    )

  test("CSV neutralizes formulas in text cells while keeping negative numbers numeric"):
    assertRow(
      MatchExportFormat.Csv,
      row.copy(
        seasonName = "=cmd",
        ownerName = " +SUM(A1:A2)",
        mapName = "@hidden",
        playerName = "-player"
      ),
      "'=cmd,2,' +SUM(A1:A2),'@hidden,2024-01-02,7,1,'-player,3,12000,-3000,5,2,1,3,4,0",
    )

  test("TSV neutralizes formulas before structural escaping"):
    assertRow(
      MatchExportFormat.Tsv,
      row.copy(seasonName = "\t=cmd", playerName = "@player"),
      "'\\t=cmd\t2\tぽん\"た\t東日本編\t2024-01-02\t7\t1\t'@player\t3\t12000\t-3000\t5\t2\t1\t3\t4\t0",
    )

  test("empty exports still include the header line"):
    assertEquals(render(MatchExportFormat.Csv, Nil).body, header + "\r\n")

  List(MatchExportFormat.Csv, MatchExportFormat.Tsv).foreach { format =>
    test(s"$format reports and enforces the exact UTF-8 byte limit, including the header"):
      val rows = List(row.copy(playerName = "春🌸\uD800"), row)
      val rendered = render(format, rows)
      val exactBytes = rendered.body.getBytes(StandardCharsets.UTF_8).length.toLong
      assertEquals(rendered.sizeBytes, exactBytes)
      assertEquals(MatchExportRenderer.render(format, rows, exactBytes), Some(rendered))
      assertEquals(MatchExportRenderer.render(format, rows, exactBytes - 1), None)
      assertEquals(MatchExportRenderer.render(format, Nil, 1), None)
  }
