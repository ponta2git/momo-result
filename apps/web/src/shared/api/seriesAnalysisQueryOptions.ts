import { keepPreviousData, queryOptions } from "@tanstack/react-query";

import { normalizeUnknownApiError } from "@/shared/api/problemDetails";
import { seriesAnalysisKeys } from "@/shared/api/queryKeys";
import {
  getSeriesAnalysisAdminOverview,
  getSeriesAnalysisAggregate,
  getSeriesAnalysisDrilldown,
  getSeriesAnalysisOptions,
  getSeriesAnalysisOutlookSummary,
  getSeriesAnalysisOutlookWindow,
  getSeriesAnalysisOutlookExamples,
  getSeriesAnalysisReview,
  getSeriesAnalysisStatus,
} from "@/shared/api/seriesAnalysis";
import type {
  SeriesAnalysisDrilldownQuery,
  SeriesAnalysisMatchContextQuery,
  SeriesAnalysisQuery,
  SeriesAnalysisReviewQuery,
  SeriesAnalysisOutlookSummaryQuery,
  SeriesAnalysisOutlookWindowQuery,
  SeriesAnalysisOutlookExamplesQuery,
} from "@/shared/api/seriesAnalysis";
import { loadSeriesAnalysisMatchContext } from "@/shared/api/seriesAnalysisMatchContextState";

// Cache the immutable calculation payloads until explicit refresh or display-metadata invalidation.
const immutableArtifactStaleTime = Number.POSITIVE_INFINITY;

export function seriesAnalysisOutlookSummaryQueryOptions(
  query: SeriesAnalysisOutlookSummaryQuery | undefined,
  enabled = true,
) {
  return queryOptions({
    queryKey: seriesAnalysisKeys.outlookSummary(query),
    queryFn: ({ signal }) => {
      if (!query) throw new Error("series analysis outlook summary query is not ready");
      return getSeriesAnalysisOutlookSummary(query, { signal });
    },
    enabled: enabled && query !== undefined,
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: immutableArtifactStaleTime,
  });
}

export function seriesAnalysisOutlookWindowQueryOptions(
  query: SeriesAnalysisOutlookWindowQuery | undefined,
  enabled = true,
) {
  return queryOptions({
    queryKey: seriesAnalysisKeys.outlookWindow(query),
    queryFn: ({ signal }) => {
      if (!query) throw new Error("series analysis outlook window query is not ready");
      return getSeriesAnalysisOutlookWindow(query, { signal });
    },
    enabled: enabled && query !== undefined,
    retry: false,
    staleTime: immutableArtifactStaleTime,
  });
}

export function seriesAnalysisOutlookExamplesQueryOptions(
  query: SeriesAnalysisOutlookExamplesQuery | undefined,
  enabled = true,
) {
  return queryOptions({
    queryKey: seriesAnalysisKeys.outlookExamples(query),
    queryFn: ({ signal }) => {
      if (!query) throw new Error("series analysis outlook examples query is not ready");
      return getSeriesAnalysisOutlookExamples(query, { signal });
    },
    enabled: enabled && query !== undefined,
    retry: false,
    staleTime: immutableArtifactStaleTime,
  });
}

export function seriesAnalysisOptionsQueryOptions() {
  return queryOptions({
    queryKey: seriesAnalysisKeys.options(),
    queryFn: ({ signal }) => getSeriesAnalysisOptions({ signal }),
  });
}

export function seriesAnalysisStatusQueryOptions(gameTitleId: string | undefined) {
  return queryOptions({
    queryKey: seriesAnalysisKeys.status(gameTitleId),
    queryFn: ({ signal }) => {
      if (!gameTitleId) throw new Error("series analysis status query is not ready");
      return getSeriesAnalysisStatus(gameTitleId, { signal });
    },
    enabled: Boolean(gameTitleId),
  });
}

export function seriesAnalysisAggregateQueryOptions(query: SeriesAnalysisQuery | undefined) {
  return queryOptions({
    queryKey: seriesAnalysisKeys.aggregate(query),
    queryFn: ({ signal }) => {
      if (!query) throw new Error("series analysis aggregate query is not ready");
      return getSeriesAnalysisAggregate(query, { signal });
    },
    enabled: query !== undefined,
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: immutableArtifactStaleTime,
  });
}

/** An authorization failure or expired publication invalidates previously displayed data. */
export function analysisWithdrawal(error: unknown) {
  if (!error) return undefined;
  const problem = normalizeUnknownApiError(error);
  return problem.status === 401 || problem.status === 403 || problem.status === 410
    ? problem
    : undefined;
}

export function seriesAnalysisReviewQueryOptions(
  query: SeriesAnalysisReviewQuery | undefined,
  enabled = true,
) {
  return queryOptions({
    queryKey: seriesAnalysisKeys.review(query),
    queryFn: async ({ signal }) => {
      if (!query) throw new Error("series analysis review query is not ready");
      try {
        return await getSeriesAnalysisReview(query, { signal });
      } catch (error) {
        // A later transport failure must not restore withdrawn match examples.
        const problem = analysisWithdrawal(error);
        if (problem) return { unavailable: problem };
        throw error;
      }
    },
    enabled: enabled && query !== undefined,
    retry: false,
    // A return from a match must verify the reading again before restoring its open dialog.
    // Only the active view owns the mutable publication. Its calculation stays cached.
    gcTime: 0,
    staleTime: 0,
  });
}

export function seriesAnalysisDrilldownQueryOptions(
  query: SeriesAnalysisDrilldownQuery | undefined,
  enabled = true,
) {
  return queryOptions({
    queryKey: seriesAnalysisKeys.drilldown(query),
    queryFn: ({ signal }) => {
      if (!query) throw new Error("series analysis drilldown query is not ready");
      return getSeriesAnalysisDrilldown(query, { signal });
    },
    enabled: enabled && query !== undefined,
    retry: false,
    staleTime: immutableArtifactStaleTime,
  });
}

export function seriesAnalysisMatchContextQueryOptions(
  query: SeriesAnalysisMatchContextQuery | undefined,
  enabled = true,
) {
  return queryOptions({
    queryKey: seriesAnalysisKeys.matchContext(query),
    queryFn: ({ signal }) => {
      if (!query) throw new Error("series analysis match context query is not ready");
      return loadSeriesAnalysisMatchContext(query, { signal });
    },
    enabled: enabled && query !== undefined,
    retry: false,
    // Inclusion also depends on the current match revision/scope, even when the artifact is unchanged.
    // Use the live-query freshness policy; match writes reset this resource explicitly.
  });
}

export function seriesAnalysisAdminOverviewQueryOptions(
  gameTitleId: string | undefined,
  enabled = true,
) {
  return queryOptions({
    queryKey: seriesAnalysisKeys.adminOverview(gameTitleId),
    queryFn: ({ signal }) => getSeriesAnalysisAdminOverview(gameTitleId, { signal }),
    enabled,
    placeholderData: keepPreviousData,
    // The default response is seeded under its canonical title key before URL normalization.
    // Keep that handoff fresh so canonicalizing the route does not issue the same request twice.
    staleTime: 10_000,
  });
}
