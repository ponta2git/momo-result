import {
  formatDecimal,
  formatInteger,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import type { ReviewCitation, ReviewReading } from "@/shared/api/seriesAnalysis";
import { cn } from "@/shared/ui/cn";
import { DataTable } from "@/shared/ui/data/DataTable";
import { contentText } from "@/shared/ui/typography";

// Even a gap smaller than four decimal places should keep its first significant digit.
const precise = new Intl.NumberFormat("ja-JP", {
  maximumFractionDigits: 4,
  maximumSignificantDigits: 1,
  roundingPriority: "morePrecision",
});

// Only the group mean represents a difference. Each example uses the original measure.
export function individualUnit(unit: string) {
  return unit.replace(/^差（(回|位)）$/u, "$1");
}

type Scale = readonly [number, number];

// Both rows use the same scale. A short bar is never stretched to a minimum width.
function comparisonScale(unit: string, means: number[]): Scale | undefined {
  if (means.length !== 2 || !means.every(Number.isFinite)) return;
  const limit = Math.ceil(Math.max(...means.map(Math.abs)));
  if (limit === 0) return;
  switch (unit) {
    case "回":
      return means.every((value) => value >= 0) ? [0, limit] : undefined;
    case "差（回）":
      return Number.isFinite(2 * limit) ? [-limit, limit] : undefined;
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

// A proposal compares the two groups from its single bound reference.
// Never infer a metric (or a sign) by searching the generated Japanese prose.
export function ReviewFigure({
  reading,
  matchCount,
}: {
  reading: ReviewReading;
  matchCount: number;
}) {
  const { answer, citations } = reading;
  const [citation] = citations;
  if (
    answer.status !== "proposal" ||
    !answer.observation.trim() ||
    !citation ||
    citations.length !== 1 ||
    answer.evidence.length !== 1 ||
    !citation.id.trim() ||
    answer.evidence[0] !== citation.id
  )
    return null;

  // The first line names the measure and explains signed gaps. Detail lines
  // (including individual means) belong in the evidence dialog.
  const explanation = citation.comparison.split("\n", 1)[0]?.trim();
  const { label, groups } = citation;
  const [a, b] = groups;
  if (
    !label.trim() ||
    !explanation ||
    groups.length !== 2 ||
    !a ||
    !b ||
    a.label.trim() === b.label.trim() ||
    !groups.every(
      (group) => group.label.trim() && Number.isSafeInteger(group.count) && group.count > 0,
    ) ||
    a.count + b.count > matchCount
  )
    return null;
  const display = describeMeans(citation);
  if (!display.scale || !display.distinct) return null;
  return (
    <figure className="my-2 grid min-w-0 gap-2">
      <figcaption className="grid gap-1">
        <span className={contentText.heading}>{label}</span>
        <span className={contentText.supporting}>{explanation}</span>
      </figcaption>
      <MeanTable citation={citation} display={display} />
    </figure>
  );
}

function describeMeans({ groups, unit }: ReviewCitation) {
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
  return { measure, isDifference, scale, distinct, indistinct, formatMean };
}

export function GroupMeans({ citation }: { citation: ReviewCitation }) {
  return <MeanTable citation={citation} display={describeMeans(citation)} />;
}

function MeanTable({
  citation: { label, groups },
  display: { measure, isDifference, scale, indistinct, formatMean },
}: {
  citation: ReviewCitation;
  display: ReturnType<typeof describeMeans>;
}) {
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
