import { Link, useLocation } from "react-router";

import type { SeriesAnalysisViewId } from "@/features/seriesComparison/model/seriesAnalysisSelection";
import { isSeriesAnalysisViewId } from "@/features/seriesComparison/model/seriesAnalysisSelection";
import { useSeriesAnalysisNavigation } from "@/features/seriesComparison/navigation/SeriesAnalysisNavigation";
import { buildSeriesAnalysisSearchParams } from "@/features/seriesComparison/navigation/seriesAnalysisUrl";
import { useSeriesAnalysisLocationRequest } from "@/features/seriesComparison/navigation/useSeriesAnalysisLocationState";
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
const holdSections = [{ id: revenueOutcomeId, label: "物件収益と最終順位" }, destinationOutcome];

const analysisViews = [
  {
    id: "overview",
    label: "今の差",
    sections: [
      { id: "metric-basic", label: "順位" },
      { id: "metric-player-radar", label: "レーダー比較" },
      { id: "metric-crown-certainty", label: "首位の確からしさ" },
      { id: "metric-head-to-head", label: "直接対決" },
      { id: "metric-rate", label: "安定性" },
    ],
  },
  {
    id: "drivers",
    label: "勝因候補",
    sections: [
      { id: "metric-money", label: "資産の残し方" },
      { id: revenueOutcomeId, label: "物件収益と勝ち" },
      destinationOutcome,
      { id: "metric-strategy-scatter", label: "試合ごとの資産と収益" },
      { id: "metric-expected-rank-gap", label: "見込みとの差" },
    ],
  },
  {
    id: "flow",
    label: "推移",
    sections: [
      { id: "metric-match-digest", label: "最近の試合" },
      { id: "metric-recent-form", label: "直近" },
      { id: "metric-momentum-switch", label: "切り替え" },
      { id: "metric-match-no", label: "第n試合傾向" },
    ],
  },
  {
    id: "context",
    label: "条件別",
    sections: [
      { id: "metric-play-order", label: "番手" },
      { id: "metric-owner", label: "オーナー" },
      { id: "metric-card-shop-destination", label: "売り場×目的地" },
      { id: "metric-ginji", label: "スリの銀次" },
    ],
  },
] satisfies AnalysisViewDefinition[];

/** The analysis tabs and their table of contents are fixed by the URL, so loading keeps them. */
export const analysisViewLabels = analysisViews.map(({ id, label }) => ({ id, label }));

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
      <ol className="flex min-w-0 flex-1 [scrollbar-width:thin] gap-x-2 overflow-x-auto">
        <SectionLinks sections={definition.sections} />
      </ol>
    </nav>
  );
}

export function HoldAnalysisLinks() {
  const { selection } = useSeriesAnalysisLocationRequest();
  const search = buildSeriesAnalysisSearchParams({ ...selection, view: "drivers" });
  const label = "選択範囲の全試合を分析";
  return (
    <nav aria-label={label}>
      <h4 className={contentText.heading}>{label}</h4>
      <ul className="flex flex-wrap gap-x-4">
        <SectionLinks sections={holdSections} search={`?${search}`} />
      </ul>
    </nav>
  );
}

function SectionLinks({
  sections,
  search,
}: {
  sections: AnalysisViewDefinition["sections"];
  search?: string;
}) {
  const location = useLocation();
  const navigation = useSeriesAnalysisNavigation();
  return sections.map((section) => (
    <li className="shrink-0" key={section.id}>
      <Link
        id={`analysis-toc-${section.id}`}
        className="inline-flex min-h-11 shrink-0 items-center whitespace-nowrap text-text-secondary underline decoration-border-strong underline-offset-4 hover:text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action"
        to={{
          pathname: location.pathname,
          search: search ?? location.search,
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
