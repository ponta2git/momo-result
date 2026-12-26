// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import type { CaptureSlotState } from "@/features/ocrCapture/captureState";
import {
  createOcrSubmissionState,
  runOcrSubmissionWorkflow,
} from "@/features/ocrCapture/ocrSubmissionWorkflow";
import type { OcrSubmissionWorkflowParams } from "@/features/ocrCapture/ocrSubmissionWorkflow";
import type { SlotKind } from "@/shared/domain/ocr";

function selectedSlot(kind: SlotKind): CaptureSlotState {
  return { file: new File([kind], `${kind}.png`, { type: "image/png" }), kind, status: "selected" };
}

function submission(): OcrSubmissionWorkflowParams {
  return {
    putSubmission: vi.fn<OcrSubmissionWorkflowParams["putSubmission"]>(async (id, request) => ({
      submissionId: id,
      matchDraftId: request.matchDraftId,
      status: "open",
      admissionDeadline: "2026-02-03T04:15:06.000Z",
      members:
        request.members?.map((member) => ({ screenType: member.screenType, status: "pending" })) ??
        [],
    })),
    getJob: vi.fn(),
    createDraft: vi.fn(async () => ({
      matchDraftId: "draft-1",
      status: "draft_ready",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    })),
    uploadImage: vi.fn(async (file) => ({ imageId: file.name })),
    createJob: vi.fn(async (request) => ({
      jobId: `job-${request.imageId}`,
      draftId: `ocr-${request.imageId}`,
      status: "queued",
    })),
    hints: {},
    playedAt: "2026-02-03T04:05:06.000Z",
    state: createOcrSubmissionState(),
    selectedGameTitle: { id: "gt_momotetsu_2", layoutFamily: "momotetsu_2" },
    setup: {
      gameTitleId: "gt_momotetsu_2",
      mapMasterId: "map_east",
      ownerMemberId: "member_ponta",
      seasonMasterId: "season_current",
    },
    slots: [selectedSlot("total_assets"), selectedSlot("revenue")],
    onSlotReceipt: vi.fn(),
    onProgress: vi.fn(),
  };
}

