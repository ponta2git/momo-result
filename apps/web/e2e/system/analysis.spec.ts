import type { components } from "../../src/shared/api/generated";
import { recordedMessages, sql, withDiscordResponsesHeld } from "../contracts/ocr-support";
import { readAggregate, waitForPublished } from "../fixtures/analysis";
import { seedConfirmedContext } from "../fixtures/records";
import { expect, expectGeneratedId, expectOk, selectControlOption, test } from "./support";

type Aggregate = components["schemas"]["SeriesAnalysisAggregateV5Response"];
type AnalysisReceipt = { id: string; revision: string; matches: string[]; messageIds: string[] };

test("saved and edited results reach worker analysis, the browser and the original match", async ({
  e2eRun,
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const { fixture, first, initialPoints } = await withDiscordResponsesHeld(async () => {
    const confirmed = await seedConfirmedContext(request, e2eRun);
    await expect
      .poll(
        async () =>
          (await recordedMessages()).some((message) =>
            message.body.content.includes(`/matches/${confirmed.matchId}`),
          ),
        { timeout: 45_000 },
      )
      .toBe(true);
    const published = await waitForPublished(request, confirmed.gameTitleId);
    const initial = await readAggregate(request, confirmed, published);
    expect(initial.scope.matchCount).toBe(1);
    expect(initial.strategyScatter.points).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          matchId: confirmed.matchId,
          memberId: "member_ponta",
          totalAssetsManYen: 400,
        }),
      ]),
    );
    return { fixture: confirmed, first: published, initialPoints: initial.strategyScatter.points };
  });

  const firstNotification = await waitForDeliveredAnalysis(fixture, first.inputRevision);
  await page.goto("/admin/analysis");
  await selectControlOption(
    page,
    page.getByRole("combobox", { name: "対象作品" }),
    fixture.gameTitleId,
  );
  const recalculated = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/admin/series-analysis/recalculations") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "この作品を再計算" }).click();
  const manualResponse = await recalculated;
  expect(manualResponse.status()).toBe(202);
  const accepted =
    (await manualResponse.json()) as components["schemas"]["SeriesAnalysisRecalculationAcceptedResponse"];
  // Identical inputs can reuse the published artifact. Wait for this manual run to finish.
  const manual = await waitForPublished(
    request,
    fixture.gameTitleId,
    undefined,
    accepted.acceptedAt,
  );
  expect(manual.inputRevision).toBe(first.inputRevision);
  const manualAggregate = await readAggregate(request, fixture, manual);
  expect(manualAggregate.scope.matchCount).toBe(1);
  expect(manualAggregate.strategyScatter.points).toEqual(initialPoints);
  expect((await analysisReceipts(fixture.gameTitleId)).map((entry) => entry.id)).toEqual([
    firstNotification,
  ]);

  await page.goto(`/matches/${fixture.matchId}`);
  await page.getByRole("link", { name: "試合結果を編集" }).click();
  await page.getByLabel("ぽんた 総資産（万円）", { exact: true }).fill("7654");
  await page.getByRole("button", { exact: true, name: "保存" }).click();
  await expect(page).toHaveURL(`/m/${fixture.matchPublicId}`);
  const updated = await waitForPublished(request, fixture.gameTitleId, manual.artifactId);
  expect(updated.inputRevision).not.toBe(first.inputRevision);
  const aggregate = await readAggregate(request, fixture, updated);
  expect(aggregate.artifact.artifactId).toBe(updated.artifactId);
  expect(aggregate.scope.matchCount).toBe(1);
  const editNotification = await waitForDeliveredAnalysis(fixture, updated.inputRevision);
  expect(editNotification).not.toBe(firstNotification);
  // The later edit has traversed the same receipt queue as the manual calculation.
  // This also catches a delayed extra receipt, including one with no match targets.
  expect((await analysisReceipts(fixture.gameTitleId)).map((entry) => entry.id).toSorted()).toEqual(
    [firstNotification, editNotification].toSorted(),
  );
  expect(aggregate.strategyScatter.points).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        matchId: fixture.matchId,
        memberId: "member_ponta",
        totalAssetsManYen: 7654,
      }),
    ]),
  );

  await page.getByRole("link", { name: "前後の戦績を見る" }).click();
  // Navigation may retain the status prefetched before publication. Refresh is the user-facing
  // transition to the latest immutable result; the first aggregate request need not be current.
  const refresh = page.getByRole("button", { exact: true, name: "表示を更新" });
  await expect(refresh).toBeEnabled();
  const browserAggregate = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname.endsWith("/v5/aggregate") &&
      url.searchParams.get("artifactId") === updated.artifactId
    );
  });
  await refresh.click();
  const rendered = await browserAggregate;
  await expectOk(rendered, "browser aggregate");
  const renderedBody = (await rendered.json()) as Aggregate;
  expect(renderedBody.artifact.artifactId).toBe(updated.artifactId);
  await expect(page.getByRole("table", { name: "直近の試合順位" })).toBeVisible();
  await page.getByRole("tab", { exact: true, name: "今の差" }).click();
  const savedMetrics = page.getByRole("table", { name: "プレーヤー別の順位と基礎比較" });
  const player = savedMetrics
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: "ぽんた" }) });
  await expect(player).toContainText("7654万円");
  await page.getByRole("tab", { exact: true, name: "推移" }).click();
  const source = page
    .getByRole("table", { name: "直近の試合順位" })
    .getByRole("link", { name: /^ぽんた、第1戦、1位(?:、この試合)?。試合結果を見る$/u });
  await expect(source).toHaveAttribute("href", `/matches/${fixture.matchId}`);
  await source.click();
  await expect(page.getByRole("heading", { name: "第1試合の結果" })).toBeVisible();
});

