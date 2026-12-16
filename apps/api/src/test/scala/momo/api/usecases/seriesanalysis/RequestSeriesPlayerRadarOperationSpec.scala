package momo.api.usecases.seriesanalysis

import cats.effect.{IO, Ref}
import cats.syntax.all.*

import momo.api.MomoCatsEffectSuite
import momo.api.domain.*
import momo.api.domain.SeriesPlayerRadarCommand as Command
import momo.api.domain.ids.{AccountId, GameTitleId}
import momo.api.errors.AppError
import momo.api.repositories.SeriesPlayerRadarRepository
import momo.api.testing.AppErrorAssertions.assertRight
import momo.api.util.Sha256

final class RequestSeriesPlayerRadarOperationSpec extends MomoCatsEffectSuite:
  private val title = GameTitleId.unsafeFromString("title")
  private val owner = AccountId.unsafeFromString("owner")
  private val axes = List(
    "averageRank",
    "revenueP90",
    "revenueAverage",
    "totalAssetsP10",
    "totalAssetsMedian",
    "totalAssetsP90"
  ).map { id =>
    SeriesPlayerRadarManualAxis(
      id,
      if id == "averageRank" then (1 to 9).reverse.map(_.toDouble).toList
      else (-4 to 4).map(value => if value == 0 then -0.0 else value.toDouble).toList
    )
  }
  private val command: Command.Manual = Command.Manual(
    title,
    "source",
    assertRight(SeriesPlayerRadarManualInput.from(axes, None))
  )
  private val response = Left(AppError.NotFound("operation", "fixture"))

  private class Repository(calls: Ref[IO, List[(SeriesPlayerRadarCommand, String, String)]])
      extends SeriesPlayerRadarRepository[IO]:
    def radarState(id: GameTitleId): IO[Either[AppError, SeriesPlayerRadarDocument]] =
      IO.pure(response)
    def radarHistory(request: SeriesPlayerRadarHistoryRequest)
        : IO[Either[AppError, SeriesPlayerRadarDocument]] = IO.pure(response)
    def radarRevision(id: String): IO[Either[AppError, SeriesPlayerRadarDocument]] =
      IO.pure(response)
    def radarPreview(request: SeriesPlayerRadarPreviewRequest)
        : IO[Either[AppError, SeriesPlayerRadarDocument]] = IO.pure(response)
    def radarOperation(
        id: GameTitleId,
        operation: String
    ): IO[Either[AppError, SeriesPlayerRadarOperation]] = IO.pure(response)
    def requestRadarOperation(
        value: SeriesPlayerRadarCommand,
        by: AccountId,
        key: String,
        fingerprint: String
    )
        : IO[Either[AppError, SeriesPlayerRadarOperation]] =
      calls.update(_ :+ ((value, key, fingerprint))).as(response)

  test("invalid manual boundaries cannot form the input to an operation") {
    assertEquals(
      SeriesPlayerRadarManualInput.from(axes.reverse, None).left.toOption.map(_.code),
      Some("VALIDATION_FAILED")
    )
  }

  test("operation fingerprints retain the positional encoding of saved requests") {
    val fixtures = List(
      Command.Candidate(title) -> "5:title|9:candidate|-|-|-|-|-",
      Command.Preview(title, "c") -> "5:title|7:preview|1:c|-|-|-|-",
      Command.Apply(title, "c", "p", Some("b")) -> "5:title|5:apply|1:c|1:p|1:b|-|-",
      Command.Withdraw(title, "c", Some("o")) -> "5:title|8:withdraw|1:c|-|-|1:o|-",
      Command.Restore(title, Some("b")) -> "5:title|7:restore|-|-|1:b|-|-",
      Command.Acknowledge(title, "e") -> "5:title|11:acknowledge|-|-|-|-|1:e",
      Command.Retry(title, "o") -> "5:title|5:retry|-|-|-|1:o|-",
    )
    for
      calls <- Ref.of[IO, List[(SeriesPlayerRadarCommand, String, String)]](Nil)
      service = RequestSeriesPlayerRadarOperation[IO](new Repository(calls))
      _ <- fixtures.traverse_((input, _) => service.run(input, owner, "key"))
      recorded <- calls.get
    yield assertEquals(recorded.map(_._3), fixtures.map((_, encoding) => Sha256.hexUtf8(encoding)))
  }

  test("manual request fingerprints preserve persisted encoding and canonicalize negative zero") {
    for
      calls <- Ref.of[IO, List[(SeriesPlayerRadarCommand, String, String)]](Nil)
      service = RequestSeriesPlayerRadarOperation[IO](new Repository(calls))
      _ <- service.run(command, owner, "key")
      normalizedAxes = axes.map(axis =>
        axis.copy(thresholds = axis.thresholds.map(value => if value == 0 then 0.0 else value))
      )
      normalized =
        command.copy(manualInput =
          assertRight(SeriesPlayerRadarManualInput.from(normalizedAxes, None))
        )
      _ <- service.run(normalized, owner, "key")
      curve = SeriesPlayerRadarAchievementCurve((0 to 8).map(_.toDouble).toList)
      edited = command.copy(
        sourceCandidateId = Some("candidate"),
        expectedCandidateId = Some("expected"),
        expectedCurrentBasisId = Some("current"),
        manualInput = assertRight(SeriesPlayerRadarManualInput.from(axes, Some(curve)))
      )
      _ <- service.run(edited, owner, "key")
      recorded <- calls.get
    yield
      assertEquals(recorded.size, 3)
      assertEquals(recorded.head, recorded(1))
      assertEquals(
        recorded.last._3,
        "f94c10b5f71397ae1d91272cf3948d1172c00912f58a473f9677ecb3242f7c0d"
      )
      assertEquals(
        recorded.head._2,
        "2c70e12b7a0646f92279f427c7b38e7334d8e5389cff167a1dc30e73f826b683"
      )
      assertEquals(
        recorded.head._3,
        "0719d0df18bb166b05d15f73220590ffaa97f3c91ff59bbc95e561f5bf432bf8"
      )
      assertEquals(
        java.lang.Double.doubleToRawLongBits(
          command.manualInput.axes(1).thresholds(4)
        ),
        0L
      )
  }
