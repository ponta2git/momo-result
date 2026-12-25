import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { describe, expect, it } from "vitest";

import { ExportPage } from "@/features/exports/ExportPage";
import type { ProblemDetails } from "@/shared/api/problemDetails";
import { heldEventKeys, matchKeys } from "@/shared/api/queryKeys";
import { setDevUser } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { installAnchorClickMock } from "@/test/doubles/dom";
import {
  makeHeldEventListItem,
  makeHeldEventListPage,
  makeHeldEventResponse,
  makeMatchIdentity,
  makeMatchListPage,
} from "@/test/factories";
import { mswState } from "@/test/msw/fixtures";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";

setupMsw();

const notFoundProblem = {
  type: "about:blank",
  title: "Not Found",
  status: 404,
  detail: "The selected resource does not exist.",
  code: "NOT_FOUND",
} satisfies ProblemDetails;

const downloadPath = "/api/exports/matches";
const missing = () => HttpResponse.json(notFoundProblem, { status: 404 });
const unavailable = () => HttpResponse.json({ detail: "unavailable" }, { status: 503 });

function renderPage(history: string | string[] = "/exports") {
  setDevUser();
  const user = userEvent.setup();
  const anchorClick = installAnchorClickMock();
  const queryClient = createTestQueryClient();
  const downloads: Array<Record<string, string>> = [];
  server.use(
    http.get(downloadPath, ({ request }) => {
      downloads.push(Object.fromEntries(new URL(request.url).searchParams));
    }),
  );
  const { router } = renderWithRouter(queryClient, history, [
    { path: "/exports", element: <ExportPage /> },
    { path: "/matches", element: <p>matches</p> },
  ]);
  const conditions = () => Object.fromEntries(new URLSearchParams(router.state.location.search));
  return { user, anchorClick, queryClient, router, downloads, conditions };
}

function confirmedMatch() {
  const match = mswState.matchList.find((item) => item.kind === "match");
  if (!match) throw new Error("Expected a confirmed match in the directory");
  return match;
}

