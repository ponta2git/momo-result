import { QueryClientProvider } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { beforeEach, describe, expect, it } from "vitest";

import { NotificationSettingsPanel } from "@/features/masters/notifications/NotificationSettingsPanel";
import { useNotificationSettingsEditor } from "@/features/masters/notifications/useNotificationSettingsEditor";
import type {
  NotificationSettings,
  NotificationSettingsUpdate,
} from "@/shared/api/notificationSettings";
import { notificationSettingsKeys } from "@/shared/api/queryKeys";
import { getAuthorization } from "@/shared/auth/authorizationQueryAdapter";
import { setDevUser } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { uuidV4 } from "@/test/uuid";

setupMsw();

const path = "/api/admin/notification-settings";
let queryClient: QueryClient;
let user: ReturnType<typeof userEvent.setup>;
let saved: NotificationSettings;

function NotificationSettingsHarness() {
  const editor = useNotificationSettingsEditor();
  return <NotificationSettingsPanel editor={editor} />;
}

function renderPage() {
  return render(
    <QueryClientProvider client={queryClient}>
      <NotificationSettingsHarness />
    </QueryClientProvider>,
  );
}

function expectSaved(ocr: "ON" | "OFF", analysis: "ON" | "OFF") {
  expect(
    within(screen.getByLabelText("OCR完了の保存済み設定")).getByRole("definition"),
  ).toHaveTextContent(ocr);
  expect(
    within(screen.getByLabelText("分析完了の保存済み設定")).getByRole("definition"),
  ).toHaveTextContent(analysis);
}

function problem(status: number, code: string) {
  return HttpResponse.json(
    { type: "about:blank", title: "Failed", detail: "private error", status, code },
    { status },
  );
}

async function chooseOcrOff() {
  await user.click(await screen.findByRole("checkbox", { name: "OCR完了" }));
  await user.click(screen.getByRole("button", { name: "保存" }));
  return screen.getByRole("alertdialog", { name: "通知をOFFにして保存しますか？" });
}

async function confirmOff() {
  await user.click(screen.getByRole("button", { name: "OFFにして保存" }));
}

