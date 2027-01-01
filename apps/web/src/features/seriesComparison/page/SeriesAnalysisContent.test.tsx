import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { MemoryRouter } from "react-router";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { SeriesAnalysisDisplayBundle } from "@/features/seriesComparison/model/seriesAnalysisDisplayBundle";
import type { SeriesAnalysisViewId } from "@/features/seriesComparison/model/seriesAnalysisSelection";
import { SeriesAnalysisNavigation } from "@/features/seriesComparison/navigation/SeriesAnalysisNavigation";
import { SeriesAnalysisContent } from "@/features/seriesComparison/page/SeriesAnalysisContent";
import type {
  SeriesAnalysisMatchContextV3,
  SeriesComparisonAggregate,
} from "@/shared/api/seriesAnalysis";
import { setupMsw } from "@/test/msw/lifecycle";
import {
  makeFourPlayerSeriesAnalysisReview,
  makeSeriesAnalysisReview,
  makeOwnerComparisonAggregate,
  makeSeriesAnalysisAggregate,
  makeFourPlayerSeriesAnalysisMatchContext,
} from "@/test/msw/seriesAnalysisFixtures";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";

setupMsw();

// Navigation assertions start after real lazy view modules are available.
beforeAll(() =>
  Promise.all([
    import("@/features/seriesComparison/page/SeriesAnalysisContextView"),
    import("@/features/seriesComparison/page/SeriesAnalysisOverviewView"),
  ]),
);

type AnalysisViewId = Exclude<SeriesAnalysisViewId, "review" | "outlook">;

function analysisBundle(
  aggregate: SeriesComparisonAggregate,
  view: AnalysisViewId,
  matchContext?: SeriesAnalysisMatchContextV3,
): SeriesAnalysisDisplayBundle {
  return { aggregate, kind: "analysis", matchContext, view };
}

function reviewBundle(
  review: ReturnType<typeof makeSeriesAnalysisReview>,
): SeriesAnalysisDisplayBundle {
  return { kind: "review", view: "review", review, matchContext: undefined };
}

function renderContent(
  initial: SeriesAnalysisDisplayBundle,
  path = "/analytics/series?gameTitleId=gt_momotetsu_2",
) {
  const client = createTestQueryClient();
  const props = {
    onArtifactExpired: vi.fn(),
    onClearFocusedMatch: vi.fn(),
    onFocusMatch: vi.fn(),
    onViewChange: vi.fn(),
  };
  const content = (bundle: SeriesAnalysisDisplayBundle) => (
    <SeriesAnalysisContent {...props} bundle={bundle} />
  );
  const { rerender } = render(content(initial), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <SeriesAnalysisNavigation>{children}</SeriesAnalysisNavigation>
        </MemoryRouter>
      </QueryClientProvider>
    ),
  });
  return {
    onViewChange: props.onViewChange,
    rerender: (bundle: SeriesAnalysisDisplayBundle) => rerender(content(bundle)),
  };
}

