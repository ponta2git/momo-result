import { DataVizLineChart } from "@/features/seriesComparison/charts/dataViz/LineChart";
import {
  formatDateTime,
  formatPercent,
  formatRank,
  formatRankAdvantage,
  formatRankDistance,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import { SeriesAnalysisMatchLink } from "@/features/seriesComparison/navigation/SeriesAnalysisMatchLink";
import {
  qualityAdvisoryLabel,
  SeriesAnalysisQualityAdvisory,
} from "@/features/seriesComparison/SeriesAnalysisQualityAdvisory";
import type { SeriesAnalysisDrilldownV3 } from "@/shared/api/seriesAnalysis";
import { formatMatchNoInEvent, formatSeriesMatchIndex } from "@/shared/domain/matchLabels";
import { PlayOrderMark, playOrderPresentation } from "@/shared/matches/PlayOrderMark";
import { RankBadge } from "@/shared/matches/RankBadge";
import { playOrderSeriesId } from "@/shared/seriesAnalysis/seriesPresentation";
import { cn } from "@/shared/ui/cn";
import { DataTable } from "@/shared/ui/data/DataTable";
import { FactList } from "@/shared/ui/data/FactList";
import { contentText } from "@/shared/ui/typography";

import { ChangeBadge } from "./SeriesAnalysisChangeBadge";

type PlayOrderHistoryPayload = Extract<
  SeriesAnalysisDrilldownV3["payload"],
  { kind: "play_order_rank_history" }
>;

const PLAY_ORDERS = [1, 2, 3, 4] as const;

function extremeOrder(order: number | null, rank: number | null) {
  if (rank === null) return "判定保留";
  return `${order === null ? "同率" : `${order}番手`}・${formatRank(rank)}`;
}

export function PlayOrderHistoryDrilldown({
  payload,
  playerName,
}: {
  payload: PlayOrderHistoryPayload;
  playerName: string;
}) {
  const qualityAdvisory = qualityAdvisoryLabel(payload.summary.qualityStatus);
  return (
    <div className="grid gap-6">
      <FactList
        ariaLabel={`${playerName}の番手別順位推移の要約`}
        columns={4}
        items={[
          { id: "target", label: "対象", value: `${payload.summary.targetCount}戦` },
          {
            id: "current",
            label: "現在",
            value: formatRank(payload.summary.currentAverageRank),
          },
          {
            id: "best",
            label: "最良番手",
            value: extremeOrder(
              payload.summary.bestPlayOrder,
              payload.summary.bestPlayOrderAverageRank,
            ),
          },
          {
            id: "worst",
            label: "最悪番手",
            value: extremeOrder(
              payload.summary.worstPlayOrder,
              payload.summary.worstPlayOrderAverageRank,
            ),
          },
          {
            id: "spread",
            label: "番手間の平均順位差",
            value:
              payload.summary.spread === null
                ? "判定保留"
                : formatRankDistance(payload.summary.spread),
          },
          ...(qualityAdvisory
            ? [
                {
                  id: "quality",
                  label: payload.summary.qualityStatus === "reference" ? "注意" : "状態",
                  value: <SeriesAnalysisQualityAdvisory status={payload.summary.qualityStatus} />,
                },
              ]
            : []),
        ]}
        layout="plain"
      />
      <div className="grid gap-x-6 gap-y-6 sm:grid-cols-2 lg:grid-cols-4">
        {payload.rows.map((row) => (
          <div className="min-w-0" key={row.playOrder}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <PlayOrderMark playOrder={row.playOrder} />
              <span className={cn(contentText.supporting, "tabular-nums")}>
                {row.targetCount}戦
              </span>
            </div>
            <p className={cn(contentText.primary, "mt-1 tabular-nums")}>
              {row.targetCount === 0 ? "対象なし" : formatRank(row.rankAverage)}
            </p>
            {row.targetCount > 0 ? (
              <p className={cn(contentText.body, "mt-2")}>
                入賞{row.podiumCount}戦・{formatPercent(row.podiumRate)}／下位{row.lowerHalfCount}
                戦・{formatPercent(row.lowerHalfRate)}
              </p>
            ) : null}
            <p className={cn(contentText.supporting, "mt-1 tabular-nums")}>
              同番手の全員平均 {formatRank(row.baselineRankAverage)}
              {row.baselineDelta === null
                ? null
                : `・本人は${formatRankAdvantage(-row.baselineDelta)}`}
            </p>
          </div>
        ))}
      </div>
      <DataVizLineChart
        ariaLabel={`${playerName}の番手別累積平均順位の推移`}
        domain={[1, 4]}
        formatIndex={formatSeriesMatchIndex}
        formatValue={formatRank}
        lowValueAtTop
        minimumYStep={0.5}
        series={PLAY_ORDERS.map((playOrder) => ({
          id: playOrderSeriesId(playOrder),
          points: payload.seriesByPlayOrder
            .filter((row) => row.playOrder === playOrder)
            .map((row) => ({
              index: row.matchIndex,
              itemId: row.itemId,
              value: row.cumulativeAverageRank,
            })),
        }))}
        seriesIdentity={PLAY_ORDERS.map((playOrder) => ({
          id: playOrderSeriesId(playOrder),
          label: playOrderPresentation(playOrder).label,
        }))}
        xAxisLabel="対戦順"
        yAxisLabel="番手内の累積平均順位"
        yTicks={[...PLAY_ORDERS]}
      />
      <DataTable
        caption={{ content: `${playerName}の番手別試合推移` }}
        columns={[
          {
            tabular: true,
            header: "試合",
            key: "match",
            width: "6rem",
            renderCell: (row) => (
              <SeriesAnalysisMatchLink
                ariaLabel={`${formatSeriesMatchIndex(row.matchIndex)}の試合結果を見る`}
                matchId={row.matchId}
                presentation="text"
              >
                {formatSeriesMatchIndex(row.matchIndex)}
              </SeriesAnalysisMatchLink>
            ),
            rowHeader: true,
          },
          {
            tabular: true,
            header: "日時",
            key: "played-at",
            renderCell: (row) => formatDateTime(row.playedAt),
          },
          {
            tabular: true,
            header: "開催内",
            key: "event-match",
            renderCell: (row) => formatMatchNoInEvent(row.matchNoInEvent),
          },
          {
            header: "番手",
            key: "play-order",
            renderCell: (row) => <PlayOrderMark playOrder={row.playOrder} />,
          },
          {
            align: "right",
            tabular: true,
            header: "番手内",
            key: "occurrence",
            renderCell: (row) => `${row.occurrenceIndex}戦目`,
          },
          {
            header: "順位",
            key: "rank",
            renderCell: (row) => <RankBadge rank={row.rank} />,
          },
          {
            align: "right",
            tabular: true,
            header: "番手別通算",
            key: "cumulative-average",
            renderCell: (row) => formatRank(row.cumulativeAverageRank),
          },
          {
            header: "変化",
            key: "change",
            renderCell: (row) =>
              row.previousCumulativeAverageRank === null ? (
                <ChangeBadge direction="first_observation" magnitude={null} />
              ) : (
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span className="tabular-nums">
                    {formatRank(row.previousCumulativeAverageRank)} →{" "}
                    {formatRank(row.cumulativeAverageRank)}
                  </span>
                  <ChangeBadge
                    direction={row.changeDirection}
                    magnitude={row.cumulativeAverageRank - row.previousCumulativeAverageRank}
                  />
                </span>
              ),
          },
        ]}
        density="compact"
        getRowKey={(row) => row.itemId}
        minWidth="62rem"
        rows={payload.seriesByPlayOrder}
        stickyRowHeader
      />
    </div>
  );
}
