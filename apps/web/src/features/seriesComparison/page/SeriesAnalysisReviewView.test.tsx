import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { ReviewView } from "@/features/seriesComparison/page/SeriesAnalysisReviewView";
import type {
  ReviewCitation,
  ReviewPlayer,
  SeriesComparisonReviewV3,
} from "@/shared/api/seriesAnalysis";
import {
  makeFourPlayerSeriesAnalysisReview,
  makeSeriesAnalysisReview,
  setRevenueComparison,
} from "@/test/msw/seriesAnalysisFixtures";

function renderReview(response: SeriesComparisonReviewV3, memberId?: string) {
  const onViewChange = vi.fn();
  const view = (review: SeriesComparisonReviewV3) => (
    <ReviewView
      loading={false}
      response={review}
      defaultMemberId={memberId}
      scopeIdentity="sample"
      onMemberChange={vi.fn()}
      onViewChange={onViewChange}
    />
  );
  const { rerender } = render(view(response), { wrapper: MemoryRouter });
  return { onViewChange, update: (review: SeriesComparisonReviewV3) => rerender(view(review)) };
}

function sampleProposal() {
  const review = makeSeriesAnalysisReview();
  const reading = review.players[0]?.current;
  const answer = reading?.answer;
  if (!reading || answer?.status !== "proposal") throw new Error("Missing proposal");
  const first = answer.actions[0];
  const second = answer.actions[1];
  if (!first || !second) throw new Error("Missing choice");
  return { review, reading, answer, first, second };
}

function samplePrevious() {
  const review = makeFourPlayerSeriesAnalysisReview();
  const player = review.players.find((item) => item.previous);
  if (!player?.previous) throw new Error("Missing historical example");
  return { review, player, previous: player.previous };
}

