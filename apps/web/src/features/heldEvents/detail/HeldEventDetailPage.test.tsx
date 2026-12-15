import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { createMemoryRouter, MemoryRouter, Outlet, Route, Routes, useLocation } from "react-router";
import { RouterProvider } from "react-router/dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HeldEventDetailPage } from "@/features/heldEvents/detail/HeldEventDetailPage";
import { completionCheckIntervalMs, completionCheckLimitMs } from "@/shared/api/completionCheck";
import { heldEventKeys } from "@/shared/api/queryKeys";
import { setDevUser } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { makeHeldEventDetailResponse } from "@/test/factories";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";

setupMsw();

function renderPage() {
  setDevUser();
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/held-events/held-1"]}>
        <Routes>
          <Route element={<HeldEventDetailPage />} path="/held-events/:heldEventId" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

let queryClient: QueryClient;
let user: ReturnType<typeof userEvent.setup>;

function ocrDraft(status: string) {
  return {
    matchDraftId: "draft-ocr-1",
    matchNoInEvent: 1,
    status,
    updatedAt: "2026-01-01T01:00:00.000Z",
  };
}

function missingEvent() {
  return HttpResponse.json(
    {
      code: "NOT_FOUND",
      detail: "held event not found",
      status: 404,
      title: "Not Found",
      type: "about:blank",
    },
    { status: 404 },
  );
}

function LocationProbe() {
  const location = useLocation();
  return (
    <output aria-label="現在のURL">{`${location.pathname}${location.search}${location.hash}`}</output>
  );
}

function renderNavigationPage(path: string | string[]) {
  setDevUser();
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <LocationProbe />
            <Outlet />
          </>
        ),
        children: [
          { path: "/held-events/:heldEventId", element: <HeldEventDetailPage /> },
          { path: "/held-events", element: <p>開催履歴の起点</p> },
          { path: "/matches/:matchId", element: <p>試合結果の起点</p> },
        ],
      },
    ],
    { initialEntries: Array.isArray(path) ? path : [path] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe("HeldEventDetailPage", () => {
  beforeEach(() => {
    queryClient = createTestQueryClient();
    user = userEvent.setup();
  });

  it("moves across events while browser history retains the original list and current actions stay scoped", async () => {
    const events = [
      { id: "held-1", heldAt: "2026-01-01T00:00:00.000Z" },
      { id: "held-2", heldAt: "2026-01-02T00:00:00.000Z" },
      { id: "held-3", heldAt: "2026-01-03T00:00:00.000Z" },
    ];
    server.use(
      http.get("/api/held-events/:heldEventId", ({ params }) => {
        const index = events.findIndex((event) => event.id === params["heldEventId"]);
        const current = events[index];
        if (!current) return HttpResponse.json({ code: "NOT_FOUND" }, { status: 404 });
        const previous = events[index - 1];
        const next = events[index + 1];
        return HttpResponse.json(
          makeHeldEventDetailResponse({
            ...current,
            nextMatchNo: index + 2,
            navigation: { ...(previous ? { previous } : {}), ...(next ? { next } : {}) },
          }),
        );
      }),
    );
    const origin = "/held-events?page=2&pageSize=5#records";
    const router = renderNavigationPage([origin, "/held-events/held-1"]);

    await user.click(await screen.findByRole("link", { name: /次の開催/u }));
    const secondUrl = "/held-events/held-2";
    expect(await screen.findByRole("heading", { name: "2026/01/02 09:00" })).toHaveFocus();
    expect(screen.getByLabelText("現在のURL")).toHaveTextContent(secondUrl);
    expect(screen.getByRole("link", { name: "手入力" })).toHaveAttribute(
      "href",
      "/matches/new?heldEventId=held-2",
    );
    expect(screen.getByRole("link", { name: "CSV出力" })).toHaveAttribute(
      "href",
      "/exports?heldEventId=held-2&format=csv",
    );
    await user.click(screen.getByRole("link", { name: /次の開催/u }));
    expect(await screen.findByRole("heading", { name: "2026/01/03 09:00" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /次の開催/u })).not.toBeInTheDocument();
    expect(screen.getByText("最後の開催です")).toBeInTheDocument();
    await act(async () => {
      await router.navigate(-1);
    });
    expect(await screen.findByRole("heading", { name: "2026/01/02 09:00" })).toBeInTheDocument();
    await act(async () => router.navigate(-2));
    expect(screen.getByLabelText("現在のURL")).toHaveTextContent(origin);
    expect(screen.getByText("開催履歴の起点")).toBeInTheDocument();
  });

  it("records into the newest held event, pointing older ones to it and offering a new one only beside its records", async () => {
    const lastNightMatch = {
      gameTitleId: "gt_momotetsu_2",
      mapMasterId: "map_east",
      matchId: "match-last-night",
      matchNoInEvent: 1,
      ownerMemberId: "member_ponta",
      playedAt: "2026-01-08T13:00:00.000Z",
      seasonMasterId: "season_current",
    };
    const events: Array<{ id: string; heldAt: string }> = [
      { id: "held-1", heldAt: "2026-01-01T13:00:00.000Z" },
      { id: "held-2", heldAt: "2026-01-08T13:00:00.000Z" },
    ];
    server.use(
      http.post("/api/held-events", async ({ request }) => {
        const body = (await request.json()) as { heldAt: string };
        events.push({ id: "held-created", heldAt: body.heldAt });
        return HttpResponse.json({
          id: "held-created",
          heldAt: body.heldAt,
          draftCount: 0,
          matchCount: 0,
          nextMatchNo: 1,
        });
      }),
      http.get("/api/held-events/:heldEventId", ({ params }) => {
        const index = events.findIndex((event) => event.id === params["heldEventId"]);
        const current = events[index];
        if (!current) return HttpResponse.json({ code: "NOT_FOUND" }, { status: 404 });
        const previous = events[index - 1];
        const next = events[index + 1];
        const recorded = current.id === "held-2";
        return HttpResponse.json(
          makeHeldEventDetailResponse({
            ...current,
            matchCount: recorded ? 1 : 0,
            matches: recorded ? [lastNightMatch] : [],
            nextMatchNo: recorded ? 2 : 1,
            navigation: { ...(previous ? { previous } : {}), ...(next ? { next } : {}) },
          }),
        );
      }),
    );
    const router = renderNavigationPage("/held-events/held-1");
    expect(await screen.findByRole("link", { name: /次の開催/u })).toBeInTheDocument();
    // A page left open from an earlier night points to the newest event before anything else.
    expect(screen.getByText("この開催より新しい開催があります")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "最新の開催へ" })).toHaveAttribute("href", "/");
    expect(screen.queryByRole("button", { name: "新しい開催を作成" })).not.toBeInTheDocument();

    await act(async () => {
      await router.navigate("/held-events/held-2");
    });
    expect(await screen.findByText("最後の開催です")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "最新の開催へ" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "新しい開催を作成" }));
    const dialog = screen.getByRole("dialog", { name: "新しい開催を作成" });
    await user.clear(within(dialog).getByLabelText(/開催日時/u));
    await user.type(within(dialog).getByLabelText(/開催日時/u), "2026-01-15T22:30");
    await user.click(within(dialog).getByRole("button", { name: "開催を作成" }));

    await waitFor(() =>
      expect(screen.getByLabelText("現在のURL")).toHaveTextContent("/held-events/held-created"),
    );
    expect(await screen.findByRole("heading", { name: "第1試合を記録" })).toBeVisible();
    expect(screen.getByRole("link", { name: "OCR取り込み" })).toHaveAttribute(
      "href",
      "/ocr/new?heldEventId=held-created",
    );
    // Keep the first match in the event just created.
    expect(screen.queryByRole("button", { name: "新しい開催を作成" })).not.toBeInTheDocument();
  });

  it("keeps a legacy response readable without claiming it has no neighboring events", async () => {
    const legacy = makeHeldEventDetailResponse();
    const { navigation: _navigation, ...legacyBody } = legacy;
    let restored = false;
    server.use(
      http.get("/api/held-events/:heldEventId", () =>
        HttpResponse.json(
          restored
            ? makeHeldEventDetailResponse({
                navigation: { next: { id: "held-2", heldAt: "2026-01-02T00:00:00Z" } },
              })
            : legacyBody,
        ),
      ),
    );
    renderNavigationPage("/held-events/held-1");
    expect(await screen.findByText(/前後の開催を利用できません/u)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "開催履歴へ" })).toHaveAttribute(
      "href",
      "/held-events",
    );
    expect(screen.getByRole("link", { name: "手入力" })).toBeInTheDocument();
    expect(screen.queryByText("最初の開催です")).not.toBeInTheDocument();
    // Without its neighbors the hub cannot tell where it stands, so it claims neither.
    expect(screen.queryByRole("button", { name: "新しい開催を作成" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "最新の開催へ" })).not.toBeInTheDocument();
    restored = true;
    await user.click(screen.getByRole("button", { name: "前後の開催を再取得" }));
    expect(await screen.findByRole("link", { name: /次の開催/u })).toHaveAttribute(
      "href",
      "/held-events/held-2",
    );
  });

  it("does not expose old neighbors while an invalidated inactive detail is revalidated", async () => {
    const gate = createDeferred();
    let changed = false;
    server.use(
      http.get("/api/held-events/:heldEventId", async () => {
        if (changed) await gate.promise;
        return HttpResponse.json(
          makeHeldEventDetailResponse({
            navigation: {
              next: {
                id: changed ? "held-new" : "held-old",
                heldAt: "2026-01-02T00:00:00Z",
              },
            },
          }),
        );
      }),
    );
    const router = renderNavigationPage("/held-events/held-1");
    expect(await screen.findByRole("link", { name: /次の開催/u })).toHaveAttribute(
      "href",
      "/held-events/held-old",
    );
    await user.click(screen.getByRole("link", { name: "開催履歴へ" }));
    changed = true;
    await queryClient.invalidateQueries({ queryKey: heldEventKeys.detail("held-1") });
    await act(async () => {
      await router.navigate("/held-events/held-1");
    });
    const paused = await screen.findByRole("link", { name: /次の開催/u });
    expect(paused).toHaveAttribute("aria-disabled", "true");
    expect(paused).not.toHaveAttribute("href");
    expect(screen.getByRole("link", { name: "手入力" })).toBeInTheDocument();
    await user.click(paused);
    expect(screen.getByLabelText("現在のURL")).toHaveTextContent("/held-events/held-1");
    await act(async () => {
      gate.resolve();
    });
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /次の開催/u })).toHaveAttribute(
        "href",
        "/held-events/held-new",
      ),
    );
  });

  it("keeps a confirmed missing event missing on revisit and only restores a successful read", async () => {
    let phase: "available" | "missing" | "outage" = "available";
    server.use(
      http.get("/api/held-events/:heldEventId", () => {
        if (phase === "missing")
          return HttpResponse.json(
            {
              type: "about:blank",
              title: "Not Found",
              status: 404,
              code: "NOT_FOUND",
              detail: "missing event",
            },
            { status: 404 },
          );
        if (phase === "outage")
          return HttpResponse.json({ detail: "unavailable" }, { status: 500 });
        return HttpResponse.json(
          makeHeldEventDetailResponse({
            navigation: {
              next: { id: "held-2", heldAt: "2026-01-02T00:00:00Z" },
            },
          }),
        );
      }),
    );
    const path = "/held-events/held-1";
    const router = renderNavigationPage(path);
    expect(await screen.findByRole("link", { name: /次の開催/u })).toBeInTheDocument();
    phase = "missing";
    await user.click(screen.getByRole("button", { name: "開催詳細を更新" }));
    expect(
      await screen.findByRole("heading", { name: "開催が見つかりません" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "開催履歴へ" })).toHaveAttribute(
      "href",
      "/held-events",
    );
    await user.click(screen.getByRole("link", { name: "開催履歴へ" }));
    phase = "outage";
    await queryClient.invalidateQueries({ queryKey: heldEventKeys.detail("held-1") });
    await act(async () => {
      await router.navigate(path);
    });
    await waitFor(() =>
      expect(queryClient.getQueryState(heldEventKeys.detail("held-1"))?.fetchStatus).toBe("idle"),
    );
    expect(screen.getByRole("heading", { name: "開催が見つかりません" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /次の開催/u })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "手入力" })).not.toBeInTheDocument();
    phase = "available";
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: heldEventKeys.detail("held-1") });
    });
    expect(await screen.findByRole("link", { name: /次の開催/u })).toBeInTheDocument();
  });

  it("connects one held event to its draft, player recap, results, and comparison", async () => {
    server.use(
      http.get("/api/held-events/:heldEventId", () =>
        HttpResponse.json(
          makeHeldEventDetailResponse({
            draftCount: 2,
            drafts: [
              {
                gameTitleId: "gt_momotetsu_2",
                mapMasterId: "map_east",
                matchDraftId: "draft-review-1",
                matchNoInEvent: 2,
                seasonMasterId: "season_current",
                status: "needs_review",
                updatedAt: "2026-01-01T01:00:00.000Z",
              },
              {
                matchDraftId: "draft-manual-2",
                matchNoInEvent: 3,
                status: "ocr_failed",
                updatedAt: "2026-01-01T02:00:00.000Z",
              },
            ],
            matchCount: 1,
            matches: [
              {
                gameTitleId: "gt_momotetsu_2",
                mapMasterId: "map_east",
                matchId: "match-1",
                matchNoInEvent: 1,
                noteBody: "終盤のカード交換で流れが変わった",
                ownerMemberId: "member_ponta",
                playedAt: "2026-01-01T00:00:00.000Z",
                players: [
                  {
                    memberId: "member_ponta",
                    playOrder: 1,
                    rank: 2,
                    revenueManYen: 100,
                    totalAssetsManYen: 12_345,
                  },
                  {
                    memberId: "member_eu",
                    playOrder: 2,
                    rank: 1,
                    revenueManYen: 90,
                    totalAssetsManYen: 9_000,
                  },
                ],
                seasonMasterId: "season_current",
              },
            ],
            nextMatchNo: 4,
          }),
        ),
      ),
    );

    renderPage();

    expect(await screen.findByRole("heading", { name: "この開催の戦績" })).toBeInTheDocument();
    expect(screen.getByText("確定済み1試合・未確定下書き2件")).toBeInTheDocument();
    expect(await screen.findAllByText("桃太郎電鉄2・今シーズン・東日本編")).toHaveLength(2);
    const primaryDraftAction = screen.getByRole("link", { name: "確認事項を直す" });
    expect(primaryDraftAction).toHaveAttribute("href", "/review/draft-review-1");
    expect(screen.getByRole("link", { name: "手入力で続ける" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "OCR取り込み" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "手入力" })).toBeInTheDocument();
    const results = screen.getByRole("list", { name: "第1試合の順位と総資産" });
    expect(within(results).getByText("1億2345万円")).toBeInTheDocument();
    expect(screen.getByRole("note", { name: "試合メモ" })).toHaveTextContent(
      "終盤のカード交換で流れが変わった",
    );
    expect(screen.getByText("終盤のカード交換で流れが変わった")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "第1試合の結果を見る" })).toHaveAttribute(
      "href",
      "/matches/match-1",
    );
    expect(screen.getByRole("link", { name: "第1試合を戦績比較で見る" })).toHaveAttribute(
      "href",
      "/analytics/series?gameTitleId=gt_momotetsu_2&seasonMasterId=season_current&mapMasterId=map_east&focusMatchId=match-1&view=flow",
    );
    expect(
      screen.queryByRole("link", { name: /試合検索で見る|の試合を検索$/u }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "第4試合を記録" })).toBeInTheDocument();
  });

  it("offers a new event while keeping capture scoped to the latest event with only a draft", async () => {
    server.use(
      http.get("/api/held-events/held-1", () =>
        HttpResponse.json(
          makeHeldEventDetailResponse({ draftCount: 1, drafts: [ocrDraft("draft_ready")] }),
        ),
      ),
    );
    renderPage();

    expect(
      await screen.findByRole("heading", { name: "確定済みの試合はまだありません" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新しい開催を作成" })).toBeEnabled();
    const ocrLink = await screen.findByRole("link", { name: "OCR取り込み" });
    expect(ocrLink).toHaveAttribute("href", "/ocr/new?heldEventId=held-1");
    const manualLink = screen.getByRole("link", { name: "手入力" });
    expect(manualLink).toHaveAttribute("href", "/matches/new?heldEventId=held-1");
  });

  it("distinguishes a missing event from a transient load failure", async () => {
    server.use(
      http.get("/api/held-events/:heldEventId", () =>
        HttpResponse.json(
          {
            code: "NOT_FOUND",
            detail: "held event not found",
            status: 404,
            title: "Not Found",
            type: "about:blank",
          },
          { status: 404 },
        ),
      ),
    );

    renderPage();

    await screen.findByRole("heading", {
      level: 1,
      name: "開催が見つかりません",
    });
    expect(
      screen.queryByRole("link", { name: /試合検索で見る|の試合を検索$/u }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "CSV出力" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "開催履歴へ" })).toHaveAttribute(
      "href",
      "/held-events",
    );
    expect(screen.queryByRole("button", { name: "開催詳細を再読み込み" })).not.toBeInTheDocument();
  });

  it("retries a transient held-event detail failure in place", async () => {
    let attempts = 0;
    server.use(
      http.get("/api/held-events/:heldEventId", () => {
        attempts += 1;
        return attempts === 1
          ? HttpResponse.json({ detail: "temporarily unavailable" }, { status: 500 })
          : HttpResponse.json(makeHeldEventDetailResponse());
      }),
    );

    renderPage();

    await screen.findByRole("heading", {
      level: 1,
      name: "開催詳細を読み込めませんでした",
    });
    await user.click(screen.getByRole("button", { name: "開催詳細を再読み込み" }));

    expect(
      await screen.findByRole("heading", { name: "確定済みの試合はまだありません" }),
    ).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("retains the detail and its safe operations when a manual refresh fails", async () => {
    let attempts = 0;
    server.use(
      http.get("/api/held-events/:heldEventId", () => {
        attempts += 1;
        return attempts === 2
          ? HttpResponse.json({ detail: "temporarily unavailable" }, { status: 500 })
          : HttpResponse.json(makeHeldEventDetailResponse());
      }),
    );

    renderPage();

    expect(
      await screen.findByRole("heading", { name: "確定済みの試合はまだありません" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "開催詳細を更新" }));

    expect(await screen.findByText("開催詳細を更新できませんでした")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "確定済みの試合はまだありません" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "OCR取り込み" })).toHaveAttribute(
      "href",
      "/ocr/new?heldEventId=held-1",
    );

    await user.click(screen.getByRole("button", { name: "開催詳細を再取得" }));

    await waitFor(() =>
      expect(screen.queryByText("開催詳細を更新できませんでした")).not.toBeInTheDocument(),
    );
    expect(attempts).toBe(3);
  });

  it("checks only draft states until they change and follows each running draft independently", async () => {
    let detailReads = 0;
    let statusReads = 0;
    let drafts = [ocrDraft("ocr_running"), { ...ocrDraft("ocr_running"), matchDraftId: "draft-2" }];
    const firstCheck = createDeferred<void>();
    server.use(
      http.get("/api/held-events/held-1", () => {
        detailReads += 1;
        return HttpResponse.json(
          makeHeldEventDetailResponse({ draftCount: drafts.length, drafts }),
        );
      }),
      http.get("/api/held-events/held-1/draft-statuses", async () => {
        statusReads += 1;
        if (statusReads === 1) await firstCheck.promise;
        return HttpResponse.json(
          drafts.toReversed().map(({ matchDraftId, status }) => ({ matchDraftId, status })),
        );
      }),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage();
      expect(await screen.findAllByRole("button", { name: "読み取り中" })).toHaveLength(2);
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs));
      await waitFor(() => expect(statusReads).toBe(1));
      expect(screen.getByRole("button", { name: "開催詳細を更新" })).toBeEnabled();
      expect(screen.queryByText("前後の開催を確認しています。")).not.toBeInTheDocument();
      firstCheck.resolve();
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs));
      await waitFor(() => expect(statusReads).toBe(2));
      expect(detailReads).toBe(1);

      drafts = [ocrDraft("draft_ready"), { ...ocrDraft("ocr_running"), matchDraftId: "draft-2" }];
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs));
      expect(await screen.findByRole("link", { name: "内容を確認" })).toHaveAttribute(
        "href",
        "/review/draft-ocr-1",
      );
      expect(detailReads).toBe(2);
      expect(screen.getByRole("button", { name: "読み取り中" })).toBeDisabled();

      // One running draft is cancelled as another is added. The status counts stay the same.
      drafts = [ocrDraft("draft_ready"), { ...ocrDraft("ocr_running"), matchDraftId: "draft-3" }];
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs));
      await waitFor(() => expect(detailReads).toBe(3));

      drafts = [ocrDraft("draft_ready")];
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs));
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "読み取り中" })).not.toBeInTheDocument(),
      );
      expect(detailReads).toBe(4);
      const lastStatusRead = statusReads;
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs * 5));
      expect(statusReads).toBe(lastStatusRead);
      expect(detailReads).toBe(4);
    } finally {
      firstCheck.resolve();
      vi.useRealTimers();
    }
  });

  it("pauses hidden checks and can restart the same timed-out wait with the screen update", async () => {
    const draft = ocrDraft("ocr_running");
    let statusReads = 0;
    server.use(
      http.get("/api/held-events/held-1", () =>
        HttpResponse.json(makeHeldEventDetailResponse({ draftCount: 1, drafts: [draft] })),
      ),
      http.get("/api/held-events/held-1/draft-statuses", () => {
        statusReads += 1;
        return HttpResponse.json([{ matchDraftId: draft.matchDraftId, status: draft.status }]);
      }),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage();
      expect(await screen.findByRole("button", { name: "読み取り中" })).toBeDisabled();
      focusManager.setFocused(false);
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs * 3));
      expect(statusReads).toBe(0);

      focusManager.setFocused(true);
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs));
      await waitFor(() => expect(statusReads).toBe(1));
      vi.setSystemTime(Date.now() + completionCheckLimitMs);
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs));
      const atLimit = statusReads;
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs * 3));
      expect(statusReads).toBe(atLimit);

      await user.click(screen.getByRole("button", { name: "開催詳細を更新" }));
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs));
      await waitFor(() => expect(statusReads).toBe(atLimit + 1));
    } finally {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    }
  });

  it("stops on a failed status check and resumes from an explicit refresh", async () => {
    let detailReads = 0;
    let statusReads = 0;
    let deleted = false;
    server.use(
      http.get("/api/held-events/held-1", () => {
        detailReads += 1;
        return deleted
          ? missingEvent()
          : HttpResponse.json(
              makeHeldEventDetailResponse({
                draftCount: 1,
                drafts: [ocrDraft("ocr_running")],
              }),
            );
      }),
      http.get("/api/held-events/held-1/draft-statuses", () => {
        statusReads += 1;
        return deleted ? missingEvent() : HttpResponse.json({ code: "FORBIDDEN" }, { status: 403 });
      }),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage();
      expect(await screen.findByRole("button", { name: "読み取り中" })).toBeDisabled();
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs));
      expect(await screen.findByText("開催詳細を更新できませんでした")).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs * 3));
      expect(statusReads).toBe(1);
      expect(detailReads).toBe(1);

      await user.click(screen.getByRole("button", { name: "開催詳細を再取得" }));
      await waitFor(() =>
        expect(screen.queryByText("開催詳細を更新できませんでした")).not.toBeInTheDocument(),
      );
      deleted = true;
      await act(() => vi.advanceTimersByTimeAsync(completionCheckIntervalMs));
      expect(await screen.findByText("開催が見つかりません")).toBeInTheDocument();
      expect(statusReads).toBe(2);
      expect(detailReads).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("replaces stale detail with the deleted state when a refresh confirms a 404", async () => {
    let attempts = 0;
    server.use(
      http.get("/api/held-events/:heldEventId", () => {
        attempts += 1;
        return attempts === 1 ? HttpResponse.json(makeHeldEventDetailResponse()) : missingEvent();
      }),
    );

    renderPage();

    expect(
      await screen.findByRole("heading", { name: "確定済みの試合はまだありません" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "開催詳細を更新" }));

    expect(await screen.findByText("開催が見つかりません")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "OCR取り込み" })).not.toBeInTheDocument();
  });

  it("uses snapshot labels without loading unrelated master directories", async () => {
    const extraRequests: string[] = [];
    server.use(
      ...["game-titles", "season-masters", "map-masters"].map((resource) =>
        http.get(`/api/${resource}`, () => {
          extraRequests.push(resource);
          return HttpResponse.json({ detail: "unavailable" }, { status: 500 });
        }),
      ),
      http.get("/api/held-events/:heldEventId", () =>
        HttpResponse.json(
          makeHeldEventDetailResponse({
            matchCount: 1,
            matches: [
              {
                gameTitleId: "gt_momotetsu_2",
                gameTitleName: "対象作品",
                mapMasterId: "map_east",
                mapName: "対象マップ",
                seasonMasterId: "season_current",
                seasonName: "対象シーズン",
                matchId: "match-1",
                matchNoInEvent: 1,
                ownerMemberId: "member_ponta",
                playedAt: "2026-01-01T00:00:00.000Z",
                players: [],
              },
            ],
          }),
        ),
      ),
    );
    renderPage();
    expect(await screen.findByText("対象作品・対象シーズン・対象マップ")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "第1試合の結果を見る" })).toBeInTheDocument();
    expect(extraRequests).toEqual([]);
  });
});
