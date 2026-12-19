import type { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MastersPage } from "@/features/masters/MastersPage";
import type {
  CreateGameTitleRequest,
  CreateMapMasterRequest,
  CreateMemberAliasRequest,
  CreateSeasonMasterRequest,
  GameTitleResponse,
} from "@/shared/api/masters";
import type { NotificationSettings } from "@/shared/api/notificationSettings";
import { adminAccountKeys, masterKeys, notificationSettingsKeys } from "@/shared/api/queryKeys";
import { authQueryOptions } from "@/shared/auth/authQueries";
import { setDevUser, testDevUserAccountId } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { findEnabledButton } from "@/test/findEnabledButton";
import { mswState, now } from "@/test/msw/fixtures";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";
import { selectOption } from "@/test/selectOption";
import { uuidV4 } from "@/test/uuid";

setupMsw();

let queryClient: QueryClient;
let user: ReturnType<typeof userEvent.setup>;

function renderPage(entry: string | string[] = "/admin/masters") {
  return renderWithRouter(queryClient, entry, [
    { path: "/admin/masters", element: <MastersPage /> },
    { path: "/matches", element: <h1>試合へ移動しました</h1> },
  ]).router;
}

const notificationPath = "/api/admin/notification-settings";
const notifications: NotificationSettings = {
  ocrCompleted: { enabled: true, generation: "0" },
  analysisCompleted: { enabled: true, generation: "0" },
};

async function startNotificationSave() {
  const response = createDeferred();
  const started = createDeferred();
  const saved: NotificationSettings = {
    ...notifications,
    ocrCompleted: { enabled: false, generation: "0" },
  };
  let current = saved;
  const read = vi.fn(() => HttpResponse.json(current));
  server.use(
    http.get(notificationPath, read),
    http.put(notificationPath, async () => {
      started.resolve();
      await response.promise;
      current = { ...saved, ocrCompleted: { enabled: true, generation: "1" } };
      return HttpResponse.json(current);
    }),
  );
  const router = renderPage(["/matches", "/admin/masters?tab=notifications"]);
  await user.click(await screen.findByRole("checkbox", { name: "OCR完了" }));
  await user.click(screen.getByRole("button", { name: "保存" }));
  await started.promise;
  return { router, response, saved, read };
}

async function changeRole(role: "operator" | "admin") {
  mswState.loginAccounts.find((account) => account.accountId === testDevUserAccountId)!.role = role;
  await act(async () => {
    await queryClient.fetchQuery({ ...authQueryOptions(testDevUserAccountId), staleTime: 0 });
  });
}

// Observe each attempt, then let the shared MSW handler commit successful retries.
function failFirstCreation<T>(path: string, failure: Promise<void>, retry?: Promise<void>) {
  const submissions: Array<{ key: string | null; payload: T }> = [];
  server.use(
    http.post(path, async ({ request }) => {
      const payload = (await request.clone().json()) as T;
      submissions.push({ key: request.headers.get("Idempotency-Key"), payload });
      if (submissions.length === 1) {
        await failure;
        return HttpResponse.json({ detail: "unavailable" }, { status: 503 });
      }
      await retry;
      return undefined;
    }),
  );
  return submissions;
}

// The two forms both label the field 名称 and the submit button 追加.
async function findMasterPanel(name: string) {
  const heading = await screen.findByRole("heading", { name });
  const section = heading.closest("section");
  if (!section) throw new Error(`Missing settings panel for ${name}`);
  return within(section);
}

async function submitCreation(scope: Pick<typeof screen, "getByRole"> = screen) {
  await user.click(await findEnabledButton("追加", scope));
}

async function openGameTitleCreateDialog() {
  await user.click(screen.getByRole("button", { name: "作品を追加" }));
  return screen.findByRole("dialog", { name: "作品を追加" });
}

