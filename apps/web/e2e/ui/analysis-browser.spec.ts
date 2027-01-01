import type { Locator, Page } from "@playwright/test";

import { createDeferred } from "../../src/test/deferred";
import { setRevenueComparison } from "../../src/test/msw/seriesAnalysisFixtures";
import { installAnalysisResponses } from "./fixtures/analysis";
import { confirmedContext } from "./fixtures/records";
import { expect, installUiAuth, test as base } from "./support";

type AnalysisContext = typeof confirmedContext &
  Awaited<ReturnType<typeof installAnalysisResponses>>;
// All HTTP reads are controlled; only browser navigation, focus and rendering are exercised.
// These tests do not validate calculation-worker output.
const test = base.extend<{ analysis: AnalysisContext }>({
  analysis: async ({ page }, provide) => {
    await installUiAuth(page);
    const records = confirmedContext;
    const responses = await installAnalysisResponses(page, records);
    await provide({ ...records, ...responses });
  },
});

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1440 });
});

// A control can intersect the viewport while a sticky column or the navigation covers it.
async function expectUnobscuredFocus(control: Locator) {
  await expect(control).toBeFocused();
  await expect
    .poll(() =>
      control.evaluate((element) => {
        const { left, right, top, bottom, height, width } = element.getBoundingClientRect();
        const inside = (x: number, y: number) => element.contains(document.elementFromPoint(x, y));
        return (
          [left + 1, right - 1].every((x) => inside(x, top + height / 2)) &&
          [top + 1, bottom - 1].every((y) => inside(left + width / 2, y))
        );
      }),
    )
    .toBe(true);
}

