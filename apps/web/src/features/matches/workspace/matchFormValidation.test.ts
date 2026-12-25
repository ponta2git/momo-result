// @vitest-environment node
import { describe, expect, it } from "vitest";

import { createEmptyMatchForm } from "@/features/matches/workspace/matchFormTypes";
import type { MatchFormValues } from "@/features/matches/workspace/matchFormTypes";
import { validateMatchForm } from "@/features/matches/workspace/matchFormValidation";

function validForm(): MatchFormValues {
  return {
    ...createEmptyMatchForm("2026-01-01T09:00"),
    gameTitleId: "gt_momotetsu_2",
    heldEventId: "held-1",
    mapMasterId: "map_east",
    seasonMasterId: "season_current",
  };
}

describe("validateMatchForm", () => {
  it.each([
    ["rank", "順位は1〜4を重複なく入力してください"],
    ["playOrder", "プレー順は1〜4を重複なく入力してください"],
    ["memberId", "4人全員を重複なく選択してください"],
  ] as const)("rejects duplicate %s across players", (field, message) => {
    const values = validForm();
    values.players[1] = { ...values.players[1]!, [field]: values.players[0]![field] };
    expect(validateMatchForm(values)).toMatchObject({
      success: false,
      firstMessage: message,
      firstPath: "players",
    });
  });

  it("identifies the out-of-range rank at the affected player", () => {
    const values = validForm();
    values.players[2]!.rank = 5;
    expect(validateMatchForm(values)).toMatchObject({
      success: false,
      firstPath: "players.2.rank",
    });
  });

  it("identifies all missing setup fields and focuses the first one", () => {
    const values = createEmptyMatchForm("");
    const result = validateMatchForm(values);
    expect(result).toMatchObject({
      success: false,
      firstPath: "heldEventId",
      firstMessage: "開催を選択してください",
    });
    expect(result.pathSet).toEqual(
      new Set(["heldEventId", "gameTitleId", "mapMasterId", "seasonMasterId", "playedAt"]),
    );
  });

  it.each([
    { field: "matchNoInEvent", value: 0, message: "試合番号は1以上です" },
    { field: "playedAt", value: "not-a-date", message: "対戦日時を正しく入力してください" },
  ])("points to the invalid $field for correction", ({ field, value, message }) => {
    expect(validateMatchForm({ ...validForm(), [field]: value })).toMatchObject({
      success: false,
      firstPath: field,
      firstMessage: message,
    });
  });

  it("rejects fractional amounts for both assets and revenue", () => {
    const values = validForm();
    values.players[0]!.totalAssetsManYen = 1.5;
    values.players[0]!.revenueManYen = 2.5;
    expect(validateMatchForm(values).pathSet).toEqual(
      new Set(["players.0.totalAssetsManYen", "players.0.revenueManYen"]),
    );
  });

  it.each([
    { path: "players.1.revenueManYen", input: "-", message: "数値を入力してください" },
    { path: "players.2.incidents.destination", input: "-1" },
    // An empty input names the player and value it is missing among the four players' values.
    { path: "players.0.rank", input: "", message: "ぽんたの順位を入力してください" },
    {
      path: "players.3.incidents.cardShop",
      input: "",
      message: "いーゆーのカード売り場を入力してください",
    },
  ])(
    "validates the visible $path draft instead of its previous valid number",
    ({ path, input, message }) => {
      const values = validForm();
      values.numericDrafts = { [path]: input };

      const result = validateMatchForm(values);

      expect(result.success).toBe(false);
      expect(result.pathSet).toEqual(new Set([path]));
      expect(result.firstPath).toBe(path);
      if (message) expect(result.firstMessage).toBe(message);
    },
  );

  it("counts note characters after newline normalization without splitting emoji", () => {
    const values = validForm();
    values.noteBody = `${"🍑".repeat(148)}\r\n終`;
    expect(validateMatchForm(values)).toEqual({ success: true, messages: [], pathSet: new Set() });

    values.noteBody += "。";
    const result = validateMatchForm(values);
    expect(result.success).toBe(false);
    expect(result.firstPath).toBe("noteBody");
    expect(result.firstMessage).toBe("試合メモは150字以内で入力してください");
  });
});
