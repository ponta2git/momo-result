import { useState } from "react";
import type { RefObject } from "react";

import {
  classificationLabel,
  evidenceStrengthLabel,
  formatDateTime,
  formatDecimal,
  formatInteger,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import { SeriesAnalysisMatchLink } from "@/features/seriesComparison/navigation/SeriesAnalysisMatchLink";
import { useSeriesAnalysisNavigation } from "@/features/seriesComparison/navigation/SeriesAnalysisNavigation";
import type {
  ReviewMatchOrigin,
  ReviewPanel,
  ReviewSection,
} from "@/features/seriesComparison/navigation/useComparisonVisits";
import { SeriesAnalysisQualityAdvisory } from "@/features/seriesComparison/SeriesAnalysisQualityAdvisory";
import type {
  SeriesAnalysisPlaybookCard,
  SeriesAnalysisPlaybookComparison as Comparison,
  SeriesComparisonReviewV3,
} from "@/shared/api/seriesAnalysis";
import { formatSeriesMatchIndex } from "@/shared/domain/matchLabels";
import { MemberSequenceLabel } from "@/shared/matches/MemberSequenceLabel";
import { PlayOrderMark } from "@/shared/matches/PlayOrderMark";
import { cn } from "@/shared/ui/cn";
import { Disclosure } from "@/shared/ui/data/Collapsible";
import { contentText } from "@/shared/ui/typography";

type Evidence = SeriesAnalysisPlaybookCard["evidence"][number];
type Metric = Comparison["metrics"][number];
type Pair = NonNullable<Comparison["examples"]>["supporting"];
type EvidenceSection = { key: ReviewSection; prefix: string };
type EvidenceLinks = {
  dialog: string;
  returned: ReviewMatchOrigin | undefined;
  initialFocus: RefObject<HTMLAnchorElement | null>;
};
type EvidenceNavigation = EvidenceLinks & {
  expanded: ReadonlySet<ReviewPanel>;
  disclosure: (key: ReviewPanel) => { open: boolean; onOpenChange: (open: boolean) => void };
};

const conditions = {
  revenue: "物件収益順位が1.5位以内",
  destination: "目的地への到着が0回",
  assets: "総資産が本人の下位25%相当",
  playOrder: "3戦以上の番手のうち、本人の平均順位が最も悪い番手",
  ginji: "銀次の被害あり",
  recovery: "前戦が3・4位",
  destinationPositive: "目的地に1回以上到着",
  accident: "銀次の被害またはマイナス駅あり",
} satisfies Record<Comparison["category"], string>;

const metrics = {
  "playbook.driver.revenueRankScore": { label: "物件収益順位", direction: "が良い", unit: "位" },
  "playbook.driver.destinationCount": { label: "目的地への到着", direction: "が多い", unit: "回" },
  "playbook.driver.minusStationAvoidance": {
    label: "マイナス駅への停車",
    direction: "が少ない",
    unit: "回",
  },
  "playbook.driver.cardShopCount": { label: "カード売り場の利用", direction: "が多い", unit: "回" },
} satisfies Record<Metric["metricId"], { label: string; direction: string; unit: string }>;

const decisions = {
  selected: "採用",
  weaker: "ほかの指標を優先（同率を含む）",
  below_threshold: "効果量が下限未満",
  non_positive: "想定した向きの平均差なし",
  weak_symptom: "本人基準との差が小さい",
} satisfies Record<Metric["decision"], string>;

const outcomes = {
  win: { positive: "勝利", negative: "非勝利" },
  podium: { positive: "入賞", negative: "下位" },
} satisfies Record<Comparison["split"], Record<keyof Pair, string>>;

const eventSupportLabels = {
  consistent:
    "開催を一つずつ除いても、本人基準との差と両グループの平均差の向きは変わりませんでした。",
  small_group: "比較するグループの少なくとも一方が1戦だけで、開催をまたぐ傾向は確かめられません。",
  event_dependent: "開催を一つずつ除くと、比較できなくなるか、差の向きを保てない場合があります。",
} satisfies Record<NonNullable<Comparison["eventSupport"]>, string>;

const closeMeanFormatter = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 4 });

