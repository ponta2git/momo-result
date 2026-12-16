import type { components } from "@/shared/api/generated";
import type { FilterQuery, GetQuery } from "@/shared/api/requestTypes";

export type SeriesAnalysisOutlookSummary =
  components["schemas"]["SeriesAnalysisOutlookSummaryResponse"];
export type SeriesAnalysisOutlookWindow =
  components["schemas"]["SeriesAnalysisOutlookWindowResponse"];
export type SeriesAnalysisOutlookExamples =
  components["schemas"]["SeriesAnalysisOutlookExamplesResponse"];

export type SeriesAnalysisOutlookSummaryQuery =
  FilterQuery<"/api/analytics/series-comparison/v1/outlook-summary">;
export type SeriesAnalysisOutlookWindowQuery =
  GetQuery<"/api/analytics/series-comparison/v1/outlook-window">;
export type SeriesAnalysisOutlookExamplesQuery =
  GetQuery<"/api/analytics/series-comparison/v1/outlook-examples">;