describe("ExportPage downloads", () => {
  it("downloads all confirmed matches once as CSV and locks the conditions while pending", async () => {
    const gate = createDeferred();
    server.use(
      http.get(downloadPath, async () => {
        await gate.promise;
      }),
    );
    const { user, anchorClick, downloads, conditions } = renderPage();
    const initial = conditions();
    expect(screen.getByText(/確定済みのみ.*1プレーヤー1行.*万円/u)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "全試合をCSVでダウンロード" }));

    const pending = screen.getByRole("button", { name: "作成中…" });
    expect(pending).toBeDisabled();
    for (const [current, other] of [
      ["CSV", "TSV"],
      ["全試合", "シーズン"],
    ] as const) {
      const active = screen.getByRole("tab", { name: current, selected: true });
      expect(active).toHaveAttribute("aria-disabled", "true");
      await user.click(screen.getByRole("tab", { name: other }));
      await user.keyboard("{Enter}{ArrowRight}");
      expect(active).toHaveAttribute("aria-selected", "true");
    }
    expect(conditions()).toEqual(initial);
    await user.click(pending);
    expect(anchorClick.click).not.toHaveBeenCalled();

    gate.resolve();
    expect(await screen.findByText("ダウンロードを開始しました")).toBeInTheDocument();
    expect(downloads).toEqual([{ format: "csv" }]);
    expect(screen.getByText("momo-results-all.csv")).toBeInTheDocument();
    expect(anchorClick.clickedAnchors.map((link) => link.download)).toEqual([
      "momo-results-all.csv",
    ]);
  });

  it.each([
    {
      status: 422,
      response: () =>
        HttpResponse.json(
          {
            type: "about:blank",
            status: 422,
            code: "VALIDATION_FAILED",
            title: "Raw title",
            detail: "Raw detail",
          } satisfies ProblemDetails,
          { status: 422 },
        ),
      title: "出力条件を確認してください",
      detail: /条件を確認して.*もう一度/u,
    },
    {
      status: 408,
      response: () => new HttpResponse("Raw detail", { status: 408 }),
      title: "出力が完了しませんでした",
      detail: /時間がかかっています/u,
    },
  ])(
    "allows a retry after HTTP $status without starting a failed download",
    async ({ response, title, detail }) => {
      server.use(http.get(downloadPath, response, { once: true }));
      const { user, downloads, anchorClick } = renderPage();
      await user.click(screen.getByRole("button", { name: "全試合をCSVでダウンロード" }));

      expect(await screen.findByText(title)).toBeInTheDocument();
      expect(screen.getByText(detail)).toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(/Raw title|Raw detail/u);
      expect(screen.queryByRole("button", { name: "作成中…" })).not.toBeInTheDocument();
      expect(anchorClick.click).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: "もう一度試す" }));
      expect(await screen.findByText("ダウンロードを開始しました")).toBeInTheDocument();
      expect(downloads).toEqual([{ format: "csv" }, { format: "csv" }]);
      expect(anchorClick.click).toHaveBeenCalledOnce();
      expect(screen.queryByText(title)).not.toBeInTheDocument();
    },
  );

  it.each(["success", "failure"])(
    "does not show an earlier %s under conditions restored from browser history",
    async (outcome) => {
      if (outcome === "failure") server.use(http.get(downloadPath, unavailable));
      const { router, user } = renderPage(["/exports?format=tsv", "/exports?format=csv"]);
      await user.click(screen.getByRole("button", { name: "全試合をCSVでダウンロード" }));
      await screen.findByText(
        outcome === "success" ? "ダウンロードを開始しました" : "ダウンロードに失敗しました",
      );

      await act(async () => router.navigate(-1));
      expect(
        await screen.findByRole("button", { name: "全試合をTSVでダウンロード" }),
      ).toBeEnabled();
      expect(screen.queryByText("ダウンロードを開始しました")).not.toBeInTheDocument();
      expect(screen.queryByText("ダウンロードに失敗しました")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "もう一度試す" })).not.toBeInTheDocument();
    },
  );

  it.each([
    { destination: "/exports?format=tsv", action: "全試合をTSVでダウンロード" },
    { destination: "/exports?matchId=match-1&format=csv", action: "この試合をCSVでダウンロード" },
    { destination: "/matches", action: undefined },
  ])(
    "cancels a pending export when history moves to $destination",
    async ({ destination, action }) => {
      const gate = createDeferred();
      let exportSignal: AbortSignal | undefined;
      server.use(
        http.get(
          downloadPath,
          async ({ request }) => {
            exportSignal = request.signal;
            await gate.promise;
          },
          { once: true },
        ),
      );
      const { router, user, anchorClick, queryClient, downloads } = renderPage([
        destination,
        "/exports?format=csv",
      ]);
      await user.click(screen.getByRole("button", { name: "全試合をCSVでダウンロード" }));
      await waitFor(() => expect(exportSignal).toBeDefined());
      expect(screen.getByRole("button", { name: "作成中…" })).toBeDisabled();

      await act(async () => router.navigate(-1));
      await waitFor(() => expect(exportSignal?.aborted).toBe(true));
      await act(async () => gate.resolve());
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(anchorClick.click).not.toHaveBeenCalled();
      expect(screen.queryByText("ダウンロードを開始しました")).not.toBeInTheDocument();
      expect(screen.queryByText("ダウンロードに失敗しました")).not.toBeInTheDocument();
      expect(downloads).toEqual([{ format: "csv" }]);
      if (action) {
        expect(await screen.findByRole("button", { name: action })).toBeEnabled();
        await user.click(screen.getByRole("button", { name: action }));
        await screen.findByText("ダウンロードを開始しました");
        expect(anchorClick.click).toHaveBeenCalledOnce();
        expect(downloads).toEqual([
          { format: "csv" },
          Object.fromEntries(new URLSearchParams(destination.split("?")[1])),
        ]);
      } else {
        expect(router.state.location.pathname).toBe("/matches");
      }
    },
  );
});

