import type { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { confirmedArrivalState } from "@/features/matches/confirmedArrival";
import { MatchDetailPage } from "@/features/matches/detail/MatchDetailPage";
import { completionCheckIntervalMs } from "@/shared/api/completionCheck";
import { matchKeys, seriesAnalysisKeys } from "@/shared/api/queryKeys";
import { setDevUser } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { makeFourPlayerResults, makeMatchDetail } from "@/test/factories";
import { findEnabledButton } from "@/test/findEnabledButton";
import { setupMsw } from "@/test/msw/lifecycle";
import {
  analysisArtifact,
  makeFourPlayerSeriesAnalysisMatchContext,
  makeSeriesAnalysisExcludedMatchContext,
  makeSeriesAnalysisMatchContext,
  makeSeriesAnalysisStatus,
} from "@/test/msw/seriesAnalysisFixtures";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";

setupMsw();

async function dispatchPassiveRefreshSignals() {
  vi.useFakeTimers();
  try {
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(10 * 60 * 1_000);
    });
  } finally {
    vi.useRealTimers();
  }
}

describe("MatchDetailPage", () => {
  let queryClient: QueryClient;
  let user: ReturnType<typeof userEvent.setup>;
  beforeEach(() => {
    setDevUser();
    queryClient = createTestQueryClient();
    user = userEvent.setup();
  });

  function mountDetail(matchId = "match-1") {
    return renderWithRouter(queryClient, "/matches/" + matchId, [
      { path: "/matches/:matchId", element: <MatchDetailPage /> },
      { path: "/matches", element: <p>filtered-list</p> },
      { path: "/held-events/:heldEventId", element: <p>held-event-page</p> },
      { path: "/other", element: <p>other-page</p> },
    ]);
  }

  async function confirmDeletion() {
    await user.click(await screen.findByRole("button", { name: "削除" }));
    const dialog = await screen.findByRole("alertdialog", { name: "試合を削除しますか？" });
    await user.click(within(dialog).getByRole("button", { name: "削除する" }));
  }

  it("keeps a failed delete in the dialog and allows retrying it", async () => {
    let deleteAttempts = 0;
    server.use(
      http.delete("/api/matches/match-1", () => {
        deleteAttempts += 1;
        if (deleteAttempts === 1) {
          return HttpResponse.json(
            {
              code: "INTERNAL_ERROR",
              detail: "delete failed",
              status: 500,
              title: "Delete failed",
              type: "about:blank",
            },
            { status: 500 },
          );
        }
        return HttpResponse.json({ deleted: true, matchId: "match-1" });
      }),
    );

    mountDetail();

    await confirmDeletion();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "予期しないエラーが発生しました。もう一度お試しください。",
    );
    expect(screen.getByRole("heading", { name: "試合を削除しますか？" })).toBeInTheDocument();
    await user.click(await findEnabledButton("削除する"));

    expect(await screen.findByText("held-event-page")).toBeInTheDocument();
    expect(deleteAttempts).toBe(2);
    expect(screen.queryByRole("heading", { name: "試合を削除しますか？" })).not.toBeInTheDocument();
  });

  it("distinguishes missing matches and retries transient detail failures", async () => {
    let attempts = 0;
    server.use(
      http.get("/api/matches/:matchId", () => {
        attempts += 1;
        return attempts === 1
          ? HttpResponse.json({ detail: "temporarily unavailable" }, { status: 500 })
          : HttpResponse.json(makeMatchDetail());
      }),
    );

    mountDetail();

    expect(await screen.findByText("試合詳細を読み込めませんでした")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "試合詳細を再読み込み" }));

    expect(await screen.findByRole("heading", { name: /第1試合の結果/u })).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("reads names and old-event time from the match snapshot without auxiliary directories", async () => {
    const extraRequests: string[] = [];
    server.use(
      ...["held-events", "game-titles", "season-masters", "map-masters"].map((resource) =>
        http.get(`/api/${resource}`, () => {
          extraRequests.push(resource);
          return HttpResponse.json({ detail: "unavailable" }, { status: 500 });
        }),
      ),
      http.get("/api/matches/:matchId", () =>
        HttpResponse.json(
          makeMatchDetail({
            heldEventId: "held-outside-latest-100",
            heldAt: "2020-01-02T03:04:00.000Z",
            gameTitleName: "対象作品",
            seasonName: "対象シーズン",
            mapName: "対象マップ",
            players: makeFourPlayerResults(),
          }),
        ),
      ),
    );
    mountDetail();
    expect(await screen.findByRole("heading", { name: /第1試合の結果/u })).toBeInTheDocument();
    const identity = screen.getByRole("region", { name: "第1試合の開催条件" });
    expect(identity).toHaveTextContent("対象作品");
    expect(identity).toHaveTextContent("対象シーズン");
    expect(identity).toHaveTextContent("対象マップ");
    expect(identity).toHaveTextContent("2020");
    expect(extraRequests).toEqual([]);
  });

  it("shows confirmed absence and a safe return for a missing match", async () => {
    server.use(
      http.get("/api/matches/:matchId", () =>
        HttpResponse.json(
          {
            type: "about:blank",
            title: "Not Found",
            detail: "not found",
            status: 404,
            code: "NOT_FOUND",
          },
          { status: 404 },
        ),
      ),
    );

    mountDetail("missing");

    expect(await screen.findByText("試合が見つかりません")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "試合一覧へ" })).toHaveAttribute("href", "/matches");
    expect(screen.queryByRole("button", { name: "試合詳細を再読み込み" })).not.toBeInTheDocument();
  });

  it("opens the held event before evicting a deleted match and never redirects again after invalidation", async () => {
    const invalidationGate = createDeferred();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockImplementation(async () => {
      await invalidationGate.promise;
    });

    const { router } = mountDetail();
    await screen.findByRole("heading", { name: /第1試合の結果/u });
    const cache = queryClient.getQueryCache();
    const detail = cache.find({ queryKey: matchKeys.detail("match-1") });
    let arrivedBeforeEviction = false;
    const unsubscribe = cache.subscribe((event) => {
      if (event.type === "removed" && event.query === detail) {
        arrivedBeforeEviction = screen.queryByText("held-event-page") !== null;
      }
    });
    await confirmDeletion();
    await waitFor(() => expect(invalidate).toHaveBeenCalled());
    expect(await screen.findByText("held-event-page")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/held-events/held-1");
    expect(arrivedBeforeEviction).toBe(true);
    unsubscribe();
    expect(queryClient.getQueryData(matchKeys.detail("match-1"))).toBeUndefined();
    await act(() => router.navigate("/other"));
    expect(router.state.location.pathname).toBe("/other");

    await act(async () => invalidationGate.resolve());
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(queryClient.getQueryData(matchKeys.detail("match-1"))).toBeUndefined();

    expect(router.state.location.pathname).toBe("/other");
    expect(screen.getByText("other-page")).toBeInTheDocument();
  });

  it("does not navigate after a pending delete succeeds on a page that has unmounted", async () => {
    const deleteGate = createDeferred();
    let deleteStarted = false;
    server.use(
      http.delete("/api/matches/match-1", async () => {
        deleteStarted = true;
        await deleteGate.promise;
        return HttpResponse.json({ deleted: true, matchId: "match-1" });
      }),
    );

    const { router } = mountDetail();

    await confirmDeletion();
    await waitFor(() => expect(deleteStarted).toBe(true));

    await act(() => router.navigate("/other"));
    expect(router.state.location.pathname).toBe("/other");

    await act(async () => deleteGate.resolve());
    await waitFor(() =>
      expect(queryClient.getQueryData(matchKeys.detail("match-1"))).toBeUndefined(),
    );

    expect(router.state.location.pathname).toBe("/other");
    expect(screen.getByText("other-page")).toBeInTheDocument();
  });

  it("does not surface a pending delete failure on a different match detail", async () => {
    const deleteGate = createDeferred();
    let deleteStarted = false;
    server.use(
      http.delete("/api/matches/match-1", async () => {
        deleteStarted = true;
        await deleteGate.promise;
        return HttpResponse.json({ detail: "delete failed" }, { status: 500 });
      }),
    );

    const { router } = mountDetail();

    await confirmDeletion();
    await waitFor(() => expect(deleteStarted).toBe(true));

    await act(() => router.navigate("/matches/match-2"));
    expect(await screen.findByRole("link", { name: "試合結果を編集" })).toHaveAttribute(
      "href",
      "/matches/match-2/edit",
    );
    expect(screen.queryByRole("heading", { name: "試合を削除しますか？" })).not.toBeInTheDocument();

    await act(async () => deleteGate.resolve());
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));

    expect(router.state.location.pathname).toBe("/matches/match-2");
    expect(screen.queryByText("削除に失敗しました")).not.toBeInTheDocument();
    expect(screen.queryByText("delete failed")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "試合を削除しますか？" })).not.toBeInTheDocument();
  });

  it("shows only the pinned artifact’s features without polling a published result", async () => {
    const requests: Array<Record<string, string>> = [];
    let statusAttempts = 0;
    server.use(
      http.get("/api/matches/match-1", () =>
        HttpResponse.json(
          makeMatchDetail({
            players: makeFourPlayerResults([{}, {}, {}, { totalAssetsManYen: -100 }]),
          }),
        ),
      ),
      http.get("/api/analytics/series-comparison/v2/status", () => {
        statusAttempts++;
        return HttpResponse.json(makeSeriesAnalysisStatus());
      }),
      http.get("/api/analytics/series-comparison/v3/match-context", ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams));
        return HttpResponse.json(
          makeFourPlayerSeriesAnalysisMatchContext({ matchId: "match-1", matchIndex: 1 }),
        );
      }),
    );

    mountDetail();

    const features = await screen.findByRole("list", { name: "試合の特徴" });
    expect(within(features).getByText("接戦")).toBeInTheDocument();
    expect(within(features).queryByText("借金あり")).not.toBeInTheDocument();
    expect(screen.getByText(/同じ作品・シーズン・マップの初戦から集計/u)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /特徴を/u })).not.toBeInTheDocument();
    await dispatchPassiveRefreshSignals();
    expect(statusAttempts).toBe(1);
    expect(requests).toEqual([
      {
        artifactId: analysisArtifact.artifactId,
        gameTitleId: "gt_momotetsu_2",
        seasonMasterId: "season_current",
        mapMasterId: "map_east",
        matchId: "match-1",
      },
    ]);
  });

  it.each([
    {
      name: "refetches the same context when status still points to the expired artifact",
      replace: false,
    },
    {
      name: "moves to the replacement context when status points to a new artifact",
      replace: true,
    },
  ])("$name", async ({ replace }) => {
    const replacementArtifact = {
      ...analysisArtifact,
      artifactId: "artifact-replacement",
      inputRevision: "13",
      publishedAt: "2026-08-09T03:00:00.000Z",
    };
    const recoveredArtifact = replace ? replacementArtifact : analysisArtifact;
    let statusAttempts = 0;
    const contextArtifactIds: string[] = [];
    server.use(
      http.get("/api/analytics/series-comparison/v2/status", () => {
        statusAttempts += 1;
        return HttpResponse.json(
          makeSeriesAnalysisStatus({
            currentArtifact: statusAttempts === 1 ? analysisArtifact : recoveredArtifact,
            desired: {
              algorithmVersion: recoveredArtifact.algorithmVersion,
              artifactSchemaVersion: recoveredArtifact.artifactSchemaVersion,
              inputRevision: recoveredArtifact.inputRevision,
            },
          }),
        );
      }),
      http.get("/api/analytics/series-comparison/v3/match-context", ({ request }) => {
        const artifactId = new URL(request.url).searchParams.get("artifactId") ?? "";
        contextArtifactIds.push(artifactId);
        if (contextArtifactIds.length === 1) {
          return HttpResponse.json(
            {
              code: "ANALYSIS_ARTIFACT_EXPIRED",
              detail: "The requested artifact is no longer retained.",
              status: 410,
              title: "Artifact expired",
              type: "about:blank",
            },
            { status: 410 },
          );
        }
        return HttpResponse.json({
          ...makeSeriesAnalysisMatchContext(),
          artifact: recoveredArtifact,
          matchId: "match-1",
        });
      }),
    );

    mountDetail();

    expect(await screen.findByText("接戦")).toBeInTheDocument();
    expect(statusAttempts).toBe(2);
    expect(contextArtifactIds).toEqual([analysisArtifact.artifactId, recoveredArtifact.artifactId]);
  });

  it("offers the next match only on the visit that confirmed it, never on a revisit", async () => {
    const { router } = renderWithRouter(queryClient, "/other", [
      { path: "/matches/:matchId", element: <MatchDetailPage /> },
      { path: "/other", element: <p>other-page</p> },
    ]);
    const state = confirmedArrivalState({
      matchId: "match-1",
      recordedWith: "ocr",
      insightReservation: "reserved",
    });
    const receipt = /次戦の考察を予約しました/u;

    // A state meant for another match is not this match's moment.
    await act(() =>
      router.navigate("/matches/match-1", {
        state: confirmedArrivalState({ ...state.confirmedArrival, matchId: "match-2" }),
      }),
    );
    expect(await screen.findByRole("heading", { name: /の結果$/u })).toBeVisible();
    expect(screen.queryByRole("link", { name: "次の試合を記録" })).not.toBeInTheDocument();
    expect(screen.queryByText(receipt)).not.toBeInTheDocument();

    await act(() => router.navigate("/other"));
    await act(() => router.navigate("/matches/match-1", { state }));
    expect(await screen.findByRole("link", { name: "次の試合を記録" })).toHaveAttribute(
      "href",
      "/ocr/new?heldEventId=held-1",
    );
    expect(screen.getByText(receipt)).toBeVisible();

    // Back and forward restore the same entry as a revisit.
    await act(() => router.navigate(-1));
    expect(await screen.findByText("other-page")).toBeInTheDocument();
    await act(() => router.navigate(1));
    expect(await screen.findByRole("heading", { name: /の結果$/u })).toBeVisible();
    expect(router.state.location.state).toEqual(state);
    expect(screen.queryByText(receipt)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "次の試合を記録" })).not.toBeInTheDocument();
  });

  it("waits for the first analysis without feature content, then follows it to the result", async () => {
    let statusAttempts = 0;
    server.use(
      http.get("/api/analytics/series-comparison/v2/status", () => {
        statusAttempts += 1;
        return HttpResponse.json(
          statusAttempts === 1
            ? makeSeriesAnalysisStatus({
                artifactFreshness: "unavailable",
                calculation: {
                  finishedAt: null,
                  requestedAt: "2026-08-09T01:00:00.000Z",
                  startedAt: null,
                  status: "queued",
                  trigger: "match_mutation",
                },
                currentArtifact: null,
              })
            : makeSeriesAnalysisStatus(),
        );
      }),
    );
    // Fake only the clock the completion check schedules on, and let real time drive the rest.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mountDetail();

      expect(await screen.findAllByText("集計待ち")).toHaveLength(4);
      expect(screen.queryByText("比較データを読み込み中")).not.toBeInTheDocument();
      expect(screen.queryByRole("list", { name: "試合の特徴" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /特徴を/u })).not.toBeInTheDocument();
      expect(statusAttempts).toBe(1);

      // No update control is offered; the page rechecks the accepted calculation itself.
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs));
      expect(await screen.findByText("接戦")).toBeInTheDocument();
      expect(screen.queryByText("集計待ち")).not.toBeInTheDocument();
      expect(statusAttempts).toBe(2);

      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs * 5));
      expect(statusAttempts).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps published badges visible while replacement analysis is queued", async () => {
    server.use(
      http.get("/api/analytics/series-comparison/v2/status", () =>
        HttpResponse.json(
          makeSeriesAnalysisStatus({
            artifactFreshness: "stale",
            calculation: {
              finishedAt: null,
              requestedAt: "2026-08-09T01:30:00.000Z",
              startedAt: null,
              status: "queued",
              trigger: "match_mutation",
            },
          }),
        ),
      ),
    );
    mountDetail();
    expect(await screen.findByText("接戦")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /特徴を/u })).not.toBeInTheDocument();
    expect(screen.getByRole("list", { name: "試合の特徴" }).children).toHaveLength(1);
  });

  it("keeps each player’s saved results and incidents together when analysis fails", async () => {
    let contextAttempts = 0;
    server.use(
      http.get("/api/matches/:matchId", () =>
        HttpResponse.json(
          makeMatchDetail({
            players: makeFourPlayerResults([
              {
                rank: 1,
                revenueManYen: 300,
                incidents: {
                  destination: 1,
                  plusStation: 2,
                  minusStation: 3,
                  cardStation: 4,
                  cardShop: 5,
                  suriNoGinji: 6,
                },
              },
              { rank: 2, revenueManYen: 400 },
              { rank: 3, revenueManYen: 200 },
              { rank: 4, revenueManYen: 100 },
            ]),
          }),
        ),
      ),
      http.get("/api/analytics/series-comparison/v3/match-context", () => {
        contextAttempts += 1;
        return contextAttempts === 1
          ? HttpResponse.json({ title: "series unavailable" }, { status: 500 })
          : HttpResponse.json({
              ...makeSeriesAnalysisMatchContext(),
              matchId: "match-1",
            });
      }),
    );

    mountDetail();

    expect(await screen.findByRole("heading", { name: /第1試合の結果/u })).toBeInTheDocument();
    expect(await screen.findAllByText("比較データなし")).toHaveLength(4);
    const ledger = screen.getByRole("list", { name: "試合の順位と成績" });
    const rows = within(ledger).getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    const player = rows.find((row) => within(row).queryByRole("heading", { name: "ぽんた" }))!;
    expect(within(player).getByText("1位")).toBeInTheDocument();
    expect(within(player).getByText("300万円")).toBeInTheDocument();
    expect(within(player).getByText("プレー順1")).toBeInTheDocument();
    const incidents = within(player).getByLabelText("ぽんたの事件簿");
    expect(incidents).toHaveTextContent(
      /目的地1回プラス駅2回マイナス駅3回カード駅4回カード売り場5回スリの銀次6回/u,
    );
    expect(screen.queryByRole("list", { name: "試合の特徴" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /特徴を/u })).not.toBeInTheDocument();
    expect(screen.queryByText("接戦")).not.toBeInTheDocument();
    expect(contextAttempts).toBe(1);
  });

  it("keeps primary match rows but hides stale analysis after a match revision mismatch", async () => {
    server.use(
      http.get("/api/analytics/series-comparison/v3/match-context", () => {
        return HttpResponse.json(
          makeSeriesAnalysisExcludedMatchContext("match_changed_since_artifact", "match-1"),
        );
      }),
    );

    mountDetail();

    expect(await screen.findAllByText("比較データなし")).toHaveLength(4);
    expect(screen.queryByRole("list", { name: "試合の特徴" })).not.toBeInTheDocument();
    expect(screen.getByRole("list", { name: "試合の順位と成績" }).children).toHaveLength(4);
    expect(screen.getAllByText("比較データなし")).toHaveLength(4);
    expect(screen.queryByText("1.82 → 1.75")).not.toBeInTheDocument();
  });

  it.each([
    [404, "NOT_FOUND"],
    [410, "ANALYSIS_ARTIFACT_EXPIRED"],
  ] as const)(
    "removes derived values after a definitive %s while keeping recorded match results",
    async (status, code) => {
      let response: "success" | "invalid" | "transient" | "waiting" = "success";
      const gate = createDeferred();
      server.use(
        http.get("/api/analytics/series-comparison/v3/match-context", async () => {
          if (response === "waiting") await gate.promise;
          if (response === "invalid" || response === "transient") {
            const responseStatus = response === "invalid" ? status : 503;
            return HttpResponse.json(
              {
                type: "about:blank",
                title: "Unavailable",
                detail: "Unavailable",
                status: responseStatus,
                code: response === "invalid" ? code : "SERVICE_UNAVAILABLE",
              },
              { status: responseStatus },
            );
          }
          return HttpResponse.json({ ...makeSeriesAnalysisMatchContext(), matchId: "match-1" });
        }),
      );
      mountDetail();

      expect(await screen.findByText("接戦")).toBeInTheDocument();
      expect(screen.getByText("1.82 → 1.75")).toBeInTheDocument();
      expect(screen.getByText("0.07改善")).toBeInTheDocument();
      response = "transient";
      await act(async () =>
        queryClient.refetchQueries({ queryKey: seriesAnalysisKeys.matchContextRoot() }),
      );
      expect(screen.getByText("1.82 → 1.75")).toBeInTheDocument();
      response = "invalid";
      await act(async () =>
        queryClient.refetchQueries({ queryKey: seriesAnalysisKeys.matchContextRoot() }),
      );
      await waitFor(() => {
        expect(queryClient.isFetching()).toBe(0);
        expect(screen.queryByText("接戦")).not.toBeInTheDocument();
        expect(screen.queryByText("1.82 → 1.75")).not.toBeInTheDocument();
      });
      expect(screen.getByRole("list", { name: "試合の順位と成績" }).children).toHaveLength(4);
      response = "waiting";
      let refetch: Promise<void> | undefined;
      act(() => {
        refetch = queryClient.refetchQueries({ queryKey: seriesAnalysisKeys.matchContextRoot() });
      });
      await waitFor(() => expect(queryClient.isFetching()).toBeGreaterThan(0));
      expect(screen.queryByText("1.82 → 1.75")).not.toBeInTheDocument();
      await act(async () => {
        gate.resolve();
        await refetch;
      });
      await waitFor(() => expect(screen.getByText("1.82 → 1.75")).toBeInTheDocument());
      expect(screen.getByText("接戦")).toBeInTheDocument();
    },
  );
});
