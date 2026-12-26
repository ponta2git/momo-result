import type { Page } from "@playwright/test";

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
  const recentRankScrollbar = page.getByRole("slider", { name: "直近順位を横スクロール" });
  const recentRankPlayerLinks = page
    .getByRole("table", { name: "直近の試合順位" })
    .getByRole("row", { name: /ぽんた/u })
    .getByRole("link");
  await recentRankScrollbar.focus();
  await recentRankScrollbar.press("Home");
  await expect(recentRankPlayerLinks.first()).toBeInViewport();
  await recentRankScrollbar.press("End");
  await expect(recentRankPlayerLinks.last()).toBeInViewport();
  await expect(recentRankPlayerLinks.last()).toHaveAttribute(
    "href",
    `/matches/${encodeURIComponent(matchId)}`,
  );
  await recentRankPlayerLinks.last().click();
  await expect(page.getByRole("heading", { name: "第1試合の結果" })).toBeVisible();
});

test("restores review disclosure and keyboard focus after returning from evidence", async ({
  analysis,
  page,
}) => {
  const { expandedReviewHypothesis } = analysis;
  await openAnalysis(page, analysis);
  const selectedMatch = page.getByRole("region", { name: "選択中の試合" });
  const purposeTabs = page.getByRole("tablist", { name: "戦績比較の目的" });
  const reviewPurposeTab = purposeTabs.getByRole("tab", { name: "次戦に備える" });
  await reviewPurposeTab.click();
  await expect(reviewPurposeTab).toHaveAttribute("aria-selected", "true");
  const nextMatchReview = page.getByRole("tabpanel", { name: "次戦に備える" });
  await expect(nextMatchReview).toBeVisible();
  await expect(reviewPurposeTab).toBeFocused();
  await expect(selectedMatch).toBeVisible();

  await page.setViewportSize({ height: 844, width: 390 });
  const firstDisclosure = nextMatchReview.getByRole("button", { name: "いーゆーのほかの仮説" });
  await firstDisclosure.click();
  await expect(firstDisclosure).toHaveAttribute("aria-expanded", "true");
  const hypothesis = page.getByRole("heading", {
    exact: true,
    name: expandedReviewHypothesis.actionHypothesis,
  });
  const article = nextMatchReview.getByRole("article").filter({ has: hypothesis });
  await expect(
    article.getByRole("heading", { name: expandedReviewHypothesis.actionHypothesis }),
  ).toBeVisible();
  const evidenceLink = article.getByRole("link", { exact: true, name: "目的地の根拠を見る" });
  await expect(evidenceLink).toHaveAttribute(
    "href",
    /[?&]view=drivers(?:&[^#]*)?#metric-destination-outcome$/u,
  );
  await evidenceLink.scrollIntoViewIfNeeded();
  const reviewUrl = page.url();
  await evidenceLink.click();
  const evidenceHeading = page.getByRole("heading", { name: "目的地到着と順位", exact: true });
  await expect(evidenceHeading).toBeFocused();
  await expect(evidenceHeading).toBeInViewport();
  await page.goBack();
  await expect(page).toHaveURL(reviewUrl);
  await expect(firstDisclosure).toHaveAttribute("aria-expanded", "true");
  await expect(evidenceLink).toBeFocused();
  await expect(evidenceLink).toBeInViewport();
});

test("opens a saved match from the playbook comparison on mobile", async ({ analysis, page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await openAnalysis(page, analysis);
  await page.getByRole("tab", { name: "次戦に備える" }).click();
  const otherConditions = page.getByRole("button", { name: "いーゆーの仮説に含まれない条件" });
  await expect(otherConditions).toHaveAccessibleDescription("未比較4件");
  await otherConditions.click();
  const reasons = page.getByRole("dialog", { name: "いーゆーの仮説に含まれない条件" });
  await expect(reasons).toContainText("総資産が本人の下位25%相当");
  await expect(reasons).toContainText("入賞0戦、下位3戦");
  await page.keyboard.press("Escape");
  await expect(otherConditions).toBeFocused();
  const evidenceTrigger = page.getByRole("button", { name: "根拠・注意・試合後の確認" }).first();
  await evidenceTrigger.click();
  const reviewUrl = page.url();
  const dialog = page.getByRole("dialog", { name: "根拠・注意・試合後の確認" });
  await expect(dialog).toContainText("勝利3戦で平均2.33回、非勝利2戦で平均1回");
  await expect(dialog).toContainText("全体と同じ向きが1開催、差し引きゼロが0開催、逆向きが1開催");
  const metrics = dialog.getByRole("button", { name: "指標の採用理由と確からしさ" });
  await metrics.click();
  await expect(dialog).toContainText("全2組のうち、傾向に沿う1組、同値0組、逆向き1組");
  await dialog.getByRole("button", { name: "根拠と反例の試合" }).press("Enter");
  await expect(dialog).toContainText("傾向に沿う4組、同値1組、逆向き1組");
  await expect(dialog.getByRole("heading", { name: "反例" })).toBeVisible();
  const matchLink = dialog.getByRole("link", { name: "第1戦の試合結果を開く" });
  await matchLink.click();
  await expect(page.getByRole("heading", { name: "第1試合の結果" })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(reviewUrl);
  await expect(matchLink).toBeFocused();
  await expect(matchLink).toBeInViewport();
  await expect(metrics).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(evidenceTrigger).toBeFocused();
  await expect(page.getByRole("tabpanel", { name: "次戦に備える" })).toBeVisible();
});

test("restores the same player and open panels in a common topic on mobile", async ({
  analysis,
  page,
}) => {
  await page.setViewportSize({ height: 812, width: 375 });
  await openAnalysis(page, analysis);
  await page.getByRole("tab", { name: "次戦に備える" }).click();
  const reviewUrl = page.url();
  const trigger = page.getByRole("button", { name: /番手.*の内訳を見る/u });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: /番手/u });
  const first = dialog.getByRole("region", { name: "いーゆー" });
  const second = dialog.getByRole("region", { name: "ぽんた" });
  const third = dialog.getByRole("region", { name: "あかねまみ" });
  const matches = { name: /の根拠と反例の試合/u };
  await first.getByRole("button", matches).click();
  await expect(third).toContainText("共通欄のみ");
  await third.getByRole("button", matches).press("Enter");
  const link = third.getByRole("link", { name: "あかねまみの第1戦の試合結果を開く" });
  await link.click();
  await expect(page.getByRole("heading", { name: "第1試合の結果" })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(reviewUrl);
  await expect(link).toBeFocused();
  await expect(link).toBeInViewport();
  await expect(first.getByRole("button", matches)).toHaveAttribute("aria-expanded", "true");
  await expect(second.getByRole("button", matches)).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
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
