import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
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

function renderRadar(
  resource: AchievementResource,
  radar: PlayerRadarDisplay | undefined,
  client = createTestQueryClient(),
) {
  const { gameTitleId, artifact } = resource;
  client.setQueryData(achievementKeys.publication(gameTitleId, artifact.artifactId), resource);
  const section = (
    artifactId: string,
    current: PlayerRadarDisplay | undefined,
    mapMasterId?: string,
  ) => (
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
  return (...args: Parameters<typeof section>) => rerender(section(...args));
}

function scoredRadar(score: number) {
  const radar = playerRadarAggregateDisplay(makeSeriesAnalysisAggregate());
  for (const player of radar.players) {
    for (const axis of player.axes) axis.score = score;
  }
  return radar;
}

function failAchievements(status: number, code: string) {
  server.use(
    http.get("/api/achievements", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Unavailable", status, code, detail: "unavailable" },
        { status },
      ),
    ),
  );
}

describe("AchievementRadarSection", () => {
  it.each([
    [403, "FORBIDDEN"],
    [410, "ANALYSIS_ARTIFACT_EXPIRED"],
  ] as const)(
    "withdraws cached scores after a %i on the same publication",
    async (status, code) => {
      const client = createTestQueryClient();
      renderRadar(makeAchievedResource(), scoredRadar(7), client);
      expect(screen.getByRole("img", { name: "ぽんたの7軸レーダー" })).toBeVisible();
      const refresh = () =>
        act(async () => {
          await client.invalidateQueries({ queryKey: achievementKeys.publications() });
        });
      failAchievements(status, code);
      await refresh();
      expect(await screen.findByText("実績達成の数値を取得できません")).toBeVisible();
      expect(screen.queryAllByRole("img", { name: /7軸レーダー/u })).toHaveLength(0);
      expect(screen.getByRole("img", { name: "ぽんたの6軸レーダー" })).toBeVisible();
      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "プレーヤーレーダーの数値を表で見る" }));
      expect(screen.getByRole("table", { name: "6軸の点数と元の成績" })).toBeVisible();
      expect(screen.queryByRole("link", { name: "実績リストを開く" })).not.toBeInTheDocument();
      failAchievements(503, "SERVICE_UNAVAILABLE");
      await refresh();
      expect(screen.queryAllByRole("img", { name: /7軸レーダー/u })).toHaveLength(0);
      server.use(http.get("/api/achievements", () => HttpResponse.json(makeAchievedResource())));
      await refresh();
      expect(await screen.findByRole("img", { name: "ぽんたの7軸レーダー" })).toBeVisible();
      expect(screen.queryByText("実績達成の数値を取得できません")).not.toBeInTheDocument();
    },
  );

  it("labels retained scores when refreshing the same empty comparison fails", async () => {
    const client = createTestQueryClient();
    const resource = makeAchievedResource();
    const change = renderRadar(resource, undefined, client);
    failAchievements(503, "SERVICE_UNAVAILABLE");
    await act(async () => {
      await client.invalidateQueries({ queryKey: achievementKeys.publications() });
    });
    expect(await screen.findByText("実績達成の数値を取得できません")).toBeVisible();
    expect(screen.getByText(/2026\/08\/09 10:02公開の実績を表示しています/u)).toBeVisible();
    expect(screen.getByRole("table", { name: "実績達成の点数とポイント" })).toBeVisible();
    change(resource.artifact.artifactId, scoredRadar(2));
    expect(screen.getByRole("img", { name: "ぽんたの6軸レーダー" })).toBeVisible();
    expect(screen.queryByText(/公開の実績を表示しています/u)).not.toBeInTheDocument();
  });

  it("removes the previous achievement axis when a new publication has no matching summary", async () => {
    const next = makeAchievedResource();
    next.artifact = { ...next.artifact, artifactId: "artifact-next" };
    next.summaries = next.summaries.filter(({ mapMasterId }) => mapMasterId !== "map_east");
    server.use(http.get("/api/achievements", () => HttpResponse.json(next)));
    const change = renderRadar(makeAchievedResource(), scoredRadar(7));
    change("artifact-current", scoredRadar(7), "map_east");
    expect(screen.getByRole("img", { name: "ぽんたの7軸レーダー" })).toBeVisible();
    change("artifact-next", scoredRadar(2), "map_east");
    expect(await screen.findByText("実績達成は集計待ちです。")).toBeVisible();
    expect(screen.getByRole("img", { name: "ぽんたの6軸レーダー" })).toHaveAccessibleDescription(
      /平均順位：2点/u,
    );
  });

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
    const radar = scoredRadar(7);
    const next = scoredRadar(2);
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
    expect(screen.getByText(/2026\/08\/09 10:02公開のレーダーを表示しています/u)).toBeVisible();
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
