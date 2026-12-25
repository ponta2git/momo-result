import type { Page } from "@playwright/test";

import { createDeferred } from "../../src/test/deferred";
import { makeHeldEventListItem, makeHeldEventListPage } from "../../src/test/factories";
import { expect, installUiAuth, test } from "./support";

type Deferred = ReturnType<typeof createDeferred<void>>;

const heldEvents = Array.from({ length: 41 }, (_, index) =>
  makeHeldEventListItem({
    heldAt: new Date(Date.UTC(2026, 1, 11 - index)).toISOString(),
    id: `held-continuity-${index + 1}`,
    matchCount: index + 1,
  }),
);
const firstHeldEvent = heldEvents[0];
if (!firstHeldEvent) throw new Error("pagination continuity requires a held-event fixture");

async function installHeldEventDirectory(page: Page, pageTwoGate: Deferred): Promise<void> {
  await page.route(/\/api\/held-events(?:\?.*)?$/u, async (route) => {
    const url = new URL(route.request().url());
    const pageNumber = Number(url.searchParams.get("page") ?? "1");
    const pageSize = Number(url.searchParams.get("pageSize") ?? "10");
    if (pageNumber === 2) await pageTwoGate.promise;
    await route.fulfill({ json: makeHeldEventListPage(heldEvents, pageNumber, pageSize) });
  });
  await page.route(/\/api\/held-events\/[^/?]+\/summary(?:\?.*)?$/u, async (route) => {
    const eventId = new URL(route.request().url()).pathname.split("/").at(-2);
    const event = heldEvents.find((candidate) => candidate.id === eventId);
    if (!event) throw new Error(`Unknown held-event fixture: ${eventId}`);
    await route.fulfill({ json: event });
  });
}

test.beforeEach(async ({ page }) => {
  await installUiAuth(page);
});

test("keeps held-event rows visible and blocks stale actions while the next page loads", async ({
  page,
}) => {
  const pageTwoGate = createDeferred();
  page.once("close", () => pageTwoGate.resolve());
  await installHeldEventDirectory(page, pageTwoGate);
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto("/held-events");

  const history = page.getByRole("region", { name: "開催履歴" });
  // The preserved page becomes inert until the requested page arrives.
  const pager = page.getByRole("navigation", { includeHidden: true, name: "ページネーション" });
  const firstEvent = history.getByRole("link", {
    includeHidden: true,
    name: /^2026\/02\/11 .*の開催詳細$/u,
  });
  const nextPage = page.getByRole("button", { includeHidden: true, name: "次のページへ" });
  await expect(firstEvent).toHaveAttribute("href", "/held-events/held-continuity-1");

  await nextPage.click();
  await expect(history.getByRole("button", { name: "一覧を更新中", exact: true })).toBeDisabled();
  await expect(history.getByRole("status")).toHaveText("一覧を更新中");
  await expect(history.getByLabel("開催履歴を読み込み中")).toHaveCount(0);
  await expect(firstEvent).toBeVisible();
  await expect(firstEvent).toHaveAttribute("aria-disabled", "true");
  await expect(firstEvent).not.toHaveAttribute("href");
  await expect(pager).toBeVisible();
  await expect(nextPage).toBeDisabled();

  pageTwoGate.resolve();
  await expect(page.getByText("2／5")).toBeVisible();
  await expect(history.getByRole("button", { name: "最新情報に更新", exact: true })).toBeEnabled();
  const nextEvent = history.getByRole("link", { name: /^2026\/02\/01 .*の開催詳細$/u });
  await expect(nextEvent).toHaveAttribute("href", "/held-events/held-continuity-11");
  await expect(nextPage).toBeEnabled();
  await expect(nextPage).toBeFocused();
  await expect(history.getByRole("status")).toHaveText("");
});

test("keeps export choices usable and restores paging focus on mobile", async ({ page }) => {
  const pageTwoGate = createDeferred();
  page.once("close", () => pageTwoGate.resolve());
  await installHeldEventDirectory(page, pageTwoGate);
  await page.setViewportSize({ height: 812, width: 375 });
  await page.goto(`/exports?heldEventId=${encodeURIComponent(firstHeldEvent.id)}&format=csv`);

  await page.getByRole("button", { name: "開催を変更" }).click();
  const dialog = page.getByRole("dialog", { name: "開催を選択" });
  const pager = dialog.getByRole("navigation", {
    includeHidden: true,
    name: "開催候補のページネーション",
  });
  const nextPage = dialog.getByRole("button", { name: "次のページへ" });
  const selectedCandidate = dialog.getByRole("radio", { name: /^2026-02-11 /u });
  await expect(selectedCandidate).toBeChecked();

  await nextPage.focus();
  await nextPage.click();
  await expect(dialog.getByRole("status")).toHaveText("更新中");
  await expect(dialog).toHaveAccessibleName("開催を選択");
  await expect(dialog.getByRole("button", { name: "ダイアログを閉じる" })).toBeEnabled();
  await expect(selectedCandidate).toBeVisible();
  await expect(selectedCandidate).toBeChecked();
  await expect(pager).toBeVisible();
  await expect(page.getByText("出力対象を確認しています。")).toHaveCount(0);

  pageTwoGate.resolve();
  await expect(dialog.getByText("2／3")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "次のページへ" })).toBeFocused();
});
