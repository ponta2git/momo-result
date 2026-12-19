import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { loadMastersPage } from "@/app/routeModules";
import type { AuthMeResponse } from "@/shared/api/auth";
import { getCsrfToken } from "@/shared/api/csrfTokenStore";
import { adminAccountKeys } from "@/shared/api/queryKeys";
import { authMeQueryKey, authMeQueryKeyFor } from "@/shared/auth/authQueries";
import { setDevUser } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { mswState } from "@/test/msw/fixtures";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { renderApp } from "@/test/renderApp";
import { selectOption } from "@/test/selectOption";

setupMsw();

function denyAdminRequests() {
  const requests: string[] = [];
  const paths = [
    "/api/admin/login-accounts",
    "/api/admin/notification-settings",
    "/api/member-aliases",
  ];
  server.use(
    ...paths.map((path) =>
      http.all(path, ({ request }) => {
        requests.push(request.method + " " + path);
        return HttpResponse.json({ detail: "forbidden" }, { status: 403 });
      }),
    ),
  );
  return requests;
}

describe("settings route authorization", () => {
  beforeAll(async () => {
    await loadMastersPage();
  });

  it("keeps a self-disable completion at login and clears it before another account is used", async () => {
    const user = userEvent.setup();
    setDevUser();
    mswState.loginAccounts.find((account) => account.accountId === "account_eu")!.role = "admin";
    const { router } = renderApp("/admin/masters?tab=accounts");
    const row = await screen.findByRole("row", { name: /523484457705930752/u });
    await user.click(within(row).getByRole("button", { name: "ログイン停止" }));
    await user.click(screen.getByRole("button", { name: "停止する" }));
    expect(
      await screen.findByText("このアカウントのログインを無効にしました。"),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/login");
    expect(
      mswState.loginAccounts.find((account) => account.accountId === "account_ponta")?.loginEnabled,
    ).toBe(false);
    await selectOption(
      user,
      await screen.findByRole("combobox", { name: "操作用アカウント" }),
      "account_eu",
    );
    await user.click(await screen.findByRole("link", { name: "試合" }));
    expect(await screen.findByRole("region", { name: "試合一覧" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/matches");
    expect(
      screen.queryByText("このアカウントのログインを無効にしました。"),
    ).not.toBeInTheDocument();
  });

  it("opens the requested settings and management navigation only after promotion", async () => {
    setDevUser("account_eu");
    const restricted = denyAdminRequests();
    const { queryClient } = renderApp("/admin/masters?tab=accounts");

    expect(await screen.findByText("この画面は運用担当・管理者専用です。")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "設定管理" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "設定" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "分析" })).not.toBeInTheDocument();
    expect(restricted).toEqual([]);

    server.resetHandlers();
    mswState.loginAccounts.find((account) => account.accountId === "account_eu")!.role = "admin";
    await act(async () => queryClient.refetchQueries({ queryKey: authMeQueryKey }));
    expect(await screen.findByRole("row", { name: /いーゆー.*管理者/u })).toBeVisible();
    const management = within(screen.getByRole("group", { name: "管理" }));
    expect(management.getByRole("link", { name: "設定" })).toHaveAttribute(
      "href",
      "/admin/masters",
    );
    expect(management.getByRole("link", { name: "分析" })).toHaveAttribute(
      "href",
      "/admin/analysis",
    );
  });

  it("lets an operator use catalog and incidents while denying administrator-only settings", async () => {
    const user = userEvent.setup();
    setDevUser("account_eu");
    mswState.loginAccounts.find((account) => account.accountId === "account_eu")!.role = "operator";
    const restricted = denyAdminRequests();
    const { router } = renderApp("/admin/masters?tab=accounts");

    expect(await screen.findByText("この設定項目は管理者専用です。")).toBeInTheDocument();
    const settings = screen.getByRole("region", { name: "設定管理" });
    const tabs = within(settings).getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    for (const tab of ["作品・マップ・シーズン", "実績", "事件簿"]) {
      expect(within(settings).getByRole("tab", { name: tab })).toBeVisible();
    }
    expect(screen.queryByRole("tabpanel", { name: "アカウント" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "設定" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "分析" })).toBeInTheDocument();
    expect(router.state.location.search).toBe("?tab=accounts");

    await user.click(within(settings).getByRole("tab", { name: "作品・マップ・シーズン" }));
    expect((await screen.findAllByRole("button", { name: "マップを編集" })).length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByRole("button", { name: "作品を追加" })).not.toBeInTheDocument();
    await user.click(within(settings).getByRole("tab", { name: "事件簿" }));
    expect(await screen.findByText("現在は6項目固定です。追加・編集はできません。")).toBeVisible();
    expect(restricted).toEqual([]);
  });

  it.each(["user", "operator"] as const)(
    "revokes administrator settings after self-demotion to %s without ending the session",
    async (role) => {
      const user = userEvent.setup();
      vi.stubEnv("DEV", false);
      mswState.loginAccounts.find((account) => account.accountId === "account_eu")!.role = "admin";
      let holdReads = false;
      let accountReads = 0;
      const staleReads: Request[] = [];
      const releaseReads = createDeferred();
      const authReadStarted = createDeferred();
      const accountReadStarted = createDeferred();
      const patchStarted = createDeferred();
      const releasePatch = createDeferred();
      server.use(
        http.get("/api/auth/me", async ({ request }) => {
          const account = mswState.loginAccounts.find(
            (item) => item.accountId === "account_ponta",
          )!;
          const snapshot: AuthMeResponse = {
            accountId: account.accountId,
            csrfToken: "session-csrf",
            displayName: account.displayName,
            role: account.role,
            ...(account.playerMemberId ? { memberId: account.playerMemberId } : {}),
          };
          if (holdReads) {
            staleReads.push(request);
            authReadStarted.resolve();
            await releaseReads.promise;
          }
          return HttpResponse.json(snapshot);
        }),
        http.get("/api/admin/login-accounts", async ({ request }) => {
          accountReads += 1;
          const snapshot = structuredClone(mswState.loginAccounts);
          if (holdReads) {
            staleReads.push(request);
            accountReadStarted.resolve();
            await releaseReads.promise;
          }
          return HttpResponse.json({ items: snapshot });
        }),
        http.patch("/api/admin/login-accounts/:accountId", async () => {
          patchStarted.resolve();
          await releasePatch.promise;
        }),
      );
      const { queryClient } = renderApp("/admin/masters?tab=accounts");
      const row = await screen.findByRole("row", { name: /523484457705930752/u });
      const draftKey = "momoresult.matchWorkspaceDraft.v2.account_ponta.review.session-1";
      window.sessionStorage.setItem(draftKey, "unfinished draft");
      await user.click(within(row).getByRole("button", { name: "ロール変更" }));
      const dialog = screen.getByRole("alertdialog", { name: "ロールを変更しますか？" });
      await selectOption(user, within(dialog).getByRole("combobox", { name: "ロール" }), role);

      await user.click(within(dialog).getByRole("button", { name: "変更する" }));
      await patchStarted.promise;
      holdReads = true;
      // Start the protected read while access is still granted. Rechecking authentication
      // can cancel it before MSW sees it, but both reads must be in flight at demotion.
      const pendingReads: Array<Promise<unknown>> = [];
      await act(async () => {
        pendingReads.push(queryClient.refetchQueries({ queryKey: adminAccountKeys.all() }));
        await accountReadStarted.promise;
      });
      await act(async () => {
        pendingReads.push(queryClient.refetchQueries({ queryKey: authMeQueryKey }));
        await authReadStarted.promise;
      });
      expect(staleReads).toHaveLength(2);
      try {
        await act(async () => releasePatch.resolve());
        if (role === "operator") {
          expect(await screen.findByText("この設定項目は管理者専用です。")).toBeInTheDocument();
          expect(screen.getByRole("region", { name: "設定管理" })).toBeVisible();
          expect(screen.getByRole("link", { name: "設定" })).toBeInTheDocument();
          expect(screen.getByRole("link", { name: "分析" })).toBeInTheDocument();
        } else {
          expect(
            await screen.findByText("この画面は運用担当・管理者専用です。"),
          ).toBeInTheDocument();
          expect(screen.queryByRole("region", { name: "設定管理" })).not.toBeInTheDocument();
          expect(screen.queryByRole("link", { name: "設定" })).not.toBeInTheDocument();
          expect(screen.queryByRole("link", { name: "分析" })).not.toBeInTheDocument();
        }
        expect(screen.queryByRole("tabpanel", { name: "アカウント" })).not.toBeInTheDocument();
        expect(staleReads.every((request) => request.signal.aborted)).toBe(true);
      } finally {
        releasePatch.resolve();
        releaseReads.resolve();
      }
      await act(async () => {
        await Promise.all(pendingReads);
      });

      expect(mswState.loginAccounts.find((item) => item.accountId === "account_ponta")?.role).toBe(
        role,
      );
      expect(queryClient.getQueryData(adminAccountKeys.all())).toBeUndefined();
      expect(queryClient.getQueryData(authMeQueryKeyFor(undefined))).toMatchObject({
        accountId: "account_ponta",
        csrfToken: "session-csrf",
        role,
      });
      expect(getCsrfToken()).toBe("session-csrf");
      expect(window.sessionStorage.getItem(draftKey)).toBe("unfinished draft");
      // Initial load and the deliberately started stale read are the only allowed account reads.
      expect(accountReads).toBe(2);
    },
  );

  it("preserves an open map edit through an unavailable authorization recheck without issuing restricted requests", async () => {
    const user = userEvent.setup();
    setDevUser("account_eu");
    mswState.loginAccounts.find((account) => account.accountId === "account_eu")!.role = "operator";
    let authChecks = 0;
    let permissionKnown = true;
    let mapReads = 0;
    const writes: unknown[] = [];
    const forbiddenRequests = denyAdminRequests();
    const recheckStarted = createDeferred();
    const releaseRecheck = createDeferred();
    server.use(
      http.get("/api/auth/me", async () => {
        authChecks += 1;
        if (authChecks === 2) {
          recheckStarted.resolve();
          await releaseRecheck.promise;
          return HttpResponse.json({ detail: "temporarily unavailable" }, { status: 503 });
        }
        permissionKnown = true;
        return undefined;
      }),
      http.get("/api/map-masters", () => {
        mapReads += 1;
        if (!permissionKnown) forbiddenRequests.push("GET map-masters during recheck");
      }),
      http.patch("/api/map-masters/:id", async ({ params, request }) => {
        if (!permissionKnown) forbiddenRequests.push("PATCH map-masters during recheck");
        writes.push({ id: params["id"], body: await request.clone().json() });
      }),
    );
    const { queryClient } = renderApp("/admin/masters");
    await user.click((await screen.findAllByRole("button", { name: "マップを編集" }))[0]!);
    const dialog = screen.getByRole("dialog", { name: "マップを編集" });
    const nameInput = within(dialog).getByRole("textbox", { name: "マップ名" });
    await user.clear(nameInput);
    await user.type(nameInput, "再確認後まで保持するマップ");
    const readsBeforeRecheck = mapReads;

    permissionKnown = false;
    let pendingRecheck: Promise<unknown>;
    act(() => {
      pendingRecheck = queryClient.refetchQueries({ queryKey: authMeQueryKey });
    });
    try {
      await recheckStarted.promise;
      expect(await screen.findByText("権限を確認中…")).toBeVisible();
      expect(nameInput).not.toBeVisible();
      expect(screen.queryByRole("dialog", { name: "マップを編集" })).not.toBeInTheDocument();
      expect(mapReads).toBe(readsBeforeRecheck);
      expect(writes).toEqual([]);
    } finally {
      releaseRecheck.resolve();
    }
    await act(async () => pendingRecheck!);
    expect(
      await screen.findByRole("heading", { name: "ログイン状態を確認できません" }),
    ).toBeVisible();
    expect(nameInput).not.toBeVisible();
    expect(mapReads).toBe(readsBeforeRecheck);
    expect(writes).toEqual([]);
    await user.click(screen.getByRole("button", { name: "再試行" }));

    const restoredDialog = await screen.findByRole("dialog", { name: "マップを編集" });
    expect(within(restoredDialog).getByRole("textbox", { name: "マップ名" })).toHaveValue(
      "再確認後まで保持するマップ",
    );
    await user.click(within(restoredDialog).getByRole("button", { name: "保存" }));
    expect(await screen.findByText("マップを保存しました")).toBeInTheDocument();
    expect(writes).toEqual([{ id: "map_east", body: { name: "再確認後まで保持するマップ" } }]);
    expect(mswState.mapMasters.find((map) => map.id === "map_east")?.name).toBe(
      "再確認後まで保持するマップ",
    );
    expect(forbiddenRequests).toEqual([]);
    expect(authChecks).toBe(3);
  });

  it("keeps unsaved notification settings protected during an unavailable permission check", async () => {
    setDevUser();
    server.use(
      http.get("/api/admin/notification-settings", () =>
        HttpResponse.json({
          ocrCompleted: { enabled: true, generation: "0" },
          analysisCompleted: { enabled: false, generation: "0" },
        }),
      ),
    );
    const user = userEvent.setup();
    const { queryClient, router } = renderApp("/admin/masters?tab=notifications");
    const ocr = await screen.findByRole("checkbox", { name: "OCR完了" });
    expect(ocr).toBeChecked();
    expect(screen.getByRole("tab", { name: "通知", selected: true })).toBeVisible();
    expect(router.state.location.search).toBe("?tab=notifications");
    await user.click(ocr);
    expect(await screen.findByText("未保存の変更があります")).toBeVisible();
    const recheck = createDeferred();
    server.use(
      http.get(
        "/api/auth/me",
        async () => {
          await recheck.promise;
          return HttpResponse.json({ detail: "temporarily unavailable" }, { status: 503 });
        },
        { once: true },
      ),
    );
    let pending: Promise<void>;
    act(() => {
      pending = queryClient.refetchQueries({ queryKey: authMeQueryKey });
    });
    try {
      expect(await screen.findByText("権限を確認中…")).toBeVisible();
      expect(ocr).not.toBeVisible();
      expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
    } finally {
      recheck.resolve();
    }
    await act(async () => pending!);
    expect(
      await screen.findByRole("heading", { name: "ログイン状態を確認できません" }),
    ).toBeVisible();
    expect(ocr).not.toBeVisible();
    await act(async () => router.navigate("/matches"));
    expect(router.state.location.pathname).toBe("/admin/masters");
    const guard = await screen.findByRole("alertdialog", { name: "未保存の変更を破棄しますか？" });
    await user.click(within(guard).getByRole("button", { name: "キャンセル" }));
    await user.click(screen.getByRole("button", { name: "再試行" }));
    expect(await screen.findByRole("checkbox", { name: "OCR完了" })).not.toBeChecked();
    await act(async () => router.navigate("/matches"));
    await user.click(await screen.findByRole("button", { name: "破棄して移動" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/matches"));
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  });
});
