import { within } from "@testing-library/dom";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { MatchNoInEventMatrix } from "@/features/seriesComparison/charts/SeriesAnalysisMatchNoMatrix";
import {
  CrownShareBars,
  HeadToHeadMatrix,
  RankDistributionBars,
} from "@/features/seriesComparison/charts/SeriesAnalysisOverviewCharts";
import { makeSeriesAnalysisAggregate } from "@/test/msw/seriesAnalysisFixtures";

const reversedCanonicalPlayers = [
  { displayName: "おーたか", memberId: "member_otaka" },
  { displayName: "あかねまみ", memberId: "member_akane_mami" },
  { displayName: "ぽんた", memberId: "member_ponta" },
  { displayName: "いーゆー", memberId: "member_eu" },
];

describe("series artifact presentation", () => {
  it.each([
    [0.2, "平均順位は0.2位上", "平均順位は0.2位下"],
    [0.004, "平均順位は0.01位未満の差で上", "平均順位は0.01位未満の差で下"],
    [2.01 - 2, "平均順位は0.01位上", "平均順位は0.01位下"],
    [0, "平均順位は同じ", "平均順位は同じ"],
  ] as const)(
    "distinguishes a neutral win record from a rank difference of %s",
    (difference, left, right) => {
      const players = reversedCanonicalPlayers.slice(0, 2);
      render(
        <HeadToHeadMatrix
          players={players}
          entries={players.map(({ memberId }, index) => ({
            averageAssetsDiff: null,
            averageRankDiff: index === 0 ? difference : -difference,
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
      const [first, second] = screen.getAllByRole("cell", { name: /平均順位は/u });
      expect(first).toHaveTextContent(left);
      expect(first).toHaveAccessibleName(expect.stringContaining(left));
      expect(second).toHaveTextContent(right);
      expect(second).toHaveAccessibleName(expect.stringContaining(right));
    },
  );

  it.each([
    [0, "0%", "100%"],
    [1 / 2500, "0.1%未満", "99.9%超"],
    [0.001, "0.1%", "99.9%"],
  ] as const)(
    "distinguishes a rare first-place share of %s from never and always",
    (share, first, second) => {
      const players = reversedCanonicalPlayers.slice(0, 2);
      render(
        <CrownShareBars
          players={players}
          shares={players.map((player, index) => ({
            memberId: player.memberId,
            displayName: player.displayName,
            share: index === 0 ? share : 1 - share,
          }))}
        />,
      );
      expect(screen.getAllByRole("definition").map((item) => item.textContent)).toEqual([
        first,
        second,
      ]);
      expect(screen.getByRole("img")).toHaveAccessibleName(
        `平均順位首位に残った比率。おーたか ${first}、あかねまみ ${second}`,
      );
    },
  );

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
    const cells = within(regular).getAllByRole("cell");
    expect(cells).toHaveLength(response.players.length);
    expect(cells[0]).toHaveAccessibleName("いーゆー、第1試合、データなし");
    expect(cells[0]).not.toHaveTextContent("0戦");
    expect(cells[1]).toHaveAccessibleName(/ぽんた、第1試合、3戦/u);
  });

  it("does not infer zero games or wins from a missing record", () => {
    const response = makeSeriesAnalysisAggregate();
    const players = reversedCanonicalPlayers.slice(2);
    render(
      <>
        <RankDistributionBars
          players={players}
          rankDistribution={response.rankDistribution}
          focusedItemIds={[]}
        />
        <HeadToHeadMatrix players={players} entries={[]} />
      </>,
    );
    const counts = screen.getByLabelText("いーゆーの順位回数");
    expect(counts).toHaveTextContent("データなし");
    expect(counts).not.toHaveTextContent(/0戦|0回/u);
    expect(screen.getByRole("cell", { name: "いーゆー対ぽんた、データなし" })).toHaveTextContent(
      "データなし",
    );
  });
});
