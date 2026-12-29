import type { SeriesInsightRequest } from "../../src/shared/api/seriesInsightAdmin";
import type {
  InsightCharge,
  SettlementCommand,
} from "../../src/shared/api/seriesInsightSettlements";
import { makeSeriesAnalysisAdminOverview } from "../../src/test/msw/seriesAnalysisFixtures";
import { makeSeriesInsightAdminOverview } from "../../src/test/msw/seriesInsightAdminFixtures";
import { expect, installUiAuth, test } from "./support";

test("checks the shared budget and explicitly confirms a rebuild on a narrow screen", async ({
  page,
}) => {
  const analysis = makeSeriesAnalysisAdminOverview();
  const overview = makeSeriesInsightAdminOverview();
  if (!analysis.selectedTitle) throw new Error("The administration fixture needs a selected title");
  const { gameTitleId, gameTitleName } = analysis.selectedTitle;
  const requests: SeriesInsightRequest[] = [];
  await page.setViewportSize({ width: 390, height: 844 });
  await installUiAuth(page);
  await page.route(/\/api\/admin\/series-analysis\/overview(?:\?.*)?$/u, (route) =>
    route.fulfill({ json: analysis }),
  );
  await page.route(/\/api\/admin\/series-analysis\/insights(?:\?.*)?$/u, (route) =>
    route.fulfill({ json: overview }),
  );
  await page.route("**/api/admin/series-analysis/insights/requests", async (route) => {
    requests.push(route.request().postDataJSON() as SeriesInsightRequest);
    overview.rebuildPending = true;
    overview.pendingRequests = 1;
    overview.latestRequestStatus = "ready";
    await route.fulfill({ status: 202, json: { requestId: "accepted", status: "ready" } });
  });

  await page.goto(`/admin/analysis?gameTitleId=${gameTitleId}`);
  const region = page.getByRole("region", { name: `次戦の考察（${gameTitleName}）` });
  const remaining = region.getByRole("meter");
  await expect(remaining).toHaveAttribute("aria-valuenow", "7");
  await expect(region.getByRole("radio", { name: "不足分だけ生成する" })).toBeChecked();
  await expect(region.getByText(/確保後の残り予算\s*6\.72米ドル/u)).toBeVisible();
  await region.getByText("全件を作り直す", { exact: true }).click();
  await expect(region.getByText(/確保後の残り予算\s*3\.64米ドル/u)).toBeVisible();
  await expect(remaining).toHaveAttribute("aria-valuenow", "7");
  const review = region.getByRole("button", { name: "24件の依頼内容を確認" });
  await review.click();
  const dialog = page.getByRole("alertdialog", {
    name: `「${gameTitleName}」で次戦の考察を生成しますか？`,
  });
  await expect(dialog).toContainText("3.36米ドル");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(review).toBeFocused();
  expect(requests).toHaveLength(0);
  await review.click();
  await dialog.getByRole("button", { name: "全24件を作り直す" }).click();
  await expect(dialog).toBeHidden();
  await expect(region.getByText(/全件の作り直しを受け付けています/u)).toBeVisible();
  await expect(page.getByRole("button", { name: "この作品を再計算" })).toBeEnabled();
  expect(requests).toEqual([
    {
      gameTitleId,
      mode: "rebuild",
      quote: overview.rebuild.quote,
      confirmedTargets: 24,
      confirmedMaxMicros: 3360000,
      confirmRebuild: true,
    },
  ]);
});

