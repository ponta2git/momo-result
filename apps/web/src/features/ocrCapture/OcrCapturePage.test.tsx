import { QueryClientProvider } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { lazy, Suspense } from "react";
import type { RouteObject } from "react-router";
import { createMemoryRouter, useLocation } from "react-router";
import { RouterProvider } from "react-router/dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { OcrCapturePage } from "@/features/ocrCapture/OcrCapturePage";
import type { AuthMeResponse } from "@/shared/api/auth";
import type { CreateOcrJobRequest } from "@/shared/api/ocrJobs";
import type { PutOcrSubmissionRequest } from "@/shared/api/ocrSubmissions";
import { gameTitlesQueryOptions } from "@/shared/api/queryOptions";
import { authMeQueryKeyFor } from "@/shared/auth/authQueries";
import { DevUserPicker } from "@/shared/auth/DevUserPicker";
import { clearPrincipalClientState } from "@/shared/auth/principalClientState";
import { setDevUser, testDevUserAccountId } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { installObjectUrlMock } from "@/test/doubles/dom";
import { makeHeldEventRecordContext } from "@/test/factories/heldEvents";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { selectOption } from "@/test/selectOption";

setupMsw();

type OcrJobRequestBody = CreateOcrJobRequest;

type MatchDraftRequestBody = {
  gameTitleId?: string;
  heldEventId?: string;
  layoutFamily?: string;
  mapMasterId?: string;
  matchNoInEvent?: number;
  ownerMemberId?: string;
  playedAt?: string;
  seasonMasterId?: string;
  status?: string;
};

let queryClient: QueryClient;
let user: ReturnType<typeof userEvent.setup>;

function LocationProbe() {
  const location = useLocation();
  return <output aria-label="current location">{`${location.pathname}${location.search}`}</output>;
}

function renderCaptureRoute(
  initialEntry = "/ocr/new",
  destination: Pick<RouteObject, "element" | "loader"> = {},
) {
  const router = createMemoryRouter(
    [
      { element: <OcrCapturePage />, path: "/ocr/new" },
      {
        element: (
          <>
            <LocationProbe />
            <p>matches-page</p>
          </>
        ),
        path: "/matches",
        ...destination,
      },
      {
        element: (
          <>
            <LocationProbe />
            <p>drafts-page</p>
          </>
        ),
        path: "/drafts",
        ...destination,
      },
      {
        element: (
          <>
            <LocationProbe />
            <p>held-event-page</p>
          </>
        ),
        path: "/held-events/:heldEventId",
      },
    ],
    { initialEntries: [initialEntry] },
  );
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Suspense fallback={<p>移動先を準備中</p>}>
        <RouterProvider router={router} />
      </Suspense>
    </QueryClientProvider>,
  );
  return { ...view, router };
}

async function startOcrAllowingPartialTray() {
  await user.click(screen.getByRole("button", { name: /\d件で読み取りを開始/u }));
  expect(
    await screen.findByRole("dialog", { name: "読み取りを開始しますか？" }),
  ).toBeInTheDocument();
  expect(screen.getByText(/件だけで開始します/u)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /\d件で読み取りを開始/u }));
}