describe("ExportPage conditions", () => {
  it("loads season candidates only on activation and recovers from an empty selection", async () => {
    let requests = 0;
    server.use(
      http.get("/api/season-masters", () => {
        requests += 1;
        return HttpResponse.json({ items: [] });
      }),
    );
    const { user, conditions } = renderPage();
    await user.click(screen.getByRole("tab", { name: "CSV" }));
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tabpanel", { name: "TSV" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "全試合をTSVでダウンロード" })).toBeEnabled();

    await user.click(screen.getByRole("tab", { name: "全試合" }));
    await user.keyboard("{ArrowRight}");
    const season = screen.getByRole("tab", { name: "シーズン", selected: false });
    expect(season).toHaveFocus();
    expect(conditions()).toEqual({ format: "tsv" });
    expect(requests).toBe(0);

    await user.keyboard("{Enter}");
    expect(await screen.findByText("シーズン候補がありません")).toBeInTheDocument();
    expect(requests).toBe(1);
    expect(season).toHaveAttribute("aria-selected", "true");
    expect(conditions()).toEqual({ format: "tsv", seasonMasterId: "" });
    expect(screen.queryByRole("button", { name: /ダウンロード/u })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "全試合へ切り替え" }));
    expect(conditions()).toEqual({ format: "tsv" });
    expect(screen.getByRole("button", { name: "全試合をTSVでダウンロード" })).toBeEnabled();
  });

  it("retries the season directory and downloads only the selected season", async () => {
    server.use(http.get("/api/season-masters", unavailable, { once: true }));
    const { user, downloads } = renderPage("/exports?seasonMasterId=season_current");
    expect(await screen.findByText("候補を読み込めませんでした。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "再読み込み" }));

    expect(await screen.findByRole("combobox", { name: "シーズン" })).toHaveTextContent(
      "今シーズン",
    );
    await user.click(screen.getByRole("button", { name: "このシーズンをCSVでダウンロード" }));
    await screen.findByText("ダウンロードを開始しました");
    expect(downloads).toEqual([{ format: "csv", seasonMasterId: "season_current" }]);
  });

  it("resets conflicting conditions before permitting a download", async () => {
    const { user, conditions } = renderPage(
      "/exports?format=invalid&seasonMasterId=season-1&matchId=match-1",
    );
    expect(screen.getByText("出力条件を確認")).toBeInTheDocument();
    expect(screen.getByText(/csv.*tsv.*出力範囲は1つ/u)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /ダウンロード/u })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "初期条件へ戻す" }));
    expect(screen.queryByText("出力条件を確認")).not.toBeInTheDocument();
    expect(conditions()).toEqual({ format: "csv" });
    expect(screen.getByRole("button", { name: "全試合をCSVでダウンロード" })).toBeEnabled();
  });

  it("retains the linked match and fragment when switching to TSV and excludes drafts from the picker", async () => {
    const lists: Array<Record<string, string>> = [];
    delete confirmedMatch().playedAt;
    server.use(
      http.get("/api/matches", ({ request }) => {
        lists.push(Object.fromEntries(new URL(request.url).searchParams));
        // Even a mixed server response must never make a draft selectable.
        return HttpResponse.json(makeMatchListPage(mswState.matchList, 1, 20));
      }),
      http.get(
        downloadPath,
        () =>
          new HttpResponse("tsv", {
            headers: {
              "Content-Disposition": 'attachment; filename="momo-results-match-match-1.tsv"',
              "Content-Type": "text/tab-separated-values; charset=utf-8",
            },
          }),
      ),
    );
    const { router, user, anchorClick, conditions, downloads } = renderPage(
      "/exports?matchId=match-1#export-options",
    );
    expect(screen.getByRole("tabpanel", { name: "試合" })).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "試合を変更" }));
    expect(screen.getByRole("radio", { checked: true })).toHaveAccessibleName(
      /開催日時未設定.*第1試合/u,
    );
    expect(screen.getAllByRole("radio")).toHaveLength(1);
    expect(lists).toEqual([
      { status: "confirmed", kind: "match", pageSize: "20", sort: "held_desc" },
    ]);

    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("tab", { name: "TSV" }));
    expect(router.state.location.hash).toBe("#export-options");
    expect(conditions()).toEqual({ format: "tsv", matchId: "match-1" });
    await user.click(screen.getByRole("button", { name: "この試合をTSVでダウンロード" }));
    await screen.findByText("ダウンロードを開始しました");
    expect(downloads).toEqual([{ format: "tsv", matchId: "match-1" }]);
    expect(anchorClick.clickedAnchors[0]?.download).toBe("momo-results-match-match-1.tsv");
  });
});

