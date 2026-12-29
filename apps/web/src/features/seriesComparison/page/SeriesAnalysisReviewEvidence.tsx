import { useRef, useState } from "react";
import type { Ref } from "react";

import {
  formatDateTime,
  formatDecimal,
  formatInteger,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import { SeriesAnalysisMatchLink } from "@/features/seriesComparison/navigation/SeriesAnalysisMatchLink";
import { useSeriesAnalysisNavigation } from "@/features/seriesComparison/navigation/SeriesAnalysisNavigation";
import type { ReviewCitation } from "@/shared/api/seriesAnalysis";
import { formatSeriesMatchIndex } from "@/shared/domain/matchLabels";
import { Button } from "@/shared/ui/actions/Button";
import { cn } from "@/shared/ui/cn";
import { Disclosure } from "@/shared/ui/data/Collapsible";
import { DataTable } from "@/shared/ui/data/DataTable";
import { Dialog } from "@/shared/ui/feedback/Dialog";
import { contentText } from "@/shared/ui/typography";

// Even a gap smaller than four decimal places should keep its first significant digit.
const precise = new Intl.NumberFormat("ja-JP", {
  maximumFractionDigits: 4,
  maximumSignificantDigits: 1,
  roundingPriority: "morePrecision",
});

// Only the group mean represents a difference. Each example uses the original measure.
function individualUnit(unit: string) {
  return unit.replace(/^差（(回|位)）$/u, "$1");
}

type Scale = readonly [number, number];

// Both rows use the same scale. A short bar is never stretched to a minimum width.
function comparisonScale(unit: string, means: number[]): Scale | undefined {
  if (means.length !== 2) return;
  const limit = Math.ceil(Math.max(...means.map(Math.abs)));
  if (limit === 0) return;
  switch (unit) {
    case "回":
      return means.every((value) => value >= 0) ? [0, limit] : undefined;
    case "差（回）":
      return [-limit, limit];
    case "差（位）":
      return limit <= 3 ? [-3, 3] : undefined;
    case "位":
      return means.every((value) => value >= 1 && value <= 4) ? [1, 4] : undefined;
    default:
      return undefined;
  }
}

function MeanMark({ scale: [min, max], value }: { scale: Scale; value: number }) {
  // Ranks have no zero. Show a position from 1st to 4th instead of a length.
  const position = ((value - min) / (max - min)) * 100;
  const zero = min < 0 ? 50 : 0;
  return (
    <span aria-hidden="true" className="relative block h-1.5 bg-analysis-neutral/15">
      {min > 0 ? (
        <span
          className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-analysis-emphasis"
          style={{ left: `${position}%` }}
        />
      ) : (
        <span
          className="absolute inset-y-0 bg-analysis-emphasis"
          style={{ left: `${Math.min(position, zero)}%`, width: `${Math.abs(position - zero)}%` }}
        />
      )}
      {min < 0 ? <span className="absolute -inset-y-1 left-1/2 w-px bg-text-primary" /> : null}
    </span>
  );
}

function GroupMeans({ label, groups, unit }: ReviewCitation) {
  const measure = individualUnit(unit);
  const isDifference = measure !== unit;
  const means = groups.flatMap(({ mean }) => (mean === null ? [] : [mean]));
  // At most two groups. Ignore floating-point noise when deciding whether
  // rounding hides a difference. The comparison itself is supplied by Rust.
  const [first, second] = means;
  const distinct =
    first !== undefined &&
    second !== undefined &&
    Math.abs(first - second) > Number.EPSILON * Math.max(Math.abs(first), Math.abs(second));
  // Intl renders opposite signs as distinct strings even when both round to zero.
  const rounded =
    means.some((mean) => mean !== 0 && formatDecimal(Math.abs(mean)) === formatDecimal(0)) ||
    (distinct && formatDecimal(first) === formatDecimal(second));
  const format = rounded ? precise.format : formatDecimal;
  const indistinct = distinct && format(first) === format(second);
  const scale = indistinct ? undefined : comparisonScale(unit, means);
  const formatMean = (mean: number | null) => {
    if (mean === null) return "比較できません";
    const sign = isDifference && mean > 0 ? "+" : "";
    return `${isDifference ? "平均差" : "平均"} ${sign}${format(mean === 0 ? 0 : mean)}${measure}`;
  };
  return (
    <>
      <DataTable
        caption={{ content: `${label}の比較` }}
        density="compact"
        layout="fixed"
        rows={groups}
        getRowKey={(group) => group.label}
        columns={[
          {
            key: "group",
            header: "対象の試合",
            rowHeader: true,
            width: "44%",
            renderCell: (group) => (
              <>
                {group.label}
                <span className={cn(contentText.supporting, "inline-block max-w-full")}>
                  （{formatInteger(group.count)}戦）
                </span>
              </>
            ),
          },
          {
            key: "mean",
            align: "right",
            tabular: true,
            header: (
              <>
                1試合あたり
                {scale ? (
                  <span aria-hidden="true" className="mt-1 flex justify-between gap-1">
                    <span>
                      {formatInteger(scale[0])}
                      {measure}
                    </span>
                    {isDifference ? <span>0</span> : null}
                    <span>
                      {isDifference ? "+" : ""}
                      {formatInteger(scale[1])}
                      {measure}
                    </span>
                  </span>
                ) : null}
              </>
            ),
            renderCell: ({ mean }) => (
              <div className="grid gap-1">
                <span className={mean === null ? contentText.body : contentText.compactPrimary}>
                  {formatMean(mean)}
                </span>
                {scale && mean !== null ? <MeanMark scale={scale} value={mean} /> : null}
              </div>
            ),
          },
        ]}
      />
      {indistinct ? (
        <p className={contentText.supporting}>表示上の桁数では同じ値になります。</p>
      ) : null}
    </>
  );
}

function Comparison({
  citation,
  identity,
  initialFocus,
}: {
  citation: ReviewCitation;
  identity: string;
  initialFocus: Ref<HTMLAnchorElement>;
}) {
  const navigation = useSeriesAnalysisNavigation();
  const detailId = `${identity}:comparison:${citation.id}`;
  // Rust owns the wording, signs and denominators. A blank line separates
  // the optional breakdown from the conclusions that must remain visible.
  const [summary, ...details] = citation.comparison.split("\n\n");
  const lines = [...details.join("\n").matchAll(/[^\n]+/gu)];
  return (
    <section className="grid min-w-0 gap-3" aria-label={citation.label}>
      <div className="grid min-w-0 gap-1">
        <h3 className={contentText.compactPrimary}>{citation.label}</h3>
        <p className="whitespace-pre-line">{summary}</p>
      </div>
      {citation.groups.length > 0 ? <GroupMeans {...citation} /> : null}
      {(["support", "counter"] as const).map((kind) => (
        <ExampleGroup
          key={kind}
          citation={citation}
          identity={identity}
          kind={kind}
          initialFocus={initialFocus}
        />
      ))}
      {lines.length > 0 ? (
        <Disclosure
          summary="比較の内訳"
          ariaLabel={`比較の内訳（${citation.label}）`}
          defaultOpen={navigation?.isReviewExpanded(detailId)}
          onOpenChange={(open) => navigation?.rememberReviewExpanded(detailId, open)}
          panelPadding="sm"
          presentation="framed"
        >
          <div className="grid min-w-0 gap-2">
            {lines.map((line) => (
              <p key={line.index}>{line[0]}</p>
            ))}
          </div>
        </Disclosure>
      ) : null}
    </section>
  );
}

export function ReviewEvidence({
  identity,
  title,
  description,
  refs,
  citations,
  limitations,
}: {
  identity: string;
  title: string;
  description: string;
  refs: string[];
  citations: ReviewCitation[];
  limitations: string;
}) {
  const navigation = useSeriesAnalysisNavigation();
  const returned =
    navigation?.returnedMatch?.dialog === identity ? navigation.returnedMatch : undefined;
  const [openedByTrigger, setOpenedByTrigger] = useState(false);
  const initialFocus = useRef<HTMLAnchorElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      title={title}
      description={description}
      finalFocus={trigger}
      initialFocus={returned ? initialFocus : undefined}
      open={openedByTrigger || returned !== undefined}
      onOpenChange={(open) => {
        setOpenedByTrigger(open);
        if (returned && !open) navigation?.dismissReturnedMatch();
      }}
      trigger={
        <Button size="sm" variant="quiet" ref={trigger}>
          {title === "保留の根拠" ? "保留の根拠を見る" : title}
        </Button>
      }
    >
      <div
        className={cn(
          contentText.body,
          "grid min-w-0 gap-5 text-pretty wrap-anywhere tabular-nums",
        )}
      >
        {citations
          .filter(({ id }) => refs.includes(id))
          .map((citation) => (
            <Comparison
              key={citation.id}
              citation={citation}
              identity={identity}
              initialFocus={initialFocus}
            />
          ))}
        <div className="grid gap-1">
          <h3 className={contentText.heading}>この記録から分かる範囲</h3>
          <p>{limitations}</p>
        </div>
      </div>
    </Dialog>
  );
}

