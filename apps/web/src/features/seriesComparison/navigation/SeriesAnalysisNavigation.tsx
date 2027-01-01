import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode, RefObject } from "react";
import { useLocation, useNavigationType } from "react-router";

import { gapItemAnchor } from "@/features/seriesComparison/model/expectedRankGapPresentation";
import {
  useComparisonVisits,
  Visit,
} from "@/features/seriesComparison/navigation/useComparisonVisits";
import type { ReviewMatchOrigin } from "@/features/seriesComparison/navigation/useComparisonVisits";
import type { SeriesAnalysisDisplayIntent } from "@/features/seriesComparison/navigation/useSeriesAnalysisLocationState";
import { fixedMemberIds } from "@/shared/domain/members";
import { revealPageElement } from "@/shared/ui/layout/revealPageElement";

type Navigation = {
  arrive: (root: HTMLElement) => void;
  rememberOrigin: (id: string) => void;
  rememberReviewMatch: (origin: ReviewMatchOrigin) => void;
  returnedMatch: ReviewMatchOrigin | undefined;
  dismissReturnedMatch: () => void;
  readingChoice: (key: string) => boolean | undefined;
  rememberReading: (key: string, open: boolean | undefined) => void;
  isReviewExpanded: (detailId: string) => boolean | undefined;
  rememberReviewExpanded: (detailId: string, expanded: boolean) => void;
};

const NavigationContext = createContext<Navigation | null>(null);

const gapItemAnchors = new Set(
  fixedMemberIds.flatMap((memberId) => [
    gapItemAnchor("minus_station", memberId),
    gapItemAnchor("card_shop", memberId),
  ]),
);

function revealSection(root: HTMLElement, id: string) {
  if (!id) return;
  const target = document.getElementById(id);
  const gapItem = gapItemAnchors.has(id);
  const section = gapItem ? document.getElementById("metric-expected-rank-gap") : target;
  if (section?.tagName !== "SECTION" || !root.contains(section)) return;
  // Only the selected player's available rows emit an item heading. A stale
  // deep link must not put focus on another player's record or the overall row.
  if (gapItem && target?.tagName === "H4" && section.contains(target)) {
    target.focus({ preventScroll: true });
    revealPageElement(target, "start");
    return;
  }
  const heading = section.querySelector<HTMLElement>("h2, h3");
  if (!heading) return;
  heading.focus({ preventScroll: true });
  revealPageElement(section, "start");
}

