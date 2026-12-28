import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { describe, expect, it } from "vitest";

import { MatchDetailPage } from "@/features/matches/detail/MatchDetailPage";
import { DraftReviewPage } from "@/features/matches/workspace/DraftReviewPage";
import type { ReservationEstimate } from "@/shared/api/insightReservation";
import type { ConfirmMatchResponse } from "@/shared/api/matches";
import { makeSession, setDevUser } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { installMatchMediaController } from "@/test/doubles/dom";
import { makeMatchDraftReviewResponse } from "@/test/factories/matchDraftReview";
import { findEnabledButton } from "@/test/findEnabledButton";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";

setupMsw();

const path = "/api/analytics/series-comparison/v2/insight-reservation";
const estimate: ReservationEstimate = {
  available: true,
  generating: false,
  pendingReservation: false,
  targets: 24,
  maxMicros: 3_360_000,
};
const choice = { name: "次戦の考察を予約する（任意）" };

async function start(receipt?: ConfirmMatchResponse["insightReservation"], loseFirst = false) {
  setDevUser();
  installMatchMediaController(false);
  const user = userEvent.setup();
  const submissions: unknown[] = [];
  const keys = new Set<string>();
  server.use(
    http.get("/api/auth/me", () => HttpResponse.json({ ...makeSession(), role: "user" })),
    http.post("/api/matches", async ({ request }) => {
      submissions.push(await request.json());
      const key = request.headers.get("Idempotency-Key");
      if (key) keys.add(key);
      if (loseFirst && submissions.length === 1) return HttpResponse.error();
      return HttpResponse.json<ConfirmMatchResponse>({
        matchId: "match-1",
        matchNoInEvent: 3,
        heldEventId: "held-1",
        createdAt: "2026-01-01T00:00:00Z",
        ...(receipt ? { insightReservation: receipt } : {}),
      });
    }),
  );
  renderWithRouter(createTestQueryClient("production"), "/review/draft", [
    { path: "/review/:matchSessionId", element: <DraftReviewPage /> },
    { path: "/matches/:matchId", element: <MatchDetailPage /> },
  ]);
  const open = async () => {
    await user.click(await findEnabledButton("確定前の確認へ進む"));
    return within(await screen.findByRole("dialog", { name: "この内容で確定しますか？" }));
  };
  const dialog = await open();
  return { user, dialog, open, submissions, keys };
}

