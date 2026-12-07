package momo.api.adapters.postgres

import java.util.UUID

import cats.data.EitherT
import cats.effect.Async
import cats.effect.std.Semaphore
import cats.syntax.all.*
import doobie.*
import doobie.implicits.*
import io.circe.Json

import momo.api.config.SeriesAnalysisReadConfig
import momo.api.domain.*
import momo.api.domain.ids.{AccountId, GameTitleId}
import momo.api.errors.AppError
import momo.api.repositories.SeriesPlayerRadarRepository

final class PostgresSeriesPlayerRadarRepository[F[_]: Async] private (
    transactor: Transactor[F],
    config: SeriesAnalysisReadConfig,
    readPermits: Semaphore[F],
    identities: PostgresIdentities,
) extends SeriesPlayerRadarRepository[F]:
  private given PostgresIdentities = identities

  override def radarState(title: GameTitleId): F[Either[AppError, SeriesPlayerRadarDocument]] =
    readDocument(PostgresSeriesPlayerRadarReadOps.state(title))

  override def radarHistory(request: SeriesPlayerRadarHistoryRequest)
      : F[Either[AppError, SeriesPlayerRadarDocument]] =
    readDocument(PostgresSeriesPlayerRadarHistoryOps.list(request))

  override def radarRevision(revisionId: String): F[Either[AppError, SeriesPlayerRadarDocument]] =
    readDocument(PostgresSeriesPlayerRadarHistoryOps.detail(revisionId))

  override def radarPreview(request: SeriesPlayerRadarPreviewRequest)
      : F[Either[AppError, SeriesPlayerRadarDocument]] =
    readDocument(
      PostgresSeriesPlayerRadarReadOps.preview(request),
      PostgresSeriesPlayerRadarReadOps.checkPreviewScope
    )

  override def radarOperation(title: GameTitleId, operationId: String)
      : F[Either[AppError, SeriesPlayerRadarOperation]] =
    read(PostgresSeriesPlayerRadarReadOps.operation(
      title,
      operationId
    ))(_.asRight[AppError].pure[F])

  override def requestRadarOperation(
      command: SeriesPlayerRadarCommand,
      requestedBy: AccountId,
      idempotencyKeyHash: String,
      requestFingerprint: String,
  ): F[Either[AppError, SeriesPlayerRadarOperation]] =
    (freshId, freshId, freshId).tupled.flatMap { case (operation, candidate, preview) =>
      PostgresSeriesPlayerRadarCommandOps.request(
        command,
        requestedBy,
        idempotencyKeyHash,
        requestFingerprint,
        PostgresSeriesPlayerRadarCommandOps.FreshIds(operation, candidate, preview),
      ).transact(transactor)
    }

  private def freshId: F[String] = Async[F].delay(UUID.randomUUID().toString)

  private def readDocument(query: ConnectionIO[Either[AppError, String]])
      : F[Either[AppError, SeriesPlayerRadarDocument]] = readDocument(query, _ => Right(()))

  private def readDocument(
      query: ConnectionIO[Either[AppError, String]],
      checkScope: Json => Either[AppError, Unit],
  ): F[Either[AppError, SeriesPlayerRadarDocument]] =
    read(query)(text =>
      Async[F].blocking(PostgresSeriesPlayerRadarReadOps.renderDocument(text, checkScope))
    )

  /** Only the snapshot borrows a connection. The permit and deadline cover materialization too. */
  private[postgres] def read[A, B](query: ConnectionIO[Either[AppError, A]])(
      afterSnapshot: A => F[Either[AppError, B]]
  ): F[Either[AppError, B]] =
    val timeout = s"${config.readTimeout.toMillis}ms"
    val snapshot =
      (sql"SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY".update.run *>
        sql"SELECT set_config('statement_timeout', $timeout, true)".query[String].unique *>
        query).exceptSomeSqlState {
        case state if state.value == "57014" =>
          AppError.AnalysisReadBusy(config.busyRetryAfterSeconds).asLeft[A].pure[ConnectionIO]
      }.transact(transactor)
    PostgresSeriesAnalysisRepository.boundedRead(readPermits, config)(
      EitherT(snapshot).flatMapF(afterSnapshot).value
    )

object PostgresSeriesPlayerRadarRepository:
  def create[F[_]: Async](
      transactor: Transactor[F],
      config: SeriesAnalysisReadConfig,
  ): F[PostgresSeriesPlayerRadarRepository[F]] =
    create(transactor, config, PostgresIdentities.Legacy)

  def create[F[_]: Async](
      transactor: Transactor[F],
      config: SeriesAnalysisReadConfig,
      identities: PostgresIdentities
  )
      : F[PostgresSeriesPlayerRadarRepository[F]] =
    Async[F].delay(SeriesPlayerRadarPayloadValidator.ensureReady()) *>
      Semaphore[F](config.decodeConcurrency.toLong)
        .map(new PostgresSeriesPlayerRadarRepository(transactor, config, _, identities))
