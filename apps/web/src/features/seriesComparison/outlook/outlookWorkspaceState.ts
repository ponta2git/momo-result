import { outlookComparisonKey } from "@/features/seriesComparison/model/seriesAnalysisSelection";
import {
  distributionFromCounts,
  distributionsEqual,
  incompatibleRanks,
} from "@/features/seriesComparison/outlook/calculation";
import type { RankDistribution } from "@/features/seriesComparison/outlook/calculation";
import type { SeriesAnalysisOutlookSummary } from "@/shared/api/seriesAnalysis";

export type OutlookRole = 0 | 1;
export const initialOutlookHorizon = 100;
type Period = NonNullable<SeriesAnalysisOutlookSummary["recent"]["period"]>;

/** Where a person's assumed distribution came from; values from results keep their artifact. */
export type OutlookSource =
  | { kind: "recent"; artifactId: string; matchCount: number; period?: Period | undefined }
  | { kind: "average" }
  | { kind: "example"; artifactId: string; period: Period };

export type OutlookEntry = {
  distribution: RankDistribution;
  source: OutlookSource;
  meanDraft?: string | undefined;
  error?: string | undefined;
};
type SavedPair = readonly [OutlookEntry, OutlookEntry];

/** Shown once a newer artifact is adopted, until it is dismissed or the comparison changes. */
export type OutlookNotice = "followed-recent" | "kept-assumptions";
/** An application that was refused because the displayed condition no longer holds. */
export type OutlookRejection = "goal" | "example";

/**
 * The temporary assumptions of one comparison: two distributions with their drafts, one
 * continuous operation, and the goal. Everything else on the screen is derived.
 */
export type OutlookWorkspaceState = {
  key: string;
  scopeKey: string;
  artifactId: string;
  entries: [OutlookEntry, OutlookEntry];
  gesture?: { role: OutlookRole; before: SavedPair } | undefined;
  goalHorizon: number;
  goalHorizonText: string;
  notice?: OutlookNotice | undefined;
  rejection?: OutlookRejection | undefined;
};

export const otherRole = (role: OutlookRole): OutlookRole => (role === 0 ? 1 : 0);

/** A refused reset belongs to one comparison. A draft's validation belongs to its text. */
function clearResetError(entry: OutlookEntry): OutlookEntry {
  return entry.meanDraft === undefined && entry.error !== undefined
    ? { ...entry, error: undefined }
    : entry;
}

export function outlookPlayer<T extends { memberId: string }>(
  players: readonly T[],
  memberId: string,
): T {
  const player = players.find((value) => value.memberId === memberId);
  if (!player) throw new Error("The outlook resource is missing a selected player.");
  return player;
}

/** A person's recent results in the given artifact, as an exact distribution with its source. */
export function recentOutlookEntry(
  response: SeriesAnalysisOutlookSummary,
  memberId: string,
): Pick<OutlookEntry, "distribution" | "source"> {
  return {
    distribution: distributionFromCounts(
      outlookPlayer(response.recent.players, memberId).rankCounts,
    ),
    source: {
      kind: "recent",
      artifactId: response.artifact.artifactId,
      matchCount: response.recent.matchCount,
      period: response.recent.period ?? undefined,
    },
  };
}

