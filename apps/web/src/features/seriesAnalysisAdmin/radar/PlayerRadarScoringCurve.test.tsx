import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PlayerRadarScoringCurve } from "@/features/seriesAnalysisAdmin/radar/PlayerRadarScoringCurve";
import { makePlayerRadarEditorView } from "@/test/fixtures/playerRadarEditorView";
import { pointAchievementCurveFixture } from "@/test/msw/playerRadarFixtures";

// SVG markers carry player numbers, whereas the accessible description also lists missing values.
function plottedPlayers(chart: HTMLElement) {
  return Array.from(
    chart.querySelectorAll("g:has(> circle) > text"),
    (label) => label.textContent,
  ).toSorted();
}

describe("PlayerRadarScoringCurve", () => {
  it("compares a published legacy curve against point steps without changing its saved score", () => {
    const model = makePlayerRadarEditorView();
    const before = structuredClone(model.editing!.evaluation!.raw);
    before.basis = null;
    const after = structuredClone(model.editing!.evaluation!.raw);
    after.basis!.achievementCurve = pointAchievementCurveFixture;
    after.achievementCurve = pointAchievementCurveFixture;
    after.players[0]!.achievement!.score = 6;
    render(<PlayerRadarScoringCurve axisId="achievement" before={before} after={after} />);
    const chart = screen.getByRole("img", { name: "実績達成の採点境界と選手の位置" });
    expect(chart).toHaveAccessibleDescription(/50pt、適用中 7点、変更案 6点/u);
    expect(screen.getByText("適用中（従来の得点率）")).toBeVisible();
    // The dashed baseline must interpolate legacy percentages, the proposal must step.
    expect(chart.querySelector('path[fill="none"][stroke-dasharray]')).toHaveAttribute(
      "d",
      expect.stringContaining("L"),
    );
    expect(chart.querySelector('path[fill="none"]:not([stroke-dasharray])')).toHaveAttribute(
      "d",
      expect.stringContaining("V"),
    );
  });

  it("leaves initial achievement scores and the current curve absent while retaining raw points", () => {
    const model = makePlayerRadarEditorView();
    const before = structuredClone(model.editing!.evaluation!.raw);
    before.basis = null;
    before.achievementCurve = { unavailableReason: "basis_unavailable" };
    for (const player of before.players) player.achievement!.score = null;
    const after = structuredClone(before);
    after.achievementCurve = pointAchievementCurveFixture;
    after.players[0]!.achievement!.score = 6;
    render(<PlayerRadarScoringCurve axisId="achievement" before={before} after={after} />);
    expect(screen.getByText("適用中（未適用）")).toBeVisible();
    const chart = screen.getByRole("img", { name: "実績達成の採点境界と選手の位置" });
    expect(chart).toHaveAccessibleDescription(/50pt、適用中 未採点、変更案 6点/u);
    expect(chart.querySelector('path[fill="none"][stroke-dasharray]')).not.toBeInTheDocument();
  });

  it("renders a published point curve as steps without a six-axis basis and keeps the published score", () => {
    const model = makePlayerRadarEditorView();
    const display = structuredClone(model.editing!.evaluation!.raw);
    display.basis = null;
    display.achievementCurve = {
      pointThresholds: [10, 20, 40, 60, 80, 100, 125, 150, 200],
    };
    display.players[0]!.achievement = { earnedPoints: 22, totalPoints: 100, score: 3 };
    render(<PlayerRadarScoringCurve axisId="achievement" before={display} after={display} />);
    const chart = screen.getByRole("img", { name: "実績達成の採点境界と選手の位置" });
    expect(chart).toHaveAccessibleDescription(/22pt、適用中 3点、変更案 3点/u);
    expect(screen.queryByText(/従来の得点率|未適用/u)).not.toBeInTheDocument();
    expect(chart.querySelector('path[fill="none"][stroke-dasharray]')).toHaveAttribute(
      "d",
      expect.stringContaining("V"),
    );
  });

  it("keeps coincident players distinguishable and leaves ineligible scores unscored", () => {
    const model = makePlayerRadarEditorView();
    const before = structuredClone(model.editing!.evaluation!.raw);
    const after = structuredClone(before);
    for (const player of after.players) {
      const cell = player.axes[0]!;
      cell.rawValue = 2;
      cell.score = 8;
    }
    after.players[1]!.axes[0]!.score = null;
    after.players[1]!.axes[0]!.scoreUnavailableReasons = ["insufficient_matches"];
    render(<PlayerRadarScoringCurve axisId="averageRank" before={before} after={after} />);
    const chart = screen.getByRole("img", { name: "平均順位の採点境界と選手の位置" });
    expect(plottedPlayers(chart)).toEqual(["1", "2", "3", "4"]);
    for (const [index, player] of after.players.entries()) {
      const score = index === 1 ? "未採点" : "8点";
      expect(chart).toHaveAccessibleDescription(
        new RegExp(`${player.displayName}: 2位、適用中 [^。]+、変更案 ${score}`, "u"),
      );
      expect(
        within(screen.getByRole("list")).getByText(new RegExp(`\\d ${player.displayName}`, "u")),
      ).toBeVisible();
    }
  });

  it("shows the edited curve for an initial basis without inventing current scores or missing raw values", () => {
    const model = makePlayerRadarEditorView();
    const after = structuredClone(model.editing!.evaluation!.raw);
    const missing = after.players[0]!;
    missing.axes[0]!.rawValue = null;
    missing.axes[0]!.score = null;
    render(<PlayerRadarScoringCurve axisId="averageRank" before={null} after={after} />);
    expect(screen.getByText("適用中（未適用）")).toBeVisible();
    expect(screen.getByText(new RegExp(`${missing.displayName}（実値なし）`, "u"))).toBeVisible();
    const chart = screen.getByRole("img", { name: "平均順位の採点境界と選手の位置" });
    expect(plottedPlayers(chart)).toEqual(["2", "3", "4"]);
    expect(chart).toHaveAccessibleDescription(
      new RegExp(`${missing.displayName}: 実値なし、適用中 未採点、変更案 未採点`, "u"),
    );
  });
});
