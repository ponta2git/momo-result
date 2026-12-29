import {
  AnalysisMatrix,
  MatrixCell,
  MatrixColumnHeader,
  MatrixRowHeader,
  SERIES_RANKS,
} from "@/features/seriesComparison/charts/SeriesAnalysisMatrix";
import { reviewFigure } from "@/features/seriesComparison/model/reviewFigure";
import type { ReviewMetric } from "@/features/seriesComparison/model/reviewFigure";
import {
  formatDecimal,
  formatInteger,
  formatPercent,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import { ReviewDisclosure } from "@/features/seriesComparison/page/SeriesAnalysisReviewDisclosure";
import type { ReviewReading } from "@/shared/api/seriesAnalysis";
import { rankBackgroundColor } from "@/shared/matches/rankPresentation";
import { cn } from "@/shared/ui/cn";
import { DataTable } from "@/shared/ui/data/DataTable";
import { contentText } from "@/shared/ui/typography";

const directions = {
  R: "物件収益順位が上",
  D: "目的地への到着が多い",
  M: "マイナス駅への停車が少ない",
  S: "カード売り場への停車が多い",
};
const decisions = {
  selected: "今回の着目点",
  non_positive: "平均では有利な差なし",
  below_threshold: "割合の差が基準未満",
  weaker: "採用した指標より差が小さい",
  tie_break: "同率のため既定の順で見送り",
};

// Standard conditions with eight or more games use the same threshold.
// Keep a rounded display from promoting a comparison over that boundary.
const minimumPoints = 30;

function gapLabel(gap: number) {
  const magnitude = Math.abs(gap);
  if (magnitude > 0 && magnitude < 0.01) return gap < 0 ? "−0.01超" : "+0.01未満";
  const rounded = formatDecimal(magnitude);
  if (gap > 0 && gap < minimumPoints && rounded === String(minimumPoints))
    return `+${minimumPoints}未満`;
  return (gap > 0 ? "+" : gap < 0 ? "−" : "") + rounded;
}

function PairGap({ row, pairs }: { row: ReviewMetric; pairs: number }) {
  const gap = ((row.favorable - row.unfavorable) / pairs) * 100;
  const magnitude = Math.abs(gap);
  return (
    <div className="grid gap-1">
      <span>
        {gapLabel(gap)}
        <span className="sr-only">ポイント</span>
      </span>
      <span aria-hidden="true" className="relative block h-1.5 bg-analysis-neutral/15">
        <span
          className="absolute inset-y-0 bg-analysis-emphasis"
          style={{ left: `${50 + Math.min(gap, 0) / 2}%`, width: `${magnitude / 2}%` }}
        />
        <span className="absolute -inset-y-0.5 left-1/2 w-px bg-text-primary" />
      </span>
    </div>
  );
}

type Summary = NonNullable<ReturnType<typeof reviewFigure>>;

function rankRate(rate: number | null) {
  if (rate !== null && rate > 0 && rate < 0.001) return "0.1%未満";
  if (rate !== null && rate < 1 && rate > 0.999) return "99.9%超";
  return formatPercent(rate);
}

function RankDistribution({ rows }: { rows: Summary["distribution"] }) {
  return (
    <div className="grid gap-2">
      <p className={contentText.supporting}>
        物件収益の順位ごとに、最終順位の戦数と入賞率（最終1・2位）を示します。色が濃いほど、その行での割合が高くなります。
      </p>
      <AnalysisMatrix
        ariaLabel="物件収益順位別の最終順位と入賞率"
        className="table-fixed text-center tabular-nums"
      >
        <thead>
          <tr>
            <MatrixColumnHeader className="w-1/5 px-0">収益順位</MatrixColumnHeader>
            {SERIES_RANKS.map((rank) => (
              <MatrixColumnHeader className="px-0" key={rank}>
                最終{rank}位
              </MatrixColumnHeader>
            ))}
            <MatrixColumnHeader className="w-1/4 px-0">入賞率</MatrixColumnHeader>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ rank, counts, total, podium, rate }) => (
            <tr key={rank}>
              <MatrixRowHeader className="px-0 text-center">
                {formatDecimal(rank)}位
              </MatrixRowHeader>
              {counts.map((count, index) => (
                <MatrixCell
                  key={SERIES_RANKS[index]}
                  className="rounded-xs"
                  style={
                    rate !== null && count > 0
                      ? { backgroundColor: rankBackgroundColor(index + 1, count / total) }
                      : undefined
                  }
                >
                  {formatInteger(count)}
                  <span className="sr-only">戦</span>
                </MatrixCell>
              ))}
              <MatrixCell>
                <span className={contentText.compactPrimary}>{rankRate(rate)}</span>
                <span className={cn(contentText.supporting, "block")}>
                  {podium}/{total}戦
                </span>
              </MatrixCell>
            </tr>
          ))}
        </tbody>
      </AnalysisMatrix>
      <p className={contentText.supporting}>
        収益が同額なら平均順位です。1〜2戦の行は件数だけを示します。
      </p>
    </div>
  );
}

