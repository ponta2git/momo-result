import { makeHeldEventDetailResponse } from "../../src/test/factories";
import { confirmedMatchIds } from "./fixtures/records";
import { expect, installUiAuth, test } from "./support";

test.beforeEach(async ({ page }) => {
  await installUiAuth(page);
});

test("moves keyboard focus to the adjacent held event and allows the return trip", async ({
  page,
}) => {
  const first = { id: "held-first", heldAt: "2024-11-30T03:00:00.000Z" };
  const last = { id: "held-last", heldAt: "2024-12-01T03:00:00.000Z" };
  for (const [event, navigation] of [
    [first, { next: last }],
    [last, { previous: first }],
  ] as const) {
    await page.route(`**/api/held-events/${event.id}`, (route) =>
      route.fulfill({ json: makeHeldEventDetailResponse({ ...event, navigation }) }),
    );
  }
  const navigation = page.getByRole("navigation", { name: "開催の前後移動" });
  const next = navigation.getByRole("link", { name: /^次の開催/u });
  const previous = navigation.getByRole("link", { name: /^前の開催/u });
  const heading = page.getByRole("heading", { level: 1 });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/held-events/${first.id}`);
  await next.press("Enter");
  await expect(page).toHaveURL(`/held-events/${last.id}`);
  await expect(heading).toBeFocused();
  await expect(next).toHaveCount(0);
  await previous.press("Enter");
  await expect(page).toHaveURL(`/held-events/${first.id}`);
  await expect(heading).toBeFocused();
  await expect(previous).toHaveCount(0);
});

test("preserves the selection when tabbing out of the list in either direction", async ({
  page,
}) => {
  await page.goto("/admin/masters?tab=accounts");
  await page.getByRole("button", { name: "アカウントを追加", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "アカウントを追加" });
  const trigger = dialog.getByRole("combobox", { name: "紐づくプレーヤー" });

  for (const [key, destination] of [
    ["Tab", dialog.getByRole("checkbox", { name: "ログイン許可" })],
    ["Shift+Tab", dialog.getByRole("textbox", { name: /表示名/u })],
  ] as const) {
    await trigger.click();
    await expect(page.getByRole("option", { selected: true })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press(key);
    await expect(destination).toBeFocused();
    await expect(trigger).toHaveText("試合参加者に紐づけない");
  }
});

test("changes an export choice by keyboard and restores focus", async ({ page }) => {
  const [selected, next] = confirmedMatchIds;
  await page.setViewportSize({ height: 812, width: 375 });
  await page.goto(`/exports?matchId=${encodeURIComponent(selected)}`);

  const changeMatch = page.getByRole("button", { name: "試合を変更" });
  await changeMatch.click();
  const dialog = page.getByRole("dialog", { name: "試合を選択" });
  await expect(dialog.getByRole("radio")).toHaveCount(2);
  const checked = dialog.getByRole("radio", { checked: true });
  await expect(checked).toHaveAccessibleName(/第1試合/u);
  await expect(dialog.getByRole("radio", { checked: false })).toHaveAccessibleName(/第2試合/u);
  await checked.press("ArrowDown");

  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL((url) => url.searchParams.get("matchId") === next);
  await expect(page.getByText(/第2試合.*CSVで書き出します/u)).toBeVisible();
  await expect(changeMatch).toBeFocused();
});