/** Adoption happens atomically with the summary; editing never changes historical facts. */
export function adoptOutlookSummary(
  current: OutlookWorkspaceState | undefined,
  response: SeriesAnalysisOutlookSummary,
  scopeKey: string,
  memberIds: [string, string],
): OutlookWorkspaceState | undefined {
  if (
    response.players.length === 0 ||
    memberIds.some((id) => !response.recent.players.some((player) => player.memberId === id))
  )
    return undefined;
  const key = outlookComparisonKey(scopeKey, memberIds);
  const artifactId = response.artifact.artifactId;
  if (current?.key === key && current.artifactId === artifactId) return current;
  const recent: [OutlookEntry, OutlookEntry] = [
    recentOutlookEntry(response, memberIds[0]),
    recentOutlookEntry(response, memberIds[1]),
  ];
  if (!current || current.key !== key)
    return {
      key,
      scopeKey,
      artifactId,
      entries: recent,
      goalHorizon: initialOutlookHorizon,
      goalHorizonText: String(initialOutlookHorizon),
    };
  // Only values that still are this comparison's current recent results follow the update.
  const followRecent = current.entries.every(
    (entry) => entry.source.kind === "recent" && entry.source.artifactId === current.artifactId,
  );
  return {
    ...current,
    artifactId,
    gesture: undefined,
    rejection: undefined,
    entries: followRecent
      ? [
          { ...recent[0], meanDraft: current.entries[0].meanDraft },
          { ...recent[1], meanDraft: current.entries[1].meanDraft },
        ]
      : [clearResetError(current.entries[0]), clearResetError(current.entries[1])],
    notice: followRecent ? "followed-recent" : "kept-assumptions",
  };
}

export function updateOutlookEntry(
  state: OutlookWorkspaceState,
  role: OutlookRole,
  patch: Partial<OutlookEntry>,
): OutlookWorkspaceState {
  const entries: [OutlookEntry, OutlookEntry] = [state.entries[0], state.entries[1]];
  entries[role] = { ...entries[role], ...patch };
  return { ...state, entries };
}

/**
 * Sets one person's distribution if it can share games with the other person's distribution.
 * An incompatible value is refused with the ranks that overflow; neither person changes.
 */
export function applyOutlookDistribution(
  state: OutlookWorkspaceState,
  role: OutlookRole,
  distribution: RankDistribution,
  source: OutlookSource,
): OutlookWorkspaceState {
  const opponent = otherRole(role);
  const other = state.entries[opponent];
  const conflicts = incompatibleRanks(distribution, other.distribution);
  if (conflicts.length > 0) {
    const ranks = conflicts.map((rank) => `${rank}位`).join("・");
    return updateOutlookEntry(state, role, {
      error: `${ranks}は、相手と合わせると20戦あたり20回を超えます。相手の平均を変えてから試してください。`,
    });
  }
  // Equal counts can represent a newer artifact or period. Keep the selected source with them.
  const entries: [OutlookEntry, OutlookEntry] = [...state.entries];
  entries[role] = { distribution, source, meanDraft: undefined, error: undefined };
  if (!distributionsEqual(state.entries[role].distribution, distribution))
    entries[opponent] = clearResetError(other);
  return { ...state, entries, rejection: undefined };
}

export function beginOutlookGesture(
  state: OutlookWorkspaceState,
  role: OutlookRole,
): OutlookWorkspaceState {
  return state.gesture ? state : { ...state, gesture: { role, before: state.entries } };
}

/** Ends one drag or key hold; cancelling, or ending where it began, restores the exact start. */
export function finishOutlookGesture(
  state: OutlookWorkspaceState,
  cancel = false,
): OutlookWorkspaceState {
  if (!state.gesture) return state;
  const { before, role } = state.gesture;
  const active = state.entries[role];
  const unchanged = distributionsEqual(active.distribution, before[role].distribution);
  if (!cancel && (!unchanged || active.error !== undefined))
    return { ...state, gesture: undefined };
  const entries: [OutlookEntry, OutlookEntry] = [...before];
  const opponent = otherRole(role);
  const { meanDraft, error } = state.entries[opponent];
  // Preserve independent typing in the other field during a drag.
  if (meanDraft !== before[opponent].meanDraft)
    entries[opponent] = { ...before[opponent], meanDraft, error };
  return { ...state, gesture: undefined, entries };
}

/** Invalid typed values keep their draft. A refused reset leaves no pending input. */
export function outlookHasPendingInput(state: OutlookWorkspaceState, role?: OutlookRole): boolean {
  return role === undefined
    ? state.entries.some((entry) => entry.meanDraft !== undefined)
    : state.entries[role].meanDraft !== undefined;
}
