package momo.api.adapters.postgres

import cats.effect.Async
import cats.effect.std.Semaphore
import cats.syntax.all.*
import org.typelevel.doobie.Transactor

import momo.api.config.SeriesAnalysisReadConfig

private[api] object PostgresSeriesAnalysisRepositories:
  type Readers[F[_]] = (
      analysis: PostgresSeriesAnalysisRepository[F],
      radar: PostgresSeriesPlayerRadarRepository[F],
  )

  def create[F[_]: Async](
      transactor: Transactor[F],
      config: SeriesAnalysisReadConfig
  ): F[Readers[F]] =
    create(transactor, config, PostgresIdentities.Legacy)

  /** Both readers materialize documents against the same process-wide memory budget. */
  def create[F[_]: Async](
      transactor: Transactor[F],
      config: SeriesAnalysisReadConfig,
      identities: PostgresIdentities,
  ): F[Readers[F]] =
    for
      _ <- Async[F].delay {
        SeriesAnalysisPayloadValidator.ensureReady()
        SeriesPlayerRadarPayloadValidator.ensureReady()
      }
      permits <- Semaphore[F](config.decodeConcurrency.toLong)
    yield (
      analysis = new PostgresSeriesAnalysisRepository(transactor, config, permits, identities),
      radar = new PostgresSeriesPlayerRadarRepository(transactor, config, permits, identities),
    )
