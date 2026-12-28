import type { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { Link, Outlet } from "react-router";
import type { RouteObject } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";

import { confirmedDraftMessages } from "@/features/matches/confirmedDraftNavigation";
import { MatchDetailPage } from "@/features/matches/detail/MatchDetailPage";
import { DraftReviewPage } from "@/features/matches/workspace/DraftReviewPage";
import { matchWorkspaceSessionDraftKey } from "@/features/matches/workspace/matchWorkspaceSessionDraft";
import type { AuthMeResponse } from "@/shared/api/auth";
import type { ConfirmMatchRequest } from "@/shared/api/matches";
import { matchKeys } from "@/shared/api/queryKeys";
import { authMeQueryKeyFor } from "@/shared/auth/authQueries";
import { formatDateTimeLong } from "@/shared/lib/dateTime";
import { ToastHost } from "@/shared/ui/feedback/ToastHost";
import { setDevUser, testDevUserAccountId } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { installMatchMediaController } from "@/test/doubles/dom";
import { makeHeldEventResponse, makeMatchDetail } from "@/test/factories";
import { makeMatchDraftReviewResponse } from "@/test/factories/matchDraftReview";
import { findEnabledButton } from "@/test/findEnabledButton";
import { draftPayload } from "@/test/msw/fixtures";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";
import { uuidV4 } from "@/test/uuid";

setupMsw();

describe("DraftReviewPage", () => {
  let queryClient: QueryClient;
  let user: ReturnType<typeof userEvent.setup>;

  beforeEach(() => {
    setDevUser();
    queryClient = createTestQueryClient();
    user = userEvent.setup();
    installMatchMediaController(false);
  });

  /** The setup starts closed when its names are already cached, so open it before editing. */
  async function waitForReviewWorkspaceReady() {
    const setup = await findEnabledButton(/^条件を(?:変更|閉じる)$/u);
    if (setup.getAttribute("aria-expanded") === "false") await user.click(setup);
    await findEnabledButton("開催（必須）を変更");
  }

  async function waitForSampleWorkspaceReady() {
    await waitForReviewWorkspaceReady();
    expect(screen.getByText("サンプルの読み取り結果で表示中")).toBeInTheDocument();
  }

  async function confirmReview() {
    await user.click(await findEnabledButton("確定前の確認へ進む"));
    await user.click(await findEnabledButton("試合を確定"));
  }

  const reviewRoute = { path: "/review/:matchSessionId", element: <DraftReviewPage /> };
  const detailRoute = { path: "/matches/:matchId", element: <p>試合詳細</p> };

  function mountReview(initialEntry: string, ...destinations: RouteObject[]) {
    return renderWithRouter(queryClient, initialEntry, [reviewRoute, ...destinations]);
  }

  function mountReviewWithArrival(initialEntry: string) {
    return renderWithRouter(queryClient, initialEntry, [
      {
        element: (
          <>
            <ToastHost />
            <Outlet />
          </>
        ),
        children: [reviewRoute, detailRoute],
      },
    ]);
  }

  function mountReviewWithLink(initialEntry: string, destination: string) {
    return renderWithRouter(queryClient, initialEntry, [
      {
        path: reviewRoute.path,
        element: (
          <>
            <Link to={destination}>別の確認へ</Link>
            <DraftReviewPage />
          </>
        ),
      },
    ]);
  }

  function mountSampleWithToast() {
    return renderWithRouter(queryClient, "/review/dev-sample?sample=1", [
      {
        path: reviewRoute.path,
        element: (
          <>
            <DraftReviewPage />
            <ToastHost />
          </>
        ),
      },
    ]);
  }

  it("keeps OCR warnings unresolved when navigating away from unchanged numeric values", async () => {
    mountReview("/review/dev-sample?sample=1");
    await waitForSampleWorkspaceReady();
    const rail = screen.getByLabelText("OCRの確認項目");
    await user.click(within(rail).getByRole("button", { name: "次の要確認セルへ" }));
    await user.click(within(rail).getByRole("button", { name: "次の要確認セルへ" }));
    expect(screen.getByRole("textbox", { name: "おーたか 順位" })).toHaveFocus();
    await user.click(within(rail).getByRole("button", { name: "前の要確認セルへ" }));
    expect(within(rail).getByText("未確認2件／全2件")).toBeInTheDocument();
    await user.click(within(rail).getByRole("button", { name: "次の要確認セルへ" }));
    expect(screen.getByRole("textbox", { name: "おーたか 順位" })).toHaveValue("3");
  });

  it("confirms the edited fields and OCR identities from a single review snapshot", async () => {
    const requests: unknown[] = [];
    const reads: string[] = [];
    server.use(
      ...[
        "/api/match-drafts/:draftId/review",
        "/api/match-drafts/:draftId",
        "/api/ocr-drafts",
        "/api/match-drafts/:draftId/source-images",
      ].map((path) =>
        http.get(path, ({ request }) => {
          reads.push(new URL(request.url).pathname);
        }),
      ),
      http.post("/api/matches", async ({ request }) => {
        requests.push(await request.json());
        return HttpResponse.json({
          createdAt: "2026-01-01T00:00:00Z",
          heldEventId: "held-1",
          matchId: "match-reviewed",
          matchNoInEvent: 8,
        });
      }),
    );
    const { router } = mountReview("/review/draft-reviewed?totalAssets=obsolete", detailRoute);
    await waitForReviewWorkspaceReady();
    await user.click(screen.getByRole("button", { name: "開催（必須）を変更" }));
    expect(screen.getByRole("radio", { checked: true })).toHaveAttribute("value", "held-1");
    await user.click(screen.getByRole("button", { name: "ダイアログを閉じる" }));
    const matchNumber = screen.getByLabelText("試合番号");
    await user.clear(matchNumber);
    await user.type(matchNumber, "8");

    const assets = screen.getByLabelText("ぽんた 総資産（万円）");
    await user.clear(assets);
    await user.type(assets, "23456");
    await user.tab();

    const plusStations = screen.getByLabelText("ぽんた プラス駅");
    await user.clear(plusStations);
    await user.type(plusStations, "12");
    await user.type(screen.getByRole("textbox", { name: "試合メモ（任意）" }), "OCRの確認メモ");

    await user.click(screen.getByRole("button", { name: "確定前の確認へ進む" }));
    const dialog = await screen.findByRole("dialog", { name: "この内容で確定しますか？" });
    expect(within(dialog).getByText("第8試合")).toBeInTheDocument();
    expect(within(dialog).getByRole("cell", { name: "23,456" })).toBeInTheDocument();

    expect(requests).toHaveLength(0);
    expect(reads).toEqual(["/api/match-drafts/draft-reviewed/review"]);
    await user.click(within(dialog).getByRole("button", { name: "試合を確定" }));
    expect(await screen.findByText("試合詳細")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/matches/match-reviewed");
    // Confirmation invalidates the snapshot. No separate detail, OCR or image-list read is needed.
    expect(new Set(reads)).toEqual(new Set(["/api/match-drafts/draft-reviewed/review"]));
    expect(requests).toMatchObject([
      {
        heldEventId: "held-1",
        matchDraftId: "draft-reviewed",
        draftIds: {
          totalAssets: "draft-reviewed-total",
          revenue: "draft-reviewed-revenue",
          incidentLog: "draft-reviewed-incident",
        },
        noteBody: "OCRの確認メモ",
        matchNoInEvent: 8,
        players: expect.arrayContaining([
          expect.objectContaining({
            incidents: expect.objectContaining({ plusStation: 12 }),
            memberId: "member_ponta",
            totalAssetsManYen: 23_456,
          }),
        ]),
      },
    ]);
  });

  it("asks for a value OCR could not read instead of presenting it as 0", async () => {
    let submitted: ConfirmMatchRequest | undefined;
    const review = makeMatchDraftReviewResponse("session-unread");
    const unreadRevenue = structuredClone(draftPayload);
    unreadRevenue.players[1]!.revenue_man_yen.value = null;
    const revenueDraft = review.ocrDrafts?.find(
      (entry) => entry.draftId === review.draft.revenueDraftId,
    );
    if (!revenueDraft) throw new Error("Missing revenue reading");
    revenueDraft.payloadJson = unreadRevenue;
    server.use(
      http.get("/api/match-drafts/session-unread/review", () => HttpResponse.json(review)),
      http.post("/api/matches", async ({ request }) => {
        submitted = (await request.json()) as ConfirmMatchRequest;
        return HttpResponse.json({
          createdAt: "2026-01-01T00:00:00.000Z",
          heldEventId: "held-1",
          matchId: "match-unread",
          matchNoInEvent: 3,
        });
      }),
    );

    mountReview("/review/session-unread", detailRoute);

    await waitForReviewWorkspaceReady();
    const revenue = screen.getByLabelText("あかねまみ 収益（万円）");
    expect(revenue).toHaveValue("");
    expect(revenue).toHaveAccessibleDescription(expect.stringContaining("未読み取り"));
    // Waiting for its first entry is not an error yet.
    expect(revenue).not.toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("ぽんた 収益（万円）")).toHaveValue("100");

    // The execution area serves both views; a missing result value reopens the result view.
    await user.click(screen.getByRole("tab", { name: /^実績（任意）/u }));
    expect(revenue).not.toBeVisible();
    await user.click(screen.getByRole("button", { name: "確定前の確認へ進む" }));
    await waitFor(() => expect(revenue).toHaveFocus());
    expect(screen.getByRole("tab", { name: "試合結果" })).toHaveAttribute("aria-selected", "true");
    expect(revenue).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("region", { name: "入力内容の確定" })).toHaveTextContent(
      "あかねまみの収益を入力してください",
    );
    expect(submitted).toBeUndefined();

    await user.type(revenue, "55");
    await user.tab();
    expect(revenue).toHaveAccessibleDescription(expect.stringContaining("手入力"));
    await user.click(screen.getByRole("button", { name: "確定前の確認へ進む" }));
    const dialog = await screen.findByRole("dialog", { name: "この内容で確定しますか？" });
    expect(within(dialog).queryByText(/未確認の読み取り/u)).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "試合を確定" }));
    expect(await screen.findByText("試合詳細")).toBeInTheDocument();
    expect(submitted?.players).toContainEqual(
      expect.objectContaining({ memberId: "member_akane_mami", revenueManYen: 55 }),
    );
  });

  it("redirects to the confirmed match when the draft is already confirmed on load", async () => {
    server.use(
      http.get("/api/match-drafts/:draftId/review", ({ params }) =>
        HttpResponse.json(
          makeMatchDraftReviewResponse(String(params["draftId"]), {
            confirmedMatchId: "match-confirmed-1",
            status: "confirmed",
          }),
        ),
      ),
    );

    const { router } = mountReviewWithArrival("/review/draft-confirmed-1");

    await waitFor(() => expect(router.state.location.pathname).toBe("/matches/match-confirmed-1"));
    expect(await screen.findAllByText(confirmedDraftMessages.loadRedirect)).toHaveLength(1);
  });

  it("retries a transient detail failure on arrival without repeating confirmation", async () => {
    queryClient = createTestQueryClient("production");
    const confirmedRead = createDeferred<void>();
    let detailReads = 0;
    server.use(
      http.post("/api/matches", () =>
        HttpResponse.json({
          createdAt: "2026-01-01T00:00:00Z",
          heldEventId: "held-1",
          matchId: "match-confirmed",
          matchNoInEvent: 3,
        }),
      ),
      http.get("/api/matches/match-confirmed", async () => {
        detailReads += 1;
        if (detailReads === 1) {
          return HttpResponse.json({ detail: "temporarily unavailable" }, { status: 503 });
        }
        await confirmedRead.promise;
        return HttpResponse.json(
          makeMatchDetail({ heldEventId: "held-1", matchId: "match-confirmed", matchNoInEvent: 3 }),
        );
      }),
    );
    mountReview("/review/moment", { path: "/matches/:matchId", element: <MatchDetailPage /> });
    await waitForReviewWorkspaceReady();
    await confirmReview();

    // The detail page owns the transient retry and keeps the loading state.
    expect(
      await screen.findByLabelText("試合詳細を読み込み中", undefined, { timeout: 5_000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText("試合詳細を読み込めませんでした")).not.toBeInTheDocument();
    confirmedRead.resolve();

    expect(await screen.findByRole("heading", { name: "第3試合の結果" })).toBeVisible();
    // Recorded through OCR review, so the next match starts the same way in the same event.
    expect(screen.getByRole("link", { name: "次の試合を記録" })).toHaveAttribute(
      "href",
      "/ocr/new?heldEventId=held-1",
    );
    expect(detailReads).toBe(2);
  });

  it("keeps input and the same mutation key when a confirmation response is lost", async () => {
    const keys: Array<string | null> = [];
    const requests: unknown[] = [];
    let recoveryReads = 0;
    server.use(
      http.get("/api/match-drafts/:draftId", () => {
        recoveryReads += 1;
        return HttpResponse.error();
      }),
      http.post("/api/matches", async ({ request }) => {
        keys.push(request.headers.get("Idempotency-Key"));
        requests.push(await request.json());
        return keys.length === 1
          ? HttpResponse.error()
          : HttpResponse.json({
              createdAt: "2026-01-01T00:00:00Z",
              heldEventId: "held-1",
              matchId: "match-replayed",
              matchNoInEvent: 3,
            });
      }),
    );
    mountReview("/review/confirm-response-lost", detailRoute);
    await waitForReviewWorkspaceReady();
    const note = "再送する入力";
    await user.type(screen.getByRole("textbox", { name: "試合メモ（任意）" }), note);
    await confirmReview();
    expect(
      await screen.findByRole("heading", { name: "試合を確定できませんでした" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "試合メモ（任意）" })).toHaveValue(note);
    expect(requests).toMatchObject([{ matchDraftId: "confirm-response-lost", noteBody: note }]);
    await confirmReview();
    expect(await screen.findByText("試合詳細")).toBeInTheDocument();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(uuidV4);
    expect(keys[0]).toEqual(keys[1]);
    expect(requests[0]).toEqual(requests[1]);
    expect(recoveryReads).toBe(0);
  });

  it("redirects after a confirm conflict when the draft was confirmed concurrently", async () => {
    let draftDetailRequests = 0;
    let postCount = 0;
    server.use(
      http.get("/api/match-drafts/:draftId", ({ params }) => {
        draftDetailRequests += 1;
        const draftId = String(params["draftId"]);
        return HttpResponse.json(
          makeMatchDraftReviewResponse(draftId, {
            confirmedMatchId: "match-confirmed-after-conflict",
            status: "confirmed",
          }).draft,
        );
      }),
      http.post("/api/matches", () => {
        postCount += 1;
        return HttpResponse.json(
          {
            code: "CONFLICT",
            detail: "Failed to confirm match from the draft.",
            status: 409,
            title: "Conflict",
            type: "about:blank",
          },
          { status: 409 },
        );
      }),
    );

    const { router } = mountReviewWithArrival("/review/draft-race-after-post");

    await waitForReviewWorkspaceReady();
    await confirmReview();

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/matches/match-confirmed-after-conflict"),
    );
    expect(postCount).toBe(1);
    expect(draftDetailRequests).toBe(1);
    expect(await screen.findAllByText(confirmedDraftMessages.confirmConflict)).toHaveLength(1);
  });

  it("returns a confirmation API failure to persistent execution feedback", async () => {
    server.use(
      http.post("/api/matches", () =>
        HttpResponse.json({ detail: "temporarily unavailable" }, { status: 500 }),
      ),
    );

    mountReview("/review/session-confirm-fails");

    await waitForReviewWorkspaceReady();
    await confirmReview();

    expect(
      await screen.findByRole("heading", { name: "試合を確定できませんでした" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "この内容で確定しますか？" }),
    ).not.toBeInTheDocument();
    const executionArea = screen.getByRole("region", { name: "入力内容の確定" });
    expect(within(executionArea).getByRole("alert")).toHaveTextContent("入力内容は保持しています");
    await waitFor(() =>
      expect(
        within(executionArea).getByRole("button", { name: "確定前の確認へ進む" }),
      ).toBeEnabled(),
    );
  });

  it("leaves a cancelled draft without reading its retired review again", async () => {
    let reads = 0;
    server.use(
      http.get("/api/match-drafts/:draftId/review", () => {
        reads++;
      }),
      http.post("/api/match-drafts/:draftId/cancel", () => HttpResponse.json({ cancelled: true })),
    );
    const destination = createDeferred();
    const { router } = mountReview("/review/cancelled", {
      loader: async () => {
        await destination.promise;
        return null;
      },
      path: "/held-events/:heldEventId",
      element: <p>開催に戻りました</p>,
    });
    await waitForReviewWorkspaceReady();
    await user.click(screen.getByRole("button", { name: "確定前の記録を削除" }));
    await user.click(await screen.findByRole("button", { name: "削除する" }));
    await waitFor(() => expect(router.state.navigation.state).toBe("loading"));
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    destination.resolve();
    expect(await screen.findByText("開催に戻りました")).toBeVisible();
    expect(reads).toBe(1);
    expect(queryClient.getQueryData(matchKeys.draft.review("cancelled"))).toBeUndefined();
  });

  it("returns a draft-delete API failure to persistent execution feedback", async () => {
    server.use(
      http.post("/api/match-drafts/:draftId/cancel", () =>
        HttpResponse.json({ detail: "temporarily unavailable" }, { status: 500 }),
      ),
    );

    mountReview("/review/session-delete-fails");

    await waitForReviewWorkspaceReady();
    await user.click(screen.getByRole("button", { name: "確定前の記録を削除" }));
    await user.click(await screen.findByRole("button", { name: "削除する" }));

    const dialog = screen.getByRole("alertdialog", { name: "確定前の記録を削除しますか？" });
    expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
    await findEnabledButton("削除する", within(dialog));
    await user.click(within(dialog).getByRole("button", { name: "キャンセル" }));
    expect(
      await screen.findByRole("heading", { name: "確定前の記録を削除できませんでした" }),
    ).toBeInTheDocument();
    const deleteFailure = screen.getByRole("alert");
    expect(deleteFailure).toHaveTextContent("確定前の記録と入力内容は残っています");
    const executionArea = screen.getByRole("region", { name: "入力内容の確定" });
    expect(within(executionArea).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the review form unavailable until the draft summary has loaded", async () => {
    const responseGate = createDeferred();
    server.use(
      http.get("/api/match-drafts/:draftId/review", async ({ params }) => {
        await responseGate.promise;
        const draftId = String(params["draftId"]);
        return HttpResponse.json(makeMatchDraftReviewResponse(draftId));
      }),
    );

    mountReview("/review/session-delayed");

    expect(await screen.findByLabelText("OCR結果を読み込み中")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(screen.getByRole("region", { name: "試合内容" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "確定前の確認へ進む" })).not.toBeInTheDocument();

    responseGate.resolve();
    await waitForReviewWorkspaceReady();
    expect(screen.getByRole("button", { name: "確定前の確認へ進む" })).toBeEnabled();
  });

  it("initializes from completed OCR and preserves edits when the same review snapshot changes", async () => {
    let response = makeMatchDraftReviewResponse("draft-running-1");
    server.use(http.get("/api/match-drafts/:draftId/review", () => HttpResponse.json(response)));
    mountReview("/review/draft-running-1");
    expect(
      await screen.findByRole("heading", { name: "読み取り中は編集できません" }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "確定前の確認へ進む" })).not.toBeInTheDocument();
    response = makeMatchDraftReviewResponse("draft-running-1", { status: "needs_review" });
    await user.click(screen.getByRole("button", { name: "状態を再確認" }));
    await waitForReviewWorkspaceReady();
    const revenue = screen.getByRole("textbox", { name: "ぽんた 収益（万円）" });
    await user.clear(revenue);
    await user.type(revenue, "-");
    const matchNumber = screen.getByLabelText("試合番号");
    await user.clear(matchNumber);
    await user.type(matchNumber, "9");

    response = makeMatchDraftReviewResponse("draft-running-1", {
      status: "needs_review",
      revenueDraftId: "replacement-revenue",
      matchNoInEvent: 4,
      updatedAt: "2026-02-01T00:00:00.000Z",
    });
    await act(() =>
      queryClient.invalidateQueries({ queryKey: matchKeys.draft.review("draft-running-1") }),
    );
    expect(await screen.findByText(/元画像または記録が更新されています/u)).toBeVisible();
    expect(screen.getByLabelText("試合番号")).toHaveValue("9");
    expect(screen.getByRole("textbox", { name: "ぽんた 収益（万円）" })).toHaveValue("-");
    expect(screen.getByRole("button", { name: "元画像を保存" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "確定前の確認へ進む" })).toBeEnabled();
  });

  it("keeps a running draft read-only after a failed refresh and recovers through the data retry", async () => {
    const recoveryResponse = createDeferred();
    let requests = 0;
    server.use(
      http.get("/api/match-drafts/:draftId/review", async () => {
        const attempt = ++requests;
        if (attempt === 2) {
          return HttpResponse.json({ detail: "一時的に状態を取得できません" }, { status: 503 });
        }
        if (attempt === 3) await recoveryResponse.promise;
        return HttpResponse.json(
          makeMatchDraftReviewResponse("draft-retry", {
            matchNoInEvent: attempt === 1 ? 3 : 7,
            status: attempt === 1 ? "ocr_running" : "needs_review",
          }),
        );
      }),
    );
    mountReview("/review/draft-retry");

    await user.click(await screen.findByRole("button", { name: "状態を再確認" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("画面データを読み込めません");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "読み取り中は編集できません" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "確定前の確認へ進む" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "失敗したデータを再読み込み" }));
    await waitFor(() => expect(requests).toBe(3));
    expect(screen.getByRole("heading", { name: "読み取り中は編集できません" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "確定前の確認へ進む" })).not.toBeInTheDocument();

    await act(async () => recoveryResponse.resolve());
    await waitFor(() => {
      expect(queryClient.getQueryState(matchKeys.draft.review("draft-retry"))).toMatchObject({
        fetchStatus: "idle",
        status: "success",
      });
      expect(screen.getByLabelText("試合番号")).toHaveValue("7");
      expect(
        screen.queryByRole("heading", { name: "画面データを読み込めません" }),
      ).not.toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "確定前の確認へ進む" })).toBeEnabled();
    expect(
      screen.queryByRole("heading", { name: "読み取り中は編集できません" }),
    ).not.toBeInTheDocument();
    expect(requests).toBe(3);
  });

  it("returns to the loading shell when navigating to another review session", async () => {
    const responseGate = createDeferred();
    server.use(
      http.get("/api/match-drafts/:draftId/review", async ({ params }) => {
        const draftId = String(params["draftId"]);
        if (draftId === "session-next") {
          await responseGate.promise;
        }
        return HttpResponse.json(makeMatchDraftReviewResponse(draftId));
      }),
    );

    mountReviewWithLink("/review/session-1", "/review/session-next");

    await waitForReviewWorkspaceReady();
    await user.click(screen.getByRole("link", { name: "別の確認へ" }));

    expect(await screen.findByLabelText("OCR結果を読み込み中")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(screen.queryByRole("button", { name: "確定前の確認へ進む" })).not.toBeInTheDocument();

    responseGate.resolve();
    await waitForReviewWorkspaceReady();
  });

  it("resets review progress while keeping each review session draft isolated", async () => {
    const firstSessionDraftKey = matchWorkspaceSessionDraftKey({
      accountId: testDevUserAccountId,
      mode: "review",
      workspaceKey: "session-1",
    });
    const secondSessionDraftKey = matchWorkspaceSessionDraftKey({
      accountId: testDevUserAccountId,
      mode: "review",
      workspaceKey: "session-2",
    });

    mountReviewWithLink("/review/session-1?sample=1", "/review/session-2?sample=1");

    await waitForSampleWorkspaceReady();
    const initialReviewProgress = screen.getByText(/未確認\d+件／全\d+件/u).textContent;
    const initialMatchNumber = (screen.getByLabelText("試合番号") as HTMLInputElement).value;
    await user.click(screen.getByRole("button", { name: "この値で確認済み" }));
    expect(screen.queryByText(initialReviewProgress ?? "")).not.toBeInTheDocument();

    const matchNumber = screen.getByLabelText("試合番号");
    await user.clear(matchNumber);
    await user.type(matchNumber, "9");
    await user.tab();
    await waitFor(() => expect(window.sessionStorage.getItem(firstSessionDraftKey)).not.toBeNull());

    await user.click(screen.getByRole("link", { name: "別の確認へ" }));

    await waitFor(() => expect(screen.getByLabelText("試合番号")).toHaveValue(initialMatchNumber));
    expect(screen.getByText(initialReviewProgress ?? "")).toBeInTheDocument();
    expect(screen.queryByText("前回の一時保存があります")).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem(firstSessionDraftKey)).not.toBeNull();
    expect(window.sessionStorage.getItem(secondSessionDraftKey)).toBeNull();
  });

  it("announces held event creation and selects the created option", async () => {
    const heldEvents = [makeHeldEventResponse()];
    const createdHeldEvent = makeHeldEventResponse({
      heldAt: "2026-01-02T00:00:00.000Z",
      id: "held-created",
    });
    const creationGate = createDeferred();
    server.use(
      http.get("/api/held-events", () => HttpResponse.json({ items: heldEvents })),
      http.post("/api/held-events", async () => {
        await creationGate.promise;
        heldEvents.unshift(createdHeldEvent);
        return HttpResponse.json(createdHeldEvent);
      }),
    );

    mountSampleWithToast();

    // The sample carries no conditions; the lone candidates fill them, so the panel opens closed.
    await user.click(await screen.findByRole("button", { name: "条件を変更" }));
    await user.click(screen.getByText("一覧にない開催を追加する"));
    await user.click(screen.getByRole("button", { name: "作成して選択" }));

    expect(screen.getByRole("button", { name: "開催（必須）を変更" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "確定前の確認へ進む" })).toBeDisabled();
    const revenue = screen.getByRole("textbox", { name: "ぽんた 収益（万円）" });
    expect(revenue).toBeEnabled();
    await user.clear(revenue);
    await user.type(revenue, "42");
    creationGate.resolve();

    await waitFor(() =>
      expect(
        screen.getByText(/2026\/01\/02 09:00 — 確定済み0試合・未確定下書き0件/u),
      ).toBeInTheDocument(),
    );
    await user.click(await findEnabledButton("開催（必須）を変更"));
    expect(screen.getByRole("radio", { checked: true })).toHaveAttribute("value", "held-created");
    expect(
      screen.getByText(
        `開催（${formatDateTimeLong(createdHeldEvent.heldAt)}）を作成して選択しました。`,
      ),
    ).toBeInTheDocument();
    expect(revenue).toHaveValue("42");
    await user.click(screen.getByRole("button", { name: "ダイアログを閉じる" }));
    expect(screen.getByRole("button", { name: "確定前の確認へ進む" })).toBeEnabled();
  });

  it("focuses the first invalid field when confirmation cannot open", async () => {
    mountReview("/review/dev-sample?sample=1");

    await waitForSampleWorkspaceReady();
    await user.clear(screen.getByLabelText("あかねまみ 総資産（万円）"));
    await user.click(screen.getByRole("button", { name: "確定前の確認へ進む" }));

    await waitFor(() => expect(screen.getByLabelText("あかねまみ 総資産（万円）")).toHaveFocus());
    expect(screen.getByRole("region", { name: "入力内容の確定" })).toHaveTextContent(
      "あかねまみの総資産を入力してください",
    );
    expect(
      screen.queryByRole("dialog", { name: "この内容で確定しますか？" }),
    ).not.toBeInTheDocument();
  });

  it("offers to restore a tab-scoped draft after the review page is reopened", async () => {
    const firstView = mountReview("/review/dev-sample?sample=1");

    await waitForSampleWorkspaceReady();
    const rankInput = screen.getByLabelText("ぽんた 順位");
    await user.clear(rankInput);
    expect(rankInput).toHaveValue("");
    await user.type(rankInput, "04");
    expect(rankInput).toHaveValue("4");
    expect(screen.getByText("手修正")).toBeInTheDocument();
    await user.tab();
    await waitFor(() => expect(window.sessionStorage.length).toBeGreaterThan(0));
    firstView.unmount();

    mountSampleWithToast();

    expect(await screen.findByText("前回の一時保存があります")).toBeInTheDocument();
    expect(screen.getByLabelText("ぽんた 順位")).not.toHaveValue("4");
    await user.click(screen.getByRole("button", { name: "一時保存を復元" }));

    expect(screen.getByLabelText("ぽんた 順位")).toHaveValue("4");
    expect(
      screen.getByText("一時保存した入力内容とOCR確認状況を復元しました。"),
    ).toBeInTheDocument();
  });

  it("restores OCR acknowledgements on native Back even after losing operations access", async () => {
    const firstView = mountReview("/review/dev-sample?sample=1", {
      path: "/admin/masters",
      element: <p>設定管理</p>,
    });
    const { router } = firstView;
    await waitForSampleWorkspaceReady();
    await user.click(screen.getByRole("button", { name: "この値で確認済み" }));
    const reviewProgress = screen.getByText(/未確認\d+件／全\d+件/u).textContent;
    const revenue = screen.getByRole("textbox", { name: "ぽんた 収益（万円）" });
    await user.clear(revenue);
    await user.type(revenue, "-");
    await user.type(screen.getByRole("textbox", { name: "試合メモ（任意）" }), "OCRを確認中");
    await user.click(screen.getByRole("button", { name: "設定管理へ" }));
    expect(await screen.findByText("設定管理")).toBeInTheDocument();
    expect(router.state.location.search).toBe("");
    server.use(
      http.get("/api/auth/me", () =>
        HttpResponse.json({
          accountId: testDevUserAccountId,
          csrfToken: "dev",
          displayName: "User",
          memberId: "member_ponta",
          role: "user",
        }),
      ),
    );
    await act(async () => {
      queryClient.setQueryData<AuthMeResponse>(authMeQueryKeyFor(testDevUserAccountId), (current) =>
        current ? { ...current, role: "user" } : current,
      );
      await router.navigate(-1);
    });
    await waitForSampleWorkspaceReady();
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "試合メモ（任意）" })).toHaveValue("OCRを確認中");
      expect(screen.getByRole("textbox", { name: "ぽんた 収益（万円）" })).toHaveValue("-");
      expect(screen.getByText(reviewProgress ?? "")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "設定管理へ" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "一時保存を復元" })).not.toBeInTheDocument();

    firstView.unmount();
    mountReview("/review/dev-sample?sample=1");
    await waitForSampleWorkspaceReady();
    expect(await screen.findByRole("button", { name: "一時保存を復元" })).toBeEnabled();
    expect(screen.getByRole("textbox", { name: "試合メモ（任意）" })).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "一時保存を復元" }));
    expect(screen.getByRole("textbox", { name: "試合メモ（任意）" })).toHaveValue("OCRを確認中");
    expect(screen.getByRole("textbox", { name: "ぽんた 収益（万円）" })).toHaveValue("-");
    expect(screen.getByText(reviewProgress ?? "")).toBeInTheDocument();
  });
});
