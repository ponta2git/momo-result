import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { AchievementRadarSection } from "@/features/seriesComparison/page/AchievementRadarSection";
import { achievementKeys } from "@/shared/api/achievementQueryOptions";
import type { AchievementResource } from "@/shared/api/achievements";
import { playerRadarAggregateDisplay } from "@/shared/seriesAnalysis/playerRadarDisplay";
import type { PlayerRadarDisplay } from "@/shared/seriesAnalysis/playerRadarPresentation";
import { makeAchievedResource } from "@/test/msw/achievementFixtures";
import { setupMsw } from "@/test/msw/lifecycle";
import { makeSeriesAnalysisAggregate } from "@/test/msw/seriesAnalysisFixtures";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";

setupMsw();

const scoringCases: Array<{
  label: string;
  curve: AchievementResource["achievementCurve"];
  score: number;
  explanation: string;
}> = [
  {
    label: "point boundaries",
    curve: { pointThresholds: [10, 20, 40, 60, 80, 100, 125, 150, 200] },
    score: 3,
    explanation: "獲得ポイントが設定された境界に達するごとに、1〜10点で段階的に採点します。",
  },
  {
    label: "explicit legacy percentages",
    curve: { thresholds: [0, 10, 25, 50, 80] },
    score: 4.6,
    explanation: "従来の得点率基準で1〜10点を表示します。",
  },
];

function renderRadar(resource: AchievementResource, radar: PlayerRadarDisplay) {
  const client = createTestQueryClient();
  const { gameTitleId, artifact } = resource;
  client.setQueryData(achievementKeys.publication(gameTitleId, artifact.artifactId), resource);
  const section = (artifactId: string, current: PlayerRadarDisplay, mapMasterId?: string) => (
    <AchievementRadarSection
      gameTitleId={gameTitleId}
      artifactId={artifactId}
      radar={current}
      mapMasterId={mapMasterId}
    />
  );
  const { rerender } = render(section(artifact.artifactId, radar), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    ),
  });
  return (artifactId: string, current: PlayerRadarDisplay, mapMasterId?: string) =>
    rerender(section(artifactId, current, mapMasterId));
}

describe("AchievementRadarSection", () => {
  it.each(scoringCases)(
    "uses the published $label without a six-axis basis",
    async ({ curve, score, explanation }) => {
      const user = userEvent.setup();
      const resource = makeAchievedResource();
      resource.achievementCurve = curve;
      resource.summaries.forEach((summary) => {
        summary.totalPoints = 100;
        const ponta = summary.players.find((player) => player.memberId === "member_ponta")!;
        ponta.earnedPoints = 22;
        ponta.score = score;
      });
      const radar = playerRadarAggregateDisplay(makeSeriesAnalysisAggregate());
      radar.basis = null;
      radar.players.forEach((player) => {
        player.axes.forEach((axis) => {
          axis.score = null;
          axis.scoreUnavailableReasons = ["basis_unavailable"];
        });
      });
      renderRadar(resource, radar);
      expect(screen.getByRole("img", { name: "ぽんたの7軸レーダー" })).toHaveAccessibleDescription(
        expect.stringContaining(`実績達成：${score}点`),
      );
      await user.click(screen.getByRole("button", { name: "レーダーの採点基準" }));
      expect(screen.getByText(explanation, { exact: false })).toBeVisible();
    },
  );

  it("keeps a complete seven-axis snapshot after a new achievement resource fails instead of combining revisions", async () => {
    const user = userEvent.setup();
    const radar = playerRadarAggregateDisplay(makeSeriesAnalysisAggregate());
    const next = structuredClone(radar);
    for (const player of radar.players) {
      for (const axis of player.axes) axis.score = 7;
    }
    for (const player of next.players) {
      for (const axis of player.axes) axis.score = 2;
    }
    const requests: Array<string | null> = [];
    server.use(
      http.get("/api/achievements", ({ request }) => {
        requests.push(new URL(request.url).searchParams.get("artifactId"));
        return HttpResponse.json(
          {
            type: "about:blank",
            title: "Unavailable",
            code: "SERVICE_UNAVAILABLE",
            status: 503,
            detail: "unavailable",
          },
          { status: 503 },
        );
      }),
    );
    const change = renderRadar(makeAchievedResource(), radar);
    expect(screen.getByRole("img", { name: "ぽんたの7軸レーダー" })).toHaveAccessibleDescription(
      /平均順位：7点.*実績達成：10点/u,
    );
    change("artifact-next", next);
    expect(await screen.findByText("実績達成の数値を取得できません")).toBeVisible();
    expect(screen.getByRole("img", { name: "ぽんたの7軸レーダー" })).toHaveAccessibleDescription(
      /平均順位：7点.*実績達成：10点/u,
    );
    expect(requests).toEqual(["artifact-next"]);
    await user.click(screen.getByRole("button", { name: "プレーヤーレーダーの数値を表で見る" }));
    expect(screen.getByRole("link", { name: "実績リストを開く" })).toHaveAttribute(
      "href",
      "/achievements?gameTitleId=gt_momotetsu_2",
    );

    change("artifact-next", next, "map_east");
    expect(screen.queryByRole("img", { name: "ぽんたの7軸レーダー" })).not.toBeInTheDocument();
    expect(screen.getByRole("img", { name: "ぽんたの6軸レーダー" })).toHaveAccessibleDescription(
      /平均順位：2点/u,
    );
  });
});