describe("ExportPage candidates", () => {
  it("announces initial candidate loading before showing an empty directory", async () => {
    const gate = createDeferred();
    server.use(
      http.get("/api/held-events", async () => {
        await gate.promise;
        return HttpResponse.json(makeHeldEventListPage([], 1, 20));
      }),
    );
    renderPage("/exports?heldEventId=");

    expect(screen.getByRole("status", { name: "開催候補を読み込み中" })).toHaveTextContent(
      "候補を読み込んでいます。",
    );
    expect(screen.queryByText("開催候補がありません")).not.toBeInTheDocument();
    await act(async () => gate.resolve());
    expect(await screen.findByText("開催候補がありません")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "開催候補を読み込み中" })).not.toBeInTheDocument();
  });

  it("keeps the selected event available until a different event is picked on page two", async () => {
    const requestedPages: number[] = [];
    const detailGate = createDeferred();
    const pageGate = createDeferred();
    let detailRequested = false;
    const events = Array.from({ length: 21 }, (_, index) =>
      makeHeldEventListItem({
        heldAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
        id: `held-${index + 1}`,
        matchCount: index + 1,
      }),
    );
    server.use(
      http.get("/api/held-events", async ({ request }) => {
        const params = new URL(request.url).searchParams;
        const page = Number(params.get("page"));
        requestedPages.push(page);
        if (page === 2) await pageGate.promise;
        return HttpResponse.json(
          makeHeldEventListPage(events, page, Number(params.get("pageSize"))),
        );
      }),
      http.get("/api/held-events/held-1/summary", async () => {
        detailRequested = true;
        await detailGate.promise;
        return HttpResponse.json(makeHeldEventResponse({ matchCount: 1 }));
      }),
    );
    const { user, downloads, conditions } = renderPage("/exports?heldEventId=held-1&format=csv");

    await user.click(await screen.findByRole("button", { name: "開催を変更" }));
    expect(screen.getByRole("dialog", { name: "開催を選択" })).toBeInTheDocument();
    expect(screen.getByText("1〜20件／全21件")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "次のページへ" }));
    expect(await screen.findByRole("status")).toHaveTextContent("更新中");
    expect(screen.getByText("1〜20件／全21件")).toBeInTheDocument();
    expect(
      screen.getByRole("navigation", { name: "開催候補のページネーション" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ダイアログを閉じる" })).toBeEnabled();
    expect(screen.queryByText("出力対象を確認しています。")).not.toBeInTheDocument();
    pageGate.resolve();

    const lastEvent = await screen.findByRole("radio", { name: /^2026-01-21 \d{2}:\d{2}$/u });
    expect(lastEvent).toHaveAccessibleDescription("21試合");
    expect(requestedPages).toEqual([1, 2]);
    expect(screen.getByText("21〜21件／全21件")).toBeInTheDocument();
    await waitFor(() => expect(detailRequested).toBe(true));
    expect(conditions()).toEqual({ format: "csv", heldEventId: "held-1" });
    expect(lastEvent).not.toBeChecked();
    expect(screen.getByText(/(?:^|\D)1試合をCSVで書き出します。/u)).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "この開催をCSVでダウンロード",
        hidden: true,
      }),
    ).toBeEnabled();
    expect(lastEvent).toBeEnabled();

    await user.click(lastEvent);
    expect(screen.queryByRole("dialog", { name: "開催を選択" })).not.toBeInTheDocument();
    expect(screen.getByText(/21試合をCSVで書き出します。/u)).toBeInTheDocument();
    detailGate.resolve();
    await user.click(screen.getByRole("button", { name: "この開催をCSVでダウンロード" }));
    await screen.findByText("ダウンロードを開始しました");
    expect(downloads).toEqual([{ format: "csv", heldEventId: "held-21" }]);
  });

  it("resolves a TSV deep link before paging to the selected match using the server cursor", async () => {
    const requestedCursors: Array<string | null> = [];
    const pageGate = createDeferred();
    const match = confirmedMatch();
    mswState.matchList = Array.from({ length: 21 }, (_, index) => ({
      ...match,
      id: `match-${index + 1}`,
      matchId: `match-${index + 1}`,
      matchNoInEvent: index + 1,
      gameTitleId: "missing-title",
      seasonMasterId: "missing-season",
    }));
    server.use(
      http.get("/api/matches", async ({ request }) => {
        const cursor = new URL(request.url).searchParams.get("cursor");
        requestedCursors.push(cursor);
        if (cursor) await pageGate.promise;
      }),
      http.get("/api/matches/match-21/identity", () =>
        HttpResponse.json(
          makeMatchIdentity({
            matchId: "match-21",
            matchNoInEvent: 21,
          }),
        ),
      ),
    );
    const { user } = renderPage("/exports?matchId=match-21&format=tsv");

    expect(await screen.findByText(/第21試合.*TSVで書き出します。/u)).toBeInTheDocument();
    expect(screen.queryByText("指定された対象: match-21")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "試合を変更" }));
    await user.click(screen.getByRole("button", { name: "次のページへ" }));
    expect(await screen.findByRole("status")).toHaveTextContent("更新中");
    expect(screen.getByText("1〜20件／全21件")).toBeInTheDocument();
    expect(
      screen.getByRole("navigation", { name: "試合候補のページネーション" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ダイアログを閉じる" })).toBeEnabled();
    expect(screen.queryByText("出力対象を確認しています。")).not.toBeInTheDocument();
    pageGate.resolve();

    const selectedMatch = await screen.findByRole("radio", {
      name: /^2026-01-01 \d{2}:\d{2}・第21試合$/u,
    });
    expect(selectedMatch).toBeChecked();
    expect(selectedMatch).toHaveAccessibleDescription("作品名未取得・シーズン名未取得");
    expect(requestedCursors).toEqual([null, "mock-cursor-2"]);
  });

  it.each([
    { gameTitleId: "opaque-title", expected: /作品名未取得・シーズン名未取得.*CSV/u },
    { gameTitleId: "gt_momotetsu_2", expected: /桃太郎電鉄2・シーズン名未取得.*CSV/u },
  ])(
    "uses projected names or a fallback without loading masters ($gameTitleId)",
    async ({ gameTitleId, expected }) => {
      const masterRequests: string[] = [];
      mswState.matchList = [{ ...confirmedMatch(), gameTitleId, seasonMasterId: "opaque-season" }];
      server.use(
        http.get(/\/api\/(game-titles|season-masters)\b/u, ({ request }) => {
          masterRequests.push(new URL(request.url).pathname);
        }),
      );
      const { queryClient } = renderPage("/exports?matchId=match-1");

      expect(await screen.findByText(expected)).toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(gameTitleId);
      expect(document.body).not.toHaveTextContent("opaque-season");
      expect(screen.getByRole("button", { name: "この試合をCSVでダウンロード" })).toBeEnabled();
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(masterRequests).toEqual([]);
    },
  );

  it("keeps the selected download usable during a directory refresh, failure and retry", async () => {
    const gate = createDeferred();
    const { user, downloads, queryClient } = renderPage("/exports?matchId=match-1");
    const change = await screen.findByRole("button", { name: "試合を変更" });
    const download = screen.getByRole("button", { name: "この試合をCSVでダウンロード" });
    server.use(
      http.get(
        "/api/matches",
        async () => {
          await gate.promise;
          return unavailable();
        },
        { once: true },
      ),
    );
    const refresh = queryClient.invalidateQueries({
      queryKey: matchKeys.exports({ kind: "match", status: "confirmed" }),
    });
    await waitFor(() => expect(change).toBeDisabled());
    await user.click(download);
    await screen.findByText("ダウンロードを開始しました");
    expect(downloads).toEqual([{ format: "csv", matchId: "match-1" }]);

    await act(async () => {
      gate.resolve();
      await refresh;
    });
    const warning = "出力候補を更新できませんでした";
    expect(await screen.findByText(warning)).toBeInTheDocument();
    expect(screen.getByText(/第1試合.*CSVで書き出します。/u)).toBeInTheDocument();
    expect(change).toBeEnabled();
    expect(download).toBeEnabled();
    mswState.matchList = [{ ...confirmedMatch(), matchNoInEvent: 8 }];
    await user.click(screen.getByRole("button", { name: "出力候補を再取得" }));
    expect(await screen.findByText(/第8試合.*CSVで書き出します。/u)).toBeInTheDocument();
    expect(screen.queryByText(warning)).not.toBeInTheDocument();
    expect(change).toBeEnabled();
  });

  it("retries a transient selected-match lookup failure in place", async () => {
    const path = "/api/matches/match-retry/identity";
    server.use(
      http.get(path, unavailable, { once: true }),
      http.get(path, () =>
        HttpResponse.json(makeMatchIdentity({ matchId: "match-retry", matchNoInEvent: 7 })),
      ),
    );
    const { user, downloads } = renderPage("/exports?matchId=match-retry");
    expect(await screen.findByText("指定された試合を確認できませんでした")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /ダウンロード/u })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "指定対象を再確認" }));

    expect(await screen.findByText(/第7試合.*CSVで書き出します。/u)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "この試合をCSVでダウンロード" }));
    await screen.findByText("ダウンロードを開始しました");
    expect(downloads).toEqual([{ format: "csv", matchId: "match-retry" }]);
  });

  it("does not replace a just-confirmed missing target with a retry notice", async () => {
    const gate = createDeferred();
    const { queryClient } = renderPage("/exports?matchId=off-page");
    expect(
      await screen.findByRole("button", { name: "この試合をCSVでダウンロード" }),
    ).toBeEnabled();
    let requested = false;
    server.use(
      http.get("/api/matches/off-page/identity", async () => {
        requested = true;
        await gate.promise;
        return unavailable();
      }),
    );
    const queryKey = matchKeys.identityRead("off-page");
    // Absence and revalidation can reach React in a single render.
    let refresh: Promise<void> | undefined;
    act(() => {
      queryClient.setQueryData(queryKey, { kind: "notFound" });
      refresh = queryClient.invalidateQueries({ queryKey });
    });
    await waitFor(() => expect(requested).toBe(true));
    expect(await screen.findByText("指定された試合が見つかりません")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /ダウンロード/u })).not.toBeInTheDocument();
    await act(async () => {
      gate.resolve();
      await refresh;
    });
  });
});

