package momo.api.bootstrap

import momo.api.http.modules.{SeriesAnalysisModule, SeriesPlayerRadarModule}
import momo.api.repositories.{SeriesAnalysisRepository, SeriesPlayerRadarRepository}
import momo.api.usecases.seriesanalysis.*

private[bootstrap] object AnalysisUseCaseWiring:
  def analysis[F[_]](
      repository: SeriesAnalysisRepository[F]
  ): SeriesAnalysisModule.UseCases[F] = SeriesAnalysisModule.UseCases(
    insights = SeriesInsightAdministration[F](repository.insights),
    reads = SeriesAnalysisReads[F](repository),
    requestRecalculation = RequestSeriesAnalysisRecalculation[F](repository),
  )

  def radar[F[_]](
      repository: SeriesPlayerRadarRepository[F]
  ): SeriesPlayerRadarModule.UseCases[F] = SeriesPlayerRadarModule.UseCases(
    reads = SeriesPlayerRadarReads[F](repository),
    requestOperation = RequestSeriesPlayerRadarOperation[F](repository),
  )
