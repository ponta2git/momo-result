import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { PlayerRadarSection } from "@/features/seriesComparison/page/PlayerRadarSection";
import { canonicalResultMembers } from "@/shared/domain/members";
import {
  playerRadarBasisDisplay,
  playerRadarEvaluationDisplay,
} from "@/shared/seriesAnalysis/playerRadarDisplay";
import { makePlayerRadarBasis, makePlayerRadarEvaluation } from "@/test/msw/playerRadarFixtures";

function radarFixture() {
  const evaluation = makePlayerRadarEvaluation();
  evaluation.players.reverse();
  // The display must use published scores, including when the raw amount is zero or negative.
  for (const player of evaluation.players) {
    for (const axis of player.axes) {
      axis.score = 7;
      axis.rawValue =
        axis.axisId === "averageRank" ? 2.125 : axis.axisId === "totalAssetsP10" ? -123 : 0;
    }
  }
  return playerRadarEvaluationDisplay(
    evaluation,
    playerRadarBasisDisplay(makePlayerRadarBasis(), []),
    [],
  );
}

describe("PlayerRadarSection", () => {
  it.each([0, 100])(
    "distinguishes no targets from an unapplied achievement basis with %s total points",
    async (totalPoints) => {
      const user = userEvent.setup();
      const radar = radarFixture();
      // A saved no-target basis can outlive the addition of achievement items.
      radar.achievementCurve = { unavailableReason: "no_target" };
      const achievements = radar.players.map((player) => ({
        memberId: player.memberId,
        displayName: player.displayName,
        earnedPoints: 0,
        totalPoints,
        score: null,
      }));
      render(<PlayerRadarSection radar={radar} achievements={achievements} />);
      await user.click(screen.getByRole("button", { name: "プレーヤーレーダーの数値を表で見る" }));
      const row = screen.getByRole("row", { name: /^実績達成/u });
      expect(within(row).getAllByText(totalPoints ? "基準未適用" : "採点対象外")).toHaveLength(4);
      expect(within(row).getAllByText(`0／${totalPoints}ポイント`)).toHaveLength(4);
      expect(within(row).queryByText("1点")).not.toBeInTheDocument();
    },
  );

  it("groups a common reference warning above the charts and table while retaining unscored axes", async () => {
    const user = userEvent.setup();
    const radar = radarFixture();
    radar.sample = { ...radar.sample, quality: "reference", matchCount: 20, heldEventCount: 5 };
    for (const [index, player] of radar.players.entries()) {
      for (const axis of player.axes) {
        axis.sampleQuality = "reference";
        if (index === 0 && axis.axisId === "revenueP90") {
          axis.score = null;
          axis.scoreUnavailableReasons = ["basis_unavailable"];
        }
      }
    }
    render(<PlayerRadarSection radar={radar} />);
    expect(screen.getAllByText("参考値")).toHaveLength(1);
    expect(screen.getByText("40試合未満・8開催未満")).toBeVisible();
    for (const chart of screen.getAllByRole("img")) {
      expect(chart).toHaveAccessibleDescription(/^成績6軸の点数は参考値です。/u);
      expect(within(chart).queryByText("参考")).not.toBeInTheDocument();
    }
    await user.click(screen.getByRole("button", { name: "プレーヤーレーダーの数値を表で見る" }));
    const table = screen.getByRole("table", { name: "6軸の点数と元の成績" });
    expect(within(table).queryByText(/参考/u)).not.toBeInTheDocument();
    expect(within(table).getAllByText("7点")).toHaveLength(23);
    expect(within(table).getByText("未採点")).toBeInTheDocument();
    expect(within(table).getByText("基準未適用")).toBeInTheDocument();
    expect(screen.getAllByText("参考値")).toHaveLength(1);
  });

  it("opens the saved score and raw value in canonical player order without rescoring in the browser", async () => {
    const user = userEvent.setup();
    const { container } = render(<PlayerRadarSection radar={radarFixture()} />);
    expect(screen.queryByRole("table", { name: "6軸の点数と元の成績" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "プレーヤーレーダーの数値を表で見る" }));
    const table = screen.getByRole("table", { name: "6軸の点数と元の成績" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["観点", ...canonicalResultMembers.map((member) => member.displayName)]);
    expect(within(table).getAllByText("7点")).toHaveLength(24);
    expect(within(table).getAllByText("0万円")).toHaveLength(16);
    expect(within(table).getAllByText("-123万円")).toHaveLength(4);
    expect(container.querySelectorAll('[data-radar-score="7"]')).toHaveLength(24);
    expect(screen.getAllByRole("img")).toHaveLength(4);
    expect(screen.queryByText(/総合点|平均点|総合順位/u)).not.toBeInTheDocument();
    expect(screen.getByLabelText("レーダーの使用基準")).toHaveTextContent(
      "作品共通・2026/09/01適用",
    );
    expect(screen.getByLabelText("レーダーの使用基準")).not.toHaveTextContent(
      "radar-basis-current",
    );
  });

  it("leaves a real gap around an unscored axis and gives reference points a visible non-color meaning", async () => {
    const user = userEvent.setup();
    const radar = radarFixture();
    const player = radar.players[0]!;
    for (const axis of player.axes) {
      if (axis.axisId === "averageRank") axis.sampleQuality = "reference";
      if (axis.axisId === "revenueP90") {
        axis.score = null;
        axis.sampleQuality = "reference";
        axis.scoreUnavailableReasons = ["basis_unavailable"];
      }
    }
    render(<PlayerRadarSection radar={radar} />);
    const chart = screen.getByRole("img", { name: player.displayName + "の6軸レーダー" });
    expect(chart.querySelectorAll("[data-radar-edge]")).toHaveLength(4);
    expect(chart.querySelector('[data-radar-edge="averageRank"]')).not.toBeInTheDocument();
    expect(chart.querySelector('[data-radar-edge="revenueP90"]')).not.toBeInTheDocument();
    expect(chart.querySelector('[data-radar-point="revenueP90"]')).not.toBeInTheDocument();
    expect(chart.querySelector('[data-radar-edge="totalAssetsP90"]')).toHaveAttribute(
      "stroke-dasharray",
    );
    expect(chart.querySelector('[data-radar-edge="totalAssetsMedian"]')).not.toHaveAttribute(
      "stroke-dasharray",
    );
    expect(chart).toHaveAccessibleDescription(/平均順位：7点（参考値）。物件収益（高め）：未採点/u);
    await user.click(screen.getByRole("button", { name: "プレーヤーレーダーの数値を表で見る" }));
    expect(screen.getAllByText("参考値")).toHaveLength(1);
    expect(screen.getByText("基準未適用")).toBeInTheDocument();
  });

  it("preserves both sample shortage and missing-basis reasons while keeping observed zero distinct from no target", () => {
    const radar = radarFixture();
    radar.basis = null;
    radar.sample = { ...radar.sample, quality: "insufficient", matchCount: 2, heldEventCount: 1 };
    for (const player of radar.players) {
      for (const axis of player.axes) {
        axis.score = null;
        axis.sampleQuality = "insufficient";
        axis.scoreUnavailableReasons = ["insufficient_matches", "basis_unavailable"];
      }
    }
    render(<PlayerRadarSection radar={radar} />);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    const table = screen.getByRole("table", { name: "6軸の点数と元の成績" });
    expect(within(table).getAllByText("未採点")).toHaveLength(24);
    expect(screen.getByText("3試合未満のため未採点")).toBeInTheDocument();
    expect(screen.getByLabelText("レーダーの使用基準")).toHaveTextContent("基準未適用");
    expect(within(table).queryByText(/3試合未満|基準未適用/u)).not.toBeInTheDocument();
    expect(within(table).getAllByText("0万円")).toHaveLength(16);
    expect(within(table).queryByText("対象なし")).not.toBeInTheDocument();
  });

  it("opens scoring eligibility and boundaries together by keyboard without making every vertex a tab stop", async () => {
    const user = userEvent.setup();
    render(<PlayerRadarSection radar={radarFixture()} />);
    await user.tab();
    expect(
      screen.getByRole("button", { name: "プレーヤーレーダーの数値を表で見る" }),
    ).toHaveFocus();
    await user.tab();
    const disclosure = screen.getByRole("button", {
      name: "レーダーの採点基準",
    });
    expect(disclosure).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByText("3試合以上（40試合未満または8開催未満は参考値）")).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "点数の境界" });
    expect(within(table).getByRole("columnheader", { name: "10点" })).toBeInTheDocument();
    expect(within(table).getAllByRole("rowheader")).toHaveLength(6);
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("table", { name: "点数の境界" })).not.toBeInTheDocument();
    expect(disclosure).toHaveFocus();
  });
});
