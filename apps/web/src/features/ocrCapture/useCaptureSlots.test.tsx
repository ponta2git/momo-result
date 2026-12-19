import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { useCaptureSlots } from "@/features/ocrCapture/useCaptureSlots";
import type { CaptureSlots } from "@/features/ocrCapture/useCaptureSlots";
import { installObjectUrlMock } from "@/test/doubles/dom";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";

setupMsw();

function addAssets(flow: CaptureSlots, name: string) {
  return flow.addImage(
    new File([name], `${name}.png`, { type: "image/png" }),
    "upload",
    "total_assets",
  );
}

function renderDraftFlow() {
  const feedback = { reportFailure: vi.fn(), reportSuccess: vi.fn() };
  const queryClient = createTestQueryClient();
  return renderHook(() => useCaptureSlots({ feedback }), {
    reactStrictMode: true,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

function selectedImageId(flow: CaptureSlots) {
  const prepared = flow.prepareSubmission({
    blockedReason: undefined,
    nowIso: "2026-01-01T00:00:00.000Z",
    setupResolution: {
      kind: "ready",
      value: {
        gameTitleId: "title-1",
        mapMasterId: "map-1",
        seasonMasterId: "season-1",
        ownerMemberId: "member_ponta",
      },
    },
    setupOptions: {
      mapMasters: [],
      seasonMasters: [],
      selectedGameTitle: undefined,
      selectedHeldEvent: undefined,
    },
  });
  if (prepared.kind !== "ready" || !prepared.plan.slots[0]?.selectionId) {
    throw new Error("Expected one selected image");
  }
  return prepared.plan.slots[0].selectionId;
}

describe("useCaptureSlots", () => {
  it("tracks a job from the selection's acceptance through an explicit refresh to completion", async () => {
    installObjectUrlMock();
    server.use(
      http.get(
        "/api/ocr-jobs/job-1",
        () =>
          HttpResponse.json({
            attemptCount: 1,
            createdAt: "2026-01-01T00:00:00.000Z",
            imageId: "image-1",
            jobId: "job-1",
            requestedScreenType: "total_assets",
            status: "running",
            updatedAt: "2026-01-01T00:00:00.000Z",
          }),
        { once: true },
      ),
    );
    const view = renderDraftFlow();
    act(() => {
      addAssets(view.result.current, "image");
    });
    const selectionId = selectedImageId(view.result.current);

    act(() => {
      view.result.current.applySubmissionReceipt({
        type: "accepted",
        selectionId,
        imageId: "image-1",
        draftId: undefined,
        jobId: "job-1",
        kind: "total_assets",
        status: "queued",
      });
    });
    await waitFor(() => expect(view.result.current.slots[0]?.status).toBe("running"));
    act(() => view.result.current.refreshStatus("total_assets"));
    await waitFor(() =>
      expect(view.result.current.slots[0]).toMatchObject({
        status: "succeeded",
        refreshing: false,
        draft: { screen: "総資産" },
      }),
    );
  });

  it("ignores receipts for replaced images and guards new commands before a receipt commits", () => {
    const objectUrls = installObjectUrlMock({
      createObjectURL: (value) => (value instanceof File ? `blob:${value.name}` : "blob:unknown"),
    });
    const view = renderDraftFlow();
    act(() => {
      addAssets(view.result.current, "first");
    });
    const oldSelectionId = selectedImageId(view.result.current);
    const original = view.result.current;
    act(() => {
      addAssets(view.result.current, "second");
      view.result.current.applySubmissionReceipt({
        type: "accepted",
        kind: "total_assets",
        selectionId: oldSelectionId,
        imageId: "obsolete-image",
        jobId: "obsolete-job",
        draftId: undefined,
        status: "queued",
      });
    });
    expect(view.result.current.slots[0]).toMatchObject({
      previewUrl: "blob:second.png",
      status: "selected",
    });
    const selectionId = selectedImageId(view.result.current);
    act(() => {
      view.result.current.applySubmissionReceipt({
        type: "uploading",
        kind: "total_assets",
        selectionId,
      });
      expect(addAssets(original, "third")).toBe(false);
    });
    expect(view.result.current.slots[0]).toMatchObject({
      previewUrl: "blob:second.png",
      status: "uploading",
    });
    expect(objectUrls.createObjectURL).toHaveBeenCalledTimes(2);
    expect(objectUrls.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:first.png");
    view.unmount();
    expect(objectUrls.revokeObjectURL.mock.calls).toEqual([
      ["blob:first.png"],
      ["blob:second.png"],
    ]);
  });

  it("releases an image when navigation unmounts the screen before its state commits", () => {
    const objectUrls = installObjectUrlMock({ createObjectURL: () => "blob:uncommitted" });
    const view = renderDraftFlow();

    act(() => {
      addAssets(view.result.current, "image");
      view.unmount();
    });

    expect(objectUrls.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:uncommitted");
  });

  it("releases intermediate images when replacements are batched before a render", () => {
    const objectUrls = installObjectUrlMock({
      createObjectURL: (value) => (value instanceof File ? `blob:${value.name}` : "blob:unknown"),
    });
    const view = renderDraftFlow();

    act(() => {
      addAssets(view.result.current, "first");
      addAssets(view.result.current, "second");
    });

    expect(view.result.current.slots[0]?.previewUrl).toBe("blob:second.png");
    expect(objectUrls.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:first.png");
    view.unmount();
    expect(objectUrls.revokeObjectURL.mock.calls).toEqual([
      ["blob:first.png"],
      ["blob:second.png"],
    ]);
  });
});
