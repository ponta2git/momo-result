import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { ReviewView } from "@/features/seriesComparison/page/SeriesAnalysisReviewView";
import {
  makeCommonTopicSeriesAnalysisReview,
  makeFourPlayerSeriesAnalysisReview,
  makeSeriesAnalysisReview,
  reviewMatch,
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
  it("opens only the player's unavailable conditions without losing the expanded hypotheses", async () => {
    const user = userEvent.setup();
    renderReview(makeCommonTopicSeriesAnalysisReview());
    const secondary = screen.getByRole("button", { name: "いーゆーのほかの仮説" });
    await user.click(secondary);
    const name = "いーゆーの仮説に含まれない条件";
    const trigger = screen.getByRole("button", { name });
    expect(trigger).toHaveAccessibleDescription("未比較4件");
    await user.click(trigger);
    const dialog = within(await screen.findByRole("dialog", { name }));
    expect(dialog.getByRole("heading", { name: "比較できなかった条件（4件）" })).toBeVisible();
    expect(dialog.getAllByRole("term")).toHaveLength(4);
    expect(dialog.getByText("総資産が本人の下位25%相当")).toBeVisible();
    expect(dialog.getByText("入賞0戦、下位3戦。結果が一方のグループに限られます。")).toBeVisible();
    expect(dialog.getByText("銀次の被害あり")).toBeVisible();
    expect(dialog.getByText("入賞1戦、下位1戦。比較には3戦以上必要です。")).toBeVisible();
    expect(dialog.queryByText(/平均順位|プレー順|物件収益順位|Cliff/u)).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(secondary).toHaveAttribute("aria-expanded", "true");
  });

  it("distinguishes a missing group from no matches even without a personal card", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisReview();
    const entry = response.playbookByPlayer[0];
    if (!entry) throw new Error("missing player fixture");
    entry.primaryCard = null;
    entry.comparisons = entry.comparisons.filter(({ status }) => status === "weak_symptom");
    const ginji = entry.uncompared.find(({ category }) => category === "ginji");
    if (!ginji) throw new Error("missing Ginji fixture");
    Object.assign(ginji, { positiveCount: 0, negativeCount: 0, reason: "no_matches" });
    entry.uncompared.push(
      {
        category: "revenue",
        split: "win",
        playOrder: null,
        positiveCount: 0,
        negativeCount: 5,
        reason: "one_sided",
      },
      {
        category: "accident",
        split: "podium",
        playOrder: null,
        positiveCount: 0,
        negativeCount: 4,
        reason: "one_sided",
      },
    );
    renderReview(response);
    expect(screen.getByRole("button", { name: "今の差を見る" })).toBeVisible();
    const trigger = screen.getByRole("button", { name: "ぽんたの仮説に含まれない条件" });
    expect(trigger).toHaveAccessibleDescription("見送り1件・未比較7件");
    await user.click(trigger);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getAllByRole("term")).toHaveLength(8);
    expect(dialog.getByRole("heading", { name: "比較して見送った条件（1件）" })).toBeVisible();
    expect(dialog.getByText("目的地への到着が0回")).toBeVisible();
    expect(
      dialog.getByText(
        /入賞2戦、下位4戦。試合数を考慮すると、選択範囲全体での本人の順位スコアとの差が小さい/u,
      ),
    ).toBeVisible();
    expect(dialog.getByText("物件収益順位が1.5位以内")).toBeVisible();
    expect(dialog.getByText(/勝利0戦、非勝利5戦/u)).toBeVisible();
    expect(dialog.getByText("該当する試合は0戦です。")).toBeVisible();
    expect(dialog.getByText(/3戦以上ある番手が2つに満たず/u)).toBeVisible();
    expect(dialog.queryByText(/不明|—|null/u)).not.toBeInTheDocument();
  });

  it("distinguishes tied play orders from an identified order with no podiums", async () => {
    const user = userEvent.setup();
    const response = makeFourPlayerSeriesAnalysisReview();
    const [first, second] = response.playbookByPlayer;
    const tied = first?.uncompared.find(({ category }) => category === "playOrder");
    const oneSided = second?.uncompared.find(({ category }) => category === "playOrder");
    if (!tied || !oneSided) throw new Error("missing order fixtures");
    tied.reason = "tied_orders";
    Object.assign(oneSided, {
      reason: "one_sided",
      playOrder: 3,
      positiveCount: 0,
      negativeCount: 4,
    });
    renderReview(response);
    await user.click(screen.getByRole("button", { name: "いーゆーの仮説に含まれない条件" }));
    const firstDialog = await screen.findByRole("dialog");
    expect(firstDialog).toHaveTextContent("平均順位が最も悪い番手が複数あります");
    expect(firstDialog).not.toHaveTextContent(/プレー順|本人の平均順位が最も悪い番手|—|null/u);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(firstDialog).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "ぽんたの仮説に含まれない条件" }));
    const secondDialog = await screen.findByRole("dialog");
    expect(secondDialog).toHaveTextContent("プレー順3");
    expect(secondDialog).toHaveTextContent("3戦以上の番手のうち、本人の平均順位が最も悪い番手");
    expect(secondDialog).toHaveTextContent("入賞0戦、下位4戦");
  });

  it("distinguishes a comparison without an eligible metric from an unavailable comparison", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisReview();
    const entry = response.playbookByPlayer[0];
    const skipped = entry?.comparisons.find(({ status }) => status === "weak_symptom");
    if (!entry || !skipped) throw new Error("missing weak symptom fixture");
    skipped.status = "no_driver";
    skipped.symptomDifference = -2 / 3;
    for (const metric of skipped.metrics) {
      metric.positiveMean = metric.negativeMean;
      metric.decision = "non_positive";
      metric.effectEstimate = 0;
      metric.pairs = { total: 8, favorable: 0, tied: 8, unfavorable: 0 };
      metric.withinEventPairs = { total: 1, favorable: 0, tied: 1, unfavorable: 0 };
      metric.withinEventEffect = 0;
      metric.eventDirections = { total: 1, favorable: 0, tied: 1, unfavorable: 0 };
    }
    renderReview(response);
    const trigger = screen.getByRole("button", { name: "ぽんたの仮説に含まれない条件" });
    expect(trigger).toHaveAccessibleDescription("見送り1件・未比較5件");
    await user.click(trigger);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(/入賞2戦、下位4戦。平均差の向きと効果量の両方/u)).toBeVisible();
    expect(dialog.queryByText(/差が小さい|差がない|採用指標/u)).not.toBeInTheDocument();
    expect(dialog.getAllByRole("term")).toHaveLength(6);
  });

  it("separates a fourth accepted action from rejections and unavailable conditions", async () => {
    const user = userEvent.setup();
    const response = makeFourPlayerSeriesAnalysisReview();
    const first = response.playbookByPlayer[0];
    const order = makeCommonTopicSeriesAnalysisReview().playbookByPlayer[2]?.comparisons.find(
      ({ category }) => category === "playOrder",
    );
    if (!first || !order) throw new Error("missing selected shop metric");
    first.uncompared = first.uncompared.filter(({ category }) => category !== "playOrder");
    first.comparisons.push({ ...order, status: "limit" });
    renderReview(response);
    const trigger = screen.getByRole("button", { name: "いーゆーの仮説に含まれない条件" });
    expect(trigger).toHaveAccessibleDescription("上限外1件・未比較3件");
    await user.click(trigger);
    const dialog = within(await screen.findByRole("dialog"));
    expect(
      dialog.getByRole("heading", { name: /採用したが個人欄の上限を超えた条件（1件）/u }),
    ).toBeVisible();
    expect(dialog.getByText(/入賞5戦、下位3戦。カード売り場の利用を採用（見直す）/u)).toBeVisible();
    expect(dialog.queryByText(/見送った|銀次の被害またはマイナス駅あり/u)).not.toBeInTheDocument();
    expect(dialog.getAllByRole("term")).toHaveLength(4);
  });

  it("leaves a fourth action in its common topic only for the players named there", async () => {
    const user = userEvent.setup();
    const response = makeFourPlayerSeriesAnalysisReview();
    const source = makeCommonTopicSeriesAnalysisReview();
    const topic = source.commonPlaybookTopics.find(({ category }) => category === "playOrder");
    const order = source.playbookByPlayer[2]?.comparisons.find(
      ({ category }) => category === "playOrder",
    );
    if (!order || !topic) throw new Error("missing shared play order");
    response.commonPlaybookTopics = [topic];
    for (const [index, entry] of response.playbookByPlayer.entries()) {
      entry.uncompared = entry.uncompared.filter(({ category }) => category !== "playOrder");
      entry.comparisons.push({ ...order, status: index === 2 ? "common" : "limit" });
    }
    renderReview(response);
    const trigger = screen.getByRole("button", { name: "いーゆーの仮説に含まれない条件" });
    expect(trigger).toHaveAccessibleDescription("未比較3件");
    expect(
      screen.getByRole("button", { name: "おーたかの仮説に含まれない条件" }),
    ).toHaveAccessibleDescription("上限外1件・未比較3件");
    await user.click(trigger);
    const detail = await screen.findByRole("dialog");
    expect(detail).not.toHaveTextContent(/上限|番手/u);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    await user.click(screen.getByRole("button", { name: /番手.*の内訳を見る/u }));
    const common = within(await screen.findByRole("dialog"));
    expect(common.getByRole("region", { name: "いーゆー" })).toHaveTextContent(
      "個人欄の件数上限外",
    );
    expect(common.queryByRole("region", { name: "おーたか" })).not.toBeInTheDocument();
  });

  it("keeps comparisons accessible when every condition could be compared", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisReview();
    const entry = response.playbookByPlayer[0];
    const skipped = entry?.comparisons.find(({ status }) => status === "weak_symptom");
    if (!entry || !skipped) throw new Error("missing weak symptom fixture");
    for (const { category } of entry.uncompared) {
      entry.comparisons.push({
        ...skipped,
        category,
        playOrder: category === "playOrder" ? 3 : null,
      });
    }
    entry.uncompared = [];
    entry.primaryCard = null;
    for (const item of entry.comparisons) {
      item.status = "weak_symptom";
      item.examples = null;
      item.eventSupport = null;
      item.classification = null;
      item.sharedWithRepresentative = null;
      item.symptomDifference = 0;
      for (const metric of item.metrics) metric.decision = "weak_symptom";
    }
    renderReview(response);
    const trigger = screen.getByRole("button", { name: "ぽんたの仮説に含まれない条件" });
    expect(trigger).toHaveAccessibleDescription("見送り8件");
    await user.click(trigger);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.queryByText(/比較できなかった条件/u)).not.toBeInTheDocument();
    expect(
      dialog.getByText(/勝利3戦、非勝利2戦。試合数を考慮すると.*勝率との差が小さい/u),
    ).toBeVisible();
    expect(dialog.getAllByRole("term")).toHaveLength(8);
  });

  it("omits the dialog when the individual and common sections already cover all eight conditions", () => {
    const response = makeCommonTopicSeriesAnalysisReview();
    const entry = response.playbookByPlayer[2];
    const card = entry?.primaryCard;
    const related = response.playbookByPlayer[0]?.comparisons.find(
      ({ status }) => status === "related",
    );
    if (!entry || !related || !card) throw new Error("missing shared topic fixture");
    for (const { category } of entry.uncompared) {
      entry.comparisons.push({ ...related, category });
      card.relatedCategories.push(category);
    }
    entry.uncompared = [];
    renderReview(response);
    expect(
      screen.queryByRole("button", { name: "あかねまみの仮説に含まれない条件" }),
    ).not.toBeInTheDocument();
  });

  it("keeps each player's order, classification and evidence distinct in a shared topic", async () => {
    const user = userEvent.setup();
    const response = makeCommonTopicSeriesAnalysisReview();
    for (const entry of response.playbookByPlayer) entry.comparisons.reverse();
    renderReview(response);
    const common = within(screen.getByRole("region", { name: "複数人に共通する論点" }));
    expect(common.getByRole("heading", { level: 3, name: /番手.*3人/u })).toBeVisible();
    expect(common.getByText("いーゆー、ぽんた、あかねまみ")).toBeVisible();
    await user.click(common.getByRole("button", { name: /番手.*の内訳を見る/u }));
    const detail = within(await screen.findByRole("dialog", { name: /番手/u }));
    expect(detail.queryByRole("region", { name: "おーたか" })).not.toBeInTheDocument();
    const first = detail.getByRole("region", { name: "いーゆー" });
    const second = detail.getByRole("region", { name: "ぽんた" });
    const third = detail.getByRole("region", { name: "あかねまみ" });
    expect(first).toHaveTextContent("プレー順4");
    expect(first).toHaveTextContent("ほかの仮説にも掲載");
    expect(first).toHaveTextContent("マイナス駅への停車");
    expect(first).toHaveTextContent(
      "対象3開催のいずれも入賞と下位がそろわず、同じ開催内では比べられません。",
    );
    expect(second).toHaveTextContent("プレー順2");
    expect(second).toHaveTextContent("最優先の仮説にも掲載");
    expect(second).toHaveTextContent("物件収益順位");
    expect(second).toHaveTextContent("入賞2戦で平均2.5位、下位4戦で平均3.25位");
    expect(second).toHaveTextContent("対象4開催のうち入賞と下位がそろった1開催");
    expect(second).toHaveTextContent("検証する");
    expect(third).toHaveTextContent("プレー順3");
    expect(third).toHaveTextContent("共通欄のみ");
    expect(third).toHaveTextContent("見直す");
    expect(third).toHaveTextContent("カード売り場の利用");
    expect(third).toHaveTextContent("入賞5戦で平均1.8回、下位3戦で平均0回");
    expect(third).toHaveTextContent("対象4開催のうち入賞と下位がそろった3開催");
    expect(third).toHaveTextContent("全体と同じ向きが2開催、差し引きゼロが1開催、逆向きが0開催");
    expect(third).toHaveTextContent("本人基準との差 順位スコア-0.21");

    const sharedOnly = within(third);
    await user.click(sharedOnly.getByRole("button", { name: "あかねまみの根拠と反例の試合" }));
    expect(
      sharedOnly.getByRole("link", { name: "あかねまみの第8戦の試合結果を開く" }),
    ).toHaveAttribute("href", "/matches/match-8");
    expect(sharedOnly.getByText("結果2位・カード売り場の利用2回")).toBeVisible();
    expect(sharedOnly.getByText(/逆向きになる試合の組はありません/u)).toBeVisible();
    expect(within(first).queryByRole("link")).not.toBeInTheDocument();
    await user.click(
      sharedOnly.getByRole("button", { name: "あかねまみの指標の採用理由と確からしさ" }),
    );
    expect(
      sharedOnly.getByRole("heading", { name: "カード売り場の利用を同じ開催内で比較" }),
    ).toBeVisible();
    expect(sharedOnly.getByText(/傾向に沿う3組、同値1組、逆向き0組/u)).toBeVisible();
    expect(sharedOnly.getAllByText(/全体と同じ向き/u)).toHaveLength(1);
    expect(within(second).queryByText(/同じ開催内で比較/u)).not.toBeInTheDocument();
  });

  it("shows all four members of the other topic and distinguishes related conditions", async () => {
    const user = userEvent.setup();
    renderReview(makeCommonTopicSeriesAnalysisReview());
    expect(screen.getByRole("heading", { level: 3, name: /事故.*4人/u })).toBeVisible();
    await user.click(screen.getByRole("button", { name: /事故.*の内訳を見る/u }));
    const detail = within(await screen.findByRole("dialog", { name: /事故/u }));
    expect(detail.getAllByRole("region")).toHaveLength(4);
    expect(detail.getByText(/試す行動は人によって異なる場合があります/u)).toBeVisible();
    expect(detail.getByRole("region", { name: "いーゆー" })).toHaveTextContent(
      "個人の仮説の関連条件",
    );
    expect(detail.getByRole("region", { name: "おーたか" })).toHaveTextContent("共通欄のみ");
    expect(detail.queryByText(/番手/u)).not.toBeInTheDocument();
  });

  it("shows both groups and explains the supplied metric decisions, including a tie", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisReview();
    const primary = response.playbookByPlayer[0]?.comparisons.find(
      ({ status }) => status === "primary",
    );
    expect(primary?.eventSupport).toBe("consistent");
    renderReview(response);
    expect(screen.queryByText(/全体と同じ向き/u)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "根拠・注意・試合後の確認" }));
    const detail = within(await screen.findByRole("dialog", { name: "根拠・注意・試合後の確認" }));
    expect(detail.getByText("ぽんた・検証する・信頼度低め")).toBeVisible();
    expect(detail.getByText("収益だけで安全と見ない。")).toBeVisible();
    expect(detail.getByText("勝利3戦で平均2.33回、非勝利2戦で平均1回")).toBeVisible();
    expect(
      detail.getByText(
        "対象3開催のうち勝利と非勝利がそろった2開催で試合の組を比べると、全体と同じ向きが1開催、差し引きゼロが0開催、逆向きが1開催です。",
      ),
    ).toBeVisible();
    expect(detail.getByText(/行動の順序や勝敗の原因までは分かりません/u)).toBeVisible();
    expect(detail.queryByText(/Cliffのδ/u)).not.toBeInTheDocument();

    await user.click(detail.getByRole("button", { name: "指標の採用理由と確からしさ" }));
    expect(detail.getByText(/勝率＋26.67ポイント/u)).toHaveTextContent("本人基準12戦");
    expect(detail.getByText("勝利時に目的地への到着が多いか")).toBeVisible();
    expect(detail.getByText("採用・Cliffのδ 0.5（下限 0.3）")).toBeVisible();
    expect(detail.getByText("勝利時にマイナス駅への停車が少ないか")).toBeVisible();
    expect(detail.getByText(/効果量が同率のため、固定順でほかの指標を優先/u)).toBeVisible();
    expect(detail.queryByText(/採用した指標より効果量が小さい/u)).not.toBeInTheDocument();
    expect(detail.getByText("効果量が下限未満・Cliffのδ 0.17（下限 0.5）")).toBeVisible();
    expect(detail.getByRole("heading", { name: /を同じ開催内で比較/u })).toHaveTextContent(
      "目的地への到着を同じ開催内で比較",
    );
    expect(
      detail.getByText("全2組のうち、傾向に沿う1組、同値0組、逆向き1組（Cliffのδ 0）"),
    ).toBeVisible();
    expect(detail.getAllByText(/全体と同じ向き/u)).toHaveLength(1);
    expect(detail.getByText(/傾向に沿う組と逆向きの組が同数なら、差し引きゼロ/u)).toBeVisible();
    expect(detail.getByText(/開催を一つずつ除いて傾向を確かめる判定には使いません/u)).toBeVisible();
    expect(detail.getByText("勝利・銀次のみ0戦、マイナス駅のみ3戦、両方0戦")).toBeVisible();
    expect(detail.getByText("銀次の被害は行動を選ぶ指標に含めていません。")).toBeVisible();
    expect(detail.queryByText(/95%区間|対象5戦|playbook\./u)).not.toBeInTheDocument();
  });

  it("distinguishes wins and non-wins in separate events from a zero within-event effect", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisReview();
    const primary = response.playbookByPlayer[0]?.comparisons.find(
      ({ status }) => status === "primary",
    );
    if (!primary) throw new Error("primary comparison missing");
    primary.eventCount = 4;
    for (const metric of primary.metrics) {
      metric.eventDirections = { total: 0, favorable: 0, tied: 0, unfavorable: 0 };
      metric.withinEventPairs = { total: 0, favorable: 0, tied: 0, unfavorable: 0 };
      metric.withinEventEffect = null;
    }
    renderReview(response);
    await user.click(screen.getByRole("button", { name: "根拠・注意・試合後の確認" }));
    const detail = within(await screen.findByRole("dialog"));
    expect(
      detail.getByText("対象4開催のいずれも勝利と非勝利がそろわず、同じ開催内では比べられません。"),
    ).toBeVisible();
    expect(detail.queryByText(/差し引きゼロ|逆向きが/u)).not.toBeInTheDocument();
    await user.click(detail.getByRole("button", { name: "指標の採用理由と確からしさ" }));
    expect(detail.getByText("同じ開催内の組がないため、Cliffのδは計算できません。")).toBeVisible();
    expect(detail.queryByText(/全0組|Cliffのδ 0）|差し引きゼロ/u)).not.toBeInTheDocument();
  });

  it("explains different decisions when rounding hides differences in means or effects", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisReview();
    const [selected, weaker, below] = response.playbookByPlayer[0]?.comparisons[0]?.metrics ?? [];
    if (!selected || !weaker || !below) throw new Error("primary comparison fixture missing");
    selected.positiveMean = 1.0040001;
    selected.negativeMean = 1.002;
    selected.effectEstimate = 0.504;
    weaker.decision = "weaker";
    below.effectEstimate = 0.49999999;
    below.positiveMean = 1.000001;
    below.negativeMean = 1;
    renderReview(response);
    await user.click(screen.getByRole("button", { name: "根拠・注意・試合後の確認" }));
    expect(screen.getByText(/平均1.004回、非勝利2戦で平均1.002回/u)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "指標の採用理由と確からしさ" }));
    expect(screen.getByText(/効果量は丸める前の値で比べます/u)).toBeVisible();
    expect(screen.getByText("採用・Cliffのδ 0.5（下限 0.3）")).toBeVisible();
    expect(
      screen.getByText("採用した指標より効果量が小さい・Cliffのδ 0.5（下限 0.5）"),
    ).toBeVisible();
    expect(screen.queryByText(/同率/u)).not.toBeInTheDocument();
    expect(screen.getByText(/Cliffのδは下限の0.5未満/u)).toBeVisible();
    expect(screen.getByText(/四捨五入で同じ値/u)).toBeVisible();
  });

  it.each([
    [101, 100, "0より大きく0.01未満"],
    [100, 101, "−0.01より大きく0未満"],
  ] as const)(
    "preserves the sign of a near-zero delta for %i favorable pairs",
    async (favorable, unfavorable, label) => {
      const user = userEvent.setup();
      const response = makeSeriesAnalysisReview();
      const comparison = response.playbookByPlayer[0]?.comparisons[0];
      const [selected, , other] = comparison?.metrics ?? [];
      if (!comparison || !selected || !other) throw new Error("primary comparison fixture missing");
      // One win in the same event as all non-wins. The other two wins are in different events.
      comparison.negative.count = 201;
      const delta = (favorable - unfavorable) / 201;
      selected.negativeMean = (2 * unfavorable) / 201;
      selected.withinEventPairs = { total: 201, favorable, tied: 0, unfavorable };
      selected.withinEventEffect = delta;
      selected.eventDirections = {
        total: 1,
        favorable: Number(delta > 0),
        tied: 0,
        unfavorable: Number(delta < 0),
      };
      selected.pairs = {
        total: 603,
        favorable: 201 + 2 * favorable,
        tied: unfavorable,
        unfavorable,
      };
      selected.effectEstimate = (selected.pairs.favorable - unfavorable) / 603;
      other.positiveMean = 1;
      other.negativeMean = selected.negativeMean;
      other.pairs = { total: 603, favorable: 3 * favorable, tied: 0, unfavorable: 3 * unfavorable };
      other.effectEstimate = delta;
      other.decision = delta > 0 ? "below_threshold" : "non_positive";
      renderReview(response);
      await user.click(screen.getByRole("button", { name: "根拠・注意・試合後の確認" }));
      expect(screen.getByText(/勝利と非勝利がそろった1開催/u)).toHaveTextContent(
        delta > 0
          ? "全体と同じ向きが1開催、差し引きゼロが0開催、逆向きが0開催"
          : "全体と同じ向きが0開催、差し引きゼロが0開催、逆向きが1開催",
      );
      await user.click(screen.getByRole("button", { name: "指標の採用理由と確からしさ" }));
      expect(screen.getByText(/全201組のうち/u)).toHaveTextContent(`Cliffのδ ${label}`);
      expect(screen.getByText(/下限未満・|平均差なし・/u)).toHaveTextContent(`Cliffのδ ${label}`);
    },
  );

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
    expect(detail.getByRole("heading", { name: "目的地への到着を比べた全6組" })).toBeVisible();
    expect(detail.getByText("傾向に沿う4組、同値1組、逆向き1組")).toBeVisible();
    expect(detail.getByText(/同じ試合が複数の組に入る/u)).toBeVisible();
    expect(detail.queryByText(/同じ開催内で比較/u)).not.toBeInTheDocument();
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
    expect(detail.getByText(/重複を除くと全8戦。うち5戦が複数の条件/u)).toBeVisible();
    const related = within(detail.getByRole("region", { name: "銀次の被害またはマイナス駅あり" }));
    expect(related.getByRole("heading", { name: /再現する/u })).toBeVisible();
    expect(related.getByText("代表条件と重なる試合は5戦です。")).toBeVisible();
    expect(related.getByText("入賞5戦で平均1.8回、下位3戦で平均0回")).toBeVisible();
    expect(related.getByText(/対象4開催のうち入賞と下位がそろった3開催/u)).toHaveTextContent(
      "全体と同じ向きが2開催、差し引きゼロが1開催、逆向きが0開催",
    );
    expect(related.getByText(/本人基準との差 順位スコア＋0.21/u)).toBeVisible();
    expect(related.getByText(/開催を一つずつ除いても.*向きは変わりませんでした/u)).toBeVisible();
    await user.click(related.getByRole("button", { name: "根拠と反例の試合" }));
    expect(related.getByRole("heading", { name: "目的地への到着を比べた全15組" })).toBeVisible();
    expect(related.getByText("傾向に沿う12組、同値3組、逆向き0組")).toBeVisible();
    expect(related.getByText("この条件で差が逆向きになる試合の組はありません。")).toBeVisible();
    expect(related.getAllByRole("link")).toHaveLength(2);
    await user.click(related.getByRole("button", { name: "指標の採用理由と確からしさ" }));
    expect(related.getByText("入賞時に物件収益順位が良いか")).toBeVisible();
    expect(related.getByText(/採用した指標より効果量が小さい/u)).toBeVisible();
    expect(related.queryByText(/同率/u)).not.toBeInTheDocument();
    expect(
      related.getByText(/全4組のうち、傾向に沿う3組、同値1組、逆向き0組（Cliffのδ 0.75）/u),
    ).toBeVisible();
    expect(related.getAllByText(/全体と同じ向き/u)).toHaveLength(1);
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
      const category = support === "small_group" ? "recovery" : "destination";
      const card = entry?.secondaryCards.find((item) => item.category === category);
      const primary = entry?.comparisons.find((item) => item.category === category);
      if (!entry || !card || !primary) throw new Error("secondary fixture missing");
      const related = structuredClone(primary);
      related.category = "playOrder";
      related.playOrder = 3;
      related.status = "related";
      related.symptomDifference = -0.75;
      related.eventSupport = support;
      if (support === "small_group") {
        related.sharedWithRepresentative = 0;
        card.conditionCoverage = { distinctMatchCount: 8, overlappingMatchCount: 0 };
        related.examples = {
          supporting: { positive: reviewMatch(8, 2, 0), negative: reviewMatch(5, 3, 1) },
          counter: null,
        };
      } else {
        related.sharedWithRepresentative = 3;
        card.conditionCoverage = { distinctMatchCount: 9, overlappingMatchCount: 3 };
      }
      card.relatedCategories = ["playOrder"];
      entry.comparisons.push(related);
      entry.uncompared = entry.uncompared.filter(({ category: key }) => key !== "playOrder");
      renderReview(response);
      await user.click(screen.getByRole("button", { name: "いーゆーのほかの仮説" }));
      const article = screen.getByRole("heading", { name: card.heading }).closest("article");
      if (!article) throw new Error("secondary card missing");
      await user.click(within(article).getByRole("button", { name: "根拠・注意・試合後の確認" }));
      expect(screen.queryByText(/代表条件と重なる試合/u)).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: /同じ行動を試せるほかの条件/u }));
      const order = within(screen.getByRole("region", { name: /3番手/u }));
      expect(order.getByRole("heading", { name: /3番手.*検証する/u })).toBeVisible();
      expect(order.getByText(/本人基準との差 順位スコア-0.75/u)).toBeVisible();
      expect(order.getByText(explanation)).toBeVisible();
      if (support === "small_group") {
        expect(screen.getByText(/重複を除くと全8戦。うち0戦が複数の条件/u)).toBeVisible();
        expect(order.getByText("代表条件と重なる試合は0戦です。")).toBeVisible();
      }
    },
  );

  it.each([
    [
      "ぽんたの補助仮説1。",
      "入賞2戦で平均2.5位、下位4戦で平均3.25位",
      "対象4開催のうち入賞と下位がそろった1開催で試合の組を比べると、全体と同じ向きが1開催、差し引きゼロが0開催、逆向きが0開催です。",
      "結果4位・物件収益順位4位",
      "全1組のうち、傾向に沿う1組、同値0組、逆向き0組（Cliffのδ 1）",
    ],
    [
      "ぽんたの補助仮説2。",
      "入賞3戦で平均0.33回、下位1戦で平均1回",
      "対象3開催のいずれも入賞と下位がそろわず、同じ開催内では比べられません。",
      "結果2位・マイナス駅への停車0回",
      "同じ開催内の組がないため、Cliffのδは計算できません。",
    ],
  ])(
    "shows the natural units of %s for ranks and minus stops",
    async (heading, means, directions, actual, withinEvent) => {
      const user = userEvent.setup();
      renderReview(makeFourPlayerSeriesAnalysisReview());
      await user.click(screen.getByRole("button", { name: "ぽんたのほかの仮説" }));
      const article = screen.getByRole("heading", { name: heading }).closest("article");
      if (!article) throw new Error("secondary card missing");
      await user.click(within(article).getByRole("button", { name: "根拠・注意・試合後の確認" }));
      const detail = within(await screen.findByRole("dialog"));
      expect(detail.getByText(means)).toBeVisible();
      expect(detail.getByText(directions)).toBeVisible();
      expect(detail.queryByRole("button", { name: /同じ行動/u })).not.toBeInTheDocument();
      await user.click(detail.getByRole("button", { name: "根拠と反例の試合" }));
      expect(detail.getByText(actual)).toBeVisible();
      await user.click(detail.getByRole("button", { name: "指標の採用理由と確からしさ" }));
      expect(detail.getByText(withinEvent)).toBeVisible();
      expect(detail.getAllByText(/^入賞時に.*か$/u).map((item) => item.textContent)).toEqual([
        "入賞時に物件収益順位が良いか",
        "入賞時にマイナス駅への停車が少ないか",
        "入賞時にカード売り場の利用が多いか",
      ]);
    },
  );

  it("labels the bootstrap interval as an effect size alongside the count difference", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisReview();
    const entry = response.playbookByPlayer[0];
    const card = entry?.primaryCard;
    const comparison = entry?.comparisons.find((item) => item.category === "accident");
    if (!card || !comparison) throw new Error("accident comparison fixture missing");
    comparison.status = "primary";
    comparison.sharedWithRepresentative = null;
    card.category = "accident";
    card.classification = "reproduce";
    card.conditionCoverage = { distinctMatchCount: 8, overlappingMatchCount: 0 };
    card.relatedCategories = [];
    card.targetCount = 8;
    card.supportCount = 3;
    card.evidence[1] = {
      ...card.evidence[1],
      confidenceHigh: 1,
      confidenceLow: 0.31,
      denominator: 8,
      effectEstimate: 0.8,
      method: "event_cluster_bootstrap_v1",
      stability: 0.74,
      supportCount: 3,
      targetCount: 8,
      value: 1.8,
    };
    renderReview(response);
    await user.click(screen.getByRole("button", { name: "根拠・注意・試合後の確認" }));
    const detail = within(await screen.findByRole("dialog"));
    await user.click(detail.getByRole("button", { name: "指標の採用理由と確からしさ" }));
    expect(detail.getByText("目的地回数差 1.8回")).toBeVisible();
    expect(detail.getByText(/開催単位の再標本化/u)).toHaveTextContent(
      "開催をまたぐ組も含めた全組でのCliffのδの95%区間は0.31〜1",
    );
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
