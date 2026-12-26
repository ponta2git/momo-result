import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useMemo } from "react";

import { principalRequestSignal } from "@/shared/api/principalRequestScope";
import type { SeriesAnalysisPlaybookCategory } from "@/shared/api/seriesAnalysis";

// One card can span several conditions. A common topic compares several players in one condition.
export type ReviewSection = SeriesAnalysisPlaybookCategory | `member:${string}`;
export type ReviewPanel = "related" | `${"matches" | "metrics"}:${ReviewSection}`;

export type ReviewMatchOrigin = {
  dialog: string;
  section: ReviewSection;
  expanded: ReadonlySet<ReviewPanel>;
  pair: "supporting" | "counter";
  side: "positive" | "negative";
};

export class Visit {
  readonly expandedMembers = new Set<string>();
  position?: { x: number; y: number };
  origin: string | ReviewMatchOrigin | undefined;
  cancelled = false;
  handled = false;
  begin() {
    this.cancelled = false;
    this.handled = false;
  }
  cancel() {
    this.cancelled = true;
  }
  consume() {
    this.handled = true;
  }

  inheritPosition(saved: { x: number; y: number }) {
    this.position = saved;
    this.consume();
  }

  capture(origin?: string | ReviewMatchOrigin) {
    if (origin) this.origin = origin;
    this.position = { x: window.scrollX, y: window.scrollY };
  }

  clearOrigin() {
    this.origin = undefined;
  }
}

// A match route unmounts the comparison page. Retain its bounded UI visits only for the same
// signed-in session; no match data or history entries are copied to browser storage.
const visitsBySession = new WeakMap<AbortSignal, Map<string, Visit>>();

export function useComparisonVisits() {
  const client = useQueryClient();
  const session = principalRequestSignal(client);
  const visits = useMemo(() => visitsBySession.get(session) ?? new Map<string, Visit>(), [session]);
  useLayoutEffect(() => {
    visitsBySession.set(session, visits);
  }, [session, visits]);
  return visits;
}
