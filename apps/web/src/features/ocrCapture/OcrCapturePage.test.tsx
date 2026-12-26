import type { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { lazy, Suspense } from "react";
import type { RouteObject } from "react-router";
import { Outlet } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { OcrCapturePage } from "@/features/ocrCapture/OcrCapturePage";
import type { AuthMeResponse } from "@/shared/api/auth";
import type { CreateMatchDraftRequest } from "@/shared/api/matchDrafts";
import type { CreateOcrJobRequest } from "@/shared/api/ocrJobs";
import type { PutOcrSubmissionRequest } from "@/shared/api/ocrSubmissions";
import { heldEventKeys } from "@/shared/api/queryKeys";
import { gameTitlesQueryOptions } from "@/shared/api/queryOptions";
import { authMeQueryKeyFor } from "@/shared/auth/authQueries";
import { DevUserPicker } from "@/shared/auth/DevUserPicker";
import { clearPrincipalClientState } from "@/shared/auth/principalClientState";
import { setDevUser, testDevUserAccountId } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { installGetUserMediaMock, installObjectUrlMock } from "@/test/doubles/dom";
import { makeHeldEventRecordContext, makeHeldEventResponse } from "@/test/factories/heldEvents";
import { mswState } from "@/test/msw/fixtures";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";
import { selectOption } from "@/test/selectOption";
import { uuidV4 } from "@/test/uuid";

setupMsw();

let queryClient: QueryClient;
let user: ReturnType<typeof userEvent.setup>;

function expectCaptureTarget(name: string) {
  expect(screen.getByRole("region", { name })).toContainElement(
    screen.getByRole("button", { name: "撮影先に選択中", pressed: true }),
  );
}

function renderCaptureRoute(
  history: string | string[] = "/ocr/new",
  destination: Pick<RouteObject, "element" | "loader"> = {},
) {
  setDevUser();
  return renderWithRouter(queryClient, history, [
    {
      element: (
        <Suspense fallback={<p>移動先を準備中</p>}>
          <Outlet />
        </Suspense>
      ),
      children: [
        { path: "/ocr/new", element: <OcrCapturePage /> },
        { path: "/matches", element: <p>matches-page</p> },
        { path: "/drafts", element: <p>drafts-page</p>, ...destination },
        { path: "/held-events/:heldEventId", element: <p>held-event-page</p> },
      ],
    },
  ]);
}

async function waitForSetup() {
  await waitFor(() => {
    expect(screen.getByRole("combobox", { name: "マップ" })).toHaveTextContent("東日本編");
    expect(screen.getByRole("combobox", { name: "シーズン" })).toHaveTextContent("今シーズン");
  });
}

async function uploadImage(name = "assets") {
  await user.upload(
    screen.getByLabelText("OCRの画像をアップロード"),
    new File([name], `${name}.png`, { type: "image/png" }),
  );
}

async function startOcrAllowingPartialTray() {
  const start = { name: /\d件で読み取りを開始/u };
  await waitFor(() => expect(screen.getByRole("button", start)).toBeEnabled());
  await user.click(screen.getByRole("button", start));
  const dialog = await screen.findByRole("dialog", { name: "読み取りを開始しますか？" });
  expect(dialog).toHaveTextContent(/件だけで開始します/u);
  await user.click(within(dialog).getByRole("button", start));
}

describe("OcrCapturePage", () => {
  beforeEach(() => {
    queryClient = createTestQueryClient();
    user = userEvent.setup();
  });

  it("accepts file uploads after camera denial and advances the target after each image", async ({
    onTestFinished,
  }) => {
    const camera = installGetUserMediaMock(() =>
      Promise.reject(new DOMException("blocked", "NotAllowedError")),
    );
    onTestFinished(camera.restore);
    renderCaptureRoute();
    await waitForSetup();
    await user.click(screen.getByRole("button", { name: "カメラ開始" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("カメラを利用できません");
    expect(within(alert).getByRole("button", { name: "ファイルから追加" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "読み取りを開始" })).toBeDisabled();

    await uploadImage();
    expect(screen.getByRole("button", { name: "1件で読み取りを開始" })).toBeEnabled();

    expectCaptureTarget("収益");
    await uploadImage("revenue");
    expect(screen.getByRole("button", { name: "2件で読み取りを開始" })).toBeEnabled();

    expectCaptureTarget("事件簿");
    await uploadImage("incident");

    expect(screen.getByRole("button", { name: "3件で読み取りを開始" })).toBeEnabled();
  });

  it("offers an in-place retry when setup choices fail to load", async () => {
    server.use(http.get("/api/game-titles", () => HttpResponse.error(), { once: true }));
    renderCaptureRoute();
    await user.click(await screen.findByRole("button", { name: "選択肢を再読み込み" }));
    await waitForSetup();
    expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2");
  });

  it("protects selected images on back navigation until the user explicitly discards them", async () => {
    const { router } = renderCaptureRoute(["/matches", "/ocr/new"]);
    await waitForSetup();
    await uploadImage();
    const unloading = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unloading);
    expect(unloading.defaultPrevented).toBe(true);
    await act(() => router.navigate(-1));
    expect(
      await screen.findByRole("alertdialog", { name: "未保存の変更を破棄しますか？" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(screen.getByText("配置済み1件／全3件")).toBeVisible();
    expect(router.state.location.pathname).toBe("/ocr/new");
    await act(() => router.navigate(-1));
    await user.click(await screen.findByRole("button", { name: "破棄して移動" }));
    expect(await screen.findByText("matches-page")).toBeInTheDocument();
  });

  it("releases the old principal's capture and stops its late submission before further writes", async () => {
    const objectUrls = installObjectUrlMock();
    const draftResponse = createDeferred();
    let draftStarted = false;
    let admissionRequests = 0;
    server.use(
      http.post("/api/match-drafts", async () => {
        draftStarted = true;
        await draftResponse.promise;
      }),
      http.put("/api/ocr-submissions/:submissionId", () => {
        admissionRequests += 1;
        return HttpResponse.json({ detail: "old admission must not continue" }, { status: 409 });
      }),
    );
    const { router } = renderCaptureRoute();
    await waitForSetup();
    await uploadImage();
    await startOcrAllowingPartialTray();
    await waitFor(() => expect(draftStarted).toBe(true));
    await act(async () => {
      const clearing = clearPrincipalClientState(queryClient, {
        queryKey: authMeQueryKeyFor(testDevUserAccountId),
        state: "authenticated",
      });
      draftResponse.resolve();
      await clearing;
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(admissionRequests).toBe(0);
    act(() => {
      queryClient.setQueryData<AuthMeResponse>(authMeQueryKeyFor(testDevUserAccountId), (current) =>
        current ? { ...current, accountId: "account-other" } : current,
      );
    });
    expect(await screen.findByText("配置済み0件／全3件")).toBeVisible();
    expect(objectUrls.revokeObjectURL).toHaveBeenCalledWith("blob:test");
    expect(router.state.location.pathname).toBe("/ocr/new");
  });

  it("uses the selected tray as the capture target and safely replaces its image", async () => {
    const objectUrls = installObjectUrlMock({
      createObjectURL: (value) => (value instanceof File ? `blob:${value.name}` : "blob:unknown"),
    });
    renderCaptureRoute();
    await waitForSetup();
    expectCaptureTarget("総資産");
    const incidentCard = within(screen.getByRole("region", { name: "事件簿" }));
    await user.click(incidentCard.getByRole("button", { name: "撮影先にする" }));
    expectCaptureTarget("事件簿");
    expect(screen.getByRole("status", { name: "分類トレイの操作結果" })).toBeEmptyDOMElement();

    await uploadImage("incident-first");
    expect(screen.getByAltText("事件簿プレビュー")).toHaveAttribute(
      "src",
      "blob:incident-first.png",
    );
    const trayFeedback = screen.getByRole("status", { name: "分類トレイの操作結果" });
    expect(trayFeedback).toHaveTextContent("事件簿に画像を配置しました。");
    expect(trayFeedback).not.toHaveTextContent("次の撮影先を事件簿に変更しました。");
    expect(screen.queryByAltText("総資産プレビュー")).not.toBeInTheDocument();

    await user.click(incidentCard.getByRole("button", { name: "撮り直し先にする" }));
    await uploadImage("incident-second");

    expect(screen.getByAltText("事件簿プレビュー")).toHaveAttribute(
      "src",
      "blob:incident-second.png",
    );
    expect(objectUrls.revokeObjectURL).toHaveBeenCalledWith("blob:incident-first.png");
  });

  it("asks for confirmation before clearing every selected image", async () => {
    renderCaptureRoute();
    await waitForSetup();
    await uploadImage();

    await user.click(screen.getByRole("button", { name: "画像の選択をすべて破棄" }));
    expect(
      await screen.findByRole("alertdialog", { name: "配置した画像をすべて破棄しますか？" }),
    ).toBeInTheDocument();
    expect(screen.getByAltText("総資産プレビュー")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "1件を破棄" }));
    expect(screen.queryByAltText("総資産プレビュー")).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "分類トレイの操作結果" })).toHaveTextContent(
      "画像をすべて破棄しました。次の試合を撮影できます。",
    );
  });

  it("blocks OCR start while dependent setup choices are still loading", async () => {
    const setupGate = createDeferred();

    server.use(
      ...["/api/map-masters", "/api/season-masters"].map((path) =>
        http.get(path, async () => {
          await setupGate.promise;
        }),
      ),
    );
    renderCaptureRoute();
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    await uploadImage();

    const destination = within(screen.getByRole("region", { name: "記録先" }));
    expect(
      destination.getByText("試合設定の選択肢を確認中", { selector: '[role="status"]' }),
    ).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "シーズン" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "マップ" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "1件で読み取りを開始" })).toBeDisabled();

    setupGate.resolve();
    await waitForSetup();
    expect(
      destination.queryByText("試合設定の選択肢を確認中", { selector: '[role="status"]' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1件で読み取りを開始" })).toBeEnabled();
  });

  it("reloads protected master selects after selecting a dev user", async () => {
    let authRequests = 0;
    server.use(
      http.get("/api/auth/me", () => {
        authRequests += 1;
      }),
    );
    renderWithRouter(queryClient, "/", [
      {
        element: (
          <>
            <DevUserPicker />
            <OcrCapturePage />
          </>
        ),
        path: "/",
      },
    ]);
    for (const label of ["作品", "シーズン", "マップ"]) {
      expect(await screen.findByRole("combobox", { name: label })).toHaveTextContent(
        "ログイン後に読み込みます",
      );
    }
    expect(screen.getByLabelText(/作品/u)).toBeDisabled();
    expect(authRequests).toBe(0);

    await selectOption(user, await screen.findByLabelText("操作用アカウント"), "account_ponta");

    await waitForSetup();
    expect(screen.getByRole("combobox", { name: "作品" })).toBeEnabled();
    expect(authRequests).toBe(1);
  });

  it("locks the reviewed draft during submission and leaves no images in storage after navigation", async () => {
    const draftGate = createDeferred();
    const createdDrafts: CreateMatchDraftRequest[] = [];
    server.use(
      http.post("/api/match-drafts", async ({ request }) => {
        createdDrafts.push((await request.clone().json()) as CreateMatchDraftRequest);
        await draftGate.promise;
      }),
    );
    const { router } = renderCaptureRoute();
    await waitForSetup();
    await uploadImage();
    await startOcrAllowingPartialTray();
    await screen.findByRole("dialog", { name: "画像を送信しています" });
    expect(screen.queryByRole("button", { name: "ダイアログを閉じる" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}{Enter}");

    const beforeUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);
    await act(() => router.navigate("/matches"));
    expect(router.state.location.pathname).toBe("/ocr/new");
    expect(screen.getByRole("dialog", { name: "画像を送信しています" })).toBeInTheDocument();

    draftGate.resolve();
    expect(await screen.findByText("drafts-page")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/drafts");
    const localStorageValues = Array.from({ length: window.localStorage.length }, (_, index) => {
      const key = window.localStorage.key(index);
      return key ? `${key}:${window.localStorage.getItem(key)}` : "";
    }).join("\n");
    expect(localStorageValues).not.toContain("image-1");
    expect(localStorageValues).not.toContain("blob:");
    expect(window.sessionStorage.length).toBe(0);
    expect(createdDrafts).toEqual([
      expect.objectContaining({
        gameTitleId: "gt_momotetsu_2",
        layoutFamily: "momotetsu_2",
        mapMasterId: "map_east",
        ownerMemberId: "member_ponta",
        seasonMasterId: "season_current",
        status: "draft_ready",
      }),
    ]);
  });

  it("inherits held-event context and returns to that event after starting OCR", async () => {
    const createdDrafts: CreateMatchDraftRequest[] = [];
    const unnecessaryRead = vi.fn(() => HttpResponse.error());
    const directory = vi.fn(() =>
      HttpResponse.json({
        items: [
          makeHeldEventResponse({
            id: "held-latest",
            heldAt: "2026-03-03T04:05:06.000Z",
            matchCount: 1,
          }),
        ],
      }),
    );
    // The list predates the latest match. Only the event's own context can supply its number.
    queryClient.setQueryData(heldEventKeys.list({ page: 1, pageSize: 20 }), {
      items: [
        makeHeldEventResponse({
          id: "held-scoped",
          heldAt: "2026-02-03T04:05:06.000Z",
          nextMatchNo: 3,
        }),
      ],
    });
    const contexts: string[] = [];
    server.use(
      http.get("/api/held-events/held-scoped/summary", unnecessaryRead),
      http.get("/api/held-events/lookup/latest", unnecessaryRead),
      http.get("/api/held-events", directory),
      http.get("/api/held-events/:heldEventId/record-context", ({ params }) => {
        const id = String(params["heldEventId"]);
        contexts.push(id);
        return HttpResponse.json(
          makeHeldEventRecordContext({
            draftCount: 1,
            heldAt: "2026-02-03T04:05:06.000Z",
            id,
            matchCount: 3,
            nextMatchNo: 7,
          }),
        );
      }),
      http.post("/api/match-drafts", async ({ request }) => {
        createdDrafts.push((await request.clone().json()) as CreateMatchDraftRequest);
      }),
    );

    const { router } = renderCaptureRoute("/ocr/new?heldEventId=%20held-scoped%20");

    await waitFor(() => {
      expect(screen.getByText(/確定済み3試合・未確定下書き1件/u)).toBeInTheDocument();
      expect(screen.getByLabelText("試合番号")).toHaveValue(7);
    });
    expect(contexts).toEqual(["held-scoped"]);
    expect(directory).not.toHaveBeenCalled();
    expect(unnecessaryRead).not.toHaveBeenCalled();
    // A capture started from a held event's hub returns there when abandoned.
    expect(screen.getByRole("link", { name: "取り込みをやめる" })).toHaveAttribute(
      "href",
      "/held-events/held-scoped",
    );
    await user.click(screen.getByRole("button", { name: "開催（任意）を変更" }));
    const selectedEvent = screen.getByRole("radio", { name: "2026/02/03 13:05" });
    expect(selectedEvent).toBeChecked();
    await screen.findByRole("radio", { name: "2026/03/03 13:05" });
    expect(directory).toHaveBeenCalledOnce();
    expect(unnecessaryRead).not.toHaveBeenCalled();
    expect(selectedEvent).toHaveAccessibleDescription("確定済み3試合・未確定下書き1件");
    await user.click(screen.getByRole("button", { name: "ダイアログを閉じる" }));
    await uploadImage();
    await startOcrAllowingPartialTray();

    expect(await screen.findByText("held-event-page")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/held-events/held-scoped");
    expect(createdDrafts).toEqual([
      expect.objectContaining({
        heldEventId: "held-scoped",
        matchNoInEvent: 7,
        playedAt: "2026-02-03T04:05:06.000Z",
      }),
    ]);
  });

  it("submits the reviewed tray and game hints even if reference data refreshes before confirmation", async () => {
    const createdJobs: CreateOcrJobRequest[] = [];
    const createdSubmissions: PutOcrSubmissionRequest[] = [];
    installObjectUrlMock({
      createObjectURL: (value) => (value instanceof File ? `blob:${value.name}` : "blob:unknown"),
    });
    const uploadKeys: Array<string | null> = [];
    const jobKeys: Array<string | null> = [];
    let submissionId = "";
    server.use(
      http.put("/api/ocr-submissions/:submissionId", async ({ params, request }) => {
        submissionId = String(params["submissionId"]);
        createdSubmissions.push((await request.clone().json()) as PutOcrSubmissionRequest);
      }),
      http.post("/api/uploads/images", ({ request }) => {
        uploadKeys.push(request.headers.get("Idempotency-Key"));
        return HttpResponse.json({
          imageId: `image-${uploadKeys.length}`,
          mediaType: "image/png",
          sizeBytes: 100,
        });
      }),
      http.post("/api/ocr-jobs", async ({ request }) => {
        jobKeys.push(request.headers.get("Idempotency-Key"));
        createdJobs.push((await request.json()) as CreateOcrJobRequest);
        return HttpResponse.json({
          jobId: `job-${createdJobs.length}`,
          draftId: `draft-${createdJobs.length}`,
          status: "queued",
        });
      }),
    );

    renderCaptureRoute();
    await waitForSetup();
    await uploadImage("first");
    await uploadImage("second");
    const assetsCard = within(screen.getByRole("region", { name: "総資産" }));
    await user.click(assetsCard.getByRole("button", { name: "収益へ移動" }));
    expect(screen.getByAltText("総資産プレビュー")).toHaveAttribute("src", "blob:second.png");
    expect(screen.getByAltText("収益プレビュー")).toHaveAttribute("src", "blob:first.png");
    expect(screen.getByRole("status", { name: "分類トレイの操作結果" })).toHaveTextContent(
      "総資産と収益の画像を入れ替えました。",
    );

    await user.click(screen.getByRole("button", { name: "2件で読み取りを開始" }));
    expect(
      await screen.findByRole("dialog", { name: "読み取りを開始しますか？" }),
    ).toBeInTheDocument();

    Object.assign(mswState.gameTitles[0]!, { name: "更新された作品", layoutFamily: "reiwa" });
    await act(() => queryClient.invalidateQueries({ queryKey: gameTitlesQueryOptions().queryKey }));
    expect(await screen.findByText("更新された作品")).toBeInTheDocument();
    expect(within(screen.getByRole("dialog")).getByText("桃太郎電鉄2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "2件で読み取りを開始" }));

    expect(await screen.findByText("drafts-page")).toBeInTheDocument();
    expect(createdSubmissions).toEqual([
      {
        matchDraftId: "draft-created-1",
        ocrHints: {
          knownPlayerAliases: [],
          computerPlayerAliases: [],
          gameTitle: "桃太郎電鉄2",
          layoutFamily: "momotetsu_2",
        },
        members: [
          expect.objectContaining({ screenType: "total_assets", imageByteLength: 6 }),
          expect.objectContaining({ screenType: "revenue", imageByteLength: 5 }),
        ],
      },
    ]);
    expect(submissionId).toMatch(uuidV4);
    const memberKeys = createdSubmissions[0]?.members?.map((member) => member.uploadIdempotencyKey);
    expect(memberKeys).toEqual([expect.stringMatching(uuidV4), expect.stringMatching(uuidV4)]);
    expect(new Set(memberKeys).size).toBe(2);
    expect(uploadKeys).toEqual(memberKeys);
    expect(jobKeys).toEqual(memberKeys);
    expect(createdJobs).toEqual([
      {
        imageId: "image-1",
        submissionId,
        requestedScreenType: "total_assets",
      },
      {
        imageId: "image-2",
        submissionId,
        requestedScreenType: "revenue",
      },
    ]);
  });

  it("starts an explicit new operation for expired unregistered images while retaining the draft", async () => {
    const operations: Array<{ id: string; body: PutOcrSubmissionRequest }> = [];
    server.use(
      http.put("/api/ocr-submissions/:submissionId", async ({ params, request }) => {
        const body = (await request.clone().json()) as PutOcrSubmissionRequest;
        operations.push({ id: String(params["submissionId"]), body });
        if (operations.length > 1) return;
        return HttpResponse.json({
          submissionId: params["submissionId"],
          matchDraftId: body.matchDraftId,
          admissionDeadline: "2026-01-01T00:10:00.000Z",
          status: "settled",
          members: [
            { screenType: "total_assets", status: "registered", jobId: "old-job" },
            { screenType: "revenue", status: "failed", failureCode: "admission_timeout" },
          ],
        });
      }),
    );
    renderCaptureRoute();
    await waitForSetup();
    await uploadImage();
    await uploadImage("revenue");
    await startOcrAllowingPartialTray();
    expect(
      await screen.findByRole("dialog", { name: "この送信の受付は終了しました" }),
    ).toBeInTheDocument();
    expect(operations).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "未受付の画像を新しく送信" }));
    expect(await screen.findByText("drafts-page")).toBeInTheDocument();
    expect(operations).toHaveLength(2);
    expect(operations[1]?.id).not.toBe(operations[0]?.id);
    expect(operations[1]?.body.matchDraftId).toBe(operations[0]?.body.matchDraftId);
    expect(operations[1]?.body.members).toEqual([
      expect.objectContaining({ screenType: "revenue" }),
    ]);
    expect(operations[1]?.body.members?.[0]?.uploadIdempotencyKey).not.toBe(
      operations[0]?.body.members?.[1]?.uploadIdempotencyKey,
    );
  });

  it("keeps a partial submission result visible until the user opens drafts", async () => {
    let jobRequestCount = 0;

    server.use(
      http.post("/api/ocr-jobs", () => {
        jobRequestCount += 1;
        if (jobRequestCount !== 2) return;
        return HttpResponse.json({ detail: "job failed" }, { status: 500 });
      }),
    );

    renderCaptureRoute();
    await waitForSetup();
    await uploadImage("first");
    await uploadImage("second");
    await startOcrAllowingPartialTray();

    expect(
      await screen.findByRole("dialog", { name: "一部の読み取りを開始しました" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1件を開始・1件は受付未確認")).toBeInTheDocument();
    expect(screen.queryByText("drafts-page")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "ダイアログを閉じる" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下書きで確認" }));
    expect(await screen.findByText("drafts-page")).toBeInTheDocument();
  });

  it.each(["loader", "component"] as const)(
    "keeps uncertain OCR results locked until the destination %s is ready",
    async (delayKind) => {
      const destinationGate = createDeferred();
      let destinationStarted = false;
      const waitForDestination = async () => {
        destinationStarted = true;
        await destinationGate.promise;
        return null;
      };
      const LazyMatches = lazy(async () => {
        await waitForDestination();
        return { default: () => <p>drafts-page</p> };
      });
      server.use(
        http.post("/api/ocr-jobs", () =>
          HttpResponse.json({ detail: "job failed" }, { status: 500 }),
        ),
      );
      renderCaptureRoute(
        "/ocr/new",
        delayKind === "loader" ? { loader: waitForDestination } : { element: <LazyMatches /> },
      );
      await waitForSetup();
      await uploadImage();
      await startOcrAllowingPartialTray();
      expect(
        await screen.findByRole("dialog", { name: "読み取りの受付を確認できませんでした" }),
      ).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "下書きで確認" }));
      await waitFor(() => expect(destinationStarted).toBe(true));
      expect(screen.getByRole("button", { name: "移動中…" })).toBeDisabled();
      expect(screen.getByRole("dialog")).toHaveTextContent("送信を完了できませんでした");
      const beforeUnload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(beforeUnload);
      expect(beforeUnload.defaultPrevented).toBe(false);

      destinationGate.resolve();
      expect(await screen.findByText("drafts-page")).toBeInTheDocument();
    },
  );

  it("rejects a mismatched registered job and recovers without uploading or reading twice", async () => {
    const uploads = vi.fn();
    let reads = 0;
    server.use(
      http.put("/api/ocr-submissions/:submissionId", async ({ params, request }) => {
        const body = (await request.json()) as PutOcrSubmissionRequest;
        return HttpResponse.json({
          submissionId: params["submissionId"],
          matchDraftId: body.matchDraftId,
          status: "settled",
          admissionDeadline: "2026-01-01T00:10:00.000Z",
          members: [{ screenType: "total_assets", status: "registered", jobId: "accepted" }],
        });
      }),
      http.get("/api/ocr-jobs/accepted", () =>
        HttpResponse.json({
          jobId: ++reads === 1 ? "unrelated" : "accepted",
          draftId: "draft-1",
          requestedScreenType: "total_assets",
          status: "queued",
        }),
      ),
      http.post("/api/uploads/images", uploads),
    );
    renderCaptureRoute();
    await waitForSetup();
    await uploadImage();
    await startOcrAllowingPartialTray();
    const retry = await screen.findByRole("dialog", {
      name: "読み取りの受付を確認できませんでした",
    });
    await user.click(within(retry).getByRole("button", { name: "もう一度試す" }));
    expect(await screen.findByText("drafts-page")).toBeInTheDocument();
    expect(reads).toBe(2);
    expect(uploads).not.toHaveBeenCalled();
  });

  it("preserves the draft when OCR acceptance cannot be confirmed", async () => {
    const cancel = vi.fn(() => HttpResponse.error());
    const jobKeys: Array<string | null> = [];
    const uploads = vi.fn();
    const draftCreates = vi.fn();

    server.use(
      http.post("/api/match-drafts", draftCreates),
      http.post("/api/uploads/images", uploads),
      http.post("/api/ocr-jobs", ({ request }) => {
        jobKeys.push(request.headers.get("Idempotency-Key"));
        if (jobKeys.length > 1) return;
        return HttpResponse.error();
      }),
      http.post("/api/match-drafts/:draftId/cancel", cancel),
    );

    renderCaptureRoute();
    await waitForSetup();
    await uploadImage();
    await startOcrAllowingPartialTray();

    expect(
      await screen.findByRole("dialog", { name: "読み取りの受付を確認できませんでした" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "もう一度試す" }));
    expect(await screen.findByText("drafts-page")).toBeInTheDocument();
    expect(draftCreates).toHaveBeenCalledOnce();
    expect(uploads).toHaveBeenCalledOnce();
    expect(jobKeys).toHaveLength(2);
    expect(jobKeys[0]).toMatch(uuidV4);
    expect(jobKeys[0]).toBe(jobKeys[1]);
    expect(cancel).not.toHaveBeenCalled();
  });
});