test("opens the selected match in saved analysis and retains it after a failed refresh", async ({
  analysis,
  page,
}) => {
  const { gameTitleId, mapMasterId, matchId, seasonMasterId, analysisScope } = analysis;
  await page.goto(`/matches/${encodeURIComponent(matchId)}`);
  await page.setViewportSize({ height: 844, width: 390 });
  const comparisonLink = page.getByRole("link", { name: "前後の戦績を見る" });
  const comparisonHref = `/analytics/series?gameTitleId=${encodeURIComponent(
    gameTitleId,
  )}&seasonMasterId=${encodeURIComponent(seasonMasterId)}&mapMasterId=${encodeURIComponent(
    mapMasterId,
  )}&focusMatchId=${encodeURIComponent(matchId)}&view=flow`;
  await expect(comparisonLink).toHaveAttribute("href", comparisonHref);
  await comparisonLink.click();

  await expect(page.getByRole("region", { exact: true, name: "戦績比較" })).toBeVisible();
  await expect(page.getByRole("table", { name: "直近の試合順位" })).toBeVisible();
  const purposeTabs = page.getByRole("tablist", { name: "戦績比較の目的" });
  const analysisTabs = page.getByRole("tablist", { name: "分析の切り口" });
  await expect(purposeTabs.getByRole("tab", { name: "分析する" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(analysisTabs.getByRole("tab", { name: "推移" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const scopeSurface = page.getByRole("region", { name: "比較条件" });
  await expect(scopeSurface).toContainText(`${analysisScope.matchCount}戦`);
  await expect(page.getByText("新しい戦績データを計算中です")).toBeVisible();
  await expect(page.getByText(/更新のデータを表示します/u)).toBeVisible();
  const selectedMatch = page.getByRole("region", { name: "選択中の試合" });
  const selectedMatchHref = `/matches/${encodeURIComponent(matchId)}`;
  await expect(selectedMatch.getByRole("link", { name: "第1戦の試合結果を見る" })).toHaveAttribute(
    "href",
    selectedMatchHref,
  );
  analysis.failCalculation();
  const failedStatusResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/v2/status"),
  );
  await page.getByRole("button", { name: "表示を更新" }).click();
  expect((await failedStatusResponse).ok()).toBe(true);
  await expect(page.getByText("分析データを再計算できませんでした")).toBeVisible();
  await expect(page.getByText(/更新のデータを表示しています/u)).toBeVisible();

  await expect(page.getByRole("table", { name: "直近の試合順位" })).toBeVisible();
  await expect(selectedMatch).toBeVisible();
});

test("reaches recent ranks by keyboard and opens their saved match", async ({ analysis, page }) => {
  const { matchId } = analysis;
  await page.setViewportSize({ height: 844, width: 390 });
  await openAnalysis(page, analysis);
  await expect(page.getByRole("button", { name: "第1戦を選択中" })).toBeDisabled();
  const contents = page.getByRole("navigation", { name: "推移の目次" });
  await contents.getByRole("link", { name: "順位の推移" }).press("Enter");
  await expect(page.getByRole("heading", { name: "直近順位と累積推移" })).toBeFocused();
  const graph = page.getByRole("region", { name: "4人の累積入賞率の推移" });
  await expect(graph).toHaveAccessibleDescription("グラフは左右にスクロールできます。");
  await graph.focus();
  await graph.press("ArrowRight");
  await expect.poll(() => graph.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  const recentRankScrollbar = page.getByRole("slider", { name: "直近順位を横スクロール" });
  const recentRankPlayerLinks = page
    .getByRole("table", { name: "直近の試合順位" })
    .getByRole("row", { name: /ぽんた/u })
    .getByRole("link");
  await recentRankScrollbar.focus();
  await expect(recentRankScrollbar).toHaveAccessibleDescription(/右端が最新の試合/u);
  await recentRankScrollbar.press("Home");
  await expect(recentRankPlayerLinks.first()).toBeInViewport();
  await recentRankScrollbar.press("End");
  await expect(recentRankPlayerLinks.last()).toBeInViewport();
  await recentRankPlayerLinks.last().focus();
  for (let index = 0; index < 5; index++) await page.keyboard.press("Shift+Tab");
  await expectUnobscuredFocus(recentRankPlayerLinks.nth(-6));
  await recentRankScrollbar.press("End");
  await expect(recentRankPlayerLinks.last()).toHaveAttribute(
    "href",
    `/matches/${encodeURIComponent(matchId)}`,
  );
  await recentRankPlayerLinks.last().click();
  await expect(page.getByRole("heading", { name: "第1試合の結果" })).toBeVisible();
});

test("keeps the row and its result visible together on narrow comparisons", async ({
  analysis,
  page,
}) => {
  await page.setViewportSize({ height: 812, width: 320 });
  await openAnalysis(page, analysis);
  const matrix = page.getByRole("region", { name: "ぽんたの順位の切り替わり", exact: true });
  await matrix.scrollIntoViewIfNeeded();
  await matrix.evaluate((area) => {
    area.scrollLeft = area.scrollWidth;
  });
  const firstRow = matrix.getByRole("row").nth(1);
  await expect(firstRow.getByRole("rowheader")).toBeInViewport({ ratio: 1 });
  await expect(firstRow.getByRole("cell").last()).toBeInViewport({ ratio: 1 });

  await page.getByRole("tab", { name: "今の差" }).click();
  const basic = page.getByRole("region", { name: "プレーヤー別の順位と基礎比較" });
  await basic.focus();
  await page.keyboard.press("Tab");
  await expectUnobscuredFocus(basic.getByRole("button", { name: "ぽんたの順位推移を見る" }));
  await expect(basic.getByRole("rowheader", { name: "ぽんた" })).toBeInViewport({ ratio: 1 });
});

test("distinguishes priorities from board conditions and restores the exact action after a match", async ({
  analysis,
  page,
}) => {
  await openAnalysis(page, analysis);
  const tab = page.getByRole("tab", { name: "次戦に備える" });
  await tab.click();
  await expect(tab).toBeFocused();
  await expect(page.getByRole("region", { name: "選択中の試合" })).toBeVisible();
  const review = page.getByRole("tabpanel", { name: "次戦に備える" });
  const people = review.getByRole("tablist", { name: "対象プレーヤー" });
  const current = people.getByRole("tab", { name: "ぽんた" });
  await expect(current).toHaveAttribute("aria-selected", "true");
  await expect(review.getByRole("tabpanel", { name: "ぽんた" })).toBeVisible();
  const tradeoff = review.getByRole("region", { name: "目的ごとの得失を比べる" });
  await expect(
    tradeoff.getByRole("heading", { name: /移動カードを買える余裕がありますか/u }),
  ).toBeVisible();
  await expect(tradeoff.getByRole("heading", { name: "優勝を狙う" })).toBeVisible();
  await expect(tradeoff.getByRole("heading", { name: "下位を避ける" })).toBeVisible();
  await expect(tradeoff.getByText("譲る機会・リスク")).toHaveCount(2);
  await expect(tradeoff.getByText("赤マスのある近道なら先着を狙える")).toHaveCount(1);
  await expect(tradeoff.getByText("手を見直す目安")).toHaveCount(2);
  const comparison = review
    .getByRole("figure")
    .getByRole("table", { name: "同じ条件で比べた指標" });
  await expect(comparison).toContainText("目的地への到着が多い考察の着目点");
  await expect(comparison).toContainText("21 / 3組+66.67");
  const evidence = review.getByRole("button", { name: "根拠と反例" });
  await evidence.click();
  const summary = page.getByRole("dialog", { name: "根拠と反例" });
  await summary.getByRole("button", { name: /比較の内訳/u }).click();
  await expect(summary.getByText(/全12戦/u)).toBeVisible();
  await expect(summary.getByText("本人は3回（最終1位）")).toBeVisible();
  const win = summary.getByRole("link", { name: "第1戦の試合結果を開く" });
  await win.click();
  await checkRecordedResult(page, "ぽんた", 1, 3);
  await page.goBack();
  await expect(win).toBeFocused();
  await page.setViewportSize({ height: 844, width: 390 });
  await expect(summary.getByText(/開催を一つずつ除いても/u)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(summary).toHaveCount(0);
  await expect(evidence).toBeFocused();
  await expect(comparison).toBeVisible();
  expect(
    await comparison.evaluate((table) => table.getBoundingClientRect().right <= window.innerWidth),
  ).toBe(true);
  await evidence.click();
  await expect(summary.getByText(/全12戦/u)).toBeVisible();
  await summary.getByRole("button", { name: "ダイアログを閉じる" }).click();
  await expect(summary).toHaveCount(0);
  await expect(evidence).toBeFocused();
  const next = people.getByRole("tab", { name: "いーゆー" });
  await current.press("ArrowLeft");
  await expect(next).toBeFocused();
  await expect(current).toHaveAttribute("aria-selected", "true");
  await expect(tradeoff).toBeVisible();
  await next.press("Enter");
  await expect(next).toBeFocused();
  await expect(review.getByRole("tabpanel", { name: "いーゆー" })).toBeVisible();
  await expect(page).toHaveURL(
    (url) =>
      url.hash === "#review-member-member_eu" &&
      url.searchParams.get("focusMatchId") === analysis.matchId,
  );
  const reviewUrl = page.url();
  const branches = review.getByRole("region", { name: "状況で使い分ける手" });
  const question = "カードを使うと、相手の手番より先に目的地へ届きそうですか？";
  await expect(branches.getByRole("heading", { name: question })).toBeVisible();
  await expect(review.getByText(question)).toHaveCount(1);
  const first = branches.getByRole("listitem").filter({ hasText: "相手も先着を狙えるとき" });
  await expect(first.getByText(/売り場を見送り、移動カードで/u)).toBeVisible();
  await expect(first.getByText("外すと次の移動手段が減ります。")).toBeVisible();
  await expect(first.getByText(/競う相手が残れば直行を続け、全員が離れたら/u)).toBeVisible();
  const second = branches.getByRole("listitem").filter({ hasText: "届きそうな相手がいないとき" });
  await expect(second.getByText("相手に援助金を譲るかもしれません。")).toBeVisible();
  await expect(second.getByText(/先着されそうで手持ちで届くなら/u)).toBeVisible();
  const alternative = review.getByRole("button", { name: /別の見方/u });
  await alternative.click();
  await expect(review.getByText(/代わりのカードが残るなら/u)).toBeVisible();
  const hand = second.getByRole("button", { name: /カードを残し、通常のサイコロ/u });
  await hand.press("Enter");
  await expect(hand).toHaveAttribute("aria-expanded", "true");
  await expect(second.getByText("目的地に近い人と自分の位置を比べます。")).toBeVisible();
  await expect(first.getByRole("button")).toHaveAttribute("aria-expanded", "false");
  const trigger = branches.getByRole("button", { name: "この手の根拠" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "この手の根拠" });
  const breakdown = dialog.getByRole("button", { name: /比較の内訳/u });
  await expect(breakdown).toHaveAttribute("aria-expanded", "false");
  await breakdown.press("Enter");
  await expect(dialog.getByText(/同じ開催内で/u)).toBeVisible();
  const counter = dialog.getByRole("group", { name: "逆の結果になった組み合わせ" });
  await expect(counter.getByRole("link")).toHaveCount(2);
  await expect(counter.getByText("2回（最終4位）")).toBeVisible();
  await expect(dialog.getByRole("link", { name: "第1戦の試合結果を開く" })).toHaveCount(2);
  const link = counter.getByRole("link", { name: "第1戦の試合結果を開く" });
  await link.click();
  await checkRecordedResult(page, "いーゆー", 4, 2);
  await page.goBack();
  await expect(page).toHaveURL(reviewUrl);
  await expect(link).toBeFocused();
  await expect(link).toBeInViewport();
  await expect(breakdown).toHaveAttribute("aria-expanded", "true");
  await dialog.getByRole("button", { name: "ダイアログを閉じる" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(hand).toHaveAttribute("aria-expanded", "true");
  await expect(alternative).toHaveAttribute("aria-expanded", "true");
  await expect(review.getByText(/代わりのカードが残るなら/u)).toBeVisible();
  await expect(next).toHaveAttribute("aria-selected", "true");
});

test("shows the last AI reading without a new generation and replaces it on publication", async ({
  analysis,
  page,
}) => {
  const player = analysis.reviewFixture.players.find((entry) => entry.previous);
  if (!player?.previous) throw new Error("Missing previous reading");
  player.status = "not_generated";
  const previous = player.previous;
  await page.setViewportSize({ height: 812, width: 375 });
  await openAnalysis(page, analysis);
  await page.getByRole("tab", { name: "次戦に備える" }).click();
  await page.getByRole("tab", { name: player.displayName }).click();
  await expect(page.getByText(/前回の考察を表示中.*11戦/u)).toBeVisible();
  const ledger = page.getByRole("region", { name: "選択中の試合" });
  await expect(ledger).toHaveCount(0);
  const person = page.getByRole("tab", { name: player.displayName });
  await person.evaluate((element) => element.scrollIntoView({ block: "start" }));
  await person.press("Shift+Tab");
  await expectUnobscuredFocus(page.getByRole("tab", { name: "次戦に備える" }));
  const latest = page.getByRole("button", { name: "最新の状態に戻る" });
  const previousButton = page.getByRole("button", { name: "前回の考察を見る" });
  await latest.press("Enter");
  await expect(ledger).toBeVisible();
  await expectUnobscuredFocus(previousButton);
  await previousButton.press("Enter");
  await expectUnobscuredFocus(latest);
  await expect(page.getByText(/追加の1戦は/u)).toBeVisible();
  await expect(page.getByText("今回の分析で表示できる考察はありません。")).toHaveCount(0);
  await expect(page.getByRole("figure")).toContainText("優勝以外（8戦）");
  await expect(page.getByRole("navigation", { name: "選択範囲の全試合で確かめる" })).toHaveCount(0);
  await page.getByRole("button", { name: "根拠と反例" }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleDescription(/前回分.*11戦/u);
  const link = page.getByRole("dialog").getByRole("link", { name: "第1戦の試合結果を開く" });
  await link.click();
  await checkRecordedResult(page, player.displayName, 3, 3);
  player.status = "generating";
  await page.goBack();
  await expect(link).toBeFocused();
  await expect(ledger).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByText(/生成を受け付けました/u)).toBeVisible();
  const alternative = page.getByRole("button", { name: /別の見方/u });
  await alternative.click();
  analysis.publishNextAnalysis();
  await page.getByRole("button", { name: "表示を更新" }).click();
  await expect(page.getByText(/追加の2戦は/u)).toBeVisible();
  await expect(alternative).toHaveAttribute("aria-expanded", "true");
  await expect(ledger).toHaveCount(0);
  player.status = "ready";
  player.previous = null;
  player.current = {
    ...previous.reading,
    readingId: "new-reading",
    answer: {
      status: "hold",
      hold: "比較できる試合が足りません。",
      holdRefs: previous.reading.citations.map(({ id }) => id),
      check: "目的地への到着回数を確認しましょう。",
    },
  };
  await page.getByRole("button", { name: "表示を更新" }).click();
  await expect(page.getByRole("heading", { name: "今回は判断を保留" })).toBeVisible();
  await expect(ledger).toBeVisible();
  await expect(page.getByText(/前回の考察を表示中/u)).toHaveCount(0);
  await expect(page.getByRole("figure")).toHaveCount(0);
});

test("restores the cited match after an expired analysis resolves to the same reading", async ({
  analysis,
  page,
}) => {
  const player = analysis.reviewFixture.players.find((entry) => entry.previous);
  if (!player?.previous) throw new Error("Missing previous reading");
  await openAnalysis(page, analysis);
  await page.getByRole("tab", { name: "次戦に備える" }).click();
  await page.getByRole("tab", { name: player.displayName }).click();
  await page.getByRole("button", { name: "前回の考察を見る" }).click();
  await page.getByRole("button", { name: "根拠と反例" }).click();
  const dialog = page.getByRole("dialog", { name: "根拠と反例" });
  const link = dialog.getByRole("link", { name: "第1戦の試合結果を開く" });
  await link.click();
  await checkRecordedResult(page, player.displayName, 3, 3);

  // A new analysis is published between the cached status and the live reading.
  const originalId = analysis.reviewFixture.artifact.artifactId;
  await page.route(/\/v3\/review(?:\?.*)?$/u, async (route) => {
    if (new URL(route.request().url()).searchParams.get("artifactId") !== originalId)
      return route.fallback();
    analysis.publishNextAnalysis();
    await route.fulfill({
      status: 410,
      json: {
        code: "ANALYSIS_ARTIFACT_EXPIRED",
        status: 410,
        title: "Artifact expired",
        detail: "The requested artifact is no longer retained.",
        type: "about:blank",
      },
    });
  });
  await page.goBack();
  await expect(page.getByText(/追加の2戦は/u)).toBeAttached();
  await expect(link).toBeFocused();
});

test("keeps previous evidence explicit on mobile and leaves it when returning to the latest status", async ({
  analysis,
  page,
}) => {
  await page.setViewportSize({ height: 812, width: 375 });
  await openAnalysis(page, analysis);
  await page.getByRole("tab", { name: "次戦に備える" }).click();
  const people = page.getByRole("tablist", { name: "対象プレーヤー" });
  await people.getByText("おーたか", { exact: true }).click();
  const past = page.getByRole("button", { name: "前回の考察を見る" });
  await expect(past).toBeVisible();
  await expect(page.getByRole("button", { name: "根拠と反例" })).toHaveCount(0);
  await past.click();
  await expect(page.getByRole("region", { name: "選択中の試合" })).toHaveCount(0);
  await expect(page.getByRole("figure")).toContainText("優勝以外（8戦）");
  await page.getByRole("button", { name: "根拠と反例" }).click();
  const dialog = page.getByRole("dialog", { name: "根拠と反例" });
  await expect(dialog).toHaveAccessibleDescription(/おーたか.*前回分.*11戦/u);
  await expect(dialog.getByText(/全11戦/u)).toBeVisible();
  await expect(dialog.getByText(/全12戦/u)).toHaveCount(0);
  await expect(dialog.getByText("本人は3回（最終3位）")).toBeVisible();
  const link = dialog.getByRole("link", { name: "第1戦の試合結果を開く" });
  await link.click();
  await checkRecordedResult(page, "おーたか", 3, 3);
  // The article is mutable even while the pinned calculation stays the same.
  // Do not restore the dialog until the API confirms that its previous reading still exists.
  const recheck = createDeferred();
  await page.route(/\/v3\/review(?:\?.*)?$/u, async (route) => {
    await recheck.promise;
    await route.fallback();
  });
  try {
    const reading = page.waitForRequest((request) =>
      new URL(request.url()).pathname.endsWith("/v3/review"),
    );
    await page.goBack();
    await reading;
    await expect(page.getByRole("tab", { name: "次戦に備える" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "最新の状態に戻る" })).toHaveCount(0);
  } finally {
    recheck.resolve();
  }
  await expect(link).toBeFocused();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "最新の状態に戻る" }).click();
  await expect(page.getByRole("region", { name: "選択中の試合" })).toBeVisible();
  await expect(past).toBeVisible();
  await expect(page.getByRole("button", { name: "根拠と反例" })).toHaveCount(0);
  await expect(people.getByRole("tab", { name: "おーたか" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("keeps a hold and its sources distinct from selectable actions", async ({
  analysis,
  page,
}) => {
  await openAnalysis(page, analysis);
  await page.getByRole("tab", { name: "次戦に備える" }).click();
  await page
    .getByRole("tablist", { name: "対象プレーヤー" })
    .getByText("あかねまみ", { exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "今回は判断を保留" })).toBeVisible();
  await expect(
    page.getByRole("tabpanel", { name: "次戦に備える" }).getByRole("figure"),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "保留の根拠を見る" }).click();
  const dialog = page.getByRole("dialog", { name: "保留の根拠" });
  await expect(dialog).toContainText("勝利（0戦）");
  await expect(dialog).toContainText("比較できません");
  await expect(dialog.getByRole("link")).toHaveCount(0);
});

test("keeps the gap subject and focused match when opening evidence and returning", async ({
  analysis,
  page,
}) => {
  let aggregateReads = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/v5/aggregate")) aggregateReads += 1;
  });
  await openAnalysis(page, analysis);
  await page.getByRole("tab", { name: "勝因候補", exact: true }).click();
  const subject = page.getByRole("radio", { name: "ぽんた", exact: true });
  await page
    .getByRole("group", { name: "記録別の差の対象" })
    .getByText("ぽんた", { exact: true })
    .click();
  await expect(subject).toBeChecked();
  await expect(subject).toBeFocused();
  await expect(page.getByRole("table", { name: "記録別の見込みとの差（ぽんた）" })).toContainText(
    "6戦",
  );
  expect(new URL(page.url()).searchParams.get("focusMatchId")).toBe(analysis.matchId);
  expect(new URL(page.url()).searchParams.get("expectedRankGapMemberId")).toBe("member_ponta");
  expect(aggregateReads).toBe(1);

  await page.setViewportSize({ height: 844, width: 390 });
  await expect(subject).toBeChecked();
  await page.getByRole("button", { name: "ぽんたの根拠の試合を見る" }).click();
  const dialog = page.getByRole("dialog", { name: "見込みとの差の根拠試合" });
  await expect(dialog).toContainText("売り場で現金を作って逃げ切った");
  await dialog.getByRole("link", { name: "第1戦の試合結果を開く" }).click();
  await expect(page.getByRole("heading", { name: "第1試合の結果" })).toBeVisible();
  await page.goBack();
  await expect(subject).toBeChecked();
  await expect(page.getByRole("table", { name: "記録別の見込みとの差（ぽんた）" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("focusMatchId")).toBe(analysis.matchId);
});

async function checkRecordedResult(page: Page, player: string, rank: number, arrivals: number) {
  await expect(page.getByRole("heading", { name: "第1試合の結果" })).toBeVisible();
  const row = page
    .getByRole("list", { name: "試合の順位と成績" })
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: player }) });
  await expect(row.getByText(`${rank}位`, { exact: true })).toBeVisible();
  await expect(row.getByLabel(`${player}の事件簿`)).toContainText(`目的地${arrivals}回`);
}

async function openAnalysis(page: Page, context: AnalysisContext) {
  const params = new URLSearchParams({
    gameTitleId: context.gameTitleId,
    seasonMasterId: context.seasonMasterId,
    mapMasterId: context.mapMasterId,
    focusMatchId: context.matchId,
    view: "flow",
  });
  await page.goto(`/analytics/series?${params}`);
  await expect(page.getByRole("table", { name: "直近の試合順位" })).toBeVisible();
}

test("reveals conditional outcomes on mobile without carrying them to a different player", async ({
  analysis,
  page,
}) => {
  const reading = analysis.reviewFixture.players.find(
    (p) => p.memberId === "member_ponta",
  )?.current;
  if (!reading) throw new Error("Missing player");
  setRevenueComparison(reading);
  await page.setViewportSize({ height: 812, width: 360 });
  await openAnalysis(page, analysis);
  await page.getByRole("tab", { name: "次戦に備える" }).click();
  await page.getByRole("button", { name: "物件収益順位ごとの入賞率と最終順位" }).click();
  const ranks = page.getByRole("table", { name: "物件収益順位別の最終順位と入賞率" });
  await expect(ranks).toBeVisible();
  await expect(ranks).toContainText("66.7%2/3戦");
  expect(
    await ranks.evaluate((table) => table.getBoundingClientRect().right <= window.innerWidth),
  ).toBe(true);
  const related = page.getByRole("navigation", { name: "選択範囲の全試合で確かめる" });
  const link = related.getByRole("link", { name: "物件収益と最終順位" });
  const origin = page.url();
  await expect(related.getByRole("link")).toHaveCount(2);
  await expect(related).toContainText("選択範囲の全試合で確かめる（12戦）");
  await link.click();
  await expect(page.getByRole("heading", { name: "物件収益と最終順位" })).toBeFocused();
  const target = new URL(page.url());
  expect(target.hash).toBe("#metric-revenue-outcome");
  for (const key of ["gameTitleId", "seasonMasterId", "mapMasterId", "focusMatchId"])
    expect(target.searchParams.get(key)).toBe(new URL(origin).searchParams.get(key));
  await page.goBack();
  await expect(page).toHaveURL(origin);
  await expect(link).toBeFocused();
  await expect(ranks).toBeVisible();
  await page
    .getByRole("tablist", { name: "対象プレーヤー" })
    .getByText("いーゆー", { exact: true })
    .click();
  await expect(ranks).toHaveCount(0);
});

test("moves from the reviewed player to their shop records and back from a different analysis tab", async ({
  analysis,
  page,
}) => {
  const reading = analysis.reviewFixture.players.find(
    (entry) => entry.memberId === "member_ponta",
  )?.current;
  const citation = reading?.citations[0];
  if (!citation || reading?.answer.status !== "proposal") throw new Error("Missing proposal");
  reading.answer.evidence = ["N-S"];
  for (const action of reading.answer.actions) action.refs = ["N-S"];
  citation.id = "N-S";
  citation.label = "目的地に着かなかった試合でのカード売り場停車回数";
  citation.groups = [
    { label: "入賞", count: 4, mean: 2 },
    { label: "下位", count: 5, mean: 1 },
  ];
  delete citation.figure;
  await page.setViewportSize({ height: 812, width: 360 });
  await openAnalysis(page, analysis);
  await page.getByRole("tab", { name: "次戦に備える" }).click();
  const related = page.getByRole("navigation", { name: "選択範囲の全試合で確かめる" });
  for (const [text, heading] of [
    ["売り場の停車回数と見込みとの差", "カード売り場（ぽんた）"],
    ["売り場への停車と目的地到着の有無", "カード売り場と目的地"],
  ] as const) {
    const link = related.getByRole("link", { name: text });
    await link.click();
    const section = page.getByRole("heading", { name: heading, exact: true });
    await expect(section).toBeFocused();
    await expect(section).toBeInViewport();
    await page.goBack();
    await expect(link).toBeFocused();
    await expect(link).toBeInViewport();
  }
});