describe("OCR insight reservations", () => {
  it("lets an ordinary player opt in and only retries a lost response on explicit resubmission", async () => {
    const reads: unknown[] = [];
    server.use(
      http.get(path, ({ request }) => {
        reads.push(Object.fromEntries(new URL(request.url).searchParams));
        return HttpResponse.json({ ...estimate, generating: true });
      }),
    );
    const { dialog, open, user, submissions, keys } = await start("reserved", true);
    const checkbox = await dialog.findByRole("checkbox", choice);
    expect(checkbox).not.toBeChecked();
    expect(checkbox).toHaveAccessibleDescription(
      /最大3\.36米ドル.*表示名と確定済みの戦績.*OpenAIに送信し、AIが考察を生成/u,
    );
    expect(reads).toEqual([
      { gameTitleId: "gt_momotetsu_2", seasonMasterId: "season_current", mapMasterId: "map_east" },
    ]);
    expect(
      dialog.getByText(/桃太郎電鉄2の全6条件 × 4人分（計24件）で最大3\.36米ドル/u),
    ).toBeVisible();
    expect(dialog.getByText(/未送信分は中止/u)).toBeVisible();
    await user.click(checkbox);
    await user.click(dialog.getByRole("button", { name: "試合を確定して予約" }));
    expect(
      await screen.findByRole("heading", { name: "試合を確定できませんでした" }),
    ).toBeVisible();
    expect(submissions).toMatchObject([{ matchDraftId: "draft", reserveInsight: true }]);
    const retry = await open();
    const consent = await retry.findByRole("checkbox", choice);
    expect(consent).not.toBeChecked();
    await user.click(consent);
    await user.click(retry.getByRole("button", { name: "試合を確定して予約" }));
    expect(await screen.findByText(/次戦の考察を予約しました/u)).toBeVisible();
    expect(screen.getByRole("link", { name: "次の試合を記録" })).toBeVisible();
    expect(reads).toHaveLength(2);
    expect(submissions).toHaveLength(2);
    expect(submissions[0]).toEqual(submissions[1]);
    expect(keys.size).toBe(1);
  });

  it("saves only the match when the player skips an available reservation", async () => {
    server.use(http.get(path, () => HttpResponse.json(estimate)));
    const { dialog, user, submissions } = await start();
    await user.click(await dialog.findByRole("button", { name: "予約せず試合を確定" }));
    expect(await screen.findByText(/予約はありません/u)).toBeVisible();
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).not.toHaveProperty("reserveInsight");
  });

  it("retains the receipt even when the saved detail cannot be read", async () => {
    server.use(
      http.get(path, () => HttpResponse.json(estimate)),
      http.get("/api/matches/match-1", () => HttpResponse.error()),
    );
    const { dialog, user, submissions } = await start("reserved");
    await user.click(await dialog.findByRole("checkbox", choice));
    await user.dblClick(dialog.getByRole("button", { name: "試合を確定して予約" }));
    expect(
      await screen.findByRole("heading", { name: "試合詳細を読み込めませんでした" }),
    ).toBeVisible();
    expect(screen.getByText(/次戦の考察を予約しました/u)).toBeVisible();
    expect(submissions).toHaveLength(1);
  });

  it.each([
    ["included", /予約に含まれました/u],
    [undefined, /予約はありません/u],
  ] as const)(
    "uses the committed result when a reservation was pending (%s)",
    async (receipt, message) => {
      server.use(
        http.get(path, () => HttpResponse.json({ ...estimate, pendingReservation: true })),
      );
      const { dialog, user, submissions } = await start(receipt);
      expect(await dialog.findByText("次戦の考察は予約済みです")).toBeVisible();
      expect(dialog.queryByRole("checkbox", choice)).not.toBeInTheDocument();
      await user.click(dialog.getByRole("button", { name: "試合を確定（予約済み）" }));
      expect(await screen.findByText(message)).toBeVisible();
      expect(submissions).toHaveLength(1);
      expect(submissions[0]).not.toHaveProperty("reserveInsight");
    },
  );

  it("distinguishes a stopped reservation from a failed match confirmation", async () => {
    server.use(http.get(path, () => HttpResponse.json(estimate)));
    const { dialog, user } = await start("unavailable");
    await user.click(await dialog.findByRole("checkbox", choice));
    await user.click(dialog.getByRole("button", { name: "試合を確定して予約" }));
    expect(await screen.findByText(/予約は受け付けられませんでした/u)).toBeVisible();
    expect(screen.getByRole("heading", { name: "試合を確定しました" })).toBeVisible();
    expect(screen.getByRole("link", { name: "次の試合を記録" })).toBeVisible();
  });

  it("does not reuse an earlier selection or quote after a failed estimate", async () => {
    let reads = 0;
    server.use(
      http.get(path, () => (++reads === 1 ? HttpResponse.json(estimate) : HttpResponse.error())),
    );
    const { dialog, user, open, submissions } = await start();
    await user.click(await dialog.findByRole("checkbox", choice));
    await user.click(dialog.getByRole("button", { name: "戻って修正" }));
    const retry = await open();
    expect(await retry.findByText(/見積もりを取得できませんでした/u)).toBeVisible();
    expect(retry.queryByRole("checkbox", choice)).not.toBeInTheDocument();
    await user.click(retry.getByRole("button", { name: "試合を確定" }));
    expect(await screen.findByRole("link", { name: "次の試合を記録" })).toBeVisible();
    expect(reads).toBe(2);
    expect(submissions[0]).not.toHaveProperty("reserveInsight");
  });

  it("does not wait on the estimate before saving a match", async () => {
    const waiting = createDeferred<void>();
    server.use(
      http.get(path, async () => {
        await waiting.promise;
        return HttpResponse.json(estimate);
      }),
    );
    const { dialog, user, submissions } = await start();
    try {
      expect(await dialog.findByText(/見積もりを取得しています/u)).toBeVisible();
      await user.click(dialog.getByRole("button", { name: "試合を確定" }));
      expect(await screen.findByRole("link", { name: "次の試合を記録" })).toBeVisible();
      expect(submissions[0]).not.toHaveProperty("reserveInsight");
    } finally {
      waiting.resolve();
    }
  });

  it("skips the estimate when the OCR layout does not match the title", async () => {
    let reads = 0;
    server.use(
      http.get("/api/match-drafts/draft/review", () =>
        HttpResponse.json(makeMatchDraftReviewResponse("draft", { layoutFamily: "world" })),
      ),
      http.get(path, () => {
        reads += 1;
        return HttpResponse.json(estimate);
      }),
    );
    const { dialog, user, submissions } = await start();
    await user.click(dialog.getByRole("button", { name: "試合を確定" }));
    expect(await screen.findByRole("link", { name: "次の試合を記録" })).toBeVisible();
    expect(reads).toBe(0);
    expect(submissions[0]).not.toHaveProperty("reserveInsight");
  });
});
