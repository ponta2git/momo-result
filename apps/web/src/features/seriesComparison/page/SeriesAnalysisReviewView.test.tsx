import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { ReviewView } from "@/features/seriesComparison/page/SeriesAnalysisReviewView";
import {
  makeFourPlayerSeriesAnalysisReview,
  makeSeriesAnalysisReview,
} from "@/test/msw/seriesAnalysisFixtures";

function renderReview(response = makeSeriesAnalysisReview()) {
  render(
    <ReviewView
      loading={false}
      response={response}
      showError={false}
      onViewChange={() => undefined}
    />,
    { wrapper: MemoryRouter },
  );
}

describe("ReviewView", () => {
  it("identifies the players sharing a topic without claiming they share an action", () => {
    const response = makeFourPlayerSeriesAnalysisReview();
    response.commonPlaybookTopics = [
      {
        category: "revenue",
        detail: "共通の根拠",
        heading: "収益先行後の詰め方",
        playerIds: response.playbookByPlayer.slice(0, 3).map((entry) => entry.player.memberId),
        topicId: "common:revenue",
      },
    ];
    renderReview(response);
    const common = screen.getByRole("region", { name: "複数人に共通する論点" });
    expect(within(common).getByText("3人")).toBeInTheDocument();
    expect(within(common).getByText("いーゆー、ぽんた、あかねまみ")).toBeInTheDocument();
    expect(within(common).queryByText("おーたか")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "いーゆー" })).toBeInTheDocument();
  });

  it("shows both groups and explains the supplied metric decisions, including a tie", async () => {
    const user = userEvent.setup();
    renderReview();
    await user.click(screen.getByRole("button", { name: "根拠・注意・試合後の確認" }));
    const detail = within(await screen.findByRole("dialog", { name: "根拠・注意・試合後の確認" }));
    expect(detail.getByText("ぽんた・検証する・信頼度低め")).toBeVisible();
    expect(detail.getByText("収益だけで安全と見ない。")).toBeVisible();
    expect(detail.getByText("勝利3戦で平均2.33回、非勝利2戦で平均1回（3開催）")).toBeVisible();
    expect(detail.getByText(/行動の順序や勝敗の原因までは分かりません/u)).toBeVisible();
    expect(detail.queryByText(/Cliffのδ/u)).not.toBeInTheDocument();

    await user.click(detail.getByRole("button", { name: "指標の採用理由と確からしさ" }));
    expect(detail.getByText(/勝率＋26.67ポイント/u)).toHaveTextContent("本人基準12戦");
    expect(detail.getByText("勝利時に目的地への到着が多いか")).toBeVisible();
    expect(detail.getByText("採用・Cliffのδ 0.5（下限 0.3）")).toBeVisible();
    expect(detail.getByText("勝利時にマイナス駅への停車が少ないか")).toBeVisible();
    expect(detail.getByText(/ほかの指標を優先（同率を含む）/u)).toBeVisible();
    expect(detail.getByText("効果量が下限未満・Cliffのδ 0.17（下限 0.5）")).toBeVisible();
    expect(detail.getByText("勝利・銀次のみ0戦、マイナス駅のみ2戦、両方1戦")).toBeVisible();
    expect(detail.getByText("銀次の被害は行動を選ぶ指標に含めていません。")).toBeVisible();
    expect(detail.queryByText(/95%区間|対象5戦|playbook\./u)).not.toBeInTheDocument();
  });

  it("preserves close means when rounding would hide the reported direction", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisReview();
    const [selected, , below] = response.playbookByPlayer[0]?.comparisons[0]?.metrics ?? [];
    if (!selected || !below) throw new Error("primary comparison fixture missing");
    selected.positiveMean = 1.0040001;
    selected.negativeMean = 1.002;
    below.effectEstimate = 0.49999999;
    below.positiveMean = 1.000001;
    below.negativeMean = 1;
    renderReview(response);
    await user.click(screen.getByRole("button", { name: "根拠・注意・試合後の確認" }));
    expect(screen.getByText(/平均1.004回、非勝利2戦で平均1.002回/u)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "指標の採用理由と確からしさ" }));
    expect(screen.getByText(/Cliffのδは下限の0.5未満/u)).toBeVisible();
    expect(screen.getByText(/四捨五入で同じ値/u)).toBeVisible();
  });

  it("keeps related conditions separate and links supporting and contrary pairs", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisReview();
    response.playbookByPlayer[0]?.comparisons.reverse();
    renderReview(response);
    await user.click(screen.getByRole("button", { name: "根拠・注意・試合後の確認" }));
    const detail = within(await screen.findByRole("dialog"));
    const examples = detail.getByRole("button", { name: "根拠と反例の試合" });
    expect(detail.queryByRole("link")).not.toBeInTheDocument();
    await user.click(examples);
    expect(detail.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/matches/match-1",
      "/matches/match-3",
      "/matches/match-4",
      "/matches/match-7",
    ]);
    expect(detail.getByText("結果2位・目的地への到着2回")).toBeVisible();
    await user.click(examples);
    expect(examples).toHaveFocus();
    expect(detail.queryByRole("link")).not.toBeInTheDocument();

    await user.click(detail.getByRole("button", { name: "同じ行動を試せるほかの条件（1件）" }));
    const related = within(detail.getByRole("region", { name: "銀次の被害またはマイナス駅あり" }));
    expect(related.getByRole("heading", { name: /再現する/u })).toBeVisible();
    expect(related.getByText("入賞5戦で平均2回、下位3戦で平均0回（4開催）")).toBeVisible();
    expect(related.getByText(/本人基準との差 順位スコア＋0.25/u)).toBeVisible();
    expect(related.getByText(/開催を一つずつ除いても.*向きは変わりませんでした/u)).toBeVisible();
    await user.click(related.getByRole("button", { name: "根拠と反例の試合" }));
    expect(related.getByText("この条件で差が逆向きになる試合の組はありません。")).toBeVisible();
    expect(related.getAllByRole("link")).toHaveLength(2);
    await user.click(related.getByRole("button", { name: "指標の採用理由と確からしさ" }));
    expect(related.getByText("入賞時に物件収益順位が良いか")).toBeVisible();
    expect(related.getByText(/想定した向きの平均差なし/u)).toBeVisible();
  });

  it.each([
    ["small_group", /少なくとも一方が1戦だけ/u],
    ["event_dependent", /比較できなくなるか、差の向きを保てない/u],
  ] as const)(
    "shows the actual play order and %s for a related condition",
    async (support, explanation) => {
      const user = userEvent.setup();
      const response = makeFourPlayerSeriesAnalysisReview();
      const entry = response.playbookByPlayer[0];
      const card = entry?.secondaryCards.find((item) => item.category === "recovery");
      const recovery = entry?.comparisons.find((item) => item.category === "recovery");
      if (!entry || !card || !recovery) throw new Error("recovery fixture missing");
      const related = structuredClone(recovery);
      related.category = "playOrder";
      related.playOrder = 3;
      related.status = "related";
      related.symptomDifference = -0.75;
      related.eventSupport = support;
      if (support === "small_group") {
        related.positive.count = 1;
        for (const metric of related.metrics) metric.minimumEffect = 0.5;
      }
      card.relatedCategories = ["playOrder"];
      recovery.status = "primary";
      response.playbookByPlayer = [
        { ...entry, primaryCard: card, secondaryCards: [], comparisons: [recovery, related] },
      ];
      renderReview(response);
      await user.click(screen.getByRole("button", { name: "根拠・注意・試合後の確認" }));
      await user.click(screen.getByRole("button", { name: /同じ行動を試せるほかの条件/u }));
      const order = within(screen.getByRole("region", { name: /3番手/u }));
      expect(order.getByRole("heading", { name: /3番手.*検証する/u })).toBeVisible();
      expect(order.getByText(/本人基準との差 順位スコア-0.75/u)).toBeVisible();
      expect(order.getByText(explanation)).toBeVisible();
    },
  );

  it.each([
    [
      "ぽんたの補助仮説1。",
      "入賞2戦で平均1.5位、下位3戦で平均3位（2開催）",
      "結果2位・物件収益順位1.5位",
    ],
    [
      "ぽんたの補助仮説2。",
      "入賞2戦で平均0回、下位3戦で平均2回（2開催）",
      "結果2位・マイナス駅への停車0回",
    ],
  ])("shows the natural units of %s for ranks and minus stops", async (heading, means, actual) => {
    const user = userEvent.setup();
    renderReview(makeFourPlayerSeriesAnalysisReview());
    await user.click(screen.getByRole("button", { name: "ぽんたのほかの仮説" }));
    const article = screen.getByRole("heading", { name: heading }).closest("article");
    if (!article) throw new Error("secondary card missing");
    await user.click(within(article).getByRole("button", { name: "根拠・注意・試合後の確認" }));
    const detail = within(await screen.findByRole("dialog"));
    expect(detail.getByText(means)).toBeVisible();
    expect(detail.queryByRole("button", { name: /同じ行動/u })).not.toBeInTheDocument();
    await user.click(detail.getByRole("button", { name: "根拠と反例の試合" }));
    expect(detail.getByText(actual)).toBeVisible();
    await user.click(detail.getByRole("button", { name: "指標の採用理由と確からしさ" }));
    expect(detail.getAllByText(/^入賞時に.*か$/u).map((item) => item.textContent)).toEqual([
      "入賞時に物件収益順位が良いか",
      "入賞時にマイナス駅への停車が少ないか",
      "入賞時にカード売り場の利用が多いか",
    ]);
  });

  it("labels the bootstrap interval as an effect size alongside the count difference", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisReview();
    const entry = response.playbookByPlayer[0];
    const card = entry?.primaryCard;
    const comparison = entry?.comparisons.find((item) => item.category === "accident");
    if (!card || !comparison) throw new Error("accident comparison fixture missing");
    comparison.status = "primary";
    card.category = "accident";
    card.classification = "reproduce";
    card.relatedCategories = [];
    card.targetCount = 8;
    card.evidence[1] = {
      ...card.evidence[1],
      confidenceHigh: 1,
      confidenceLow: 0.31,
      denominator: 8,
      effectEstimate: 1,
      method: "event_cluster_bootstrap_v1",
      stability: 0.74,
      targetCount: 8,
      value: 2,
    };
    renderReview(response);
    await user.click(screen.getByRole("button", { name: "根拠・注意・試合後の確認" }));
    const detail = within(await screen.findByRole("dialog"));
    await user.click(detail.getByRole("button", { name: "指標の採用理由と確からしさ" }));
    expect(detail.getByText("目的地回数差 2回")).toBeVisible();
    expect(detail.getByText(/開催単位の再標本化/u)).toHaveTextContent("Cliffのδの95%区間は0.31〜1");
    expect(detail.getByText(/本人基準との差の安定度/u)).toHaveTextContent("安定度（0〜1） 0.74");
  });

  it("warns only when a playbook or its evidence has low reliability", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisReview();
    const card = response.playbookByPlayer[0]?.primaryCard;
    const evidence = card?.evidence[0];
    if (!card || !evidence) throw new Error("primary evidence fixture is required");
    card.evidenceStrength = "low";
    card.qualityStatus = "ok";
    evidence.qualityStatus = "reference";
    evidence.targetCount = 4;
    evidence.value = 0.5;

    renderReview(response);

    expect(screen.getByText("信頼度低め")).toBeInTheDocument();
    expect(screen.queryByText(/信頼度高め|信頼度中/u)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "根拠・注意・試合後の確認" }));
    const detail = within(await screen.findByRole("dialog"));
    await user.click(detail.getByRole("button", { name: "指標の採用理由と確からしさ" }));
    const winRate = detail.getByText(/勝率＋50ポイント/u);
    expect(winRate).toHaveTextContent("参考値");
    expect(winRate).toHaveTextContent("対象4戦");
    expect(winRate).not.toHaveTextContent("本人基準12戦");
  });
});
