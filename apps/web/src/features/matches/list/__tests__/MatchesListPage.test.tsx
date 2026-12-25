import type { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { beforeEach, describe, expect, it } from "vitest";

import { MatchDetailPage } from "@/features/matches/detail/MatchDetailPage";
import { MatchesListPage } from "@/features/matches/list/MatchesListPage";
import type { MatchSummaryResponse } from "@/shared/api/matches";
import { setDevUser } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { installMatchMediaController } from "@/test/doubles/dom";
import type { MatchMediaController } from "@/test/doubles/dom";
import { makeFourPlayerResults, makeMatchDetail } from "@/test/factories";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";
import { selectOption } from "@/test/selectOption";

setupMsw();

let user: ReturnType<typeof userEvent.setup>;

function confirmedMatch(
  number: number,
  overrides: Partial<MatchSummaryResponse> = {},
): MatchSummaryResponse {
  return {
    createdAt: "2026-01-01T00:00:00.000Z",
    gameTitleId: "gt_momotetsu_2",
    hasNote: false,
    heldEventId: "held-1",
    id: `match-${number}`,
    kind: "match",
    mapMasterId: "map_east",
    mapName: "東日本編",
    matchId: `match-${number}`,
    matchNoInEvent: number,
    ownerMemberId: "member_ponta",
    playedAt: "2026-01-01T00:00:00.000Z",
    ranks: [
      { memberId: "member_ponta", playOrder: 1, rank: 1 },
      { memberId: "member_akane_mami", playOrder: 2, rank: 2 },
      { memberId: "member_otaka", playOrder: 3, rank: 3 },
      { memberId: "member_eu", playOrder: 4, rank: 4 },
    ],
    seasonMasterId: "season_current",
    status: "confirmed",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function listResponse(
  items: MatchSummaryResponse[],
  pagination: Partial<{
    hasNextPage: boolean;
    hasPreviousPage: boolean;
    lastCursor: string | null;
    nextCursor: string | null;
    page: number;
    pageSize: number;
    previousCursor: string | null;
    totalItems: number;
    totalPages: number;
  }> = {},
) {
  return {
    items,
    pagination: {
      hasNextPage: false,
      hasPreviousPage: false,
      page: 1,
      pageSize: 25,
      totalItems: items.length,
      totalPages: items.length === 0 ? 0 : 1,
      ...pagination,
    },
  };
}

function renderList(initialEntry = "/matches") {
  return renderWithRouter(queryClient, initialEntry, [
    { path: "/matches", element: <MatchesListPage /> },
    { path: "/matches/:matchId", element: <MatchDetailPage /> },
    { path: "/other", element: <p>other-page</p> },
  ]);
}

const listRegion = () => screen.getByRole("region", { name: "確定済みの試合" });

async function expectPage(page: number) {
  expect(
    await within(listRegion()).findByRole("link", { name: `第${page}試合・東日本編` }),
  ).toHaveAttribute("href", `/matches/match-${page}`);
  expect(within(listRegion()).getAllByRole("rowheader")).toHaveLength(1);
}

let queryClient: QueryClient;

describe("MatchesListPage", () => {
  let matchMedia: MatchMediaController;
  beforeEach(() => {
    queryClient = createTestQueryClient();
    matchMedia = installMatchMediaController(true);
    user = userEvent.setup();
    setDevUser();
  });

  it("offers the first record action only after the empty list arrives", async () => {
    const gate = createDeferred();
    server.use(
      http.get("/api/matches", async () => {
        await gate.promise;
        return HttpResponse.json(listResponse([]));
      }),
    );
    renderList();

    expect(screen.getByRole("status", { name: "試合一覧を読み込み中" })).toBeInTheDocument();
    expect(screen.queryByText("試合はまだありません")).not.toBeInTheDocument();
    await act(async () => gate.resolve());
    expect(await screen.findByText("試合はまだありません")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "試合一覧を読み込み中" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "記録する" })).toHaveAttribute("href", "/");
    // Capture without a held event's context is not offered from the list.
    expect(screen.queryByRole("link", { name: "OCR取り込み" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "手入力で作成" })).not.toBeInTheDocument();
  });

  it.each([true, false])(
    "searches confirmed matches and exposes memo and export (desktop=%s)",
    async (desktop) => {
      matchMedia.setMatches(desktop);
      const requests: URLSearchParams[] = [];
      server.use(
        http.get("/api/matches", ({ request }) => {
          requests.push(new URL(request.url).searchParams);
          return HttpResponse.json(
            listResponse([
              confirmedMatch(1, { hasNote: true, noteBody: "İ: 終盤のキングボンビーで逆転された" }),
            ]),
          );
        }),
      );
      renderList(
        "/matches?q=%E3%83%9C%E3%83%B3%E3%83%93%E3%83%BC&memberId=member_ponta&record=suri_no_ginji&recordValue=1",
      );

      const title = await within(
        await screen.findByRole("region", { name: "確定済みの試合" }),
      ).findByRole("link", { name: "第1試合・東日本編" });
      expect(title).toHaveAttribute("href", "/matches/match-1");
      expect(Object.fromEntries(requests.at(-1)!)).toMatchObject({
        kind: "match",
        memberId: "member_ponta",
        q: "ボンビー",
        record: "suri_no_ginji",
        recordRange: "gte",
        recordValue: "1",
        sort: "held_desc",
        status: "confirmed",
      });
      expect(within(listRegion()).getByText("ボンビー", { selector: "mark" })).toBeInTheDocument();
      expect(within(listRegion()).getByText(/終盤のキング/u)).toBeInTheDocument();
      expect(
        within(listRegion()).getByRole("link", { name: "第1試合をCSV/TSV出力" }),
      ).toHaveAttribute("href", "/exports?matchId=match-1");
      // The total fits on one page, so the toolbar owns the count instead of pagination.
      expect(within(listRegion()).getByText("1試合")).toBeInTheDocument();
      expect(
        screen.queryByRole("navigation", { name: "ページネーション" }),
      ).not.toBeInTheDocument();
      // Conditions that cannot be expressed as an export scope fall back to the full export.
      const toolbar = within(listRegion()).getByRole("group", { name: "試合一覧の操作" });
      expect(within(toolbar).getByRole("link", { name: "まとめて出力" })).toHaveAttribute(
        "href",
        "/exports",
      );
    },
  );

  it("carries an export-compatible held-event scope and moves the count into pagination", async () => {
    server.use(
      http.get("/api/matches", () =>
        HttpResponse.json(
          listResponse([confirmedMatch(1)], { totalItems: 40, totalPages: 2, hasNextPage: true }),
        ),
      ),
    );
    renderList("/matches?heldEventId=held-1");

    const region = await screen.findByRole("region", { name: "確定済みの試合" });
    const toolbar = await within(region).findByRole("group", { name: "試合一覧の操作" });
    expect(within(toolbar).getByRole("link", { name: "この条件で出力" })).toHaveAttribute(
      "href",
      "/exports?heldEventId=held-1",
    );
    expect(await within(region).findByText("1〜25件／全40件")).toBeInTheDocument();
    expect(within(region).queryByText("40試合")).not.toBeInTheDocument();
  });

  it("commits trimmed memo words on Enter and resets ongoing edits on browser back", async () => {
    const { router } = renderList("/matches#results");
    await user.click(await screen.findByRole("button", { name: "詳細条件" }));
    const memo = screen.getByLabelText("メモに含む語句");
    await user.type(memo, "  bonby ");
    expect(router.state.location.search).toBe("");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(router.state.location).toMatchObject({ search: "?q=bonby", hash: "#results" }),
    );
    await user.clear(memo);
    await user.type(memo, "追記");
    expect(memo).toHaveValue("追記");
    await act(() => router.navigate(-1));
    expect(screen.getByLabelText("メモに含む語句")).toHaveValue("");
  });

  it("keeps a negative count editable and applies only a complete player condition", async () => {
    const { router } = renderList();
    await user.click(await screen.findByRole("button", { name: "詳細条件" }));
    await selectOption(user, screen.getByLabelText("プレーヤー"), "member_ponta");
    await selectOption(user, screen.getByLabelText("記録"), "suri_no_ginji");
    const count = screen.getByLabelText("回数");
    await user.type(count, "-1");
    await user.tab();
    expect(count).toHaveAccessibleDescription(/0以上の整数/u);
    expect(router.state.location.search).toBe("");
    await user.clear(count);
    await user.type(count, "2{Enter}");
    await waitFor(() =>
      expect(router.state.location.search).toBe(
        "?memberId=member_ponta&record=suri_no_ginji&recordValue=2",
      ),
    );
  });

  it("removes one applied condition from the URL with its chip", async () => {
    const { router } = renderList(
      "/matches?gameTitleId=gt_momotetsu_2&q=bonby&memberId=member_ponta&record=destination&recordValue=2&sort=held_asc",
    );

    const chips = await screen.findByRole("list", { name: "適用中の条件" });
    // Title is a visible control on PC, so only hidden detail conditions become chips.
    expect(within(chips).queryByRole("button", { name: /作品/u })).not.toBeInTheDocument();
    await user.click(within(chips).getByRole("button", { name: "メモ「bonby」 を解除" }));

    await waitFor(() =>
      expect(router.state.location.search).toBe(
        "?gameTitleId=gt_momotetsu_2&memberId=member_ponta&record=destination&recordValue=2&sort=held_asc",
      ),
    );
    expect(
      within(screen.getByRole("list", { name: "適用中の条件" })).getByRole("button", {
        name: "ぽんた の 目的地 2回以上 を解除",
      }),
    ).toBeInTheDocument();
  });

  it.each([
    { count: 3, visible: true },
    { count: 0, visible: false },
  ])("shows the draft notice only when drafts remain ($count)", async ({ count, visible }) => {
    server.use(
      http.get("/api/matches/summary", () =>
        HttpResponse.json({
          incompleteCount: count,
          needsReviewCount: 0,
          ocrRunningCount: 0,
          preConfirmCount: count,
        }),
      ),
    );
    renderList();

    await screen.findByRole("link", { name: "第1試合・東日本編" });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    if (visible) {
      expect(screen.getByText("確定前の下書き 3件")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "下書きを確認" })).toHaveAttribute("href", "/drafts");
    } else {
      expect(screen.queryByText(/確定前の下書き/u)).not.toBeInTheDocument();
    }
  });

  it("clears conditions and paging from an empty search while keeping the sort", async () => {
    server.use(http.get("/api/matches", () => HttpResponse.json(listResponse([]))));
    const { router } = renderList("/matches?q=nothing&sort=held_asc&cursor=opaque-cursor#results");

    expect(await screen.findByText("条件に合う試合はありません")).toBeInTheDocument();
    await user.click(within(listRegion()).getByRole("button", { name: "条件をすべて解除" }));

    await waitFor(() =>
      expect(router.state.location).toMatchObject({ search: "?sort=held_asc", hash: "#results" }),
    );
  });

  it("commits detail navigation immediately while the detail payload is loading", async () => {
    const detailGate = createDeferred();
    let detailRequested = false;
    server.use(
      http.get("/api/matches/:matchId", async ({ params }) => {
        detailRequested = true;
        await detailGate.promise;
        return HttpResponse.json(
          makeMatchDetail({ matchId: String(params["matchId"]), players: makeFourPlayerResults() }),
        );
      }),
    );
    const { router } = renderList();

    await user.click(await screen.findByRole("link", { name: "第1試合・東日本編" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/matches/match-1"));
    expect(await screen.findByLabelText("試合詳細を読み込み中")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await waitFor(() => expect(detailRequested).toBe(true));
    detailGate.resolve();
    expect(await screen.findByRole("heading", { name: /第1試合の結果/u })).toBeInTheDocument();
  });

  it("retries a failed match list without presenting it as empty", async () => {
    let attempts = 0;
    const cursors: Array<string | null> = [];
    server.use(
      http.get("/api/matches", ({ request }) => {
        attempts += 1;
        cursors.push(new URL(request.url).searchParams.get("cursor"));
        return attempts === 1
          ? HttpResponse.json({ detail: "temporarily unavailable" }, { status: 500 })
          : HttpResponse.json(listResponse([]));
      }),
    );
    const { router } = renderList("/matches?cursor=stale-cursor");

    expect(await screen.findByText("試合一覧を読み込めません")).toBeInTheDocument();
    expect(screen.queryByText("試合はまだありません")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "一覧を再読み込み" }));

    expect(await screen.findByText("試合はまだありません")).toBeInTheDocument();
    expect(attempts).toBe(2);
    expect(cursors).toEqual(["stale-cursor", null]);
    expect(router.state.location.search).toBe("");
  });

  it("uses opaque cursor navigation and reuses the fresh first-page cache", async () => {
    const requestedCursors: Array<string | null> = [];
    const items = [1, 2, 3].map((number) => confirmedMatch(number));
    server.use(
      http.get("/api/matches", ({ request }) => {
        const cursor = new URL(request.url).searchParams.get("cursor");
        requestedCursors.push(cursor);
        const page =
          cursor === "last-token" ? 3 : cursor === "next-token" || cursor === "prev-token" ? 2 : 1;
        return HttpResponse.json(
          listResponse([items[page - 1]!], {
            hasNextPage: page < 3,
            hasPreviousPage: page > 1,
            lastCursor: "last-token",
            nextCursor: page === 1 ? "next-token" : page === 2 ? "last-token" : null,
            page,
            pageSize: 25,
            previousCursor: page === 3 ? "prev-token" : page === 2 ? "first-token" : null,
            totalItems: 75,
            totalPages: 3,
          }),
        );
      }),
    );
    const { router } = renderList();

    await expectPage(1);
    expect(requestedCursors).toEqual([null]);

    await user.click(await screen.findByRole("button", { name: "次のページへ" }));
    await waitFor(() => expect(router.state.location.search).toBe("?cursor=next-token"));
    await expectPage(2);

    await user.click(screen.getByRole("button", { name: "最後のページへ" }));
    await waitFor(() => expect(router.state.location.search).toBe("?cursor=last-token"));
    await expectPage(3);

    await user.click(screen.getByRole("button", { name: "前のページへ" }));
    await waitFor(() => expect(router.state.location.search).toBe("?cursor=prev-token"));
    await expectPage(2);

    const requestsBeforeFirstPage = requestedCursors.length;
    await user.click(screen.getByRole("button", { name: "先頭ページへ" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(requestedCursors).toHaveLength(requestsBeforeFirstPage);
    await expectPage(1);
  });

  it("keeps condition focus and applies the latest condition when responses finish out of order", async () => {
    const mapGate = createDeferred();
    const latestGate = createDeferred();
    let mapRequested = false;
    let latestRequested = false;
    server.use(
      http.get("/api/matches", async ({ request }) => {
        const params = new URL(request.url).searchParams;
        if (params.get("mapMasterId") === "map_east" && params.get("sort") === "held_asc") {
          latestRequested = true;
          await latestGate.promise;
          return HttpResponse.json(listResponse([confirmedMatch(3)]));
        }
        if (params.get("mapMasterId") === "map_east") {
          mapRequested = true;
          await mapGate.promise;
          return HttpResponse.json(listResponse([confirmedMatch(2)]));
        }
        return HttpResponse.json(listResponse([confirmedMatch(1)]));
      }),
    );
    renderList();

    await screen.findByRole("link", { name: "第1試合・東日本編" });
    const mapFilter = screen.getByLabelText("マップ");
    await selectOption(user, mapFilter, "map_east");
    expect(mapFilter).toHaveFocus();
    expect(listRegion().querySelector("[inert]")).not.toBeNull();
    await waitFor(() => expect(mapRequested).toBe(true));

    await user.tab();
    const sortFilter = screen.getByLabelText("並び順");
    expect(sortFilter).toHaveFocus();
    await selectOption(user, sortFilter, "held_asc");
    await waitFor(() => expect(latestRequested).toBe(true));

    latestGate.resolve();
    await waitFor(() => expect(listRegion().querySelector("[inert]")).toBeNull());
    expect(sortFilter).toHaveFocus();
    expect(
      within(listRegion()).getByRole("link", { name: "第3試合・東日本編" }),
    ).toBeInTheDocument();

    await act(async () => mapGate.resolve());
    expect(
      within(listRegion()).getByRole("link", { name: "第3試合・東日本編" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "第2試合・東日本編" })).not.toBeInTheDocument();
  });

  it("keeps same-scope list operations available and reports a cached refresh failure locally", async () => {
    const refreshGate = createDeferred();
    let attempts = 0;
    server.use(
      http.get("/api/matches", async () => {
        attempts += 1;
        if (attempts === 2) await refreshGate.promise;
        if (attempts === 3) {
          return HttpResponse.json({ detail: "refresh failed" }, { status: 500 });
        }
        return HttpResponse.json(listResponse([confirmedMatch(1)]));
      }),
    );
    renderList();

    await screen.findByRole("link", { name: "第1試合・東日本編" });
    await user.click(screen.getByRole("button", { name: "最新情報に更新" }));
    await waitFor(() => expect(attempts).toBe(2));

    expect(screen.getByRole("button", { name: "一覧を更新中" })).toBeDisabled();
    expect(listRegion().querySelector("[aria-busy=true]")).not.toBeNull();
    expect(listRegion().querySelector("[inert]")).toBeNull();
    expect(screen.getByLabelText("並び順")).toBeEnabled();

    await act(async () => refreshGate.resolve());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "最新情報に更新" })).toBeEnabled(),
    );
    await user.click(screen.getByRole("button", { name: "最新情報に更新" }));

    expect(await screen.findByText("一覧を更新できませんでした")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "第1試合・東日本編" })).toBeInTheDocument();
    expect(screen.getByLabelText("並び順")).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "一覧を再読み込み" }));
    await waitFor(() =>
      expect(screen.queryByText("一覧を更新できませんでした")).not.toBeInTheDocument(),
    );
    expect(attempts).toBe(4);
  });

  it("keeps an opaque cursor after refresh failure and clears it only after success", async () => {
    const failedRefreshGate = createDeferred();
    const successfulRefreshGate = createDeferred();
    const requestedCursors: Array<string | null> = [];
    let cursorlessAttempts = 0;
    server.use(
      http.get("/api/matches", async ({ request }) => {
        const cursor = new URL(request.url).searchParams.get("cursor");
        requestedCursors.push(cursor);
        if (!cursor) {
          cursorlessAttempts += 1;
          if (cursorlessAttempts === 1) {
            await failedRefreshGate.promise;
            return HttpResponse.json({ detail: "refresh failed" }, { status: 500 });
          }
          await successfulRefreshGate.promise;
          return HttpResponse.json(listResponse([confirmedMatch(2)]));
        }
        return HttpResponse.json(
          listResponse([confirmedMatch(1)], {
            hasPreviousPage: true,
            page: 2,
            previousCursor: "previous-token",
            totalItems: 26,
            totalPages: 2,
          }),
        );
      }),
    );
    const { router } = renderList("/matches?cursor=opaque-cursor");

    await screen.findByRole("link", { name: "第1試合・東日本編" });
    expect(requestedCursors).toEqual(["opaque-cursor"]);

    await user.click(screen.getByRole("button", { name: "最新情報に更新" }));
    await waitFor(() => expect(requestedCursors).toEqual(["opaque-cursor", null]));
    expect(router.state.location.search).toBe("?cursor=opaque-cursor");

    failedRefreshGate.resolve();
    expect(await screen.findByText("一覧を更新できませんでした")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "第1試合・東日本編" })).toBeInTheDocument();
    expect(router.state.location.search).toBe("?cursor=opaque-cursor");

    await user.click(screen.getByRole("button", { name: "一覧を再読み込み" }));
    await waitFor(() => expect(requestedCursors).toEqual(["opaque-cursor", null, null]));
    expect(router.state.location.search).toBe("?cursor=opaque-cursor");

    successfulRefreshGate.resolve();
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(await screen.findByRole("link", { name: "第2試合・東日本編" })).toBeInTheDocument();
    expect(screen.queryByText("一覧を更新できませんでした")).not.toBeInTheDocument();
  });

  it("does not roll back a sort change made during a cursorless refresh", async () => {
    const refreshGate = createDeferred();
    let cursorlessRefreshStarted = false;
    server.use(
      http.get("/api/matches", async ({ request }) => {
        const url = new URL(request.url);
        if (!url.searchParams.get("cursor") && url.searchParams.get("sort") === "held_desc") {
          cursorlessRefreshStarted = true;
          await refreshGate.promise;
        }
        return HttpResponse.json(listResponse([confirmedMatch(1)]));
      }),
    );
    const { router } = renderList("/matches?cursor=opaque-cursor");

    await screen.findByRole("link", { name: "第1試合・東日本編" });
    await user.click(screen.getByRole("button", { name: "最新情報に更新" }));
    await waitFor(() => expect(cursorlessRefreshStarted).toBe(true));

    await selectOption(user, screen.getByLabelText("並び順"), "held_asc");
    await waitFor(() => expect(router.state.location.search).toBe("?sort=held_asc"));

    refreshGate.resolve();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "最新情報に更新" })).toBeEnabled(),
    );
    expect(router.state.location.search).toBe("?sort=held_asc");
    expect(screen.getByLabelText("並び順")).toHaveTextContent("開催が古い順");
  });

  it("does not navigate after a pending cursor refresh unmounts", async () => {
    const refreshGate = createDeferred();
    let cursorlessRefreshStarted = false;
    server.use(
      http.get("/api/matches", async ({ request }) => {
        if (!new URL(request.url).searchParams.get("cursor")) {
          cursorlessRefreshStarted = true;
          await refreshGate.promise;
        }
        return HttpResponse.json(listResponse([confirmedMatch(1)]));
      }),
    );
    const { router } = renderList("/matches?cursor=opaque-cursor");

    await screen.findByRole("link", { name: "第1試合・東日本編" });
    await user.click(screen.getByRole("button", { name: "最新情報に更新" }));
    await waitFor(() => expect(cursorlessRefreshStarted).toBe(true));

    await act(() => router.navigate("/other"));
    expect(await screen.findByText("other-page")).toBeInTheDocument();

    refreshGate.resolve();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(router.state.location.pathname).toBe("/other");
  });

  it("retries failed condition directories independently from the match list", async () => {
    let mapAttempts = 0;
    let failMaps = true;
    let listRequests = 0;
    server.use(
      http.get("/api/map-masters", () => {
        mapAttempts += 1;
        if (failMaps) {
          return HttpResponse.json({ detail: "directory refresh failed" }, { status: 500 });
        }
        return HttpResponse.json({
          items: [
            {
              createdAt: "2026-01-01T00:00:00.000Z",
              displayOrder: 1,
              gameTitleId: "gt_momotetsu_2",
              id: "map_east",
              name: "東日本編",
            },
          ],
        });
      }),
      http.get("/api/matches", () => {
        listRequests += 1;
        return HttpResponse.json(listResponse([confirmedMatch(1)]));
      }),
    );
    renderList();

    expect(await screen.findByText("検索条件の候補を一部読み込めません")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "第1試合・東日本編" })).toBeInTheDocument();
    const listRequestsBeforeRetry = listRequests;

    failMaps = false;
    await user.click(screen.getByRole("button", { name: "候補を再読み込み" }));
    await waitFor(() =>
      expect(screen.queryByText("検索条件の候補を一部読み込めません")).not.toBeInTheDocument(),
    );
    expect(mapAttempts).toBe(2);
    expect(listRequests).toBe(listRequestsBeforeRetry);
  });

  it("loads the desktop held-event directory on expansion and retries it independently", async () => {
    let pickerAttempts = 0;
    server.use(
      http.get("/api/held-events", ({ request }) => {
        const params = new URL(request.url).searchParams;
        if (params.get("pageSize") !== "20") return;
        pickerAttempts += 1;
        // Let the shared directory handler serve a successful retry.
        return pickerAttempts === 1 ? new HttpResponse(null, { status: 500 }) : undefined;
      }),
    );
    const { router } = renderList();

    await screen.findByRole("link", { name: "第1試合・東日本編" });
    expect(pickerAttempts).toBe(0);
    await user.click(screen.getByRole("button", { name: "詳細条件" }));
    expect(await screen.findByText("検索条件の候補を一部読み込めません")).toBeInTheDocument();
    expect(pickerAttempts).toBe(1);

    await user.click(screen.getByRole("button", { name: "候補を再読み込み" }));
    await waitFor(() =>
      expect(screen.queryByText("検索条件の候補を一部読み込めません")).not.toBeInTheDocument(),
    );
    expect(pickerAttempts).toBe(2);
    await user.click(screen.getByRole("button", { name: "開催を変更" }));
    await user.click(await screen.findByRole("radio", { name: /2026\/01\/01/u }));
    await waitFor(() => expect(router.state.location.search).toBe("?heldEventId=held-1"));
  });

  describe("on a narrow screen", () => {
    beforeEach(() => {
      matchMedia.setMatches(false);
    });

    it("loads only the list and draft count until filter options are shown", async () => {
      const reads: string[] = [];
      server.use(
        http.get("/api/*", ({ request }) => {
          reads.push(new URL(request.url).pathname);
        }),
      );

      renderList();
      await screen.findByRole("link", { name: "第1試合・東日本編" });
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(reads.toSorted()).toEqual(["/api/matches", "/api/matches/summary"]);

      await user.click(screen.getByRole("button", { name: "検索条件" }));
      await waitFor(() =>
        expect(reads.toSorted()).toEqual([
          "/api/game-titles",
          "/api/held-events",
          "/api/map-masters",
          "/api/matches",
          "/api/matches/summary",
          "/api/season-masters",
        ]),
      );
    });

    it("resolves applied URL labels with only the selected master and held-event summary", async () => {
      const reads: string[] = [];
      server.use(
        http.get("/api/*", ({ request }) => {
          reads.push(new URL(request.url).pathname);
        }),
      );
      renderList("/matches?mapMasterId=map_east&heldEventId=off-page");

      expect(await screen.findByRole("button", { name: "マップ 東日本編 を解除" })).toBeVisible();
      expect(await screen.findByRole("button", { name: /開催 .*\d.* を解除/u })).toBeVisible();
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(reads.toSorted()).toEqual([
        "/api/held-events/off-page/summary",
        "/api/map-masters",
        "/api/matches",
        "/api/matches/summary",
      ]);
    });

    it("edits every condition in the sheet and searches only when applied", async () => {
      const requests: URLSearchParams[] = [];
      const appliedSearch = createDeferred();
      let requestedAppliedSearch = false;
      server.use(
        http.get("/api/matches", async ({ request }) => {
          const params = new URL(request.url).searchParams;
          requests.push(params);
          const applied = params.get("q") === "ginji";
          if (applied) {
            requestedAppliedSearch = true;
            await appliedSearch.promise;
          }
          return HttpResponse.json(
            listResponse([
              confirmedMatch(applied ? 2 : 1, { hasNote: true, noteBody: "bonby ginji" }),
            ]),
          );
        }),
      );
      const { router } = renderList("/matches?q=bonby");

      await screen.findByRole("link", { name: "第1試合・東日本編" });
      expect(within(listRegion()).getByText("bonby", { selector: "mark" })).toBeInTheDocument();
      // Without visible controls, every applied condition is listed as a chip.
      expect(
        within(screen.getByRole("list", { name: "適用中の条件" })).getByRole("button", {
          name: "メモ「bonby」 を解除",
        }),
      ).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "検索条件（1）" }));
      const dialog = await screen.findByRole("dialog", { name: "検索条件" });
      const memo = within(dialog).getByLabelText("メモに含む語句");
      expect(memo).toHaveValue("bonby");

      await user.clear(memo);
      await user.type(memo, "ginji");
      await selectOption(user, within(dialog).getByLabelText("並び順"), "held_asc");
      const requestsBeforeApply = requests.length;
      expect(router.state.location.search).toBe("?q=bonby");

      await user.click(within(dialog).getByRole("button", { name: "この条件で検索" }));

      await waitFor(() => expect(router.state.location.search).toBe("?q=ginji&sort=held_asc"));
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "検索条件" })).not.toBeInTheDocument(),
      );
      expect(
        requests.slice(0, requestsBeforeApply).every((params) => params.get("q") === "bonby"),
      ).toBe(true);
      await waitFor(() => expect(requests.at(-1)?.get("q")).toBe("ginji"));
      await waitFor(() => expect(requestedAppliedSearch).toBe(true));
      // Retained rows must not be highlighted as if they belonged to the newly selected search.
      expect(
        within(listRegion()).queryByText(/bonby|ginji/u, { selector: "mark" }),
      ).not.toBeInTheDocument();
      appliedSearch.resolve();
      await screen.findByRole("link", { name: "第2試合・東日本編" });
      expect(within(listRegion()).getByText("ginji", { selector: "mark" })).toBeInTheDocument();
    });
  });
});
