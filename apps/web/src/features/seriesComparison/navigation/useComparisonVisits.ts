import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useMemo } from "react";

import { principalRequestSignal } from "@/shared/api/principalRequestScope";

export type ReviewMatchOrigin = {
  dialog: string;
  citationId: string;
  matchId: string;
  kind: "support" | "counter";
};

export class Visit {
  // One history entry identifies a single player and scope. Keep its latest
  // reading and its disclosures together, even while the analysis is republished.
  review?: {
    key: string;
    open: boolean | undefined;
    details: Map<string, boolean>;
  };
  position?: { x: number; y: number };
  origin: string | ReviewMatchOrigin | undefined;
  cancelled = false;
  handled = false;
  rememberReading(key: string, open: boolean | undefined) {
    if (this.review?.key === key) this.review.open = open;
    else this.review = { key, open, details: new Map() };
  }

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
