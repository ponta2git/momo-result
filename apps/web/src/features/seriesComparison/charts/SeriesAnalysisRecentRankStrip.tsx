import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";

import {
  formatPercent,
  formatRank,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import { SeriesAnalysisMatchLink } from "@/features/seriesComparison/navigation/SeriesAnalysisMatchLink";
import { SeriesAnalysisQualityAdvisory } from "@/features/seriesComparison/SeriesAnalysisQualityAdvisory";
import type { SeriesComparisonAggregate } from "@/shared/api/seriesAnalysis";
import { formatSeriesMatchIndex } from "@/shared/domain/matchLabels";
import { MemberSequenceLabel } from "@/shared/matches/MemberSequenceLabel";
import { rankColor, rankForegroundColor } from "@/shared/matches/rankPresentation";
import { cn } from "@/shared/ui/cn";
import { contentText } from "@/shared/ui/typography";

export function RecentRankStrips({
  focusedItemIds,
  players,
  recentRanks,
  matchIndexes,
}: {
  focusedItemIds: readonly string[];
  players: SeriesComparisonAggregate["players"];
  recentRanks: SeriesComparisonAggregate["recentRanks"];
  matchIndexes: ReadonlyMap<string, number>;
}) {
  const entryByMemberId = new Map(recentRanks.map((entry) => [entry.memberId, entry]));
  const orderedEntries = players.map((player) => ({
    entry: entryByMemberId.get(player.memberId),
    player,
  }));
  const axisRows = orderedEntries.find((row) => row.entry)?.entry?.rows ?? [];
  const focusedMatchIds = new Set(
    recentRanks.flatMap((entry) =>
      entry.rows.filter((row) => focusedItemIds.includes(row.itemId)).map((row) => row.matchId),
    ),
  );
  const latestPointKey = axisRows.map((row) => row.matchId).join(":");
  if (axisRows.length === 0) {
    return <p className={cn(contentText.body, "py-3")}>直近順位の対象試合はありません。</p>;
  }

  return (
    <RecentRankScroller latestPointKey={latestPointKey}>
      <table className="mx-auto w-max border-separate border-spacing-x-1 border-spacing-y-2">
        <caption className="sr-only">直近の試合順位</caption>
        <thead>
          <tr>
            <th
              className="sticky left-0 z-(--z-sticky) w-(--player-width) min-w-(--player-width) bg-surface pr-2 align-bottom"
              scope="col"
            >
              <span className="sr-only">プレーヤー</span>
            </th>
            {axisRows.map((row) => {
              const matchIndex = matchIndexes.get(row.matchId);
              const focused = focusedMatchIds.has(row.matchId);
              return (
                <th
                  className={cn(
                    contentText.supporting,
                    "min-w-11 px-1 text-center align-bottom tabular-nums whitespace-nowrap",
                  )}
                  key={row.matchId}
                  scope="col"
                >
                  {focused ? <span className="block text-action">この試合</span> : null}
                  {formatSeriesMatchIndex(matchIndex, "未設定")}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {orderedEntries.map(({ entry, player }) => {
            const rowsByMatchId = new Map((entry?.rows ?? []).map((row) => [row.matchId, row]));
            return (
              <tr key={player.memberId}>
                <th
                  className="sticky left-0 z-(--z-base) w-(--player-width) max-w-(--player-width) min-w-(--player-width) bg-surface py-1 pr-2 text-left align-middle"
                  scope="row"
                >
                  <span className={cn(contentText.body, "block break-words")}>
                    <MemberSequenceLabel memberId={player.memberId}>
                      {player.displayName}
                    </MemberSequenceLabel>
                  </span>
                  <span
                    className={cn(contentText.supporting, "flex flex-wrap gap-x-2 tabular-nums")}
                  >
                    <span>平均{formatRank(entry?.averageRank)}</span>
                    <span>入賞率{formatPercent(entry?.podiumRate)}</span>
                  </span>
                  <span className="mt-0.5 inline-flex empty:hidden">
                    <SeriesAnalysisQualityAdvisory status={entry?.qualityStatus ?? "no_target"} />
                  </span>
                  {entry ? (
                    <span
                      className={cn(contentText.supporting, "flex flex-wrap gap-x-2 tabular-nums")}
                    >
                      <span>連勝 {entry.winStreak}</span>
                      <span>連続入賞 {entry.podiumStreak}</span>
                      <span>連続下位 {entry.lowerHalfStreak}</span>
                    </span>
                  ) : null}
                </th>
                {axisRows.map((axisRow) => {
                  const row = rowsByMatchId.get(axisRow.matchId);
                  const matchIndex = matchIndexes.get(axisRow.matchId);
                  const focused = row ? focusedItemIds.includes(row.itemId) : false;
                  return (
                    <td
                      className="h-11 min-w-11 px-0 text-center align-middle"
                      key={axisRow.matchId}
                    >
                      {row ? (
                        <SeriesAnalysisMatchLink
                          ariaLabel={`${player.displayName}、${formatSeriesMatchIndex(matchIndex)}、${row.rank}位${focused ? "、この試合" : ""}。試合結果を見る`}
                          colors={{
                            background: rankColor(row.rank),
                            border: rankColor(row.rank),
                            foreground: rankForegroundColor(row.rank),
                          }}
                          focused={focused}
                          matchId={row.matchId}
                          presentation="rank-cell"
                          title={`${formatSeriesMatchIndex(matchIndex)} ${row.rank}位`}
                        >
                          <span
                            className="grid size-full place-items-center rounded-[calc(var(--radius-xs)-1px)]"
                            data-focused-metric={focused ? "true" : undefined}
                          >
                            {row.rank}
                          </span>
                        </SeriesAnalysisMatchLink>
                      ) : (
                        <span aria-hidden="true" className="block size-11" />
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </RecentRankScroller>
  );
}

/** Scroll updates own the viewport and slider; the unchanged table stays outside that render. */
function RecentRankScroller({
  children,
  latestPointKey,
}: {
  children: ReactNode;
  latestPointKey: string;
}) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const scrollbarRef = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const pinnedToLatestRef = useRef(true);
  const [scrollMetrics, setScrollMetrics] = useState({
    clientWidth: 0,
    scrollLeft: 0,
    scrollWidth: 0,
  });
  const maximumScrollLeft = Math.max(scrollMetrics.scrollWidth - scrollMetrics.clientWidth, 0);
  const scrollbarThumbWidth =
    scrollMetrics.scrollWidth > 0
      ? `${Math.min((scrollMetrics.clientWidth / scrollMetrics.scrollWidth) * 100, 100)}%`
      : "100%";

  const syncScrollMetrics = useCallback(() => {
    const element = scrollContainerRef.current;
    if (!element) return;
    // The pinned player column never scrolls. The thumb represents only the match columns.
    const pinned = element.querySelector("th")?.offsetWidth ?? 0;
    const next = {
      clientWidth: Math.max(0, element.clientWidth - pinned),
      scrollLeft: element.scrollLeft,
      scrollWidth: Math.max(0, element.scrollWidth - pinned),
    };
    setScrollMetrics((current) =>
      current.clientWidth === next.clientWidth &&
      current.scrollLeft === next.scrollLeft &&
      current.scrollWidth === next.scrollWidth
        ? current
        : next,
    );
  }, []);

  useLayoutEffect(() => {
    const element = scrollContainerRef.current;
    if (!element) return;

    pinnedToLatestRef.current = true;
    const alignLatest = () => {
      element.scrollLeft = element.scrollWidth;
      syncScrollMetrics();
    };
    const handleScroll = () => {
      pinnedToLatestRef.current =
        element.scrollWidth - element.clientWidth - element.scrollLeft <= 1;
      syncScrollMetrics();
    };
    const handleResize = () => {
      if (pinnedToLatestRef.current) element.scrollLeft = element.scrollWidth;
      if (
        element.scrollWidth <= element.clientWidth &&
        document.activeElement === scrollbarRef.current
      ) {
        element.focus({ preventScroll: true });
      }
      syncScrollMetrics();
    };

    alignLatest();
    element.addEventListener("scroll", handleScroll, { passive: true });
    if (typeof ResizeObserver === "undefined") {
      return () => element.removeEventListener("scroll", handleScroll);
    }

    const observer = new ResizeObserver(handleResize);
    observer.observe(element);
    const table = element.firstElementChild;
    if (table) observer.observe(table);
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", handleScroll);
    };
    // Replaced match columns must realign even when their measured width stays the same.
    // This DOM dependency preserves scrollbar focus; a keyed remount would lose it.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [latestPointKey, syncScrollMetrics]);

  return (
    <div className="min-w-0 [--player-width:7rem] sm:[--player-width:10rem]">
      {maximumScrollLeft > 0 ? (
        <p id={hintId} className={cn(contentText.supporting, "mb-2")}>
          表は左右にスクロールできます。右端が最新の試合です。
        </p>
      ) : null}
      <div
        aria-label="直近順位"
        aria-describedby={maximumScrollLeft > 0 ? hintId : undefined}
        className="relative isolate w-full scroll-pr-1 scroll-pl-[calc(var(--player-width)+0.25rem)] [scrollbar-width:none] overflow-x-auto pb-2 focus-visible:-outline-offset-2 [&::-webkit-scrollbar]:hidden"
        ref={scrollContainerRef}
        role="region"
        tabIndex={-1}
      >
        {children}
      </div>
      {maximumScrollLeft > 0 ? (
        <input
          ref={scrollbarRef}
          aria-describedby={hintId}
          aria-label="直近順位を横スクロール"
          aria-valuetext={`${Math.round((scrollMetrics.scrollLeft / maximumScrollLeft) * 100)}%`}
          className="h-11 w-full cursor-ew-resize appearance-none bg-transparent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action pointer-fine:h-8 [&::-webkit-slider-runnable-track]:h-2 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-surface-selected [&::-webkit-slider-thumb]:-mt-0.5 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-(--recent-rank-scroll-thumb-width) [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-solid [&::-webkit-slider-thumb]:border-surface [&::-webkit-slider-thumb]:bg-text-muted"
          max={maximumScrollLeft}
          min={0}
          onChange={(event) => {
            const element = scrollContainerRef.current;
            if (!element) return;
            element.scrollLeft = Number(event.currentTarget.value);
            syncScrollMetrics();
          }}
          style={
            {
              "--recent-rank-scroll-thumb-width": scrollbarThumbWidth,
            } as CSSProperties
          }
          type="range"
          value={Math.min(scrollMetrics.scrollLeft, maximumScrollLeft)}
        />
      ) : null}
    </div>
  );
}
