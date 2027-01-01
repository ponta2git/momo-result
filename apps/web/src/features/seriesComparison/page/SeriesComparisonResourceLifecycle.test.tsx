import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { beforeAll, describe, expect, it } from "vitest";

import { SeriesComparisonPage } from "@/features/seriesComparison/page/SeriesComparisonPage";
import {
  invalidateAfterMatchDeleted,
  invalidateAfterMatchUpdated,
} from "@/shared/api/cacheInvalidation";
import type { ProblemDetails } from "@/shared/api/problemDetails";
import { seriesAnalysisKeys, seriesPlayerRadarKeys } from "@/shared/api/queryKeys";
import { decodeSeriesAnalysisArtifact } from "@/shared/api/seriesAnalysisArtifactDecoder";
import { createDeferred } from "@/test/deferred";
import { setupMsw } from "@/test/msw/lifecycle";
import {
  analysisArtifact,
  makeSeriesAnalysisAggregate,
  makeSeriesAnalysisMatchContext,
  makeSeriesAnalysisOptions,
  makeSeriesAnalysisReview,
  makeFourPlayerSeriesAnalysisReview,
  makeSeriesAnalysisScopeStatus,
  makeSeriesAnalysisStatus,
} from "@/test/msw/seriesAnalysisFixtures";
import { makeShortWindowOutlookSummary } from "@/test/msw/seriesAnalysisOutlookFixtures";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";
import { selectOption } from "@/test/selectOption";

setupMsw();
// This suite controls HTTP readiness, not cold source transformation in the test runner.
// Keep the real views and validators, loading them before the resource-lifecycle deadlines.
beforeAll(() =>
  Promise.all([
    import("@/features/seriesComparison/page/SeriesAnalysisOverviewView"),
    import("@/features/seriesComparison/page/SeriesAnalysisFlowView"),
    import("@/features/seriesComparison/page/SeriesAnalysisReviewView"),
    decodeSeriesAnalysisArtifact("aggregateV5", makeSeriesAnalysisAggregate()),
    decodeSeriesAnalysisArtifact("reviewV3", makeSeriesAnalysisReview()),
  ]),
);

function renderPage(path = "/analytics/series") {
  const queryClient = createTestQueryClient();
  const { router } = renderWithRouter(queryClient, path, [
    { path: "/analytics/series", Component: SeriesComparisonPage },
  ]);
  return { queryClient, router };
}

function expiredArtifact() {
  return HttpResponse.json(
    {
      code: "ANALYSIS_ARTIFACT_EXPIRED",
      status: 410,
      title: "Artifact expired",
      detail: "The requested artifact is no longer retained.",
      type: "about:blank",
    } satisfies ProblemDetails,
    { status: 410 },
  );
}

