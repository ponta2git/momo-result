import type { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { Outlet } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";

import { HeldEventDetailPage } from "@/features/heldEvents/detail/HeldEventDetailPage";
import { HeldEventsPage } from "@/features/heldEvents/list/HeldEventsPage";
import type { HeldEventListItemResponse, HeldEventListResponse } from "@/shared/api/heldEvents";
import { heldEventKeys } from "@/shared/api/queryKeys";
import { ToastHost } from "@/shared/ui/feedback/ToastHost";
import { setDevUser } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { installMatchMediaController } from "@/test/doubles/dom";
import {
  makeHeldEventDetailResponse,
  makeHeldEventListItem,
  makeHeldEventResponse,
} from "@/test/factories";
import { findEnabledButton } from "@/test/findEnabledButton";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";
import { selectOption } from "@/test/selectOption";
import { uuidV4 } from "@/test/uuid";

setupMsw();

function renderPage(path: string | string[] = "/held-events", realDetails = false) {
  setDevUser();
  return renderWithRouter(queryClient, path, [
    {
      element: (
        <>
          <Outlet />
          <ToastHost />
        </>
      ),
      children: [
        { path: "/held-events", element: <HeldEventsPage /> },
        {
          path: "/held-events/:heldEventId",
          element: realDetails ? <HeldEventDetailPage /> : <p>held event detail</p>,
        },
        { path: "/matches", element: <p>matches</p> },
        { path: "/ocr/new", element: <p>ocr capture</p> },
        { path: "/exports", element: <p>exports</p> },
      ],
    },
  ]).router;
}

function listResponse(
  items: HeldEventListItemResponse[],
  {
    latestHeldEventId = items[0]?.id,
    pagination = {},
  }: {
    latestHeldEventId?: string | undefined;
    pagination?: Partial<HeldEventListResponse["pagination"]>;
  } = {},
): HeldEventListResponse {
  return {
    items,
    ...(latestHeldEventId ? { latestHeldEventId } : {}),
    pagination: {
      hasNextPage: false,
      hasPreviousPage: false,
      page: 1,
      pageSize: 10,
      totalItems: items.length,
      totalPages: items.length === 0 ? 0 : 1,
      ...pagination,
    },
    totalMatchCount: items.reduce((sum, item) => sum + item.matchCount, 0),
  };
}

const listRegion = () => screen.getByRole("region", { name: "開催の一覧" });

let queryClient: QueryClient;
let user: ReturnType<typeof userEvent.setup>;

describe("HeldEventsPage", () => {
  beforeEach(() => {
    queryClient = createTestQueryClient();
    user = userEvent.setup();
    installMatchMediaController(true);
  });

  it("reads each event's identity, counts, standings and actions from one row", async () => {
    server.use(
      http.get("/api/held-events", () =>
        HttpResponse.json(
          listResponse(
            [
              makeHeldEventListItem({
                averageRanks: [2.5, 1.25, 2.5, 3.75],
                draftCount: 1,
                heldAt: "2026-02-02T10:00:00.000Z",
                id: "held-played",
                matchCount: 4,
              }),
              makeHeldEventResponse({ heldAt: "2026-01-02T10:00:00.000Z", id: "held-empty" }),
            ],
            { latestHeldEventId: "held-played" },
          ),
        ),
      ),
    );
    renderPage();

    const table = await screen.findByRole("table", { name: "開催の一覧" });
    const playedRow = within(within(table).getByRole("row", { name: /2026\/02\/02/u }));
    expect(playedRow.getByText("最新")).toBeInTheDocument();
    expect(playedRow.getByRole("link", { name: "2026/02/02 19:00の開催詳細" })).toHaveAttribute(
      "href",
      "/held-events/held-played",
    );
    expect(playedRow.getByText("4試合")).toBeInTheDocument();
    expect(playedRow.getByText("下書き 1件")).toBeInTheDocument();
    expect(
      within(playedRow.getByRole("list", { name: "開催平均順位" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["1位ぽんた1.25", "2位いーゆー2.50", "2位あかねまみ2.50", "4位おーたか3.75"]);
    expect(playedRow.getByRole("link", { name: /の開催にOCR取り込み$/u })).toHaveAttribute(
      "href",
      "/ocr/new?heldEventId=held-played",
    );
    expect(playedRow.getByRole("link", { name: /をCSV出力$/u })).toHaveAttribute(
      "href",
      "/exports?heldEventId=held-played&format=csv",
    );
    expect(playedRow.queryByRole("button", { name: /を削除$/u })).not.toBeInTheDocument();

    const emptyRow = within(within(table).getByRole("row", { name: /2026\/01\/02/u }));
    expect(emptyRow.queryByText("最新")).not.toBeInTheDocument();
    expect(emptyRow.getByText("試合なし")).toBeInTheDocument();
    expect(emptyRow.getByText("確定した試合はまだありません")).toBeInTheDocument();
    expect(emptyRow.queryByRole("link", { name: /OCR取り込み/u })).not.toBeInTheDocument();
    expect(emptyRow.getByRole("button", { name: "2026/01/02 19:00を削除" })).toBeEnabled();

    // Two events fit on one page, so the toolbar owns the count instead of pagination.
    expect(within(listRegion()).getByText("2開催")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "ページネーション" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "開催を作成" })).toBeInTheDocument();
  });

  it("shows every series and season in its held-event row, including a partly configured draft", async () => {
    server.use(
      http.get("/api/held-events", () =>
        HttpResponse.json(
          listResponse([
            makeHeldEventListItem({
              id: "held-scopes",
              scopes: [
                {
                  gameTitleId: "world",
                  gameTitleName: "桃鉄ワールド",
                  seasonMasterId: "spring",
                  seasonName: "春シーズン",
                },
                {
                  gameTitleId: "two",
                  gameTitleName: "桃鉄2",
                  seasonMasterId: "summer",
                  seasonName: "夏シーズン",
                },
                { gameTitleId: "two", gameTitleName: "桃鉄2" },
              ],
            }),
            makeHeldEventListItem({ id: "held-empty", scopes: [] }),
          ]),
        ),
      ),
    );
    renderPage();
    const scopes = await screen.findByRole("list", { name: "開催のシリーズ・シーズン" });
    expect(
      within(scopes)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["桃鉄ワールド・春シーズン", "桃鉄2・夏シーズン", "桃鉄2・シーズン未設定"]);
  });

  it("starts OCR from only the overall latest held event, whatever the sort", async () => {
    server.use(
      http.get("/api/held-events", () =>
        HttpResponse.json(
          listResponse(
            [
              makeHeldEventListItem({
                heldAt: "2026-01-02T03:04:00.000Z",
                id: "held-older",
              }),
              makeHeldEventListItem({
                heldAt: "2026-02-02T03:04:00.000Z",
                id: "held-newest",
              }),
            ],
            { latestHeldEventId: "held-newest" },
          ),
        ),
      ),
    );

    const router = renderPage("/held-events?sort=held_asc&pageSize=25");

    expect(await screen.findAllByText("最新")).toHaveLength(1);

    const ocrLink = await screen.findByRole("link", { name: /の開催にOCR取り込み$/u });
    expect(ocrLink).toHaveAttribute("href", "/ocr/new?heldEventId=held-newest");

    await user.click(ocrLink);

    expect(router.state.location).toMatchObject({
      pathname: "/ocr/new",
      search: "?heldEventId=held-newest",
    });
    expect(screen.getByText("ocr capture")).toBeInTheDocument();
  });

  it("retries a failed held-event list without showing an empty state", async () => {
    let attempts = 0;
    server.use(
      http.get("/api/held-events", () => {
        attempts += 1;
        return attempts === 1
          ? HttpResponse.json({ detail: "temporarily unavailable" }, { status: 500 })
          : HttpResponse.json(listResponse([]));
      }),
    );

    renderPage();

    expect(await screen.findByText("開催履歴を読み込めません")).toBeInTheDocument();
    expect(screen.queryByText("開催履歴はまだありません")).not.toBeInTheDocument();

    const retryButton = screen.getByRole("button", { name: "開催履歴を再読み込み" });
    await user.click(retryButton);

    expect(await screen.findByText("開催履歴はまだありません")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "開催を作成" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "最初の開催を作成" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /の開催にOCR取り込み$/u })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "ページネーション" })).not.toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("keeps the current ledger usable when a same-scope refresh fails", async () => {
    let attempts = 0;
    server.use(
      http.get("/api/held-events", () => {
        attempts += 1;
        return attempts === 2
          ? HttpResponse.json({ detail: "temporarily unavailable" }, { status: 500 })
          : HttpResponse.json(listResponse([makeHeldEventListItem()]));
      }),
    );

    renderPage();

    const detailLink = await screen.findByRole("link", { name: /の開催詳細$/u });
    await user.click(screen.getByRole("button", { name: "最新情報に更新" }));

    const surface = screen.getByRole("region", { name: "開催履歴" });
    expect(await within(surface).findByText("開催履歴を更新できませんでした")).toBeInTheDocument();
    expect(detailLink).toBeInTheDocument();
    expect(detailLink).toHaveAttribute("href", "/held-events/held-1");
    expect(screen.getByRole("button", { name: "開催を作成" })).toBeEnabled();
    expect(screen.getByRole("button", { name: /を削除$/u })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "開催履歴を再取得" }));

    await waitFor(() =>
      expect(screen.queryByText("開催履歴を更新できませんでした")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("link", { name: /の開催詳細$/u })).toBeInTheDocument();
    expect(attempts).toBe(3);
  });

  it("corrects an out-of-range page before showing an empty-list state", async () => {
    const router = renderPage("/held-events?page=99");
    expect(await screen.findByRole("link", { name: /の開催詳細$/u })).toBeInTheDocument();
    expect(router.state.location.search).toBe("");
    expect(screen.queryByText("開催履歴はまだありません")).not.toBeInTheDocument();
  });

  it("blocks stale rows while switching pages and retries the selected page after a failure", async () => {
    let pageTwoAttempts = 0;
    const secondPageGate = createDeferred();
    const firstPageEvent = makeHeldEventListItem({
      heldAt: "2026-01-02T03:04:00.000Z",
      id: "held-page-1",
    });
    const secondPageEvent = makeHeldEventListItem({
      heldAt: "2025-12-02T03:04:00.000Z",
      id: "held-page-2",
    });
    server.use(
      http.get("/api/held-events", async ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get("page") ?? "1");
        if (page === 2) {
          pageTwoAttempts++;
          if (pageTwoAttempts === 1) {
            await secondPageGate.promise;
            return new HttpResponse(null, { status: 500 });
          }
        }
        return HttpResponse.json(
          listResponse([page === 2 ? secondPageEvent : firstPageEvent], {
            latestHeldEventId: firstPageEvent.id,
            pagination: {
              hasNextPage: page === 1,
              hasPreviousPage: page === 2,
              page,
              pageSize: 10,
              totalItems: 11,
              totalPages: 2,
            },
          }),
        );
      }),
    );

    const router = renderPage();

    const firstPageLink = await screen.findByRole("link", { name: /の開催詳細$/u });
    expect(firstPageLink).toHaveAttribute("href", "/held-events/held-page-1");
    await user.click(screen.getByRole("button", { name: "次のページへ" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "一覧を更新中" })).toBeDisabled(),
    );
    const ledger = screen.getByRole("region", { name: "開催履歴" });
    expect(within(ledger).getByRole("status")).toHaveTextContent("一覧を更新中");
    expect(within(ledger).queryByLabelText("開催履歴を読み込み中")).not.toBeInTheDocument();
    const disabledDetail = within(ledger).getByRole("link", { name: /の開催詳細$/u });
    for (const link of within(ledger).getAllByRole("link")) {
      expect(link).toHaveAttribute("aria-disabled", "true");
      expect(link).not.toHaveAttribute("href");
    }
    expect(within(ledger).getByRole("button", { name: /を削除$/u })).toBeDisabled();
    await user.click(disabledDetail);
    expect(router.state.location.search).toBe("?page=2");
    expect(screen.getByText("最新")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "ページネーション" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "次のページへ" })).toBeDisabled();

    secondPageGate.resolve();
    expect(await screen.findByText("開催履歴を読み込めません")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /の開催詳細$/u })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "開催履歴を再読み込み" }));

    await waitFor(() =>
      expect(screen.getByRole("link", { name: /の開催詳細$/u })).toHaveAttribute(
        "href",
        "/held-events/held-page-2",
      ),
    );
    expect(screen.getByRole("region", { name: "開催履歴" })).not.toHaveAttribute("aria-busy");
    expect(pageTwoAttempts).toBe(2);
    expect(screen.queryByText("最新")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /の開催にOCR取り込み$/u })).not.toBeInTheDocument();
    expect(screen.getByText("2／2")).toBeInTheDocument();
  });

  it("creates a held event from local time and continues to its detail page", async () => {
    const requests: Array<{ body: unknown; idempotencyKey: string | null }> = [];
    const heldEvents = [makeHeldEventListItem()];
    const created = makeHeldEventResponse({
      heldAt: "2026-01-02T03:04:00.000Z",
      id: "held-created",
    });
    // The form uses browser-local time; the wire instant and Japan-time heading stay fixed.
    const localHeldAt = new Date(created.heldAt);
    const [year, month, day, hour, minute] = [
      localHeldAt.getFullYear(),
      localHeldAt.getMonth() + 1,
      localHeldAt.getDate(),
      localHeldAt.getHours(),
      localHeldAt.getMinutes(),
    ].map((part) => String(part).padStart(2, "0"));
    server.use(
      http.get("/api/held-events", () => HttpResponse.json(listResponse(heldEvents))),
      http.post("/api/held-events", async ({ request }) => {
        requests.push({
          body: await request.json(),
          idempotencyKey: request.headers.get("Idempotency-Key"),
        });
        heldEvents.unshift(makeHeldEventListItem(created));
        return HttpResponse.json(created);
      }),
      http.get("/api/held-events/held-created", () =>
        HttpResponse.json(
          makeHeldEventDetailResponse({
            ...created,
            navigation: { previous: { id: "held-1", heldAt: "2026-01-01T00:00:00.000Z" } },
          }),
        ),
      ),
    );

    const router = renderPage("/held-events", true);

    expect(await screen.findByRole("link", { name: /の開催詳細$/u })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "開催を作成" }));
    const dialog = screen.getByRole("dialog", { name: "新しい開催を作成" });
    await user.clear(within(dialog).getByLabelText(/開催日時/u));
    await user.type(
      within(dialog).getByLabelText(/開催日時/u),
      `${year}-${month}-${day}T${hour}:${minute}`,
    );
    await user.click(within(dialog).getByRole("button", { name: "開催を作成" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/held-events/held-created"));
    expect(await screen.findByRole("heading", { name: "2026/01/02 12:04" })).toBeInTheDocument();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.body).toEqual({ heldAt: "2026-01-02T03:04:00.000Z" });
    expect(requests[0]?.idempotencyKey).toMatch(uuidV4);
    expect(screen.getByRole("link", { name: /前の開催/u })).toHaveAttribute(
      "href",
      "/held-events/held-1",
    );
    expect(queryClient.getQueryData(heldEventKeys.detail("held-created"))).toMatchObject({
      kind: "found",
      navigation: { kind: "available", previous: { id: "held-1" } },
    });
  });

  it("keeps the entered date when creation is cancelled and reopened", async () => {
    renderPage();

    expect(await screen.findByRole("link", { name: /の開催詳細$/u })).toBeInTheDocument();
    expect(screen.queryByLabelText("開催日時")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "開催を作成" }));
    expect(screen.getByRole("dialog", { name: "新しい開催を作成" })).toBeInTheDocument();
    const heldAt = screen.getByLabelText(/開催日時/u);
    await user.clear(heldAt);
    await user.type(heldAt, "2026-04-02T19:30");
    await user.click(screen.getByRole("button", { name: "キャンセル" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "新しい開催を作成" })).not.toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: "開催を作成" }));
    expect(screen.getByLabelText(/開催日時/u)).toHaveValue("2026-04-02T19:30");
  });

  it.each(["browser back", "wait"])(
    "keeps the original history entry after creation when the user chooses to %s while pending",
    async (completion) => {
      const gate = createDeferred();
      const created = makeHeldEventResponse({ id: "created-after-wait" });
      server.use(
        http.get("/api/held-events", () =>
          HttpResponse.json(
            listResponse([makeHeldEventListItem()], {
              pagination: { page: 2, totalPages: 2, totalItems: 11, hasPreviousPage: true },
            }),
          ),
        ),
        http.post("/api/held-events", async () => {
          await gate.promise;
          return HttpResponse.json(created);
        }),
      );
      const origin = "/held-events?page=2#ledger";
      const router = renderPage(["/matches", origin]);
      await user.click(await screen.findByRole("button", { name: "開催を作成" }));
      const dialog = screen.getByRole("dialog", { name: "新しい開催を作成" });
      await user.click(within(dialog).getByRole("button", { name: "開催を作成" }));
      expect(within(dialog).getByRole("button", { name: "作成中…" })).toBeDisabled();
      if (completion === "browser back") {
        await act(async () => router.navigate(-1));
        expect(router.state.location.pathname).toBe("/held-events");
        expect(screen.getByRole("dialog", { name: "新しい開催を作成" })).toBeInTheDocument();
        expect(within(dialog).getByRole("button", { name: "作成中…" })).toBeDisabled();
        expect(screen.queryByRole("button", { name: "破棄して移動" })).not.toBeInTheDocument();
      }
      await act(async () => gate.resolve());
      await waitFor(() =>
        expect(queryClient.getQueryData(heldEventKeys.summary(created.id))).toEqual(created),
      );

      await screen.findByText("held event detail");
      await act(async () => router.navigate(-1));
      expect(
        `${router.state.location.pathname}${router.state.location.search}${router.state.location.hash}`,
      ).toBe(origin);
    },
  );

  it("keeps a dismissed creation failure in the held-event owner surface", async () => {
    server.use(
      http.post("/api/held-events", () =>
        HttpResponse.json(
          {
            code: "INTERNAL_ERROR",
            detail: "開催日時を保存できませんでした。",
            status: 500,
            title: "Internal Server Error",
            type: "about:blank",
          },
          { status: 500 },
        ),
      ),
    );
    renderPage();

    expect(await screen.findByRole("link", { name: /の開催詳細$/u })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "開催を作成" }));
    const dialog = screen.getByRole("dialog", { name: "新しい開催を作成" });
    await user.click(within(dialog).getByRole("button", { name: "開催を作成" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "予期しないエラーが発生しました。もう一度お試しください。",
    );

    const cancelButton = within(dialog).getByRole("button", { name: "キャンセル" });
    // The API error can render before the form action has finished clearing pending.
    await waitFor(() => expect(cancelButton).toBeEnabled());
    await user.click(cancelButton);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "新しい開催を作成" })).not.toBeInTheDocument(),
    );
    const surface = screen.getByRole("region", { name: "開催履歴" });
    expect(within(surface).getByRole("alert")).toHaveTextContent(
      "操作に失敗しました予期しないエラーが発生しました。もう一度お試しください。",
    );
  });

  it("updates a previously visited detail after deleting its neighbor through the list", async () => {
    const oldEvent = makeHeldEventListItem({ id: "held-old", heldAt: "2026-01-01T00:00:00Z" });
    const current = makeHeldEventListItem({ id: "held-current", heldAt: "2026-01-02T00:00:00Z" });
    let removed = false;
    server.use(
      http.get("/api/held-events", () =>
        HttpResponse.json(listResponse(removed ? [current] : [current, oldEvent])),
      ),
      http.get("/api/held-events/held-current", () =>
        HttpResponse.json(
          makeHeldEventDetailResponse({
            ...current,
            navigation: removed ? {} : { previous: { id: oldEvent.id, heldAt: oldEvent.heldAt } },
          }),
        ),
      ),
      http.delete("/api/held-events/held-old", () => {
        removed = true;
        return HttpResponse.json({ deleted: true, heldEventId: oldEvent.id });
      }),
    );
    renderPage("/held-events/held-current", true);
    expect(await screen.findByRole("link", { name: /前の開催/u })).toHaveAttribute(
      "href",
      "/held-events/held-old",
    );
    await user.click(screen.getByRole("link", { name: "開催履歴へ" }));
    await user.click(await screen.findByRole("button", { name: "2026/01/01 09:00を削除" }));
    await user.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(screen.queryByText("開催を削除しますか？")).not.toBeInTheDocument());
    await user.click(screen.getByRole("link", { name: "2026/01/02 09:00の開催詳細" }));
    expect(await screen.findByText("最初の開催です")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /前の開催/u })).not.toBeInTheDocument();
    expect(queryClient.getQueryData(heldEventKeys.detail(oldEvent.id))).toBeUndefined();
  });

  it("keeps a pending deletion on its owning page and cancels the blocked back request", async () => {
    const gate = createDeferred();
    const event = makeHeldEventListItem({ id: "held-empty" });
    let deleted = false;
    const requests: Request[] = [];
    server.use(
      http.get("/api/held-events", () => HttpResponse.json(listResponse(deleted ? [] : [event]))),
      http.delete("/api/held-events/held-empty", async ({ request }) => {
        requests.push(request);
        await gate.promise;
        deleted = true;
        return HttpResponse.json({ deleted: true, heldEventId: event.id });
      }),
    );
    const router = renderPage(["/matches", "/held-events"]);
    await user.click(await screen.findByRole("button", { name: /を削除$/u }));
    expect(screen.getByText("開催を削除しますか？")).toBeInTheDocument();
    expect(requests).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "削除する" }));
    expect(screen.getByRole("button", { name: "削除中…" })).toBeDisabled();
    await act(async () => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/held-events");
    await act(async () => gate.resolve());
    await screen.findByText("開催履歴はまだありません");
    expect(screen.getByText("開催を削除しました。")).toBeInTheDocument();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers.get("Idempotency-Key")).toMatch(uuidV4);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "最新情報に更新" })).toBeEnabled(),
    );
    expect(router.state.location.pathname).toBe("/held-events");
    await act(async () => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/matches");
  });

  it.each([
    { matchCount: 2, draftCount: 0, count: "2試合" },
    { matchCount: 0, draftCount: 1, count: "下書き 1件" },
  ])(
    "does not offer deletion while an event has $count",
    async ({ matchCount, draftCount, count }) => {
      server.use(
        http.get("/api/held-events", () =>
          HttpResponse.json(listResponse([makeHeldEventListItem({ matchCount, draftCount })])),
        ),
      );
      renderPage();
      expect(await screen.findByText(count)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /を削除$/u })).not.toBeInTheDocument();
    },
  );

  it("shows API conflicts when a draft still references the held event", async () => {
    server.use(
      http.get("/api/held-events", () =>
        HttpResponse.json(listResponse([makeHeldEventListItem({ id: "held-draft" })])),
      ),
      http.delete("/api/held-events/:heldEventId", () =>
        HttpResponse.json(
          {
            code: "CONFLICT",
            detail: "held event has match drafts.",
            status: 409,
            title: "Conflict",
            type: "about:blank",
          },
          { status: 409 },
        ),
      ),
    );

    renderPage();

    const deleteButton = await screen.findByRole("button", { name: /を削除$/u });
    expect(deleteButton).toBeEnabled();
    await user.click(deleteButton);
    expect(screen.getByText("開催を削除しますか？")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "削除する" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "保存済みの状態が変わっています。内容を確認して、もう一度実行してください。",
    );
    await findEnabledButton("削除する");
    await user.click(screen.getByRole("button", { name: "キャンセル" }));

    await waitFor(() => expect(screen.queryByText("開催を削除しますか？")).not.toBeInTheDocument());
    expect(screen.queryByText("held event has match drafts.")).not.toBeInTheDocument();
    expect(screen.queryByText("操作に失敗しました")).not.toBeInTheDocument();
  });

  it("applies trimmed memo words on blur and discards uncommitted input on browser back", async () => {
    const router = renderPage();
    await user.click(await screen.findByRole("button", { name: "詳細条件" }));
    const memo = screen.getByLabelText("メモに含む語句");
    expect(memo).toHaveAccessibleDescription(/開催内のどれかの試合メモ/u);
    await user.type(memo, "  bonby ");
    expect(router.state.location.search).toBe("");
    await user.tab();
    await waitFor(() => expect(router.state.location.search).toBe("?q=bonby"));
    await user.clear(memo);
    await user.type(memo, "追記");
    expect(memo).toHaveValue("追記");
    await act(() => router.navigate(-1));
    expect(screen.getByLabelText("メモに含む語句")).toHaveValue("");
  });

  it("keeps an invalid average editable and applies only a complete player condition", async () => {
    const router = renderPage();
    await user.click(await screen.findByRole("button", { name: "詳細条件" }));
    await selectOption(user, screen.getByLabelText("プレーヤー"), "member_ponta");
    await selectOption(user, screen.getByLabelText("指標"), "average_rank");
    const value = screen.getByLabelText("値");
    await user.type(value, "4.5");
    await user.tab();
    expect(value).toHaveAccessibleDescription(/1\.00〜4\.00/u);
    expect(router.state.location.search).toBe("");
    await user.clear(value);
    await user.type(value, "2.25{Enter}");
    await waitFor(() =>
      expect(router.state.location.search).toBe(
        "?memberId=member_ponta&metric=average_rank&metricValue=2.25",
      ),
    );
  });

  it("searches from the URL and marks the matched memo and the conditioned member", async () => {
    const requests: URLSearchParams[] = [];
    server.use(
      http.get("/api/held-events", ({ request }) => {
        requests.push(new URL(request.url).searchParams);
        return HttpResponse.json(
          listResponse(
            [
              makeHeldEventListItem({
                averageRanks: [3, 1.5, 2, 3.5],
                id: "held-noted",
                matchCount: 3,
                noteMatch: {
                  matchId: "match-2",
                  matchNoInEvent: 2,
                  noteBody: "終盤にキングボンビーが付いた",
                  otherMatchCount: 1,
                },
              }),
            ],
            { latestHeldEventId: "held-other" },
          ),
        );
      }),
    );
    renderPage(
      "/held-events?q=%E3%83%9C%E3%83%B3%E3%83%93%E3%83%BC&memberId=member_ponta&metric=average_rank&metricValue=2&metricRange=lte",
    );

    const table = await screen.findByRole("table", { name: "開催の一覧" });
    expect(Object.fromEntries(requests.at(-1)!)).toEqual({
      memberId: "member_ponta",
      metric: "average_rank",
      metricRange: "lte",
      metricValue: "2",
      page: "1",
      pageSize: "10",
      q: "ボンビー",
    });
    expect(within(table).getByRole("columnheader", { name: "メモの一致" })).toBeInTheDocument();
    expect(within(table).getByText(/^第2試合・$/u)).toBeInTheDocument();
    expect(within(table).getByText("ボンビー", { selector: "mark" })).toBeInTheDocument();
    expect(within(table).getByText("ほか1試合のメモにも一致")).toBeInTheDocument();
    // Only the member named by the average-rank condition is emphasized.
    expect(within(table).getByRole("strong")).toHaveTextContent("1.5");
    expect(within(table).queryByText("最新")).not.toBeInTheDocument();
    expect(within(table).queryByRole("link", { name: /OCR取り込み/u })).not.toBeInTheDocument();
    // Visible controls own title / season / map; chips repeat only the detail conditions.
    expect(
      within(screen.getByRole("list", { name: "適用中の条件" }))
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["メモ「ボンビー」", "ぽんた の開催平均順位 2.00以下"]);
    expect(screen.getByRole("button", { name: /詳細条件/u })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("returns to the first page when a condition changes and removes one condition by its chip", async () => {
    server.use(
      http.get("/api/held-events", ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get("page") ?? "1");
        return HttpResponse.json(
          listResponse([makeHeldEventListItem({ id: `held-page-${page}`, matchCount: 1 })], {
            pagination: { page, totalItems: 15, totalPages: 2 },
          }),
        );
      }),
    );
    const router = renderPage("/held-events?minMatchCount=2&page=2");

    expect(await screen.findByRole("link", { name: /の開催詳細$/u })).toHaveAttribute(
      "href",
      "/held-events/held-page-2",
    );
    await selectOption(user, screen.getByLabelText("並び順"), "held_asc");
    await waitFor(() =>
      expect(router.state.location.search).toBe("?minMatchCount=2&sort=held_asc"),
    );

    await user.click(await screen.findByRole("button", { name: "確定試合数 2試合以上 を解除" }));
    await waitFor(() => expect(router.state.location.search).toBe("?sort=held_asc"));
    expect(screen.queryByRole("list", { name: "適用中の条件" })).not.toBeInTheDocument();
  });

  it("applies a minimum count immediately and clears an empty search without losing the sort", async () => {
    const router = renderPage("/held-events?sort=held_asc");
    await user.click(await screen.findByRole("button", { name: "詳細条件" }));
    await selectOption(user, screen.getByLabelText("確定試合数"), "3");
    await waitFor(() =>
      expect(router.state.location.search).toBe("?minMatchCount=3&sort=held_asc"),
    );
    expect(await screen.findByText("条件に合う開催はありません")).toBeInTheDocument();
    expect(screen.queryByText("開催履歴はまだありません")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "開催を作成" })).toBeInTheDocument();

    await user.click(within(listRegion()).getByRole("button", { name: "条件をすべて解除" }));
    await waitFor(() => expect(router.state.location.search).toBe("?sort=held_asc"));
    // The previous results remain visible with navigation disabled during the switch.
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /の開催詳細$/u })).toHaveAttribute(
        "href",
        "/held-events/held-1",
      ),
    );
  });

  describe("on a narrow screen", () => {
    beforeEach(() => {
      installMatchMediaController(false);
    });
    it("clears an invalid metric draft and resumes searching without the condition", async () => {
      const router = renderPage("/held-events?metric=rank1_count&metricValue=2");

      await user.click(await screen.findByRole("button", { name: "検索条件（1）" }));
      const dialog = await screen.findByRole("dialog", { name: "検索条件" });
      const value = within(dialog).getByLabelText("値");
      await user.clear(value);
      await user.type(value, "1.5");
      const submit = within(dialog).getByRole("button", { name: "この条件で検索" });
      expect(submit).toBeDisabled();
      const clear = within(dialog).getByRole("button", { name: "条件をすべて解除" });
      expect(clear).toBeEnabled();

      await user.click(clear);
      expect(value).toHaveValue("");
      expect(submit).toBeEnabled();
      await user.click(submit);

      await waitFor(() => expect(router.state.location.search).toBe(""));
      expect(screen.queryByRole("list", { name: "適用中の条件" })).not.toBeInTheDocument();
    });

    it("edits every condition in the sheet and searches only when applied", async () => {
      const requests: URLSearchParams[] = [];
      const appliedSearch = createDeferred();
      server.use(
        http.get("/api/held-events", async ({ request }) => {
          const params = new URL(request.url).searchParams;
          requests.push(params);
          const applied = params.get("metric") === "rank1_count";
          if (applied) await appliedSearch.promise;
          return HttpResponse.json(
            listResponse([
              makeHeldEventListItem({
                averageRanks: [1, 2, 3, 4],
                heldAt: applied ? "2026-02-01T10:00:00.000Z" : "2026-01-01T10:00:00.000Z",
                id: applied ? "held-applied" : "held-initial",
                matchCount: 2,
              }),
            ]),
          );
        }),
      );
      const router = renderPage("/held-events?minMatchCount=2");

      const firstLink = await screen.findByRole("link", { name: /の開催詳細$/u });
      expect(firstLink).toHaveAttribute("href", "/held-events/held-initial");
      expect(screen.queryByRole("table")).not.toBeInTheDocument();
      expect(
        within(screen.getByRole("list", { name: "開催の一覧" })).getByRole("list", {
          name: "開催平均順位",
        }),
      ).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "検索条件（1）" }));
      const dialog = await screen.findByRole("dialog", { name: "検索条件" });
      expect(within(dialog).getByLabelText("確定試合数")).toHaveTextContent("2試合以上");

      await selectOption(user, within(dialog).getByLabelText("指標"), "rank1_count");
      const value = within(dialog).getByLabelText("値");
      await user.type(value, "1.5");
      expect(within(dialog).getByRole("button", { name: "この条件で検索" })).toBeDisabled();
      await user.clear(value);
      await user.type(value, "2");
      const requestsBeforeApply = requests.length;
      expect(router.state.location.search).toBe("?minMatchCount=2");

      await user.click(within(dialog).getByRole("button", { name: "この条件で検索" }));

      await waitFor(() =>
        expect(router.state.location.search).toBe(
          "?minMatchCount=2&metric=rank1_count&metricValue=2",
        ),
      );
      expect(requests.slice(0, requestsBeforeApply).every((params) => !params.has("metric"))).toBe(
        true,
      );
      // Retained rows of the previous search stay visible but cannot be acted on.
      await waitFor(() =>
        expect(screen.getByRole("link", { name: /の開催詳細$/u })).toHaveAttribute(
          "aria-disabled",
          "true",
        ),
      );
      appliedSearch.resolve();
      await waitFor(() =>
        expect(screen.getByRole("link", { name: /の開催詳細$/u })).toHaveAttribute(
          "href",
          "/held-events/held-applied",
        ),
      );
      expect(screen.getByRole("button", { name: "検索条件（2）" })).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "誰か の1位の回数 2回以上 を解除" }),
      ).toBeInTheDocument();
    });
  });
});