// Keep close means distinguishable without exposing full floating-point values.
function formatMeans({ positiveMean, negativeMean }: Metric) {
  let positive = formatDecimal(positiveMean);
  let negative = formatDecimal(negativeMean);
  if (positive === negative && positiveMean !== negativeMean) {
    positive = closeMeanFormatter.format(positiveMean);
    negative = closeMeanFormatter.format(negativeMean);
  }
  return {
    positive,
    negative,
    note: positive === negative && positiveMean !== negativeMean ? "（四捨五入で同じ値）" : "",
  };
}

function formatDelta(value: number) {
  if (value === 0) return "0";
  if (formatDecimal(Math.abs(value)) === "0") {
    return value > 0 ? "0より大きく0.01未満" : "−0.01より大きく0未満";
  }
  return formatDecimal(value);
}

function effectLabel(metric: Metric) {
  const effect = formatDelta(metric.effectEstimate);
  const minimum = formatDecimal(metric.minimumEffect);
  if (metric.decision === "below_threshold" && effect === minimum) {
    return `Cliffのδは下限の${minimum}未満`;
  }
  return `Cliffのδ ${effect}（下限 ${minimum}）`;
}

function useEvidenceNavigation(links: EvidenceLinks): EvidenceNavigation {
  const [expanded, setExpanded] = useState<ReadonlySet<ReviewPanel>>(
    () => links.returned?.expanded ?? new Set(),
  );
  return {
    ...links,
    expanded,
    disclosure: (key) => ({
      open: expanded.has(key),
      onOpenChange: (open) => {
        setExpanded((previous) => {
          const next = new Set(previous);
          if (open) next.add(key);
          else next.delete(key);
          return next;
        });
      },
    }),
  };
}

type PlayerEntry = SeriesComparisonReviewV3["playbookByPlayer"][number];

const placements = {
  primary: "最優先の仮説にも掲載",
  secondary: "ほかの仮説にも掲載",
  related: "個人の仮説の関連条件",
  common: "共通欄のみ",
  limit: "個人欄の件数上限外",
} satisfies Record<Exclude<Comparison["status"], "weak_symptom" | "no_driver">, string>;

export function CommonTopicEvidence({
  category,
  entries,
  links,
}: {
  category: Comparison["category"];
  entries: readonly PlayerEntry[];
  links: EvidenceLinks;
}) {
  const navigation = useEvidenceNavigation(links);
  return (
    <div className={cn(contentText.body, "grid min-w-0 gap-5 tabular-nums")}>
      <div>
        <p>比較条件　{conditions[category]}</p>
        <p className={contentText.supporting}>
          試合全体の記録です。行動の順序や勝敗の原因までは分かりません。
        </p>
      </div>
      {entries.map(({ player, comparisons }) => (
        <ConditionEvidence
          comparison={comparisons.find((item) => item.category === category)}
          key={player.memberId}
          links={navigation}
          player={player}
        />
      ))}
    </div>
  );
}

export function SeriesAnalysisReviewEvidence({
  card,
  comparisons,
  links,
}: {
  card: SeriesAnalysisPlaybookCard;
  comparisons: readonly Comparison[];
  links: EvidenceLinks;
}) {
  const navigation = useEvidenceNavigation(links);
  const comparisonFor = (category: Comparison["category"]) =>
    comparisons.find((comparison) => comparison.category === category);
  return (
    <div className="grid min-w-0 gap-2 tabular-nums">
      <ConditionEvidence card={card} comparison={comparisonFor(card.category)} links={navigation} />
      {card.relatedCategories.length > 0 ? (
        <Disclosure
          {...navigation.disclosure("related")}
          panelPadding="sm"
          summary={`同じ行動を試せるほかの条件（${card.relatedCategories.length}件）`}
        >
          <div className="grid gap-4">
            <p className={contentText.supporting}>
              代表条件とほかの条件を合わせて、重複を除くと全
              {formatInteger(card.conditionCoverage.distinctMatchCount)}戦。うち
              {formatInteger(card.conditionCoverage.overlappingMatchCount)}
              戦が複数の条件に当てはまります。
            </p>
            {card.relatedCategories.map((category) => (
              <ConditionEvidence
                comparison={comparisonFor(category)}
                key={category}
                links={navigation}
              />
            ))}
          </div>
        </Disclosure>
      ) : null}
    </div>
  );
}

