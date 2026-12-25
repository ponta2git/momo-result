import { apiRequest } from "@/shared/api/client";
import type { ApiSignalOptions, IdempotencyRequestOptions } from "@/shared/api/client";
import type { components } from "@/shared/api/generated";
import type { FilterQuery } from "@/shared/api/requestTypes";
import {
  decodeSeriesAnalysisScopeStatus,
  decodePlayerRadarOperation,
  decodePlayerRadarPreview,
  decodePlayerRadarState,
} from "@/shared/api/seriesAnalysisEnvelopeSchemas";

export type SeriesPlayerRadarState = components["schemas"]["SeriesPlayerRadarStateResponse"];
export type SeriesPlayerRadarPreview = components["schemas"]["SeriesPlayerRadarPreviewResponse"];
export type SeriesPlayerRadarOperation =
  components["schemas"]["SeriesPlayerRadarOperationResponse"];
export type SeriesPlayerRadarCommand = components["schemas"]["SeriesPlayerRadarOperationRequest"];
export type SeriesPlayerRadarBasisRecord = NonNullable<SeriesPlayerRadarState["currentBasis"]>;
export type SeriesPlayerRadarEvaluation = NonNullable<SeriesPlayerRadarPreview["after"]>;
export type SeriesAnalysisScopeStatus = components["schemas"]["SeriesAnalysisScopeStatusResponse"];

export type SeriesPlayerRadarPreviewQuery = FilterQuery<"/api/admin/series-analysis/radar/preview">;
export type SeriesAnalysisScopeStatusQuery =
  FilterQuery<"/api/analytics/series-comparison/v2/scope-status">;

export function getSeriesPlayerRadarState(
  gameTitleId: string,
  options: ApiSignalOptions = {},
): Promise<SeriesPlayerRadarState> {
  const params = new URLSearchParams({ gameTitleId });
  return apiRequest(`/api/admin/series-analysis/radar?${params}`, {
    ...options,
    decodeResponse: decodePlayerRadarState,
  });
}

export function getSeriesPlayerRadarPreview(
  query: SeriesPlayerRadarPreviewQuery,
  options: ApiSignalOptions = {},
): Promise<SeriesPlayerRadarPreview> {
  const params = new URLSearchParams({
    gameTitleId: query.gameTitleId,
    previewId: query.previewId,
  });
  if (query.seasonMasterId) params.set("seasonMasterId", query.seasonMasterId);
  if (query.mapMasterId) params.set("mapMasterId", query.mapMasterId);
  return apiRequest(`/api/admin/series-analysis/radar/preview?${params}`, {
    ...options,
    decodeResponse: decodePlayerRadarPreview,
  });
}

export function getSeriesPlayerRadarOperation(
  gameTitleId: string,
  operationId: string,
  options: ApiSignalOptions = {},
): Promise<SeriesPlayerRadarOperation> {
  const params = new URLSearchParams({ gameTitleId, operationId });
  return apiRequest(`/api/admin/series-analysis/radar/operation?${params}`, {
    ...options,
    decodeResponse: decodePlayerRadarOperation,
  });
}

export function requestSeriesPlayerRadarOperation(
  command: SeriesPlayerRadarCommand,
  options: IdempotencyRequestOptions,
): Promise<SeriesPlayerRadarOperation> {
  return apiRequest("/api/admin/series-analysis/radar/operations", {
    body: command,
    method: "POST",
    idempotency: { key: options.idempotencyKey },
    decodeResponse: decodePlayerRadarOperation,
  });
}

export function getSeriesAnalysisScopeStatus(
  query: SeriesAnalysisScopeStatusQuery,
  options: ApiSignalOptions = {},
): Promise<SeriesAnalysisScopeStatus> {
  const params = new URLSearchParams({ gameTitleId: query.gameTitleId });
  if (query.artifactId) params.set("artifactId", query.artifactId);
  if (query.seasonMasterId) params.set("seasonMasterId", query.seasonMasterId);
  if (query.mapMasterId) params.set("mapMasterId", query.mapMasterId);
  return apiRequest(`/api/analytics/series-comparison/v2/scope-status?${params}`, {
    ...options,
    decodeResponse: decodeSeriesAnalysisScopeStatus,
  });
}
