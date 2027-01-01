import { Link, useLocation } from "react-router";

import { gapItemAnchor } from "@/features/seriesComparison/model/expectedRankGapPresentation";
import type { ReviewTopic } from "@/features/seriesComparison/model/reviewFigure";
import type { SeriesAnalysisViewId } from "@/features/seriesComparison/model/seriesAnalysisSelection";
import { isSeriesAnalysisViewId } from "@/features/seriesComparison/model/seriesAnalysisSelection";
import { useSeriesAnalysisNavigation } from "@/features/seriesComparison/navigation/SeriesAnalysisNavigation";
import { buildSeriesAnalysisSearchParams } from "@/features/seriesComparison/navigation/seriesAnalysisUrl";
import { useSeriesAnalysisLocationRequest } from "@/features/seriesComparison/navigation/useSeriesAnalysisLocationState";
import { isFixedMemberId } from "@/shared/domain/members";
import { cn } from "@/shared/ui/cn";
import { TabsList, TabsRoot, TabsTab } from "@/shared/ui/forms/Tabs";
import { contentText } from "@/shared/ui/typography";

type AnalysisViewId = Exclude<SeriesAnalysisViewId, "review" | "outlook">;

type AnalysisViewDefinition = {
  id: AnalysisViewId;
  label: string;
  sections: Array<{ id: string; label: string }>;
};

type PurposeId = "analysis" | "review" | "outlook";

const revenueOutcomeId = "metric-revenue-outcome";
const destinationOutcome = { id: "metric-destination-outcome", label: "目的地と順位" };
const relatedSections = {
  R: { view: "drivers", id: revenueOutcomeId, label: "物件収益と最終順位" },
  D: { view: "drivers", id: destinationOutcome.id, label: "目的地到着と順位" },
  assets: { view: "drivers", id: "metric-money", label: "資産の残し方と分布" },
  order: { view: "context", id: "metric-play-order", label: "番手別の成績" },
  ginji: { view: "context", id: "metric-ginji", label: "スリの銀次の被害と成績" },
  momentum: { view: "flow", id: "metric-momentum-switch", label: "前戦からの順位の切り替わり" },
  shopArrival: {
    view: "context",
    id: "metric-card-shop-destination",
    label: "売り場への停車と目的地到着の有無",
  },
  opponent: { view: "overview", id: "metric-head-to-head", label: "最終順位での直接対決" },
} satisfies Record<
  Exclude<ReviewTopic, "M" | "S">,
  { view: AnalysisViewId; id: string; label: string }
>;
const holdSections = [relatedSections.R, { ...relatedSections.D, label: destinationOutcome.label }];

function relatedSection(topic: ReviewTopic, memberId: string) {
  if (topic !== "M" && topic !== "S") return relatedSections[topic];
  const minus = topic === "M";
  return {
    id: gapItemAnchor(minus ? "minus_station" : "card_shop", memberId),
    label: minus ? "マイナス駅の有無と見込みとの差" : "売り場の停車回数と見込みとの差",
    view: "drivers" as const,
    expectedRankGapMemberId: memberId,
  };
}

const analysisViews = [
  {
    id: "overview",
    label: "今の差",
    sections: [
      { id: "metric-basic", label: "順位" },
      { id: "metric-player-radar", label: "レーダー比較" },
      { id: "metric-crown-certainty", label: "王座の確からしさ" },
      { id: relatedSections.opponent.id, label: "直接対決" },
      { id: "metric-rate", label: "安定性" },
    ],
  },
  {
    id: "drivers",
    label: "勝因候補",
    sections: [
      { id: relatedSections.assets.id, label: "資産の残し方" },
      { id: revenueOutcomeId, label: relatedSections.R.label },
      destinationOutcome,
      { id: "metric-strategy-scatter", label: "試合ごとの資産と収益" },
      { id: "metric-expected-rank-gap", label: "見込みとの差" },
    ],
  },
  {
    id: "flow",
    label: "推移",
    sections: [
      { id: "metric-match-digest", label: "荒れ方と直近の試合" },
      { id: "metric-recent-form", label: "順位の推移" },
      { id: relatedSections.momentum.id, label: "順位の切り替わり" },
      { id: "metric-match-no", label: "開催内の試合順" },
    ],
  },
  {
    id: "context",
    label: "条件別",
    sections: [
      { id: relatedSections.order.id, label: "番手" },
      { id: "metric-owner", label: "オーナー" },
      { id: relatedSections.shopArrival.id, label: "売り場×目的地" },
      { id: relatedSections.ginji.id, label: "スリの銀次" },
    ],
  },
] satisfies AnalysisViewDefinition[];

/** The analysis tabs and their table of contents are fixed by the URL, so loading keeps them. */
export const analysisViewLabels = analysisViews.map(({ id, label }) => ({ id, label }));
export const sectionLinkSlotClass =
  "inline-flex min-h-11 min-w-11 max-w-full items-center justify-center";

export function analysisViewSections(
  view: AnalysisViewId,
): ReadonlyArray<{ id: string; label: string }> {
  return analysisViews.find((item) => item.id === view)?.sections ?? [];
}

export function purposeTabId(purpose: PurposeId): string {
  return `series-comparison-purpose-tab-${purpose}`;
}

export function purposePanelId(purpose: PurposeId): string {
  return `series-comparison-purpose-panel-${purpose}`;
}

