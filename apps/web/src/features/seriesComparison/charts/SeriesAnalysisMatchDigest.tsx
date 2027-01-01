import { ArrowUpRight, Search } from "lucide-react";

import { focusedMetricRingClass } from "@/features/seriesComparison/charts/chartPresentation";
import {
  playerName,
  formatDateTime,
  formatManYen,
  timelineFlagLabel,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import { SeriesAnalysisMatchLink } from "@/features/seriesComparison/navigation/SeriesAnalysisMatchLink";
import { SeriesAnalysisQualityAdvisory } from "@/features/seriesComparison/SeriesAnalysisQualityAdvisory";
import type { SeriesComparisonAggregate } from "@/shared/api/seriesAnalysis";
import { formatSeriesMatchIndex } from "@/shared/domain/matchLabels";
import { Button } from "@/shared/ui/actions/Button";
import { cn } from "@/shared/ui/cn";
import { FactList } from "@/shared/ui/data/FactList";
import { DataScrollArea } from "@/shared/ui/data/TableScrollArea";
import { compactBadgeClass, badgeToneClass } from "@/shared/ui/status/badgeRecipes";
import { contentText } from "@/shared/ui/typography";

const absoluteFlags = ["ginji_storm", "revenue_top_no_win"];
const allFlags = ["close_finish", "asset_blowout", ...absoluteFlags];

export function MatchDigestStrip({
  focusedItemIds,
  onFocusMatch,
  players,
  digest,
}: {
  focusedItemIds: readonly string[];
  onFocusMatch: (matchId: string) => void;
  players: SeriesComparisonAggregate["players"];
  digest: SeriesComparisonAggregate["matchDigest"];
}) {
  // The worker has no relative asset-gap thresholds below three matches.
  const showRelative = digest.totalCount >= 3;
  const flagOrder = showRelative ? allFlags : absoluteFlags;
  return (
    <div className="grid gap-4">
      <FactList
        ariaLabel="荒れ方ごとの試合数"
        columns={showRelative ? 4 : 2}
        items={flagOrder.map((flag) => ({
          id: flag,
          label: timelineFlagLabel(flag),
          value: `${digest.flagCounts[flag] ?? 0}戦`,
        }))}
        layout="plain"
      />
      {digest.shownCount > 0 ? (
        <h3 className={contentText.heading}>直近{digest.shownCount}戦の結果</h3>
      ) : null}
      {digest.recent.length === 0 ? (
        <p className={cn(contentText.body, "py-3")}>対象試合はありません。</p>
      ) : (
        <DataScrollArea label={`直近${digest.shownCount}戦の結果`} subject="試合一覧">
          <div className="flex min-w-max gap-4 p-1">
            {digest.recent.toReversed().map((match) => {
              const focused = focusedItemIds.includes(match.itemId);
              const flags = match.flags.filter((flag) => flagOrder.includes(flag));
              return (
                <article
                  className={cn(
                    "flex w-52 shrink-0 flex-col rounded-md border border-border bg-surface p-3",
                    focused && focusedMetricRingClass,
                  )}
                  data-focused-metric={focused ? "true" : undefined}
                  key={match.itemId}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <SeriesAnalysisMatchLink
                        ariaLabel={`${formatSeriesMatchIndex(match.matchIndex)}の試合結果を見る`}
                        matchId={match.matchId}
                        presentation="inline"
                      >
                        {formatSeriesMatchIndex(match.matchIndex)}
                        <ArrowUpRight aria-hidden="true" className="size-3.5" />
                      </SeriesAnalysisMatchLink>
                      <p className={cn(contentText.compactPrimary, "mt-0.5 break-words")}>
                        {match.winnerMemberId
                          ? `優勝 ${playerName(players, match.winnerMemberId)}`
                          : "勝者不明"}
                      </p>
                    </div>
                    <SeriesAnalysisQualityAdvisory status={match.qualityStatus} />
                  </div>
                  <p className={cn(contentText.supporting, "mt-1")}>
                    {formatDateTime(match.playedAt)}
                  </p>
                  <div className="mt-2">
                    <FactList
                      ariaLabel={`${formatSeriesMatchIndex(match.matchIndex)}の資産差と銀次`}
                      items={[
                        {
                          id: "first-second",
                          label: "1位–2位差",
                          value: formatManYen(match.assetGapFirstToSecond),
                        },
                        {
                          id: "first-last",
                          label: "1位–4位差",
                          value: formatManYen(match.assetGapFirstToLast),
                        },
                        {
                          id: "ginji",
                          label: "スリの銀次",
                          value: `${match.totalGinjiCount}回`,
                        },
                      ]}
                      layout="plain"
                    />
                  </div>
                  <div className="mt-2 flex min-h-6 flex-1 flex-wrap content-start gap-2">
                    {flags.length === 0 ? (
                      <span className={contentText.supporting}>該当なし</span>
                    ) : (
                      flags.map((flag) => (
                        <span className={cn(compactBadgeClass, badgeToneClass.neutral)} key={flag}>
                          {timelineFlagLabel(flag)}
                        </span>
                      ))
                    )}
                  </div>
                  <div className="mt-2">
                    <Button
                      aria-label={`${formatSeriesMatchIndex(match.matchIndex)}を${focused ? "選択中" : "比較する"}`}
                      aria-disabled={focused || undefined}
                      icon={<Search aria-hidden="true" />}
                      size="sm"
                      variant={focused ? "secondary" : "quiet"}
                      onClick={focused ? undefined : () => onFocusMatch(match.matchId)}
                    >
                      {focused ? "選択中" : "比較する"}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        </DataScrollArea>
      )}
    </div>
  );
}
