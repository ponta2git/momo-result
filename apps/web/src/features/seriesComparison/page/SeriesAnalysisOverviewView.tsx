import { memo } from "react";
import { useLocation } from "react-router";

import { SeriesTrendCharts } from "@/features/seriesComparison/charts/SeriesAnalysisFlowCharts";
import {
  CrownShareBars,
  HeadToHeadMatrix,
  RankDistributionBars,
} from "@/features/seriesComparison/charts/SeriesAnalysisOverviewCharts";
import {
  formatDecimal,
  formatManYen,
  formatPercent,
  formatRank,
  formatRankDistance,
  rankSpreadLabel,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import type { AnalysisViewProps } from "@/features/seriesComparison/model/seriesAnalysisViewTypes";
import { AchievementRadarSection } from "@/features/seriesComparison/page/AchievementRadarSection";
import {
  AnalysisReadingGuide,
  AnalysisSection,
} from "@/features/seriesComparison/page/SeriesAnalysisViewPrimitives";
import {
  analysisPanelId,
  analysisTabId,
  AnalysisTableOfContents,
} from "@/features/seriesComparison/page/SeriesComparisonAnalysisNavigation";
import { SeriesAnalysisQualityAdvisory } from "@/features/seriesComparison/SeriesAnalysisQualityAdvisory";
import { MemberSequenceLabel } from "@/shared/matches/MemberSequenceLabel";
import { playerRadarAggregateDisplay } from "@/shared/seriesAnalysis/playerRadarDisplay";
import { Button } from "@/shared/ui/actions/Button";
import { LinkButton } from "@/shared/ui/actions/LinkButton";
import { cn } from "@/shared/ui/cn";
import { DataTable } from "@/shared/ui/data/DataTable";
import { contentText } from "@/shared/ui/typography";

export const OverviewView = memo(function OverviewView({
  focusedItemIds,
  response,
  onDrilldown,
}: AnalysisViewProps) {
  const location = useLocation();
  const outlookSearch = new URLSearchParams(location.search);
  outlookSearch.set("view", "outlook");
  const leaders = response.players.filter((player) =>
    response.summary.leaderMemberIds.includes(player.memberId),
  );
  const playerMetrics = response.metricsByPlayer;
  return (
    <div
      aria-labelledby={analysisTabId("overview")}
      className="grid gap-8"
      id={analysisPanelId("overview")}
      role="tabpanel"
    >
      <AnalysisTableOfContents view="overview" />
      <AnalysisSection id="metric-basic" title="順位と基礎比較">
        <div className="grid gap-6">
          <div>
            <LinkButton
              size="sm"
              variant="quiet"
              to={{ pathname: location.pathname, search: `?${outlookSearch}`, hash: "" }}
            >
              総合成績の見通しを試す
            </LinkButton>
          </div>
          <dl
            aria-label="現在の順位差"
            className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start"
          >
            <div>
              <dt className={contentText.supporting}>平均順位の先頭</dt>
              <dd className={cn(contentText.primary, "mt-1 flex flex-wrap gap-x-4 gap-y-2")}>
                {leaders.length > 0
                  ? leaders.map((player) => (
                      <MemberSequenceLabel key={player.memberId} memberId={player.memberId}>
                        {player.displayName}
                      </MemberSequenceLabel>
                    ))
                  : "—"}
              </dd>
            </div>
            <div className="sm:text-right">
              <dt className={contentText.supporting}>先頭と最後尾の差</dt>
              <dd className={cn(contentText.primary, "mt-1 tabular-nums")}>
                {response.summary.averageRankSpread === null
                  ? "—"
                  : formatRankDistance(response.summary.averageRankSpread)}
                <span className={cn(contentText.supporting, "mt-1 block")}>
                  {response.scope.matchCount}戦・
                  {rankSpreadLabel(response.summary.rankSpreadSignal)}
                </span>
              </dd>
            </div>
          </dl>
          <DataTable
            caption={{ content: "プレーヤー別の順位と基礎比較" }}
            columns={[
              {
                header: "プレーヤー",
                key: "player",
                width: "7rem",
                renderCell: (metric) => (
                  <MemberSequenceLabel memberId={metric.memberId}>
                    {metric.displayName}
                  </MemberSequenceLabel>
                ),
                rowHeader: true,
              },
              {
                align: "right",
                tabular: true,
                header: "平均順位",
                key: "average-rank",
                renderCell: (metric) => (
                  <span className={contentText.compactPrimary}>
                    {formatRank(metric.rank.average)}
                  </span>
                ),
              },
              {
                align: "right",
                tabular: true,
                header: "順位のぶれ",
                key: "rank-deviation",
                renderCell: (metric) => formatDecimal(metric.rank.standardDeviation),
              },
              {
                align: "right",
                tabular: true,
                header: "入賞率",
                key: "podium-rate",
                renderCell: (metric) => formatPercent(metric.podium.rate),
              },
              {
                align: "right",
                tabular: true,
                header: "下位率",
                key: "lower-half-rate",
                renderCell: (metric) => formatPercent(metric.lowerHalf.rate),
              },
              {
                align: "right",
                tabular: true,
                header: "平均総資産",
                key: "average-assets",
                renderCell: (metric) => formatManYen(metric.assets.average),
              },
              {
                align: "right",
                tabular: true,
                header: "平均物件収益",
                key: "average-revenue",
                renderCell: (metric) => formatManYen(metric.revenue.average),
              },
              {
                header: "順位推移",
                key: "history",
                width: "9rem",
                renderCell: (metric) => (
                  <Button
                    aria-label={`${metric.displayName}の順位推移を見る`}
                    size="sm"
                    variant="quiet"
                    onClick={() =>
                      onDrilldown({ memberId: metric.memberId, metricId: "rank.averageHistory" })
                    }
                  >
                    推移を見る
                  </Button>
                ),
              },
            ]}
            density="compact"
            getRowKey={(metric) => metric.memberId}
            minWidth="52rem"
            rows={playerMetrics}
            stickyRowHeader
          />
          <RankDistributionBars
            focusedItemIds={focusedItemIds}
            players={response.players}
            rankDistribution={response.rankDistribution}
          />
        </div>
      </AnalysisSection>
      <AchievementRadarSection
        radar={playerRadarAggregateDisplay(response)}
        gameTitleId={response.artifact.gameTitleId}
        artifactId={response.artifact.artifactId}
        mapMasterId={"mapMasterId" in response.scope ? response.scope.mapMasterId : undefined}
        seasonMasterId={
          "seasonMasterId" in response.scope ? response.scope.seasonMasterId : undefined
        }
      />
      <CrownCertainty players={response.players} rankAnalysis={response.rankAnalysis} />
      <AnalysisSection id="metric-head-to-head" title="直接対決">
        <HeadToHeadMatrix players={response.players} entries={response.headToHead.entries} />
      </AnalysisSection>
      <AnalysisSection id="metric-rate" title="順位の安定性">
        <SeriesTrendCharts
          focusedItemIds={focusedItemIds}
          players={response.players}
          trends={response.trends}
          variant="rank"
        />
      </AnalysisSection>
    </div>
  );
});

// rank-bt-v1 uses "insufficient_events" for both ineligible and reference data.
const minimumCrownSample = { events: 8, matches: 32 };

function CrownCertainty({
  players,
  rankAnalysis,
}: Pick<AnalysisViewProps["response"], "players" | "rankAnalysis">) {
  const { crownCertainty: crown, heldEventCount, matchCount, reasonCodes } = rankAnalysis;
  // The worker emits zero-filled shares when it cannot fit the model. An
  // actual 0% is meaningful only within a completed comparison.
  const available =
    crown.status !== "no_target" &&
    crown.successfulIterations > 0 &&
    crown.successfulIterations <= crown.bootstrapIterations &&
    crown.shares.some((entry) => entry.share > 0) &&
    players.every((player) => crown.shares.some((entry) => entry.memberId === player.memberId));
  const insufficient =
    crown.status === "no_target" &&
    (matchCount < minimumCrownSample.matches || heldEventCount < minimumCrownSample.events);

  return (
    <AnalysisSection
      id="metric-crown-certainty"
      title="王座の確からしさ"
      meta={
        <div
          className={cn(
            contentText.supporting,
            "flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums",
          )}
        >
          <span>
            対象 {matchCount}戦・{heldEventCount}開催
          </span>
          {available ? <SeriesAnalysisQualityAdvisory status={crown.status} /> : null}
        </div>
      }
    >
      {available ? (
        <div className="grid gap-4">
          <p className={contentText.body}>
            開催を選び直し、番手や物件収益などの影響を調整したときに、各プレーヤーが首位と推定された割合です。
          </p>
          <CrownShareBars players={players} shares={crown.shares} />
          <AnalysisReadingGuide
            ariaLabel="王座の確からしさの読み方"
            items={[
              {
                id: "meaning",
                label: "見比べ方",
                value:
                  "割合が高いほど、開催の選び方を変えてもその人が首位になりやすかったことを示します。平均順位の先頭と異なる場合があります。",
              },
              {
                id: "conditions",
                label: "考慮する条件",
                value:
                  "番手と物件収益に加えて、目的地への到着、プラス駅・マイナス駅・カード駅・カード売り場への停車、スリの銀次の被害の回数を使います。",
              },
              {
                id: "calculation",
                label: "数え方",
                value: `開催を選び直した${crown.bootstrapIterations.toLocaleString("ja-JP")}回のうち、首位を推定できた${crown.successfulIterations.toLocaleString("ja-JP")}回を分母にしています。同率首位は人数で等分し、2人なら0.5回ずつ数えます。`,
              },
              {
                id: "scope",
                label: "対象範囲",
                value: "この期間の記録を使った比較です。次戦の勝率や期間末の順位は予測しません。",
              },
            ]}
          />
        </div>
      ) : (
        <p className={contentText.body}>
          {insufficient
            ? `首位の割合を求めるには、${minimumCrownSample.events}開催以上かつ合計${minimumCrownSample.matches}戦以上が必要です。`
            : reasonCodes.includes("model_not_converged")
              ? "計算結果が安定しなかったため、首位の割合を算出できませんでした。"
              : "この範囲の記録からは、首位の割合を算出できませんでした。"}
        </p>
      )}
    </AnalysisSection>
  );
}
