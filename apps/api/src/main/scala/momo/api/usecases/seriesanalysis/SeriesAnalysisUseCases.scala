package momo.api.usecases.seriesanalysis

import momo.api.domain.ids.{AccountId, GameTitleId}
import momo.api.domain.{SeriesAnalysisRecalculationAccepted, SeriesInsight, SeriesInsightSettlement}
import momo.api.errors.AppError
import momo.api.repositories.{SeriesAnalysisRepository, SeriesInsightRepository}
import momo.api.util.{IdempotencyKey, Sha256}

final class SeriesInsightAdministration[F[_]](repository: SeriesInsightRepository[F]):
  export repository.{preview, overview, configure, settlements}
  def settle(command: SeriesInsightSettlement.Command, actor: AccountId, key: String)
      : F[Either[AppError, SeriesInsightSettlement.Receipt]] =
    repository.settle(
      command,
      actor,
      Sha256.hexUtf8(s"series-insight-settlement:${IdempotencyKey.canonical(key)}")
    )

  def request(command: SeriesInsight.Request, actor: AccountId, key: String)
      : F[Either[AppError, SeriesInsight.Accepted]] =
    repository.request(
      command,
      actor,
      Sha256.hexUtf8(s"series-insight-manual:${IdempotencyKey.canonical(key)}")
    )

final class SeriesAnalysisReads[F[_]](repository: SeriesAnalysisRepository[F]):
  export repository.{options, status, scopeStatus, chunk, adminOverview}

final class RequestSeriesAnalysisRecalculation[F[_]](
    repository: SeriesAnalysisRepository[F]
):
  def title(
      gameTitleId: GameTitleId,
      accountId: AccountId,
      idempotencyKey: String,
  ): F[Either[AppError, SeriesAnalysisRecalculationAccepted]] = repository
    .requestTitleRecalculation(gameTitleId, accountId, Sha256.hexUtf8(idempotencyKey))

  def all(
      accountId: AccountId,
      idempotencyKey: String,
  ): F[Either[AppError, SeriesAnalysisRecalculationAccepted]] = repository
    .requestAllRecalculation(accountId, Sha256.hexUtf8(idempotencyKey))
