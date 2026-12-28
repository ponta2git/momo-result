import { useQuery } from "@tanstack/react-query";

import { insightReservationQueryOptions } from "@/shared/api/insightReservation";
import type { ReservationEstimate, ReservationScope } from "@/shared/api/insightReservation";

export type InsightReservationPreview = ReservationEstimate | "loading" | "failed" | undefined;
export type InsightChoice = "reserve" | "skip" | undefined;

export function useInsightReservation(
  scope: ReservationScope | undefined,
): InsightReservationPreview {
  const estimate = useQuery(insightReservationQueryOptions(scope));
  if (!scope) return undefined;
  if (estimate.isError || estimate.isPaused) return "failed";
  if (estimate.isFetching || !estimate.data) return "loading";
  const { available, targets, maxMicros } = estimate.data;
  if (!available) return undefined;
  if (targets <= 0 || targets % 4 !== 0 || !Number.isSafeInteger(maxMicros) || maxMicros <= 0)
    return "failed";
  return estimate.data;
}