describe("SeriesAnalysisContent", () => {
  it("closes review evidence when its displayed scope changes instead of retargeting an open dialog", async () => {
    const user = userEvent.setup();
    const review = makeSeriesAnalysisReview();
    const { rerender } = renderContent(reviewBundle(review));
    const purpose = screen.getByRole("tab", { name: "次戦に備える" });
    await user.click(screen.getByRole("button", { name: "根拠と反例" }));
    expect(screen.getByRole("dialog", { name: "根拠と反例" })).toBeInTheDocument();
    rerender(
      reviewBundle({
        ...review,
        scope: { ...review.scope, kind: "season", seasonMasterId: "season-next" },
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("tab", { name: "次戦に備える" })).toBe(purpose);
  });

  it("keeps the same owner's focus when the match changes and when returning to the context view", async () => {
    const user = userEvent.setup();
    const aggregate = makeOwnerComparisonAggregate();
    const context = makeFourPlayerSeriesAnalysisMatchContext({
      ownerMemberId: "member_akane_mami",
    });
    context.scope = aggregate.scope;
    const nextContext = makeFourPlayerSeriesAnalysisMatchContext({
      matchId: "match-13",
      matchIndex: 13,
      ownerMemberId: "member_akane_mami",
    });
    nextContext.scope = aggregate.scope;
    const { rerender, onViewChange } = renderContent(analysisBundle(aggregate, "context", context));
    expect(
      await screen.findByRole("columnheader", { name: /あかねまみ.*この試合のオーナー/u }),
    ).toHaveAttribute("data-highlighted", "true");
    expect(screen.getByRole("link", { name: "第12戦の試合結果を見る" })).toBeInTheDocument();

    rerender(analysisBundle(aggregate, "context", nextContext));
    expect(
      await screen.findByRole("columnheader", { name: /あかねまみ.*この試合のオーナー/u }),
    ).toHaveAttribute("data-highlighted", "true");
    expect(screen.getByRole("link", { name: "第13戦の試合結果を見る" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "第12戦の試合結果を見る" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "今の差" }));
    expect(onViewChange).toHaveBeenLastCalledWith("overview");
    rerender(analysisBundle(aggregate, "overview", nextContext));
    expect(screen.getByRole("tab", { name: "今の差" })).toHaveFocus();
    expect(screen.queryByText("この試合のオーナー")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "第13戦の試合結果を見る" })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "条件別" }));
    expect(onViewChange).toHaveBeenLastCalledWith("context");
    rerender(analysisBundle(aggregate, "context", nextContext));
    expect(
      await screen.findByRole("columnheader", { name: /あかねまみ.*この試合のオーナー/u }),
    ).toHaveAttribute("data-highlighted", "true");
    expect(screen.getByRole("tab", { name: "条件別" })).toHaveFocus();
    expect(screen.getByRole("link", { name: "第13戦の試合結果を見る" })).toBeInTheDocument();
  });

  it("selects the player from the outlook link even when a reading is not available", () => {
    const review = makeFourPlayerSeriesAnalysisReview();
    review.players = review.players.map((player) =>
      player.memberId === "member_ponta"
        ? { ...player, status: "not_generated", current: null }
        : player,
    );
    renderContent(reviewBundle(review), "/analytics/series#review-member-member_ponta");
    expect(screen.getByRole("tab", { name: "ぽんた" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "今の差を見る" })).toBeVisible();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("keeps analysis and its controls usable with a malformed section fragment", async () => {
    const user = userEvent.setup();
    renderContent(
      analysisBundle(makeSeriesAnalysisAggregate(), "overview"),
      "/analytics/series#%E0%A4%A",
    );
    expect(await screen.findByRole("heading", { name: "順位と基礎比較" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "指標の読み方" }));
    expect(await screen.findByRole("dialog", { name: "指標の読み方" })).toBeInTheDocument();
  });

  it("retries a failed history read in the same dialog", async () => {
    const user = userEvent.setup();
    server.use(
      http.get(
        "/api/analytics/series-comparison/v2/drilldown",
        () => new HttpResponse(null, { status: 503 }),
        { once: true },
      ),
    );
    renderContent(analysisBundle(makeSeriesAnalysisAggregate(), "overview"));
    await user.click(await screen.findByRole("button", { name: "ぽんたの順位推移を見る" }));
    const dialog = await screen.findByRole("dialog", { name: "平均順位の推移" });
    const history = within(dialog);
    expect(await history.findByText("詳細を読み込めません")).toBeVisible();
    await user.click(history.getByRole("button", { name: "再読み込み" }));
    expect(await history.findByLabelText("ぽんたの平均順位推移の要約")).toHaveTextContent(
      "対象12戦",
    );
    expect(history.queryByText("詳細を読み込めません")).not.toBeInTheDocument();
  });

  it("resets drilldown state when the artifact, scope, or analysis view identity changes", async () => {
    const user = userEvent.setup();
    const aggregate = makeSeriesAnalysisAggregate();
    const nextAggregate = {
      ...aggregate,
      artifact: { ...aggregate.artifact, artifactId: "artifact-next" },
    };
    const season: SeriesComparisonAggregate = {
      ...nextAggregate,
      scope: { ...aggregate.scope, kind: "season", seasonMasterId: "season_current" },
    };
    const seasonMap: SeriesComparisonAggregate = {
      ...season,
      scope: {
        ...season.scope,
        kind: "season_map",
        seasonMasterId: "season_current",
        mapMasterId: "map_east",
      },
    };
    const { rerender } = renderContent(analysisBundle(aggregate, "overview"));
    for (const next of [
      analysisBundle(nextAggregate, "overview"),
      analysisBundle(season, "overview"),
      analysisBundle(seasonMap, "overview"),
      analysisBundle(seasonMap, "drivers"),
    ]) {
      await user.click(await screen.findByRole("button", { name: "ぽんたの順位推移を見る" }));
      expect(screen.getByRole("dialog", { name: "平均順位の推移" })).toHaveAccessibleDescription(
        "比較に使った試合を確認します。",
      );
      rerender(next);
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    }
  });
});
