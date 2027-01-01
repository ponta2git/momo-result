import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { PlayOrderHistoryDrilldown } from "@/features/seriesComparison/drilldowns/SeriesAnalysisPlayOrderHistoryDrilldown";
import { RankHistoryDrilldown } from "@/features/seriesComparison/drilldowns/SeriesAnalysisRankHistoryDrilldown";
import { makeSeriesAnalysisDrilldown } from "@/test/msw/seriesAnalysisFixtures";

describe("series analysis history drilldowns", () => {
  it("shows the rank graph, concrete changes, and source-match links", () => {
    const response = makeSeriesAnalysisDrilldown("rank.averageHistory");
    if (response.payload.kind !== "rank_average_history") throw new Error("unexpected fixture");
    response.payload.summary.latestHeldEventAverageRankDelta = -0.002;
    const [event] = response.payload.eventRows;
    if (!event) throw new Error("event fixture is required");
    response.payload.eventRows.unshift({
      ...event,
      heldEventId: "first-event",
      ranks: [2, 1, 3, 2],
      eventAverageRank: 2,
      eventRankDelta: 0,
      changeDirection: "first_observation",
      cumulativeAverageBefore: null,
      cumulativeAverageAfter: 2,
      cumulativeAverageDelta: null,
    });

    render(
      <MemoryRouter initialEntries={["/analytics/series?view=overview"]}>
        <RankHistoryDrilldown payload={response.payload} playerName={response.player.displayName} />
      </MemoryRouter>,
    );

    expect(screen.getByLabelText("ぽんたの平均順位推移の要約")).toHaveTextContent(
      /対象12戦.*現在1.75位.*直近開催での通算変化/u,
    );
    expect(screen.getByText("0.05位 改善")).toBeInTheDocument();
    expect(screen.getByText("0.01位未満 改善")).toBeInTheDocument();
    expect(screen.getByText("順位 1位・改善")).toBeInTheDocument();
    const eventHistory = screen.getByRole("table", { name: "ぽんたの開催別平均順位" });
    expect(eventHistory).toHaveTextContent("2026/08/08 21:00");
    expect(eventHistory).toHaveTextContent("2 → 2 → 1 → 1");
    expect(eventHistory).not.toHaveTextContent("event-12");
    expect(eventHistory).toHaveTextContent("初回 2位");
    expect(within(eventHistory).getByText("維持")).toBeInTheDocument();
    expect(eventHistory).not.toHaveTextContent("—位");
    const matchHistory = screen.getByRole("table", { name: "ぽんたの試合別平均順位推移" });
    expect(
      within(matchHistory).getByRole("link", { name: "第12戦の試合結果を見る" }),
    ).toHaveAttribute("href", expect.stringContaining("/matches/match-12"));
  });

  it("shows the play-order graph and before-after magnitude", () => {
    const response = makeSeriesAnalysisDrilldown("playOrder.rankHistory");
    if (response.payload.kind !== "play_order_rank_history") {
      throw new Error("unexpected fixture");
    }

    response.payload.summary.bestPlayOrder = null;
    const [order] = response.payload.rows;
    if (!order) throw new Error("play-order fixture is required");
    response.payload.rows.push({
      ...order,
      playOrder: 2,
      baselineDelta: null,
      baselineRankAverage: null,
      rankAverage: null,
      qualityStatus: "no_target",
      targetCount: 0,
      podiumCount: 0,
      podiumRate: null,
      lowerHalfRate: null,
    });
    render(
      <MemoryRouter initialEntries={["/analytics/series?view=context"]}>
        <PlayOrderHistoryDrilldown
          payload={response.payload}
          playerName={response.player.displayName}
        />
      </MemoryRouter>,
    );

    expect(screen.getByLabelText("ぽんたの番手別順位推移の要約")).toHaveTextContent(
      "最良番手同率・1.5位",
    );
    expect(screen.getByText(/2位 → 1.5位/u)).toBeInTheDocument();
    expect(screen.getByText("同番手の全員平均 1.75位・本人は0.25位上")).toBeInTheDocument();
    expect(screen.getByText("対象なし")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("—位");
    expect(screen.getByText("0.5位 改善")).toBeInTheDocument();
    const history = screen.getByRole("table", { name: "ぽんたの番手別試合推移" });
    expect(
      within(history).getByRole("link", { name: "第12戦の試合結果を見る" }),
    ).toBeInTheDocument();
  });
});
