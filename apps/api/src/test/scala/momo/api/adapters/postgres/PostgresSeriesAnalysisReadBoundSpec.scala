package momo.api.adapters.postgres

import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.security.MessageDigest
import java.time.Instant

import cats.effect.std.{CountDownLatch, Semaphore}
import cats.effect.testkit.TestControl
import cats.effect.{Deferred, IO}
import cats.syntax.all.*
import io.circe.Json
import io.circe.parser.parse
import munit.CatsEffectSuite

import momo.api.config.SeriesAnalysisReadConfig
import momo.api.domain.ids.GameTitleId
import momo.api.domain.{
  SeriesAnalysisChunk,
  SeriesAnalysisChunkKind,
  SeriesAnalysisChunkRequest,
  SeriesAnalysisScope
}
import momo.api.errors.AppError
import momo.api.testing.JsonSchemaAssertions

final class PostgresSeriesAnalysisReadBoundSpec extends CatsEffectSuite with JsonSchemaAssertions:
  private val gameTitleId = GameTitleId.unsafeFromString("title-read-bound")
  private val scope = SeriesAnalysisScope.Overall
  private val request = SeriesAnalysisChunkRequest(
    SeriesAnalysisChunkKind.Aggregate,
    gameTitleId,
    "artifact-read-bound",
    scope,
  )

  test("timed out reads return a retryable error and release the decode permit"):
    TestControl.executeEmbed {
      val config = SeriesAnalysisReadConfig.defaults
      for
        semaphore <- Semaphore[IO](1)
        started <- IO.monotonic
        timedOut <- PostgresSeriesAnalysisRepository.boundedRead(semaphore, config)(
          IO.never[Either[AppError, SeriesAnalysisChunk]]
        )
        elapsed <- IO.monotonic.map(_ - started)
        available <- semaphore.available
      yield
        assertEquals(elapsed, config.readTimeout)
        assertEquals(timedOut, Left(AppError.AnalysisReadBusy(config.busyRetryAfterSeconds)))
        assertEquals(available, 1L)
    }

  test("cancelling an admitted read releases its permit for the next request"):
    for
      semaphore <- Semaphore[IO](1)
      started <- Deferred[IO, Unit]
      read = PostgresSeriesAnalysisRepository.boundedRead(
        semaphore,
        SeriesAnalysisReadConfig.defaults
      )(started.complete(()).void *>
        IO.never[Either[AppError, SeriesAnalysisChunk]])
      _ <- read.background.use(_ => started.get)
      available <- semaphore.available
    yield assertEquals(available, 1L)

  test("admitted reads render the bounded aggregate while an extra read is refused"):
    for
      fixture <- IO.blocking(exactBoundedFixture())
      (payload, config, nestingDepth) = fixture
      permits <- Semaphore[IO](config.decodeConcurrency.toLong)
      admitted <- CountDownLatch[IO](config.decodeConcurrency)
      resume <- Deferred[IO, Unit]
      read = PostgresSeriesAnalysisRepository.boundedRead(permits, config) {
        admitted.release *> resume.get *> IO.blocking {
          val privatePayload = payload.clone()
          PostgresSeriesAnalysisChunkCodec
            .decode(stored(privatePayload, nestingDepth), request, config, None)
            .flatMap(decoded =>
              PostgresSeriesAnalysisChunkCodec.hydrateAndRender(
                decoded,
                Map.empty,
                Some("総合"),
                config,
                Map.empty,
              )
            )
        }
      }
      results <- List.fill(config.decodeConcurrency)(read).parSequence.background.use { completed =>
        for
          _ <- admitted.await
          extra <- PostgresSeriesAnalysisRepository.boundedRead(permits, config)(
            IO.raiseError[Either[AppError, SeriesAnalysisChunk]](
              new AssertionError("an unadmitted read started")
            )
          )
          _ = assertEquals(extra, Left(AppError.AnalysisReadBusy(config.busyRetryAfterSeconds)))
          _ <- resume.complete(())
          chunks <- completed.flatMap(_.embedNever)
        yield chunks
      }
    yield
      assertEquals(results.size, config.decodeConcurrency)
      assertEquals(payload.length.toLong, config.maxEncodedBytes)
      results.foreach {
        case Right(chunk) => assertEquals(chunk.payload.length.toLong, config.maxResponseBytes)
        case Left(error) => fail(s"admitted aggregate read failed: $error")
      }

  private def exactBoundedFixture(): (Array[Byte], SeriesAnalysisReadConfig, Int) =
    val payload = Files.readAllBytes(
      repositoryFile("docs/schemas/fixtures/series-analysis/aggregate-payload-v7.json")
    )
    val parsed = parse(new String(payload, StandardCharsets.UTF_8))
      .fold(error => fail(s"invalid owner aggregate fixture: $error"), identity)
    val nestingDepth = jsonDepth(parsed)
    val defaults = SeriesAnalysisReadConfig.defaults
    val decoded = PostgresSeriesAnalysisChunkCodec
      .decode(stored(payload, nestingDepth), request, defaults, None)
      .fold(error => fail(s"invalid owner aggregate fixture: $error"), identity)
    val rendered = PostgresSeriesAnalysisChunkCodec
      .hydrateAndRender(
        decoded,
        Map.empty,
        Some("総合"),
        defaults.copy(maxResponseBytes = Long.MaxValue),
        Map.empty,
      )
      .fold(error => fail(s"owner aggregate hydration failed: $error"), identity)
    val exactConfig = defaults.copy(
      maxEncodedBytes = payload.length.toLong,
      maxDecodedBytes = payload.length.toLong,
      maxResponseBytes = rendered.payload.length.toLong,
      maxJsonNodes = decoded.nodeCount,
    )
    (payload, exactConfig, nestingDepth)

  private def jsonDepth(value: Json): Int = value.arrayOrObject(
    1,
    values => 1 + values.map(jsonDepth).maxOption.getOrElse(0),
    fields => 1 + fields.values.map(jsonDepth).maxOption.getOrElse(0),
  )

  private def stored(
      payload: Array[Byte],
      nestingDepth: Int,
  ): SeriesAnalysisStoredChunk = SeriesAnalysisStoredChunk(
    artifactId = request.artifactId,
    artifactGameTitleId = gameTitleId,
    inputRevision = 0,
    algorithmVersion = "series-analysis-v1",
    artifactSchemaVersion = 11,
    validationContractId = Some("series-analysis-artifact-v11-full-validation-v3"),
    publishedAt = Instant.parse("2026-08-09T00:00:00Z"),
    scopeKind = Some(scope.kind),
    payload = Some(payload),
    encodedBytes = Some(payload.length),
    decodedBytes = Some(payload.length),
    itemCount = Some(0),
    nestingDepth = Some(nestingDepth),
    checksum = Some(sha256(payload)),
  )

  private def sha256(bytes: Array[Byte]): String =
    val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
    s"sha256:${digest.map(value => f"${value & 0xff}%02x").mkString}"
end PostgresSeriesAnalysisReadBoundSpec
