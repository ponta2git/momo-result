import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from "react";
import { useLocation, useNavigate, useNavigationType, useSearchParams } from "react-router";

import type { OwnerMetricId } from "@/features/seriesComparison/model/seriesAnalysisOwnerMetrics";
import { defaultSeriesAnalysisView } from "@/features/seriesComparison/model/seriesAnalysisSelection";
import type {
  SeriesAnalysisSelection,
  SeriesAnalysisSelectionChange,
  SeriesAnalysisViewId,
} from "@/features/seriesComparison/model/seriesAnalysisSelection";
import {
  buildSeriesAnalysisSearchParams,
  parseSeriesAnalysisSearchParams,
  seriesAnalysisNormalizationNotice,
} from "@/features/seriesComparison/navigation/seriesAnalysisUrl";

/** One page-local operation; only the matching REPLACE commit can inherit its source position. */
export type SeriesAnalysisDisplayIntent = {
  operation: number;
  sourceVisit: string;
  target: string;
  position: { x: number; y: number };
};
type PendingSelectionNavigation = {
  sourceKey: string;
  target: string;
  selection: SeriesAnalysisSelection;
  hash: string;
};

/** Read once so scope verification and URL updates share the same requested selection. */
export function useSeriesAnalysisLocationRequest() {
  const [searchParams] = useSearchParams();
  const selection = useMemo(() => parseSeriesAnalysisSearchParams(searchParams), [searchParams]);
  return useMemo(() => ({ searchParams, selection }), [searchParams, selection]);
}