/** Keeps only this page's recent visits; data caches and the application router remain independent. */
export function SeriesAnalysisNavigation({
  children,
  failed = false,
  displayIntent,
}: {
  children: ReactNode;
  failed?: boolean;
  displayIntent?: SeriesAnalysisDisplayIntent | undefined;
}) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const visits = useComparisonVisits();
  const [returned, setReturned] = useState<{ visit: Visit; origin: ReviewMatchOrigin }>();
  const appliedDisplay = useRef<{ operation: number; visitKey: string } | undefined>(undefined);
  const visitKey = `${location.key}:${location.hash}`;
  const visit = useMemo(() => visits.get(visitKey) ?? new Visit(), [visitKey, visits]);

  useLayoutEffect(() => {
    // Native fragment restoration can run after our lazy body commits and overwrite its position.
    // Own restoration only while this page is mounted, then restore the application's prior mode.
    const previous = window.history.scrollRestoration;
    const restore = () => {
      window.history.scrollRestoration = previous;
    };
    const resume = () => {
      window.history.scrollRestoration = "manual";
    };
    window.history.scrollRestoration = "manual";
    window.addEventListener("pagehide", restore);
    window.addEventListener("pageshow", resume);
    return () => {
      window.removeEventListener("pagehide", restore);
      window.removeEventListener("pageshow", resume);
      restore();
    };
  }, []);

  useLayoutEffect(() => {
    visit.begin();
    visits.set(visitKey, visit);
    // Evicted visits still have a usable URL; detailed restoration is a bounded convenience.
    const oldestKey = visits.keys().next().value;
    if (visits.size > 32 && oldestKey) visits.delete(oldestKey);
    const savePosition = () => {
      if (visit.handled) visit.capture();
    };
    const cancel = () => {
      // The user can leave again before the lazy body mounts and calls arrive().
      if (!visit.handled) visit.clearOrigin();
      visit.cancel();
    };
    const initialFocus = document.activeElement;
    const cancelFocus = (event: FocusEvent) => {
      if (event.target !== initialFocus && event.target !== document.body) cancel();
    };
    const cancelKey = (event: KeyboardEvent) => {
      if (
        ["Tab", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(
          event.key,
        )
      )
        cancel();
    };
    window.addEventListener("scroll", savePosition, { passive: true });
    window.addEventListener("wheel", cancel, { passive: true });
    window.addEventListener("touchmove", cancel, { passive: true });
    document.addEventListener("pointerdown", cancel, true);
    document.addEventListener("keydown", cancelKey, true);
    document.addEventListener("focusin", cancelFocus, true);
    return () => {
      visit.cancel();
      window.removeEventListener("scroll", savePosition);
      window.removeEventListener("wheel", cancel);
      window.removeEventListener("touchmove", cancel);
      document.removeEventListener("pointerdown", cancel, true);
      document.removeEventListener("keydown", cancelKey, true);
      document.removeEventListener("focusin", cancelFocus, true);
    };
  }, [visit, visitKey, visits]);

  useLayoutEffect(() => {
    const target = `${location.pathname}${location.search}${location.hash}`;
    const applied = appliedDisplay.current;
    if (
      navigationType === "REPLACE" &&
      displayIntent?.target === target &&
      displayIntent.sourceVisit !== visitKey &&
      visits.has(displayIntent.sourceVisit) &&
      (!applied || applied.operation !== displayIntent.operation || applied.visitKey === visitKey)
    ) {
      // Reapply to the same visit after Strict Mode's effect restart; never consume during render.
      visit.inheritPosition(displayIntent.position);
      appliedDisplay.current = { operation: displayIntent.operation, visitKey };
    } else if (
      displayIntent &&
      displayIntent.sourceVisit !== visitKey &&
      (navigationType === "POP" || displayIntent.target !== target)
    ) {
      appliedDisplay.current = { operation: displayIntent.operation, visitKey: "" };
    }
  }, [
    displayIntent,
    location.hash,
    location.pathname,
    location.search,
    navigationType,
    visit,
    visitKey,
    visits,
  ]);

  useEffect(() => {
    if (failed) visit.cancel();
  }, [failed, visit]);

  const arrive = useCallback(
    (root: HTMLElement) => {
      if (visit.handled || root.closest("[inert]")) return;
      visit.consume();
      if (visit.cancelled) {
        visit.clearOrigin();
        visit.capture();
        return;
      }
      if (navigationType === "POP" && visit.position) {
        const saved = visit.position;
        window.scrollTo({ behavior: "instant", left: saved.x, top: saved.y });
        if (typeof visit.origin === "object") setReturned({ visit, origin: visit.origin });
        const origin =
          typeof visit.origin === "string" ? document.getElementById(visit.origin) : null;
        if (origin && root.contains(origin)) {
          origin.focus({ preventScroll: true });
          revealPageElement(origin);
        }
      } else {
        let id: string;
        try {
          id = decodeURIComponent(location.hash.slice(1));
        } catch {
          return;
        }
        revealSection(root, id);
      }
      visit.capture();
    },
    [location.hash, navigationType, visit],
  );

  const rememberOrigin = useCallback(
    (id: string) => {
      visit.capture(id);
    },
    [visit],
  );
  const navigation = useMemo(
    () => ({
      arrive,
      rememberOrigin,
      returnedMatch: returned?.visit === visit ? returned.origin : undefined,
      rememberReviewMatch: (origin: ReviewMatchOrigin) => {
        visit.capture(origin);
      },
      dismissReturnedMatch: () => {
        visit.clearOrigin();
        setReturned(undefined);
      },
      readingChoice: (key: string) => (visit.review?.key === key ? visit.review.open : undefined),
      rememberReading: (key: string, open: boolean | undefined) => visit.rememberReading(key, open),
      isReviewExpanded: (detailId: string) => visit.review?.details.get(detailId),
      rememberReviewExpanded: (detailId: string, expanded: boolean) => {
        visit.review?.details.set(detailId, expanded);
      },
    }),
    [arrive, rememberOrigin, returned, visit],
  );
  return <NavigationContext value={navigation}>{children}</NavigationContext>;
}

export function useSeriesAnalysisNavigation() {
  return useContext(NavigationContext);
}

/** Mount inside the same Suspense boundary as the actual destination, never its fallback. */
export function SeriesAnalysisArrival({
  ready,
  root,
}: {
  ready: boolean;
  root: RefObject<HTMLDivElement | null>;
}) {
  const navigation = useSeriesAnalysisNavigation();
  useEffect(() => {
    if (ready && root.current) navigation?.arrive(root.current);
  }, [navigation, ready, root]);
  return null;
}
