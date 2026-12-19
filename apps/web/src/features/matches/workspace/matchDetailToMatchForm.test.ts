// @vitest-environment node
import { describe, expect, it } from "vitest";

import { matchDetailToMatchForm } from "@/features/matches/workspace/matchDetailToMatchForm";
import { toUpdateMatchRequest } from "@/features/matches/workspace/matchFormToRequest";
import {
  makeFourPlayerResults,
  makeIncidents,
  makeMatchDetail,
  zeroIncidents,
} from "@/test/factories";

describe("matchDetailToMatchForm", () => {
  it("keeps the saved result, version and OCR references with the correct players in play order", () => {
    const players = makeFourPlayerResults([
      {
        memberId: "member_eu",
        rank: 4,
        totalAssetsManYen: -1234,
        revenueManYen: 567,
        incidents: makeIncidents({
          destination: 1,
          plusStation: 2,
          minusStation: 3,
          cardStation: 4,
          cardShop: 5,
          suriNoGinji: 6,
        }),
      },
      { memberId: "member_akane_mami", rank: 3 },
      { memberId: "member_otaka", rank: 1 },
      { memberId: "member_ponta", rank: 2 },
    ]);
    const detail = makeMatchDetail({
      version: "17",
      matchNoInEvent: 2,
      ownerMemberId: "member_eu",
      playedAt: "2026-04-04T12:40:00.000Z",
      players: [players[2]!, players[0]!, players[3]!, players[1]!],
      totalAssetsDraftId: "draft-ta",
      revenueDraftId: "draft-rev",
      incidentLogDraftId: "draft-incident",
    });

    const values = matchDetailToMatchForm(detail);
    expect(values.players).toEqual(players);
    expect(toUpdateMatchRequest(values)).toMatchObject({
      expectedVersion: "17",
      gameTitleId: detail.gameTitleId,
      heldEventId: detail.heldEventId,
      mapMasterId: detail.mapMasterId,
      matchNoInEvent: 2,
      ownerMemberId: "member_eu",
      seasonMasterId: detail.seasonMasterId,
      playedAt: detail.playedAt,
      draftIds: { totalAssets: "draft-ta", revenue: "draft-rev", incidentLog: "draft-incident" },
      players,
    });
  });

  it("fills absent player slots and keeps only the OCR reference present in the saved match", () => {
    const players = makeFourPlayerResults().slice(0, 2);
    const values = matchDetailToMatchForm(
      makeMatchDetail({ players, totalAssetsDraftId: "draft-ta" }),
    );
    expect(values.draftIds).toStrictEqual({ totalAssets: "draft-ta" });
    expect(values.players).toEqual([
      ...players,
      {
        memberId: "member_otaka",
        playOrder: 3,
        rank: 3,
        totalAssetsManYen: 0,
        revenueManYen: 0,
        incidents: zeroIncidents(),
      },
      {
        memberId: "member_eu",
        playOrder: 4,
        rank: 4,
        totalAssetsManYen: 0,
        revenueManYen: 0,
        incidents: zeroIncidents(),
      },
    ]);
  });
});