describe("runOcrSubmissionWorkflow", () => {
  it("writes canonical layouts for a fresh plan made by an older client", async () => {
    const input = submission();
    input.selectedGameTitle = { id: input.setup.gameTitleId, layoutFamily: " MoMoTeTsU2 " };
    input.hints = { layoutFamily: " MoMoTeTsU2 ", gameTitle: "保存時の作品名" };

    expect((await runOcrSubmissionWorkflow(input)).status).toBe("started");
    expect(input.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({ layoutFamily: "momotetsu_2" }),
      expect.anything(),
    );
    expect(vi.mocked(input.putSubmission).mock.calls[0]?.[1].ocrHints).toEqual({
      layoutFamily: "momotetsu_2",
      gameTitle: "保存時の作品名",
    });
  });

  it.each(["catalog", "hints"])(
    "rejects an unsupported fresh layout from the %s before writes",
    async (source) => {
      const input = submission();
      if (source === "catalog")
        input.selectedGameTitle = { id: input.setup.gameTitleId, layoutFamily: "auto" };
      else input.hints = { layoutFamily: "unknown" };

      expect(await runOcrSubmissionWorkflow(input)).toMatchObject({ status: "invalid" });
      expect(input.createDraft).not.toHaveBeenCalled();
      expect(input.putSubmission).not.toHaveBeenCalled();
      expect(input.uploadImage).not.toHaveBeenCalled();
      expect(input.createJob).not.toHaveBeenCalled();
    },
  );

  it("omits an absent layout in fresh hints and draft fields", async () => {
    const input = submission();
    input.selectedGameTitle = { id: input.setup.gameTitleId };

    expect((await runOcrSubmissionWorkflow(input)).status).toBe("started");
    expect(vi.mocked(input.createDraft).mock.calls[0]?.[0]).not.toHaveProperty("layoutFamily");
    expect(vi.mocked(input.putSubmission).mock.calls[0]?.[1].ocrHints).not.toHaveProperty(
      "layoutFamily",
    );
  });

  it.each(["default", "retained-unknown"])(
    "replays a retained %s request verbatim",
    async (layoutFamily) => {
      const input = submission();
      input.slots = [selectedSlot("total_assets")];
      input.state.draft = {
        matchDraftId: "retained-draft",
        status: "draft_ready",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      };
      input.hints = { layoutFamily };
      input.selectedGameTitle = { id: input.setup.gameTitleId, layoutFamily };
      const request = {
        matchDraftId: "retained-draft",
        ocrHints: { layoutFamily },
        members: [
          {
            screenType: "total_assets",
            uploadIdempotencyKey: "retained-key",
            imageSha256: "a".repeat(64),
            imageByteLength: input.slots[0]!.file!.size,
          },
        ],
      };
      input.state.request = structuredClone(request);
      input.putSubmission = vi.fn(async (id) => ({
        submissionId: id,
        matchDraftId: "retained-draft",
        status: "settled",
        admissionDeadline: "2026-02-03T04:15:06.000Z",
        members: [
          { screenType: "total_assets", status: "failed", failureCode: "admission_timeout" },
        ],
      }));

      expect((await runOcrSubmissionWorkflow(input)).status).toBe("submission_closed");
      expect(input.putSubmission).toHaveBeenCalledWith(input.state.submissionId, request);
      expect(input.createDraft).not.toHaveBeenCalled();
      expect(input.uploadImage).not.toHaveBeenCalled();
    },
  );

  it("stops an abandoned upload before registering jobs or uploading another image", async () => {
    const input = submission();
    const controller = new AbortController();
    input.signal = controller.signal;
    input.uploadImage = vi.fn(async () => {
      controller.abort();
      return { imageId: "accepted-before-owner-ended" };
    });

    await expect(runOcrSubmissionWorkflow(input)).rejects.toMatchObject({ name: "AbortError" });

    expect(input.state.slots.total_assets?.upload?.imageId).toBe("accepted-before-owner-ended");
    expect(input.createJob).not.toHaveBeenCalled();
    expect(input.uploadImage).toHaveBeenCalledTimes(1);
    expect(input.onSlotReceipt).toHaveBeenCalledTimes(1);
  });

  it("fixes membership and hashes before uploading, and replays an uncertain PUT verbatim", async () => {
    const input = submission();
    const put = vi.mocked(input.putSubmission);
    put.mockRejectedValueOnce(new Error("lost response"));
    expect((await runOcrSubmissionWorkflow(input)).status).toBe("submission_failed");
    expect(input.uploadImage).not.toHaveBeenCalled();
    const first = structuredClone(put.mock.calls[0]);
    expect(first?.[1].members).toEqual(
      input.slots.map((slot) => ({
        screenType: slot.kind,
        uploadIdempotencyKey: input.state.slots[slot.kind]?.key,
        imageSha256: expect.stringMatching(/^[0-9a-f]{64}$/u),
        imageByteLength: slot.file?.size,
      })),
    );

    expect((await runOcrSubmissionWorkflow(input)).status).toBe("started");
    expect(put.mock.calls).toEqual([first, first]);
    expect(input.createDraft).toHaveBeenCalledOnce();
  });

  it("recovers a registered member after the image response is lost without uploading again", async () => {
    const input = submission();
    input.slots = [selectedSlot("total_assets")];
    input.putSubmission = vi.fn(async (id) => ({
      submissionId: id,
      matchDraftId: "draft-1",
      status: "settled",
      admissionDeadline: "2026-02-03T04:15:06.000Z",
      members: [{ screenType: "total_assets", status: "registered", jobId: "accepted-job" }],
    }));
    input.getJob = vi
      .fn()
      .mockResolvedValue({ jobId: "accepted-job", draftId: "accepted-ocr", status: "succeeded" });
    expect((await runOcrSubmissionWorkflow(input)).status).toBe("started");
    expect(input.getJob).toHaveBeenCalledWith("accepted-job", "total_assets");
    expect(input.uploadImage).not.toHaveBeenCalled();
    expect(input.createJob).not.toHaveBeenCalled();
  });

  it("does not upload when the receipt belongs to a different draft", async () => {
    const input = submission();
    vi.mocked(input.putSubmission).mockResolvedValueOnce({
      submissionId: input.state.submissionId,
      matchDraftId: "other",
      status: "open",
      admissionDeadline: "2026-02-03T04:15:06.000Z",
      members: [{ screenType: "total_assets", status: "pending" }],
    });
    expect((await runOcrSubmissionWorkflow(input)).status).toBe("submission_failed");
    expect(input.uploadImage).not.toHaveBeenCalled();
    expect(input.createJob).not.toHaveBeenCalled();
  });

  it("never restarts an aborted submission even with unregistered images", async () => {
    const input = submission();
    vi.mocked(input.putSubmission).mockResolvedValueOnce({
      submissionId: input.state.submissionId,
      matchDraftId: "draft-1",
      status: "aborted",
      admissionDeadline: "2026-02-03T04:15:06.000Z",
      members: [{ screenType: "revenue", status: "failed", failureCode: "admission_timeout" }],
    });
    expect(await runOcrSubmissionWorkflow(input)).toEqual({
      status: "submission_closed",
      canRestart: false,
    });
    expect(input.uploadImage).not.toHaveBeenCalled();
    expect(input.createJob).not.toHaveBeenCalled();
  });

  it("does not create server resources when an image cannot be read", async () => {
    const input = submission();
    vi.spyOn(input.slots[0]!.file!, "arrayBuffer").mockRejectedValue(new Error("unreadable"));
    expect((await runOcrSubmissionWorkflow(input)).status).toBe("invalid");
    expect(input.createDraft).not.toHaveBeenCalled();
    expect(input.putSubmission).not.toHaveBeenCalled();
  });

  it.each([404, 409])("stops retrying an immutable admission rejection (%s)", async (status) => {
    const input = submission();
    input.putSubmission = vi.fn().mockRejectedValue({ kind: "api", status });
    expect(await runOcrSubmissionWorkflow(input)).toEqual({
      status: "submission_closed",
      canRestart: false,
    });
    expect(input.uploadImage).not.toHaveBeenCalled();
    expect(input.createJob).not.toHaveBeenCalled();
  });

  it("replays the identical draft request after its response is lost", async () => {
    const input = submission();
    const createDraft = vi.mocked(input.createDraft);
    createDraft.mockRejectedValueOnce(new Error("response lost"));
    expect((await runOcrSubmissionWorkflow(input)).status).toBe("draft_create_failed");
    expect(input.putSubmission).not.toHaveBeenCalled();
    const first = structuredClone(createDraft.mock.calls[0]);
    expect(first).toEqual([
      expect.objectContaining({ playedAt: input.playedAt, status: "draft_ready" }),
      { idempotencyKey: input.state.draftKey },
    ]);

    expect((await runOcrSubmissionWorkflow(input)).status).toBe("started");
    expect(createDraft.mock.calls).toEqual([first, first]);
    expect(input.uploadImage).toHaveBeenCalledTimes(2);
  });

  it("retries only incomplete stages after partial registration", async () => {
    const input = submission();
    let revenueAttempts = 0;
    input.createJob = vi.fn(async (request) => {
      if (request.requestedScreenType === "revenue" && revenueAttempts++ === 0)
        throw new Error("unavailable");
      return { jobId: request.imageId, draftId: request.imageId, status: "queued" };
    });
    expect(await runOcrSubmissionWorkflow(input)).toEqual({
      status: "partial_started",
      createdJobCount: 1,
      failedJobCount: 1,
    });
    vi.mocked(input.putSubmission).mockResolvedValueOnce({
      submissionId: input.state.submissionId,
      matchDraftId: "draft-1",
      status: "open",
      admissionDeadline: "2026-02-03T04:15:06.000Z",
      members: [
        { screenType: "total_assets", status: "registered", jobId: "total_assets.png" },
        { screenType: "revenue", status: "pending" },
      ],
    });
    expect(await runOcrSubmissionWorkflow(input)).toEqual({
      status: "started",
      createdJobCount: 2,
      failedJobCount: 0,
    });
    expect(input.createDraft).toHaveBeenCalledTimes(1);
    expect(input.uploadImage).toHaveBeenCalledTimes(2);
    const jobs = vi.mocked(input.createJob).mock.calls;
    expect(jobs.map(([request]) => [request.requestedScreenType, request.imageId])).toEqual([
      ["total_assets", "total_assets.png"],
      ["revenue", "revenue.png"],
      ["revenue", "revenue.png"],
    ]);
    expect(jobs[2]).toEqual(jobs[1]);
    expect(jobs[0]?.[1].idempotencyKey).not.toBe(jobs[1]?.[1].idempotencyKey);
  });

  it("does not claim success or re-upload when a previously accepted job is reported pending", async () => {
    const input = submission();
    input.slots = [selectedSlot("total_assets")];
    expect((await runOcrSubmissionWorkflow(input)).status).toBe("started");
    // The test server still returns pending for the same submission.
    expect((await runOcrSubmissionWorkflow(input)).status).toBe("submission_failed");
    expect(input.uploadImage).toHaveBeenCalledOnce();
    expect(input.createJob).toHaveBeenCalledOnce();
  });

  it("keeps the upload idempotency key when an upload response is lost", async () => {
    const input = submission();
    input.slots = [selectedSlot("total_assets")];
    const upload = vi.mocked(input.uploadImage);
    upload.mockRejectedValueOnce(new Error("response lost"));
    expect((await runOcrSubmissionWorkflow(input)).status).toBe("submission_failed");
    expect(input.createJob).not.toHaveBeenCalled();
    const firstKey = upload.mock.calls[0]?.[1].idempotencyKey;
    expect(firstKey).toBe(input.state.request?.members?.[0]?.uploadIdempotencyKey);
    expect((await runOcrSubmissionWorkflow(input)).status).toBe("started");
    expect(upload.mock.calls.map(([, options]) => options.idempotencyKey)).toEqual([
      firstKey,
      firstKey,
    ]);
    expect(input.createDraft).toHaveBeenCalledTimes(1);
    expect(input.createJob).toHaveBeenCalledTimes(1);
  });
});
