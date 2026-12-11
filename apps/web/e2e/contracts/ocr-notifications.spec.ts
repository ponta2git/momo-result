import type { DiscordFailure } from "../../../../scripts/e2e/discord-recorder.mjs";
import {
  discordAttempts,
  discordRetryAfterMs,
  scriptDiscordFailures,
} from "../../../../scripts/e2e/discord-recorder.mjs";
import { expect, expectOk, test } from "../system/support";
import {
  createRead,
  delivered,
  enableOcrNotifications,
  messages,
  ocrNonce,
  outcomes,
  receipt,
  recordedMessages,
  release,
  reread,
  runtime,
  screens,
  seedMasters,
  submission,
  successfulMembers,
  waitForRecheck,
  waitForStarted,
  withDiscordResponsesHeld,
} from "./ocr-support";

// The controlled Worker and notification settings are owned by this isolated run.
// One worker serializes their use; no browser fixture is requested by these tests.
test.beforeEach(async ({ request }) => enableOcrNotifications(request));
test.afterEach(async () => {
  await Promise.all(screens.map((screen) => release(screen)));
});

test("waits for every admitted image and delivers one grouped result", async ({
  request,
  e2eRun,
}) => {
  await outcomes({
    total_assets: "needs_review",
    revenue: "success",
    incident_log: "hold:success",
  });
  const operation = await createRead(request, e2eRun, await seedMasters(request, e2eRun), screens);
  await waitForStarted("incident_log");
  await expect.poll(() => successfulMembers(operation.id)).toBe(2);
  await waitForRecheck();
  expect((await submission(request, operation.id)).status).toBe("open");
  expect(await messages(operation.id)).toEqual([]);
  await release("incident_log");
  expect(await delivered(request, operation)).not.toMatch(/成功|要確認|[123]件/u);
});

test("a pending Discord response permits another OCR receipt and reading its review draft", async ({
  request,
  e2eRun,
}) => {
  const masters = await seedMasters(request, e2eRun);
  await outcomes({ total_assets: "success" });
  const operations = await withDiscordResponsesHeld(async () => {
    const first = await createRead(request, e2eRun, masters, ["total_assets"]);
    await expect.poll(() => messages(first.id), { timeout: 45_000 }).toHaveLength(1);
    const second = await createRead(request, e2eRun, masters, ["total_assets"]);
    await expect.poll(() => receipt(second.id), { timeout: 45_000 }).not.toBeNull();
    expect((await submission(request, second.id)).status).toBe("settled");
    const review = await request.get(`/api/match-drafts/${second.draftId}/review`);
    await expectOk(review, "read the saved OCR review while Discord is pending");
    expect(await review.json()).toMatchObject({
      draft: { matchDraftId: second.draftId },
      ocrDrafts: [expect.objectContaining({ requestedScreenType: "total_assets" })],
    });
    expect((await receipt(first.id)).messageId).toBeNull();
    return [first, second];
  });
  for (const operation of operations) await delivered(request, operation);
});

test("Discord retries recover one message after rate limiting, outage and a lost response while rejected sends stay failed", async ({
  request,
  e2eRun,
}) => {
  const masters = await seedMasters(request, e2eRun);
  const { controlDir } = await runtime();
  async function submitWithFailures(failures: DiscordFailure[]) {
    await outcomes({ total_assets: "hold:success" });
    const operation = await createRead(request, e2eRun, masters, ["total_assets"]);
    const nonce = ocrNonce(operation.id);
    await waitForStarted("total_assets");
    await scriptDiscordFailures(controlDir, nonce, failures);
    await release("total_assets");
    return { operation, nonce };
  }

  const rejected = await submitWithFailures(["forbidden"]);
  const failedReceipt = {
    status: "FAILED",
    attempts: 1,
    partAttempts: 1,
    messageId: null,
    lastError: "delivery_failed",
  };
  await expect
    .poll(() => receipt(rejected.operation.id), { timeout: 45_000 })
    .toMatchObject(failedReceipt);

  const recovering = await submitWithFailures(["rate-limit", "unavailable", "lost-response"]);
  await delivered(request, recovering.operation);
  const attempts = await discordAttempts(controlDir, recovering.nonce);
  expect(attempts.map(({ outcome }) => outcome)).toEqual([
    "rate-limit",
    "unavailable",
    "lost-response",
    "success",
  ]);
  expect(new Set(attempts.map(({ nonce }) => nonce))).toEqual(new Set([recovering.nonce]));
  const [limited, next] = attempts;
  if (!limited || !next) throw new Error("Missing rate-limit retry evidence");
  expect(next.at - limited.at).toBeGreaterThanOrEqual(discordRetryAfterMs);
  const posted = await recordedMessages();
  const accepted = posted.filter((message) =>
    message.body.content.includes(`/review/${recovering.operation.draftId}`),
  );
  expect(accepted).toHaveLength(1);
  expect(await receipt(recovering.operation.id)).toMatchObject({
    status: "DELIVERED",
    attempts: 4,
    partAttempts: 4,
    messageId: accepted[0]?.id,
  });

  // The Worker completed three automatic retries for other work after the terminal 403.
  expect(await receipt(rejected.operation.id)).toMatchObject(failedReceipt);
  expect((await discordAttempts(controlDir, rejected.nonce)).map(({ outcome }) => outcome)).toEqual(
    ["forbidden"],
  );
  expect(
    posted.filter((message) =>
      message.body.content.includes(`/review/${rejected.operation.draftId}`),
    ),
  ).toHaveLength(0);
});

for (const allFailed of [false, true]) {
  test(`${allFailed ? "total" : "partial"} failures notify only failed screens`, async ({
    request,
    e2eRun,
  }) => {
    await outcomes({
      total_assets: "failed",
      revenue: allFailed ? "failed" : "success",
      incident_log: allFailed ? "failed" : "success",
    });
    const operation = await createRead(
      request,
      e2eRun,
      await seedMasters(request, e2eRun),
      screens,
    );
    const text = await delivered(request, operation);
    expect(text).toContain("総資産");
    expect(text).not.toMatch(/成功|要確認|ParserFailed|fixture_/u);
    if (allFailed) {
      expect(text.indexOf("総資産")).toBeLessThan(text.indexOf("収益"));
      expect(text.indexOf("収益")).toBeLessThan(text.indexOf("事件簿"));
    } else {
      expect(text).not.toMatch(/収益|事件簿/u);
    }
  });
}

test("a new read on the same draft leaves its earlier operation and result unchanged", async ({
  request,
  e2eRun,
}) => {
  await outcomes({ total_assets: "success" });
  const original = await createRead(request, e2eRun, await seedMasters(request, e2eRun), [
    "total_assets",
  ]);
  const originalText = await delivered(request, original);
  const originalState = await submission(request, original.id);
  await outcomes({ total_assets: "failed" });
  const next = await reread(request, original, e2eRun);
  expect(next.id).not.toBe(original.id);
  expect(next.draftId).toBe(original.draftId);
  expect(await delivered(request, next)).toContain("総資産");
  expect(await submission(request, original.id)).toEqual(originalState);
  expect((await messages(original.id))[0]?.body.content).toBe(originalText);
});
