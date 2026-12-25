// @vitest-environment node
import { describe, expect, it } from "vitest";

import { toConfirmMatchRequest } from "@/features/matches/workspace/matchFormToRequest";
import { createEmptyMatchForm } from "@/features/matches/workspace/matchFormTypes";
import {
  dedupeWorkspaceErrors,
  draftIdsFromDetail,
  draftsByKind,
  prefillFromDraftSummary,
} from "@/features/matches/workspace/workspaceDerivations";
import { makeMatchDraftReviewResponse } from "@/test/factories/matchDraftReview";

describe("review draft selection", () => {
  it("assigns OCR readings by the active draft IDs, regardless of response order", () => {
    const { draft, ocrDrafts } = makeMatchDraftReviewResponse("review");
    const readings = draftsByKind(draftIdsFromDetail(draft), ocrDrafts?.toReversed());
    expect(readings).toMatchObject({
      total_assets: { draftId: "review-total" },
      revenue: { draftId: "review-revenue" },
      incident_log: { draftId: "review-incident" },
    });
  });

  it("does not borrow older readings for a replaced or missing slot", () => {
    const { draft, ocrDrafts } = makeMatchDraftReviewResponse("review");
    draft.revenueDraftId = "replacement";
    delete draft.incidentLogDraftId;
    const readings = draftsByKind(draftIdsFromDetail(draft), ocrDrafts);
    expect(readings).toEqual({
      total_assets: expect.objectContaining({ draftId: "review-total" }),
    });
  });
});

describe("dedupeWorkspaceErrors", () => {
  it("collapses identical query failures while retaining distinct details", () => {
    const duplicate = {
      code: "UPSTREAM_FAILURE",
      detail: "同じ取得処理に失敗しました。",
      kind: "api" as const,
      status: 503,
      title: "取得に失敗しました",
    };
    const distinct = { ...duplicate, detail: "別の取得処理に失敗しました。" };

    expect(dedupeWorkspaceErrors([duplicate, { ...duplicate }, distinct])).toEqual([
      duplicate,
      distinct,
    ]);
  });
});

describe("prefillFromDraftSummary", () => {
  it("keeps the attached OCR references when confirming a failed draft by hand", () => {
    const { draft } = makeMatchDraftReviewResponse("failed", { status: "ocr_failed" });
    const base = { ...createEmptyMatchForm("2026-01-01T09:00"), matchDraftId: draft.matchDraftId };
    const form = prefillFromDraftSummary(base, draft);
    expect(form.players).toEqual(base.players);
    expect(toConfirmMatchRequest(form)).toMatchObject({
      matchDraftId: "failed",
      draftIds: {
        totalAssets: "failed-total",
        revenue: "failed-revenue",
        incidentLog: "failed-incident",
      },
    });

    delete draft.revenueDraftId;
    delete draft.totalAssetsDraftId;
    expect(toConfirmMatchRequest(prefillFromDraftSummary(base, draft)).draftIds).toEqual({
      incidentLog: "failed-incident",
    });
  });

  it("preserves the manual defaults for values missing from the draft", () => {
    const base = {
      ...createEmptyMatchForm("2026-01-01T09:00"),
      ownerMemberId: "member_eu",
      mapMasterId: "west",
      seasonMasterId: "current",
    };
    const setup = {
      gameTitleId: "gt_world",
      heldEventId: "held-99",
      matchNoInEvent: 5,
      playedAt: "2026-09-09T20:00",
    };
    expect(prefillFromDraftSummary(base, { status: "needs_review", ...setup })).toEqual({
      ...base,
      ...setup,
    });
  });
});