export function ReviewFigure({
  reading,
  matchCount,
  identity,
}: {
  reading: ReviewReading;
  matchCount: number;
  identity: string;
}) {
  const summary = reviewFigure(reading, matchCount);
  if (!summary) return null;
  const { label, win, positive, negative, pairs, metrics, distribution, choice } = summary;
  return (
    <figure className="my-2 grid min-w-0 gap-2">
      <figcaption className="grid gap-1">
        <span className={contentText.heading}>「{label}」で比べた指標</span>
        <span className={contentText.supporting}>
          {positive.label}（{positive.count}戦）と{negative.label}（{negative.count}
          戦）から1戦ずつ組み合わせ、全{formatInteger(pairs)}組で比べました。
          {!win && "入賞は最終1・2位です。"}
        </span>
      </figcaption>
      <DataTable
        caption={{ content: "同じ条件で比べた指標" }}
        density="compact"
        layout="fixed"
        rows={metrics}
        getRowKey={(row) => row.metric}
        columns={[
          {
            key: "metric",
            header: `${positive.label}側が有利な条件`,
            rowHeader: true,
            width: "46%",
            renderCell: (row) => (
              <span className="grid gap-1">
                <span
                  className={
                    row.decision === "selected" ? contentText.compactPrimary : contentText.body
                  }
                >
                  {directions[row.metric]}
                </span>
                <span
                  className={cn(
                    contentText.supporting,
                    row.decision === "selected" && "font-bold text-analysis-emphasis",
                  )}
                >
                  {decisions[row.decision]}
                </span>
              </span>
            ),
          },
          {
            key: "counts",
            header: "有利 / 逆",
            align: "right",
            tabular: true,
            renderCell: (row) => (
              <span>
                {formatInteger(row.favorable)} / {formatInteger(row.unfavorable)}
                <span className="sr-only">組</span>
              </span>
            ),
          },
          {
            key: "gap",
            header: "割合の差",
            align: "right",
            tabular: true,
            renderCell: (row) => <PairGap row={row} pairs={pairs} />,
          },
        ]}
      />
      <p className={contentText.supporting}>
        {positive.label}側で{directions[choice.metric]}
        なら「有利」に1組。差は有利な組の割合から逆の割合を引いた値です（ポイント）。同じ値の組も分母に含みます。
        {positive.label}率の上昇幅ではありません。 平均でも有利で、差が{minimumPoints}
        ポイント以上の指標から、差が最大のものを選びます。
      </p>
      {distribution.length > 0 && (
        <ReviewDisclosure
          summary="物件収益順位ごとの入賞率と最終順位"
          detailId={JSON.stringify([identity, "revenue-ranks"])}
          panelPadding="xs"
        >
          <RankDistribution rows={distribution} />
        </ReviewDisclosure>
      )}
    </figure>
  );
}
