import { RevenueConversionMatrices } from "@/features/seriesComparison/charts/SeriesAnalysisDriverCharts";
import {
  formatDecimal,
  formatPercent,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import type { AnalysisViewProps } from "@/features/seriesComparison/model/seriesAnalysisViewTypes";
import { AnalysisSection } from "@/features/seriesComparison/page/SeriesAnalysisViewPrimitives";
import {
  qualityAdvisoryLabel,
  SeriesAnalysisQualityAdvisory,
} from "@/features/seriesComparison/SeriesAnalysisQualityAdvisory";
import { MemberSequenceLabel } from "@/shared/matches/MemberSequenceLabel";
import { Disclosure } from "@/shared/ui/data/Collapsible";
import { FactList } from "@/shared/ui/data/FactList";
import type { FactListItem } from "@/shared/ui/data/FactList";
import { contentText } from "@/shared/ui/typography";

type Response = AnalysisViewProps["response"];
type Outcome = Response["metricsByPlayer"][number]["revenueOutcome"]["top"];
type PlayerMetrics = Response["metricsByPlayer"][number];

export function RevenueOutcomeSection({
  focusedItemIds,
  response,
}: Pick<AnalysisViewProps, "focusedItemIds" | "response">) {
  return (
    <AnalysisSection id="metric-revenue-outcome" title="物件収益と最終順位">
      <div className="grid gap-4">
        <p className={contentText.body}>
          収益トップには同額で首位の人を全員含めます。同額のときは平均順位を使い、表の行を決めるときだけ四捨五入します。
        </p>
        <RevenueConversionMatrices
          focusedItemIds={focusedItemIds}
          entries={response.revenueRankConversion}
        />
        <div className="grid gap-x-6 gap-y-4 md:grid-cols-2 xl:grid-cols-4">
          {response.metricsByPlayer.map((metric) => (
            <article className="grid min-w-0 content-start gap-4" key={metric.memberId}>
              <div className="grid gap-2">
                <h3 className={contentText.heading}>
                  <MemberSequenceLabel memberId={metric.memberId}>
                    {metric.displayName}
                  </MemberSequenceLabel>
                </h3>
                <FactList
                  ariaLabel={`${metric.displayName}の物件収益と順位`}
                  items={[
                    conditionalOutcomeFact(
                      "top",
                      "収益トップ" +
                        tieNote(response, metric.memberId, "revenueOutcome.topWinRate"),
                      metric.revenueOutcome.top,
                    ),
                    {
                      id: "high-revenue-no-win",
                      label: "収益トップでも未勝利",
                      value:
                        metric.nonRevenue.highRevenueTopCount === 0
                          ? "対象なし"
                          : `${metric.nonRevenue.highRevenueNoWinCount}/${metric.nonRevenue.highRevenueTopCount}戦（${formatPercent(metric.nonRevenue.highRevenueNoWinRate)}）`,
                    },
                    conditionalOutcomeFact(
                      "low",
                      "収益順位が2.5位より下",
                      metric.revenueOutcome.lowRevenue,
                    ),
                  ]}
                  layout="plain"
                />
              </div>
              <Disclosure
                ariaLabel={`収益と順位の詳細（${metric.displayName}）`}
                panelPadding="sm"
                summary="収益と順位の詳細"
              >
                <FactList
                  ariaLabel={`${metric.displayName}の収益と順位の詳細`}
                  items={[
                    {
                      id: "rank-delta",
                      label:
                        "収益順位と最終順位の差" +
                        tieNote(response, metric.memberId, "revenue.average"),
                      value: formatRankDifference(metric.nonRevenue.rankDelta),
                    },
                    {
                      id: "non-top-win",
                      label: "収益トップ以外での勝利",
                      value: nonTopWins(metric),
                    },
                    outcomeDetailsFact("top", "収益トップ", metric.revenueOutcome.top),
                    outcomeDetailsFact(
                      "low",
                      "収益順位が2.5位より下",
                      metric.revenueOutcome.lowRevenue,
                    ),
                  ]}
                  layout="plain"
                />
              </Disclosure>
            </article>
          ))}
        </div>
      </div>
    </AnalysisSection>
  );
}

export function DestinationOutcomeSection({ response }: { response: Response }) {
  return (
    <AnalysisSection id="metric-destination-outcome" title="目的地到着と順位">
      <p className={contentText.body}>
        到着回数が同じときは平均順位を使います。2.5位より上を上位、下を下位とし、2.5位はどちらにも含めません。
      </p>
      <div className="grid gap-x-6 gap-y-4 md:grid-cols-2 xl:grid-cols-4">
        {response.metricsByPlayer.map((metric) => (
          <article className="grid min-w-0 content-start gap-4" key={metric.memberId}>
            <div className="grid gap-2">
              <h3 className={contentText.heading}>
                <MemberSequenceLabel memberId={metric.memberId}>
                  {metric.displayName}
                </MemberSequenceLabel>
              </h3>
              <FactList
                ariaLabel={`${metric.displayName}の目的地到着と順位`}
                items={[
                  conditionalOutcomeFact(
                    "top",
                    "到着回数が最多（1回以上、同数含む）",
                    metric.destinationOutcome.top,
                  ),
                  conditionalOutcomeFact(
                    "low",
                    "到着順位が下位",
                    metric.destinationOutcome.lowDestination,
                  ),
                  conditionalOutcomeFact(
                    "zero",
                    "目的地到着0回",
                    metric.destinationOutcome.zeroDestination,
                  ),
                ]}
                layout="plain"
              />
            </div>
            <Disclosure
              ariaLabel={`目的地と順位の詳細（${metric.displayName}）`}
              panelPadding="sm"
              summary="目的地と順位の詳細"
            >
              <FactList
                ariaLabel={`${metric.displayName}の目的地と順位の詳細`}
                items={[
                  {
                    id: "conversion-delta",
                    label:
                      "目的地順位と最終順位の差" +
                      tieNote(response, metric.memberId, "destination.conversionDelta"),
                    value: formatRankDifference(metric.destination.conversionDelta),
                  },
                  {
                    id: "dependence",
                    label: "目的地への依存度（到着上位と下位の平均順位差）",
                    value: formatDependence(metric.destination),
                  },
                  {
                    id: "dependence-target",
                    label: "依存度の対象",
                    value: dependenceTargets(metric),
                  },
                  outcomeDetailsFact("top", "到着回数が最多", metric.destinationOutcome.top),
                  outcomeDetailsFact(
                    "low",
                    "到着順位が下位",
                    metric.destinationOutcome.lowDestination,
                  ),
                  outcomeDetailsFact("zero", "到着0回", metric.destinationOutcome.zeroDestination),
                ]}
                layout="plain"
              />
            </Disclosure>
          </article>
        ))}
      </div>
    </AnalysisSection>
  );
}

// Tie flags describe these specific populations only. A tie somewhere in the
// player's history does not establish a tie within a conditional subset.
function tieNote(response: Response, memberId: string, metricId: string): string {
  return response.dataQuality.items.some(
    (item) => item.memberId === memberId && item.metricId === metricId && item.hasTies,
  )
    ? "（同率あり）"
    : "";
}

function nonTopWins({ denominator, revenueOutcome }: PlayerMetrics): string {
  const other = denominator - revenueOutcome.top.targetCount;
  return other === 0 ? "対象なし" : `${revenueOutcome.nonTopWinCount}/${other}戦`;
}

function formatRankDifference(value: number | null): string {
  if (value === null) return "—";
  if (value === 0) return "0位";
  const magnitude = formatDecimal(Math.abs(value));
  if (magnitude === "0") return `差は0.01位未満（最終順位が${value > 0 ? "上" : "下"}）`;
  return `${value > 0 ? "+" : "−"}${magnitude}位`;
}

function dependenceTargets({ denominator, destination }: PlayerMetrics): string {
  const { upperTargetCount: upper, lowerTargetCount: lower } = destination;
  const neutral = denominator - upper - lower;
  return `到着上位 ${upper}戦・下位 ${lower}戦${neutral > 0 ? `（2.5位の${neutral}戦を除外）` : ""}`;
}

function formatDependence({
  dependenceScore: value,
  upperTargetCount,
  lowerTargetCount,
}: PlayerMetrics["destination"]): string {
  if (upperTargetCount === 0 || lowerTargetCount === 0) return "上位と下位の両方に試合が必要です。";
  if (value === null) return "—";
  if (value === 0) return "平均順位は同じ";
  const difference = formatDecimal(Math.abs(value));
  if (difference === "0") return "平均順位の差は0.01位未満";
  return `到着上位の試合が${difference}位${value < 0 ? "下" : "上"}`;
}

function outcomeDetailsFact(id: string, label: string, outcome: Outcome): FactListItem {
  const qualityAdvisory = qualityAdvisoryLabel(outcome.qualityStatus);
  return {
    id: `${id}-details`,
    label: `${label}の内訳（${outcome.targetCount}戦）`,
    value:
      outcome.qualityStatus === "no_target" ? (
        qualityAdvisory
      ) : (
        <span className="grid gap-1">
          <span>
            勝利 {outcome.winCount}戦・入賞 {outcome.podiumCount}戦・下位 {outcome.lowerHalfCount}
            戦（
            {formatPercent(outcome.lowerHalfRate)}）
          </span>
          <span>
            順位分布{" "}
            {outcome.rankDistribution.map((cell) => `${cell.rank}位 ${cell.count}戦`).join("・")}
          </span>
          {qualityAdvisory ? (
            <span>
              <SeriesAnalysisQualityAdvisory status={outcome.qualityStatus} />
            </span>
          ) : null}
        </span>
      ),
  };
}

function conditionalOutcomeFact(id: string, label: string, outcome: Outcome): FactListItem {
  const quality = qualityAdvisoryLabel(outcome.qualityStatus);
  return {
    id,
    label,
    value:
      outcome.qualityStatus === "no_target"
        ? `0戦・${quality}`
        : `${outcome.targetCount}戦・勝率 ${formatPercent(outcome.winRate)}・入賞率 ${formatPercent(outcome.podiumRate)}${quality ? `（${quality}）` : ""}`,
  };
}