function ConditionEvidence({
  card,
  comparison,
  links,
  player,
}: {
  card?: SeriesAnalysisPlaybookCard;
  player?: PlayerEntry["player"];
  comparison: Comparison | undefined;
  links: EvidenceNavigation;
}) {
  const selected = comparison?.metrics.find((metric) => metric.decision === "selected");
  if (
    !comparison?.examples ||
    !selected ||
    !comparison.classification ||
    comparison.status === "no_driver" ||
    comparison.status === "weak_symptom"
  ) {
    return <p>{player ? `${player.displayName}の` : ""}条件別の比較を表示できません。</p>;
  }
  const {
    category,
    classification,
    eventCount,
    eventSupport,
    examples,
    negative,
    playOrder,
    positive,
    sharedWithRepresentative,
    split,
  } = comparison;
  const condition =
    category === "playOrder" && playOrder !== null
      ? `${playOrder}番手（本人の平均順位が最も低い番手）`
      : conditions[category];
  const groups = outcomes[split];
  const { direction, label, unit } = metrics[selected.metricId];
  const means = formatMeans(selected);
  const section: EvidenceSection = player
    ? { key: `member:${player.memberId}`, prefix: `${player.displayName}の` }
    : { key: category, prefix: "" };
  return (
    <section aria-label={player?.displayName ?? condition} className="grid min-w-0 gap-1">
      {player ? (
        <>
          <h3 className={cn(contentText.heading, "flex flex-wrap items-center gap-x-2")}>
            <MemberSequenceLabel memberId={player.memberId} accent={playOrder === null}>
              {player.displayName}
            </MemberSequenceLabel>
            {playOrder === null ? null : <PlayOrderMark playOrder={playOrder} />}
            <span>{classificationLabel(classification)}</span>
          </h3>
          <p className={contentText.supporting}>{placements[comparison.status]}</p>
        </>
      ) : (
        <h3 className={contentText.heading}>
          {card?.relatedCategories.length ? "代表条件・" : null}
          {condition}
          {card ? null : `・${classificationLabel(classification)}`}
        </h3>
      )}
      <p>
        {groups.positive}した試合の方が{label}
        {direction}傾向がありました。
      </p>
      <p>
        {groups.positive}
        {positive.count}戦で平均{means.positive}
        {unit}、{groups.negative}
        {negative.count}戦で平均{means.negative}
        {unit}（{eventCount}開催）{means.note}
      </p>
      {card ? (
        <p className={contentText.supporting}>
          試合全体の記録です。行動の順序や勝敗の原因までは分かりません。
        </p>
      ) : (
        <>
          {player || sharedWithRepresentative === null ? null : (
            <p className={contentText.supporting}>
              代表条件と重なる試合は{formatInteger(sharedWithRepresentative)}戦です。
            </p>
          )}
          <p>本人基準との差 {symptomDifference(comparison.symptomDifference, split === "win")}</p>
          {eventSupport && !player ? (
            <p className={contentText.supporting}>{eventSupportLabels[eventSupport]}</p>
          ) : null}
        </>
      )}
      <ExampleDisclosure
        examples={examples}
        groups={groups}
        links={links}
        section={section}
        selected={selected}
      />
      <Disclosure
        {...links.disclosure(`metrics:${section.key}`)}
        ariaLabel={`${section.prefix}指標の採用理由と確からしさ`}
        panelPadding="xs"
        summary="指標の採用理由と確からしさ"
      >
        <div className="grid gap-3">
          <p>
            次の観点で平均差があり、効果量（Cliffのδ）が下限を満たす指標のうち、効果量が最大のものを選びます。
          </p>
          <p className={contentText.supporting}>
            δは両グループの試合を1戦ずつ組み合わせたとき、想定した向きの組の割合から逆向きの組の割合を引いた値です。
          </p>
          {comparison.metrics.map((metric) => (
            <MetricDecision groups={groups} key={metric.metricId} metric={metric} />
          ))}
          {player && eventSupport ? (
            <p className={contentText.supporting}>{eventSupportLabels[eventSupport]}</p>
          ) : null}
          {card ? <CardEvidence card={card} /> : null}
          <WithinEventComparison groups={groups} metric={selected} />
          <div>
            <h4 className={contentText.heading}>銀次の被害かマイナス駅があった試合</h4>
            {(["positive", "negative"] as const).map((side) => (
              <p key={side}>
                {groups[side]}・銀次のみ{comparison[side].ginjiOnly}戦、マイナス駅のみ
                {comparison[side].minusOnly}戦、両方{comparison[side].both}戦
              </p>
            ))}
            <p className={contentText.supporting}>銀次の被害は行動を選ぶ指標に含めていません。</p>
          </div>
        </div>
      </Disclosure>
    </section>
  );
}

