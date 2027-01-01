import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { ContextView } from "@/features/seriesComparison/page/SeriesAnalysisContextView";
import { DriversView } from "@/features/seriesComparison/page/SeriesAnalysisDriversView";
import { FlowView } from "@/features/seriesComparison/page/SeriesAnalysisFlowView";
import {
  DestinationOutcomeSection,
  RevenueOutcomeSection,
} from "@/features/seriesComparison/page/SeriesAnalysisOutcomeSections";
import { OverviewView } from "@/features/seriesComparison/page/SeriesAnalysisOverviewView";
import { achievementKeys } from "@/shared/api/achievementQueryOptions";
import { makeAchievementResource } from "@/test/msw/achievementFixtures";
import { makeSeriesAnalysisAggregate } from "@/test/msw/seriesAnalysisFixtures";
import { createTestQueryClient } from "@/test/queryClient";

function renderOverview(response: ReturnType<typeof makeSeriesAnalysisAggregate>) {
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
}

describe("rich series analysis views", () => {
  it("keeps rank counts and crown evidence tied to the displayed data", () => {
    const response = makeSeriesAnalysisAggregate();
    response.summary.rankSpreadSignal = "small";
    renderOverview(response);

    expect(screen.getByLabelText("現在の順位差")).toHaveTextContent("12戦・差の兆し");
    expect(screen.getByLabelText(/1位 6回 50%、この試合/u)).toBeInTheDocument();
    expect(screen.getByLabelText("ぽんたの順位回数")).toHaveTextContent(
      "1位 6回（この試合）・2位 2回・3位 2回・4位 2回",
    );
    expect(document.body).not.toHaveTextContent(/member_ponta|property_focused|rank\.average/u);

    const crownRegion = screen.getByRole("region", { name: "王座の確からしさ" });
    expect(crownRegion).toHaveTextContent("対象 12戦・8開催");
    expect(crownRegion).toHaveTextContent("8開催以上かつ合計32戦以上");
    expect(crownRegion).not.toHaveTextContent("0%");
    expect(within(crownRegion).queryByRole("img")).not.toBeInTheDocument();
  });

  it("does not attribute an unsuccessful calculation to a lack of games", () => {
    const response = makeSeriesAnalysisAggregate();
    response.scope.matchCount = 56;
    response.rankAnalysis.matchCount = 56;
    response.rankAnalysis.heldEventCount = 14;
    response.rankAnalysis.reasonCodes = ["model_not_converged", "insufficient_events"];
    renderOverview(response);
    const section = screen.getByRole("region", { name: "王座の確からしさ" });
    expect(section).toHaveTextContent("計算結果が安定しなかったため");
    expect(section).not.toHaveTextContent(/32戦以上|0%/u);
    expect(within(section).queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows reference shares including actual zeroes and explains successful draws and ties", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisAggregate();
    response.players = [
      { memberId: "member_eu", displayName: "いーゆー" },
      { memberId: "member_ponta", displayName: "ぽんた" },
      { memberId: "member_akane_mami", displayName: "あかねまみ" },
      { memberId: "member_otaka", displayName: "おーたか" },
    ];
    const shares = [0.5, 0.4, 0, 0.1];
    response.scope.matchCount = 32;
    response.rankAnalysis = {
      ...response.rankAnalysis,
      status: "reference",
      reasonCodes: ["insufficient_events"],
      matchCount: 32,
      crownCertainty: {
        status: "reference",
        bootstrapIterations: 128,
        successfulIterations: 120,
        leaderChangeCount: 10,
        shares: response.players.map(({ memberId, displayName }, index) => ({
          memberId,
          displayName,
          share: shares[index]!,
        })),
      },
    };
    renderOverview(response);
    const section = within(screen.getByRole("region", { name: "王座の確からしさ" }));
    expect(section.getByText("参考値")).toBeInTheDocument();
    expect(section.getByRole("img")).toHaveAccessibleName(/あかねまみ 0%/u);
    expect(section.getByText("0%")).toBeInTheDocument();
    await user.click(section.getByRole("button", { name: "王座の確からしさの読み方" }));
    expect(section.getByText(/128回のうち、首位を推定できた120回/u)).toHaveTextContent("0.5回ずつ");
    expect(section.getByText(/次戦の勝率や期間末の順位は予測しません/u)).toBeInTheDocument();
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
    const revenue = screen.getByLabelText("ぽんたの物件収益と順位");
    expect(revenue).toHaveTextContent(/収益トップ\s*5戦・勝率 60%・入賞率 80%/u);
    expect(revenue).toHaveTextContent(/収益トップでも未勝利\s*2\/5戦（40%）/u);
    await user.click(screen.getByRole("button", { name: "収益と順位の詳細（ぽんた）" }));
    expect(screen.getByLabelText("ぽんたの収益と順位の詳細")).toHaveTextContent(
      /収益トップ以外での勝利\s*2\/7戦/u,
    );
    const destination = screen.getByLabelText("ぽんたの目的地到着と順位");
    expect(destination).toHaveTextContent(/到着回数が最多（1回以上、同数含む）\s*5戦/u);
    await user.click(screen.getByRole("button", { name: "目的地と順位の詳細（ぽんた）" }));
    const rankDetails = screen.getByLabelText("ぽんたの目的地と順位の詳細");
    expect(rankDetails).toHaveTextContent(/目的地順位と最終順位の差\s*\+0\.2位/u);
    expect(rankDetails).toHaveTextContent(
      /到着上位と下位の平均順位差）\s*到着上位の試合が0\.3位上/u,
    );
    expect(rankDetails).toHaveTextContent("到着上位 7戦・下位 5戦");
    expect(rankDetails).toHaveTextContent("到着回数が最多の内訳（5戦）");
    expect(screen.getByText("4億5000万円")).toBeInTheDocument();
    const assets = screen.getByRole("figure", { name: "4人の総資産分布" });
    expect(assets).toHaveTextContent("-5万円〜-3万円");
    expect(assets).toHaveTextContent(/-2万円〜0円\s*1戦/u);
    const profits = screen.getByRole("figure", { name: "4人の物件収益分布" });
    expect(profits).toHaveTextContent(/0円\s*1戦/u);
    expect(profits).toHaveTextContent("1万円〜9999万円");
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

  it("keeps ties, measured zero rates and empty conditions separate", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisAggregate();
    const cells = response.revenueRankConversion[0]?.cells;
    const cell = cells?.[0];
    const metric = response.metricsByPlayer[0];
    const quality = response.dataQuality.items[0];
    if (!cells || !cell || !metric || !quality) throw new Error("revenue fixtures are required");
    cell.revenueRank = 2;
    cell.hasRevenueTie = true;
    cells.push(
      { ...cell, revenueRank: 1, count: 0, rate: null, hasRevenueTie: false },
      { ...cell, finalRank: 2, count: 0, rate: 0, hasRevenueTie: false },
    );
    response.dataQuality.items.push({
      ...quality,
      hasTies: true,
      metricId: "revenueOutcome.topWinRate",
      targetCount: 5,
    });
    metric.revenueOutcome.lowRevenue = {
      ...metric.revenueOutcome.lowRevenue,
      podiumCount: 1,
      podiumRate: 0.5,
      qualityStatus: "reference",
      targetCount: 2,
      winCount: 0,
      winRate: 0,
    };
    metric.destinationOutcome.top = {
      lowerHalfCount: 0,
      lowerHalfRate: null,
      podiumCount: 0,
      podiumRate: null,
      qualityStatus: "no_target",
      rankDistribution: [],
      targetCount: 0,
      winCount: 0,
      winRate: null,
    };
    metric.nonRevenue.rankDelta = -0.001;
    render(
      <>
        <RevenueOutcomeSection focusedItemIds={[]} response={response} />
        <DestinationOutcomeSection response={response} />
      </>,
    );
    const tiedCell = screen.getByRole("cell", { name: "収益2位から最終1位、4戦、80%、同率あり" });
    expect(tiedCell).toHaveTextContent("同率あり");
    expect(screen.getByRole("cell", { name: "収益1位から最終1位、対象なし" })).toHaveTextContent(
      "—",
    );
    expect(screen.getByRole("cell", { name: "収益2位から最終2位、0戦、0%" })).toHaveTextContent(
      "0%",
    );
    const revenue = screen.getByLabelText("ぽんたの物件収益と順位");
    expect(revenue).toHaveTextContent("収益トップ（同率あり）");
    await user.click(screen.getByRole("button", { name: "収益と順位の詳細（ぽんた）" }));
    expect(screen.getByLabelText("ぽんたの収益と順位の詳細")).toHaveTextContent(
      "差は0.01位未満（最終順位が下）",
    );
    expect(revenue).toHaveTextContent(
      /収益順位が2\.5位より下\s*2戦・勝率 0%・入賞率 50%（参考値）/u,
    );
    expect(screen.getByLabelText("ぽんたの目的地到着と順位")).toHaveTextContent(
      /到着回数が最多（1回以上、同数含む）\s*0戦・対象なし/u,
    );
  });

  it.each([
    [0, "平均順位は同じ"],
    [null, "上位と下位の両方に試合が必要です。"],
    [-0.25, "到着上位の試合が0.25位下"],
    [0.001, "到着上位の試合が0.01位未満の差で上"],
  ] as const)(
    "distinguishes arrival dependence of %s from missing data",
    async (value, expected) => {
      const response = makeSeriesAnalysisAggregate();
      const metric = response.metricsByPlayer[0];
      if (!metric) throw new Error("destination fixture is required");
      metric.destination.dependenceScore = value;
      if (value === null) metric.destination.lowerTargetCount = 0;
      const user = userEvent.setup();
      render(<DestinationOutcomeSection response={response} />);
      await user.click(screen.getByRole("button", { name: "目的地と順位の詳細（ぽんた）" }));
      const details = screen.getByLabelText("ぽんたの目的地と順位の詳細");
      expect(within(details).getByText(expected)).toBeInTheDocument();
      if (value === null) expect(details).toHaveTextContent("2.5位の5戦を除外");
    },
  );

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
    expect(
      within(playOrder).getByRole("cell", { name: "ぽんた、1番手、平均1.5位、3戦、入賞率100%" }),
    ).toBeInTheDocument();
    expect(playOrder).not.toHaveTextContent(/得意|苦手/u);
    expect(screen.getByText("目的地あり・売り場あり・この試合")).toBeInTheDocument();
    expect(screen.getByText("売り場あり 5/12戦・うち目的地なし 1戦（20%）")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("destination_with_shop");
  });

  it("keeps zero encounters distinct from missing conditional averages", () => {
    const response = makeSeriesAnalysisAggregate();
    const metric = response.metricsByPlayer[0];
    const shop = response.cardShopDestination[0];
    const quadrant = shop?.quadrants[0];
    if (!metric || !shop || !quadrant) throw new Error("condition fixtures are required");
    metric.ginji = {
      count: 0,
      encounterMatches: 0,
      encounterRate: 0,
      maxInSingleMatch: 0,
      multiEncounterMatchCount: 0,
      resilienceAssetsAverage: null,
      resilienceRankAverage: null,
      resilienceRevenueAverage: null,
    };
    shop.cardShopMatchCount = 0;
    shop.cardShopWithoutDestinationCount = 0;
    shop.cardShopWithoutDestinationRate = null;
    quadrant.qualityStatus = "no_target";
    quadrant.averageAssets = null;
    quadrant.averageRevenue = null;
    quadrant.averageRank = null;
    quadrant.targetCount = 0;
    quadrant.podiumRate = null;
    quadrant.winRate = null;
    render(
      <ContextView
        ownerMetric="rank.average"
        onOwnerMetricChange={undefined}
        focusedItemIds={[]}
        response={response}
        onDrilldown={vi.fn()}
      />,
      { wrapper: MemoryRouter },
    );
    expect(screen.getByText("遭遇 0/12戦")).toBeInTheDocument();
    const ginji = screen.getByLabelText("ぽんたのスリの銀次");
    expect(ginji).toHaveTextContent(/遭遇率\s*0%/u);
    expect(ginji).toHaveTextContent(/遭遇時平均順位\s*—/u);
    expect(screen.getByText("売り場あり 0/12戦")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /目的地あり・売り場あり.*対象なし/u }),
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("—位");
  });

  it("restores match-axis strips and the event-position matrix with result links", () => {
    const response = makeSeriesAnalysisAggregate();
    const [momentum] = response.momentumSwitch;
    if (!momentum) throw new Error("momentum fixture is required");
    momentum.afterFourth.baselineRate = 0.50004;
    momentum.afterFourth.deltaFromBaseline = -0.00004;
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
    response.matchDigest.totalCount = 20;
    response.matchDigest.hiddenCount = 18;
    response.matchDigest.flagCounts["close_finish"] = 3;
    response.scope.matchCount = 20;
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
    expect(
      within(recentRankStrip).getByRole("columnheader", { name: /第11戦/u }),
    ).toHaveTextContent("第11戦");
    expect(
      within(recentRankStrip).getByRole("columnheader", { name: /第12戦/u }),
    ).toHaveTextContent("この試合第12戦");
    const recentRankPlayerRow = within(recentRankStrip).getByRole("row", { name: /ぽんた/u });
    const recentRankLinks = within(recentRankPlayerRow).getAllByRole("link");
    expect(recentRankLinks.map((link) => link.getAttribute("href"))).toEqual(
      Array.from({ length: 20 }, (_, index) => "/matches/match-" + (index + 1)),
    );
    const digest = screen.getByRole("region", { name: "全20戦の荒れ方" });
    expect(within(digest).getByLabelText("荒れ方ごとの試合数")).toHaveTextContent(/接戦\s*3戦/u);
    expect(within(digest).getByRole("heading", { name: "直近2戦の結果" })).toBeInTheDocument();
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
    expect(recentRankPlayerRow).toHaveTextContent(/連勝 1\s*連続入賞 2\s*連続下位 0/u);
    const rates = within(screen.getByLabelText("ぽんたの切り替わりの割合")).getAllByRole(
      "definition",
    );
    expect(rates[0]).toHaveTextContent(/4\/5戦・80%.*通常 50%（\+30pt）・強みの兆し.*参考値/u);
    expect(rates[1]).toHaveTextContent(/0\.01pt未満の低下.*判定保留.*参考値/u);
    expect(rates[2]).toHaveTextContent("目立つ差なし");
    const matchNoMatrix = screen.getByRole("table", {
      name: "通常試合の開催内順別傾向",
    });
    expect(within(matchNoMatrix).getByText("第1試合")).toBeInTheDocument();
    expect(
      within(matchNoMatrix).getByRole("cell", {
        name: "ぽんた、第1試合、3戦、平均1.5位、入賞率100%",
      }),
    ).toBeInTheDocument();
    expect(within(matchNoMatrix).queryByText("第2試合")).not.toBeInTheDocument();
    expect(within(matchNoMatrix).queryByText("第4試合")).not.toBeInTheDocument();
  });

  it("hides unavailable relative flags but keeps zero counts and actual recent ranks", () => {
    const response = makeSeriesAnalysisAggregate();
    response.matchDigest.shownCount = 1;
    response.matchDigest.totalCount = 1;
    response.matchDigest.hiddenCount = 0;
    response.scope.matchCount = 1;
    render(
      <MemoryRouter>
        <FlowView
          focusedItemIds={[]}
          response={response}
          onDrilldown={vi.fn()}
          onFocusMatch={vi.fn()}
        />
      </MemoryRouter>,
    );
    const digest = screen.getByRole("region", { name: "全1戦の荒れ方" });
    expect(digest).not.toHaveTextContent(/接戦|大差/u);
    expect(digest).toHaveTextContent(/銀次が複数回\s*0戦/u);
    expect(digest).toHaveTextContent(/収益トップでも未勝利\s*0戦/u);
    expect(screen.getByRole("heading", { name: "直近1戦" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "直近20戦" })).not.toBeInTheDocument();
  });

  it("does not invent a recent-window size when the artifact has no recent ranks", () => {
    const response = makeSeriesAnalysisAggregate();
    response.recentRanks = [];
    response.matchDigest.shownCount = 0;
    response.matchDigest.recent = [];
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
    expect(screen.queryByRole("heading", { name: /直近\d+戦の結果/u })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "直近20戦" })).not.toBeInTheDocument();
    expect(screen.getByText("直近順位の対象試合はありません。")).toBeInTheDocument();
  });
});
