import { QueryClientProvider } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { beforeEach, describe, expect, it } from "vitest";

import { AccountSettingsPanel } from "@/features/masters/accounts/AccountSettingsPanel";
import { useAccountSettings } from "@/features/masters/accounts/useAccountSettings";
import type {
  CreateLoginAccountRequest,
  UpdateLoginAccountRequest,
} from "@/shared/api/adminAccounts";
import { adminAccountKeys } from "@/shared/api/queryKeys";
import { getAuthorization } from "@/shared/auth/authorizationQueryAdapter";
import { setDevUser, testDevUserAccountId } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { findEnabledButton } from "@/test/findEnabledButton";
import { mswState } from "@/test/msw/fixtures";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { selectOption } from "@/test/selectOption";
import { uuidV4 } from "@/test/uuid";

setupMsw();

let queryClient: QueryClient;
let user: ReturnType<typeof userEvent.setup>;

function AccountSettingsHarness() {
  const settings = useAccountSettings();
  return <AccountSettingsPanel settings={settings} />;
}

function renderPage() {
  return render(
    <QueryClientProvider client={queryClient}>
      <AccountSettingsHarness />
    </QueryClientProvider>,
  );
}

async function openCreateDialog() {
  await user.click(await findEnabledButton("アカウントを追加"));
  const dialog = screen.getByRole("dialog", { name: "アカウントを追加" });
  const form = within(dialog);
  return {
    dialog,
    discordId: form.getByRole("textbox", { name: /DiscordユーザーID/u }),
    displayName: form.getByRole("textbox", { name: /表示名/u }),
    player: form.getByRole("combobox", { name: "紐づくプレーヤー" }),
    loginEnabled: form.getByRole("checkbox", { name: "ログイン許可" }),
    roleSelect: form.getByRole("combobox", { name: "ロール" }),
    submit: form.getByRole("button", { name: "追加" }),
  };
}

