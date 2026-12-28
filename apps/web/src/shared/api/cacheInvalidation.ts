import type { QueryClient } from "@tanstack/react-query";

import { achievementKeys } from "@/shared/api/achievementQueryOptions";
import { matchDetailCacheFilter } from "@/shared/api/detailCache";
import {
  heldEventKeys,
  matchKeys,
  ocrDraftKeys,
  seriesAnalysisKeys,
  seriesPlayerRadarKeys,
} from "@/shared/api/queryKeys";

async function invalidateMatchCollections(
  queryClient: QueryClient,
  draftRefetch: "active" | "none" = "active",
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: matchKeys.collections() }),
    queryClient.invalidateQueries({ queryKey: matchKeys.draft.all(), refetchType: draftRefetch }),
    queryClient.invalidateQueries({ queryKey: ocrDraftKeys.all() }),
  ]);
}

async function invalidateAnalysisState(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: seriesAnalysisKeys.options() }),
    queryClient.invalidateQueries({ queryKey: seriesAnalysisKeys.statusRoot() }),
    queryClient.invalidateQueries({ queryKey: seriesAnalysisKeys.adminRoot() }),
    queryClient.invalidateQueries({ queryKey: seriesPlayerRadarKeys.all() }),
    queryClient.invalidateQueries({ queryKey: seriesPlayerRadarKeys.scopeStatusRoot() }),
    queryClient.invalidateQueries({ queryKey: achievementKeys.all() }),
  ]);
}

export async function invalidateAfterMatchConfirmed(
  queryClient: QueryClient,
  draftRefetch: "active" | "none" = "active",
): Promise<void> {
  await Promise.all([
    invalidateMatchCollections(queryClient, draftRefetch),
    invalidateAnalysisState(queryClient),
    queryClient.invalidateQueries({
      queryKey: matchKeys.detailRoot(),
      predicate: ({ queryKey }) => queryKey.at(-1) === "read-result",
    }),
    queryClient.invalidateQueries({ queryKey: heldEventKeys.all() }),
  ]);
}

export async function invalidateAfterMatchDeleted(
  queryClient: QueryClient,
  matchId?: string,
): Promise<void> {
  if (matchId) await queryClient.cancelQueries(matchDetailCacheFilter(matchId));
  await Promise.all([
    invalidateMatchCollections(queryClient),
    invalidateAnalysisState(queryClient),
    resetRevisionDependentAnalysis(queryClient, matchId),
    queryClient.invalidateQueries({
      queryKey: matchKeys.detailRoot(),
      predicate: (query) =>
        query.queryKey.at(-1) === "read-result" &&
        (matchId === undefined || !matchDetailCacheFilter(matchId).predicate(query)),
    }),
    queryClient.invalidateQueries({ queryKey: heldEventKeys.all() }),
  ]);
}

export function evictDeletedMatchDetail(queryClient: QueryClient, matchId: string): void {
  queryClient.removeQueries(matchDetailCacheFilter(matchId));
}

export async function invalidateAfterDraftCancelled(
  queryClient: QueryClient,
  draftRefetch: "active" | "none" = "active",
): Promise<void> {
  await Promise.all([
    invalidateMatchCollections(queryClient, draftRefetch),
    queryClient.invalidateQueries({ queryKey: heldEventKeys.all() }),
  ]);
}

export async function invalidateAfterOcrSubmissionStarted(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    invalidateMatchCollections(queryClient),
    queryClient.invalidateQueries({ queryKey: heldEventKeys.all() }),
  ]);
}

export async function invalidateAfterMatchUpdated(
  queryClient: QueryClient,
  matchId: string,
  detailRefetch: "active" | "none" = "active",
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: matchKeys.detailRoot(),
      refetchType: detailRefetch,
      predicate: ({ queryKey }) => queryKey.at(-1) === "read-result",
    }),
    queryClient.invalidateQueries({ queryKey: matchKeys.collections() }),
    queryClient.invalidateQueries({ queryKey: heldEventKeys.all() }),
    invalidateAnalysisState(queryClient),
    resetRevisionDependentAnalysis(queryClient, matchId),
  ]);
}

export async function invalidateAfterMatchNoteReplaced(
  queryClient: QueryClient,
  matchId: string,
): Promise<void> {
  await Promise.all([
    // The editor owns the fresh detail read and its separate post-save failure state.
    queryClient.invalidateQueries({
      ...matchDetailCacheFilter(matchId),
      refetchType: "none",
    }),
    queryClient.invalidateQueries({ queryKey: matchKeys.collections() }),
    queryClient.invalidateQueries({ queryKey: heldEventKeys.detailRoot() }),
    // Evidence notes are live display metadata even while the calculation artifact is unchanged.
    queryClient.invalidateQueries({
      queryKey: seriesAnalysisKeys.drilldown({ metricId: "expectedRankGap.evidence" }),
    }),
  ]);
}

async function resetRevisionDependentAnalysis(
  queryClient: QueryClient,
  matchId: string | undefined,
): Promise<void> {
  // Live inclusion and exclusion depend on the individual match.
  const context = queryClient.resetQueries({
    queryKey: seriesAnalysisKeys.matchContextRoot(),
    predicate: ({ queryKey }) => {
      const params = queryKey.at(-1);
      return (
        matchId === undefined ||
        (typeof params === "object" &&
          params !== null &&
          "matchId" in params &&
          params.matchId === matchId)
      );
    },
  });
  // A previous reading depends on every match, including uncited ones.
  await Promise.all([
    context,
    queryClient.resetQueries({ queryKey: seriesAnalysisKeys.reviewRoot() }),
  ]);
}
