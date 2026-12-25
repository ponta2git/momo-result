// @vitest-environment node
import { describe, expect, it } from "vitest";

import type {
  OcrDraftPayload,
  OcrPlayerEntry,
  OcrWarning,
} from "@/features/matches/workspace/review/ocrDraftPayload";
import { mergeDrafts } from "@/features/matches/workspace/review/reviewViewModel";
import { createSampleDraft } from "@/features/matches/workspace/review/sampleDrafts";
import { buildMemberAliasDirectory } from "@/shared/domain/memberDirectory";
import type { SlotKind } from "@/shared/domain/ocr";

const field = <T>(value: T) => ({
  value,
  raw_text: value === null ? null : String(value),
  confidence: 0.96,
  warnings: [],
});

function player(overrides: Partial<OcrPlayerEntry> = {}): OcrPlayerEntry {
  return {
    raw_player_name: field("NO11社長"),
    member_id: null,
    play_order: field(2),
    rank: field(1),
    total_assets_man_yen: field(1200),
    revenue_man_yen: field(300),
    incidents: { 目的地: field(2), プラス駅: field(3) },
    ...overrides,
  };
}

function draft(kind: SlotKind, players = [player()], warningsJson: OcrWarning[] = []) {
  const payloadJson: OcrDraftPayload = {
    requested_screen_type: kind,
    detected_screen_type: kind,
    profile_id: null,
    players,
    category_payload: {},
    warnings: [],
    raw_snippets: null,
  };
  return { ...createSampleDraft(kind), payloadJson, warningsJson };
}

describe("mergeDrafts", () => {
  it("preserves workspace member, playOrder, and rank fallbacks when OCR drafts are absent", () => {
    expect(mergeDrafts({}).players).toMatchObject([
      { memberId: "member_ponta", playOrder: 1, rank: 1 },
      { memberId: "member_akane_mami", playOrder: 2, rank: 2 },
      { memberId: "member_otaka", playOrder: 3, rank: 3 },
      { memberId: "member_eu", playOrder: 4, rank: 4 },
    ]);
  });

  it("keeps field warnings on the right player after sorting and leaves unknown warnings global", () => {
    const { players, warnings } = mergeDrafts({
      total_assets: draft(
        "total_assets",
        [
          player(),
          player({
            raw_player_name: field("ぽんた"),
            member_id: "member_ponta",
            play_order: field(1),
            rank: field(2),
            total_assets_man_yen: field(5000),
          }),
        ],
        [
          {
            code: "LOW_CONFIDENCE",
            field_path: "players[0].total_assets_man_yen",
            message: "Low confidence in total assets row 1.",
            severity: "warning",
          },
          {
            code: "FUTURE_WARNING",
            field_path: null,
            message: "Unknown warning",
            severity: "warning",
          },
        ],
      ),
      incident_log: draft(
        "incident_log",
        [player()],
        [
          {
            code: "SUSPICIOUS_INCIDENT_COUNT",
            field_path: "players[0].incidents['目的地']",
            message: "Destination count is suspicious.",
            severity: "warning",
          },
        ],
      ),
      revenue: draft("revenue"),
    });

    expect(players[0]?.memberId).toBe("member_ponta");
    expect(players[1]).toMatchObject({
      memberId: "member_akane_mami",
      playOrder: 2,
      rank: 1,
      totalAssetsManYen: 1200,
      revenueManYen: 300,
      incidents: { 目的地: 2 },
      evidence: {
        totalAssets: {
          warnings: [{ code: "LOW_CONFIDENCE", field_path: "players[0].total_assets_man_yen" }],
        },
        incidents: { 目的地: { warnings: [{ code: "SUSPICIOUS_INCIDENT_COUNT" }] } },
      },
    });
    expect(warnings).toEqual(["Unknown warning"]);
  });

  it("keeps the first revenue row and warns when two readings resolve to one player", () => {
    const merged = mergeDrafts({
      total_assets: draft("total_assets"),
      revenue: draft("revenue", [
        player(),
        player({ member_id: "member_akane_mami", revenue_man_yen: field(999) }),
      ]),
    });

    expect(merged.players[0]?.revenueManYen).toBe(300);
    expect(merged.warnings).toContain(
      "収益の読み取り結果で member_akane_mami に解決される行が複数あります。最初の行を採用しました。",
    );
  });

  it("resolves a managed alias before padding a partial reading to four distinct players", () => {
    const merged = mergeDrafts(
      { total_assets: draft("total_assets", [player({ raw_player_name: field("青チーム社長") })]) },
      buildMemberAliasDirectory([{ memberId: "member_eu", alias: "青チーム" }]),
    );
    expect(merged.players.map((entry) => entry.memberId)).toEqual([
      "member_eu",
      "member_ponta",
      "member_akane_mami",
      "member_otaka",
    ]);
  });

  it("resolves names and missing play orders without giving two players the same incident column", () => {
    // The second row must not claim column 2, which the last player already owns.
    const assets = [
      ["いーゆー社長", 4, 105470],
      ["ぽんた社長", null, 91870],
      ["NO11社長", null, 68820],
      ["オータカ社長", 2, 33560],
    ] as const;
    const merged = mergeDrafts({
      total_assets: draft(
        "total_assets",
        assets.map(([name, order, total], index) =>
          player({
            raw_player_name: field(name),
            play_order: field(order),
            rank: field(index + 1),
            total_assets_man_yen: field(total),
            revenue_man_yen: field(null),
            incidents: {},
          }),
        ),
      ),
      // Neither position in the response nor a name identifies an incident column.
      incident_log: draft(
        "incident_log",
        [3, 1, 4, 2].map((order) =>
          player({
            raw_player_name: field(null),
            play_order: field(order),
            rank: field(null),
            total_assets_man_yen: field(null),
            revenue_man_yen: field(null),
            incidents: { 目的地: field(order * 11) },
          }),
        ),
      ),
    });

    expect(merged.players).toMatchObject([
      { memberId: "member_eu", rank: 1, playOrder: 4, incidents: { 目的地: 44 } },
      { memberId: "member_ponta", rank: 2, playOrder: 1, incidents: { 目的地: 11 } },
      { memberId: "member_akane_mami", rank: 3, playOrder: 3, incidents: { 目的地: 33 } },
      { memberId: "member_otaka", rank: 4, playOrder: 2, incidents: { 目的地: 22 } },
    ]);
  });
});