describe("NotificationSettingsPanel", () => {
  beforeEach(() => {
    queryClient = createTestQueryClient();
    user = userEvent.setup();
    setDevUser();
    saved = {
      ocrCompleted: { enabled: true, generation: "0" },
      analysisCompleted: { enabled: true, generation: "0" },
    };
    server.use(http.get(path, () => HttpResponse.json(structuredClone(saved))));
  });

  it("shows no defaults while loading or after failure, and recovers the saved choices on retry", async () => {
    const loaded = createDeferred();
    saved.ocrCompleted.enabled = false;
    server.use(
      http.get(
        path,
        async () => {
          await loaded.promise;
          return problem(503, "DEPENDENCY_FAILED");
        },
        { once: true },
      ),
    );
    renderPage();
    expect(screen.getByRole("status", { name: "通知設定を読み込み中" })).toBeVisible();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    loaded.resolve();
    expect(await screen.findByText("通知設定を読み込めません")).toBeVisible();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "現在の設定を読み込む" }));
    expect(await screen.findByRole("checkbox", { name: "OCR完了" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "分析完了" })).toBeChecked();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "通知する種類" })).toHaveFocus(),
    );
  });

  it("saves both choices only after confirmation, with exact generations and one pending request", async () => {
    const committed = createDeferred();
    const submissions: Array<{
      body: NotificationSettingsUpdate;
      key: string | null;
      csrf: string | null;
    }> = [];
    saved.ocrCompleted.generation = "9007199254740993";
    server.use(
      http.put(path, async ({ request }) => {
        submissions.push({
          body: (await request.json()) as NotificationSettingsUpdate,
          key: request.headers.get("Idempotency-Key"),
          csrf: request.headers.get("X-CSRF-Token"),
        });
        await committed.promise;
        saved = {
          ocrCompleted: { enabled: false, generation: "9007199254740994" },
          analysisCompleted: { enabled: false, generation: "1" },
        };
        return HttpResponse.json(saved);
      }),
    );
    renderPage();
    await user.click(await screen.findByRole("checkbox", { name: "OCR完了" }));
    await user.click(screen.getByRole("checkbox", { name: "分析完了" }));
    expect(submissions).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "保存" }));
    const dialog = screen.getByRole("alertdialog");
    const summary = within(dialog).getByLabelText("保存する通知設定");
    expect(
      within(summary)
        .getAllByRole("definition")
        .map((item) => item.textContent),
    ).toEqual(["OFF", "OFF"]);
    await user.click(within(dialog).getByRole("button", { name: "キャンセル" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "保存" })).toHaveFocus());
    expect(submissions).toHaveLength(0);
    expect(screen.getByRole("checkbox", { name: "OCR完了" })).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "保存" }));
    await confirmOff();
    await waitFor(() => expect(submissions).toHaveLength(1));
    expect(screen.getByLabelText("OCR完了")).toBeDisabled();
    expect(screen.getByLabelText("分析完了")).toBeDisabled();
    expect(screen.queryByText("通知設定を保存しました。")).not.toBeInTheDocument();
    expect(submissions[0]).toEqual({
      body: {
        ocrCompleted: { enabled: false, expectedGeneration: "9007199254740993" },
        analysisCompleted: { enabled: false, expectedGeneration: "0" },
      },
      key: expect.any(String),
      csrf: "dev",
    });
    await act(async () => committed.resolve());
    expect(await screen.findByText("通知設定を保存しました。")).toBeInTheDocument();
    expectSaved("OFF", "OFF");
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "通知する種類" })).toHaveFocus(),
    );
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  });

  it("distinguishes saved values from edits and discards both choices without saving", async () => {
    renderPage();
    await user.click(await screen.findByRole("checkbox", { name: "OCR完了" }));
    expectSaved("ON", "ON");
    await user.click(screen.getByRole("button", { name: "保存" }));
    const dialog = screen.getByRole("alertdialog");
    const summary = within(dialog).getByLabelText("保存する通知設定");
    expect(
      within(summary)
        .getAllByRole("definition")
        .map((item) => item.textContent),
    ).toEqual(["OFF", "ON"]);
    await user.click(within(dialog).getByRole("button", { name: "キャンセル" }));
    await user.click(screen.getByRole("checkbox", { name: "分析完了" }));
    await user.click(screen.getByRole("button", { name: "変更を破棄" }));
    expect(screen.getByRole("checkbox", { name: "OCR完了" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "分析完了" })).toBeChecked();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(screen.queryByText("未保存の変更があります")).not.toBeInTheDocument();
  });

  it.each(["admin", "operator"] as const)(
    "accepts a confirmed save only when an authorization recheck retains admin access (%s)",
    async (role) => {
      const submitted = createDeferred();
      const committed = createDeferred();
      const permissionReadStarted = createDeferred();
      const permissionChecked = createDeferred();
      const submissions: NotificationSettingsUpdate[] = [];
      let reads = 0;
      server.use(
        http.get(path, () => {
          reads += 1;
          return HttpResponse.json(structuredClone(saved));
        }),
        http.put(path, async ({ request }) => {
          submissions.push((await request.json()) as NotificationSettingsUpdate);
          submitted.resolve();
          await committed.promise;
          saved.ocrCompleted = { enabled: false, generation: "1" };
          return HttpResponse.json(structuredClone(saved));
        }),
      );
      renderPage();
      await chooseOcrOff();
      await confirmOff();
      await submitted.promise;
      server.use(
        http.get("/api/auth/me", async () => {
          permissionReadStarted.resolve();
          await permissionChecked.promise;
          return HttpResponse.json({ accountId: "account_ponta", displayName: "ぽんた", role });
        }),
      );
      const authorization = getAuthorization(queryClient, "account_ponta");
      let recheck: Promise<void> | undefined;
      act(() => {
        recheck = authorization.recheck();
      });
      await permissionReadStarted.promise;
      await act(async () => committed.resolve());
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      expectSaved("ON", "ON");
      expect(screen.getByRole("checkbox", { name: "OCR完了" })).toBeDisabled();
      expect(screen.queryByText("通知設定を保存しました。")).not.toBeInTheDocument();
      expect(reads).toBe(1);

      await act(async () => {
        permissionChecked.resolve();
        await recheck;
      });
      if (role === "admin") {
        expect(await screen.findByText("通知設定を保存しました。")).toBeInTheDocument();
        expectSaved("OFF", "ON");
        await waitFor(() =>
          expect(screen.getByRole("checkbox", { name: "OCR完了" })).toBeEnabled(),
        );
        expect(queryClient.getQueryData(notificationSettingsKeys.all())).toEqual(saved);
      } else {
        await waitFor(() =>
          expect(queryClient.getQueryData(notificationSettingsKeys.all())).toBeUndefined(),
        );
        expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
        expect(screen.queryByText("通知設定を保存しました。")).not.toBeInTheDocument();
        expect(reads).toBe(1);
      }
      expect(submissions).toEqual([
        {
          ocrCompleted: { enabled: false, expectedGeneration: "0" },
          analysisCompleted: { enabled: true, expectedGeneration: "0" },
        },
      ]);
    },
  );

  it("keeps saved choices visible and reports reconciliation in the completion slot", async () => {
    const committed = createDeferred();
    const reconciled = createDeferred();
    saved.ocrCompleted.enabled = false;
    server.use(
      http.put(path, async () => {
        await committed.promise;
        saved.ocrCompleted = { enabled: true, generation: "1" };
        server.use(
          http.get(path, async () => {
            await reconciled.promise;
            return HttpResponse.json(saved);
          }),
        );
        return HttpResponse.json(saved);
      }),
    );
    renderPage();
    await user.click(await screen.findByRole("checkbox", { name: "OCR完了" }));
    expect(screen.getByRole("status")).toHaveTextContent("未保存の変更があります");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByRole("button", { name: "保存中" })).toBeDisabled();
    expect(screen.queryByText("未保存の変更があります")).not.toBeInTheDocument();
    await act(async () => committed.resolve());
    expect(await screen.findByText("通知設定を保存しました。")).toBeInTheDocument();
    expectSaved("ON", "ON");
    expect(screen.getByRole("checkbox", { name: "OCR完了" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("保存済みの設定を確認しています。");
    await act(async () => reconciled.resolve());
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "OCR完了" })).toBeEnabled());
    expect(screen.getByRole("status")).toHaveTextContent(/^通知設定を保存しました。$/u);
  });

  it("retains a rejected form and reuses its idempotency key for the same retry", async () => {
    const submissions: Array<{ key: string | null; body: NotificationSettingsUpdate }> = [];
    server.use(
      http.put(path, async ({ request }) => {
        submissions.push({
          key: request.headers.get("Idempotency-Key"),
          body: (await request.json()) as NotificationSettingsUpdate,
        });
        if (submissions.length === 1) return problem(429, "TOO_MANY_REQUESTS");
        saved.ocrCompleted = { enabled: false, generation: "1" };
        return HttpResponse.json(saved);
      }),
    );
    renderPage();
    await chooseOcrOff();
    await confirmOff();
    expect(await screen.findByText(/保存できませんでした/u)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "OCR完了" })).not.toBeChecked();
    expectSaved("ON", "ON");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await confirmOff();
    expect(await screen.findByText("通知設定を保存しました。")).toBeInTheDocument();
    expect(submissions[0]?.key).toMatch(uuidV4);
    expect(submissions).toEqual([submissions[0], submissions[0]]);
  });

  it("reconciles an unknown committed outcome without claiming failure or silently retrying", async () => {
    let writes = 0;
    server.use(
      http.put(path, () => {
        writes += 1;
        saved.ocrCompleted = { enabled: false, generation: "1" };
        return HttpResponse.error();
      }),
    );
    renderPage();
    await chooseOcrOff();
    await confirmOff();
    expect(await screen.findByText(/保存結果を確認できません/u)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    expectSaved("ON", "ON");
    await user.click(screen.getByRole("button", { name: "現在の設定を読み込んで選び直す" }));
    await waitFor(() => expectSaved("OFF", "ON"));
    expect(writes).toBe(1);
    expect(screen.getByRole("checkbox", { name: "OCR完了" })).not.toBeChecked();
    expect(screen.queryByText("未保存の変更があります")).not.toBeInTheDocument();
  });

  it("keeps the edit's original generations when cache changes, then requires explicit conflict resolution", async () => {
    const submissions: NotificationSettingsUpdate[] = [];
    server.use(
      http.put(path, async ({ request }) => {
        submissions.push((await request.json()) as NotificationSettingsUpdate);
        return problem(409, "NOTIFICATION_SETTINGS_VERSION_CONFLICT");
      }),
    );
    renderPage();
    await user.click(await screen.findByRole("checkbox", { name: "OCR完了" }));
    saved.analysisCompleted = { enabled: false, generation: "1" };
    act(() => {
      queryClient.setQueryData(notificationSettingsKeys.all(), structuredClone(saved));
    });
    expect(screen.getByRole("checkbox", { name: "分析完了" })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "保存" }));
    await confirmOff();
    expect(await screen.findByText(/通知設定が別の画面で更新されています/u)).toBeInTheDocument();
    expect(submissions).toEqual([
      {
        ocrCompleted: { enabled: false, expectedGeneration: "0" },
        analysisCompleted: { enabled: true, expectedGeneration: "0" },
      },
    ]);
    server.use(http.get(path, () => problem(503, "DEPENDENCY_FAILED"), { once: true }));
    await user.click(screen.getByRole("button", { name: "現在の設定を読み込んで選び直す" }));
    expect(await screen.findByText(/最後に確認できた保存内容/u)).toHaveTextContent(
      "編集中の選択は保持しています。",
    );
    const notices = screen.getAllByRole("status").filter((notice) => notice.textContent);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toHaveTextContent("通知設定が別の画面で更新されています");
    expect(screen.getByRole("checkbox", { name: "OCR完了" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "分析完了" })).toBeChecked();
    expectSaved("ON", "OFF");
    const retry = within(notices[0]!).getByRole("button", {
      name: "現在の設定を読み込んで選び直す",
    });
    expect(retry).toBeEnabled();
    await user.click(retry);
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "OCR完了" })).toBeChecked());
    expect(screen.getByRole("checkbox", { name: "分析完了" })).not.toBeChecked();
  });

  it("reports a saved mutation separately from a failed refresh", async () => {
    server.use(
      http.put(path, () => {
        saved.ocrCompleted = { enabled: false, generation: "1" };
        server.use(http.get(path, () => problem(503, "DEPENDENCY_FAILED")));
        return HttpResponse.json(saved);
      }),
    );
    renderPage();
    await chooseOcrOff();
    await confirmOff();
    expect(await screen.findByText("通知設定を保存しました。")).toBeInTheDocument();
    expect(await screen.findByText("現在の設定を確認できません")).toBeInTheDocument();
    expectSaved("OFF", "ON");
    expect(screen.queryByText(/保存できませんでした/u)).not.toBeInTheDocument();
    const reloaded = createDeferred();
    server.use(
      http.get(path, async () => {
        await reloaded.promise;
        return HttpResponse.json(saved);
      }),
    );
    const retry = screen.getByRole("button", { name: "現在の設定を読み込む" });
    await user.click(retry);
    expect(screen.getByText("現在の設定を確認できません")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "読み込み中" })).toBeDisabled();
    expectSaved("OFF", "ON");
    await act(async () => reloaded.resolve());
    await waitFor(() =>
      expect(screen.queryByText("現在の設定を確認できません")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("heading", { name: "通知する種類" })).toHaveFocus();
  });
});
