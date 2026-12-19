import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { beforeAll, describe, expect, it } from "vitest";

import { loadSeriesAnalysisAdminPage } from "@/app/routeModules";
import type { SeriesAnalysisAdminOverview } from "@/shared/api/seriesAnalysis";
import { decodeSeriesAnalysisAdminOverview } from "@/shared/api/seriesAnalysisEnvelopeSchemas";
import { setDevUser } from "@/test/auth";
import { setupMsw } from "@/test/msw/lifecycle";
import { makeSeriesAnalysisAdminOverview } from "@/test/msw/seriesAnalysisFixtures";
import { server } from "@/test/msw/server";
import { renderApp } from "@/test/renderApp";
import { uuidV4 } from "@/test/uuid";

setupMsw();

describe("analysis administration routes", () => {
  // Compile the real lazy route and validator before interaction waits start.
  // Route guards, HTTP requests, and response validation still run normally.
  beforeAll(async () => {
    await Promise.all([
      loadSeriesAnalysisAdminPage(),
      decodeSeriesAnalysisAdminOverview(makeSeriesAnalysisAdminOverview()),
    ]);
  });

  it("renders the job ledger and sends contract-valid idempotent recalculation requests", async () => {
    setDevUser();
    const requests: Array<{ path: string; body: unknown; key: string | null }> = [];
    const recalculations = "/api/admin/series-analysis/recalculations";
    const user = userEvent.setup();
    server.use(
      http.get("/api/admin/series-analysis/overview", () => {
        const overview = makeSeriesAnalysisAdminOverview();
        const successfulJob = overview.recentJobs[0];
        if (!successfulJob) throw new Error("job history fixture is required");
        const response = {
          ...overview,
          recentJobs: [
            successfulJob,
            {
              ...successfulJob,
              finishedAt: "2026-08-08T02:02:00.000Z",
              jobId: "job-timeout",
              resultDisposition: "none",
              safeFailureCode: "hard_timeout",
              status: "timed_out",
            },
          ],
        } satisfies SeriesAnalysisAdminOverview;
        return HttpResponse.json(response);
      }),
      ...[recalculations, recalculations + "/all"].map((path) =>
        http.post(path, async ({ request }) => {
          requests.push({
            path,
            body: await request.clone().json(),
            key: request.headers.get("Idempotency-Key"),
          });
        }),
      ),
    );

    const { router } = renderApp("/admin/analysis");
    await screen.findByRole("heading", { name: "全体の実行状況" });
    const history = screen.getByRole("table");
    expect(within(history).getByRole("row", { name: /桃太郎電鉄2.*成功/u })).toHaveTextContent(
      /試合更新.*公開/u,
    );
    expect(
      within(history).getByRole("row", { name: /桃太郎電鉄2.*タイムアウト/u }),
    ).toHaveTextContent("時間上限");
    await waitFor(() => expect(router.state.location.search).toBe("?gameTitleId=gt_momotetsu_2"));

    await user.click(screen.getByRole("button", { name: "この作品を再計算" }));
    expect(await screen.findByText("桃太郎電鉄2の再計算を受け付けました")).toBeVisible();

    const allTitleAction = screen.getByRole("button", { name: "全作品を再計算" });
    await waitFor(() => expect(allTitleAction).toBeEnabled());
    await user.click(allTitleAction);
    const dialog = await screen.findByRole("alertdialog", {
      name: "全作品の再計算を予約しますか？",
    });
    expect(dialog).toHaveTextContent("1作品を対象として予約します");
    expect(requests).toEqual([
      {
        path: recalculations,
        body: { gameTitleId: "gt_momotetsu_2" },
        key: expect.stringMatching(uuidV4),
      },
    ]);
    await user.click(within(dialog).getByRole("button", { name: "全作品を再計算" }));
    expect(await screen.findByText("1作品の再計算を受け付けました")).toBeVisible();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual({
      path: recalculations + "/all",
      body: { confirmation: "all_titles" },
      key: expect.stringMatching(uuidV4),
    });
    expect(requests[1]?.key).not.toBe(requests[0]?.key);
  });

  it(
    "keeps manually refreshed analysis jobs when returning through the default title route",
    { timeout: 15_000 },
    async () => {
      const user = userEvent.setup();
      setDevUser();
      let requests = 0;
      server.use(
        http.get("/api/admin/series-analysis/overview", () => {
          requests += 1;
          const overview = makeSeriesAnalysisAdminOverview();
          for (const job of overview.recentJobs) {
            job.gameTitleName = requests === 1 ? "初回の処理履歴" : "更新済みの処理履歴";
          }
          return HttpResponse.json(overview);
        }),
      );
      const { router, queryClient } = renderApp("/admin/analysis");
      expect(await screen.findByText("初回の処理履歴")).toBeInTheDocument();
      // Refresh the settled title route, after the default-title URL handoff has committed.
      await waitFor(() =>
        expect(new URLSearchParams(router.state.location.search).get("gameTitleId")).toBe(
          makeSeriesAnalysisAdminOverview().selectedTitle?.gameTitleId,
        ),
      );
      // Refresh stays disabled until the title-scoped read after the handoff settles.
      await waitFor(
        () => expect(screen.getByRole("button", { name: "状態を更新" })).toBeEnabled(),
        { timeout: 5000 },
      );
      expect(requests).toBe(1);
      await user.click(screen.getByRole("button", { name: "状態を更新" }));
      expect(
        await screen.findByText("更新済みの処理履歴", {}, { timeout: 5000 }),
      ).toBeInTheDocument();
      await user.click(screen.getByRole("link", { name: "試合" }));
      expect(await screen.findByRole("region", { name: "試合一覧" })).toBeInTheDocument();
      await user.click(screen.getByRole("link", { name: "分析" }));
      expect(await screen.findByText("更新済みの処理履歴")).toBeInTheDocument();
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(screen.queryByText("初回の処理履歴")).not.toBeInTheDocument();
      expect(requests).toBe(2);
    },
  );

  it("does not load or expose analysis controls to an ordinary user", async () => {
    setDevUser("account_eu");
    let overviewRequests = 0;
    server.use(
      http.get("/api/admin/series-analysis/overview", () => {
        overviewRequests += 1;
        return HttpResponse.json({});
      }),
    );

    renderApp("/admin/analysis");

    const surface = await screen.findByRole("region", { name: "運用担当の権限が必要です" });
    expect(within(surface).getByRole("alert")).toHaveTextContent("運用担当・管理者専用です");
    expect(screen.getByRole("link", { name: "試合" })).toHaveAttribute("href", "/matches");
    expect(screen.queryByRole("button", { name: "この作品を再計算" })).not.toBeInTheDocument();
    expect(overviewRequests).toBe(0);
  });
});
