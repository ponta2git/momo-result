package momo.api.http.modules

import cats.effect.Async
import cats.syntax.all.*
import sttp.tapir.server.ServerEndpoint

import momo.api.domain.SeriesInsight.{Configure, Request}
import momo.api.domain.SeriesInsightSettlement.Query
import momo.api.endpoints.SeriesInsightEndpoints
import momo.api.endpoints.SeriesInsightEndpoints.given
import momo.api.endpoints.codec.SeriesAnalysisCodec
import momo.api.http.modules.SeriesAnalysisModule.requiredIdempotencyKey
import momo.api.http.{HttpOperation, HttpRouteContext, SecuredEndpoint}
import momo.api.usecases.seriesanalysis.SeriesInsightAdministration

private[modules] object SeriesInsightModule:
  def routes[F[_]: Async](
      insights: SeriesInsightAdministration[F],
      context: HttpRouteContext[F],
  ): List[ServerEndpoint[Any, F]] =
    val security = context.security
    val execution = context.execution
    List(
      SecuredEndpoint.readLogic(security, SeriesInsightEndpoints.preview) { _ =>
        { case (game, season, mapId) =>
          val decoded =
            for
              title <- SeriesAnalysisCodec.gameTitleId(game)
              scope <- SeriesAnalysisCodec.scope(Some(season), Some(mapId))
            yield (title, scope)
          execution.execute(decoded)((title, scope) => insights.preview(title, scope))(identity)
        }
      },
      SecuredEndpoint.operatorReadLogic(security, SeriesInsightEndpoints.overview) { _ => raw =>
        execution.execute(SeriesAnalysisCodec.gameTitleId(raw))(insights.overview)(identity)
      },
      SecuredEndpoint.adminReadLogic(security, SeriesInsightEndpoints.settlements) { account =>
        { case (game, state, after) =>
          val query = game.traverse(SeriesAnalysisCodec.gameTitleId)
            .map(title => Query(title, state.getOrElse("unknown"), after))
          execution.execute(query)(insights.settlements(_, account.accountId))(identity)
        }
      },
      SecuredEndpoint.adminMutationLogic(security, SeriesInsightEndpoints.settle) {
        account => input =>
          val (rawKey, body) = input
          requiredIdempotencyKey(rawKey, security) { key =>
            execution.mutation(HttpOperation.SettleSeriesInsight, Some(key), account, body)(
              body.validate
            )(command => insights.settle(command, account.accountId, key))(identity)
          }
      },
      SecuredEndpoint.operatorMutationLogic(security, SeriesInsightEndpoints.request) {
        account => input =>
          val (rawKey, body) = input
          requiredIdempotencyKey(rawKey, security) { key =>
            execution.mutation(HttpOperation.RequestSeriesInsight, Some(key), account, body)(
              SeriesAnalysisCodec.gameTitleId(body.gameTitleId).map(title =>
                Request(
                  title,
                  body.mode,
                  body.quote,
                  body.confirmedTargets,
                  body.confirmedMaxMicros,
                  body.confirmRebuild
                )
              )
            )(command => insights.request(command, account.accountId, key))(identity)
          }
      },
      SecuredEndpoint.adminMutationLogic(security, SeriesInsightEndpoints.configure) {
        account => input =>
          val (rawKey, body) = input
          requiredIdempotencyKey(rawKey, security) { key =>
            execution.mutation(HttpOperation.ConfigureSeriesInsights, Some(key), account, body)(
              SeriesAnalysisCodec.gameTitleId(body.gameTitleId).map(title =>
                Configure(
                  title,
                  body.expectedVersion,
                  body.ocrEnabled,
                  body.manualEnabled,
                  body.dispatchEnabled,
                  body.readingEnabled,
                  body.confirmUpgrade.contains(true)
                )
              )
            )(command => insights.configure(command, account.accountId))(identity)
          }
      },
    )