export function analysisTabId(view: AnalysisViewId): string {
  return `series-comparison-tab-${view}`;
}

export function analysisPanelId(view: AnalysisViewId): string {
  return `series-comparison-view-${view}`;
}

export function PurposeTabs({
  activeView,
  onViewChange,
}: {
  activeView: SeriesAnalysisViewId;
  onViewChange: (view: SeriesAnalysisViewId) => void;
}) {
  const activePurpose: PurposeId =
    activeView === "review" || activeView === "outlook" ? activeView : "analysis";
  return (
    <TabsRoot
      value={activePurpose}
      onValueChange={(value) => {
        if (value === "review" || value === "outlook") {
          onViewChange(value);
        } else if (value === "analysis") {
          onViewChange("overview");
        }
      }}
    >
      <TabsList activateOnFocus={false} aria-label="戦績比較の目的" variant="filled" wrap>
        <TabsTab
          aria-controls={purposePanelId("review")}
          id={purposeTabId("review")}
          value="review"
        >
          次戦に備える
        </TabsTab>
        <TabsTab
          aria-controls={purposePanelId("analysis")}
          id={purposeTabId("analysis")}
          value="analysis"
        >
          分析する
        </TabsTab>
        <TabsTab
          aria-controls={purposePanelId("outlook")}
          id={purposeTabId("outlook")}
          value="outlook"
        >
          見通しを試す
        </TabsTab>
      </TabsList>
    </TabsRoot>
  );
}

export function AnalysisTabs({
  activeView,
  onViewChange,
}: {
  activeView: AnalysisViewId;
  onViewChange: (view: SeriesAnalysisViewId) => void;
}) {
  return (
    <TabsRoot
      value={activeView}
      onValueChange={(value) => {
        if (
          typeof value === "string" &&
          isSeriesAnalysisViewId(value) &&
          value !== "review" &&
          value !== "outlook"
        ) {
          onViewChange(value);
        }
      }}
    >
      <TabsList activateOnFocus={false} aria-label="分析の切り口" variant="underline" wrap={false}>
        {analysisViews.map((item) => (
          <TabsTab
            aria-controls={analysisPanelId(item.id)}
            id={analysisTabId(item.id)}
            key={item.id}
            value={item.id}
          >
            {item.label}
          </TabsTab>
        ))}
      </TabsList>
    </TabsRoot>
  );
}

export function AnalysisTableOfContents({ view }: { view: AnalysisViewId }) {
  const definition = analysisViews.find((item) => item.id === view);
  if (!definition) return null;
  return (
    <nav aria-label={`${definition.label}の目次`} className="min-w-0 py-1 text-sm">
      <ol className="flex min-w-0 flex-wrap gap-x-4">
        <SectionLinks sections={definition.sections} />
      </ol>
    </nav>
  );
}

export function ReviewAnalysisLinks({
  identity,
  memberId,
  topics,
  matchCount,
}: {
  identity: string;
  memberId: string;
  topics?: ReviewTopic[];
  matchCount: number;
}) {
  const { selection } = useSeriesAnalysisLocationRequest();
  if (topics && !isFixedMemberId(memberId)) return null;
  const heading = topics ? "選択範囲の全試合で確かめる" : "選択範囲の全試合を分析";
  const targets = topics ? topics.map((topic) => relatedSection(topic, memberId)) : holdSections;
  const sections = targets.map(({ id, label, ...target }) => ({
    id,
    label,
    search: buildSeriesAnalysisSearchParams({ ...selection, ...target }).toString(),
  }));
  if (sections.length === 0) return null;
  return (
    <nav aria-label={heading} className="min-w-0">
      <h4 className={contentText.heading}>
        {heading}
        <span className={contentText.supporting}>（{matchCount}戦）</span>
      </h4>
      <ul className="flex flex-wrap gap-x-4">
        <SectionLinks sections={sections} origin={encodeURIComponent(identity)} />
      </ul>
      {topics?.includes("R") && (
        <p className={contentText.supporting}>
          収益順位の対応表では、物件収益が同額なら平均順位を四捨五入して行を決めます。
        </p>
      )}
      {(topics?.includes("M") || topics?.includes("S")) && (
        <p className={contentText.supporting}>
          本人の実際の順位を、物件収益順位と目的地への到着回数から見込まれる順位と比べます。
        </p>
      )}
    </nav>
  );
}

function SectionLinks({
  sections,
  origin,
}: {
  sections: Array<{ id: string; label: string; search?: string }>;
  origin?: string;
}) {
  const location = useLocation();
  const navigation = useSeriesAnalysisNavigation();
  return sections.map((section) => (
    <li className="max-w-full" key={section.id}>
      <Link
        id={origin ? `review-link-${origin}-${section.id}` : `analysis-toc-${section.id}`}
        className={cn(
          sectionLinkSlotClass,
          "text-text-secondary underline decoration-border-strong underline-offset-4 hover:text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action",
        )}
        to={{
          pathname: location.pathname,
          search: section.search ?? location.search,
          hash: `#${section.id}`,
        }}
        onClick={(event) => {
          if (
            !event.defaultPrevented &&
            event.button === 0 &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey
          )
            navigation?.rememberOrigin(event.currentTarget.id);
        }}
      >
        {section.label}
      </Link>
    </li>
  ));
}
