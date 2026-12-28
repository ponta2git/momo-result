import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { describe, expect, it, vi } from "vitest";

import { SeriesAnalysisSettlementPanel } from "@/features/seriesAnalysisAdmin/SeriesAnalysisSettlementPanel";
import type { InsightCharge, SettlementCommand } from "@/shared/api/seriesInsightSettlements";
import { getAuthorization } from "@/shared/auth/authorizationQueryAdapter";
import { AppMotionProvider } from "@/shared/ui/motion/AppMotionProvider";
import { setDevUser, testDevUserAccountId } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { mswState } from "@/test/msw/fixtures";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";

setupMsw();

const path = "/api/admin/series-analysis/insights/settlements";
const title = "gt_momotetsu_2";
const charge: InsightCharge = {
  attemptRef: "b".repeat(64),
  gameTitleName: "桃鉄2",
  memberName: "青",
  scopeKind: "season_map",
  seasonName: "冬",
  mapName: "東日本",
  sentAt: "2026-11-30T14:59:48Z",
  month: "2026-11",
  maxMicros: 45_601,
  cause: "timeout",
};
const decidedAt = "2026-12-01T06:00:20Z";

function renderPanel() {
  const user = userEvent.setup();
  setDevUser();
  const client = createTestQueryClient();
  const onSettled = vi.fn();
  const panel = (id: string, name: string) => (
    <AppMotionProvider>
      <SeriesAnalysisSettlementPanel
        key={id}
        active
        gameTitleId={id}
        gameTitleName={name}
        onSettled={onSettled}
      />
    </AppMotionProvider>
  );
  const { router } = renderWithRouter(client, "/", [
    { path: "/", element: panel(title, "桃鉄2") },
    { path: "/next", element: panel("next", "別の作品") },
  ]);
  return {
    user,
    client,
    router,
    onSettled,
    open: async () =>
      user.click(await screen.findByRole("button", { name: "送信結果不明の精算と履歴" })),
    edit: async (name = "精算する") => {
      await user.click(await screen.findByRole("button", { name }));
      return within(await screen.findByRole("alertdialog"));
    },
  };
}

