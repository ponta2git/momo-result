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
import {
  qualityAdvisoryLabel,
  SeriesAnalysisQualityAdvisory,
} from "@/features/seriesComparison/SeriesAnalysisQualityAdvisory";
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
  const crownQualityAdvisory = qualityAdvisoryLabel(response.rankAnalysis.crownCertainty.status);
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
      <AnalysisSection id="metric-crown-certainty" title="平均順位首位の確からしさ">
        <div className="grid gap-4">
          <div className="grid gap-2">
            <CrownShareBars
              players={response.players}
              shares={response.rankAnalysis.crownCertainty.shares}
            />
            <div
              className={cn(
                contentText.supporting,
                "flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums",
              )}
            >
              <span>
                根拠 {response.rankAnalysis.matchCount}戦・{response.rankAnalysis.heldEventCount}
                開催
              </span>
              {crownQualityAdvisory ? (
                <SeriesAnalysisQualityAdvisory
                  status={response.rankAnalysis.crownCertainty.status}
                />
              ) : null}
            </div>
          </div>
          <AnalysisReadingGuide
            ariaLabel="平均順位首位の確からしさの読み方"
            items={[
              {
                id: "meaning",
                label: "示すもの",
                value: "番手の有利不利を調整し、開催を選び直したときに各人が首位になった割合",
              },
              {
                id: "decision",
                label: "判断",
                value: "先頭と次点の差が広いほど、現在の首位は開催条件の偏りに左右されにくい",
              },
              {
                id: "next",
                label: "次に見る",
                value: "差が小さいときは「直接対決」と「順位の安定性」で並びを確かめる",
              },
              {
                id: "not-for",
                label: "使わない場面",
                value:
                  "これまでの開催を選び直した計算で、これからの試合を含まないため、次戦や期間末に首位で終える確率としては読まない",
              },
              {
                id: "validation",
                label: "計算",
                value: `開催を選び直した${response.rankAnalysis.crownCertainty.bootstrapIterations.toLocaleString("ja-JP")}通りのうち、首位を求められた${response.rankAnalysis.crownCertainty.successfulIterations.toLocaleString("ja-JP")}通りでの割合`,
              },
            ]}
          />
        </div>
      </AnalysisSection>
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