function ExampleDisclosure({
  examples,
  groups,
  links,
  section,
  selected,
}: {
  examples: NonNullable<Comparison["examples"]>;
  groups: (typeof outcomes)[Comparison["split"]];
  links: EvidenceNavigation;
  section: EvidenceSection;
  selected: Metric;
}) {
  const { label } = metrics[selected.metricId];
  return (
    <Disclosure
      {...links.disclosure(`matches:${section.key}`)}
      ariaLabel={`${section.prefix}根拠と反例の試合`}
      panelPadding="xs"
      summary="根拠と反例の試合"
    >
      <div className="grid gap-3">
        <div>
          <h4 className={contentText.heading}>
            {label}を比べた全{formatInteger(selected.pairs.total)}組
          </h4>
          <p>{pairBreakdown(selected.pairs)}</p>
          <p className={contentText.supporting}>
            {groups.positive}と{groups.negative}
            から1戦ずつ選んだ全組です。同じ試合が複数の組に入ることがあります。
          </p>
        </div>
        <MatchPair
          section={section}
          kind="supporting"
          links={links}
          metric={selected}
          pair={examples.supporting}
        />
        {examples.counter ? (
          <MatchPair
            section={section}
            kind="counter"
            links={links}
            metric={selected}
            pair={examples.counter}
          />
        ) : (
          <p>この条件で差が逆向きになる試合の組はありません。</p>
        )}
        <p className={contentText.supporting}>
          それぞれの組は、両グループの中央値に近い試合から選んでいます。
        </p>
      </div>
    </Disclosure>
  );
}

function pairBreakdown({ favorable, tied, unfavorable }: Metric["pairs"]) {
  return `傾向に沿う${formatInteger(favorable)}組、同値${formatInteger(tied)}組、逆向き${formatInteger(unfavorable)}組`;
}

function WithinEventComparison({
  groups,
  metric,
}: {
  groups: (typeof outcomes)[Comparison["split"]];
  metric: Metric;
}) {
  const { withinEventPairs, withinEventEffect, eventDirections } = metric;
  return (
    <div>
      <h4 className={contentText.heading}>{metrics[metric.metricId].label}を同じ開催内で比較</h4>
      {withinEventEffect === null ? (
        <p>
          {groups.positive}と{groups.negative}が両方ある開催がなく、比較できません。
        </p>
      ) : (
        <>
          <p>
            全{formatInteger(withinEventPairs.total)}組のうち、{pairBreakdown(withinEventPairs)}
            （Cliffのδ {formatDelta(withinEventEffect)}）
          </p>
          <p>
            比較できた{formatInteger(eventDirections.total)}開催のうち、開催ごとのδが正の開催は
            {formatInteger(eventDirections.favorable)}件、ゼロは
            {formatInteger(eventDirections.tied)}件、負は
            {formatInteger(eventDirections.unfavorable)}件です。
          </p>
        </>
      )}
      <p className={contentText.supporting}>
        同じ開催内での比較は参考情報です。開催を一つずつ除いて傾向を確かめる判定には使いません。
      </p>
    </div>
  );
}

function MetricDecision({
  groups,
  metric,
}: {
  groups: (typeof outcomes)[Comparison["split"]];
  metric: Metric;
}) {
  const { direction, label, unit } = metrics[metric.metricId];
  const means = formatMeans(metric);
  return (
    <div>
      <p>
        {groups.positive}時に{label}
        {direction}か
      </p>
      {metric.decision === "selected" ? null : (
        <p>
          {groups.positive}平均{means.positive}
          {unit}、{groups.negative}平均{means.negative}
          {unit}
          {means.note}
        </p>
      )}
      <p className={contentText.supporting}>
        {decisions[metric.decision]}・{effectLabel(metric)}
      </p>
    </div>
  );
}

