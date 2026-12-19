// @vitest-environment node
import { describe, expect, it } from "vitest";

import { draftToMatchForm } from "@/features/matches/workspace/draftToMatchForm";
import { toConfirmMatchRequest } from "@/features/matches/workspace/matchFormToRequest";
import { validateMatchForm } from "@/features/matches/workspace/matchFormValidation";
import { parseOcrDraftPayload } from "@/features/matches/workspace/review/ocrDraftPayload";
import {
  createSampleDraft,
  createSampleDraftMap,
} from "@/features/matches/workspace/review/sampleDrafts";

const nowIso = "2026-01-01T09:00";
const setup = {
  gameTitleId: "gt_world",
  heldEventId: "held-99",
  mapMasterId: "map_west",
  seasonMasterId: "season_2",
  ownerMemberId: "member_eu",
  matchNoInEvent: 3,
  playedAt: "2026-03-01T20:00:00.000Z",
};

describe("draftToMatchForm", () => {
  it("asks for manual entry for all missing OCR sources without attaching a draft", () => {
    const { values, initialData } = draftToMatchForm({ draftByKind: {}, nowIso });
    expect(values).toMatchObject({
      gameTitleId: "",
      heldEventId: "",
      mapMasterId: "",
      seasonMasterId: "",
      matchNoInEvent: 1,
      playedAt: nowIso,
    });
    expect(values.draftIds).toEqual({});
    expect(values).not.toHaveProperty("matchDraftId");
    expect(initialData.warnings).toEqual([
      expect.stringContaining("総資産"),
      expect.stringContaining("収益"),
      expect.stringContaining("事件簿"),
    ]);
  });

  it("carries the recording context, draft identity and all six incident readings into confirmation", () => {
    const { values, initialData } = draftToMatchForm({
      draftByKind: createSampleDraftMap(),
      draftSummary: { status: "needs_review", ...setup },
      matchDraftId: "draft-match-1",
      nowIso,
    });
    const request = toConfirmMatchRequest(values);
    expect(request).toMatchObject({
      ...setup,
      matchDraftId: "draft-match-1",
      draftIds: {
        totalAssets: "sample-total_assets",
        revenue: "sample-revenue",
        incidentLog: "sample-incident_log",
      },
    });
    expect(
      request.players?.find((player) => player.memberId === "member_ponta")?.incidents,
    ).toEqual({
      destination: 2,
      plusStation: 8,
      minusStation: 4,
      cardStation: 6,
      cardShop: 1,
      suriNoGinji: 0,
    });
    expect(initialData.warnings).toContain("いーゆーの収益が低信頼度");
  });

  it("requires missing numbers after sorting while accepting a genuinely read zero", () => {
    const totalAssets = createSampleDraft("total_assets");
    const payload = parseOcrDraftPayload(totalAssets.payloadJson);
    payload.players[0]!.total_assets_man_yen.value = null;
    payload.players[3]!.total_assets_man_yen.value = 0;
    const { values } = draftToMatchForm({
      draftByKind: {
        total_assets: { ...totalAssets, payloadJson: payload },
        revenue: createSampleDraft("revenue"),
      },
      draftSummary: { status: "needs_review", ...setup },
      nowIso,
    });

    expect(values.draftIds).toStrictEqual({
      totalAssets: "sample-total_assets",
      revenue: "sample-revenue",
    });
    const missing = values.players.findIndex((player) => player.memberId === "member_ponta");
    const unread = [
      `players.${missing}.totalAssetsManYen`,
      ...[0, 1, 2, 3].flatMap((row) =>
        [
          "destination",
          "plusStation",
          "minusStation",
          "cardStation",
          "cardShop",
          "suriNoGinji",
        ].map((key) => `players.${row}.incidents.${key}`),
      ),
    ];
    expect(values.numericDrafts).toEqual(Object.fromEntries(unread.map((path) => [path, ""])));
    expect(validateMatchForm(values).pathSet).toEqual(new Set(unread));
  });
});
