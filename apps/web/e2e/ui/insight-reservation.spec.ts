import type { components } from "../../src/shared/api/generated";
import { makeMatchDraftReviewResponse } from "../../src/test/factories/matchDraftReview";
import { confirmedContext } from "./fixtures/records";
import { expect, installUiAuth, test } from "./support";

test("offers an optional OCR reservation and shows its receipt only on arrival", async ({
  page,
}) => {
  await installUiAuth(page);
  await page.setViewportSize({ width: 375, height: 812 });
  const draft = makeMatchDraftReviewResponse("reserve-review", { matchNoInEvent: 1 });
  draft.sourceImages = [];
  await page.route("**/api/match-drafts/reserve-review/review", (route) =>
    route.fulfill({ json: draft }),
  );
  await page.route("**/api/analytics/series-comparison/v2/insight-reservation?*", (route) =>
    route.fulfill({
      json: {
        available: true,
        generating: true,
        pendingReservation: false,
        targets: 24,
        maxMicros: 3_360_000,
      } satisfies components["schemas"]["SeriesInsightReservationEstimate"],
    }),
  );
  let confirmations = 0;
  await page.route("**/api/matches", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    confirmations += 1;
    expect(request.postDataJSON()).toMatchObject({
      matchDraftId: "reserve-review",
      reserveInsight: true,
    });
    expect(Boolean(await request.headerValue("Idempotency-Key"))).toBe(true);
    await route.fulfill({
      json: {
        matchId: confirmedContext.matchId,
        heldEventId: confirmedContext.heldEventId,
        matchNoInEvent: 1,
        createdAt: draft.draft.createdAt,
        insightReservation: "reserved",
      } satisfies components["schemas"]["ConfirmMatchResponse"],
    });
  });

  await page.goto("/review/reserve-review");
  const open = page.getByRole("button", { name: "確定前の確認へ進む" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "この内容で確定しますか？" });
  const reserve = dialog.getByRole("checkbox", {
    name: /次の通常分析の公開に向けてAI考察を予約する/u,
  });
  await expect(reserve).toBeVisible();
  await expect(reserve).not.toBeChecked();
  await expect(dialog).toContainText("前回分のAI考察を生成中です");
  await expect(dialog).toContainText("最大3.36米ドル");
  await reserve.check();
  await dialog.getByRole("button", { name: "戻って修正" }).click();
  await open.click();
  await expect(reserve).toBeVisible();
  await expect(reserve).not.toBeChecked();
  await reserve.check();
  await dialog.getByRole("button", { name: "試合を確定して予約" }).click();
  const receipt = page.getByText(/AI考察を予約しました/u);
  await expect(receipt).toBeVisible();
  await expect(page.getByRole("link", { name: "次の試合を記録" })).toHaveAttribute(
    "href",
    "/ocr/new?heldEventId=held-1",
  );
  await page.reload();
  await expect(page.getByRole("heading", { name: "第1試合の結果" })).toBeVisible();
  await expect(receipt).toHaveCount(0);
  expect(confirmations).toBe(1);
});
