import type {
  ChangeDirection,
  SeriesAnalysisPlayer,
  SeriesComparisonAggregate,
} from "@/shared/api/seriesAnalysis";
import { formatDateTimeLong } from "@/shared/lib/dateTime";
import { formatDecimal, formatManYen as formatStoredManYen } from "@/shared/lib/formatters";

export { formatDecimal } from "@/shared/lib/formatters";

const integerFormatter = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 0 });
const percentFormatter = new Intl.NumberFormat("ja-JP", {
  maximumFractionDigits: 1,
  style: "percent",
});

export function formatInteger(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : integerFormatter.format(value);
}

export function formatRank(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : `${formatDecimal(value)}位`;
}

export function formatManYen(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : formatStoredManYen(value);
}

export function formatHistogramManYenBin({
  lowerInclusive,
  upperExclusive,
}: {
  lowerInclusive: number;
  upperExclusive: number | null;
}): string {
  if (lowerInclusive === 0 && upperExclusive === 1) return "0円";
  if (upperExclusive === null) return `${formatStoredManYen(lowerInclusive)}以上`;
  const upperInclusive = upperExclusive - 1;
  const upperLabel = upperInclusive === 0 ? "0円" : formatStoredManYen(upperInclusive);
  return `${formatStoredManYen(lowerInclusive)}〜${upperLabel}`;
}

// Subtracting two averages in [1, 4] can put an exact hundredth just below 0.01.
function belowRankPrecision(value: number) {
  const distance = Math.abs(value);
  return distance > 0 && distance + 4 * Number.EPSILON < 0.01;
}

export function formatRankDistance(value: number): string {
  return belowRankPrecision(value) ? "0.01位未満" : formatRank(Math.abs(value));
}

/** Positive when the subject ranks above the comparison group. */
export function formatRankAdvantage(advantage: number): string {
  if (advantage === 0) return "同じ";
  const direction = advantage > 0 ? "上" : "下";
  return `${formatRankDistance(advantage)}${belowRankPrecision(advantage) ? "の差で" : ""}${direction}`;
}

/** Ratios of amounts can be negative or exceed one. */
export function formatRatioPercent(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : percentFormatter.format(value);
}

/** Do not turn a rare outcome into "never" or "always" by rounding it to a boundary. */
export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (value > 0 && value < 0.001) return "0.1%未満";
  if (value < 1 && value > 0.999) return "99.9%超";
  return formatRatioPercent(value);
}

export function rankSpreadLabel(
  signal:
    | SeriesComparisonAggregate["summary"]["rankSpreadSignal"]
    | SeriesComparisonAggregate["playOrderComparison"][number]["signal"],
): string {
  switch (signal) {
    case "no_target":
      return "対象なし";
    case "insufficient":
      return "判定保留";
    case "flat":
      return "目立つ差なし";
    case "small":
    case "hint":
      return "差の兆し";
    case "visible":
      return "差あり";
    case "large":
      return "大きな差";
  }
}

export function formatDateTime(value: string | null | undefined): string {
  return formatDateTimeLong(value ?? undefined, "—");
}

export function directionLabel(direction: ChangeDirection | "unavailable"): string {
  switch (direction) {
    case "improved":
      return "改善";
    case "declined":
      return "後退";
    case "unchanged":
      return "維持";
    case "first_observation":
      return "初戦";
    case "unavailable":
      return "比較不可";
  }
}

const headToHeadSignalLabels = new Map([
  ["strong_advantage", "優勢"],
  ["slight_advantage", "やや優勢"],
  ["strong_disadvantage", "劣勢"],
  ["slight_disadvantage", "やや劣勢"],
  ["neutral", "互角"],
  ["reference", "参考"],
  ["no_target", "対象なし"],
]);

export function headToHeadSignalLabel(signal: string | undefined): string {
  return headToHeadSignalLabels.get(signal ?? "") ?? "—";
}

const timelineFlagLabels = new Map([
  ["revenue_top_no_win", "収益トップでも未勝利"],
  ["ginji_storm", "銀次が複数回"],
  ["close_finish", "接戦"],
  ["asset_blowout", "資産差大"],
]);

export function timelineFlagLabel(value: string): string {
  return timelineFlagLabels.get(value) ?? "その他の注目点";
}

const matchFeatureLabels = new Map([
  ["close_finish", "上位が接戦"],
  ["asset_blowout", "総資産差が大きい"],
  ["revenue_top_no_win", "物件収益首位が未勝利"],
  ["ginji_storm", "スリの銀次が複数回"],
  ["negative_assets", "マイナス資産あり"],
  ["no_destination", "目的地到着なし"],
]);

export function matchFeatureLabel(code: string): string {
  return matchFeatureLabels.get(code) ?? "試合上の注目点";
}

const cardShopKindLabels = new Map([
  ["destination_with_shop", "目的地あり・売り場あり"],
  ["destination_without_shop", "目的地あり・売り場なし"],
  ["no_destination_with_shop", "目的地なし・売り場あり"],
  ["no_destination_without_shop", "目的地なし・売り場なし"],
]);

export function cardShopKindLabel(kind: string): string {
  return cardShopKindLabels.get(kind) ?? "条件不明";
}

const profileLabels = new Map([
  ["steady_leader", "安定先行"],
  ["swing_leader", "変動先行"],
  ["steady_chaser", "安定追走"],
  ["swing_chaser", "変動追走"],
  ["property_focused", "桃鉄型（物件重視）"],
  ["card_focused", "遊戯王型（カード重視）"],
  ["balanced", "均衡"],
]);

export function profileLabel(value: string | null): string {
  return profileLabels.get(value ?? "") ?? "—";
}

const highlightMetricLabels = new Map([
  ["rank.average", "平均順位が最上位"],
  ["assets.average", "平均総資産が最大"],
  ["revenue.average", "平均物件収益が最大"],
  ["podium.rate", "入賞率が最大"],
]);

export function highlightMetricLabel(metricId: string): string {
  return highlightMetricLabels.get(metricId) ?? "比較上位";
}

export function formatHighlightValue(metricId: string, value: number): string {
  if (metricId === "assets.average" || metricId === "revenue.average") {
    return formatManYen(value);
  }
  if (metricId === "podium.rate") return formatPercent(value);
  if (metricId === "rank.average") return `${formatDecimal(value)}位`;
  return formatDecimal(value);
}

export function playerName(players: SeriesAnalysisPlayer[], memberId: string): string {
  return (
    players.find((player) => player.memberId === memberId)?.displayName ?? "プレーヤー名未取得"
  );
}

export function memberNames(players: SeriesAnalysisPlayer[], memberIds: string[]): string {
  return memberIds.map((memberId) => playerName(players, memberId)).join("、") || "—";
}