describe("MastersPage", () => {
  beforeEach(() => {
    setDevUser();
    queryClient = createTestQueryClient();
    user = userEvent.setup();
  });

  it("explains an unknown settings tab and repairs only that URL condition", async () => {
    const router = renderPage("/admin/masters?tab=unknown&returnTo=%2Fmatches");
    expect(await screen.findByText("指定された設定項目が見つかりません")).toBeVisible();
    expect(
      screen.getByRole("tab", { name: "作品・マップ・シーズン", selected: true }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "設定項目をリセット" }));
    expect(screen.queryByText("指定された設定項目が見つかりません")).not.toBeInTheDocument();
    expect(router.state.location).toMatchObject({ pathname: "/admin/masters", search: "" });
  });

  it("retains unsaved notification choices across tabs and asks before leaving the page", async () => {
    server.use(http.get(notificationPath, () => HttpResponse.json(notifications)));
    const router = renderPage(["/matches", "/admin/masters?tab=notifications"]);
    const ocr = await screen.findByRole("checkbox", { name: "OCR完了" });
    expect(ocr).toBeChecked();
    await user.click(ocr);
    await user.click(screen.getByRole("tab", { name: "事件簿" }));
    expect(await screen.findByRole("heading", { name: "事件簿" })).toBeVisible();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "通知" }));
    expect(screen.getByRole("checkbox", { name: "OCR完了" })).not.toBeChecked();
    await act(async () => {
      await router.navigate("/matches");
    });
    expect(
      await screen.findByRole("alertdialog", { name: "未保存の変更を破棄しますか？" }),
    ).toBeVisible();
    expect(screen.queryByRole("heading", { name: "試合へ移動しました" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "破棄して移動" }));
    expect(await screen.findByRole("heading", { name: "試合へ移動しました" })).toBeVisible();
  });

  it("blocks Back during alias creation and retries the same player and alias after failure", async () => {
    const response = createDeferred();
    const submissions = failFirstCreation<CreateMemberAliasRequest>(
      "/api/member-aliases",
      response.promise,
    );
    const router = renderPage(["/matches", "/admin/masters?tab=aliases"]);
    const player = await screen.findByRole("combobox", { name: "プレーヤー" });
    const alias = screen.getByRole("textbox", { name: "別名" });
    await selectOption(user, player, "member_ponta");
    await user.type(alias, "再送別名");
    // The Action suspends on the held POST. Flush its pending state before navigating back.
    const add = await findEnabledButton("追加");
    await act(async () => add.click());
    try {
      await waitFor(() => expect(submissions).toHaveLength(1));
      expect(alias).toBeDisabled();
      expect(
        screen.getByText(/設定の追加・保存・削除の結果を確認しています/u, {
          selector: '[role="status"]',
        }),
      ).toBeVisible();
      await act(async () => {
        await router.navigate(-1);
      });
      expect(router.state.location.pathname).toBe("/admin/masters");
    } finally {
      await act(async () => response.resolve());
    }
    expect(await screen.findByRole("alert")).not.toBeEmptyDOMElement();
    expect(router.state.location.pathname).toBe("/admin/masters");
    expect(
      screen.queryByRole("dialog", { name: "処理結果を確認しています" }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(alias).toBeEnabled());
    expect(alias).toHaveValue("再送別名");
    expect(player).toHaveTextContent("ぽんた");
    await submitCreation();
    expect(await screen.findByText("別名を追加しました")).toBeVisible();
    await waitFor(() => {
      expect(screen.getByText("再送別名")).toBeVisible();
      expect(screen.getByRole("button", { name: "追加" })).toBeEnabled();
      expect(screen.getByRole("textbox", { name: /別名/u })).toHaveValue("");
    });
    expect(submissions[0]).toEqual({
      key: expect.stringMatching(uuidV4),
      payload: { memberId: "member_ponta", alias: "再送別名" },
    });
    expect(submissions).toEqual([submissions[0], submissions[0]]);
  });

  it.each([
    { label: "マップ", path: "map-masters" },
    { label: "シーズン", path: "season-masters" },
  ])(
    "keeps $label edits, rollback and retry with the original title across selections",
    async ({ label, path }) => {
      mswState.gameTitles.push({
        ...mswState.gameTitles[0]!,
        id: "game-b",
        name: "別の作品",
        displayOrder: 2,
      });
      const failure = createDeferred();
      const retry = createDeferred();
      const submissions = failFirstCreation<CreateMapMasterRequest | CreateSeasonMasterRequest>(
        `/api/${path}`,
        failure.promise,
        retry.promise,
      );
      renderPage();
      const panel = await findMasterPanel(label);
      const input = () => panel.getByRole("textbox", { name: "名称" });
      const selectTitle = (name: string) => user.click(screen.getByRole("radio", { name }));
      await waitFor(() => expect(input()).toBeEnabled());
      await user.type(input(), "元の作品の入力");
      await selectTitle("別の作品");
      await waitFor(() => expect(input()).toBeEnabled());
      expect(input()).toHaveValue("");
      await user.type(input(), "別の作品の入力");
      await selectTitle("桃太郎電鉄2");
      expect(input()).toHaveValue("元の作品の入力");

      await submitCreation(panel);
      await waitFor(() => expect(submissions).toHaveLength(1));
      expect(input()).toBeDisabled();
      expect(panel.getByRole("button", { name: "追加中" })).toBeDisabled();
      expect(panel.getByText("元の作品の入力")).toBeVisible();
      await selectTitle("別の作品");
      failure.resolve();
      await waitFor(() => expect(input()).toBeEnabled());
      expect(input()).toHaveValue("別の作品の入力");
      expect(panel.queryByRole("alert")).not.toBeInTheDocument();
      await selectTitle("桃太郎電鉄2");
      expect(await panel.findByRole("alert")).not.toBeEmptyDOMElement();
      expect(panel.queryByText("元の作品の入力")).not.toBeInTheDocument();
      expect(input()).toHaveValue("元の作品の入力");

      await submitCreation(panel);
      await waitFor(() => expect(submissions).toHaveLength(2));
      await selectTitle("別の作品");
      retry.resolve();
      await waitFor(() => expect(input()).toBeEnabled());
      expect(input()).toHaveValue("別の作品の入力");
      expect(panel.queryByText(`${label}を追加しました`)).not.toBeInTheDocument();
      expect(panel.queryByText("元の作品の入力")).not.toBeInTheDocument();
      await selectTitle("桃太郎電鉄2");
      expect(await panel.findByText(`${label}を追加しました`)).toBeVisible();
      expect(panel.getByText("元の作品の入力")).toBeVisible();
      expect(input()).toHaveValue("");
      expect(panel.getByRole("button", { name: "追加" })).toBeEnabled();
      expect(submissions[0]).toEqual({
        key: expect.stringMatching(uuidV4),
        payload: {
          id: expect.stringMatching(uuidV4),
          gameTitleId: "gt_momotetsu_2",
          name: "元の作品の入力",
        },
      });
      expect(submissions).toEqual([submissions[0], submissions[0]]);
    },
  );

  it("loads only the requested settings, then keeps accounts available after keyboard activation", async () => {
    const readAccounts = vi.fn();
    const readMaster = vi.fn(() => HttpResponse.error());
    server.use(
      http.get(notificationPath, () =>
        HttpResponse.json({
          ...notifications,
          analysisCompleted: { enabled: false, generation: "0" },
        }),
      ),
      http.get("/api/admin/login-accounts", () => {
        readAccounts();
      }),
      ...["game-titles", "incident-masters", "member-aliases", "map-masters", "season-masters"].map(
        (name) => http.get(`/api/${name}`, readMaster),
      ),
    );
    const router = renderPage("/admin/masters?tab=notifications&returnTo=%2Fmatches");
    expect(await screen.findByRole("checkbox", { name: "OCR完了" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "分析完了" })).not.toBeChecked();
    const selected = screen.getByRole("tab", { name: "通知", selected: true });
    const accounts = screen.getByRole("tab", { name: "アカウント" });
    await user.click(selected);
    await user.keyboard("{ArrowRight}");
    expect(accounts).toHaveFocus();
    expect(selected).toHaveAttribute("aria-selected", "true");
    expect(readAccounts).not.toHaveBeenCalled();
    expect(router.state.location.search).toContain("tab=notifications");

    await user.keyboard("{Enter}");
    expect(accounts).toHaveFocus();
    expect(accounts).toHaveAttribute("aria-selected", "true");
    expect(
      await screen.findByRole("table", { name: "登録アカウントとログイン・ロール" }),
    ).toBeVisible();
    expect(router.state.location.search).toBe("?tab=accounts");
    await user.click(selected);
    await user.click(accounts);
    expect(screen.getByRole("rowheader", { name: "いーゆー" })).toBeVisible();
    expect(readAccounts).toHaveBeenCalledOnce();
    expect(readMaster).not.toHaveBeenCalled();
  });

  it("isolates account loading and retry while preserving edits in other settings", async () => {
    const gate = createDeferred();
    server.use(
      http.get(
        "/api/admin/login-accounts",
        async () => {
          await gate.promise;
          return HttpResponse.json({ detail: "unavailable" }, { status: 503 });
        },
        { once: true },
      ),
    );
    renderPage("/admin/masters?tab=accounts");
    await screen.findByRole("status", { name: "アカウントを読み込み中" });
    expect(screen.getByRole("button", { name: "アカウントを追加" })).toBeDisabled();
    await user.click(screen.getByRole("tab", { name: "メンバー名寄せ" }));
    await user.type(await screen.findByRole("textbox", { name: /^別名/u }), "編集中の別名");
    await user.click(screen.getByRole("tab", { name: "アカウント" }));
    gate.resolve();
    const retry = await screen.findByRole("button", { name: "再読み込み" });
    expect(screen.queryByText("登録されたアカウントはありません")).not.toBeInTheDocument();
    await user.click(retry);
    expect(await screen.findByRole("rowheader", { name: "いーゆー" })).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "ログインと権限" })).toHaveFocus(),
    );
    await user.click(screen.getByRole("tab", { name: "メンバー名寄せ" }));
    expect(screen.getByRole("textbox", { name: /^別名/u })).toHaveValue("編集中の別名");
  });

  it("changes login permission only after confirmation and retains the result across tabs", async () => {
    const changes: unknown[] = [];
    const update = createDeferred();
    server.use(
      http.patch("/api/admin/login-accounts/:accountId", async ({ params, request }) => {
        changes.push({
          id: params["accountId"],
          key: request.headers.get("Idempotency-Key"),
          body: await request.clone().json(),
        });
        await update.promise;
      }),
    );
    renderPage("/admin/masters?tab=accounts");
    const row = await screen.findByRole("row", { name: /いーゆー/u });
    await user.click(within(row).getByRole("button", { name: "ログイン停止" }));
    const dialog = screen.getByRole("alertdialog", { name: "ログインを停止しますか？" });
    expect(dialog).toHaveTextContent(/変更後すぐに利用可否へ反映/u);
    expect(within(row).getByText("ログイン許可")).toBeInTheDocument();
    expect(changes).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "停止する" }));
    try {
      expect(await within(dialog).findByRole("button", { name: "更新中…" })).toBeDisabled();
      expect(within(row).getByText("ログイン許可")).toBeInTheDocument();
    } finally {
      update.resolve();
    }
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(changes).toEqual([
      { id: "account_eu", key: expect.stringMatching(uuidV4), body: { loginEnabled: false } },
    ]);
    await user.click(screen.getByRole("tab", { name: "事件簿" }));
    await user.click(screen.getByRole("tab", { name: "アカウント" }));
    const updated = within(screen.getByRole("row", { name: /いーゆー/u }));
    expect(updated.getByRole("button", { name: "ログイン許可" })).toBeEnabled();
    expect(updated.getByText("ログイン停止")).toBeVisible();
  });

  it("keeps tab navigation and notification edits available through a master load failure", async () => {
    await queryClient.fetchQuery(authQueryOptions(testDevUserAccountId));
    await queryClient
      .fetchQuery({
        queryKey: masterKeys.gameTitles.list(),
        queryFn: async () => {
          throw new Error("prior load failed");
        },
      })
      .catch(() => undefined);
    const masterGate = createDeferred();
    const readNotifications = vi.fn(() => HttpResponse.json(notifications));
    server.use(
      http.get("/api/game-titles", async () => {
        await masterGate.promise;
        return HttpResponse.json({ detail: "unavailable" }, { status: 503 });
      }),
      http.get(notificationPath, readNotifications),
    );
    renderPage();
    expect(await screen.findByRole("status", { name: "作品を読み込み中" })).toBeInTheDocument();
    expect(screen.queryByText("作品を読み込めません")).not.toBeInTheDocument();
    const notificationsTab = screen.getByRole("tab", { name: "通知" });
    await user.click(notificationsTab);
    const checkbox = await screen.findByRole("checkbox", { name: "OCR完了" });
    await user.click(checkbox);
    await user.click(screen.getByRole("tab", { name: "作品・マップ・シーズン" }));
    masterGate.resolve();
    expect(await screen.findByText("作品を読み込めません")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "作品を追加" })).not.toBeInTheDocument();
    const retryGate = createDeferred();
    server.use(
      http.get("/api/game-titles", async () => {
        await retryGate.promise;
        return HttpResponse.json({ items: [] });
      }),
    );
    await user.click(screen.getByRole("button", { name: "再読み込み" }));
    expect(screen.getByText("作品を読み込めません")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "再読み込み中" })).toBeDisabled();
    retryGate.resolve();
    expect(await screen.findByText("作品はまだありません")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("tabpanel", { name: "作品・マップ・シーズン" })).toHaveFocus(),
    );
    await user.click(notificationsTab);
    expect(screen.getByRole("checkbox", { name: "OCR完了" })).not.toBeChecked();
    expect(screen.getByText("未保存の変更があります")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
    expect(readNotifications).toHaveBeenCalledOnce();
  });

  it("isolates notification loading and failure while retaining edits in another tab", async () => {
    const gate = createDeferred();
    server.use(
      http.get(notificationPath, async () => {
        await gate.promise;
        return HttpResponse.json({ detail: "unavailable" }, { status: 503 });
      }),
    );
    renderPage("/admin/masters?tab=notifications");
    expect(await screen.findByRole("status", { name: "通知設定を読み込み中" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "メンバー名寄せ" }));
    const alias = await screen.findByRole("textbox", { name: /^別名/u });
    await user.type(alias, "編集中の別名");
    await user.click(screen.getByRole("tab", { name: "通知" }));
    gate.resolve();
    expect(await screen.findByText("通知設定を読み込めません")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "メンバー名寄せ" }));
    expect(screen.getByRole("textbox", { name: /^別名/u })).toHaveValue("編集中の別名");
  });

  it("retains a pending notification save across tab changes", async () => {
    const { response } = await startNotificationSave();
    await user.click(screen.getByRole("tab", { name: "事件簿" }));
    response.resolve();
    await user.click(screen.getByRole("tab", { name: "通知" }));
    expect(await screen.findByText("通知設定を保存しました。")).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "OCR完了" })).toBeChecked();
  });

  it("loads only visited tabs, allowing independent tabs to start while another is pending", async () => {
    const responseGate = createDeferred();
    const requested = new Set<string>();
    server.use(
      ...["game-titles", "incident-masters", "member-aliases"].map((name) =>
        http.get(`/api/${name}`, async () => {
          requested.add(name);
          await responseGate.promise;
        }),
      ),
    );

    renderPage();

    await waitFor(() => expect(requested).toEqual(new Set(["game-titles"])));
    await user.click(screen.getByRole("tab", { name: "メンバー名寄せ" }));
    await waitFor(() => expect(requested).toEqual(new Set(["game-titles", "member-aliases"])));
    await user.click(screen.getByRole("tab", { name: "事件簿" }));
    await waitFor(() =>
      expect(requested).toEqual(new Set(["game-titles", "incident-masters", "member-aliases"])),
    );
    responseGate.resolve();
    expect(await screen.findByText("目的地")).toBeVisible();
  });

  it("shows an empty map directory only after a failed initial read recovers", async () => {
    mswState.mapMasters = [];
    server.use(http.get("/api/map-masters", () => HttpResponse.error(), { once: true }));
    renderPage();

    expect(await screen.findByText("マップを読み込めません")).toBeVisible();
    expect(screen.queryByText("マップはまだありません")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "マップを再読み込み" }));
    expect(await screen.findByText("マップはまだありません")).toBeVisible();
    expect(screen.queryByText("マップを読み込めません")).not.toBeInTheDocument();
  });

  it("keeps a cached empty map directory usable after a failed refresh", async () => {
    queryClient.setQueryData(masterKeys.mapMasters.list("gt_momotetsu_2"), { items: [] });
    server.use(http.get("/api/map-masters", () => HttpResponse.error(), { once: true }));
    renderPage();

    expect(await screen.findByText("最新のマップを取得できません")).toBeVisible();
    expect(screen.getByText("マップはまだありません")).toBeVisible();
    expect(screen.queryByText("マップを読み込めません")).not.toBeInTheDocument();
    const mapPanel = await findMasterPanel("マップ");
    expect(mapPanel.getByRole("button", { name: "追加" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "マップを再読み込み" }));
    expect(await screen.findByText("東日本編")).toBeVisible();
    expect(screen.queryByText("最新のマップを取得できません")).not.toBeInTheDocument();
  });

  it("keeps cached empty directories usable and retries each failed read locally", async () => {
    await queryClient.fetchQuery(authQueryOptions(testDevUserAccountId));
    for (const key of [
      masterKeys.gameTitles.list(),
      masterKeys.incidentMasters.list(),
      masterKeys.memberAliases.list(),
    ]) {
      queryClient.setQueryData(key, { items: [] }, { updatedAt: 1 });
    }
    server.use(
      ...["game-titles", "incident-masters", "member-aliases"].map((path) =>
        http.get(`/api/${path}`, () => HttpResponse.error(), { once: true }),
      ),
    );
    renderPage();

    expect(await screen.findByText("最新の作品を取得できません")).toBeVisible();
    expect(screen.getByText("作品はまだありません")).toBeVisible();
    expect(screen.getByRole("button", { name: "作品を追加" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "作品を再読み込み" }));
    expect(await screen.findByRole("radio", { name: "桃太郎電鉄2" })).toBeChecked();
    expect(screen.queryByText("最新の作品を取得できません")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "メンバー名寄せ" }));
    expect(await screen.findByText("最新の別名を取得できません")).toBeVisible();
    expect(screen.getAllByText("別名なし")).toHaveLength(4);
    expect(screen.getByRole("button", { name: "追加" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "別名を再読み込み" }));
    expect(await screen.findByText("NO11")).toBeVisible();
    expect(screen.queryByText("最新の別名を取得できません")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "事件簿" }));
    expect(await screen.findByText("最新の事件簿を取得できません")).toBeVisible();
    expect(screen.queryByText("事件簿の項目数を確認してください")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "事件簿を再読み込み" }));
    expect(await screen.findByText("目的地")).toBeVisible();
    expect(screen.queryByText("最新の事件簿を取得できません")).not.toBeInTheDocument();
  });

  it("reports an alias refresh failure after the alias was created successfully", async () => {
    renderPage("/admin/masters?tab=aliases");
    expect(await screen.findByText("NO11")).toBeVisible();
    server.use(http.get("/api/member-aliases", () => HttpResponse.error(), { once: true }));
    await user.type(screen.getByRole("textbox", { name: "別名" }), "ポン太");
    await submitCreation();

    expect(await screen.findByText("最新の別名を取得できません")).toBeInTheDocument();
    expect(screen.getByText("NO11")).toBeInTheDocument();
    expect(screen.getByText("ポン太")).toBeInTheDocument();
    expect(screen.queryByText("別名の追加に失敗しました")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "別名を再読み込み" }));
    await waitFor(() =>
      expect(screen.queryByText("最新の別名を取得できません")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("ポン太")).toBeVisible();
  });

  it("rolls back a failed optimistic creation, preserves inputs for retry, and resets after success", async () => {
    const failedResponse = createDeferred();
    const submissions = failFirstCreation<CreateGameTitleRequest>(
      "/api/game-titles",
      failedResponse.promise,
    );
    renderPage();
    await screen.findByRole("radio", { name: "桃太郎電鉄2" });
    const dialog = await openGameTitleCreateDialog();
    const name = within(dialog).getByRole("textbox", { name: "作品名" });
    const layout = within(dialog).getByRole("combobox", { name: "読み取り方式" });
    await user.type(name, "再送作品");
    await selectOption(user, layout, "world");
    await submitCreation(within(dialog));
    expect(
      await screen.findByRole("radio", { name: "再送作品（追加中）", hidden: true }),
    ).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "追加中" })).toBeDisabled();
    failedResponse.resolve();

    expect(await within(dialog).findByRole("alert")).not.toBeEmptyDOMElement();
    expect(
      screen.queryByRole("radio", { name: /再送作品/u, hidden: true }),
    ).not.toBeInTheDocument();
    expect(name).toHaveValue("再送作品");
    expect(layout).toHaveTextContent("ワールド");
    await submitCreation(within(dialog));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(await screen.findByRole("radio", { name: "再送作品" })).toBeChecked();
    expect(submissions[0]).toEqual({
      key: expect.stringMatching(uuidV4),
      payload: { id: expect.stringMatching(uuidV4), name: "再送作品", layoutFamily: "world" },
    });
    expect(submissions).toEqual([submissions[0], submissions[0]]);

    const nextDialog = await openGameTitleCreateDialog();
    expect(within(nextDialog).getByRole("textbox", { name: "作品名" })).toHaveValue("");
    await user.type(within(nextDialog).getByRole("textbox", { name: "作品名" }), "次の作品");
    await submitCreation(within(nextDialog));
    await waitFor(() => expect(nextDialog).not.toBeInTheDocument());
    expect(await screen.findByRole("radio", { name: "次の作品" })).toBeChecked();
    expect(screen.getAllByRole("radio", { name: "再送作品" })).toHaveLength(1);
    expect(submissions).toHaveLength(3);
    expect(submissions[2]?.key).not.toBe(submissions[1]?.key);
    expect(submissions[2]?.payload.id).not.toBe(submissions[1]?.payload.id);
  });

  it("retains the confirmed creation and selection when the canonical list refresh fails", async () => {
    renderPage();
    await screen.findByRole("radio", { name: "桃太郎電鉄2" });
    server.use(http.get("/api/game-titles", () => HttpResponse.error(), { once: true }));
    const dialog = await openGameTitleCreateDialog();
    await user.type(within(dialog).getByRole("textbox", { name: "作品名" }), "保存済み作品");
    await submitCreation(within(dialog));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(await screen.findByText("最新の作品を取得できません")).toBeInTheDocument();
    expect(await screen.findByRole("radio", { name: "保存済み作品" })).toBeChecked();
    expect(screen.getByText("作品を追加しました")).toBeInTheDocument();
    expect(screen.queryByText("(追加中…)")).not.toBeInTheDocument();
  });

  it("publishes the confirmed title before refresh finishes and keeps it selected through reconciliation", async () => {
    const responseGate = createDeferred();
    const refreshStarted = createDeferred();
    const refreshGate = createDeferred();
    const initialGameTitle = mswState.gameTitles[0]!;
    let createdGameTitle: GameTitleResponse | undefined;
    queryClient.setQueryData(masterKeys.gameTitles.list(), { items: [initialGameTitle] });
    server.use(
      http.get("/api/game-titles", async () => {
        if (createdGameTitle) {
          refreshStarted.resolve();
          await refreshGate.promise;
        }
        return HttpResponse.json({
          items: createdGameTitle ? [initialGameTitle, createdGameTitle] : [initialGameTitle],
        });
      }),
      http.post("/api/game-titles", async ({ request }) => {
        const body = (await request.json()) as CreateGameTitleRequest;
        await responseGate.promise;
        createdGameTitle = {
          ...body,
          name: "桃鉄DX（正式名称）",
          createdAt: now,
          displayOrder: 2,
        };
        return HttpResponse.json(createdGameTitle);
      }),
    );

    renderPage();
    expect(await screen.findByRole("radio", { name: "桃太郎電鉄2" })).toBeChecked();
    const dialog = await openGameTitleCreateDialog();
    await user.type(within(dialog).getByRole("textbox", { name: "作品名" }), "桃鉄DX");
    await submitCreation(within(dialog));

    const pendingChoice = await screen.findByRole("radio", {
      name: "桃鉄DX（追加中）",
      hidden: true,
    });
    expect(pendingChoice).toBeDisabled();
    expect(pendingChoice).not.toBeChecked();
    expect(screen.getByRole("radio", { name: "桃太郎電鉄2", hidden: true })).toBeChecked();
    expect(within(dialog).getByRole("button", { name: "追加中" })).toBeDisabled();

    await act(async () => {
      responseGate.resolve();
      await refreshStarted.promise;
    });
    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "桃鉄DX（正式名称）", hidden: true })).toBeChecked();
    });
    expect(queryClient.getQueryData(masterKeys.gameTitles.list())).toEqual({
      items: [initialGameTitle, createdGameTitle],
    });
    expect(
      screen.queryByRole("radio", { name: "桃鉄DX（追加中）", hidden: true }),
    ).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "追加中" })).toBeDisabled();

    await act(async () => refreshGate.resolve());
    expect(await screen.findByRole("radio", { name: "桃鉄DX（正式名称）" })).toBeChecked();
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    expect(screen.queryByRole("dialog", { name: "作品を追加" })).not.toBeInTheDocument();
  });

  it("discards a cancelled title edit and locks its replacement until the save finishes", async () => {
    const response = createDeferred();
    const changes: unknown[] = [];
    server.use(
      http.patch("/api/game-titles/:id", async ({ params, request }) => {
        changes.push({
          id: params["id"],
          key: request.headers.get("Idempotency-Key"),
          body: await request.clone().json(),
        });
        await response.promise;
      }),
    );
    renderPage();
    expect(await screen.findByRole("radio", { name: "桃太郎電鉄2" })).toBeChecked();
    const editButton = screen.getByRole("button", { name: "作品を編集" });
    await user.click(editButton);
    const dialog = screen.getByRole("dialog", { name: "作品を編集" });
    await user.type(within(dialog).getByRole("textbox", { name: "作品名" }), "保存しない変更");
    await user.click(within(dialog).getByRole("button", { name: "キャンセル" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(changes).toEqual([]);
    expect(editButton).toHaveFocus();

    await user.click(editButton);
    const nameInput = screen.getByRole("textbox", { name: "作品名" });
    expect(nameInput).toHaveValue("桃太郎電鉄2");
    await user.clear(nameInput);
    await user.type(nameInput, "桃太郎電鉄2 DX");
    await user.click(screen.getByRole("button", { name: "保存" }));
    try {
      await waitFor(() => expect(changes).toHaveLength(1));
      expect(nameInput).toBeDisabled();
      expect(screen.getByRole("button", { name: "キャンセル" })).toBeDisabled();
    } finally {
      response.resolve();
    }
    expect(await screen.findByRole("radio", { name: "桃太郎電鉄2 DX" })).toBeChecked();
    expect(changes).toEqual([
      {
        id: "gt_momotetsu_2",
        key: expect.stringMatching(uuidV4),
        body: { name: "桃太郎電鉄2 DX", layoutFamily: "momotetsu_2" },
      },
    ]);
  });

  it("keeps a referenced title after deletion fails and clears the error on dismissal", async () => {
    server.use(
      http.delete("/api/game-titles/:id", () =>
        HttpResponse.json(
          {
            code: "CONFLICT",
            detail: "作品は試合から参照されています。",
            status: 409,
            title: "Conflict",
            type: "about:blank",
          },
          { status: 409 },
        ),
      ),
    );
    renderPage();

    await screen.findByRole("radio", { name: "桃太郎電鉄2" });
    await user.click(screen.getByRole("button", { name: "作品を削除" }));
    await user.click(screen.getByRole("button", { name: "削除" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "保存済みの状態が変わっています。内容を確認して、もう一度実行してください。",
    );
    await user.click(screen.getByRole("button", { name: "キャンセル" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "桃太郎電鉄2" })).toBeChecked();
  });

  it("selects the next title after confirmed deletion even if the directory cannot refresh", async () => {
    mswState.gameTitles.push({
      ...mswState.gameTitles[0]!,
      id: "another-title",
      name: "あたらしい作品",
    });
    renderPage();
    expect(await screen.findByRole("radio", { name: "あたらしい作品" })).toBeChecked();
    server.use(http.get("/api/game-titles", () => HttpResponse.error()));
    // With tied display orders, the first title and its action are ordered by Japanese name.
    const [firstDelete] = screen.getAllByRole("button", { name: "作品を削除" });
    await user.click(firstDelete!);
    const confirmation = screen.getByRole("alertdialog", { name: "作品を削除しますか？" });
    expect(confirmation).toHaveTextContent("あたらしい作品 を削除します");
    await user.click(within(confirmation).getByRole("button", { name: "削除" }));
    expect(await screen.findByText("最新の作品を取得できません")).toBeVisible();
    expect(screen.queryByRole("radio", { name: "あたらしい作品" })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "桃太郎電鉄2" })).toBeChecked();
  });

  it("discards a cancelled alias edit before deleting the original entry", async () => {
    renderPage("/admin/masters?tab=aliases");
    expect(await screen.findByText("NO11")).toBeVisible();
    const edit = screen.getByRole("button", { name: "別名を編集" });
    await user.click(edit);
    const dialog = screen.getByRole("dialog", { name: "別名を編集" });
    await user.type(within(dialog).getByRole("textbox", { name: "別名" }), "保存しない変更");
    await user.click(within(dialog).getByRole("button", { name: "キャンセル" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(edit).toHaveFocus();
    await user.click(edit);
    const reopened = screen.getByRole("dialog", { name: "別名を編集" });
    expect(within(reopened).getByRole("textbox", { name: "別名" })).toHaveValue("NO11");
    await user.click(within(reopened).getByRole("button", { name: "キャンセル" }));
    await waitFor(() => expect(reopened).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "別名を削除" }));
    const confirm = screen.getByRole("alertdialog", { name: "別名を削除しますか？" });
    expect(confirm).toHaveAccessibleDescription(/NO11/u);
    await user.click(within(confirm).getByRole("button", { name: "削除" }));
    await waitFor(() => expect(screen.queryByText("NO11")).not.toBeInTheDocument());
    expect(mswState.memberAliases).toEqual([]);
  });

  it.each(["aliases", "notifications", "accounts"])(
    "rejects the operator's %s URL without mounting or reading that panel",
    async (tab) => {
      mswState.loginAccounts.find((account) => account.accountId === testDevUserAccountId)!.role =
        "operator";
      const forbiddenReads: string[] = [];
      server.use(
        ...["/api/member-aliases", notificationPath, "/api/admin/login-accounts"].map((path) =>
          http.get(path, () => {
            forbiddenReads.push(path);
            return HttpResponse.json({ items: [] });
          }),
        ),
      );
      queryClient.setQueryData(adminAccountKeys.all(), { items: mswState.loginAccounts });
      renderPage(`/admin/masters?tab=${tab}`);
      expect(await screen.findByText("この設定項目は管理者専用です。")).toBeVisible();
      await screen.findByRole("tab", { name: "作品・マップ・シーズン" });
      for (const name of ["アカウント", "通知", "メンバー名寄せ"]) {
        expect(screen.queryByRole("tab", { name })).not.toBeInTheDocument();
      }
      expect(
        screen.queryByRole("table", { name: "登録アカウントとログイン・ロール" }),
      ).not.toBeInTheDocument();
      expect(screen.queryAllByRole("tab", { selected: true })).toHaveLength(0);
      expect(forbiddenReads).toEqual([]);
      await user.click(screen.getByRole("tab", { name: "作品・マップ・シーズン" }));
      await screen.findByRole("radio", { name: "桃太郎電鉄2" });
      expect(screen.queryByRole("button", { name: "作品を追加" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "作品を編集" })).not.toBeInTheDocument();
      expect(await screen.findByRole("button", { name: "マップを編集" })).toBeEnabled();
      expect(forbiddenReads).toEqual([]);
    },
  );

  it("keeps map input and ends the title dialog when admin becomes operator", async () => {
    renderPage();
    const mapSection = await findMasterPanel("マップ");
    const mapName = mapSection.getByRole("textbox", { name: "名称" });
    await waitFor(() => expect(mapName).toBeEnabled());
    await user.type(mapName, "継続する入力");
    expect(mapName).toHaveValue("継続する入力");
    const dialog = await openGameTitleCreateDialog();
    await user.type(within(dialog).getByRole("textbox", { name: "作品名" }), "終了する入力");
    await changeRole("operator");
    expect(screen.queryByRole("dialog", { name: "作品を追加" })).not.toBeInTheDocument();
    const current = await findMasterPanel("マップ");
    expect(current.getByRole("textbox", { name: "名称" })).toHaveValue("継続する入力");
    expect(screen.queryByRole("tab", { name: "メンバー名寄せ" })).not.toBeInTheDocument();
  });

  it("releases native Back after a pending notification save loses permission and ignores its late completion", async () => {
    const { router, response, read } = await startNotificationSave();
    await act(async () => {
      await router.navigate(-1);
    });
    expect(router.state.location.pathname).toBe("/admin/masters");
    await changeRole("operator");
    expect(router.state.location.pathname).toBe("/admin/masters");
    await act(async () => {
      await router.navigate(-1);
    });
    expect(await screen.findByRole("heading", { name: "試合へ移動しました" })).toBeVisible();
    await act(async () => response.resolve());
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(read).toHaveBeenCalledOnce();
    expect(queryClient.getQueryData(notificationSettingsKeys.all())).toBeUndefined();
  });

  it("does not let an old admin save erase a new notification draft after permission is restored", async () => {
    const { response, read, saved } = await startNotificationSave();
    await changeRole("operator");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    await changeRole("admin");
    expect(await screen.findByRole("checkbox", { name: "OCR完了" })).not.toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "分析完了" }));
    await user.click(screen.getByRole("button", { name: "保存" }));
    const confirmation = screen.getByRole("alertdialog", { name: "通知をOFFにして保存しますか？" });
    const readsBeforeCompletion = read.mock.calls.length;
    await act(async () => response.resolve());
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(confirmation).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "分析完了", hidden: true })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "OCR完了", hidden: true })).not.toBeChecked();
    expect(queryClient.getQueryData(notificationSettingsKeys.all())).toEqual(saved);
    expect(read).toHaveBeenCalledTimes(readsBeforeCompletion);
  });
});
