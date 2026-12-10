package momo.api.endpoints.codec

import io.circe.parser.decode
import munit.FunSuite

import momo.api.domain.SeriesPlayerRadarCommand as Command
import momo.api.domain.ids.GameTitleId
import momo.api.endpoints.{
  SeriesPlayerRadarAchievementCurveRequest,
  SeriesPlayerRadarManualAxisRequest,
  SeriesPlayerRadarManualInputRequest,
  SeriesPlayerRadarOperationRequest
}

final class SeriesPlayerRadarCodecSpec extends FunSuite:
  private val ids = List(
    "averageRank",
    "revenueP90",
    "revenueAverage",
    "totalAssetsP10",
    "totalAssetsMedian",
    "totalAssetsP90"
  )
  private val input = SeriesPlayerRadarManualInputRequest(ids.map { id =>
    SeriesPlayerRadarManualAxisRequest(
      id,
      if id == "averageRank" then (1 to 9).reverse.map(_ * 1.0).toList
      else (-4 to 4).map(_ * 1.0).toList
    )
  })
  private val request = SeriesPlayerRadarOperationRequest(
    "title",
    "manual",
    None,
    None,
    None,
    None,
    None,
    sourceBasisId = Some("source"),
    manualInput = Some(input)
  )

  test("wire fields select the matching command and unrelated fields are rejected"):
    val title = GameTitleId.unsafeFromString("title")
    val empty = request.copy(kind = "candidate", sourceBasisId = None, manualInput = None)
    val cases = List(
      empty -> Command.Candidate(title),
      empty.copy(kind = "preview", candidateId = Some("c")) -> Command.Preview(title, "c"),
      empty.copy(
        kind = "apply",
        candidateId = Some("c"),
        previewId = Some("p"),
        expectedCurrentBasisId = Some("b")
      ) -> Command.Apply(title, "c", "p", Some("b")),
      empty.copy(kind = "withdraw", candidateId = Some("c"), originOperationId = Some("o")) ->
        Command.Withdraw(title, "c", Some("o")),
      empty.copy(kind = "restore", expectedCurrentBasisId = Some("b")) ->
        Command.Restore(title, Some("b")),
      empty.copy(kind = "acknowledge", evidenceKey = Some("e")) -> Command.Acknowledge(title, "e"),
      empty.copy(kind = "retry", originOperationId = Some("o")) -> Command.Retry(title, "o"),
    )
    cases.foreach { (raw, expected) =>
      assertEquals(SeriesPlayerRadarCodec.command(raw), Right(expected))
      assert(SeriesPlayerRadarCodec.command(raw.copy(manualInput = Some(input))).isLeft)
    }
    assert(SeriesPlayerRadarCodec.command(request.copy(sourceBasisId = None)).isLeft)
    assert(SeriesPlayerRadarCodec.command(request.copy(evidenceKey = Some("e"))).isLeft)

  test(
    "manual boundaries accept finite decimals, negative money and zero while requiring every ordered axis"
  ):
    assert(SeriesPlayerRadarCodec.command(request).isRight)
    val invalid = List(
      input.copy(axes = input.axes.tail),
      input.copy(axes = input.axes.reverse),
      input.copy(axes = input.axes.updated(1, input.axes.head)),
      input.copy(axes = input.axes.updated(1, input.axes(1).copy(thresholds = List.fill(9)(0.0)))),
      input.copy(axes =
        input.axes.updated(1, input.axes(1).copy(thresholds = List.fill(9)(Double.NaN)))
      ),
      input.copy(axes =
        input.axes.updated(
          0,
          input.axes.head.copy(thresholds = (0 to 8).reverse.map(_ * 1.0).toList)
        )
      ),
    )
    invalid.foreach(value =>
      assert(SeriesPlayerRadarCodec.command(request.copy(manualInput = Some(value))).isLeft)
    )

  test("manual wire commands require explicit nullable concurrency fields"):
    val missing = """{"gameTitleId":"title","kind":"manual"}"""
    val explicit =
      """{"gameTitleId":"title","kind":"manual","expectedCurrentBasisId":null,"expectedCandidateId":null}"""
    assert(decode[SeriesPlayerRadarOperationRequest](missing).isLeft)
    assert(decode[SeriesPlayerRadarOperationRequest](explicit).isRight)

  test("achievement points preserve nine submitted boundaries and reject invalid curves"):
    val custom = List(0.0, 10.0, 20.0, 30.0, 50.0, 75.0, 100.0, 150.0, 300.0)
    def withCurve(values: List[Double]) = request.copy(manualInput =
      Some(input.copy(
        achievementCurve = Some(SeriesPlayerRadarAchievementCurveRequest(values))
      ))
    )
    assertEquals(
      SeriesPlayerRadarCodec.command(withCurve(custom))
        .toOption.collect { case c: Command.Manual => c.manualInput }.flatMap(
          _.achievementCurve
        ).map(_.pointThresholds),
      Some(custom)
    )
    List(
      custom.tail,
      custom :+ 400.0,
      custom.updated(0, -1.0),
      custom.updated(8, 102401.0),
      custom.updated(2, 10.0),
      custom.reverse,
      custom.updated(2, Double.NaN),
      custom.updated(8, Double.PositiveInfinity),
    ).foreach(values => assert(SeriesPlayerRadarCodec.command(withCurve(values)).isLeft))

  test("new achievement curve edits reject legacy percentages and mixed-unit payloads"):
    val points = "[5,10,20,30,50,75,100,150,200]"
    assert(
      decode[SeriesPlayerRadarAchievementCurveRequest](s"""{"pointThresholds":$points}""").isRight
    )
    assert(
      decode[SeriesPlayerRadarAchievementCurveRequest]("""{"thresholds":[0,10,25,50,80]}""").isLeft
    )
    assert(decode[SeriesPlayerRadarAchievementCurveRequest](
      s"""{"pointThresholds":$points,"thresholds":[0,10,25,50,80]}"""
    ).isLeft)
    assert(decode[SeriesPlayerRadarAchievementCurveRequest](
      """{"unavailableReason":"no_target"}"""
    ).isLeft)

  test("withdraw optionally carries a creation operation while still requiring its candidate"):
    val guarded = request.copy(
      kind = "withdraw",
      candidateId = Some("candidate"),
      originOperationId = Some("manual-creation"),
      sourceBasisId = None,
      manualInput = None
    )
    assertEquals(
      SeriesPlayerRadarCodec.command(guarded).toOption.collect { case c: Command.Withdraw =>
        c.originOperationId
      },
      Some(Some("manual-creation"))
    )
    assert(SeriesPlayerRadarCodec.command(guarded.copy(candidateId = None)).isLeft)
    assert(SeriesPlayerRadarCodec.command(guarded.copy(originOperationId = None)).isRight)
