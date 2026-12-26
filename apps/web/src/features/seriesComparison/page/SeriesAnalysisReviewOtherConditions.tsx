import { useId } from "react";

import {
  classificationLabel,
  formatInteger,
  playbookConditions,
  playbookMetrics,
  playbookOutcomes,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import type {
  SeriesAnalysisPlaybookComparison as Comparison,
  SeriesAnalysisPlaybookUncompared as Uncompared,
  SeriesComparisonReviewV3,
} from "@/shared/api/seriesAnalysis";
import { PlayOrderMark } from "@/shared/matches/PlayOrderMark";
import { Button } from "@/shared/ui/actions/Button";
import { FactList } from "@/shared/ui/data/FactList";
import type { FactListItem } from "@/shared/ui/data/FactList";
import { Dialog } from "@/shared/ui/feedback/Dialog";
import { contentText } from "@/shared/ui/typography";

type OtherConditionsProps = {
  entry: SeriesComparisonReviewV3["playbookByPlayer"][number];
  topics: SeriesComparisonReviewV3["commonPlaybookTopics"];
};

const uncomparedReasons = {
  no_matches: "該当する試合は0戦です。",
  too_few: "比較には3戦以上必要です。",
  one_sided: "結果が一方のグループに限られます。",
  insufficient_orders: "3戦以上ある番手が2つに満たず、番手を比べられません。",
  tied_orders: "3戦以上ある番手のうち、平均順位が最も悪い番手が複数あります。",
} satisfies Record<Uncompared["reason"], string>;

function conditionLabel({ category, playOrder }: Comparison | Uncompared) {
  if (category !== "playOrder") return playbookConditions[category];
  if (playOrder === null) return "番手";
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      <PlayOrderMark playOrder={playOrder} />
      <span>{playbookConditions.playOrder}</span>
    </span>
  );
}

function conditionFact(item: Comparison | Uncompared, reason: string): FactListItem {
  const groups = playbookOutcomes[item.split];
  const [positive, negative] =
    "reason" in item
      ? [item.positiveCount, item.negativeCount]
      : [item.positive.count, item.negative.count];
  const counts =
    positive === null || negative === null || ("reason" in item && item.reason === "no_matches")
      ? ""
      : `${groups.positive}${formatInteger(positive)}戦、${groups.negative}${formatInteger(negative)}戦。`;
  return { id: item.category, label: conditionLabel(item), value: counts + reason };
}

function conditionGroups({ entry, topics }: OtherConditionsProps) {
  const limited: FactListItem[] = [];
  const skipped: FactListItem[] = [];
  for (const item of entry.comparisons) {
    switch (item.status) {
      case "limit": {
        // A common topic can still contain a player whose fourth action did not fit.
        if (
          topics.some(
            ({ category, playerIds }) =>
              category === item.category && playerIds.includes(entry.player.memberId),
          )
        )
          break;
        const metric = item.metrics.find(({ decision }) => decision === "selected");
        const reason =
          metric && item.classification
            ? `${playbookMetrics[metric.metricId].label}を採用（${classificationLabel(item.classification)}）。`
            : "個人の仮説は3件まで表示します。";
        limited.push(conditionFact(item, reason));
        break;
      }
      case "weak_symptom": {
        const measure = item.split === "win" ? "勝率" : "順位スコア";
        skipped.push(
          conditionFact(
            item,
            `試合数を考慮すると、選択範囲全体での本人の${measure}との差が小さいためです。`,
          ),
        );
        break;
      }
      case "no_driver":
        skipped.push(
          conditionFact(item, "平均差の向きと効果量の両方で基準を満たす指標がありません。"),
        );
        break;
      case "primary":
      case "secondary":
      case "related":
      case "common":
        break;
    }
  }
  return [
    { title: "採用したが個人欄の上限を超えた条件", summary: "上限外", items: limited },
    { title: "比較して見送った条件", summary: "見送り", items: skipped },
    {
      title: "比較できなかった条件",
      summary: "未比較",
      items: entry.uncompared.map((item) => conditionFact(item, uncomparedReasons[item.reason])),
    },
  ].filter(({ items }) => items.length > 0);
}

export function OtherConditionsDialog(props: OtherConditionsProps) {
  const summaryId = useId();
  const groups = conditionGroups(props);
  if (groups.length === 0) return null;
  const title = `${props.entry.player.displayName}の仮説に含まれない条件`;
  return (
    <div className="grid min-w-0 justify-items-start gap-1">
      <Dialog
        title={title}
        trigger={
          <Button aria-describedby={summaryId} aria-label={title} size="sm" variant="quiet">
            仮説に含まれない条件
          </Button>
        }
      >
        <div className="grid gap-5">
          {groups.map((group) => (
            <section className="grid gap-2" key={group.title}>
              <h3 className={contentText.heading}>
                {group.title}（{group.items.length}件）
              </h3>
              <FactList ariaLabel={group.title} items={group.items} />
            </section>
          ))}
        </div>
      </Dialog>
      <p className={contentText.supporting} id={summaryId}>
        {groups.map(({ summary, items }) => `${summary}${items.length}件`).join("・")}
      </p>
    </div>
  );
}