const targetId = "opaque-target";
describe.each([
  {
    label: "開催",
    key: "heldEventId",
    replacement: "held-1",
    listPath: "/api/held-events",
    detailPath: `/api/held-events/${targetId}/summary`,
    listKey: heldEventKeys.listRoot(),
    detailKey: heldEventKeys.resource(targetId),
    detail: makeHeldEventResponse({ id: targetId, matchCount: 4 }),
    summary: /4試合をCSVで書き出します。/u,
  },
  {
    label: "試合",
    key: "matchId",
    replacement: "match-1",
    listPath: "/api/matches",
    detailPath: `/api/matches/${targetId}/identity`,
    listKey: matchKeys.collections(),
    detailKey: matchKeys.resource(targetId),
    detail: makeMatchIdentity({ matchId: targetId, matchNoInEvent: 7 }),
    summary: /第7試合.*CSVで書き出します。/u,
  },
])(
  "ExportPage deep link by $key",
  ({ label, key, replacement, listPath, detailPath, listKey, detailKey, detail, summary }) => {
    const path = `/exports?${key}=${targetId}`;
    const downloadName = `この${label}をCSVでダウンロード`;
    const missingTitle = `指定された${label}が見つかりません`;

    it("replaces an absent target in both the URL and the actual download", async () => {
      server.use(http.get(detailPath, missing));
      const { user, downloads, conditions } = renderPage(path);

      expect(await screen.findByText(missingTitle)).toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(targetId);
      expect(screen.queryByRole("button", { name: downloadName })).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: `${label}を選び直す` }));
      await user.click(await screen.findByRole("radio", { name: /^2026-01-01/u }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.queryByText(missingTitle)).not.toBeInTheDocument();
      const expected = { format: "csv", [key]: replacement };
      expect(conditions()).toEqual(expected);
      await user.click(await screen.findByRole("button", { name: downloadName }));
      await screen.findByText("ダウンロードを開始しました");
      expect(downloads).toEqual([expected]);
    });

    it("allows the resolved download while the directory is unavailable and retrying", async () => {
      const gate = createDeferred();
      server.use(
        http.get(listPath, unavailable, { once: true }),
        http.get(listPath, async () => {
          await gate.promise;
        }),
        http.get(detailPath, () => HttpResponse.json(detail)),
      );
      const { user, downloads } = renderPage(path);
      expect(await screen.findByText(summary)).toBeInTheDocument();
      const warning = "出力候補を読み込めませんでした";
      expect(await screen.findByText(warning)).toBeInTheDocument();
      expect(screen.getByText(/このままダウンロードできます/u)).toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(targetId);
      expect(screen.getByRole("button", { name: downloadName })).toBeEnabled();

      await user.click(screen.getByRole("button", { name: "出力候補を再取得" }));
      expect(await screen.findByRole("button", { name: "再取得中" })).toBeDisabled();
      expect(screen.getByText(warning)).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: downloadName }));
      await screen.findByText("ダウンロードを開始しました");
      expect(downloads).toEqual([{ format: "csv", [key]: targetId }]);

      gate.resolve();
      expect(await screen.findByRole("button", { name: `${label}を変更` })).toBeEnabled();
      expect(screen.queryByText(warning)).not.toBeInTheDocument();
      expect(screen.getByText(summary)).toBeInTheDocument();
    });

    it("keeps a 404 authoritative through a stale list and failed revalidation until recovery", async () => {
      const gate = createDeferred();
      const { queryClient } = renderPage(path);
      const refresh = () => queryClient.invalidateQueries({ queryKey: detailKey });
      const expectMissing = async () => {
        expect(await screen.findByText(missingTitle)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: downloadName })).not.toBeInTheDocument();
      };
      expect(await screen.findByRole("button", { name: downloadName })).toBeEnabled();
      server.use(http.get(detailPath, missing, { once: true }));
      await act(refresh);
      await expectMissing();

      const stalePage =
        key === "matchId"
          ? makeMatchListPage([{ ...confirmedMatch(), id: targetId, matchId: targetId }], 1, 20)
          : makeHeldEventListPage([makeHeldEventListItem({ id: targetId })], 1, 20);
      let staleRequested = false;
      server.use(
        http.get(listPath, () => {
          staleRequested = true;
          return HttpResponse.json(stalePage);
        }),
      );
      await act(async () => queryClient.invalidateQueries({ queryKey: listKey }));
      expect(staleRequested).toBe(true);
      await expectMissing();

      let requested = false;
      server.use(
        http.get(
          detailPath,
          async () => {
            requested = true;
            await gate.promise;
            return unavailable();
          },
          { once: true },
        ),
      );
      const pending = refresh();
      await waitFor(() => expect(requested).toBe(true));
      await expectMissing();
      await act(async () => {
        gate.resolve();
        await pending;
      });
      await expectMissing();
      await act(refresh);
      expect(await screen.findByRole("button", { name: downloadName })).toBeEnabled();
    });
  },
);