async function analysisReceipts(titleId: string): Promise<AnalysisReceipt[]> {
  const id = expectGeneratedId(titleId, "analysis notification title");
  const rows = await sql(`SELECT json_build_object('id',n.id,
      'revision',n.payload #>> '{data,currentAnalysis,inputRevision}',
      'matches',ARRAY(SELECT t.target_id FROM discord_notification_targets t
        WHERE t.notification_id=n.id AND t.target_kind='match'),
      'messageIds',ARRAY(SELECT p.delivered_message_id FROM discord_notification_parts p
        WHERE p.notification_id=n.id AND p.status='DELIVERED' AND n.status='DELIVERED'
          AND n.schema_version=1 AND n.renderer_version=1 ORDER BY p.part_no))
    FROM discord_notifications n WHERE n.family='result' AND n.kind='analysis_completed'
      AND n.payload #>> '{data,gameTitleId}'='${id}'`);
  return rows
    .split("\n")
    .filter(Boolean)
    .map((row) => JSON.parse(row) as AnalysisReceipt);
}

async function waitForDeliveredAnalysis(
  fixture: { gameTitleId: string; matchId: string },
  revision: string,
): Promise<string> {
  let notificationId = "";
  await expect
    .poll(
      async () => {
        const [receipts, posts] = await Promise.all([
          analysisReceipts(fixture.gameTitleId),
          recordedMessages(),
        ]);
        const posted = new Set(
          posts
            .filter((message) => message.body.content.includes(`/matches/${fixture.matchId}`))
            .map((message) => message.id),
        );
        notificationId =
          receipts.find(
            (entry) =>
              entry.revision === revision &&
              entry.matches.includes(fixture.matchId) &&
              entry.messageIds.some((id) => posted.has(id)),
          )?.id ?? "";
        return notificationId;
      },
      { timeout: 45_000 },
    )
    .not.toBe("");
  return notificationId;
}

test("an unavailable analysis read does not prevent saving and reading match results", async ({
  e2eRun,
  page,
  request,
}) => {
  const fixture = await seedConfirmedContext(request, e2eRun);
  await page.route("**/api/analytics/series-comparison/v2/status?*", (route) =>
    route.abort("failed"),
  );
  await page.goto(`/analytics/series?gameTitleId=${fixture.gameTitleId}`);
  await expect(page.getByRole("heading", { name: "戦績データを取得できません" })).toBeVisible();
  await page.getByRole("link", { exact: true, name: "試合" }).click();
  await page.locator(`a[href="/m/${fixture.matchPublicId}"]:visible`).click();
  await page.getByRole("link", { name: "試合結果を編集" }).click();
  await page.getByLabel("ぽんた 総資産（万円）", { exact: true }).fill("5432");
  await page.getByRole("button", { exact: true, name: "保存" }).click();
  await expect(page).toHaveURL(`/m/${fixture.matchPublicId}`);
  await page.reload();
  await expect(page.getByRole("heading", { name: "第1試合の結果" })).toBeVisible();
  const response = await request.get(`/api/matches/${fixture.matchId}`);
  await expectOk(response, "saved record while analysis read is unavailable");
  expect(await response.json()).toMatchObject({
    players: expect.arrayContaining([
      expect.objectContaining({ memberId: "member_ponta", totalAssetsManYen: 5432 }),
    ]),
  });
});