function MatchPair({
  section,
  kind,
  links,
  metric,
  pair,
}: {
  section: EvidenceSection;
  kind: ReviewMatchOrigin["pair"];
  links: EvidenceNavigation;
  metric: Metric;
  pair: Pair;
}) {
  const navigation = useSeriesAnalysisNavigation();
  const { label, unit } = metrics[metric.metricId];
  const returned = links.returned;
  return (
    <div className="grid gap-1">
      <h4 className={contentText.heading}>{kind === "supporting" ? "傾向に沿う例" : "反例"}</h4>
      {(["positive", "negative"] as const).map((side) => {
        const example = pair[side];
        const restore =
          returned?.section === section.key && returned.pair === kind && returned.side === side;
        const match = formatSeriesMatchIndex(example.matchIndex);
        return (
          <div className="flex items-center gap-3" key={example.matchId}>
            <SeriesAnalysisMatchLink
              ariaLabel={`${section.prefix}${match}の試合結果を開く`}
              matchId={example.matchId}
              presentation="text"
              ref={restore ? links.initialFocus : undefined}
              onNavigate={() =>
                navigation?.rememberReviewMatch({
                  dialog: links.dialog,
                  section: section.key,
                  pair: kind,
                  side,
                  expanded: links.expanded,
                })
              }
            >
              <span className="whitespace-nowrap">{match}</span>
            </SeriesAnalysisMatchLink>
            <div className="min-w-0">
              <p>
                結果{example.rank}位・{label}
                {formatDecimal(example.value)}
                {unit}
              </p>
              <p className={contentText.supporting}>{formatDateTime(example.playedAt)}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function evidenceCountLabel(evidence: Evidence, target: number) {
  if (evidence.targetCount !== target) return `対象${evidence.targetCount}戦`;
  if (evidence.denominator !== target) return `本人基準${evidence.denominator}戦`;
  return null;
}

function symptomDifference(value: number, winRate: boolean) {
  const sign = value > 0 ? "＋" : "";
  return winRate
    ? `勝率${sign}${formatDecimal(value * 100)}ポイント`
    : `順位スコア${sign}${formatDecimal(value)}（高いほど上位）`;
}

function evidenceValue(evidence: Evidence) {
  const { value, unit } = evidence;
  if (!("effectEstimate" in evidence)) return symptomDifference(value, unit === "rate");
  const formatted =
    value !== 0 && formatDecimal(Math.abs(value)) === "0" ? String(value) : formatDecimal(value);
  if (unit === "count") return `${formatted}回`;
  return `${value > 0 ? "＋" : ""}${formatted}（高いほど上位）`;
}

function CardEvidence({ card }: { card: SeriesAnalysisPlaybookCard }) {
  const [, driver] = card.evidence;
  return (
    <div className="grid gap-1">
      {card.evidence.map((evidence) => {
        const count = evidenceCountLabel(evidence, card.targetCount);
        return (
          <p key={evidence.metricId}>
            {evidence.label} {evidenceValue(evidence)}
            {count ? <span className={cn(contentText.supporting, "ml-2")}>{count}</span> : null}
            {evidence.qualityStatus === card.qualityStatus ? null : (
              <span className="ml-2 empty:hidden">
                <SeriesAnalysisQualityAdvisory status={evidence.qualityStatus} />
              </span>
            )}
          </p>
        );
      })}
      {driver.method ? (
        <p className={contentText.supporting}>
          開催をまたぐ組も含めた全組でのCliffのδの95%区間は{formatDecimal(driver.confidenceLow)}〜
          {formatDecimal(driver.confidenceHigh)}です（開催単位の再標本化）。
        </p>
      ) : null}
      {driver.stability === null ? null : (
        <p className={contentText.supporting}>
          開催を一つずつ除いたときの本人基準との差の安定度（0〜1） {formatDecimal(driver.stability)}
        </p>
      )}
      <p className={contentText.supporting}>
        ぶれにくさ {evidenceStrengthLabel(card.stabilityBand)}
      </p>
    </div>
  );
}
