import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { ContextView } from "@/features/seriesComparison/page/SeriesAnalysisContextView";
import { DriversView } from "@/features/seriesComparison/page/SeriesAnalysisDriversView";
import { FlowView } from "@/features/seriesComparison/page/SeriesAnalysisFlowView";
import { OverviewView } from "@/features/seriesComparison/page/SeriesAnalysisOverviewView";
import { achievementKeys } from "@/shared/api/achievementQueryOptions";
import { makeAchievementResource } from "@/test/msw/achievementFixtures";
import { makeSeriesAnalysisAggregate } from "@/test/msw/seriesAnalysisFixtures";
import { createTestQueryClient } from "@/test/queryClient";

describe("rich series analysis views", () => {
  it("keeps rank counts and crown evidence tied to the displayed data", () => {
    const response = makeSeriesAnalysisAggregate();
    response.summary.rankSpreadSignal = "small";
    const client = createTestQueryClient();
    client.setQueryData(
      achievementKeys.publication(response.artifact.gameTitleId, response.artifact.artifactId),
      makeAchievementResource({ artifact: response.artifact }),
    );
    render(
      <QueryClientProvider client={client}>
        <OverviewView
          focusedItemIds={["rank-distribution:member_ponta:1"]}
          response={response}
          onDrilldown={vi.fn()}
        />
      </QueryClientProvider>,
      { wrapper: MemoryRouter },
    );

    expect(screen.getByLabelText("現在の順位差")).toHaveTextContent("12戦・差の兆し");
    expect(screen.getByLabelText(/1位 6回 50%、この試合/u)).toBeInTheDocument();
    expect(screen.getByLabelText("ぽんたの順位回数")).toHaveTextContent(
      "1位 6回（この試合）・2位 2回・3位 2回・4位 2回",
    );
    expect(document.body).not.toHaveTextContent(/member_ponta|property_focused|rank\.average/u);

    const crownRegion = screen.getByRole("region", { name: "平均順位首位の確からしさ" });
    expect(within(crownRegion).getByText(/根拠 12戦・8開催/u)).toBeInTheDocument();
  });

  it("connects observed driver outcomes and guidance to source evidence", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisAggregate();
    render(
      <MemoryRouter initialEntries={["/analytics/series?view=drivers"]}>
        <DriversView
          focusedItemIds={["revenue-rank:member_ponta:1:1"]}
          response={response}
          onDrilldown={vi.fn()}
        />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("cell", { name: /収益1位から最終1位、4戦、80%、この試合/u }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "ぽんたの資産傾向の詳しい根拠" }));
    expect(screen.getByText(/大勝 8億円.*惜しい2位 2億円.*大敗 12億円/u)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "目的地と順位の詳細" }));
    const rankDetails = screen.getByLabelText("ぽんたの目的地と順位の詳細");
    expect(rankDetails).toHaveTextContent(/目的地順位と最終順位の差\s*0\.2位/u);
    expect(rankDetails).toHaveTextContent(/目的地への依存度\s*到着上位の試合が0\.3位上/u);
    expect(screen.getByText("4億5000万円")).toBeInTheDocument();
    expect(screen.getByText("-5万円〜-3万円")).toBeInTheDocument();
    expect(screen.getByText("-2万円〜0円")).toBeInTheDocument();
    expect(screen.getByText("-2万円〜0円、1戦")).toBeInTheDocument();
    expect(screen.getByText("0円")).toBeInTheDocument();
    expect(screen.getByText("1万円〜9999万円")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "物件収益比率と総資産の散布図の数値を表で見る" }),
    );
    const scatterValues = screen.getByRole("table", { name: "物件収益比率と総資産の散布図の数値" });
    const result = within(scatterValues).getByRole("row", { name: /ぽんた.*第12戦/u });
    expect(within(result).getByRole("cell", { name: "12%" })).toBeInTheDocument();
    expect(within(result).getByRole("cell", { name: "21億円" })).toBeInTheDocument();
    expect(
      within(result).getByRole("link", {
        name: "ぽんた、第12戦、1位の試合結果を見る",
      }),
    ).toHaveAttribute("href", "/matches/match-12");
  });

  it("labels strengths and risks without relying on color", () => {
    const response = makeSeriesAnalysisAggregate();
    const entry = response.assetStyleProfiles.entries[0];
    const strengthEvidence = entry?.evidence[0];
    const riskEvidence = entry?.evidence[1];
    if (!entry || !strengthEvidence || !riskEvidence) {
      throw new Error("asset evidence fixtures are required");
    }
    entry.evidence = [
      { ...strengthEvidence, tone: "strength" },
      { ...riskEvidence, tone: "risk" },
    ];
    response.highlights.push({
      highlightId: "highlight:revenue.average",
      leaderMemberIds: [entry.memberId],
      metricId: "revenue.average",
      qualityStatus: "ok",
      targetCount: 12,
      value: 45_000,
    });

    render(
      <MemoryRouter initialEntries={["/analytics/series?view=drivers"]}>
        <DriversView focusedItemIds={[]} response={response} onDrilldown={vi.fn()} />
      </MemoryRouter>,
    );

    expect(screen.getByText("4人内最高")).toBeInTheDocument();
    expect(screen.getByText("強み")).toBeInTheDocument();
    expect(screen.getByText("注意")).toBeInTheDocument();
  });

  it("uses readable condition names for focused contextual evidence", () => {
    const response = makeSeriesAnalysisAggregate();
    const [entry] = response.playOrderComparison;
    if (!entry) throw new Error("play order fixture is required");
    entry.signal = "hint";
    render(
      <ContextView
        ownerMetric="rank.average"
        onOwnerMetricChange={undefined}
        focusedItemIds={["card-shop:member_ponta:destination_with_shop"]}
        response={response}
        onDrilldown={vi.fn()}
      />,
      { wrapper: MemoryRouter },
    );

    const playOrder = screen.getByRole("table", { name: "番手別成績" });
    expect(playOrder).toHaveTextContent("差の兆し（0.5位）");
    expect(playOrder).not.toHaveTextContent(/得意|苦手/u);
    expect(screen.getByText("目的地あり・売り場あり・この試合")).toBeInTheDocument();
    expect(screen.getByText(/売り場あり 5\/12戦・目的地なし20%/u)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("destination_with_shop");
  });

  it("restores match-axis strips and the event-position matrix with result links", () => {
    const response = makeSeriesAnalysisAggregate();
    const [momentum] = response.momentumSwitch;
    if (!momentum) throw new Error("momentum fixture is required");
    momentum.afterFourth.signal = "insufficient";
    momentum.afterFourth.qualityStatus = "reference";
    momentum.afterLower = {
      ...momentum.afterLower,
      deltaFromBaseline: 0.3,
      qualityStatus: "reference",
      rate: 0.8,
      signal: "strength_hint",
      successCount: 4,
      targetCount: 5,
    };
    const latestDigestMatch = response.matchDigest.recent[0];
    if (!latestDigestMatch) throw new Error("match digest fixture is required");
    response.matchDigest.recent = [
      {
        ...latestDigestMatch,
        heldEventId: "event-11",
        itemId: "match:match-11",
        matchId: "match-11",
        matchIndex: 11,
        playedAt: "2026-08-07T12:00:00.000Z",
      },
      latestDigestMatch,
    ];
    response.matchDigest.shownCount = 2;
    const recent = response.recentRanks[0];
    if (!recent) throw new Error("recent rank fixture is required");
    recent.rows = Array.from({ length: 20 }, (_, index) => {
      const matchIndex = index + 1;
      return {
        itemId: `recent-rank:member_ponta:match-${matchIndex}`,
        matchId: `match-${matchIndex}`,
        playedAt: `2026-07-${String(matchIndex).padStart(2, "0")}T12:00:00.000Z`,
        rank: ((index % 4) + 1) as 1 | 2 | 3 | 4,
      };
    });
    recent.targetCount = 20;
    recent.usedFallback = false;
    render(
      <MemoryRouter initialEntries={["/analytics/series?view=flow"]}>
        <FlowView
          focusedItemIds={["match:match-12", "recent-rank:member_ponta:match-12"]}
          response={response}
          onDrilldown={vi.fn()}
          onFocusMatch={vi.fn()}
        />
      </MemoryRouter>,
    );

    const recentRankStrip = screen.getByRole("table", { name: "直近の試合順位" });
    const recentRankPlayerRow = within(recentRankStrip).getByRole("row", { name: /ぽんた/u });
    const recentRankLinks = within(recentRankPlayerRow).getAllByRole("link");
    expect(recentRankLinks.map((link) => link.getAttribute("href"))).toEqual(
      Array.from({ length: 20 }, (_, index) => "/matches/match-" + (index + 1)),
    );
    const digest = screen.getByRole("region", { name: "直近2戦と荒れ方" });
    expect(
      within(digest)
        .getAllByRole("link", { name: /試合結果を見る/u })
        .map((link) => [link.textContent?.trim(), link.getAttribute("href")]),
    ).toEqual([
      ["第12戦", "/matches/match-12"],
      ["第11戦", "/matches/match-11"],
    ]);
    expect(screen.getByRole("heading", { level: 3, name: "直近20戦" })).toBeInTheDocument();
    const selectedRankLink = screen.getByRole("link", {
      name: /ぽんた、第12戦、4位、この試合。試合結果を見る/u,
    });
    expect(selectedRankLink).toHaveAttribute("href", "/matches/match-12");
    expect(within(selectedRankLink).getByText("4")).toBeInTheDocument();
    expect(
      screen.getAllByRole("link", {
        name: /ぽんた、対戦順未設定、\d位.*試合結果を見る/u,
      }),
    ).toHaveLength(18);
    expect(
      screen.getByRole("link", { name: /ぽんた、第11戦、3位.*試合結果を見る/u }),
    ).toBeInTheDocument();
    expect(screen.getByText(/連勝 1・連続入賞 2・連続下位 0/u)).toBeInTheDocument();
    const rates = within(screen.getByLabelText("ぽんたの切り替わりの割合")).getAllByRole(
      "definition",
    );
    expect(rates[0]).toHaveTextContent(/4\/5戦・80%.*通常 50%（\+30pt）・強みの兆し.*参考値/u);
    expect(rates[1]).toHaveTextContent(/判定保留.*参考値/u);
    expect(rates[2]).toHaveTextContent("目立つ差なし");
    const matchNoMatrix = screen.getByRole("table", {
      name: "通常試合の開催内順別傾向",
    });
    expect(within(matchNoMatrix).getByText("第1試合")).toBeInTheDocument();
    expect(within(matchNoMatrix).queryByText("第2試合")).not.toBeInTheDocument();
    expect(within(matchNoMatrix).queryByText("第4試合")).not.toBeInTheDocument();
  });

  it("does not invent a recent-window size when the artifact has no recent ranks", () => {
    const response = makeSeriesAnalysisAggregate();
    response.recentRanks = [];
    response.matchDigest.shownCount = 0;
    render(
      <MemoryRouter initialEntries={["/analytics/series?view=flow"]}>
        <FlowView
          focusedItemIds={[]}
          response={response}
          onDrilldown={vi.fn()}
          onFocusMatch={vi.fn()}
        />
      </MemoryRouter>,
    );

    expect(screen.getByRole("region", { name: "直近順位" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "直近の試合と荒れ方" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "直近20戦" })).not.toBeInTheDocument();
    expect(screen.getByText("直近順位の対象試合はありません。")).toBeInTheDocument();
  });
});
