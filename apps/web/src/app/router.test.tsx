import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  loadExportPage,
  loadMatchDetailPage,
  loadMatchesListPage,
  loadSeriesComparisonPage,
} from "@/app/routeModules";
import { matchKeys } from "@/shared/api/queryKeys";
import { latestHeldEventQueryOptions } from "@/shared/api/queryOptions";
import { decodeSeriesAnalysisArtifact } from "@/shared/api/seriesAnalysisArtifactDecoder";
import { authMeQueryKey } from "@/shared/auth/authQueries";
import { setDevUser } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import {
  makeFourPlayerResults,
  makeHeldEventDetailResponse,
  makeMatchDetail,
} from "@/test/factories";
import { setupMsw } from "@/test/msw/lifecycle";
import { makeSeriesAnalysisReview } from "@/test/msw/seriesAnalysisFixtures";
import { server } from "@/test/msw/server";
import { renderApp } from "@/test/renderApp";
import { selectOption } from "@/test/selectOption";

setupMsw();

async function editNote(user: ReturnType<typeof userEvent.setup>) {
  server.use(
    http.get("/api/matches/match-1", () =>
      HttpResponse.json(
        makeMatchDetail({
          note: { body: "保存済みのメモ", version: "1" },
          players: makeFourPlayerResults(),
        }),
      ),
    ),
  );
  const app = renderApp("/matches/match-1");
  await user.click(await screen.findByRole("button", { name: "編集" }));
  const input = screen.getByRole("textbox", { name: "試合メモ" });
  await user.clear(input);
  await user.type(input, "前のアカウントの未保存メモ");
  return { ...app, input };
}