describe("ReviewView", () => {
  it("keeps the short hypothesis and choices visible while expanding the reasoning and actions independently", async () => {
    const user = userEvent.setup();
    const { review, answer, first, second } = sampleProposal();
    renderReview(review);
    expect(screen.getByRole("heading", { name: answer.headline })).toBeVisible();
    const branch = within(screen.getByRole("region", { name: "状況で使い分ける手" }));
    expect(branch.getByRole("heading", { name: answer.question })).toBeVisible();
    expect(branch.getByRole("heading", { name: first.when })).toBeVisible();
    expect(branch.getByRole("heading", { name: second.when })).toBeVisible();
    for (const action of answer.actions) {
      const item = branch
        .getAllByRole("listitem")
        .find((candidate) => within(candidate).queryByText(action.choose));
      if (!item) throw new Error("Missing choice");
      const choice = within(item);
      for (const text of [action.when, action.choose, action.concession, action.switch])
        expect(choice.getByText(text)).toBeVisible();
      expect(choice.getByRole("button", { name: /利点・手番後の確認・根拠/u })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
    }
    for (const text of [answer.observation, answer.mechanism, answer.question, answer.check]) {
      expect(screen.getByText(text)).toBeVisible();
    }
    for (const text of [
      answer.reasoning,
      answer.alternative,
      answer.limitations,
      first.benefit,
      second.benefit,
    ]) {
      expect(screen.queryByText(text)).not.toBeInTheDocument();
    }
    await user.click(screen.getByRole("button", { name: "別の見方と判断の手掛かり" }));
    expect(screen.getByText(answer.reasoning)).toBeVisible();
    expect(screen.getByText(answer.alternative)).toBeVisible();
    await user.click(
      branch.getByRole("button", { name: `利点・手番後の確認・根拠（${first.choose}）` }),
    );
    for (const text of [first.goal, first.benefit, first.concession, first.watch, first.switch]) {
      expect(screen.getByText(text)).toBeVisible();
    }
    expect(screen.queryByText(second.watch)).not.toBeInTheDocument();
    const figure = within(screen.getByRole("figure"));
    const table = figure.getByRole("table", { name: "同じ条件で比べた指標" });
    expect(table).toHaveTextContent("目的地への到着が多い考察の着目点21 / 3組+66.67");
    expect(table).toHaveTextContent("割合の差が基準未満");
    expect(figure.getByText(/全27組/u)).toBeVisible();
    expect(figure.queryByText(/平均 2.33回/u)).not.toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: "根拠と反例" });
    await user.click(trigger);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(answer.limitations)).toBeVisible();
    const source = within(dialog.getByRole("region", { name: "物件収益順位が1.5位以内" }));
    expect(source.getByText(/勝利した試合のほうが/u)).toBeVisible();
    const comparison = within(source.getByRole("table", { name: "物件収益順位が1.5位以内の比較" }));
    expect(comparison.getByRole("row", { name: /^優勝（/u })).toHaveTextContent(
      "優勝（3戦）平均 2.33回",
    );
    expect(comparison.getByRole("row", { name: /^優勝以外/u })).toHaveTextContent(
      "優勝以外（9戦）平均 1回",
    );
    expect(source.queryByText(/同じ開催内で/u)).not.toBeInTheDocument();
    await user.click(source.getByRole("button", { name: /比較の内訳/u }));
    expect(source.getByText(/全12戦/u)).toHaveTextContent(
      "優勝は3戦（25%）、2位は3戦（25%）、3・4位は6戦（50%）",
    );
    expect(source.getByText(/同じ開催内で/u)).toHaveTextContent(/同数は1開催/u);
    expect(source.getByText(/開催を一つずつ除いても/u)).toHaveTextContent(
      /平均到着回数の差の向きは変わりません/u,
    );
    expect(dialog.getByRole("link", { name: "第10戦の試合結果を開く" })).toHaveAttribute(
      "href",
      "/matches/match-10",
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.getByText(first.switch)).toBeVisible();
  });

  it("shows conditional rates with tied ranks and hides rates for one or two games", async () => {
    const user = userEvent.setup();
    const { review, reading } = sampleProposal();
    setRevenueComparison(reading);
    renderReview(review);
    const figure = within(screen.getByRole("figure"));
    const metrics = figure.getByRole("table", { name: "同じ条件で比べた指標" });
    expect(metrics).toHaveTextContent("物件収益順位が上考察の着目点10 / 2組+50");
    expect(metrics).toHaveTextContent("平均では有利な差なし6 / 5組+6.25");
    await user.click(figure.getByRole("button", { name: "物件収益順位ごとの入賞率と最終順位" }));
    const ranks = within(figure.getByRole("table", { name: "物件収益順位別の最終順位と入賞率" }));
    expect(ranks.getByRole("row", { name: /^1位/u })).toHaveTextContent("66.7%2/3戦");
    expect(ranks.getByRole("row", { name: /^3[.]5位/u })).toHaveTextContent("—0/2戦");
  });

  it("does not round a rejected 632 of 2107 pair gap up to the selection threshold", () => {
    const { review, reading } = sampleProposal();
    const citation = reading.citations[0];
    if (!citation?.figure) throw new Error("Missing comparison");
    review.scope.matchCount = 92;
    citation.groups = [
      { label: "優勝", count: 43, mean: 2 },
      { label: "優勝以外", count: 49, mean: 1 },
    ];
    citation.figure.metrics = [
      { metric: "D", decision: "selected", favorable: 2107, tied: 0, unfavorable: 0 },
      { metric: "M", decision: "below_threshold", favorable: 632, tied: 1475, unfavorable: 0 },
      { metric: "S", decision: "non_positive", favorable: 0, tied: 2107, unfavorable: 0 },
    ];
    renderReview(review);
    expect(screen.getByRole("figure")).toHaveTextContent("+30未満");
  });

  it("omits an ambiguous or unreadable figure without suppressing the proposal", () => {
    const { review, reading, answer } = sampleProposal();
    const citation = reading.citations[0];
    const first = citation?.groups[0];
    const second = citation?.groups[1];
    if (!citation || !first || !second) throw new Error("Missing groups");
    const { update } = renderReview(review);
    expect(screen.getByRole("figure")).toBeVisible();
    for (const patch of [
      { id: "missing" },
      { label: " " },
      { comparison: " " },
      { unit: "試合" },
      { groups: [first] },
      { groups: [first, second, first] },
      ...[
        { mean: null },
        { mean: Infinity },
        { mean: -1 },
        { mean: second.mean },
        { count: 0 },
        { count: 1.5 },
        { count: 4 },
        { label: " " },
        { label: second.label + " " },
      ].map((change) => ({ groups: [{ ...first, ...change }, second] })),
      { unit: "位", groups: [{ ...first, mean: 0 }, second] },
      { unit: "差（位）", groups: [{ ...first, mean: -3.1 }, second] },
    ]) {
      reading.citations = [{ ...citation, ...patch }];
      update(structuredClone(review));
      expect(screen.queryByRole("figure")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("navigation", { name: "選択範囲の全試合で確かめる" }),
      ).not.toBeInTheDocument();
      expect(screen.getByText(answer.observation)).toBeVisible();
    }
  });

  it("shows the shared situation once and both risks before expanding tradeoffs", async () => {
    const user = userEvent.setup();
    renderReview(makeFourPlayerSeriesAnalysisReview(), "member_ponta");
    const choices = within(screen.getByRole("region", { name: "目的ごとの得失を比べる" }));
    expect(choices.getByText("赤マスのある近道なら先着を狙える")).toBeVisible();
    expect(choices.getByText("赤マスに止まると買い物の資金が減ります。")).toBeVisible();
    expect(choices.getByText("相手に援助金を譲るかもしれません。")).toBeVisible();
    expect(choices.getAllByText("手を見直す目安")).toHaveLength(2);
    expect(choices.getByText("先着されたら、新しい目的地までの距離を見直します。")).toBeVisible();
    await user.click(choices.getByRole("button", { name: /手番後の確認.*優勝/u }));
    expect(choices.getByText("援助金を自分の物件購入に使えます。")).toBeVisible();
    expect(choices.queryByText("次の目的地を追う準備ができます。")).not.toBeInTheDocument();
  });

  it("shows each priority and change of plan beside the condition when several may apply", async () => {
    const user = userEvent.setup();
    const { review, answer, first, second } = sampleProposal();
    answer.presentation = "list";
    answer.question = "相手の先着を防ぐか、次の移動手段を確保するか？";
    Object.assign(first, {
      when: "相手が目的地に近い",
      goal: "先着の機会を残す",
      choose: "目的地に近づく",
      switch: "相手の先着が確実なら売り場へ向かう",
    });
    Object.assign(second, {
      when: "移動カードが足りない",
      goal: "次の移動手段を残す",
      choose: "途中の売り場に寄る",
      switch: "直行なら先着できる場合は寄り道をやめる",
    });
    renderReview(review);
    const choices = within(screen.getByRole("region", { name: "選べる手" }));
    expect(choices.getByText(/複数の条件が同時に当てはまるとき/u)).toBeVisible();
    for (const action of answer.actions) {
      const item = choices.getByText(action.when).closest("li");
      if (!item) throw new Error("Missing choice");
      for (const text of [action.goal, action.choose, action.concession, action.switch]) {
        expect(within(item).getByText(text)).toBeVisible();
      }
      await user.click(within(item).getByRole("button"));
      expect(within(item).getByText(action.watch)).toBeVisible();
      for (const text of [action.goal, action.switch])
        expect(screen.getAllByText(text)).toHaveLength(1);
    }
  });

  it("states identical cues only once across actions and their details", async () => {
    const user = userEvent.setup();
    const { review, answer, first, second } = sampleProposal();
    answer.presentation = "tradeoff";
    first.when = "移動カードで目的地に届きそうなとき";
    second.when = "移動カードで目的地に届きそうな場合";
    second.switch = first.switch;
    renderReview(review);
    expect(screen.getByText(first.when)).toBeVisible();
    expect(screen.queryByText(second.when)).not.toBeInTheDocument();
    expect(screen.getByText(first.switch)).toBeVisible();
    expect(screen.getByText(answer.question)).toBeVisible();
    for (const button of screen.getAllByRole("button", { name: /手番後の確認/u })) {
      await user.click(button);
    }
    expect(screen.getByText(first.watch)).toBeVisible();
    expect(screen.getByText(second.watch)).toBeVisible();
    expect(screen.getAllByText(first.switch)).toHaveLength(1);
  });

  it("states a shared goal once and distinguishes the conditions for a list", () => {
    const { review, answer, first, second } = sampleProposal();
    answer.presentation = "list";
    second.goal = first.goal;
    renderReview(review);
    const choices = within(screen.getByRole("region", { name: "選べる手" }));
    expect(choices.getAllByText(first.goal)).toHaveLength(1);
    for (const { when, choose } of answer.actions) {
      const item = choices.getByRole("heading", { name: when }).closest("li");
      if (!item) throw new Error("Missing choice");
      expect(within(item).getByText(choose)).toBeVisible();
    }
  });

  it("keeps the decision visible without repeating its summary when opening the alternative", async () => {
    const user = userEvent.setup();
    const { review, answer, first } = sampleProposal();
    answer.presentation = "single";
    answer.actions = [first];
    answer.headline = answer.question;
    answer.reasoning = answer.mechanism;
    first.when = answer.question;
    renderReview(review);
    expect(screen.getAllByText(answer.question)).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "別の見方と判断の手掛かり" }));
    expect(screen.getByText(answer.alternative)).toBeVisible();
    expect(screen.getAllByText(answer.mechanism)).toHaveLength(1);
    const choice = within(screen.getByRole("region", { name: "試してみる手" }));
    expect(choice.getByRole("heading", { name: "試してみる手" })).toBeVisible();
    expect(choice.getByText(first.choose)).toBeVisible();
    expect(choice.getByText(first.concession)).toBeVisible();
    expect(choice.getByText(first.switch)).toBeVisible();
  });

  it("clarifies the previous match within the selected scope only for a reading citing H6", () => {
    const { review, reading, answer } = sampleProposal();
    const citation = reading.citations[0];
    if (!citation) throw new Error("Missing citation");
    reading.citations.push({ ...citation, id: "H6" });
    answer.evidence.push("H6");
    const { update } = renderReview(review);
    expect(screen.queryByRole("figure")).not.toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent(
      "ここでの「前戦」は、選んだ条件に当てはまる直前の試合です。",
    );
    update(makeSeriesAnalysisReview());
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });

  it.each(["single", "list"] as const)(
    "keeps %s choices independent of other players and layout controls",
    (presentation) => {
      const { review, answer, first, second } = sampleProposal();
      answer.presentation = presentation;
      if (presentation === "single") answer.actions = [first];
      renderReview(review);
      expect(screen.getByText(first.choose)).toBeVisible();
      expect(screen.getByText(first.switch)).toBeVisible();
      if (presentation === "single")
        expect(screen.queryByText(/複数の条件/u)).not.toBeInTheDocument();
      expect(screen.queryByText(second.choose) !== null).toBe(presentation === "list");
      expect(screen.queryByRole("region", { name: "状況で使い分ける手" })).not.toBeInTheDocument();
      expect(
        screen.queryByRole("region", { name: "目的ごとの得失を比べる" }),
      ).not.toBeInTheDocument();
    },
  );

  it("groups supporting and contrary pairs by citation even when a match belongs to both", async () => {
    const user = userEvent.setup();
    const { review, reading, answer } = sampleProposal();
    const citation = reading.citations[0];
    const sample = citation?.examples[0];
    if (!citation || !sample) throw new Error("Missing evidence");
    const shared = { ...sample, matchId: "match-18", matchIndex: 18, rank: 3, value: 1 };
    reading.citations.push({
      ...citation,
      id: "H2",
      label: "目的地への到着なし",
      comparison: "カード売り場回数の平均を比べます。",
      groups: [
        { label: "入賞", count: 4, mean: 1.5 },
        { label: "下位", count: 8, mean: 0.5 },
      ],
      examples: [
        { ...sample, matchId: "match-13", matchIndex: 13, rank: 1, value: 2 },
        { ...sample, kind: "counter", matchId: "match-10", matchIndex: 10, rank: 2, value: 0 },
        { ...shared, kind: "support" },
        { ...shared, kind: "counter" },
      ],
    });
    answer.evidence.push("H2");
    renderReview(review);
    await user.click(screen.getByRole("button", { name: "根拠と反例" }));
    const dialog = within(await screen.findByRole("dialog"));
    const other = within(dialog.getByRole("region", { name: citation.label }));
    for (const name of ["傾向に沿う例", "反例"])
      expect(other.getByRole("heading", { name })).toBeVisible();
    const examples = within(dialog.getByRole("region", { name: "目的地への到着なし" }));
    for (const [name, index] of [
      ["傾向に沿う組み合わせ", 13],
      ["逆の結果になった組み合わせ", 10],
    ] as const) {
      const pair = within(examples.getByRole("group", { name }));
      expect(pair.getByRole("heading", { name })).toBeVisible();
      expect(pair.getAllByRole("link")).toHaveLength(2);
      expect(pair.getByRole("link", { name: `第${index}戦の試合結果を開く` })).toHaveAttribute(
        "href",
        `/matches/match-${index}`,
      );
      expect(pair.getByRole("link", { name: "第18戦の試合結果を開く" })).toHaveAttribute(
        "href",
        "/matches/match-18",
      );
      expect(pair.getByText("入賞")).toBeVisible();
      expect(pair.getByText("下位")).toBeVisible();
    }
  });

  it("uses only the cited evidence, retains half ranks, distinguishes close means and escapes plain text", async () => {
    const user = userEvent.setup();
    const { review, answer, first, reading } = sampleProposal();
    review.scope.matchCount = 1000;
    const citation: ReviewCitation = {
      id: "profit",
      label: "物件収益の順位",
      comparison:
        "相手より上位の試合と下位の試合で、差（相手−本人）の平均を比べます。\n\n本人側は+0.25位、相手側は+0.251位、比較差は−0.001位です。\n\n<em>参考値です。</em>",
      unit: "差（位）",
      groups: [
        { label: "相手より上位", count: 500, mean: 1.001 },
        { label: "相手より下位", count: 500, mean: 1.002 },
      ],
      examples: [
        {
          kind: "support",
          matchId: "match-5",
          matchIndex: 5,
          playedAt: "2026-07-05T12:00:00Z",
          rank: 2,
          value: 1.5,
          opponentRank: 3,
          opponentValue: 1.5,
        },
      ],
    };
    answer.headline = "<strong>先着を狙う</strong>";
    reading.citations.push(citation);
    answer.evidence.push(citation.id);
    first.refs = [citation.id];
    renderReview(review);
    expect(screen.getByText(answer.headline)).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: `利点・手番後の確認・根拠（${first.choose}）` }),
    );
    await user.click(screen.getByRole("button", { name: "この手の根拠" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.queryByText("目的地への到着回数")).not.toBeInTheDocument();
    expect(dialog.getByText(/差（相手−本人）の平均/u)).toBeVisible();
    expect(dialog.getByText("平均差 +1.001位")).toBeVisible();
    expect(dialog.getByText("平均差 +1.002位")).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "比較の内訳（物件収益の順位）" }));
    expect(
      dialog.getByText("本人側は+0.25位、相手側は+0.251位、比較差は−0.001位です。"),
    ).toBeVisible();
    expect(dialog.getByText("<em>参考値です。</em>")).toBeVisible();
    const support = dialog.getByRole("group", { name: "傾向に沿う例" });
    expect(support).toHaveTextContent("本人は1.5位（最終2位）");
    expect(support).toHaveTextContent("相手は1.5位（最終3位）");
    expect(dialog.queryByRole("heading", { name: "反例" })).not.toBeInTheDocument();
  });

  it.each([
    { ahead: 4, behind: 4, gain: 2, loss: 2, expected: ["+0.5", "-0.5"] },
    { ahead: 4, behind: 4, gain: 0, loss: 0, expected: ["0", "0"] },
    { ahead: 201, behind: 201, gain: 1, loss: 1, expected: ["+0.005", "-0.005"] },
    { ahead: 4, behind: 21_000, gain: 0, loss: 1, expected: ["0", "-0.00005"] },
  ])(
    "pairs signed arrival gaps with their respective groups (+$gain/$ahead ahead, -$loss/$behind behind)",
    async ({ ahead, behind, gain, loss, expected }) => {
      const user = userEvent.setup();
      const { review, reading } = sampleProposal();
      const citation = reading.citations[0];
      if (!citation) throw new Error("Missing evidence");
      review.scope.matchCount = ahead + behind;
      citation.label = "相手との目的地到着回数の差";
      citation.comparison = "差（本人−相手）の平均を比べます。";
      citation.examples = [];
      citation.unit = "差（回）";
      citation.groups = [
        { label: "相手より上位", count: ahead, mean: gain / ahead },
        { label: "相手より下位", count: behind, mean: -loss / behind },
      ];
      renderReview(review);
      await user.click(screen.getByRole("button", { name: "根拠と反例" }));
      const dialog = within(await screen.findByRole("dialog"));
      expect(dialog.getByText(/差（本人−相手）の平均/u)).toBeVisible();
      const comparison = within(dialog.getByRole("table", { name: `${citation.label}の比較` }));
      expect(comparison.getByRole("row", { name: /相手より上位/u })).toHaveTextContent(
        `相手より上位（${ahead}戦）平均差 ${expected[0]}回`,
      );
      expect(comparison.getByRole("row", { name: /相手より下位/u })).toHaveTextContent(
        `相手より下位（${behind.toLocaleString("ja-JP")}戦）平均差 ${expected[1]}回`,
      );
    },
  );

  it.each([
    { other: 1 + Number.EPSILON, rounded: false },
    { other: 1.00001, rounded: true },
  ])(
    "only flags a hidden difference when comparing 1 with $other beyond floating-point noise",
    async ({ other, rounded }) => {
      const user = userEvent.setup();
      const { review, reading } = sampleProposal();
      const citation = reading.citations[0];
      if (!citation) throw new Error("Missing evidence");
      review.scope.matchCount = 200_000;
      citation.comparison = "優勝した試合と、それ以外の試合で平均を比べます。";
      citation.groups = [
        { label: "優勝", count: 100_000, mean: 1 },
        { label: "非優勝", count: 100_000, mean: other },
      ];
      renderReview(review);
      expect(screen.queryByRole("figure")).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "根拠と反例" }));
      const dialog = within(await screen.findByRole("dialog"));
      expect(dialog.getAllByText("平均 1回")).toHaveLength(2);
      expect(dialog.queryAllByText(/表示上の桁数/u)).toHaveLength(rounded ? 1 : 0);
    },
  );

  it("shows the reason for a hold before opening the table and keeps missing averages distinct from zero", async () => {
    const user = userEvent.setup();
    const review = makeFourPlayerSeriesAnalysisReview();
    const player = review.players.find(({ current }) => current?.answer.status === "hold");
    const reading = player?.current;
    const citation = reading?.citations[0];
    if (!player || reading?.answer.status !== "hold" || !citation) throw new Error("Missing hold");
    citation.groups = [
      { label: "勝利", count: 0, mean: null },
      { label: "非勝利", count: 12, mean: 0 },
    ];
    renderReview(review, player.memberId);
    expect(screen.getByText(reading.answer.hold)).toBeVisible();
    expect(screen.getByText(reading.answer.check)).toBeVisible();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保留の根拠を見る" }));
    const table = within(await screen.findByRole("table", { name: `${citation.label}の比較` }));
    expect(table.getByRole("row", { name: /^勝利/u })).toHaveTextContent(
      "勝利（0戦）比較できません",
    );
    expect(table.getByRole("row", { name: /^非勝利/u })).toHaveTextContent(
      "非勝利（12戦）平均 0回",
    );
  });

  it("keeps open evidence only while the same answer survives a newer analysis", async () => {
    const { review, reading } = sampleProposal();
    const { update } = renderReview(review);
    await userEvent.setup().click(screen.getByRole("button", { name: "根拠と反例" }));
    const next = structuredClone(review);
    next.artifact.artifactId = "next-publication";
    next.scope.matchCount += 1;
    const player = next.players[0];
    if (!player) throw new Error("Missing player");
    player.status = "generating";
    player.current = null;
    player.previous = { artifact: review.artifact, matchCount: review.scope.matchCount, reading };
    update(next);
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(/前回分.*12戦/u);
    expect(screen.queryByRole("navigation", { name: "選択範囲の全試合で確かめる" })).toBeNull();
    player.previous = { ...player.previous, reading: { ...reading, readingId: "other-answer" } };
    update(next);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "前回の考察を見る" })).toBeVisible();
  });

  it("keeps a previous reading visible during reservation and generation, then withdraws it", async () => {
    const { review, player } = samplePrevious();
    player.status = "failed";
    review.scope.matchCount = 11;
    const { update } = renderReview(review, player.memberId);
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    player.status = "reserved";
    update(review);
    expect(screen.getByRole("article")).toBeVisible();
    expect(screen.getByText(/今回の分析も、対象は同じ11戦です/u)).toBeVisible();
    expect(screen.getByText(/予約済み/u)).toBeVisible();
    const next = structuredClone(review);
    for (const entry of next.players) if (entry.previous) entry.status = "generating";
    update(next);
    expect(screen.getByRole("article")).toBeVisible();
    expect(screen.getByText(/生成を受け付けました/u)).toBeVisible();
    await userEvent.setup().click(screen.getByRole("button", { name: "根拠と反例" }));
    expect(await screen.findByRole("dialog")).toBeVisible();
    player.previous = null;
    update(review);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("does not carry a reading with more games than the selected scope", () => {
    const { review, player } = samplePrevious();
    player.status = "not_generated";
    review.scope.matchCount = 10;
    renderReview(review, player.memberId);
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.getByText("今回の分析で表示できる考察はありません。")).toBeVisible();
    expect(screen.getByRole("button", { name: "今の差を見る" })).toBeVisible();
  });

  it("lets the reader return to the latest analysis after an automatic carry-over", async () => {
    const user = userEvent.setup();
    const { review, player } = samplePrevious();
    player.status = "not_generated";
    const { update } = renderReview(review, player.memberId);
    expect(screen.getByText(/今回の分析は12戦です。追加の1戦は/u)).toBeVisible();
    expect(screen.queryByText(/表示できる考察はありません/u)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "最新の状態に戻る" }));
    expect(screen.getByText(/表示できる考察はありません/u)).toBeVisible();
    update(structuredClone(review));
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "今の差を見る" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "前回の考察を見る" }));
    expect(screen.getByRole("article")).toBeVisible();
  });

  it("keeps the current charts out of a previous hold", async () => {
    const user = userEvent.setup();
    const { review, player, previous } = samplePrevious();
    previous.reading.answer = {
      status: "hold",
      hold: "開催ごとに結果が異なりました。",
      holdRefs: ["H1"],
      check: "次の開催も目的地への到着回数を確かめます。",
    };
    renderReview(review, player.memberId);
    await user.click(screen.getByRole("button", { name: "前回の考察を見る" }));
    expect(screen.getByText(previous.reading.answer.hold)).toBeVisible();
    expect(
      screen.queryByRole("navigation", { name: "選択範囲の全試合を分析" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "今の差を見る" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "最新の状態に戻る" }));
    expect(screen.getByRole("button", { name: "今の差を見る" })).toBeVisible();
  });

  it.each(["generating", "failed", "budget_shortfall"] as const)(
    "retains the previous generation only by choice during %s and drops it upon current publication",
    async (status) => {
      const user = userEvent.setup();
      const { review, player, previous } = samplePrevious();
      player.status = status;
      review.scope.matchCount = 13;
      const { update } = renderReview(review, player.memberId);
      expect(screen.queryByRole("article")).not.toBeInTheDocument();
      expect(screen.getByText(/前回の考察があります.*公開の分析・11戦/u)).toBeVisible();
      expect(screen.getByText(/追加の2戦は、前回の考察に含まれていません/u)).toBeVisible();
      await user.click(screen.getByRole("button", { name: "前回の考察を見る" }));
      expect(screen.getByText(/前回の考察を表示中.*11戦/u)).toBeVisible();
      expect(screen.getByRole("figure")).toHaveTextContent("優勝以外（8戦）");
      expect(
        screen.queryByRole("navigation", { name: "選択範囲の全試合で確かめる" }),
      ).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "根拠と反例" }));
      expect(await screen.findByRole("dialog")).toHaveAccessibleDescription(
        /おーたか.*前回分.*11戦/u,
      );
      expect(
        within(screen.getByRole("dialog")).getByText(/全11戦を最終順位で分けて/u),
      ).toBeVisible();
      expect(screen.queryByRole("button", { name: /比較の内訳/u })).not.toBeInTheDocument();
      const next = structuredClone(review);
      next.players = next.players.map((entry) =>
        entry.memberId === player.memberId
          ? {
              ...entry,
              status: "ready",
              previous: null,
              current: {
                ...previous.reading,
                readingId: "current",
                answer: {
                  status: "hold",
                  hold: "勝利時との比較ができません。",
                  holdRefs: ["H1"],
                  check: "次の試合で目的地への到着回数を確認します。",
                },
              },
            }
          : entry,
      );
      update(next);
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.queryByText(/前回の考察を表示中/u)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "前回の考察を見る" })).not.toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "今回は判断を保留" })).toBeVisible();
      expect(screen.queryByRole("figure")).not.toBeInTheDocument();
      expect(screen.queryByRole("article")).not.toBeInTheDocument();
    },
  );

  it.each([
    "not_generated",
    "unsupported",
    "reserved",
    "generating",
    "failed",
    "budget_shortfall",
  ] as const satisfies ReadonlyArray<ReviewPlayer["status"]>)(
    "continues to the same analysis when %s without an eligible previous reading",
    async (status) => {
      const user = userEvent.setup();
      const { review, player } = samplePrevious();
      player.status = status;
      player.previous = null;
      const { onViewChange } = renderReview(review, player.memberId);
      expect(screen.queryByRole("article")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "前回の考察を見る" })).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "今の差を見る" }));
      expect(onViewChange).toHaveBeenCalledWith("overview");
    },
  );
});
