package momo.api.adapters.postgres

import java.util.UUID

import cats.data.EitherT
import cats.effect.Async
import cats.effect.std.Semaphore
import cats.effect.syntax.all.*
import cats.syntax.all.*
import io.circe.Json
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.adapters.postgres.PostgresSeriesAnalysisChunkOps.DisplayMetadata
import momo.api.config.SeriesAnalysisReadConfig
import momo.api.domain.*
import momo.api.domain.ids.{AccountId, GameTitleId}
import momo.api.errors.AppError
import momo.api.repositories.{SeriesAnalysisRepository, SeriesInsightRepository}

final class PostgresSeriesAnalysisRepository[F[_]: Async] private[postgres] (
    transactor: Transactor[F],
    readConfig: SeriesAnalysisReadConfig,
    decodeSemaphore: Semaphore[F],
    identities: PostgresIdentities,
) extends SeriesAnalysisRepository[F]:

  private given PostgresIdentities = identities

  override val insights: SeriesInsightRepository[F] = new SeriesInsightRepository[F]:
    private def readSnapshot[A](read: ConnectionIO[A]): F[A] =
      (sql"SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY".update.run *> read).transact(
        transactor
      )

    def preview(title: GameTitleId, scope: SeriesAnalysisScope) =
      readSnapshot(PostgresSeriesInsightAdminOps.preview(title, scope))
    def overview(title: GameTitleId) =
      readSnapshot(PostgresSeriesInsightAdminOps.overview(title))
    def settlements(query: SeriesInsightSettlement.Query, actor: AccountId) =
      readSnapshot(PostgresSeriesInsightSettlements.read(query, actor))
    def settle(command: SeriesInsightSettlement.Command, actor: AccountId, keyHash: String) =
      PostgresSeriesInsightSettlements.decide(command, actor, keyHash).transact(transactor)
    def configure(command: SeriesInsight.Configure, actor: AccountId) =
      PostgresSeriesInsightAdminOps.configure(command, actor).transact(transactor)
    def request(command: SeriesInsight.Request, actor: AccountId, keyHash: String) =
      PostgresSeriesInsightAdminOps.request(command, actor, keyHash).transact(transactor)

  override def options: F[Either[AppError, SeriesAnalysisOptions]] =
    PostgresSeriesAnalysisReadOps.options.transact(transactor)

  override def status(
      gameTitleId: GameTitleId
  ): F[Either[AppError, SeriesAnalysisStatus]] =
    PostgresSeriesAnalysisReadOps.status(gameTitleId).transact(transactor)

  override def chunk(
      request: SeriesAnalysisChunkRequest
  ): F[Either[AppError, SeriesAnalysisChunk]] =
    readChunk(request)(payload =>
      Async[F].blocking(PostgresAchievementDisplayOps.references(payload))
    )

  /** Validate and retain only four durable player records before taking any retirement locks. */
  private[postgres] def retirementItem(title: GameTitleId, artifactId: String, itemId: UUID)
      : F[Either[AppError, PostgresAchievementRetirementOps.Artifact]] =
    PostgresSeriesAnalysisRepository.boundedRead(decodeSemaphore, readConfig)(
      decodeChunk(SeriesAnalysisChunkRequest(
        SeriesAnalysisChunkKind.Achievements,
        title,
        artifactId,
        SeriesAnalysisScope.Overall
      )).map(_.flatMap((chunk, _) => PostgresAchievementRetirementOps.decode(chunk, itemId)))
    )

  override def scopeStatus(request: SeriesAnalysisScopeStatusRequest)
      : F[Either[AppError, SeriesAnalysisScopeStatus]] =
    PostgresSeriesAnalysisScopeStatusOps.read(request).transact(transactor)

  /**
   * Keeps the memory/decode permit for the complete read while releasing database connections
   * before checksum, JSON decoding, hydration and bounded byte rendering. The first stage returns
   * the decoded tree and optional display metadata, so the database byte array does not cross the
   * hydration stage boundary. Overall outlook projections carry their known member's name from the
   * artifact statement snapshot; other resources resolve names from a second, short live snapshot.
   */
  private[postgres] def readChunk(
      request: SeriesAnalysisChunkRequest
  )(
      achievementReferences: Json => F[Either[AppError, PostgresAchievementDisplayOps.References]]
  ): F[Either[AppError, SeriesAnalysisChunk]] =
    PostgresSeriesAnalysisRepository.boundedRead(
      decodeSemaphore,
      readConfig
    )(decodeChunk(request).flatMap {
      case Left(error) => error.asLeft[SeriesAnalysisChunk].pure[F]
      case Right((chunk, prefetchedMetadata)) =>
        val metadata = prefetchedMetadata match
          case Some(value) => value.asRight[AppError].pure[F]
          case None if request.kind == SeriesAnalysisChunkKind.Achievements =>
            EitherT(achievementReferences(chunk.payload)).flatMapF(refs =>
              liveMetadata(chunk)(metadata =>
                PostgresAchievementDisplayOps.read(chunk.artifact.gameTitleId, refs)
                  .map(value => metadata.copy(achievementMetadata = Some(value)).asRight)
              )
            ).value
          case None =>
            liveMetadata(chunk)(metadata =>
              PostgresSeriesAnalysisEvidenceNotes
                .read(PostgresSeriesAnalysisEvidenceNotes.matchIds(chunk.payload))
                .map(_.map(notes => metadata.copy(matchNotes = notes)))
            )
        metadata.flatMap {
          case Left(error) => error.asLeft[SeriesAnalysisChunk].pure[F]
          case Right(metadata) => Async[F].blocking(
              PostgresSeriesAnalysisChunkCodec.hydrateAndRender(
                chunk,
                metadata.memberNames,
                metadata.scopeName,
                readConfig,
                metadata.mapNames,
                metadata.achievementMetadata,
                metadata.matchNotes,
              )
            )
        }
    })

  private def liveMetadata(chunk: DecodedSeriesAnalysisChunk)(
      enrich: DisplayMetadata => ConnectionIO[Either[AppError, DisplayMetadata]]
  ): F[Either[AppError, DisplayMetadata]] =
    transactChunk(
      sql"SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY".update.run *>
        PostgresSeriesAnalysisChunkOps.displayMetadata(
          chunk.artifact,
          chunk.scope,
          chunk.memberIds,
          readConfig,
          PostgresSeriesAnalysisChunkCodec.radarMapIds(chunk.payload),
        ).flatMap(enrich)
    )

  private def decodeChunk(
      request: SeriesAnalysisChunkRequest
  ): F[Either[AppError, (DecodedSeriesAnalysisChunk, Option[DisplayMetadata])]] = transactChunk(
    (if request.kind == SeriesAnalysisChunkKind.Review then
       sql"SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY".update.run.void
     else ().pure[ConnectionIO]) *> PostgresSeriesAnalysisChunkOps.load(request, readConfig)
  ).flatMap {
    case Left(error) => error.asLeft[(DecodedSeriesAnalysisChunk, Option[DisplayMetadata])].pure[F]
    case Right(loaded) => Async[F].blocking(
        decodeLoadedChunk(loaded).map(_ -> loaded.displayMetadata)
      )
  }

  private def transactChunk[A](
      read: ConnectionIO[Either[AppError, A]]
  ): F[Either[AppError, A]] = read.exceptSomeSqlState {
    case state if state.value == PostgresSeriesAnalysisRepository.QueryCanceledSqlState =>
      AppError.AnalysisReadBusy(readConfig.busyRetryAfterSeconds).asLeft[A].pure[ConnectionIO]
  }.transact(transactor)

  private def decodeLoadedChunk(
      loaded: PostgresSeriesAnalysisChunkOps.LoadedChunk
  ): Either[AppError, DecodedSeriesAnalysisChunk] = loaded.material match
    case PostgresSeriesAnalysisChunkOps.ChunkMaterial.Excluded(artifact, matchId, reason) =>
      PostgresSeriesAnalysisChunkCodec
        .excludedContext(artifact, loaded.request.scope, matchId, reason).asRight
    case PostgresSeriesAnalysisChunkOps.ChunkMaterial.Stored(row, matchSnapshot) =>
      PostgresSeriesAnalysisChunkCodec
        .decode(
          row,
          loaded.request,
          readConfig,
          matchSnapshot.map(_.sourceMatchRevision),
          loaded.reviewSupported,
          loaded.readings,
        )
        .flatMap(PostgresSeriesAnalysisOutlookProjection(_, loaded.request.projection))
        .flatMap(chunk =>
          matchSnapshot.fold(chunk.asRight[AppError])(snapshot =>
            PostgresSeriesAnalysisChunkCodec.includedContext(chunk, snapshot)
          )
        )

  override def adminOverview(
      gameTitleId: Option[GameTitleId]
  ): F[Either[AppError, SeriesAnalysisAdminOverview]] =
    (sql"SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY".update.run *>
      PostgresSeriesAnalysisAdminOps.overview(gameTitleId)).transact(transactor)

  override def requestTitleRecalculation(
      gameTitleId: GameTitleId,
      requestedBy: AccountId,
      idempotencyKeyHash: String,
  ): F[Either[AppError, SeriesAnalysisRecalculationAccepted]] =
    (freshId, freshId, freshId).tupled.flatMap {
      case (operationId, requestId, jobId) =>
        identities.normalize(Entity.GameTitles, gameTitleId.value).flatMap(title =>
          PostgresSeriesAnalysisTitleRequestOps.requestTitle(
            GameTitleId.unsafeFromString(title),
            requestedBy,
            idempotencyKeyHash,
            operationId,
            requestId,
            jobId,
          )
        ).transact(transactor)
    }

  override def requestAllRecalculation(
      requestedBy: AccountId,
      idempotencyKeyHash: String,
  ): F[Either[AppError, SeriesAnalysisRecalculationAccepted]] =
    (freshId, freshId).tupled.flatMap { case (operationId, campaignId) =>
      PostgresSeriesAnalysisCampaignRequestOps
        .requestAll(requestedBy, idempotencyKeyHash, operationId, campaignId).transact(transactor)
    }

  private def freshId: F[String] = Async[F].delay(UUID.randomUUID().toString)

object PostgresSeriesAnalysisRepository:
  private val QueryCanceledSqlState = "57014"

  private[postgres] def boundedRead[F[_]: Async, A](
      semaphore: Semaphore[F],
      config: SeriesAnalysisReadConfig,
  )(
      read: F[Either[AppError, A]]
  ): F[Either[AppError, A]] = semaphore.tryPermit.use {
    case false => AppError.AnalysisReadBusy(config.busyRetryAfterSeconds)
        .asLeft[A].pure[F]
    case true => read.timeoutTo(
        config.readTimeout,
        AppError.AnalysisReadBusy(config.busyRetryAfterSeconds)
          .asLeft[A].pure[F],
      )
  }

end PostgresSeriesAnalysisRepository
