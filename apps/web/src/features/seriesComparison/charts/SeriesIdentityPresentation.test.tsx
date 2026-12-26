import { within } from "@testing-library/dom";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { MatchNoInEventMatrix } from "@/features/seriesComparison/charts/SeriesAnalysisMatchNoMatrix";
import {
  CrownShareBars,
  HeadToHeadMatrix,
} from "@/features/seriesComparison/charts/SeriesAnalysisOverviewCharts";
import { makeSeriesAnalysisAggregate } from "@/test/msw/seriesAnalysisFixtures";

const reversedCanonicalPlayers = [
  { displayName: "おーたか", memberId: "member_otaka" },
  { displayName: "あかねまみ", memberId: "member_akane_mami" },
  { displayName: "ぽんた", memberId: "member_ponta" },
  { displayName: "いーゆー", memberId: "member_eu" },
];

describe("series artifact presentation", () => {
  it("shows observed wins and losses without upgrading a neutral head-to-head signal", () => {
    const players = reversedCanonicalPlayers.slice(0, 2);
    render(
      <HeadToHeadMatrix
        players={players}
        entries={players.map(({ memberId }, index) => ({
          averageAssetsDiff: null,
          averageRankDiff: index === 0 ? 0.2 : -0.2,
          betterRankCount: index === 0 ? 12 : 8,
          betterRankRate: index === 0 ? 0.6 : 0.4,
          itemId: `head-to-head:${memberId}`,
          matchCount: 20,
          opponentMemberId: players[1 - index]!.memberId,
          qualityStatus: "ok",
          relativeIntensity: "low",
          sampleMaturity: "early",
          signal: "neutral",
          subjectMemberId: memberId,
        }))}
      />,
    );
    expect(
      screen.getByRole("cell", { name: /おーたか対あかねまみ、上位率60%、互角、12勝8敗/u }),
    ).toHaveTextContent("12勝8敗・4勝リード");
    expect(
      screen.getByRole("cell", { name: /あかねまみ対おーたか、上位率40%、互角、8勝12敗/u }),
    ).toHaveTextContent("8勝12敗・4勝ビハインド");
  });

  it("preserves the player order supplied by the artifact", () => {
    render(
      <CrownShareBars
        players={reversedCanonicalPlayers}
        shares={[
          { displayName: "いーゆー", memberId: "member_eu", share: 0.1 },
          { displayName: "ぽんた", memberId: "member_ponta", share: 0.2 },
          { displayName: "あかねまみ", memberId: "member_akane_mami", share: 0.3 },
          { displayName: "おーたか", memberId: "member_otaka", share: 0.4 },
        ]}
      />,
    );

    expect(screen.getAllByRole("term").map((item) => item.textContent)).toEqual([
      "おーたか",
      "あかねまみ",
      "ぽんた",
      "いーゆー",
    ]);
    expect(
      screen.getByRole("img", {
        name: "平均順位首位に残った比率。おーたか 40%、あかねまみ 30%、ぽんた 20%、いーゆー 10%",
      }),
    ).toBeInTheDocument();
  });

  it("uses the artifact category instead of inferring it from the match number", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisAggregate();
    const [sourceEntry] = response.matchNoInEvent.entries;
    if (!sourceEntry) throw new Error("match-number fixture is missing");
    response.matchNoInEvent.entries = [
      { ...sourceEntry, category: "regular", matchNoInEvent: 5 },
      { ...sourceEntry, category: "additional", matchNoInEvent: 2 },
    ];

    render(
      <MatchNoInEventMatrix entries={response.matchNoInEvent.entries} players={response.players} />,
    );

    const regular = screen.getByRole("table", { name: "通常試合の開催内順別傾向" });
    expect(within(regular).getByText("第5試合")).toBeInTheDocument();
    expect(within(regular).queryByText("第2試合")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "追加試合" }));
    const additional = screen.getByRole("table", { name: "追加試合の開催内順別傾向" });
    expect(within(additional).getByText("第2試合")).toBeInTheDocument();
  });

  it("does not synthesize a zero-valued player row omitted by the artifact", () => {
    const response = makeSeriesAnalysisAggregate();
    const [sourceEntry] = response.matchNoInEvent.entries;
    if (!sourceEntry) throw new Error("match-number fixture is missing");
    response.players = [{ displayName: "いーゆー", memberId: "member_eu" }, ...response.players];

    render(
      <MatchNoInEventMatrix entries={response.matchNoInEvent.entries} players={response.players} />,
    );

    const regular = screen.getByRole("table", { name: "通常試合の開催内順別傾向" });
    expect(within(regular).getAllByRole("cell")).toHaveLength(sourceEntry.players.length);
    expect(within(regular).queryByLabelText(/いーゆー、第1試合/u)).not.toBeInTheDocument();
  });
});
