package momo.api.repositories

import momo.api.domain.*
import momo.api.domain.ids.{AccountId, GameTitleId}
import momo.api.errors.AppError

trait SeriesInsightRepository[F[_]]:
  def preview(
      title: GameTitleId,
      scope: SeriesAnalysisScope
  ): F[Either[AppError, SeriesInsight.ReservationEstimate]]
  def overview(title: GameTitleId): F[Either[AppError, SeriesInsight.Overview]]
  def settlements(
      query: SeriesInsightSettlement.Query,
      actor: AccountId,
  ): F[Either[AppError, SeriesInsightSettlement.Page]]
  def settle(
      command: SeriesInsightSettlement.Command,
      actor: AccountId,
      keyHash: String,
  ): F[Either[AppError, SeriesInsightSettlement.Receipt]]
  def configure(
      command: SeriesInsight.Configure,
      actor: AccountId
  ): F[Either[AppError, SeriesInsight.Controls]]
  def request(
      command: SeriesInsight.Request,
      actor: AccountId,
      keyHash: String
  ): F[Either[AppError, SeriesInsight.Accepted]]

trait SeriesAnalysisRepository[F[_]]:
  def insights: SeriesInsightRepository[F]
  def options: F[Either[AppError, SeriesAnalysisOptions]]
  def status(gameTitleId: GameTitleId): F[Either[AppError, SeriesAnalysisStatus]]
  def scopeStatus(request: SeriesAnalysisScopeStatusRequest)
      : F[Either[AppError, SeriesAnalysisScopeStatus]]
  def chunk(request: SeriesAnalysisChunkRequest): F[Either[AppError, SeriesAnalysisChunk]]
  def adminOverview(
      gameTitleId: Option[GameTitleId]
  ): F[Either[AppError, SeriesAnalysisAdminOverview]]
  def requestTitleRecalculation(
      gameTitleId: GameTitleId,
      requestedBy: AccountId,
      idempotencyKeyHash: String,
  ): F[Either[AppError, SeriesAnalysisRecalculationAccepted]]
  def requestAllRecalculation(
      requestedBy: AccountId,
      idempotencyKeyHash: String,
  ): F[Either[AppError, SeriesAnalysisRecalculationAccepted]]
