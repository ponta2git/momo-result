import { useId } from "react";

import {
  compositionBarClass,
  compositionSegmentSeparator,
} from "@/features/seriesComparison/charts/chartPresentation";
import {
  AnalysisMatrix,
  MatrixAxisHeader,
  MatrixCell,
  MatrixColumnHeader,
  MatrixRowHeader,
} from "@/features/seriesComparison/charts/SeriesAnalysisMatrix";
import {
  formatRankAdvantage,
  formatPercent,
  headToHeadSignalLabel,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import type { RelativeIntensity, SeriesComparisonAggregate } from "@/shared/api/seriesAnalysis";
import { MemberSequenceLabel } from "@/shared/matches/MemberSequenceLabel";
import { colorMix, rankColor } from "@/shared/matches/rankPresentation";
import { dataVizSeriesPresentation } from "@/shared/seriesAnalysis/seriesPresentation";
import { cn } from "@/shared/ui/cn";
import { contentText } from "@/shared/ui/typography";

export function RankDistributionBars({
  focusedItemIds,
  players,
  rankDistribution,
}: {
  focusedItemIds: readonly string[];
  players: SeriesComparisonAggregate["players"];
  rankDistribution: SeriesComparisonAggregate["rankDistribution"];
}) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="grid gap-2">
      <h3 className={contentText.heading} id={titleId}>
        各順位の回数
      </h3>
      <div className={cn(contentText.supporting, "flex flex-wrap gap-x-3 gap-y-1")}>
        {[1, 2, 3, 4].map((rank) => (
          <span className="inline-flex items-center gap-2" key={rank}>
            <span
              aria-hidden="true"
              className="size-2.5 rounded-full"
              style={{ backgroundColor: rankColor(rank) }}
            />
            {rank}位
          </span>
        ))}
      </div>
      <div className="grid gap-4">
        {players.map((player) => {
          const entry = rankDistribution.find(
            (candidate) => candidate.memberId === player.memberId,
          );
          return (
            <div
              aria-label={`${player.displayName}の順位回数`}
              className="grid gap-1 sm:grid-cols-[8rem_minmax(0,1fr)_4rem] sm:items-center"
              key={player.memberId}
            >
              <div className={cn(contentText.body, "break-words")}>
                <MemberSequenceLabel memberId={player.memberId}>
                  {player.displayName}
                </MemberSequenceLabel>
              </div>
              <div
                aria-label={`${player.displayName}の順位分布`}
                className={compositionBarClass}
                role="group"
              >
                {entry?.cells.map((cell, cellIndex) => (
                  <span
                    aria-label={`${cell.rank}位 ${cell.count}回 ${formatPercent(cell.rate)}${focusedItemIds.includes(cell.itemId) ? "、この試合" : ""}`}
                    data-focused-metric={focusedItemIds.includes(cell.itemId) ? "true" : undefined}
                    key={cell.itemId}
                    role="img"
                    style={{
                      backgroundColor: rankColor(cell.rank),
                      flexBasis: `${(cell.rate ?? 0) * 100}%`,
                      flexGrow: 0,
                      flexShrink: 0,
                      boxShadow: cellIndex === 0 ? undefined : compositionSegmentSeparator,
                      outline: focusedItemIds.includes(cell.itemId)
                        ? "2px solid var(--color-action)"
                        : undefined,
                      outlineOffset: focusedItemIds.includes(cell.itemId) ? -2 : undefined,
                    }}
                  />
                ))}
              </div>
              <div className={cn(contentText.supporting, "tabular-nums sm:text-right")}>
                {entry?.total ?? 0}戦
              </div>
              <p className={cn(contentText.body, "tabular-nums sm:col-start-2 sm:col-end-4")}>
                {rankCountSummary(entry?.cells ?? [], focusedItemIds)}
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function rankCountSummary(
  cells: ReadonlyArray<{ count: number; itemId: string; rank: number }>,
  focusedItemIds: readonly string[],
): string {
  const countByRank = new Map(cells.map((cell) => [cell.rank, cell.count]));
  const focusedRanks = new Set(
    cells.filter((cell) => focusedItemIds.includes(cell.itemId)).map((cell) => cell.rank),
  );
  return [1, 2, 3, 4]
    .map(
      (rank) =>
        `${rank}位 ${countByRank.get(rank) ?? 0}回${focusedRanks.has(rank) ? "（この試合）" : ""}`,
    )
    .join("・");
}

export function CrownShareBars({
  players,
  shares,
}: {
  players: SeriesComparisonAggregate["players"];
  shares: SeriesComparisonAggregate["rankAnalysis"]["crownCertainty"]["shares"];
}) {
  const shareByMemberId = new Map(shares.map((entry) => [entry.memberId, entry.share]));
  const chartLabel = players
    .map((player) => `${player.displayName} ${formatPercent(shareByMemberId.get(player.memberId))}`)
    .join("、");
  return (
    <div className="grid gap-2">
      <div
        aria-label={`平均順位首位に残った比率。${chartLabel}`}
        className={compositionBarClass}
        role="img"
      >
        {players.map((player, playerIndex) => {
          const share = shareByMemberId.get(player.memberId) ?? 0;
          return (
            <span
              aria-hidden="true"
              className="block h-full"
              key={player.memberId}
              style={{
                backgroundColor: dataVizSeriesPresentation(player.memberId).color,
                boxShadow: playerIndex === 0 ? undefined : compositionSegmentSeparator,
                flexBasis: `${share * 100}%`,
                flexGrow: 0,
                flexShrink: 0,
              }}
            />
          );
        })}
      </div>
      <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {players.map((player) => {
          const share = shareByMemberId.get(player.memberId);
          return (
            <div
              className="flex min-w-0 items-baseline justify-between gap-2"
              key={player.memberId}
            >
              <dt className={cn(contentText.body, "break-words")}>
                <MemberSequenceLabel memberId={player.memberId}>
                  {player.displayName}
                </MemberSequenceLabel>
              </dt>
              <dd className={cn(contentText.compactPrimary, "text-right tabular-nums")}>
                {formatPercent(share)}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

function headToHeadAverage(difference: number | null | undefined) {
  if (difference === null || difference === undefined) return "平均順位差 —";
  return `平均順位は${formatRankAdvantage(difference)}`;
}

export function HeadToHeadMatrix({
  players,
  entries,
}: {
  players: SeriesComparisonAggregate["players"];
  entries: SeriesComparisonAggregate["headToHead"]["entries"];
}) {
  return (
    <AnalysisMatrix ariaLabel="直接対決" className="min-w-[42rem] table-fixed">
      <thead>
        <tr>
          <MatrixAxisHeader className="w-36" columnLabel="相手" rowLabel="本人" />
          {players.map((player) => (
            <MatrixColumnHeader key={player.memberId}>
              <span className="flex justify-center">
                <MemberSequenceLabel memberId={player.memberId}>
                  vs {player.displayName}
                </MemberSequenceLabel>
              </span>
            </MatrixColumnHeader>
          ))}
        </tr>
      </thead>
      <tbody>
        {players.map((subject) => (
          <tr key={subject.memberId}>
            <MatrixRowHeader>
              <MemberSequenceLabel memberId={subject.memberId}>
                {subject.displayName}
              </MemberSequenceLabel>
            </MatrixRowHeader>
            {players.map((opponent) => {
              const entry = entries.find(
                (candidate) =>
                  candidate.subjectMemberId === subject.memberId &&
                  candidate.opponentMemberId === opponent.memberId,
              );
              const self = subject.memberId === opponent.memberId;
              const record = headToHeadRecord(entry);
              const average = headToHeadAverage(entry?.averageRankDiff);
              return (
                <MatrixCell
                  aria-label={
                    self
                      ? `${subject.displayName}本人`
                      : `${subject.displayName}対${opponent.displayName}、上位率${formatPercent(entry?.betterRankRate)}、${headToHeadSignalLabel(entry?.signal)}、${record}、${average}`
                  }
                  className="h-20 rounded-xs border px-2 py-2 text-center"
                  key={opponent.memberId}
                  style={
                    self
                      ? {
                          backgroundColor: "var(--color-surface-subtle)",
                          borderColor: "var(--color-border)",
                        }
                      : headToHeadCellStyle(entry?.signal, entry?.relativeIntensity ?? "none")
                  }
                >
                  {self ? (
                    <span className={contentText.supporting}>—</span>
                  ) : (
                    <>
                      <strong className={cn(contentText.compactPrimary, "tabular-nums")}>
                        {formatPercent(entry?.betterRankRate)}
                      </strong>
                      <p className={cn(contentText.body, "mt-0.5")}>
                        {headToHeadSignalLabel(entry?.signal)}
                      </p>
                      <p className={cn(contentText.supporting, "mt-0.5 tabular-nums")}>
                        {record}
                        <span className="block">{average}</span>
                      </p>
                    </>
                  )}
                </MatrixCell>
              );
            })}
          </tr>
        ))}
      </tbody>
    </AnalysisMatrix>
  );
}

function headToHeadRecord(
  entry: SeriesComparisonAggregate["headToHead"]["entries"][number] | undefined,
): string {
  if (!entry || entry.matchCount === 0) return "—";
  const wins = entry.betterRankCount;
  const losses = entry.matchCount - wins;
  const record = `${wins}勝${losses}敗`;
  if (entry.signal !== "neutral" || wins === losses) return record;
  const margin = wins > losses ? `${wins - losses}勝リード` : `${losses - wins}勝ビハインド`;
  return `${record}・${margin}`;
}

export function headToHeadCellStyle(
  signal: string | undefined,
  intensity: RelativeIntensity,
): { backgroundColor: string; borderColor: string } {
  const alpha = intensityAlpha(intensity);
  const color = signal?.includes("disadvantage")
    ? "var(--color-analysis-negative)"
    : signal?.includes("advantage")
      ? "var(--color-analysis-positive)"
      : "var(--color-analysis-neutral)";
  const borderAlpha = alpha + 0.18 > 0.62 ? 0.62 : alpha + 0.18;
  return {
    backgroundColor: colorMix(color, alpha),
    borderColor: colorMix(color, borderAlpha),
  };
}

function intensityAlpha(intensity: RelativeIntensity): number {
  switch (intensity) {
    case "high":
      return 0.32;
    case "medium":
      return 0.2;
    case "low":
      return 0.11;
    case "none":
      return 0.06;
  }
}
