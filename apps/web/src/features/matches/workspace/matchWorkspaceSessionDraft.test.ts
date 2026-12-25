import { describe, expect, it } from "vitest";

import { createEmptyMatchForm } from "@/features/matches/workspace/matchFormTypes";
import {
  loadMatchWorkspaceSessionDraft,
  matchWorkspaceDraftFingerprint,
  matchWorkspaceSessionDraftKey,
  matchWorkspaceSessionDraftTtlMs,
  matchWorkspaceValuesFingerprint,
  parseMatchWorkspaceSessionDraft,
  recoverLegacyManualDraft,
  saveMatchWorkspaceSessionDraft,
} from "@/features/matches/workspace/matchWorkspaceSessionDraft";

const values = createEmptyMatchForm("2026-08-03T12:00:00.000Z");
const scope = {
  accountId: "account_ponta",
  mode: "review" as const,
  workspaceKey: "draft/1",
};

function makeDraft() {
  return {
    accountId: scope.accountId,
    acknowledgedCellIds: ["players.0.rank"],
    baselineFingerprint: matchWorkspaceValuesFingerprint(values, "review"),
    savedAt: new Date().toISOString(),
    values: structuredClone(values),
    version: 2 as const,
  };
}

describe("matchWorkspaceSessionDraft", () => {
  it("offers to restore manual input saved before OCR references were included", () => {
    const original = { ...values, matchDraftId: "manual" };
    const initial = { ...original, draftIds: { incidentLog: "incident" } };
    const stored = {
      ...makeDraft(),
      baselineFingerprint: matchWorkspaceValuesFingerprint(original, "create"),
      resumeAutomatically: true,
      values: { ...original, matchNoInEvent: 5, noteBody: "入力中" },
    };
    const updatedAt = stored.savedAt;
    expect(recoverLegacyManualDraft(stored, initial, updatedAt)).toMatchObject({
      resumeAutomatically: false,
      values: { ...stored.values, draftIds: initial.draftIds },
    });

    const changed = { ...initial, matchNoInEvent: 2 };
    const later = new Date(Date.parse(updatedAt) + 1).toISOString();
    expect(recoverLegacyManualDraft(stored, changed, updatedAt)).toBeNull();
    expect(recoverLegacyManualDraft(stored, initial, later)).toBeNull();
    expect(recoverLegacyManualDraft(stored, initial, undefined)).toBeNull();
    const other = { ...stored, values: { ...stored.values, matchDraftId: "other" } };
    expect(recoverLegacyManualDraft(other, initial, updatedAt)).toBeNull();
    const linked = { ...stored, values: { ...stored.values, draftIds: { revenue: "previous" } } };
    expect(recoverLegacyManualDraft(linked, initial, updatedAt)).toBeNull();
  });

  it("restores pending achievement selections with their concurrency versions and result baseline", () => {
    const editing = {
      ...values,
      expectedVersion: "12",
      initialResultFingerprint: "saved-result",
      achievements: [
        {
          achievementId: "achievement-1",
          achievementName: "手入力の実績",
          memberId: "member_ponta" as const,
          expectedItemVersion: "4",
          expectedClaimVersion: "2",
        },
      ],
    };
    const editScope = { ...scope, mode: "edit" as const };
    const draft = { ...makeDraft(), values: editing };
    expect(saveMatchWorkspaceSessionDraft(editScope, draft)).toBe(true);
    expect(loadMatchWorkspaceSessionDraft(editScope)?.values).toEqual(editing);
    expect(matchWorkspaceValuesFingerprint(editing, "edit")).not.toBe(
      matchWorkspaceValuesFingerprint({ ...editing, expectedVersion: "13" }, "edit"),
    );
  });

  it("rejects malformed JSON or a non-finite value in a current draft", () => {
    const draft = makeDraft();
    const now = Date.parse(draft.savedAt);
    expect(parseMatchWorkspaceSessionDraft(JSON.stringify(draft), scope.accountId, now)).toEqual(
      draft,
    );
    expect(parseMatchWorkspaceSessionDraft("not-json", scope.accountId, now)).toBeNull();
    draft.values.matchNoInEvent = Number.NaN;
    expect(parseMatchWorkspaceSessionDraft(JSON.stringify(draft), scope.accountId, now)).toBeNull();
  });

  it("restores older v2 drafts that predate achievements and notes", () => {
    const savedAt = "2026-08-03T12:00:00.000Z";
    const raw = JSON.stringify({
      ...makeDraft(),
      savedAt,
      values: {
        ...values,
        achievements: undefined,
        noteBody: undefined,
        numericDrafts: { "players.0.rank": "-" },
      },
    });
    expect(
      parseMatchWorkspaceSessionDraft(raw, scope.accountId, Date.parse(savedAt)),
    ).toMatchObject({
      acknowledgedCellIds: ["players.0.rank"],
      values: { achievements: [], noteBody: "", numericDrafts: { "players.0.rank": "-" } },
    });
  });

  it("isolates drafts by authenticated account even when workspace ids are equal", () => {
    const otherScope = { ...scope, accountId: "account_eu" };
    const draft = makeDraft();
    draft.values.players[0]!.totalAssetsManYen = 12_345;
    expect(saveMatchWorkspaceSessionDraft(scope, draft)).toBe(true);
    expect(loadMatchWorkspaceSessionDraft(scope)).toEqual(draft);
    expect(saveMatchWorkspaceSessionDraft(otherScope, draft)).toBe(false);
    expect(loadMatchWorkspaceSessionDraft(otherScope)).toBeNull();
    expect(loadMatchWorkspaceSessionDraft({ ...scope, workspaceKey: "draft/2" })).toBeNull();
    expect(loadMatchWorkspaceSessionDraft({ ...scope, mode: "create" })).toBeNull();

    window.sessionStorage.setItem(matchWorkspaceSessionDraftKey(otherScope), JSON.stringify(draft));
    expect(loadMatchWorkspaceSessionDraft(otherScope)).toBeNull();
    expect(window.sessionStorage.getItem(matchWorkspaceSessionDraftKey(otherScope))).toBeNull();
    expect(loadMatchWorkspaceSessionDraft(scope)).toEqual(draft);
  });

  it("rejects expired, invalid, and future timestamps even for automatic recovery", () => {
    const now = Date.now();
    const draft = makeDraft();
    const serialized = (savedAt: string) =>
      JSON.stringify({ ...draft, savedAt, resumeAutomatically: true });
    expect(
      parseMatchWorkspaceSessionDraft(
        serialized(new Date(now - matchWorkspaceSessionDraftTtlMs).toISOString()),
        scope.accountId,
        now,
      ),
    ).not.toBeNull();
    for (const savedAt of [
      new Date(now - matchWorkspaceSessionDraftTtlMs - 1).toISOString(),
      new Date(now + 1).toISOString(),
      "invalid-date",
    ]) {
      expect(parseMatchWorkspaceSessionDraft(serialized(savedAt), scope.accountId, now)).toBeNull();
    }
  });

  it("discards legacy v1 drafts without attempting to restore them", () => {
    const legacyKey = "momoresult.matchWorkspaceDraft.v1.review.draft%2F1";
    window.sessionStorage.setItem(
      legacyKey,
      JSON.stringify({
        acknowledgedCellIds: [],
        baselineFingerprint: "legacy",
        savedAt: "2026-08-03T12:34:00.000Z",
        values,
        version: 1,
      }),
    );

    expect(loadMatchWorkspaceSessionDraft(scope)).toBeNull();
    expect(window.sessionStorage.getItem(legacyKey)).toBeNull();
  });

  it("treats edits and review acknowledgements as dirty state", () => {
    const original = { acknowledgedCellIds: [], mode: "review" as const, values };
    const baseline = matchWorkspaceDraftFingerprint(original);
    const changedValue = matchWorkspaceDraftFingerprint({
      ...original,
      values: { ...values, matchNoInEvent: 2 },
    });
    const acknowledged = matchWorkspaceDraftFingerprint({
      ...original,
      acknowledgedCellIds: ["players.0.rank"],
    });
    expect(changedValue).not.toBe(baseline);
    expect(acknowledged).not.toBe(baseline);
  });

  it("keeps generated workspaces compatible across initial timestamps", () => {
    const laterValues = createEmptyMatchForm("2026-08-03T12:05:00.000Z");

    expect(matchWorkspaceValuesFingerprint(laterValues, "create")).toBe(
      matchWorkspaceValuesFingerprint(values, "create"),
    );
    expect(matchWorkspaceValuesFingerprint(laterValues, "review")).toBe(
      matchWorkspaceValuesFingerprint(values, "review"),
    );
    expect(
      matchWorkspaceValuesFingerprint({ ...laterValues, matchDraftId: "saved" }, "review"),
    ).not.toBe(matchWorkspaceValuesFingerprint({ ...values, matchDraftId: "saved" }, "review"));
    expect(matchWorkspaceValuesFingerprint(laterValues, "edit")).not.toBe(
      matchWorkspaceValuesFingerprint(values, "edit"),
    );
  });
});
