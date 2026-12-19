// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import {
  toConfirmMatchRequest,
  toUpdateMatchRequest,
} from "@/features/matches/workspace/matchFormToRequest";
import { createEmptyMatchForm } from "@/features/matches/workspace/matchFormTypes";
import type { MatchFormValues } from "@/features/matches/workspace/matchFormTypes";

const baseIso = "2026-01-01T09:00";

function validForm(): MatchFormValues {
  return {
    ...createEmptyMatchForm(baseIso),
    gameTitleId: "gt_momotetsu_2",
    heldEventId: "held-1",
    mapMasterId: "map_east",
    seasonMasterId: "season_current",
    expectedVersion: "17",
  };
}

describe("toConfirmMatchRequest", () => {
  it("preserves new achievement identities and versions while omitting their display-only labels", () => {
    const values = validForm();
    values.matchDraftId = "ocr-draft-1";
    const entry = {
      achievementId: "achievement-1",
      memberId: "member_ponta" as const,
      expectedItemVersion: "4",
      expectedClaimVersion: "2",
    };
    values.achievements = [{ ...entry, achievementName: "確認画面の表示名" }];
    values.draftIds = { totalAssets: "draft-1", revenue: "", incidentLog: undefined };
    const result = toConfirmMatchRequest(values);
    expect(result.matchDraftId).toBe("ocr-draft-1");
    expect(result.achievements).toStrictEqual([entry]);
    expect(result.draftIds).toStrictEqual({ totalAssets: "draft-1" });
  });

  it("converts local time while omitting blank notes and draft identity from manual input", () => {
    const result = toConfirmMatchRequest({ ...validForm(), noteBody: "　 \n" });
    expect(result.playedAt).toBe(new Date(2026, 0, 1, 9, 0).toISOString());
    expect(result.draftIds).toEqual({});
    expect(result).not.toHaveProperty("matchDraftId");
    expect(result).not.toHaveProperty("noteBody");
    expect(result).not.toHaveProperty("expectedVersion");
  });

  it("serializes visible numeric edits and normalizes notes without leaking editor state", () => {
    const values = validForm();
    values.numericDrafts = {
      "players.0.totalAssetsManYen": "1500",
      "players.0.revenueManYen": "-300",
      "players.0.incidents.destination": "2",
    };
    values.noteBody = "1行目\r\n2行目\r3行目";

    const result = toConfirmMatchRequest(values);

    expect(result.players![0]!.totalAssetsManYen).toBe(1500);
    expect(result.players![0]!.revenueManYen).toBe(-300);
    expect(result.players![0]!.incidents.destination).toBe(2);
    expect(result.noteBody).toBe("1行目\n2行目\n3行目");
    expect(result).not.toHaveProperty("numericDrafts");
  });

  it.each([toConfirmMatchRequest, toUpdateMatchRequest])(
    "refuses to serialize unfinished numeric edits (%#)",
    (toRequest) => {
      const values = validForm();
      values.numericDrafts = { "players.0.revenueManYen": "-" };

      expect(() => toRequest(values)).toThrow(ZodError);
    },
  );
});

describe("toUpdateMatchRequest", () => {
  it("refuses to overwrite a result without the version that was read", () => {
    const values = validForm();
    delete values.expectedVersion;
    expect(() => toUpdateMatchRequest(values)).toThrow(/試合の版/u);
  });

  it("omits creation-only draft and note fields from a result update", () => {
    const values = validForm();
    values.matchDraftId = "match-draft-1";
    values.noteBody = "既存メモは専用の更新操作が所有する";

    const result = toUpdateMatchRequest(values);

    expect(result).toMatchObject({ heldEventId: "held-1", expectedVersion: "17" });
    expect(result).not.toHaveProperty("matchDraftId");
    expect(result).not.toHaveProperty("noteBody");
  });
});
