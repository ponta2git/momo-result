import type { SeriesInsightRequest } from "../../src/shared/api/seriesInsightAdmin";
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
  const region = page.getByRole("region", { name: `${gameTitleName}のAI考察` });
  const remaining = region.getByRole("meter");
  await expect(remaining).toHaveAttribute("aria-valuenow", "7");
  await expect(region.getByRole("radio", { name: "不足分だけ生成" })).toBeChecked();
  await expect(region.getByText(/確保後の残り\s*6\.72米ドル/u)).toBeVisible();
  await region.getByText("全件を作り直す", { exact: true }).click();
  await expect(region.getByText(/確保後の残り\s*3\.64米ドル/u)).toBeVisible();
  await expect(remaining).toHaveAttribute("aria-valuenow", "7");
  const review = region.getByRole("button", { name: "24件の依頼内容を確認" });
  await review.click();
  const dialog = page.getByRole("alertdialog", {
    name: `${gameTitleName}のAI考察を依頼しますか？`,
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
