import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { describe, expect, it } from "vitest";

import { OperationsRoute } from "@/app/routeGuards";
import { SeriesAnalysisAdminPage } from "@/features/seriesAnalysisAdmin/SeriesAnalysisAdminPage";
import type {
  SeriesInsightControlsRequest,
  SeriesInsightRequest,
} from "@/shared/api/seriesInsightAdmin";
import { ToastHost } from "@/shared/ui/feedback/ToastHost";
import { AppMotionProvider } from "@/shared/ui/motion/AppMotionProvider";
import { setDevUser, testDevUserAccountId } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { mswState } from "@/test/msw/fixtures";
import { setupMsw } from "@/test/msw/lifecycle";
import { makeSeriesAnalysisAdminOverview } from "@/test/msw/seriesAnalysisFixtures";
import { makeSeriesInsightAdminOverview } from "@/test/msw/seriesInsightAdminFixtures";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";
import { selectOption } from "@/test/selectOption";

setupMsw();

const path = "/api/admin/series-analysis/insights";
const gameTitleId = "gt_momotetsu_2";
const regionName = "次戦の考察（桃太郎電鉄2）";
const generation = /件の依頼内容を確認/u;

function renderAdmin(role: "admin" | "operator" = "admin") {
  setDevUser();
  mswState.loginAccounts.find((entry) => entry.accountId === testDevUserAccountId)!.role = role;
  renderWithRouter(createTestQueryClient(), `/admin/analysis?gameTitleId=${gameTitleId}`, [
    {
      path: "/admin/analysis",
      element: (
        <AppMotionProvider>
          <OperationsRoute>
            <SeriesAnalysisAdminPage />
          </OperationsRoute>
          <ToastHost />
        </AppMotionProvider>
      ),
    },
  ]);
  return userEvent.setup();
}

function readState() {
  const overview = makeSeriesInsightAdminOverview();
  server.use(http.get(path, () => HttpResponse.json(overview)));
  return overview;
}

function accepted() {
  return HttpResponse.json({ requestId: "new-request", status: "ready" }, { status: 202 });
}

