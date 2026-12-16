import { apiRequest } from "@/shared/api/client";
import type { ApiSignalOptions } from "@/shared/api/client";
import type { components } from "@/shared/api/generated";
import type { FilterQuery } from "@/shared/api/requestTypes";
import {
  decodePlayerRadarRevisionList,
  decodePlayerRadarRevisionDetail,
} from "@/shared/api/seriesAnalysisEnvelopeSchemas";

export type PlayerRadarRevision = components["schemas"]["SeriesPlayerRadarRevisionResponse"];
export type PlayerRadarRevisionList =
  components["schemas"]["SeriesPlayerRadarRevisionListResponse"];
export type PlayerRadarRevisionDetail =
  components["schemas"]["SeriesPlayerRadarRevisionDetailResponse"];
export type PlayerRadarHistoryQuery = Omit<
  FilterQuery<"/api/admin/series-analysis/radar/revisions">,
  "limit"
>;

export function getPlayerRadarHistory(
  query: PlayerRadarHistoryQuery,
  options: ApiSignalOptions = {},
): Promise<PlayerRadarRevisionList> {
  const params = new URLSearchParams({ limit: "20" });
  if (query.gameTitleId) params.set("gameTitleId", query.gameTitleId);
  if (query.cursor) params.set("cursor", query.cursor);
  return apiRequest(`/api/admin/series-analysis/radar/revisions?${params}`, {
    ...options,
    decodeResponse: decodePlayerRadarRevisionList,
  });
}

export function getPlayerRadarRevision(
  revisionId: string,
  options: ApiSignalOptions = {},
): Promise<PlayerRadarRevisionDetail> {
  return apiRequest(
    `/api/admin/series-analysis/radar/revisions/${encodeURIComponent(revisionId)}`,
    {
      ...options,
      decodeResponse: decodePlayerRadarRevisionDetail,
    },
  );
}