/** Owns canonical URL commits and atomic updates, including uncommitted successive actions. */
export function useSeriesAnalysisLocationState({
  request,
  normalizedSelection,
  canonicalizationEnabled,
  changeSelection,
}: {
  request: ReturnType<typeof useSeriesAnalysisLocationRequest>;
  normalizedSelection: SeriesAnalysisSelection;
  canonicalizationEnabled: boolean;
  changeSelection: (
    current: SeriesAnalysisSelection,
    change: SeriesAnalysisSelectionChange,
  ) => SeriesAnalysisSelection;
}) {
  const { searchParams, selection: requestedSelection } = request;
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const [, startSelectionTransition] = useTransition();
  const [selection, setOptimisticSelection] = useOptimistic(normalizedSelection);
  const deferredSelection = useDeferredValue(selection);
  const pendingNavigation = useRef<PendingSelectionNavigation | undefined>(undefined);
  const operation = useRef(0);
  const [displayIntent, setDisplayIntent] = useState<SeriesAnalysisDisplayIntent>();
  const [normalization, setNormalization] = useState<{
    source: string;
    message: string | undefined;
    focusMessage?: string | undefined;
    replacement?: string;
  }>();
  const href = `${location.pathname}${location.search}${location.hash}`;
  if (canonicalizationEnabled && normalization?.source !== location.key) {
    const message = seriesAnalysisNormalizationNotice(
      searchParams,
      requestedSelection,
      normalizedSelection,
    );
    // Carry the explanation through our canonical REPLACE only, never into a later visit.
    if (message) {
      const replacement = buildSeriesAnalysisSearchParams(normalizedSelection).toString();
      setNormalization({ source: location.key, message, replacement });
    } else if (normalization) {
      const inherited =
        navigationType === "REPLACE" && normalization.replacement === searchParams.toString();
      setNormalization({
        source: location.key,
        message: inherited ? normalization.message : undefined,
        focusMessage: inherited ? normalization.focusMessage : undefined,
      });
    }
  }

  useEffect(() => {
    if (!canonicalizationEnabled) return;
    // A canonicalization based on the old visit cannot overwrite a user action in flight.
    if (
      pendingNavigation.current?.sourceKey === location.key &&
      pendingNavigation.current.target !== href
    )
      return;
    pendingNavigation.current = undefined;
    const next = buildSeriesAnalysisSearchParams(normalizedSelection);
    if (next.toString() !== searchParams.toString()) {
      void navigate(
        { pathname: location.pathname, search: `?${next.toString()}`, hash: location.hash },
        { replace: true, state: location.state, preventScrollReset: true },
      );
    }
  }, [
    href,
    location.hash,
    location.key,
    location.pathname,
    location.state,
    navigate,
    canonicalizationEnabled,
    searchParams,
    normalizedSelection,
  ]);

  const commitSelectionChange = useCallback(
    (
      change: SeriesAnalysisSelectionChange,
      updateOptions: { replace?: boolean; displayHash?: string; focusMessage?: string } = {},
    ) => {
      const previous = pendingNavigation.current;
      const inFlight =
        previous && (previous.sourceKey === location.key || previous.target === href)
          ? previous
          : undefined;
      const normalized = changeSelection(inFlight?.selection ?? normalizedSelection, change);
      const params = buildSeriesAnalysisSearchParams(normalized);
      const hash = updateOptions.displayHash ?? inFlight?.hash ?? location.hash;
      const target = `${location.pathname}?${params.toString()}${hash}`;
      pendingNavigation.current = { sourceKey: location.key, target, selection: normalized, hash };
      setNormalization((previousNotice) =>
        updateOptions.focusMessage
          ? {
              source: location.key,
              replacement: params.toString(),
              message: previousNotice?.message,
              focusMessage: updateOptions.focusMessage,
            }
          : { source: location.key, message: undefined },
      );
      operation.current += 1;
      setDisplayIntent(
        updateOptions.displayHash
          ? {
              operation: operation.current,
              sourceVisit: `${location.key}:${location.hash}`,
              target,
              position: { x: window.scrollX, y: window.scrollY },
            }
          : undefined,
      );
      startSelectionTransition(async () => {
        setOptimisticSelection(normalized);
        await navigate(
          { pathname: location.pathname, search: `?${params.toString()}`, hash },
          {
            replace: updateOptions.replace ?? true,
            state: location.state,
            preventScrollReset: true,
          },
        );
      });
    },
    [
      href,
      location.hash,
      location.key,
      location.pathname,
      location.state,
      navigate,
      changeSelection,
      setOptimisticSelection,
      normalizedSelection,
    ],
  );

  const updateGameTitle = useCallback(
    (gameTitleId: string) =>
      commitSelectionChange({ kind: "title", gameTitleId }, { replace: false }),
    [commitSelectionChange],
  );
  const updateSeasonMasterId = useCallback(
    (seasonMasterId: string) =>
      commitSelectionChange({ kind: "season", seasonMasterId }, { replace: false }),
    [commitSelectionChange],
  );
  const updateMapMasterId = useCallback(
    (mapMasterId: string) =>
      commitSelectionChange({ kind: "map", mapMasterId }, { replace: false }),
    [commitSelectionChange],
  );
  const updateView = useCallback(
    (view: SeriesAnalysisViewId, updateOptions?: { replace?: boolean }) =>
      commitSelectionChange({ kind: "view", view }, updateOptions),
    [commitSelectionChange],
  );
  const updateReviewMember = useCallback(
    (memberId: string) =>
      commitSelectionChange(
        { kind: "view", view: "review" },
        { displayHash: `#review-member-${encodeURIComponent(memberId)}` },
      ),
    [commitSelectionChange],
  );
  const updateOwnerMetric = useCallback(
    (ownerMetric: OwnerMetricId) =>
      commitSelectionChange({ kind: "ownerMetric", ownerMetric }, { displayHash: "#metric-owner" }),
    [commitSelectionChange],
  );
  const updateExpectedRankGapMember = useCallback(
    (memberId: string | undefined) =>
      commitSelectionChange(
        { kind: "expectedRankGapMember", memberId },
        { displayHash: "#metric-expected-rank-gap-items" },
      ),
    [commitSelectionChange],
  );
  const focusMatch = useCallback(
    (matchId: string) => commitSelectionChange({ kind: "focus", matchId }, { replace: false }),
    [commitSelectionChange],
  );
  const clearFocusedMatch = useCallback(
    () => commitSelectionChange({ kind: "focus", matchId: undefined }),
    [commitSelectionChange],
  );
  const excludeFocusedMatch = useCallback(
    (matchId: string, focusMessage: string) => {
      // Only act on a settled URL. An old response cannot undo a selection in flight.
      if (
        !canonicalizationEnabled ||
        normalizedSelection.focusMatchId !== matchId ||
        pendingNavigation.current ||
        searchParams.toString() !== buildSeriesAnalysisSearchParams(normalizedSelection).toString()
      )
        return;
      commitSelectionChange({ kind: "focus", matchId: undefined }, { focusMessage });
    },
    [canonicalizationEnabled, commitSelectionChange, normalizedSelection, searchParams],
  );
  const clearScope = useCallback(
    () => commitSelectionChange({ kind: "clearScope" }, { replace: false }),
    [commitSelectionChange],
  );
  const updateOutlookMember = useCallback(
    (role: "focus" | "rival", memberId: string) =>
      commitSelectionChange({ kind: "member", role, memberId }, { replace: false }),
    [commitSelectionChange],
  );
  const updateOutlookPair = useCallback(
    (focusMemberId: string, rivalMemberId: string) =>
      commitSelectionChange(
        { kind: "memberPair", focusMemberId, rivalMemberId },
        { replace: false },
      ),
    [commitSelectionChange],
  );

  return {
    actions: {
      clearFocusedMatch,
      clearScope,
      excludeFocusedMatch,
      focusMatch,
      updateGameTitle,
      updateMapMasterId,
      updateSeasonMasterId,
      updateView,
      updateOwnerMetric,
      updateReviewMember,
      updateExpectedRankGapMember,
      updateOutlookMember,
      updateOutlookPair,
    },
    activeView: selection.view ?? defaultSeriesAnalysisView,
    deferredSelection,
    displayIntent,
    focusNotice:
      normalization?.source === location.key && !normalization.replacement
        ? normalization.focusMessage
        : undefined,
    normalizationNotice: normalization?.message,
    selection,
  };
}