describe("SeriesComparisonPage resource lifecycle", () => {
  it("drops the previous outlook warning when a title becomes empty and its replacement fails", async () => {
    const user = userEvent.setup();
    const single = await makeShortWindowOutlookSummary([[1, 2, 3, 4]]);
    server.use(
      http.get("/api/analytics/series-comparison/v1/outlook-summary", () =>
        HttpResponse.json({
          ...single,
          qualityStatus: "reference",
          recent: { ...single.recent, qualityStatus: "reference" },
        }),
      ),
    );
    const { queryClient } = renderPage("/analytics/series?view=outlook");
    const summary = within(await screen.findByRole("region", { name: "比較条件" }));
    expect(await summary.findByText("総合成績は参考値")).toBeVisible();
    expect(summary.getByText("1戦")).toBeVisible();

    const replacement = { ...analysisArtifact, artifactId: "empty", inputRevision: "13" };
    server.use(
      http.get("/api/analytics/series-comparison/v2/status", () =>
        HttpResponse.json(makeSeriesAnalysisStatus({ currentArtifact: replacement })),
      ),
      http.get("/api/analytics/series-comparison/v2/scope-status", () =>
        HttpResponse.json(
          makeSeriesAnalysisScopeStatus({
            artifactId: replacement.artifactId,
            state: "empty",
            currentHasMatches: false,
            publishedHasMatches: false,
          }),
        ),
      ),
      http.get(
        "/api/analytics/series-comparison/v1/outlook-summary",
        () => new HttpResponse(null, { status: 503 }),
      ),
    );
    await user.click(await summary.findByRole("button", { name: "表示を更新" }));
    expect(await summary.findByText("0戦")).toBeVisible();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(summary.getByText("対象試合なし")).toBeVisible();
    expect(summary.queryByText(/参考値/u)).not.toBeInTheDocument();
  });

  it.each([
    { name: "current", path: "/analytics/series", previous: false },
    { name: "previous", path: "/analytics/series#review-member-member_otaka", previous: true },
  ])(
    "withdraws $name evidence as soon as the publication changes, even if its replacement fails",
    async ({ path, previous }) => {
      const user = userEvent.setup();
      const gate = createDeferred();
      let changed = false;
      let attempted = false;
      server.use(
        http.get("/api/analytics/series-comparison/v2/status", () =>
          HttpResponse.json(
            makeSeriesAnalysisStatus({
              currentArtifact: changed
                ? { ...analysisArtifact, artifactId: "replacement", inputRevision: "13" }
                : analysisArtifact,
            }),
          ),
        ),
        http.get("/api/analytics/series-comparison/v3/review", async ({ request }) => {
          if (new URL(request.url).searchParams.get("artifactId") === "replacement") {
            attempted = true;
            await gate.promise;
            return new HttpResponse(null, { status: 503 });
          }
          return HttpResponse.json(makeFourPlayerSeriesAnalysisReview());
        }),
      );
      const { queryClient } = renderPage(path);
      if (previous)
        await user.click(await screen.findByRole("button", { name: "前回の考察を見る" }));
      await user.click(await screen.findByRole("button", { name: "根拠と反例" }));
      expect(screen.getByRole("dialog")).toBeVisible();
      try {
        changed = true;
        await act(async () =>
          queryClient.refetchQueries({
            queryKey: seriesAnalysisKeys.status(analysisArtifact.gameTitleId),
            exact: true,
          }),
        );
        await waitFor(() => expect(attempted).toBe(true));
        expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();
        expect(screen.queryByRole("article", { hidden: true })).not.toBeInTheDocument();
      } finally {
        gate.resolve();
      }
      await screen.findByText("戦績データを読み込めません");
      expect(screen.queryByRole("article")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "前回の考察を見る" })).not.toBeInTheDocument();
    },
  );

  it.each([
    { resource: "v2/options", key: seriesAnalysisKeys.options(), retry: "比較対象を再読み込み" },
    {
      resource: "v2/status",
      key: seriesAnalysisKeys.status(analysisArtifact.gameTitleId),
      retry: "状態を再確認",
    },
    {
      resource: "v2/scope-status",
      key: seriesPlayerRadarKeys.scopeStatus({
        gameTitleId: analysisArtifact.gameTitleId,
        artifactId: analysisArtifact.artifactId,
      }),
      retry: "戦績データを再読み込み",
    },
    {
      resource: "v3/match-context",
      key: seriesAnalysisKeys.matchContext({
        gameTitleId: analysisArtifact.gameTitleId,
        artifactId: analysisArtifact.artifactId,
        matchId: "match-12",
      }),
      retry: "戦績データを再読み込み",
    },
  ])(
    "closes the open previous evidence when $resource denies access, without stale fallback on retry",
    async ({ resource, key, retry }) => {
      const user = userEvent.setup();
      let denied = false;
      let reviews = 0;
      server.use(
        http.get("/api/analytics/series-comparison/" + resource, () => {
          return denied ? new HttpResponse(null, { status: 403 }) : undefined;
        }),
        http.get("/api/analytics/series-comparison/v3/review", () => {
          reviews++;
          return reviews === 1
            ? HttpResponse.json(makeFourPlayerSeriesAnalysisReview())
            : new HttpResponse(null, { status: 503 });
        }),
      );
      const { queryClient } = renderPage(
        "/analytics/series?focusMatchId=match-12#review-member-member_otaka",
      );
      await user.click(await screen.findByRole("button", { name: "前回の考察を見る" }));
      await user.click(screen.getByRole("button", { name: "根拠と反例" }));
      expect(within(screen.getByRole("dialog")).getAllByRole("link").length).toBeGreaterThan(0);
      denied = true;
      await act(async () => queryClient.refetchQueries({ queryKey: key, exact: true }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.queryByRole("article")).not.toBeInTheDocument();
      if (resource === "v2/status") {
        expect(screen.getByText("現在、この条件で分析結果を表示できません。")).toBeVisible();
      }
      expect(reviews).toBe(1);
      denied = false;
      await user.click(await screen.findByRole("button", { name: retry }));
      await waitFor(() => expect(reviews).toBe(2));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(screen.queryByRole("article")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "前回の考察を見る" })).not.toBeInTheDocument();
    },
  );

  it.each([
    { name: "edit", invalidate: invalidateAfterMatchUpdated },
    { name: "deletion", invalidate: invalidateAfterMatchDeleted },
  ])(
    "does not restore previous examples after a match $name and a failed reread",
    async ({ invalidate }) => {
      const user = userEvent.setup();
      let changed = false;
      server.use(
        http.get("/api/analytics/series-comparison/v3/review", () =>
          changed
            ? new HttpResponse(null, { status: 503 })
            : HttpResponse.json(makeFourPlayerSeriesAnalysisReview()),
        ),
      );
      const { queryClient } = renderPage("/analytics/series#review-member-member_otaka");
      await user.click(await screen.findByRole("button", { name: "前回の考察を見る" }));
      await user.click(screen.getByRole("button", { name: "根拠と反例" }));
      expect(screen.getByRole("dialog")).toBeVisible();
      changed = true;
      await act(async () => invalidate(queryClient, "match-5"));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.queryByRole("article")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "前回の考察を見る" })).not.toBeInTheDocument();
    },
  );

  it.each(["v2/options", "v2/status", "v2/scope-status", "v3/review"])(
    "keeps the verified current proposal through a transient %s failure on the same publication",
    async (resource) => {
      const user = userEvent.setup();
      const { queryClient } = renderPage();
      const headline = await screen.findByText("先着の見込みが変わるときにカードを切る");
      let attempts = 0;
      server.use(
        http.get("/api/analytics/series-comparison/" + resource, () => {
          attempts++;
          return new HttpResponse(null, { status: 503 });
        }),
      );
      await user.click(screen.getByRole("button", { name: "表示を更新" }));
      await waitFor(() => expect(attempts).toBe(1));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(headline).toBeVisible();
      expect(headline.closest("[inert]")).toBeNull();
      await user.click(screen.getByRole("button", { name: "根拠と反例" }));
      expect(within(screen.getByRole("dialog")).getByText("平均 2.33回")).toBeInTheDocument();
    },
  );

  it.each([401, 403, 410])(
    "withdraws previous readings after definitive HTTP %s even when recovery fails",
    async (status) => {
      const user = userEvent.setup();
      let requests = 0;
      server.use(
        http.get("/api/analytics/series-comparison/v3/review", () => {
          requests++;
          if (requests === 1) return HttpResponse.json(makeFourPlayerSeriesAnalysisReview());
          if (requests === 2)
            return status === 410 ? expiredArtifact() : new HttpResponse(null, { status });
          return new HttpResponse(null, { status: 503 });
        }),
      );
      const { queryClient } = renderPage("/analytics/series#review-member-member_otaka");
      await user.click(await screen.findByRole("button", { name: "前回の考察を見る" }));
      expect(screen.getByRole("article")).toBeVisible();
      await user.click(screen.getByRole("button", { name: "表示を更新" }));
      await waitFor(() => expect(requests).toBe(status === 410 ? 3 : 2));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(screen.queryByRole("article")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "前回の考察を見る" })).not.toBeInTheDocument();
      const retry = await screen.findByRole("button", { name: "戦績データを再読み込み" });
      await user.click(retry);
      await waitFor(() => expect(requests).toBe(status === 410 ? 4 : 3));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(screen.queryByRole("article")).not.toBeInTheDocument();
    },
  );

  it("revalidates previous readings after an uncited match changes while viewing a match", async () => {
    const user = userEvent.setup();
    let requests = 0;
    server.use(
      http.get("/api/analytics/series-comparison/v3/review", () => {
        const response = makeFourPlayerSeriesAnalysisReview();
        if (++requests > 1) for (const member of response.players) member.previous = null;
        return HttpResponse.json(response);
      }),
    );
    const { queryClient } = renderPage("/analytics/series#review-member-member_otaka");
    await user.click(await screen.findByRole("button", { name: "前回の考察を見る" }));
    await user.click(screen.getByRole("tab", { name: "分析する" }));
    await screen.findByRole("heading", { name: "順位と基礎比較" });
    await act(async () => invalidateAfterMatchUpdated(queryClient, "match-5"));
    await user.click(screen.getByRole("tab", { name: "次戦に備える" }));
    await screen.findByText(/考察の生成を受け付けました/u);
    expect(requests).toBe(2);
    expect(screen.queryByRole("button", { name: "前回の考察を見る" })).not.toBeInTheDocument();
  });

  it("reads newly completed answers on return even when the analysis version has not changed", async () => {
    const user = userEvent.setup();
    let ready = false;
    server.use(
      http.get("/api/analytics/series-comparison/v3/review", () => {
        const response = makeSeriesAnalysisReview();
        if (!ready) {
          for (const player of response.players) {
            player.status = "generating";
            player.current = null;
          }
        }
        return HttpResponse.json(response);
      }),
    );
    renderPage();
    await screen.findByText(/考察の生成を受け付けました/u);
    await user.click(screen.getByRole("tab", { name: "分析する" }));
    await screen.findByRole("heading", { name: "順位と基礎比較" });
    ready = true;
    await user.click(screen.getByRole("tab", { name: "次戦に備える" }));
    expect(await screen.findByText("先着の見込みが変わるときにカードを切る")).toBeVisible();
  });

  it("does not present the previous scope as results for a failed new selection", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("/api/analytics/series-comparison/v3/review", ({ request }) =>
        new URL(request.url).searchParams.has("seasonMasterId")
          ? HttpResponse.json({ title: "Unavailable" }, { status: 503 })
          : HttpResponse.json(makeSeriesAnalysisReview()),
      ),
    );
    const { router } = renderPage();
    await screen.findByText("先着の見込みが変わるときにカードを切る");
    await user.click(screen.getByRole("button", { name: "比較対象を変更" }));
    await selectOption(user, screen.getByRole("combobox", { name: "シーズン" }), "season_current");
    expect(await screen.findByText("戦績データを読み込めません")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "戦績データを再読み込み" })).toBeEnabled(),
    );
    expect(new URLSearchParams(router.state.location.search).get("seasonMasterId")).toBe(
      "season_current",
    );
    expect(screen.queryByText("先着の見込みが変わるときにカードを切る")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "根拠と反例" })).not.toBeInTheDocument();
  });

  it("waits for the first publication without requesting unavailable review or aggregate data", async () => {
    const artifactRequests: string[] = [];
    server.use(
      http.get("/api/analytics/series-comparison/v2/status", () =>
        HttpResponse.json(
          makeSeriesAnalysisStatus({
            artifactFreshness: "unavailable",
            calculation: {
              finishedAt: null,
              requestedAt: "2026-08-09T02:00:00.000Z",
              startedAt: null,
              status: "queued",
              trigger: "initial_backfill",
            },
            currentArtifact: null,
          }),
        ),
      ),
      http.get("/api/analytics/series-comparison/v5/aggregate", ({ request }) => {
        artifactRequests.push(new URL(request.url).pathname);
      }),
      http.get("/api/analytics/series-comparison/v3/review", ({ request }) => {
        artifactRequests.push(new URL(request.url).pathname);
      }),
    );
    const { queryClient } = renderPage();
    expect(
      await screen.findByRole("heading", { name: "戦績データの計算を待っています" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByRole("button", { name: "状態を再確認" })).toBeEnabled();
    expect(screen.queryByRole("tabpanel")).not.toBeInTheDocument();
    expect(artifactRequests).toEqual([]);
  });

  it.each(["overview", "review"] as const)(
    "recovers an expired %s publication without fetching the inactive resource",
    async (view) => {
      const replacement = { ...analysisArtifact, artifactId: "replacement", inputRevision: "13" };
      let statusRequests = 0;
      const artifactRequests: Array<{ kind: string; artifactId: string | null }> = [];
      server.use(
        http.get("/api/analytics/series-comparison/v2/status", () => {
          statusRequests += 1;
          return HttpResponse.json(
            makeSeriesAnalysisStatus({
              currentArtifact: statusRequests === 1 ? analysisArtifact : replacement,
            }),
          );
        }),
        ...(["aggregate", "review"] as const).map((kind) =>
          http.get(
            `/api/analytics/series-comparison/${kind === "aggregate" ? "v5" : "v3"}/${kind}`,
            ({ request }) => {
              const artifactId = new URL(request.url).searchParams.get("artifactId");
              artifactRequests.push({ kind, artifactId });
              if (artifactId === analysisArtifact.artifactId) return expiredArtifact();
              return HttpResponse.json(
                kind === "aggregate"
                  ? makeSeriesAnalysisAggregate(replacement)
                  : { ...makeSeriesAnalysisReview(), artifact: replacement },
              );
            },
          ),
        ),
      );
      const { queryClient } = renderPage(`/analytics/series?view=${view}`);
      expect(
        await screen.findByRole("tabpanel", {
          name: view === "overview" ? "今の差" : "次戦に備える",
        }),
      ).toBeInTheDocument();
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(screen.queryByText("戦績データを読み込めません")).not.toBeInTheDocument();
      const kind = view === "overview" ? "aggregate" : "review";
      expect(artifactRequests).toEqual([
        { kind, artifactId: analysisArtifact.artifactId },
        { kind, artifactId: replacement.artifactId },
      ]);
      expect(statusRequests).toBe(2);
    },
  );

  it("does not retry an expired aggregate on a cached publication after status fails", async () => {
    let statusRequests = 0;
    let aggregateRequests = 0;
    server.use(
      http.get("/api/analytics/series-comparison/v2/status", () => {
        return ++statusRequests > 1 ? new HttpResponse(null, { status: 503 }) : undefined;
      }),
      http.get("/api/analytics/series-comparison/v5/aggregate", () => {
        aggregateRequests++;
        return expiredArtifact();
      }),
    );
    const { queryClient } = renderPage("/analytics/series?view=overview");
    await waitFor(() => {
      expect(statusRequests).toBe(2);
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(aggregateRequests).toBe(1);
  });

  it("does not repeat expired aggregate recovery when switching analysis tabs", async () => {
    const user = userEvent.setup();
    let statusRequests = 0;
    let aggregateRequests = 0;
    server.use(
      http.get("/api/analytics/series-comparison/v2/status", () => {
        statusRequests += 1;
      }),
      http.get("/api/analytics/series-comparison/v5/aggregate", () => {
        aggregateRequests += 1;
        if (aggregateRequests === 1) return;
        return expiredArtifact();
      }),
    );
    const { queryClient } = renderPage("/analytics/series?view=overview");
    await screen.findByRole("tabpanel", { name: "今の差" });
    await user.click(await screen.findByRole("button", { name: "表示を更新" }));
    await waitFor(() => {
      expect(statusRequests).toBe(3);
      expect(aggregateRequests).toBe(3);
      expect(queryClient.isFetching()).toBe(0);
      expect(screen.getByText("最新の戦績データを取得できません")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("tab", { name: "推移" }));
    await waitFor(() => {
      expect(screen.getByRole("tabpanel", { name: "推移" })).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "累積入賞率" })).toBeInTheDocument();
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(statusRequests).toBe(3);
    expect(aggregateRequests).toBe(3);
    expect(screen.getByRole("button", { name: "表示を更新" })).toBeEnabled();
  });

  it("retries a failed options request without presenting an empty title directory", async () => {
    const user = userEvent.setup();
    let attempts = 0;
    server.use(
      http.get("/api/analytics/series-comparison/v2/options", () => {
        attempts += 1;
        if (attempts > 1) return;
        return HttpResponse.json({ title: "Unavailable" }, { status: 503 });
      }),
    );
    renderPage();
    expect(await screen.findByText("対象作品を読み込めません")).toBeInTheDocument();
    expect(screen.queryByText("登録されている作品がありません")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "比較対象を再読み込み" }));
    expect(await screen.findByText("先着の見込みが変わるときにカードを切る")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "比較対象を再読み込み" })).not.toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("loads only the active view and refreshes the mutable review on return", async () => {
    const user = userEvent.setup();
    const aggregateResponseGate = createDeferred();
    const reviewReturnGate = createDeferred();
    const aggregateIds: Array<string | null> = [];
    const reviewIds: Array<string | null> = [];
    server.use(
      http.get("/api/analytics/series-comparison/v5/aggregate", async ({ request }) => {
        aggregateIds.push(new URL(request.url).searchParams.get("artifactId"));
        await aggregateResponseGate.promise;
      }),
      http.get("/api/analytics/series-comparison/v3/review", async ({ request }) => {
        reviewIds.push(new URL(request.url).searchParams.get("artifactId"));
        if (reviewIds.length > 1) await reviewReturnGate.promise;
      }),
    );

    const { router } = renderPage();
    expect(await screen.findByRole("region", { name: "戦績比較" })).toBeInTheDocument();
    expect(await screen.findByRole("tab", { name: "次戦に備える" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await screen.findByText("先着の見込みが変わるときにカードを切る")).toBeInTheDocument();

    expect(aggregateIds).toEqual([]);
    expect(reviewIds).toEqual([analysisArtifact.artifactId]);

    const analysisPurposeTab = screen.getByRole("tab", { name: "分析する" });
    await user.click(analysisPurposeTab);
    expect(screen.getByLabelText("分析を読み込み中")).toBeInTheDocument();
    expect(analysisPurposeTab).toHaveAttribute("aria-selected", "true");
    expect(analysisPurposeTab).toHaveFocus();
    await act(async () => {
      aggregateResponseGate.resolve();
    });
    expect(await screen.findByRole("heading", { name: "順位と基礎比較" })).toBeInTheDocument();
    expect(screen.getByRole("tabpanel", { name: "今の差" })).toBeInTheDocument();
    expect(analysisPurposeTab).toHaveFocus();
    expect(router.state.location.search).toContain("view=overview");

    expect(aggregateIds).toEqual([analysisArtifact.artifactId]);
    try {
      await user.click(screen.getByRole("tab", { name: "次戦に備える" }));
      await waitFor(() =>
        expect(reviewIds).toEqual([analysisArtifact.artifactId, analysisArtifact.artifactId]),
      );
      expect(screen.getByLabelText("「次戦に備える」を読み込み中")).toBeInTheDocument();
      expect(screen.queryByRole("article", { hidden: true })).not.toBeInTheDocument();
    } finally {
      reviewReturnGate.resolve();
    }
    await screen.findByText("先着の見込みが変わるときにカードを切る");
    expect(screen.getByRole("tabpanel", { name: "次戦に備える" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "分析する" }));
    expect(await screen.findByRole("tabpanel", { name: "今の差" })).toBeInTheDocument();

    expect(aggregateIds).toEqual([analysisArtifact.artifactId]);
    expect(reviewIds).toHaveLength(2);
  });

  it("keeps the focused disclosure usable while refreshing status and then the same publication", async () => {
    const user = userEvent.setup();
    const statusGate = createDeferred();
    const aggregateGate = createDeferred();
    let statusRequests = 0;
    let aggregateRequests = 0;
    server.use(
      http.get("/api/analytics/series-comparison/v2/status", async () => {
        statusRequests += 1;
        if (statusRequests === 1) return;
        await statusGate.promise;
        return HttpResponse.json(
          makeSeriesAnalysisStatus({
            artifactFreshness: "stale",
            calculation: {
              finishedAt: null,
              requestedAt: "2026-08-09T02:00:00.000Z",
              startedAt: "2026-08-09T02:00:01.000Z",
              status: "running",
              trigger: "match_mutation",
            },
          }),
        );
      }),
      http.get("/api/analytics/series-comparison/v5/aggregate", async () => {
        aggregateRequests += 1;
        if (aggregateRequests > 1) await aggregateGate.promise;
      }),
    );
    renderPage("/analytics/series?view=flow");
    const disclosure = await screen.findByRole("button", {
      name: "4人の累積入賞率の推移の数値を表で見る",
    });

    try {
      await user.click(screen.getByRole("button", { name: "表示を更新" }));
      await waitFor(() => expect(statusRequests).toBe(2));
      expect(screen.getByRole("button", { name: "表示を更新中" })).toBeDisabled();
      expect(aggregateRequests).toBe(1);

      await act(async () => statusGate.resolve());
      await waitFor(() => expect(aggregateRequests).toBe(2));
      expect(screen.getByRole("button", { name: "表示を更新中" })).toBeDisabled();
      expect(await screen.findByText("新しい戦績データを計算中です")).toBeInTheDocument();
      expect(disclosure.closest("[inert]")).toBeNull();
      await user.click(disclosure);
      expect(disclosure).toHaveFocus();
      const table = screen.getByRole("table", { name: "4人の累積入賞率の推移の数値" });
      expect(within(table).getByRole("row", { name: "第12戦 75%" })).toBeInTheDocument();
    } finally {
      statusGate.resolve();
      aggregateGate.resolve();
    }
    expect(await screen.findByRole("button", { name: "表示を更新" })).toBeEnabled();
    expect(disclosure).toHaveFocus();
    expect(disclosure).toHaveAttribute("aria-expanded", "true");
    expect(statusRequests).toBe(2);
    expect(aggregateRequests).toBe(2);
  });

  it("pins season and map aggregate requests to the published artifact", async () => {
    const user = userEvent.setup();
    const requests: Array<Record<string, string>> = [];
    server.use(
      http.get("/api/analytics/series-comparison/v5/aggregate", ({ request }) => {
        const params = new URL(request.url).searchParams;
        requests.push(Object.fromEntries(params));
        const seasonMasterId = params.get("seasonMasterId");
        if (!seasonMasterId) return;
        const mapMasterId = params.get("mapMasterId");
        const aggregate = makeSeriesAnalysisAggregate();
        return HttpResponse.json({
          ...aggregate,
          scope: {
            ...aggregate.scope,
            seasonMasterId,
            ...(mapMasterId
              ? { kind: "season_map", mapMasterId, displayName: "今シーズン・東日本編" }
              : { kind: "season", displayName: "今シーズン" }),
          },
          summary: { ...aggregate.summary, averageRankSpread: mapMasterId ? 0.8 : 0.5 },
        });
      }),
    );
    const { router } = renderPage("/analytics/series?view=overview");

    expect(await screen.findByRole("region", { name: "戦績比較" })).toBeInTheDocument();
    expect(await screen.findByText("全マップ・全シーズン")).toBeVisible();
    expect(screen.queryByRole("button", { name: "全シーズンで見る" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /比較対象を変更/u }));
    await selectOption(user, screen.getByRole("combobox", { name: "シーズン" }), "season_current");
    await selectOption(user, screen.getByRole("combobox", { name: "マップ" }), "map_east");

    await waitFor(() => expect(screen.getByLabelText("現在の順位差")).toHaveTextContent("0.8位"));
    const selection = { seasonMasterId: "season_current", mapMasterId: "map_east" };
    expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toMatchObject(
      selection,
    );
    expect(requests.at(-1)).toMatchObject({
      ...selection,
      gameTitleId: analysisArtifact.gameTitleId,
      artifactId: analysisArtifact.artifactId,
    });
  });

  it("widens a linked match to all seasons on the same map and restores the link on Back", async () => {
    const user = userEvent.setup();
    const options = makeSeriesAnalysisOptions();
    const other = {
      gameTitleId: "other_title",
      displayName: "別の作品",
      confirmedMatchCount: 0,
      seasons: [],
      maps: [],
      seasonMapPairs: [],
    };
    const map = { kind: "map", mapMasterId: "map_east", displayName: "東日本編", matchCount: 12 };
    const season = {
      ...map,
      kind: "season_map",
      seasonMasterId: "season_current",
      displayName: "今シーズン・東日本編",
    };
    const requests: Array<Record<string, string>> = [];
    server.use(
      http.get("/api/analytics/series-comparison/v2/options", () =>
        HttpResponse.json({
          ...options,
          defaultGameTitleId: other.gameTitleId,
          titles: [other, ...options.titles],
        }),
      ),
      http.get("/api/analytics/series-comparison/v3/match-context", () =>
        HttpResponse.json({ ...makeSeriesAnalysisMatchContext(), scope: season }),
      ),
      http.get("/api/analytics/series-comparison/v5/aggregate", ({ request }) => {
        const params = new URL(request.url).searchParams;
        requests.push(Object.fromEntries(params));
        return HttpResponse.json({
          ...makeSeriesAnalysisAggregate(),
          scope: params.has("seasonMasterId") ? season : map,
        });
      }),
    );
    const selected = { gameTitleId: analysisArtifact.gameTitleId, mapMasterId: map.mapMasterId };
    const linked = {
      ...selected,
      view: "flow",
      seasonMasterId: season.seasonMasterId,
      focusMatchId: "match-12",
    };
    const { router } = renderPage(`/analytics/series?${new URLSearchParams(linked)}`);
    const selection = () => Object.fromEntries(new URLSearchParams(router.state.location.search));
    const clearMatch = { name: "この試合の選択を解除" };
    expect(await screen.findByRole("button", clearMatch)).toBeVisible();
    expect(selection()).toEqual(linked);

    await user.click(screen.getByRole("button", { name: "全シーズンで見る" }));
    await waitFor(() =>
      expect(requests.at(-1)).toEqual({ ...selected, artifactId: analysisArtifact.artifactId }),
    );
    expect(selection()).toEqual({ ...selected, view: "flow" });
    await waitFor(() => expect(screen.queryByRole("button", clearMatch)).not.toBeInTheDocument());
    const summary = screen.getByRole("region", { name: "比較条件" });
    expect(summary).toHaveFocus();
    expect(summary).toHaveAccessibleDescription(/東日本編・全シーズン/u);

    await act(async () => router.navigate(-1));
    expect(await screen.findByRole("button", clearMatch)).toBeVisible();
    expect(selection()).toEqual(linked);
  });
});
