package momo.api.adapters.postgres

import java.nio.charset.StandardCharsets

import cats.effect.std.{CountDownLatch, Semaphore}
import cats.effect.testkit.TestControl
import cats.effect.{Deferred, IO}
import cats.syntax.all.*
import munit.CatsEffectSuite

import momo.api.config.SeriesAnalysisReadConfig
import momo.api.domain.SeriesAnalysisChunk
import momo.api.errors.AppError

final class PostgresSeriesAnalysisReadBoundSpec extends CatsEffectSuite
    with SeriesAnalysisChunkFixtures:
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
    val payload = aggregateFixture.getBytes(StandardCharsets.UTF_8)
    val depth = nestingDepth(aggregateFixture)
    val defaults = SeriesAnalysisReadConfig.defaults
    val decoded = PostgresSeriesAnalysisChunkCodec
      .decode(stored(payload, depth), request, defaults, None)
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
    (payload, exactConfig, depth)
end PostgresSeriesAnalysisReadBoundSpec
