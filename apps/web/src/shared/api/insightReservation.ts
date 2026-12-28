import { queryOptions } from "@tanstack/react-query";

import { apiRequest } from "@/shared/api/client";
import type { components } from "@/shared/api/generated";
import type { GetQuery } from "@/shared/api/requestTypes";
import { decodeSeriesInsightReservationEstimate } from "@/shared/api/seriesAnalysisEnvelopeSchemas";

const path = "/api/analytics/series-comparison/v2/insight-reservation";
export type ReservationScope = GetQuery<typeof path>;
export type ReservationEstimate = components["schemas"]["SeriesInsightReservationEstimate"];

// A reservation can be consumed between two confirmations of the same title.
// Each confirmation starts with its own read, independent of the analysis cache.
export function insightReservationQueryOptions(scope: ReservationScope | undefined) {
  return queryOptions({
    queryKey: ["insight-reservation", scope] as const,
    queryFn: ({ signal }) => {
      if (!scope) throw new Error("Missing reservation scope");
      return apiRequest<ReservationEstimate>(`${path}?${new URLSearchParams(scope)}`, {
        signal,
        decodeResponse: decodeSeriesInsightReservationEstimate,
      });
    },
    enabled: Boolean(scope),
    refetchOnMount: "always",
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
}
