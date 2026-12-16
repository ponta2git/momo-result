import type { components } from "@/shared/api/generated";
import type { FilterQuery } from "@/shared/api/requestTypes";

export type SeriesAnalysisQuery = FilterQuery<"/api/analytics/series-comparison/v5/aggregate">;
export type SeriesAnalysisReviewQuery = FilterQuery<"/api/analytics/series-comparison/v3/review">;
export type SeriesAnalysisDrilldownQuery =
  FilterQuery<"/api/analytics/series-comparison/v2/drilldown">;
export type SeriesAnalysisDrilldownMetricId = SeriesAnalysisDrilldownQuery["metricId"];
export type SeriesAnalysisMatchContextQuery =
  FilterQuery<"/api/analytics/series-comparison/v3/match-context">;

export type SeriesAnalysisDrilldownV3 = components["schemas"]["SeriesAnalysisDrilldownResponse"];
export type SeriesAnalysisMatchContextV3 =
  components["schemas"]["SeriesAnalysisMatchContextResponse"];