describe("OcrCapturePage", () => {
  beforeEach(() => {
    queryClient = createTestQueryClient();
    user = userEvent.setup();
  });

  it("keeps OCR start disabled until an image is selected", async () => {
    setDevUser();
    renderCaptureRoute();

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    const startButton = screen.getByRole("button", { name: "読み取りを開始" });
    expect(startButton).toBeDisabled();
  });

  it("advances the capture target after each selected image", async () => {
    setDevUser();
    renderCaptureRoute();

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    const input = screen.getByLabelText("OCRの画像をアップロード");
    await user.upload(input, new File(["assets"], "assets.png", { type: "image/png" }));
    expect(screen.getByRole("button", { name: "1件で読み取りを開始" })).toBeEnabled();

    expect(
      within(screen.getByRole("heading", { name: "収益" }).closest("section")!).getByRole(
        "button",
        {
          name: "撮影先に選択中",
        },
      ),
    ).toHaveAttribute("aria-pressed", "true");
    await user.upload(input, new File(["revenue"], "revenue.png", { type: "image/png" }));
    expect(screen.getByRole("button", { name: "2件で読み取りを開始" })).toBeEnabled();

    expect(
      within(screen.getByRole("heading", { name: "事件簿" }).closest("section")!).getByRole(
        "button",
        {
          name: "撮影先に選択中",
        },
      ),
    ).toHaveAttribute("aria-pressed", "true");
    await user.upload(input, new File(["incident"], "incident.png", { type: "image/png" }));

    expect(screen.getByRole("button", { name: "3件で読み取りを開始" })).toBeEnabled();
  });

  it("offers an in-place retry when setup choices fail to load", async () => {
    setDevUser();
    let attempts = 0;
    server.use(
      http.get("/api/game-titles", () => {
        attempts += 1;
        return attempts === 1
          ? HttpResponse.json({ detail: "temporarily unavailable" }, { status: 500 })
          : HttpResponse.json({
              items: [
                {
                  createdAt: "2026-01-01T00:00:00.000Z",
                  displayOrder: 1,
                  id: "gt_momotetsu_2",
                  layoutFamily: "momotetsu_2",
                  name: "桃太郎電鉄2",
                },
              ],
            });
      }),
    );

    renderCaptureRoute();

    expect(await screen.findByRole("button", { name: "選択肢を再読み込み" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "選択肢を再読み込み" }));

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    expect(attempts).toBe(2);
  });

  it("protects selected images on back navigation until the user explicitly discards them", async () => {
    setDevUser();
    const { router } = renderCaptureRoute("/matches");
    await act(async () => {
      await router.navigate("/ocr/new");
    });
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    await user.upload(
      screen.getByLabelText("OCRの画像をアップロード"),
      new File(["image"], "assets.png", { type: "image/png" }),
    );
    const unloading = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unloading);
    expect(unloading.defaultPrevented).toBe(true);
    act(() => {
      void router.navigate(-1);
    });
    expect(
      await screen.findByRole("alertdialog", { name: "未保存の変更を破棄しますか？" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(screen.getByText("配置済み1件／全3件")).toBeVisible();
    expect(router.state.location.pathname).toBe("/ocr/new");
    await user.click(screen.getByRole("link", { name: "取り込みをやめる" }));
    await user.click(await screen.findByRole("button", { name: "破棄して移動" }));
    expect(await screen.findByText("matches-page")).toBeInTheDocument();
  });

  it("releases the old principal's capture and stops its late submission before further writes", async () => {
    setDevUser();
    const objectUrls = installObjectUrlMock();
    const draftResponse = createDeferred();
    let draftStarted = false;
    let admissionRequests = 0;
    server.use(
      http.post("/api/match-drafts", async () => {
        draftStarted = true;
        await draftResponse.promise;
        return HttpResponse.json({
          matchDraftId: "draft-old-principal",
          status: "draft_ready",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });
      }),
      http.put("/api/ocr-submissions/:submissionId", () => {
        admissionRequests += 1;
        return HttpResponse.json({ detail: "old admission must not continue" }, { status: 409 });
      }),
    );
    const { router } = renderCaptureRoute();
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    await user.upload(
      screen.getByLabelText("OCRの画像をアップロード"),
      new File(["image"], "assets.png", { type: "image/png" }),
    );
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
    expect(objectUrls.revokeObjectURL).toHaveBeenCalled();
    expect(router.state.location.pathname).toBe("/ocr/new");
    expect(screen.getByText("配置済み0件／全3件")).toBeVisible();
    expect(screen.queryByText("matches-page")).not.toBeInTheDocument();
  });

  it("uses the selected tray as the capture target and safely replaces its image", async () => {
    setDevUser();
    const objectUrls = installObjectUrlMock({
      createObjectURL: (value) => (value instanceof File ? `blob:${value.name}` : "blob:unknown"),
    });
    renderCaptureRoute();

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    expect(
      within(screen.getByRole("heading", { name: "総資産" }).closest("section")!).getByRole(
        "button",
        {
          name: "撮影先に選択中",
        },
      ),
    ).toHaveAttribute("aria-pressed", "true");
    const incidentCard = screen.getByRole("heading", { name: "事件簿" }).closest("section");
    expect(incidentCard).not.toBeNull();

    await user.click(within(incidentCard!).getByRole("button", { name: "撮影先にする" }));
    expect(
      within(screen.getByRole("heading", { name: "事件簿" }).closest("section")!).getByRole(
        "button",
        {
          name: "撮影先に選択中",
        },
      ),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "撮影先に選択中" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("status", { name: "分類トレイの操作結果" })).toBeEmptyDOMElement();

    const input = screen.getByLabelText("OCRの画像をアップロード");
    await user.upload(input, new File(["first"], "incident-first.png", { type: "image/png" }));
    expect(screen.getByAltText("事件簿プレビュー")).toHaveAttribute(
      "src",
      "blob:incident-first.png",
    );
    const trayFeedback = screen.getByRole("status", { name: "分類トレイの操作結果" });
    expect(trayFeedback).toHaveTextContent("事件簿に画像を配置しました。");
    expect(trayFeedback).not.toHaveTextContent("次の撮影先を事件簿に変更しました。");
    expect(screen.queryByAltText("総資産プレビュー")).not.toBeInTheDocument();

    await user.click(within(incidentCard!).getByRole("button", { name: "撮り直し先にする" }));
    await user.upload(input, new File(["second"], "incident-second.png", { type: "image/png" }));

    expect(screen.getByAltText("事件簿プレビュー")).toHaveAttribute(
      "src",
      "blob:incident-second.png",
    );
    expect(objectUrls.revokeObjectURL).toHaveBeenCalledWith("blob:incident-first.png");
  });

  it("asks for confirmation before clearing every selected image", async () => {
    setDevUser();
    renderCaptureRoute();

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    await user.upload(
      screen.getByLabelText("OCRの画像をアップロード"),
      new File(["image"], "assets.png", { type: "image/png" }),
    );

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
    setDevUser();
    const setupGate = createDeferred();

    server.use(
      http.get("/api/map-masters", async () => {
        await setupGate.promise;
        return HttpResponse.json({
          items: [
            {
              createdAt: "2026-01-01T00:00:00.000Z",
              displayOrder: 1,
              gameTitleId: "gt_momotetsu_2",
              id: "map_east",
              name: "東日本編",
            },
          ],
        });
      }),
      http.get("/api/season-masters", async () => {
        await setupGate.promise;
        return HttpResponse.json({
          items: [
            {
              createdAt: "2026-01-01T00:00:00.000Z",
              displayOrder: 1,
              gameTitleId: "gt_momotetsu_2",
              id: "season_current",
              name: "今シーズン",
            },
          ],
        });
      }),
    );

    renderCaptureRoute();

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    const input = await screen.findByLabelText("OCRの画像をアップロード");
    await user.upload(input, new File(["image"], "assets.png", { type: "image/png" }));

    expect(
      screen
        .getAllByRole("status")
        .some((status) => status.textContent === "試合設定の選択肢を確認中"),
    ).toBe(true);
    expect(screen.getByLabelText(/シーズン/u)).toBeDisabled();
    expect(screen.getByLabelText(/マップ/u)).toBeDisabled();
    expect(screen.getByRole("button", { name: "1件で読み取りを開始" })).toBeDisabled();

    setupGate.resolve();
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "シーズン" })).toHaveTextContent("今シーズン"),
    );
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "マップ" })).toHaveTextContent("東日本編"),
    );
    await waitFor(() => {
      expect(
        screen
          .getAllByRole("status")
          .some((status) => status.textContent === "試合設定の選択肢を確認中"),
      ).toBe(false);
      expect(screen.getByRole("button", { name: "1件で読み取りを開始" })).toBeEnabled();
    });
  });

  it("reloads protected master selects after selecting a dev user", async () => {
    let authRequests = 0;
    server.use(
      http.get("/api/auth/me", () => {
        authRequests += 1;
        return HttpResponse.json({
          accountId: "account_ponta",
          displayName: "ぽんた",
          role: "admin",
          memberId: "member_ponta",
          csrfToken: "csrf-dev",
        });
      }),
    );

    const router = createMemoryRouter([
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
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    for (const label of ["作品", "シーズン", "マップ"]) {
      expect(await screen.findByRole("combobox", { name: label })).toHaveTextContent(
        "ログイン後に読み込みます",
      );
    }
    expect(screen.getByLabelText(/作品/u)).toBeDisabled();
    expect(authRequests).toBe(0);

    await selectOption(user, await screen.findByLabelText("操作用アカウント"), "account_ponta");

    expect(await screen.findByLabelText(/作品/u)).toBeEnabled();
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    expect(authRequests).toBe(1);
  });

  it("creates a match draft, starts OCR jobs, and returns to drafts", async () => {
    setDevUser();
    const createdDrafts: MatchDraftRequestBody[] = [];
    const createdJobs: OcrJobRequestBody[] = [];
    const intakeKeys: Array<{ endpoint: "job" | "upload"; key: string | null }> = [];

    server.use(
      http.post("/api/match-drafts", async ({ request }) => {
        createdDrafts.push((await request.json()) as MatchDraftRequestBody);
        return HttpResponse.json({
          matchDraftId: "draft-created-1",
          status: "draft_ready",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });
      }),
      http.post("/api/uploads/images", ({ request }) => {
        intakeKeys.push({ endpoint: "upload", key: request.headers.get("Idempotency-Key") });
        return HttpResponse.json({ imageId: "image-1", mediaType: "image/png", sizeBytes: 5 });
      }),
      http.post("/api/ocr-jobs", async ({ request }) => {
        intakeKeys.push({ endpoint: "job", key: request.headers.get("Idempotency-Key") });
        const body = (await request.json()) as OcrJobRequestBody;
        createdJobs.push(body);
        return HttpResponse.json({
          jobId: "job-1",
          draftId: "draft-1",
          status: "queued",
        });
      }),
    );

    renderCaptureRoute();

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    const input = await screen.findByLabelText("OCRの画像をアップロード");
    await user.upload(input, new File(["image"], "assets.png", { type: "image/png" }));
    await startOcrAllowingPartialTray();

    expect(await screen.findByText("drafts-page")).toBeInTheDocument();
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
    expect(createdJobs).toEqual([
      expect.objectContaining({
        imageId: "image-1",
        submissionId: expect.any(String),
        requestedScreenType: "total_assets",
      }),
    ]);
    expect(intakeKeys).toHaveLength(2);
    expect(intakeKeys[0]).toEqual({ endpoint: "upload", key: expect.any(String) });
    expect(intakeKeys[1]).toEqual({ endpoint: "job", key: intakeKeys[0]?.key });
  });

  it("inherits held-event context and returns to that event after starting OCR", async () => {
    setDevUser();
    const createdDrafts: MatchDraftRequestBody[] = [];
    const unnecessaryRead = vi.fn(() => HttpResponse.error());
    const directory = vi.fn(() =>
      HttpResponse.json({
        items: [
          {
            draftCount: 0,
            heldAt: "2026-03-03T04:05:06.000Z",
            id: "held-latest",
            matchCount: 1,
            nextMatchNo: 2,
          },
        ],
      }),
    );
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
        createdDrafts.push((await request.json()) as MatchDraftRequestBody);
        return HttpResponse.json({
          createdAt: "2026-02-03T04:05:06.000Z",
          matchDraftId: "draft-held-scoped",
          status: "draft_ready",
          updatedAt: "2026-02-03T04:05:06.000Z",
        });
      }),
    );

    renderCaptureRoute("/ocr/new?heldEventId=%20held-scoped%20");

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
    await user.upload(
      screen.getByLabelText("OCRの画像をアップロード"),
      new File(["image"], "assets.png", { type: "image/png" }),
    );
    await startOcrAllowingPartialTray();

    expect(await screen.findByText("held-event-page")).toBeInTheDocument();
    expect(screen.getByLabelText("current location")).toHaveTextContent("/held-events/held-scoped");
    expect(createdDrafts).toEqual([
      expect.objectContaining({
        heldEventId: "held-scoped",
        matchNoInEvent: 7,
        playedAt: "2026-02-03T04:05:06.000Z",
      }),
    ]);
  });

  it("shows pending feedback immediately and prevents duplicate OCR starts", async () => {
    setDevUser();
    const draftGate = createDeferred();
    let createdDraftCount = 0;

    server.use(
      http.post("/api/match-drafts", async () => {
        createdDraftCount += 1;
        await draftGate.promise;
        return HttpResponse.json({
          matchDraftId: "draft-created-1",
          status: "draft_ready",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });
      }),
    );

    const { router } = renderCaptureRoute();

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    const input = await screen.findByLabelText("OCRの画像をアップロード");
    await user.upload(input, new File(["image"], "assets.png", { type: "image/png" }));
    await user.click(screen.getByRole("button", { name: "1件で読み取りを開始" }));
    await user.click(await screen.findByRole("button", { name: "1件で読み取りを開始" }));

    expect(await screen.findByRole("dialog", { name: "画像を送信しています" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "ダイアログを閉じる" })).not.toBeInTheDocument();
    expect(createdDraftCount).toBe(1);

    const beforeUnloadEvent = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(beforeUnloadEvent);
    expect(beforeUnloadEvent.defaultPrevented).toBe(true);

    act(() => {
      void router.navigate("/matches");
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/ocr/new");
      expect(screen.getByRole("dialog", { name: "画像を送信しています" })).toBeInTheDocument();
    });

    draftGate.resolve();
    expect(await screen.findByText("drafts-page")).toBeInTheDocument();
    expect(screen.getByLabelText("current location")).toHaveTextContent("/drafts");
  });

  it("submits the reviewed tray and game hints even if reference data refreshes before confirmation", async () => {
    setDevUser();
    const createdJobs: OcrJobRequestBody[] = [];
    const createdSubmissions: PutOcrSubmissionRequest[] = [];
    installObjectUrlMock({
      createObjectURL: (value) => (value instanceof File ? `blob:${value.name}` : "blob:unknown"),
    });
    let uploadCount = 0;

    server.use(
      http.put("/api/ocr-submissions/:submissionId", async ({ params, request }) => {
        const body = (await request.json()) as PutOcrSubmissionRequest;
        createdSubmissions.push(body);
        return HttpResponse.json({
          submissionId: params["submissionId"],
          matchDraftId: body.matchDraftId,
          status: "open",
          admissionDeadline: "2026-01-01T00:10:00.000Z",
          members: body.members?.map((member) => ({
            screenType: member.screenType,
            status: "pending",
          })),
        });
      }),
      http.post("/api/uploads/images", async () => {
        uploadCount += 1;
        return HttpResponse.json({
          imageId: `image-${uploadCount}`,
          mediaType: "image/png",
          sizeBytes: 100,
        });
      }),
      http.post("/api/ocr-jobs", async ({ request }) => {
        const body = (await request.json()) as OcrJobRequestBody;
        createdJobs.push(body);
        return HttpResponse.json({
          jobId: `job-${createdJobs.length}`,
          draftId: `draft-${createdJobs.length}`,
          status: "queued",
        });
      }),
    );

    renderCaptureRoute();

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    const input = await screen.findByLabelText("OCRの画像をアップロード");
    await user.upload(input, new File(["first"], "first.png", { type: "image/png" }));
    await user.upload(input, new File(["second"], "second.png", { type: "image/png" }));
    await user.click(screen.getAllByRole("button", { name: "収益へ移動" })[0]!);
    expect(screen.getByAltText("総資産プレビュー")).toHaveAttribute("src", "blob:second.png");
    expect(screen.getByAltText("収益プレビュー")).toHaveAttribute("src", "blob:first.png");
    expect(screen.getByRole("status", { name: "分類トレイの操作結果" })).toHaveTextContent(
      "総資産と収益の画像を入れ替えました。",
    );

    await user.click(screen.getByRole("button", { name: "2件で読み取りを開始" }));
    expect(
      await screen.findByRole("dialog", { name: "読み取りを開始しますか？" }),
    ).toBeInTheDocument();

    act(() => {
      queryClient.setQueryData(gameTitlesQueryOptions().queryKey, (current) =>
        current
          ? {
              ...current,
              items: (current.items ?? []).map((item) =>
                item.id === "gt_momotetsu_2"
                  ? { ...item, name: "更新された作品", layoutFamily: "reiwa" }
                  : item,
              ),
            }
          : current,
      );
    });
    await waitFor(() => expect(screen.getByText("更新された作品")).toBeInTheDocument());
    expect(within(screen.getByRole("dialog")).getByText("桃太郎電鉄2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "2件で読み取りを開始" }));

    await waitFor(() => expect(createdJobs).toHaveLength(2));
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
    expect(createdJobs).toEqual([
      {
        imageId: "image-1",
        submissionId: expect.any(String),
        requestedScreenType: "total_assets",
      },
      {
        imageId: "image-2",
        submissionId: createdJobs[0]?.submissionId,
        requestedScreenType: "revenue",
      },
    ]);
  });

  it("starts an explicit new operation for expired unregistered images while retaining the draft", async () => {
    setDevUser();
    const operations: Array<{ id: string; body: PutOcrSubmissionRequest }> = [];
    server.use(
      http.put("/api/ocr-submissions/:submissionId", async ({ params, request }) => {
        const body = (await request.json()) as PutOcrSubmissionRequest;
        operations.push({ id: String(params["submissionId"]), body });
        return HttpResponse.json({
          submissionId: params["submissionId"],
          matchDraftId: body.matchDraftId,
          admissionDeadline: "2026-01-01T00:10:00.000Z",
          status: operations.length === 1 ? "settled" : "open",
          members:
            operations.length === 1
              ? [
                  { screenType: "total_assets", status: "registered", jobId: "old-job" },
                  { screenType: "revenue", status: "failed", failureCode: "admission_timeout" },
                ]
              : body.members?.map((member) => ({
                  screenType: member.screenType,
                  status: "pending",
                })),
        });
      }),
    );
    renderCaptureRoute();
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    const input = screen.getByLabelText("OCRの画像をアップロード");
    await user.upload(input, new File(["assets"], "assets.png", { type: "image/png" }));
    await user.upload(input, new File(["revenue"], "revenue.png", { type: "image/png" }));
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
    setDevUser();
    let jobRequestCount = 0;

    server.use(
      http.post("/api/ocr-jobs", async () => {
        jobRequestCount += 1;
        if (jobRequestCount === 2) {
          return HttpResponse.json(
            {
              code: "OCR_JOB_FAILED",
              detail: "worker queue unavailable",
              status: 500,
              title: "OCR job creation failed",
              type: "about:blank",
            },
            { status: 500 },
          );
        }
        return HttpResponse.json({
          draftId: "draft-1",
          jobId: "job-1",
          status: "queued",
        });
      }),
    );

    renderCaptureRoute();

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    const input = await screen.findByLabelText("OCRの画像をアップロード");
    await user.upload(input, new File(["first"], "first.png", { type: "image/png" }));
    await user.upload(input, new File(["second"], "second.png", { type: "image/png" }));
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
      setDevUser();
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
        http.post("/api/match-drafts/:draftId/cancel", () =>
          HttpResponse.json({ detail: "cleanup failed" }, { status: 500 }),
        ),
      );
      renderCaptureRoute(
        "/ocr/new",
        delayKind === "loader" ? { loader: waitForDestination } : { element: <LazyMatches /> },
      );
      await waitFor(() =>
        expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
      );
      await user.upload(
        screen.getByLabelText("OCRの画像をアップロード"),
        new File(["image"], "assets.png", { type: "image/png" }),
      );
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

  it("preserves the draft when OCR acceptance cannot be confirmed", async () => {
    setDevUser();
    const cancelledDraftIds: string[] = [];
    const jobKeys: Array<string | null> = [];
    let uploads = 0;
    let draftCreates = 0;

    server.use(
      http.post("/api/match-drafts", () => {
        draftCreates += 1;
        return HttpResponse.json({
          matchDraftId: "draft-created-1",
          status: "draft_ready",
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        });
      }),
      http.post("/api/uploads/images", () => {
        uploads += 1;
        return HttpResponse.json({ imageId: "image-1", mediaType: "image/png", sizeBytes: 100 });
      }),
      http.post("/api/ocr-jobs", ({ request }) => {
        jobKeys.push(request.headers.get("Idempotency-Key"));
        return jobKeys.length === 1
          ? HttpResponse.error()
          : HttpResponse.json({ draftId: "draft-1", jobId: "job-1", status: "queued" });
      }),
      http.post("/api/match-drafts/:draftId/cancel", ({ params }) => {
        cancelledDraftIds.push(String(params["draftId"]));
        return HttpResponse.json({
          matchDraftId: params["draftId"],
          status: "cancelled",
        });
      }),
    );

    renderCaptureRoute();

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "作品" })).toHaveTextContent("桃太郎電鉄2"),
    );
    const input = await screen.findByLabelText("OCRの画像をアップロード");
    await user.upload(input, new File(["image"], "assets.png", { type: "image/png" }));
    await startOcrAllowingPartialTray();

    expect(cancelledDraftIds).toEqual([]);
    expect(screen.queryByText("drafts-page")).not.toBeInTheDocument();
    expect(
      await screen.findByRole("dialog", { name: "読み取りの受付を確認できませんでした" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "もう一度試す" }));
    expect(await screen.findByText("drafts-page")).toBeInTheDocument();
    expect(draftCreates).toBe(1);
    expect(uploads).toBe(1);
    expect(jobKeys).toHaveLength(2);
    expect(jobKeys[0]).toBeTruthy();
    expect(jobKeys[0]).toBe(jobKeys[1]);
    expect(cancelledDraftIds).toEqual([]);
  });
});