describe("SeriesAnalysisSettlementPanel", () => {
  it("opens the selected title on demand and posts exact microdollars only once before refreshing both balances and queue", async () => {
    const queries: URLSearchParams[] = [];
    const posts: SettlementCommand[] = [];
    const save = createDeferred();
    server.use(
      http.get(path, ({ request }) => {
        queries.push(new URL(request.url).searchParams);
        return HttpResponse.json({ state: "unknown", items: posts.length > 0 ? [] : [charge] });
      }),
      http.post(path, async ({ request }) => {
        const body = (await request.json()) as SettlementCommand;
        posts.push(body);
        await save.promise;
        return HttpResponse.json({ ...body, month: charge.month, decidedAt });
      }),
    );
    const { user, open, edit, onSettled } = renderPanel();
    await screen.findByRole("heading", { name: "送信結果不明の精算と履歴" });
    expect(queries).toHaveLength(0);
    await open();
    const dialog = await edit();
    expect(queries).toHaveLength(1);
    expect(queries[0]?.get("gameTitleId")).toBe(title);
    expect(queries[0]?.get("state")).toBe("unknown");
    expect(dialog.getByText(/桃鉄2・青・冬・東日本/u)).toHaveTextContent("2026/11/30 23:59");
    expect(dialog.getByRole("button", { name: "精算を確定" })).toBeDisabled();
    await user.click(dialog.getByRole("radio", { name: "利用明細で実費を確認" }));
    const amount = dialog.getByRole("textbox", { name: "実費（米ドル）" });
    for (const invalid of ["-1", "1e-4", "0.0000001", "0.045602"]) {
      await user.clear(amount);
      await user.type(amount, invalid);
      expect(dialog.getByRole("button", { name: "精算を確定" })).toBeDisabled();
    }
    await user.clear(amount);
    await user.type(amount, "０．００４００１");
    await user.dblClick(dialog.getByRole("button", { name: "0.004001米ドルで精算" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      attemptRef: charge.attemptRef,
      action: "resolve",
      basis: "usage",
      amountMicros: 4001,
      reasonCode: "provider_usage",
    });
    expect(amount).toBeDisabled();
    expect(onSettled).not.toHaveBeenCalled();
    save.resolve();
    await screen.findByText("該当する明細はありません。");
    expect(screen.getByText(/2026年11月分を0\.004001米ドルで精算しました/u)).toBeVisible();
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(queries).toHaveLength(2);
    expect(posts).toHaveLength(1);
  });

  it("reconciles the receipt on retry, lets the administrator correct a maximum once and preserves the original attribution", async () => {
    const submissions: SettlementCommand[] = [];
    const keys: Array<string | null> = [];
    server.use(
      http.get(path, ({ request }) => {
        const state = new URL(request.url).searchParams.get("state");
        const original = {
          basis: "maximum",
          amountMicros: charge.maxMicros,
          reasonCode: "records_inconclusive",
          decidedAt,
          decidedBy: "当初の管理者",
        };
        const correction = {
          basis: "usage",
          amountMicros: 1,
          reasonCode: "billing_record",
          decidedAt: "2026-12-05T04:00:00Z",
          decidedBy: "訂正担当者",
        };
        const items =
          state === "resolved"
            ? [{ ...charge, original, correction }]
            : state === "estimated"
              ? submissions.length === 2
                ? [{ ...charge, original }]
                : []
              : submissions.length < 2
                ? [charge]
                : [];
        return HttpResponse.json({ state, items });
      }),
      http.post(path, async ({ request }) => {
        const body = (await request.json()) as SettlementCommand;
        submissions.push(body);
        keys.push(request.headers.get("Idempotency-Key"));
        return HttpResponse.json({
          ...body,
          month: submissions.length === 1 ? "2026-12" : charge.month,
          decidedAt,
        });
      }),
    );
    const { user, open, edit, onSettled } = renderPanel();
    await open();
    const dialog = await edit();
    await user.click(dialog.getByRole("radio", { name: "記録を照合しても金額を確定できない" }));
    expect(dialog.queryByRole("textbox")).not.toBeInTheDocument();
    const confirm = dialog.getByRole("button", { name: "0.045601米ドルで精算" });
    await user.click(confirm);
    await dialog.findByText(/精算結果を確認できません/u);
    expect(onSettled).not.toHaveBeenCalled();
    await user.click(confirm);
    await screen.findByText("該当する明細はありません。");
    expect(submissions[0]).toEqual({
      attemptRef: charge.attemptRef,
      action: "resolve",
      basis: "maximum",
      amountMicros: charge.maxMicros,
      reasonCode: "records_inconclusive",
    });
    expect(Boolean(keys[0]) && keys[0] === keys[1]).toBe(true);
    await user.click(screen.getByRole("radio", { name: "推定額で精算済み" }));
    const correction = await edit("実費に訂正する");
    expect(correction.getAllByRole("radio")).toHaveLength(2);
    await user.click(correction.getByRole("radio", { name: "請求記録で実費を確認" }));
    await user.type(correction.getByRole("textbox"), "0.000001");
    await user.click(correction.getByRole("button", { name: "0.000001米ドルに訂正" }));
    await screen.findByText("該当する明細はありません。");
    expect(onSettled).toHaveBeenCalledTimes(2);
    expect(submissions[2]).toEqual({
      attemptRef: charge.attemptRef,
      action: "correct",
      basis: "usage",
      amountMicros: 1,
      reasonCode: "billing_record",
    });
    expect(Boolean(keys[2]) && keys[2] !== keys[0]).toBe(true);
    await user.click(screen.getByRole("radio", { name: "確定済み" }));
    const record = within(await screen.findByRole("listitem"));
    expect(record.getByText(/訂正前/u)).toHaveTextContent(
      "推定額（確保した上限額） 0.045601米ドル",
    );
    expect(record.getByText(/当初の管理者/u)).toHaveTextContent("2026/12/01 15:00");
    expect(record.getByText(/訂正後/u)).toHaveTextContent("実費 0.000001米ドル");
    expect(record.getByText(/訂正担当者/u)).toHaveTextContent("2026/12/05 13:00");
    expect(record.queryByRole("button")).not.toBeInTheDocument();
  });

  it("drops the cursor on switching to all titles and refreshes a concurrent zero-cost decision", async () => {
    const queries: URLSearchParams[] = [];
    const submissions: SettlementCommand[] = [];
    server.use(
      http.get(path, ({ request }) => {
        const params = new URL(request.url).searchParams;
        queries.push(params);
        if (!params.has("gameTitleId")) {
          return HttpResponse.json({
            state: "unknown",
            items:
              submissions.length > 0
                ? []
                : [
                    {
                      ...charge,
                      gameTitleName: "別の作品",
                      memberName: "黄",
                      attemptRef: "d".repeat(64),
                    },
                  ],
          });
        }
        if (params.get("after") === charge.attemptRef)
          return HttpResponse.json({ state: "unknown", items: [] });
        return HttpResponse.json({ state: "unknown", items: [charge], next: charge.attemptRef });
      }),
      http.post(path, async ({ request }) => {
        submissions.push((await request.json()) as SettlementCommand);
        return HttpResponse.json({ status: 409, detail: "provider-only" }, { status: 409 });
      }),
    );
    const { user, open, edit, onSettled } = renderPanel();
    await open();
    await user.click(await screen.findByRole("button", { name: "次の明細" }));
    await screen.findByText("該当する明細はありません。");
    await user.click(screen.getByRole("checkbox", { name: "全作品を表示" }));
    const dialog = await edit();
    expect(queries[2]?.has("after")).toBe(false);
    expect(dialog.getByText(/別の作品・黄/u)).toBeVisible();
    await user.click(dialog.getByRole("radio", { name: "OpenAIに依頼が届いていないことを確認" }));
    await user.click(dialog.getByRole("button", { name: "0.00米ドルで精算" }));
    await dialog.findByText(/すでに処理された可能性/u);
    expect(submissions).toEqual([
      {
        attemptRef: "d".repeat(64),
        action: "resolve",
        basis: "no_delivery",
        amountMicros: 0,
        reasonCode: "provider_not_received",
      },
    ]);
    expect(screen.queryByText("provider-only")).not.toBeInTheDocument();
    expect(onSettled).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(dialog.getByRole("button", { name: "0.00米ドルで精算" })).toBeDisabled(),
    );
    await user.click(dialog.getByRole("button", { name: "キャンセル" }));
    await screen.findByText("該当する明細はありません。");
  });

  it("refreshes shared funds after changing titles without attaching the old receipt to the new title", async () => {
    const started = createDeferred();
    const save = createDeferred();
    server.use(
      http.get(path, ({ request }) => {
        const selected = new URL(request.url).searchParams.get("gameTitleId");
        return HttpResponse.json({ state: "unknown", items: selected === title ? [charge] : [] });
      }),
      http.post(path, async ({ request }) => {
        const body = (await request.json()) as SettlementCommand;
        started.resolve();
        await save.promise;
        return HttpResponse.json({ ...body, month: charge.month, decidedAt });
      }),
    );
    const { user, open, edit, router, onSettled } = renderPanel();
    await open();
    const dialog = await edit();
    await user.click(dialog.getByRole("radio", { name: "照合に必要な記録がない" }));
    await user.click(dialog.getByRole("button", { name: "0.045601米ドルで精算" }));
    await started.promise;
    await act(() => router.navigate("/next"));
    await open();
    await screen.findByText("該当する明細はありません。");
    save.resolve();
    await waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/桃鉄2・青/u)).not.toBeInTheDocument();
  });

  it("hides an inconsistent decision and discards open details when admin access is lost", async () => {
    let inconsistent = true;
    server.use(
      http.get(path, () =>
        HttpResponse.json({
          state: "unknown",
          items: [
            { ...charge, maxMicros: inconsistent ? Number.MAX_SAFE_INTEGER + 1 : charge.maxMicros },
          ],
        }),
      ),
    );
    const { open, edit, user, client } = renderPanel();
    await open();
    await screen.findByText(/精算明細を確認できません/u);
    expect(screen.queryByText(/桃鉄2・青/u)).not.toBeInTheDocument();
    inconsistent = false;
    await user.click(screen.getByRole("button", { name: "明細を更新" }));
    await edit();
    const account = mswState.loginAccounts.find(
      (entry) => entry.accountId === testDevUserAccountId,
    )!;
    account.role = "operator";
    await act(() => getAuthorization(client, testDevUserAccountId).recheck());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.queryByText(/桃鉄2・青/u)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "送信結果不明の精算と履歴" }),
    ).not.toBeInTheDocument();
  });
});
