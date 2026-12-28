package momo.api.http

/**
 * Stable operation labels used by cross-cutting HTTP concerns.
 *
 * These values are persisted in idempotency records and used as rate-limit/log scopes, so changing a
 * label is a compatibility decision rather than a cosmetic route refactor.
 */
object HttpOperation:
  val CreateLoginAccount = "POST /api/admin/login-accounts"
  val UpdateLoginAccount = "PATCH /api/admin/login-accounts/:id"
  val UpdateNotificationSettings = "PUT /api/admin/notification-settings"

  val GetOcrSubmission = "GET /api/ocr-submissions/:id"
  val CreateOcrJob = "POST /api/ocr-jobs"
  val UploadImage = "POST /api/uploads/images"
  val GetOcrJob = "GET /api/ocr-jobs/:id"
  val CancelOcrJob = "DELETE /api/ocr-jobs/:id"
  val GetOcrDraft = "GET /api/ocr-drafts/:id"
  val ListOcrDrafts = "GET /api/ocr-drafts"

  val CreateHeldEvent = "POST /api/held-events"
  val ReplaceMatchNote = "PUT /api/matches/:id/note"
  val DeleteHeldEvent = "DELETE /api/held-events/:id"

  val CreateMatchDraft = "POST /api/match-drafts"
  val UpdateMatchDraft = "PATCH /api/match-drafts/:id"
  val CancelMatchDraft = "POST /api/match-drafts/:id/cancel"

  val ConfirmMatch = "POST /api/matches"
  val ListMatches = "GET /api/matches"
  val SummarizeMatches = "GET /api/matches/summary"
  val UpdateMatch = "PUT /api/matches/:id"
  val DeleteMatch = "DELETE /api/matches/:id"

  val GetSeriesAnalysisOptions = "GET /api/analytics/series-comparison/v2/options"
  val GetSeriesAnalysisStatus = "GET /api/analytics/series-comparison/v2/status"
  val GetSeriesAnalysisScopeStatus = "GET /api/analytics/series-comparison/v2/scope-status"
  val GetSeriesAnalysisAggregateV5 = "GET /api/analytics/series-comparison/v5/aggregate"
  val GetSeriesAnalysisReviewV3 = "GET /api/analytics/series-comparison/v3/review"
  val GetSeriesAnalysisDrilldown = "GET /api/analytics/series-comparison/v2/drilldown"
  val GetSeriesAnalysisMatchContext = "GET /api/analytics/series-comparison/v3/match-context"
  val GetSeriesAnalysisOutlookSummary = "GET /api/analytics/series-comparison/v1/outlook-summary"
  val GetSeriesAnalysisOutlookWindow = "GET /api/analytics/series-comparison/v1/outlook-window"
  val GetSeriesAnalysisOutlookExamples = "GET /api/analytics/series-comparison/v1/outlook-examples"
  val PreviewSeriesInsight = "GET /api/analytics/series-comparison/v2/insight-reservation"
  val GetSeriesInsights = "GET /api/admin/series-analysis/insights"
  val RequestSeriesInsight = "POST /api/admin/series-analysis/insights/requests"
  val ConfigureSeriesInsights = "POST /api/admin/series-analysis/insights/controls"
  val GetInsightSettlements = "GET /api/admin/series-analysis/insights/settlements"
  val SettleSeriesInsight = "POST /api/admin/series-analysis/insights/settlements"
  val GetSeriesAnalysisAdminOverview = "GET /api/admin/series-analysis/overview"
  val RequestSeriesAnalysisTitle = "POST /api/admin/series-analysis/recalculations"
  val RequestSeriesAnalysisAll = "POST /api/admin/series-analysis/recalculations/all"
  val GetRadarHistory = "GET /api/admin/series-analysis/radar/revisions"
  val GetRadarRevision = "GET /api/admin/series-analysis/radar/revisions/:revisionId"
  val GetRadarState = "GET /api/admin/series-analysis/radar"
  val GetRadarPreview = "GET /api/admin/series-analysis/radar/preview"
  val GetRadarOperation = "GET /api/admin/series-analysis/radar/operation"
  val RequestRadarOperation = "POST /api/admin/series-analysis/radar/operations"

  val CreateGameTitle = "POST /api/game-titles"
  val UpdateGameTitle = "PATCH /api/game-titles/:id"
  val DeleteGameTitle = "DELETE /api/game-titles/:id"

  val CreateMapMaster = "POST /api/map-masters"
  val UpdateMapMaster = "PATCH /api/map-masters/:id"
  val DeleteMapMaster = "DELETE /api/map-masters/:id"

  val CreateSeasonMaster = "POST /api/season-masters"
  val UpdateSeasonMaster = "PATCH /api/season-masters/:id"
  val DeleteSeasonMaster = "DELETE /api/season-masters/:id"

  val CreateMemberAlias = "POST /api/member-aliases"
  val UpdateMemberAlias = "PATCH /api/member-aliases/:id"
  val DeleteMemberAlias = "DELETE /api/member-aliases/:id"
end HttpOperation
