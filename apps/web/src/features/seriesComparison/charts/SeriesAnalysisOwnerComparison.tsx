import {
  compositionBarClass,
  compositionSegmentSeparator,
} from "@/features/seriesComparison/charts/chartPresentation";
import {
  defaultOwnerMetric,
  isOwnerMetricId,
  ownerMetricOptions,
  ownerMetricPresentation,
} from "@/features/seriesComparison/model/seriesAnalysisOwnerMetrics";
import type {
  OwnerCell,
  OwnerComparison,
  OwnerMetricId,
} from "@/features/seriesComparison/model/seriesAnalysisOwnerMetrics";
import { formatPercent } from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import { SeriesAnalysisQualityAdvisory } from "@/features/seriesComparison/SeriesAnalysisQualityAdvisory";
import { MemberSequenceLabel } from "@/shared/matches/MemberSequenceLabel";
import { rankColor } from "@/shared/matches/rankPresentation";
import { cn } from "@/shared/ui/cn";
import { DataTable } from "@/shared/ui/data/DataTable";
import type { DataTableColumn } from "@/shared/ui/data/DataTable";
import { EmptyState } from "@/shared/ui/feedback/EmptyState";
import { SelectControl } from "@/shared/ui/forms/SelectControl";
import { readableTextWidthClass } from "@/shared/ui/layout/readableText";
import { contentText } from "@/shared/ui/typography";

type OwnerRow = OwnerComparison["rows"][number];

export function SeriesAnalysisOwnerComparison({
  comparison,
  focusedOwnerMemberId,
  hasMatches,
  metric = defaultOwnerMetric,
  onMetricChange,
}: {
  comparison: OwnerComparison;
  focusedOwnerMemberId?: string | undefined;
  hasMatches: boolean;
  metric?: OwnerMetricId;
  onMetricChange?: ((metric: OwnerMetricId) => void) | undefined;
}) {
  return (
    <div className="grid min-w-0 gap-4">
      <div className="max-w-sm">
        <SelectControl
          aria-label="オーナー比較の指標"
          value={metric}
          options={ownerMetricOptions}
          disabled={!hasMatches}
          onValueChange={(value) => {
            if (isOwnerMetricId(value)) onMetricChange?.(value);
          }}
        />
      </div>
      {hasMatches ? (
        <>
          {comparison.recordedOwnerCount === 1 ? (
            <p className={cn(contentText.supporting, "text-pretty", readableTextWidthClass)}>
              この条件では、オーナーの記録は1人分です。
            </p>
          ) : null}
          <OwnerTable
            comparison={comparison}
            focusedOwnerMemberId={focusedOwnerMemberId}
            metric={metric}
          />
        </>
      ) : (
        <EmptyState
          placement="embedded"
          title="対象の試合がありません"
          description="作品やシーズン、マップの条件を変えてください。"
        />
      )}
    </div>
  );
}

function OwnerTable({
  comparison,
  focusedOwnerMemberId,
  metric,
}: {
  comparison: OwnerComparison;
  focusedOwnerMemberId: string | undefined;
  metric: OwnerMetricId;
}) {
  const definition = ownerMetricPresentation(metric);
  const focusedOwners = comparison.owners.filter(
    (owner) => owner.memberId === focusedOwnerMemberId,
  );
  const highlightedOwnerMemberId =
    focusedOwners.length === 1 &&
    (focusedOwners[0]?.targetCount ?? 0) > 0 &&
    comparison.rows.length === 4 &&
    new Set(comparison.rows.map((row) => row.memberId)).size === 4 &&
    comparison.rows.every(
      (row) => row.cells.filter((cell) => cell.ownerMemberId === focusedOwnerMemberId).length === 1,
    )
      ? focusedOwnerMemberId
      : undefined;
  const columns: Array<DataTableColumn<OwnerRow>> = [
    {
      key: "player",
      header: "プレーヤー / オーナー",
      rowHeader: true,
      width: "7rem",
      minWidth: "7rem",
      renderCell: (row) => (
        <MemberSequenceLabel memberId={row.memberId}>
          <span className="wrap-anywhere">{row.displayName}</span>
        </MemberSequenceLabel>
      ),
    },
    ...comparison.owners.map((owner): DataTableColumn<OwnerRow> => ({
      key: owner.memberId,
      highlighted: owner.memberId === highlightedOwnerMemberId,
      minWidth: "9rem",
      align: "right",
      tabular: true,
      header: (
        <div className="grid gap-1">
          <span className="wrap-anywhere">{owner.displayName}</span>
          <span>{owner.targetCount}戦</span>
          {owner.memberId === highlightedOwnerMemberId ? (
            <span className={contentText.supporting}>この試合のオーナー</span>
          ) : null}
          {owner.qualityStatus === "ok" ? null : (
            <span className="flex justify-end">
              <SeriesAnalysisQualityAdvisory status={owner.qualityStatus} />
            </span>
          )}
        </div>
      ),
      renderCell: (row) => {
        const cell = row.cells.find((value) => value.ownerMemberId === owner.memberId);
        if (!cell || owner.targetCount === 0) return <span aria-label="対象なし">—</span>;
        return <OwnerValue cell={cell} metric={metric} />;
      },
    })),
  ];
  return (
    <DataTable
      caption={{ content: `オーナー別の${definition.label}` }}
      columns={columns}
      rows={comparison.rows}
      getRowKey={(row) => row.memberId}
      stickyRowHeader
      minWidth={comparison.owners.length === 1 ? "100%" : "43rem"}
      layout="fixed"
      scrollArea={{ label: `オーナー別の${definition.label}の表`, maxHeight: "min(32rem, 65dvh)" }}
    />
  );
}

function OwnerValue({ cell, metric }: { cell: OwnerCell; metric: OwnerMetricId }) {
  const definition = ownerMetricPresentation(metric);
  if (metric === "rank.distribution")
    return (
      <div className="grid gap-2">
        <div aria-hidden="true" className={compositionBarClass}>
          {cell.rank.distribution.map((rank, rankIndex) => (
            <span
              key={rank.rank}
              style={{
                backgroundColor: rankColor(rank.rank),
                boxShadow: rankIndex === 0 ? undefined : compositionSegmentSeparator,
                flexBasis: `${(rank.rate ?? 0) * 100}%`,
                flexGrow: 0,
                flexShrink: 0,
              }}
            />
          ))}
        </div>
        <ul className={cn(contentText.body, "grid gap-1 tabular-nums")}>
          {cell.rank.distribution.map((rank) => (
            <li key={rank.rank}>
              {rank.rank}位 {rank.count}回{" "}
              <span className={contentText.supporting}>（{formatPercent(rank.rate)}）</span>
            </li>
          ))}
        </ul>
      </div>
    );
  return (
    <div className="grid gap-1">
      <span className={cn(contentText.compactPrimary, "wrap-anywhere tabular-nums")}>
        {definition.value(cell)}
      </span>
      {definition.detail ? (
        <span className={contentText.supporting}>{definition.detail(cell)}</span>
      ) : null}
    </div>
  );
}