describe("app routing", () => {
  // Compile the real route modules and lazy validators before interaction waits start.
  // React.lazy, route guards, HTTP requests, and response validation still run normally.
  beforeAll(async () => {
    await Promise.all([
      loadExportPage(),
      loadMatchDetailPage(),
      loadMatchesListPage(),
      loadSeriesComparisonPage(),
      decodeSeriesAnalysisArtifact("reviewV3", makeSeriesAnalysisReview()),
    ]);
  });

  it.each([false, true])(
    "keeps unknown URLs recoverable (authenticated: %s)",
    async (authenticated) => {
      if (authenticated) setDevUser();
      const { router } = renderApp("/unknown-page?source=bookmark#section");
      expect(await screen.findByRole("heading", { name: "ページが見つかりません" })).toBeVisible();
      const destination = authenticated ? "試合一覧へ戻る" : "ログイン画面へ";
      expect(await screen.findByRole("link", { name: destination })).toHaveAttribute(
        "href",
        authenticated ? "/matches" : "/login",
      );
      expect(router.state.location.pathname).toBe("/unknown-page");
      expect(router.state.location.search).toBe("?source=bookmark");
      expect(router.state.location.hash).toBe("#section");
      expect(document.title).toBe("ページが見つかりません | 桃鉄戦績台帳");
    },
  );

  it.each([
    { entry: "/login?next=%2Fexports", destination: "/exports", role: "region", name: "出力条件" },
    {
      entry: "/held-events/held-1",
      destination: "/held-events/held-1",
      role: "heading",
      name: "第1試合を記録",
    },
  ])(
    "keeps $entry available for retry after a failed session check",
    async ({ entry, destination, role, name }) => {
      const user = userEvent.setup();
      setDevUser();
      server.use(
        http.get(
          "/api/auth/me",
          () =>
            HttpResponse.json(
              {
                title: "Temporary failure",
                detail: "auth temporarily unavailable",
                status: 503,
                type: "about:blank",
                code: "TEMPORARILY_UNAVAILABLE",
              },
              { status: 503 },
            ),
          { once: true },
        ),
      );
      const { router } = renderApp(entry);
      const heading = await screen.findByRole("heading", { name: "ログイン状態を確認できません" });
      expect(heading).toBeVisible();
      expect(router.state.location.pathname).toBe(entry.split("?")[0]);
      expect(screen.queryByRole("region", { name: "ログイン" })).not.toBeInTheDocument();
      expect(
        screen.queryByText(/Temporary failure|auth temporarily unavailable/u),
      ).not.toBeInTheDocument();
      if (entry.startsWith("/held-events/")) {
        expect(screen.getByRole("heading", { level: 1 })).toBe(heading);
        expect(screen.getByRole("link", { name: "開催" })).toHaveAttribute("href", "/held-events");
      }
      await user.click(screen.getByRole("button", { name: "再試行" }));
      expect(await screen.findByRole(role, { name })).toBeVisible();
      expect(router.state.location.pathname).toBe(destination);
      expect(screen.queryByRole("button", { name: "再試行" })).not.toBeInTheDocument();
    },
  );

  it("opens comparison through the protected lazy route from global navigation", async () => {
    const user = userEvent.setup();
    setDevUser();
    const { router } = renderApp("/matches");
    expect(await screen.findByRole("region", { name: "試合一覧" })).toBeVisible();
    await user.click(screen.getByRole("link", { name: "戦績比較" }));
    expect(await screen.findByText("先着の見込みが変わるときにカードを切る")).toBeVisible();
    expect(router.state.location.pathname).toBe("/analytics/series");
  });

  it.each(["/", "/login"])(
    "opens the newest held event at %s when authenticated",
    async (entry) => {
      setDevUser();
      const { router } = renderApp(entry);

      expect(
        await screen.findByRole("heading", { name: "第1試合を記録" }, { timeout: 3_000 }),
      ).toBeVisible();
      expect(router.state.location.pathname).toBe("/held-events/held-1");
      expect(screen.getByRole("button", { name: "ログアウト" })).toBeInTheDocument();
      // The entry is replaced, so going back does not return to a page that only redirects.
      expect(router.state.historyAction).toBe("REPLACE");
    },
  );

  it("waits for its own read of the newest held event before using a cached identity", async () => {
    setDevUser();
    const read = createDeferred();
    server.use(
      http.get("/api/held-events/lookup/latest", async () => {
        await read.promise;
        return HttpResponse.json({ latestHeldEventId: "held-tonight", publicId: "24" });
      }),
      http.get("/api/public/held-events/24", () =>
        HttpResponse.json(makeHeldEventDetailResponse({ id: "held-tonight", publicId: "24" })),
      ),
    );
    const { queryClient, router } = renderApp("/");
    queryClient.setQueryData(latestHeldEventQueryOptions().queryKey, {
      latestHeldEventId: "held-last-week",
    });
    expect(await screen.findByLabelText("開催詳細を読み込み中")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
    read.resolve();
    await waitFor(() => expect(router.state.location.pathname).toBe("/e/24"));
  });

  it("opens the held-event history at / before any held event exists", async () => {
    setDevUser();
    server.use(
      http.get("/api/held-events/lookup/latest", () => HttpResponse.json({})),
      http.get("/api/held-events", () =>
        HttpResponse.json({
          items: [],
          pagination: {
            hasNextPage: false,
            hasPreviousPage: false,
            page: 1,
            pageSize: 1,
            totalItems: 0,
            totalPages: 0,
          },
          totalMatchCount: 0,
        }),
      ),
    );
    const { router } = renderApp("/");

    await waitFor(() => expect(router.state.location.pathname).toBe("/held-events"));
    expect(
      await screen.findByRole("button", { name: "最初の開催を作成" }, { timeout: 3_000 }),
    ).toBeVisible();
  });

  it("keeps / recoverable when the newest held event cannot be read", async () => {
    const user = userEvent.setup();
    setDevUser();
    let attempts = 0;
    server.use(
      http.get("/api/held-events/lookup/latest", () => {
        attempts += 1;
        return attempts === 1
          ? HttpResponse.json({ detail: "temporarily unavailable" }, { status: 503 })
          : HttpResponse.json({ latestHeldEventId: "held-1" });
      }),
    );
    const { queryClient, router } = renderApp("/");
    queryClient.setQueryData(latestHeldEventQueryOptions().queryKey, {
      latestHeldEventId: "held-last-week",
    });

    expect(
      await screen.findByRole("heading", { name: "最新の開催を確認できませんでした" }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "開催履歴へ" })).toHaveAttribute(
      "href",
      "/held-events",
    );
    await user.click(screen.getByRole("button", { name: "再読み込み" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/held-events/held-1"));
  });

  it("retains input for the same account but discards it when auth confirms another account", async () => {
    const user = userEvent.setup();
    vi.stubEnv("DEV", false);
    let accountId = "account-first";
    server.use(
      http.get("/api/auth/me", () =>
        HttpResponse.json({ accountId, displayName: accountId, role: "user" }),
      ),
    );
    const { queryClient } = await editNote(user);

    await act(async () => queryClient.refetchQueries({ queryKey: authMeQueryKey }));
    expect(screen.getByRole("textbox", { name: "試合メモ" })).toHaveValue(
      "前のアカウントの未保存メモ",
    );

    accountId = "account-second";
    await act(async () => queryClient.refetchQueries({ queryKey: authMeQueryKey }));

    expect(await screen.findByRole("button", { name: "編集" })).toBeEnabled();
    expect(screen.queryByRole("textbox", { name: "試合メモ" })).not.toBeInTheDocument();
    expect(screen.queryByText("前のアカウントの未保存メモ")).not.toBeInTheDocument();
    expect(screen.getByText("保存済みのメモ")).toBeVisible();
  });

  it.each(["same", "other", "expired", "forbidden"] as const)(
    "reconciles unsaved input after a transient auth failure (%s account)",
    async (outcome) => {
      const user = userEvent.setup();
      vi.stubEnv("DEV", false);
      let phase: "initial" | "unavailable" | "recovered" = "initial";
      server.use(
        http.get("/api/auth/me", () => {
          if (phase === "unavailable")
            return HttpResponse.json({ detail: "temporarily unavailable" }, { status: 503 });
          if (phase === "recovered" && (outcome === "expired" || outcome === "forbidden"))
            return HttpResponse.json(
              { detail: "session rejected" },
              { status: outcome === "expired" ? 401 : 403 },
            );
          return HttpResponse.json({
            accountId:
              phase === "recovered" && outcome === "other" ? "account-next" : "account-first",
            displayName: "利用者",
            role: "user",
          });
        }),
      );
      const { queryClient, router, input } = await editNote(user);

      phase = "unavailable";
      await act(async () => queryClient.refetchQueries({ queryKey: authMeQueryKey }));
      expect(
        await screen.findByRole("heading", { name: "ログイン状態を確認できません" }),
      ).toBeVisible();
      expect(screen.getByRole("textbox", { name: "試合メモ" })).toBe(input);
      expect(input).toHaveValue("前のアカウントの未保存メモ");

      phase = "recovered";
      await user.click(screen.getByRole("button", { name: "ログイン状態を再確認" }));
      await waitFor(() =>
        expect(
          screen.queryByRole("heading", { name: "ログイン状態を確認できません" }),
        ).not.toBeInTheDocument(),
      );
      if (outcome === "same") {
        expect(screen.getByRole("textbox", { name: "試合メモ" })).toBe(input);
        expect(input).toHaveValue("前のアカウントの未保存メモ");
      } else {
        expect(screen.queryByRole("textbox", { name: "試合メモ" })).not.toBeInTheDocument();
        expect(screen.queryByText("前のアカウントの未保存メモ")).not.toBeInTheDocument();
        if (outcome === "other") {
          expect(await screen.findByText("保存済みのメモ")).toBeVisible();
        } else {
          expect(await screen.findByRole("region", { name: "ログイン" })).toBeVisible();
          expect(router.state.location.pathname).toBe("/login");
        }
      }
    },
  );

  it("waits for the login session before exposing protected content", async () => {
    setDevUser();
    const responseGate = createDeferred();
    server.use(
      http.get("/api/auth/me", async () => {
        await responseGate.promise;
      }),
    );

    const { router } = renderApp("/matches");

    const loadingState = await screen.findByLabelText("ログイン状態を確認中…");
    expect(within(loadingState).getByRole("status")).toHaveTextContent("ログイン状態を確認中…");
    expect(screen.queryByRole("region", { name: "試合一覧" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "ログイン" })).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/matches");

    responseGate.resolve();
    expect(await screen.findByRole("region", { name: "試合一覧" })).toBeInTheDocument();
  });

  it.each(["/", "/exports", "/m/1", "/e/9223372036854775807"])(
    "requires sign in for %s and preserves the requested destination",
    async (path) => {
      const { router } = renderApp(path);
      expect(await screen.findByRole("region", { name: "ログイン" })).toBeVisible();
      expect(router.state.location.pathname).toBe("/login");
      expect(new URLSearchParams(router.state.location.search).get("next")).toBe(path);
    },
  );

  it("redirects a forbidden account to a login recovery path", async () => {
    const user = userEvent.setup();
    setDevUser("account-disabled");
    const { router } = renderApp("/exports?format=tsv&matchId=match-1#download");

    expect(await screen.findByText("アクセス権限がありません")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "ログイン" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/login");
    const recoveryParams = new URLSearchParams(router.state.location.search);
    expect(recoveryParams.get("reason")).toBe("forbidden");
    expect(recoveryParams.get("next")).toBe("/exports?format=tsv&matchId=match-1#download");

    await selectOption(
      user,
      await screen.findByRole("combobox", { name: "操作用アカウント" }),
      "account_ponta",
    );
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/exports");
      expect(router.state.location.search).toBe("?format=tsv&matchId=match-1");
      expect(router.state.location.hash).toBe("#download");
    });
  });

  it("commits match detail navigation through the lazy route while the detail payload is loading", async () => {
    const user = userEvent.setup();
    setDevUser();
    const detailGate = createDeferred();
    server.use(
      http.get("/api/matches/:matchId", async () => {
        await detailGate.promise;
      }),
    );
    const { router } = renderApp("/matches");

    expect(await screen.findByRole("region", { name: "試合一覧" })).toBeInTheDocument();

    const detailLinks = await screen.findAllByRole("link", {
      name: "第1試合・東日本編",
    });
    const detailLink = detailLinks[0];
    if (!detailLink) throw new Error("expected a detail link");
    await user.click(detailLink);

    await waitFor(
      () => {
        expect(router.state.location.pathname).toBe("/matches/match-1");
        expect(screen.getByLabelText("試合詳細を読み込み中")).toHaveAttribute("aria-busy", "true");
      },
      { timeout: 5_000 },
    );

    detailGate.resolve();
    expect(await screen.findByRole("heading", { name: /第1試合の結果/u })).toBeVisible();
  });

  it("logs out from the local default account and lets the operator switch roles", async () => {
    const user = userEvent.setup();
    vi.stubEnv("VITE_DEV_USER", "account_ponta");
    let logoutRequests = 0;
    server.use(
      http.post("/api/auth/logout", () => {
        logoutRequests += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const { queryClient, router } = renderApp("/matches");

    expect(await screen.findByRole("region", { name: "試合一覧" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "設定" })).toBeInTheDocument();
    queryClient.setQueryData(matchKeys.detail("match-secret"), {
      matchId: "match-secret",
      privateNote: "previous session cache",
    });
    await user.click(screen.getByRole("button", { name: "ログアウト" }));

    await waitFor(() => {
      expect(queryClient.getQueryData(matchKeys.detail("match-secret"))).toBeUndefined();
      expect(router.state.location.pathname).toBe("/login");
    });
    const accountPicker = await screen.findByRole("combobox", { name: "操作用アカウント" });
    expect(screen.getByRole("region", { name: "ログイン" })).toBeInTheDocument();
    expect(accountPicker).toBeEnabled();
    await selectOption(user, accountPicker, "account_eu");

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/matches");
    });
    const globalNavigation = await screen.findByRole("navigation", {
      name: "グローバルナビゲーション",
    });
    expect(within(globalNavigation).getByText("いーゆー")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "設定" })).not.toBeInTheDocument();
    expect(logoutRequests).toBe(0);
  });
});
