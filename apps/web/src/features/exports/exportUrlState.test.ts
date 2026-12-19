// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  buildExportSearchParams,
  parseExportSearchParams,
  selectedIdForScope,
} from "./exportUrlState";

describe("exportUrlState", () => {
  it("trims scope ids from deep links", () => {
    const state = parseExportSearchParams(new URLSearchParams("heldEventId=%20held-1%20"));

    expect(state.scope).toBe("heldEvent");
    expect(selectedIdForScope(state, "heldEvent")).toBe("held-1");
  });

  it("reports multiple scope ids without dropping them", () => {
    const state = parseExportSearchParams(
      new URLSearchParams("seasonMasterId=season-1&matchId=match-1"),
    );

    expect(state.scope).toBe("match");
    expect(state.seasonMasterId).toBe("season-1");
    expect(state.matchId).toBe("match-1");
    expect(state.errors).toContain("出力範囲は1つだけ指定してください。");
  });

  it("serializes only the selected scope id", () => {
    const params = buildExportSearchParams({
      format: "csv",
      scope: "heldEvent",
      selectedId: "held-1",
    });

    expect(Object.fromEntries(params)).toEqual({ format: "csv", heldEventId: "held-1" });
  });
});