describe("AI insight administration", () => {
  it("allows an operator to confirm only the chosen quote and retries the same intent after a lost receipt", async () => {
    const overview = readState();
    const commands: SeriesInsightRequest[] = [];
    const keys = new Set<string>();
    const response = createDeferred();
    server.use(
      http.post(`${path}/requests`, async ({ request }) => {
        const key = request.headers.get("Idempotency-Key");
        if (key) keys.add(key);
        commands.push((await request.json()) as SeriesInsightRequest);
        if (commands.length === 1) return HttpResponse.error();
        await response.promise;
        overview.latestRequestStatus = "ready";
        overview.pendingRequests = 1;
        return accepted();
      }),
    );
    const user = renderAdmin("operator");
    const fill = await screen.findByRole("radio", { name: "不足分だけ生成する" });
    expect(fill).toBeChecked();
    const region = screen.getByRole("region", { name: regionName });
    expect(region).toHaveTextContent(/成功済み 22件.*未生成・失敗 2件/u);
    expect(region).toHaveTextContent(/2件の確保上限 0\.28米ドル.*確保後の残り予算 6\.72米ドル/u);
    expect(within(region).queryByRole("button", { name: /設定|精算/u })).toBeNull();
    const meter = within(region).getByRole("meter");
    expect(meter).toHaveAttribute("aria-valuenow", "7");
    await user.click(screen.getByRole("radio", { name: "全件を作り直す" }));
    expect(region).toHaveTextContent(/24件の確保上限 3\.36米ドル.*確保後の残り予算 3\.64米ドル/u);
    expect(meter).toHaveAttribute("aria-valuenow", "7");
    await user.click(screen.getByRole("button", { name: generation }));
    const dialog = screen.getByRole("alertdialog", {
      name: "「桃太郎電鉄2」で次戦の考察を生成しますか？",
    });
    expect(dialog).toHaveTextContent("3.36米ドル");
    expect(dialog).toHaveTextContent(/表示名と確定済みの戦績.*OpenAIに送信し、AIが考察を生成/u);
    expect(commands).toHaveLength(0);
    const submit = within(dialog).getByRole("button", { name: "全24件を作り直す" });
    await user.click(submit);
    expect(await within(dialog).findByRole("alert")).toBeVisible();
    await user.dblClick(submit);
    expect(within(dialog).getByRole("button", { name: "依頼中" })).toBeDisabled();
    await act(async () => response.resolve());
    expect(await screen.findByText(/生成の開始を待っています/u)).toBeVisible();
    expect(fill).toBeChecked();
    expect(screen.getByRole("button", { name: generation })).toBeDisabled();
    expect(keys.size).toBe(1);
    const confirmed = {
      gameTitleId,
      mode: "rebuild",
      quote: overview.rebuild.quote,
      confirmedTargets: 24,
      confirmedMaxMicros: 3360000,
      confirmRebuild: true,
    } satisfies SeriesInsightRequest;
    expect(commands).toEqual([confirmed, confirmed]);
  });

  it("makes the full cost and stopped reading clear even when filling missing results", async () => {
    const data = readState();
    data.reusable = 0;
    data.fill = { ...data.rebuild, quote: "all-missing" };
    data.controls.readingEnabled = false;
    const user = renderAdmin("operator");
    await user.click(await screen.findByRole("button", { name: generation }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("全6条件 × 4人分（全24件）が費用の対象");
    expect(dialog).toHaveTextContent("表示を再開するまで読めません");
    expect(dialog).toHaveTextContent("3.36米ドル");
    expect(within(dialog).getByRole("button", { name: "全24件を生成する" })).toBeEnabled();
  });

  it("blocks another fill immediately after acceptance and until the batch finishes", async () => {
    const data = readState();
    const batch = data.latestBatch;
    if (!batch) throw new Error("Missing previous batch");
    let submissions = 0;
    server.use(
      http.post(`${path}/requests`, () => {
        submissions++;
        data.latestRequestStatus = "ready";
        data.pendingRequests = 1;
        return accepted();
      }),
    );
    const user = renderAdmin("operator");
    await user.click(await screen.findByRole("button", { name: generation }));
    await user.click(screen.getByRole("button", { name: "不足分2件を生成する" }));
    expect(await screen.findByText(/生成の開始を待っています/u)).toBeVisible();
    const review = screen.getByRole("button", { name: generation });
    expect(review).toBeDisabled();
    await user.click(review);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(submissions).toBe(1);

    const refresh = screen.getByRole("button", { name: "考察の状態を更新" });
    data.pendingRequests = 0;
    data.latestRequestStatus = "attached";
    batch.status = "preparing";
    await user.click(screen.getByRole("button", { name: "状態を更新" }));
    expect(await screen.findByText(/準備中（全24件）/u)).toBeVisible();
    expect(screen.getByRole("region", { name: regionName })).not.toHaveTextContent(
      "考察の生成を受け付けました",
    );
    expect(review).toBeDisabled();
    batch.status = "running";
    batch.inProgress = 1;
    data.inProgress = 1;
    batch.cancelled = 0;
    data.fill = { ...data.fill, targets: 1, maxMicros: 140000 };
    await user.click(refresh);
    expect(await screen.findByText(/生成中（全24件）/u)).toBeVisible();
    expect(review).toBeDisabled();
    batch.status = "partial";
    batch.inProgress = 0;
    data.inProgress = 0;
    batch.succeeded = 23;
    data.reusable = 23;
    await user.click(refresh);
    expect(await screen.findByText("成功済み 23件")).toBeVisible();
    expect(review).toBeEnabled();
  });

  it("shows the stopped batch separately from this month's estimate, and only allows a funded fill", async () => {
    const data = readState();
    data.budget.availableMicros = 1500000;
    data.budget.spentMicros = 17500000;
    data.rebuild.shortfallMicros = 1860000;
    data.latestBatch = {
      targets: 12,
      status: "insufficient",
      requiredMicros: 1680000,
      availableMicros: 1230000,
      succeeded: 0,
      failed: 0,
      unknown: 0,
      inProgress: 0,
      cancelled: 0,
    };
    const commands: SeriesInsightRequest[] = [];
    server.use(
      http.post(`${path}/requests`, async ({ request }) => {
        commands.push((await request.json()) as SeriesInsightRequest);
        return accepted();
      }),
    );
    const user = renderAdmin();
    expect(
      await screen.findByText(/当時の残り予算は1\.23米ドルで、0\.45米ドル不足/u),
    ).toBeVisible();
    await user.click(screen.getByRole("radio", { name: "全件を作り直す" }));
    expect(screen.getByText(/1\.86米ドル不足/u)).toBeVisible();
    expect(screen.getByRole("button", { name: generation })).toBeDisabled();
    await user.click(screen.getByRole("radio", { name: "不足分だけ生成する" }));
    await user.click(screen.getByRole("button", { name: generation }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("2件を有料で生成します");
    await user.click(screen.getByRole("button", { name: "不足分2件を生成する" }));
    expect(await screen.findByText(/考察の生成を受け付けました/u)).toBeVisible();
    expect(commands).toEqual([
      {
        gameTitleId,
        mode: "fill",
        quote: data.fill.quote,
        confirmedTargets: 2,
        confirmedMaxMicros: 280000,
        confirmRebuild: false,
      },
    ]);
  });

  it("blocks unresolved charges and active rebuilds, but allows a request against a later analysis", async () => {
    const data = readState();
    data.unknown = 1;
    data.blockingUnknown = 1;
    const user = renderAdmin("operator");
    expect(await screen.findByText(/管理者に費用の確認と精算を依頼/u)).toBeVisible();
    expect(screen.getByRole("button", { name: generation })).toBeDisabled();
    data.blockingUnknown = 0;
    data.rebuildPending = true;
    await user.click(screen.getByRole("button", { name: "考察の状態を更新" }));
    expect(await screen.findByText(/全件の作り直しを受け付けています/u)).toBeVisible();
    expect(screen.getByRole("button", { name: generation })).toBeDisabled();
    data.rebuildPending = false;
    data.analysisStatus = "updating";
    data.reusable = 0;
    if (!data.latestBatch) throw new Error("Missing previous batch");
    data.latestBatch.status = "running";
    data.fill = { ...data.rebuild, quote: "new-fill" };
    await user.click(screen.getByRole("button", { name: "考察の状態を更新" }));
    expect(await screen.findByText(/通常分析の公開後に生成します/u)).toBeVisible();
    expect(screen.getByRole("button", { name: generation })).toBeEnabled();
    data.latestRequestStatus = "waiting";
    data.pendingRequests = 1;
    await user.click(screen.getByRole("button", { name: "考察の状態を更新" }));
    expect(await screen.findByText(/通常分析の公開を待っています/u)).toBeVisible();
    expect(screen.getByRole("button", { name: generation })).toBeDisabled();
    data.latestRequestStatus = "reconfirm";
    data.pendingRequests = 0;
    await user.click(screen.getByRole("button", { name: "考察の状態を更新" }));
    expect(await screen.findByText(/新しい見積もりを確認/u)).toBeVisible();
    expect(screen.getByRole("button", { name: generation })).toBeEnabled();
  });

  it("prevents approval of a stale quote and shows the new count when reopened", async () => {
    const data = readState();
    let submitted = 0;
    server.use(
      http.post(`${path}/requests`, () => {
        submitted++;
        data.reusable = 23;
        data.fill = { ...data.fill, targets: 1, maxMicros: 140000, quote: "new-fill" };
        return new HttpResponse(null, { status: 409 });
      }),
    );
    const user = renderAdmin();
    await user.click(await screen.findByRole("button", { name: generation }));
    await user.click(screen.getByRole("button", { name: "不足分2件を生成する" }));
    const dialog = screen.getByRole("alertdialog");
    expect(await within(dialog).findByText(/見積もりが変わりました/u)).toBeVisible();
    expect(within(dialog).getByRole("button", { name: /生成する/u })).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "キャンセル" }));
    await user.click(screen.getByRole("button", { name: "1件の依頼内容を確認" }));
    expect(screen.getByRole("button", { name: "不足分1件を生成する" })).toBeEnabled();
    expect(submitted).toBe(1);
  });

  it("saves the four admin controls against the displayed version without creating any generation", async () => {
    const data = readState();
    let submitted: SeriesInsightControlsRequest | undefined;
    server.use(
      http.post(`${path}/controls`, async ({ request }) => {
        submitted = (await request.json()) as SeriesInsightControlsRequest;
        data.controls.manualEnabled = false;
        data.controls.version = "v2";
        return HttpResponse.json(data.controls);
      }),
    );
    const user = renderAdmin();
    await user.click(await screen.findByRole("button", { name: "受付・送信・表示の設定" }));
    expect(screen.getByText(/旧版で受け付けた未開始の依頼は取り消されます/u)).toBeVisible();
    expect(screen.getByRole("button", { name: "設定を保存" })).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "管理画面で生成依頼を受け付ける" }));
    await user.click(screen.getByRole("button", { name: "設定を保存" }));
    expect(await screen.findByText(/管理画面での受付は停止中/u)).toBeVisible();
    expect(screen.queryByRole("button", { name: generation })).toBeNull();
    expect(submitted).toEqual({
      gameTitleId,
      expectedVersion: "v1",
      manualEnabled: false,
      ocrEnabled: true,
      dispatchEnabled: true,
      readingEnabled: true,
    });
  });

  it.each(["unchanged", "edited", "stopped"] as const)(
    "requires explicit confirmation for a previous configuration (%s)",
    async (choice) => {
      const data = readState();
      data.supported = false;
      data.upgradeAvailable = true;
      data.controls.ocrEnabled = false;
      const submissions: SeriesInsightControlsRequest[] = [];
      server.use(
        http.post(`${path}/controls`, async ({ request }) => {
          const body = (await request.json()) as SeriesInsightControlsRequest;
          submissions.push(body);
          const { manualEnabled, ocrEnabled, dispatchEnabled, readingEnabled } = body;
          data.controls = {
            version: "v2",
            manualEnabled,
            ocrEnabled,
            dispatchEnabled,
            readingEnabled,
          };
          data.supported = true;
          delete data.upgradeAvailable;
          return HttpResponse.json(data.controls);
        }),
      );
      const user = renderAdmin();
      await user.click(await screen.findByRole("button", { name: "新版の設定を確認" }));
      const dialog = within(screen.getByRole("alertdialog"));
      expect(dialog.getByText(/未開始の依頼は取り消されます/u)).toBeVisible();
      expect(dialog.getByRole("button", { name: "新版で有効にする" })).toBeEnabled();
      if (choice === "edited") {
        await user.click(dialog.getByRole("checkbox", { name: /OCR確定時/u }));
      } else if (choice === "stopped") {
        for (const checkbox of dialog.getAllByRole("checkbox", { checked: true })) {
          await user.click(checkbox);
        }
        expect(dialog.getByText(/新版には切り替えず/u)).toBeVisible();
      }
      expect(submissions).toEqual([]);
      const enabled = choice !== "stopped";
      await user.click(
        dialog.getByRole("button", { name: enabled ? "新版で有効にする" : "すべて停止する" }),
      );
      expect(await screen.findByText("考察の設定を保存しました。")).toBeVisible();
      expect(submissions).toEqual([
        {
          gameTitleId,
          expectedVersion: "v1",
          ocrEnabled: choice === "edited",
          manualEnabled: enabled,
          dispatchEnabled: enabled,
          readingEnabled: enabled,
          ...(enabled ? { confirmUpgrade: true } : {}),
        },
      ]);
      if (enabled) expect(await screen.findByRole("button", { name: generation })).toBeEnabled();
      else expect(await screen.findByText(/管理画面での受付は停止中/u)).toBeVisible();
    },
  );

  it("directs operators to an administrator while an upgrade is pending", async () => {
    const data = readState();
    data.supported = false;
    data.upgradeAvailable = true;
    renderAdmin("operator");
    expect(await screen.findByText(/管理者に新版の設定を依頼/u)).toBeVisible();
    expect(screen.queryByText(/この作品では現在、考察を利用できません/u)).toBeNull();
    expect(screen.queryByRole("button", { name: /設定/u })).toBeNull();
    expect(screen.queryByRole("button", { name: generation })).toBeNull();
  });

  it("keeps a zero-target fill free and disallows a competing rebuild until the running batch ends", async () => {
    const data = readState();
    data.fill = { ...data.fill, targets: 0, maxMicros: 0 };
    data.inProgress = 2;
    data.latestBatch = {
      targets: 2,
      status: "running",
      requiredMicros: 280000,
      succeeded: 0,
      failed: 0,
      unknown: 0,
      inProgress: 2,
      cancelled: 0,
    };
    const user = renderAdmin();
    expect(await screen.findByText(/不足分はすべて生成中/u)).toBeVisible();
    expect(screen.getByRole("button", { name: "新しい依頼は不要です" })).toBeDisabled();
    await user.click(screen.getByRole("radio", { name: "全件を作り直す" }));
    expect(screen.getByRole("button", { name: generation })).toBeDisabled();
    expect(screen.getByText(/受付済みの生成が終わるまで/u)).toBeVisible();
    data.inProgress = 0;
    data.reusable = 24;
    data.latestBatch = { ...data.latestBatch, status: "succeeded", succeeded: 2, inProgress: 0 };
    await user.click(screen.getByRole("button", { name: "状態を更新" }));
    expect(await screen.findByText("成功済み 24件")).toBeVisible();
    expect(screen.getByRole("button", { name: generation })).toBeEnabled();
    await user.click(screen.getByRole("radio", { name: "不足分だけ生成する" }));
    expect(screen.getByText(/補う考察はありません/u)).toBeVisible();
  });

  it("withholds inconsistent estimates and keeps controls available for stopping an unsupported version", async () => {
    const data = readState();
    data.fill.shortfallMicros = 1;
    const user = renderAdmin();
    expect(await screen.findByText("考察の状態を確認できません")).toBeVisible();
    expect(screen.queryByRole("button", { name: generation })).toBeNull();
    data.fill.shortfallMicros = 0;
    data.supported = false;
    data.controls.ocrEnabled = false;
    await user.click(screen.getByRole("button", { name: "考察の状態を更新" }));
    expect(await screen.findByText("設定の停止のみ可能です。")).toBeVisible();
    await user.click(await screen.findByRole("button", { name: "受付・送信・表示の設定" }));
    expect(screen.getByText(/すべてのチェックを外して保存/u)).toBeVisible();
    expect(screen.getByRole("checkbox", { name: /OCR確定時/u })).toBeDisabled();
    const sending = screen.getByRole("checkbox", { name: "OpenAIへの送信を許可する" });
    expect(sending).toBeChecked();
    await user.click(sending);
    expect(screen.getByRole("button", { name: "設定を保存" })).toBeEnabled();
  });

  it("isolates a failed insight read and never shows the previous title's quote while switching titles", async () => {
    const initial = makeSeriesAnalysisAdminOverview();
    const other = { gameTitleId: "other", gameTitleName: "別作品" };
    initial.titleOptions.push({ ...other, confirmedMatchCount: 3 });
    let failed = true;
    const switched = createDeferred();
    server.use(
      http.get("/api/admin/series-analysis/overview", ({ request }) => {
        const changed = new URL(request.url).searchParams.get("gameTitleId") === "other";
        return HttpResponse.json({
          ...initial,
          selectedTitle: changed ? { ...initial.selectedTitle!, ...other } : initial.selectedTitle,
        });
      }),
      http.get(path, async ({ request }) => {
        if (failed) return HttpResponse.error();
        const otherTitle = new URL(request.url).searchParams.get("gameTitleId") === "other";
        if (otherTitle) await switched.promise;
        const data = makeSeriesInsightAdminOverview();
        if (otherTitle) {
          data.supported = false;
          data.controls = {
            manualEnabled: false,
            ocrEnabled: false,
            dispatchEnabled: false,
            readingEnabled: false,
          };
        }
        return HttpResponse.json(data);
      }),
    );
    const user = renderAdmin();
    expect(await screen.findByText("考察の状態を確認できません")).toBeVisible();
    expect(screen.getByRole("button", { name: "この作品を再計算" })).toBeEnabled();
    failed = false;
    await user.click(screen.getByRole("button", { name: "考察の状態を更新" }));
    expect(await screen.findByRole("button", { name: generation })).toBeEnabled();
    await selectOption(user, screen.getByRole("combobox", { name: "対象作品" }), "other");
    expect(await screen.findByRole("region", { name: "次戦の考察（別作品）" })).toBeVisible();
    expect(screen.queryByRole("button", { name: generation })).toBeNull();
    await act(async () => switched.resolve());
    expect(await screen.findByText(/この作品では現在、考察を利用できません/u)).toBeVisible();
    expect(screen.queryByRole("meter")).toBeNull();
  });
});
