import type { components, paths } from "@/shared/api/generated";

export type SeriesAnalysisJobSummary = components["schemas"]["SeriesAnalysisJobSummaryResponse"];
export type SeriesAnalysisJobStatus = SeriesAnalysisJobSummary["status"];
export type SeriesAnalysisTrigger = SeriesAnalysisJobSummary["trigger"];
export type SeriesAnalysisResultDisposition = SeriesAnalysisJobSummary["resultDisposition"];
export type SeriesAnalysisSafeFailureCode = NonNullable<
  SeriesAnalysisJobSummary["safeFailureCode"]
>;
export type SeriesAnalysisAdminOverview =
  components["schemas"]["SeriesAnalysisAdminOverviewResponse"];
export type SeriesAnalysisRecalculationAccepted =
  components["schemas"]["SeriesAnalysisRecalculationAcceptedResponse"];

export type SeriesAnalysisRecalculationRequest =
  paths["/api/admin/series-analysis/recalculations"]["post"]["requestBody"]["content"]["application/json"];
export type SeriesAnalysisAllRecalculationRequest =
  paths["/api/admin/series-analysis/recalculations/all"]["post"]["requestBody"]["content"]["application/json"] & {
    confirmation: "all_titles";
  };