function ExampleGroup({
  citation,
  kind,
  identity,
  initialFocus,
}: {
  citation: ReviewCitation;
  kind: ReviewCitation["examples"][number]["kind"];
  identity: string;
  initialFocus: Ref<HTMLAnchorElement>;
}) {
  const navigation = useSeriesAnalysisNavigation();
  const returned = navigation?.returnedMatch;
  const examples = citation.examples.filter((example) => example.kind === kind);
  if (examples.length === 0) return null;
  const paired = examples.length === 2;
  const title =
    kind === "support"
      ? paired
        ? "傾向に沿う組み合わせ"
        : "傾向に沿う例"
      : paired
        ? "逆の結果になった組み合わせ"
        : "反例";
  const unit = individualUnit(citation.unit);
  return (
    <div
      role="group"
      aria-label={title}
      className={cn(
        "@container/examples grid min-w-0 gap-2",
        kind === "counter" && "border-t border-border pt-3",
      )}
    >
      <h4 className={contentText.heading}>{title}</h4>
      <ul className={cn("grid min-w-0 gap-x-2 gap-y-3", paired && "@3xs/examples:grid-cols-2")}>
        {examples.map(
          ({ matchId, matchIndex, playedAt, rank, value, opponentRank, opponentValue }, index) => {
            const indexLabel = formatSeriesMatchIndex(matchIndex);
            const focused =
              returned?.dialog === identity &&
              returned.citationId === citation.id &&
              returned.matchId === matchId &&
              returned.kind === kind;
            // Rust returns each pair in the same order as its two aggregate groups.
            const group =
              paired && citation.groups.length === 2 ? citation.groups[index] : undefined;
            return (
              <li key={matchId} className="grid min-w-0 content-start justify-items-start gap-1">
                {group ? <p className={contentText.heading}>{group.label}</p> : null}
                <p>
                  {paired && opponentValue === null ? null : "本人は"}
                  {formatDecimal(value)}
                  {unit}
                  <span className="inline-block">（最終{rank}位）</span>
                </p>
                {opponentValue !== null && opponentRank !== null ? (
                  <p>
                    相手は{formatDecimal(opponentValue)}
                    {unit}
                    <span className="inline-block">（最終{opponentRank}位）</span>
                  </p>
                ) : null}
                <p className={contentText.supporting}>{formatDateTime(playedAt)}</p>
                <SeriesAnalysisMatchLink
                  ariaLabel={`${indexLabel}の試合結果を開く`}
                  presentation="text"
                  matchId={matchId}
                  ref={focused ? initialFocus : undefined}
                  onNavigate={() =>
                    navigation?.rememberReviewMatch({
                      dialog: identity,
                      citationId: citation.id,
                      matchId,
                      kind,
                    })
                  }
                >
                  {indexLabel}の試合結果{paired ? null : "を開く"}
                </SeriesAnalysisMatchLink>
              </li>
            );
          },
        )}
      </ul>
    </div>
  );
}