test("resolving an uncertain charge refreshes the shared balance without retrying generation", async ({
  page,
}) => {
  const analysis = makeSeriesAnalysisAdminOverview();
  const overview = makeSeriesInsightAdminOverview();
  if (!analysis.selectedTitle || !overview.latestBatch) throw new Error("missing analysis fixture");
  const { gameTitleId, gameTitleName } = analysis.selectedTitle;
  const charge: InsightCharge = {
    attemptRef: "a".repeat(64),
    gameTitleName,
    memberName: "青",
    scopeKind: "overall",
    sentAt: "2026-12-01T06:00:00Z",
    month: overview.budget.month,
    maxMicros: 140_000,
    cause: "timeout",
  };
  overview.unknown = 1;
  overview.blockingUnknown = 1;
  overview.latestBatch.failed = 0;
  overview.latestBatch.unknown = 1;
  overview.budget.reservedMicros = charge.maxMicros;
  overview.budget.availableMicros = 7_860_000;
  const commands: SettlementCommand[] = [];
  await installUiAuth(page);
  await page.route(/\/api\/admin\/series-analysis\/overview(?:\?.*)?$/u, (route) =>
    route.fulfill({ json: analysis }),
  );
  await page.route(/\/api\/admin\/series-analysis\/insights(?:\?.*)?$/u, (route) =>
    route.fulfill({ json: overview }),
  );
  await page.route("**/api/admin/series-analysis/insights/settlements?*", (route) =>
    route.fulfill({ json: { state: "unknown", items: commands.length > 0 ? [] : [charge] } }),
  );
  await page.route("**/api/admin/series-analysis/insights/settlements", async (route) => {
    const body = route.request().postDataJSON() as SettlementCommand;
    commands.push(body);
    overview.unknown = 0;
    overview.blockingUnknown = 0;
    if (overview.latestBatch) {
      overview.latestBatch.failed = 1;
      overview.latestBatch.unknown = 0;
    }
    overview.budget.availableMicros += charge.maxMicros - body.amountMicros;
    overview.budget.spentMicros += body.amountMicros;
    overview.budget.reservedMicros = 0;
    await route.fulfill({
      json: { ...body, month: charge.month, decidedAt: "2026-12-01T10:00:00Z" },
    });
  });
  await page.goto(`/admin/analysis?gameTitleId=${gameTitleId}`);
  const region = page.getByRole("region", { name: `次戦の考察（${gameTitleName}）` });
  const generate = region.getByRole("button", { name: "2件の依頼内容を確認" });
  await expect(generate).toBeDisabled();
  await region.getByRole("button", { name: "送信結果不明の精算と履歴" }).click();
  await region.getByRole("button", { name: "精算する" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByText("利用明細で実費を確認", { exact: true }).click();
  await dialog.getByRole("textbox", { name: "実費（米ドル）" }).fill("0.004001");
  await dialog.getByRole("button", { name: "0.004001米ドルで精算" }).click();
  await expect(dialog).toBeHidden();
  await expect(region.getByText("該当する明細はありません。")).toBeVisible();
  await expect(region.getByRole("meter")).toHaveAttribute("aria-valuenow", "7.995999");
  await expect(generate).toBeEnabled();
  expect(commands).toEqual([
    {
      attemptRef: charge.attemptRef,
      action: "resolve",
      basis: "usage",
      amountMicros: 4001,
      reasonCode: "provider_usage",
    },
  ]);
});

test("confirms unchanged permissions and blocks a second fill without a manual refresh", async ({
  page,
}) => {
  const analysis = makeSeriesAnalysisAdminOverview();
  if (!analysis.selectedTitle) throw new Error("missing selected title");
  const { gameTitleId, gameTitleName } = analysis.selectedTitle;
  const overview = makeSeriesInsightAdminOverview();
  overview.supported = false;
  overview.upgradeAvailable = true;
  overview.controls.ocrEnabled = false;
  const { version, ...flags } = overview.controls;
  const changes: unknown[] = [];
  const requests: SeriesInsightRequest[] = [];
  await installUiAuth(page);
  await page.route(/\/api\/admin\/series-analysis\/overview(?:\?.*)?$/u, (route) =>
    route.fulfill({ json: analysis }),
  );
  await page.route(/\/api\/admin\/series-analysis\/insights(?:\?.*)?$/u, (route) =>
    route.fulfill({ json: overview }),
  );
  await page.route("**/api/admin/series-analysis/insights/controls", async (route) => {
    changes.push(route.request().postDataJSON());
    overview.supported = true;
    delete overview.upgradeAvailable;
    overview.controls.version = "v2";
    await route.fulfill({ json: overview.controls });
  });
  await page.route("**/api/admin/series-analysis/insights/requests", async (route) => {
    requests.push(route.request().postDataJSON() as SeriesInsightRequest);
    overview.pendingRequests = 1;
    overview.latestRequestStatus = "ready";
    await route.fulfill({ status: 202, json: { requestId: "accepted", status: "ready" } });
  });
  await page.goto(`/admin/analysis?gameTitleId=${gameTitleId}`);
  const region = page.getByRole("region", { name: `次戦の考察（${gameTitleName}）` });
  await region.getByRole("button", { name: "新版の設定を確認" }).click();
  await page.getByRole("button", { name: "新版で有効にする" }).click();
  const review = region.getByRole("button", { name: "2件の依頼内容を確認" });
  await expect(review).toBeEnabled();
  expect(changes).toEqual([
    { gameTitleId, expectedVersion: version, ...flags, confirmUpgrade: true },
  ]);
  expect(requests).toHaveLength(0);
  await review.click();
  await page.getByRole("button", { name: "不足分2件を生成する" }).click();
  await expect(region.getByText(/生成の開始を待っています/u)).toBeVisible();
  await expect(review).toBeDisabled();
  expect(requests).toHaveLength(1);
});
