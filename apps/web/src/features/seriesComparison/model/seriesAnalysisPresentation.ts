import type {
  ChangeDirection,
  SeriesAnalysisPlayer,
  SeriesAnalysisPlaybookCategory,
  SeriesAnalysisPlaybookClassification,
  SeriesAnalysisPlaybookComparison,
  SeriesAnalysisPlaybookEvidenceStrength,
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

export function formatPercent(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : percentFormatter.format(value);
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

export const playbookConditions = {
  revenue: "物件収益順位が1.5位以内",
  destination: "目的地への到着が0回",
  assets: "総資産が本人の下位25%相当",
  playOrder: "3戦以上の番手のうち、本人の平均順位が最も悪い番手",
  ginji: "銀次の被害あり",
  recovery: "前戦が3・4位",
  destinationPositive: "目的地に1回以上到着",
  accident: "銀次の被害またはマイナス駅あり",
} satisfies Record<SeriesAnalysisPlaybookCategory, string>;

export const playbookMetrics = {
  "playbook.driver.revenueRankScore": { label: "物件収益順位", direction: "が良い", unit: "位" },
  "playbook.driver.destinationCount": { label: "目的地への到着", direction: "が多い", unit: "回" },
  "playbook.driver.minusStationAvoidance": {
    label: "マイナス駅への停車",
    direction: "が少ない",
    unit: "回",
  },
  "playbook.driver.cardShopCount": { label: "カード売り場の利用", direction: "が多い", unit: "回" },
} satisfies Record<
  SeriesAnalysisPlaybookComparison["metrics"][number]["metricId"],
  { label: string; direction: string; unit: string }
>;

export const playbookOutcomes = {
  win: { positive: "勝利", negative: "非勝利" },
  podium: { positive: "入賞", negative: "下位" },
} satisfies Record<
  SeriesAnalysisPlaybookComparison["split"],
  { positive: string; negative: string }
>;

export function playbookCategoryLabel(category: SeriesAnalysisPlaybookCategory): string {
  switch (category) {
    case "revenue":
      return "物件収益";
    case "destination":
      return "目的地";
    case "destinationPositive":
      return "目的地到着後";
    case "assets":
      return "低資産";
    case "playOrder":
      return "番手";
    case "ginji":
      return "スリの銀次";
    case "recovery":
      return "下位後の戻し方";
    case "accident":
      return "事故後";
  }
}

export function classificationLabel(value: SeriesAnalysisPlaybookClassification): string {
  switch (value) {
    case "reproduce":
      return "再現する";
    case "revise":
      return "見直す";
    case "verify":
      return "検証する";
  }
}

const evidenceStrengthLabels = new Map([
  ["high", "高め"],
  ["medium", "中"],
]);

export function evidenceStrengthLabel(
  value: SeriesAnalysisPlaybookEvidenceStrength | undefined,
): string {
  return evidenceStrengthLabels.get(value ?? "") ?? "控えめ";
}

const timelineFlagLabels = new Map([
  ["revenue_top_no_win", "収益首位でも未勝利"],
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