describe("AccountSettingsPanel", () => {
  beforeEach(() => {
    setDevUser();
    queryClient = createTestQueryClient();
    user = userEvent.setup();
  });

  it("creates an admin without a player link only after changing the default role", async () => {
    renderPage();
    const form = await openCreateDialog();
    expect(form.player).toHaveTextContent("試合参加者に紐づけない");
    expect(form.loginEnabled).toBeChecked();
    expect(form.roleSelect).toHaveTextContent("一般");
    await user.type(form.discordId, "999000111222333444");
    await user.type(form.displayName, "監査ユーザー");
    await selectOption(user, form.roleSelect, "admin");
    await user.click(form.submit);
    await waitFor(() => expect(form.dialog).not.toBeInTheDocument());

    const row = within(await screen.findByRole("row", { name: /監査ユーザー/u }));
    expect(row.getByText("999000111222333444")).toBeVisible();
    expect(row.getByText("管理者")).toBeVisible();
    expect(row.getByText("ログイン許可")).toBeVisible();
    const saved = mswState.loginAccounts.find(
      (account) => account.discordUserId === "999000111222333444",
    );
    expect(saved).toMatchObject({ role: "admin", loginEnabled: true });
    expect(saved?.playerMemberId).toBeUndefined();
  });

  it("retains every creation field after failure, retries unchanged, and resets after success", async () => {
    const submissions: Array<{ key: string | null; payload: CreateLoginAccountRequest }> = [];
    const failedResponse = createDeferred();
    server.use(
      http.post("/api/admin/login-accounts", async ({ request }) => {
        const payload = (await request.clone().json()) as CreateLoginAccountRequest;
        submissions.push({ key: request.headers.get("Idempotency-Key"), payload });
        if (submissions.length === 1) {
          await failedResponse.promise;
          return HttpResponse.json({ detail: "temporarily unavailable" }, { status: 503 });
        }
        return undefined;
      }),
    );
    renderPage();
    const { dialog, discordId, displayName, player, loginEnabled, roleSelect, submit } =
      await openCreateDialog();
    await user.type(discordId, "999000111222333444");
    await user.type(displayName, "再送ユーザー");
    await selectOption(user, player, "member_ponta");
    await user.click(loginEnabled);
    await selectOption(user, roleSelect, "operator");
    await user.click(submit);
    try {
      const pending = await within(dialog).findByRole("button", { name: "追加中" });
      expect(pending).toBeDisabled();
      expect(within(dialog).getByRole("button", { name: "キャンセル" })).toBeDisabled();
      await user.click(pending);
    } finally {
      failedResponse.resolve();
    }

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "アカウントを追加できません",
    );
    expect(submissions).toHaveLength(1);
    expect(discordId).toHaveValue("999000111222333444");
    expect(displayName).toHaveValue("再送ユーザー");
    expect(player).toHaveTextContent("ぽんた");
    expect(loginEnabled).not.toBeChecked();
    expect(roleSelect).toHaveTextContent("運用担当");

    const retry = await findEnabledButton("追加", within(dialog));
    await user.click(retry);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    const row = within(await screen.findByRole("row", { name: /再送ユーザー/u }));
    expect(row.getByText("運用担当")).toBeVisible();
    await findEnabledButton("ログイン許可", row);
    expect(submissions).toHaveLength(2);
    expect(submissions[0]?.key).toMatch(uuidV4);
    expect(submissions[1]).toEqual(submissions[0]);
    expect(submissions[1]?.payload).toEqual({
      discordUserId: "999000111222333444",
      displayName: "再送ユーザー",
      role: "operator",
      loginEnabled: false,
      playerMemberId: "member_ponta",
    });

    const next = await openCreateDialog();
    expect(next.discordId).toHaveValue("");
    expect(next.displayName).toHaveValue("");
    expect(next.player).toHaveTextContent("試合参加者に紐づけない");
    expect(next.loginEnabled).toBeChecked();
    expect(next.roleSelect).toHaveTextContent("一般");
    expect(within(next.dialog).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("blocks duplicate new submissions while an obsolete creation waits across demotion and regrant", async () => {
    const oldResponse = createDeferred();
    const newResponse = createDeferred();
    const submissions: Array<{ key: string | null; payload: CreateLoginAccountRequest }> = [];
    server.use(
      http.post("/api/admin/login-accounts", async ({ request }) => {
        const payload = (await request.clone().json()) as CreateLoginAccountRequest;
        submissions.push({ key: request.headers.get("Idempotency-Key"), payload });
        await (submissions.length === 1 ? oldResponse : newResponse).promise;
      }),
    );
    renderPage();
    const old = await openCreateDialog();
    await user.type(old.discordId, "999000111222333444");
    await user.type(old.displayName, "以前の追加");
    await user.click(old.submit);
    await waitFor(() => expect(submissions).toHaveLength(1));
    expect(submissions[0]?.payload).toEqual({
      discordUserId: "999000111222333444",
      displayName: "以前の追加",
      role: "user",
      loginEnabled: true,
    });

    const account = mswState.loginAccounts.find(
      (entry) => entry.accountId === testDevUserAccountId,
    )!;
    account.role = "operator";
    await act(() => getAuthorization(queryClient, testDevUserAccountId).recheck());
    await waitFor(() => expect(old.dialog).not.toBeInTheDocument());
    account.role = "admin";
    await act(() => getAuthorization(queryClient, testDevUserAccountId).recheck());
    const next = await openCreateDialog();
    await user.type(next.discordId, "999000111222333445");
    await user.type(next.displayName, "新しい追加");
    await selectOption(user, next.roleSelect, "operator");
    try {
      await user.dblClick(next.submit);
      expect(within(next.dialog).getByRole("button", { name: "追加中" })).toBeDisabled();
      expect(submissions).toHaveLength(1);

      await act(async () => oldResponse.resolve());
      await waitFor(() => expect(submissions).toHaveLength(2));
      expect(within(next.dialog).getByRole("button", { name: "追加中" })).toBeDisabled();
      expect(next.displayName).toHaveValue("新しい追加");
      await user.click(within(next.dialog).getByRole("button", { name: "追加中" }));
    } finally {
      oldResponse.resolve();
      newResponse.resolve();
    }
    expect(await screen.findByRole("rowheader", { name: "新しい追加" })).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "アカウントを追加" })).not.toBeInTheDocument(),
    );
    expect(submissions).toHaveLength(2);
    expect(submissions[1]?.key).toMatch(uuidV4);
    expect(submissions[1]?.key).not.toBe(submissions[0]?.key);
    expect(submissions[1]?.payload).toEqual({
      discordUserId: "999000111222333445",
      displayName: "新しい追加",
      role: "operator",
      loginEnabled: true,
    });
  });

  it("shows permissions only after the update is confirmed and retains them through a failed list refresh", async () => {
    const response = createDeferred();
    const submissions: UpdateLoginAccountRequest[] = [];
    renderPage();
    const row = await screen.findByRole("row", { name: /いーゆー/u });
    server.use(
      http.get("/api/admin/login-accounts", () => HttpResponse.error()),
      http.patch("/api/admin/login-accounts/account_eu", async ({ request }) => {
        submissions.push((await request.clone().json()) as UpdateLoginAccountRequest);
        await response.promise;
      }),
    );
    await user.click(within(row).getByRole("button", { name: "ロール変更" }));
    const dialog = screen.getByRole("alertdialog", { name: "ロールを変更しますか？" });
    expect(within(dialog).getByRole("button", { name: "変更する" })).toBeDisabled();
    await selectOption(user, within(dialog).getByRole("combobox", { name: "ロール" }), "admin");
    await user.click(within(dialog).getByRole("button", { name: "変更する" }));
    expect(within(row).getByText("一般")).toBeInTheDocument();
    expect(within(row).queryByText("管理者")).not.toBeInTheDocument();
    expect(await within(dialog).findByRole("button", { name: "更新中…" })).toBeDisabled();
    response.resolve();

    expect(await screen.findByText("最新のアカウント情報を取得できません")).toBeInTheDocument();
    expect(submissions).toEqual([{ role: "admin" }]);
    const updatedRow = within(screen.getByRole("row", { name: /いーゆー/u }));
    expect(updatedRow.getByText("管理者")).toBeVisible();
    expect(updatedRow.queryByText("一般")).not.toBeInTheDocument();
    expect(updatedRow.getByRole("button", { name: "ロール変更" })).toBeEnabled();
  });

  it("retains the selected role after a last-admin rejection without changing the saved role", async () => {
    const submissions: UpdateLoginAccountRequest[] = [];
    server.use(
      http.patch("/api/admin/login-accounts/account_ponta", async ({ request }) => {
        submissions.push((await request.clone().json()) as UpdateLoginAccountRequest);
      }),
    );
    renderPage();
    const row = await screen.findByRole("row", { name: /ぽんた/u });
    await user.click(within(row).getByRole("button", { name: "ロール変更" }));
    const dialog = screen.getByRole("alertdialog", { name: "ロールを変更しますか？" });
    const roleSelect = within(dialog).getByRole("combobox", { name: "ロール" });
    await selectOption(user, roleSelect, "operator");
    await user.click(within(dialog).getByRole("button", { name: "変更する" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "ログイン可能な管理者を1人以上残してください。",
    );
    expect(roleSelect).toHaveTextContent("運用担当");
    expect(within(row).getByText("管理者")).toBeInTheDocument();
    expect(submissions).toEqual([{ role: "operator" }]);
    expect(
      mswState.loginAccounts.find((account) => account.accountId === testDevUserAccountId),
    ).toMatchObject({
      role: "admin",
      loginEnabled: true,
    });
    await user.click(within(dialog).getByRole("button", { name: "キャンセル" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await user.click(within(row).getByRole("button", { name: "ロール変更" }));
    const reopened = screen.getByRole("alertdialog", { name: "ロールを変更しますか？" });
    expect(within(reopened).getByRole("combobox", { name: "ロール" })).toHaveTextContent("管理者");
    expect(within(reopened).getByRole("button", { name: "変更する" })).toBeDisabled();
  });

  it("does not show a cached list error while refetching the account list", async () => {
    await queryClient
      .fetchQuery({
        queryKey: adminAccountKeys.all(),
        queryFn: async () => {
          throw new Error("cached account error");
        },
      })
      .catch(() => undefined);

    const response = createDeferred();
    server.use(
      http.get("/api/admin/login-accounts", async () => {
        await response.promise;
      }),
    );
    renderPage();
    try {
      expect(await screen.findByRole("status", { name: "アカウントを読み込み中" })).toBeVisible();
      expect(screen.queryByRole("button", { name: "再読み込み" })).not.toBeInTheDocument();
    } finally {
      response.resolve();
    }
    expect(await screen.findByRole("rowheader", { name: "いーゆー" })).toBeVisible();
  });

  it("keeps cached empty data distinct from an initial failure and retries as a stale state", async () => {
    queryClient.setQueryData(adminAccountKeys.all(), { items: [] });
    server.use(http.get("/api/admin/login-accounts", () => HttpResponse.error(), { once: true }));
    renderPage();

    expect(await screen.findByText("最新のアカウント情報を取得できません")).toBeInTheDocument();
    expect(
      screen.getByText("前回取得時点では登録されたアカウントがありません"),
    ).toBeInTheDocument();
    expect(screen.queryByText("アカウントを読み込めません")).not.toBeInTheDocument();
    const retryButton = screen.getByRole("button", { name: "再読み込み" });
    expect(screen.getByRole("button", { name: "アカウントを追加" })).toBeEnabled();

    await user.click(retryButton);

    expect(await screen.findByRole("rowheader", { name: "いーゆー" })).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByText("最新のアカウント情報を取得できません")).not.toBeInTheDocument(),
    );
  });
});
