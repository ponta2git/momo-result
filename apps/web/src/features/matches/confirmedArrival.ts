import { useLocation, useNavigationType } from "react-router";

import type { ConfirmMatchResponse } from "@/shared/api/matches";
import type { MatchRecordMethod } from "@/shared/navigation/matchLinks";

export type InsightReceipt =
  | NonNullable<ConfirmMatchResponse["insightReservation"]>
  | "not_reserved"
  | "unknown";

/** A receipt describes the committed operation, never a request to run on arrival. */
export type ConfirmedArrival = {
  readonly matchId: string;
  readonly recordedWith: MatchRecordMethod;
  readonly insightReservation?: InsightReceipt | undefined;
};

export function confirmedArrivalState(arrival: ConfirmedArrival) {
  return { confirmedArrival: arrival } as const;
}

export function readConfirmedArrival(
  state: unknown,
  matchId: string | undefined,
): ConfirmedArrival | undefined {
  if (state === null || typeof state !== "object" || !("confirmedArrival" in state)) return;
  const arrival: unknown = state.confirmedArrival;
  if (
    matchId !== undefined &&
    arrival !== null &&
    typeof arrival === "object" &&
    "matchId" in arrival &&
    arrival.matchId === matchId &&
    "recordedWith" in arrival &&
    (arrival.recordedWith === "ocr" || arrival.recordedWith === "manual")
  ) {
    if (arrival.recordedWith === "ocr" && "insightReservation" in arrival) {
      const receipt = arrival.insightReservation;
      if (
        receipt === "reserved" ||
        receipt === "included" ||
        receipt === "unavailable" ||
        receipt === "not_reserved" ||
        receipt === "unknown"
      ) {
        return { matchId, recordedWith: "ocr", insightReservation: receipt };
      }
    }
    return { matchId, recordedWith: arrival.recordedWith };
  }
  return undefined;
}

/**
 * Only the push from the confirm flow is the moment. Reloads, back and forward restore the same
 * entry as a POP, so the moment is not replayed when someone revisits the result.
 */
export function useConfirmedArrival(matchId: string | undefined): ConfirmedArrival | undefined {
  const location = useLocation();
  const navigationType = useNavigationType();
  return navigationType === "PUSH" ? readConfirmedArrival(location.state, matchId) : undefined;
}
