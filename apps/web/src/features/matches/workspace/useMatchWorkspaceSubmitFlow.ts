import { useActionState, useCallback, useLayoutEffect, useRef, useTransition } from "react";
import { useNavigate } from "react-router";
import type { NavigateOptions } from "react-router";

import { confirmedArrivalState } from "@/features/matches/confirmedArrival";
import {
  toConfirmMatchRequest,
  toUpdateMatchRequest,
  isAchievementOnlyUpdate,
} from "@/features/matches/workspace/matchFormToRequest";
import type { MatchFormValues } from "@/features/matches/workspace/matchFormTypes";
import type { MatchWorkspaceOperationError } from "@/features/matches/workspace/matchWorkspaceOperationError";
import type { WorkspaceNoticeTone } from "@/features/matches/workspace/matchWorkspacePanelViews";
import { useConfirmedDraftRedirect } from "@/features/matches/workspace/useConfirmedDraftRedirect";
import type { InsightChoice } from "@/features/matches/workspace/useInsightReservation";
import { useMatchWorkspaceWrites } from "@/features/matches/workspace/useMatchWorkspaceWrites";
import { formatApiError, normalizeUnknownApiError } from "@/shared/api/problemDetails";
import type { MatchRecordMethod } from "@/shared/navigation/matchLinks";
import { heldEventDetailHref, matchDetailHref } from "@/shared/navigation/publicIdentifiers";
import { showToast } from "@/shared/ui/feedback/Toast";

function isConflict(error: unknown): boolean {
  const normalized = normalizeUnknownApiError(error);
  return normalized.status === 409 || normalized.code === "CONFLICT";
}

/** Owns confirmation, conflict recovery and navigation after Writes reconciles a saved result. */
export function useMatchWorkspaceSubmitFlow({
  matchId,
  matchPublicId,
  heldEventPublicId,
  notify,
  onPersistedSuccess,
  recordedWith,
  setConfirmOpen,
  setOperationError,
  setValidationMessage,
  values,
  readLatestValues,
}: {
  matchId: string | undefined;
  matchPublicId?: string | undefined;
  heldEventPublicId?: string | undefined;
  notify: (message: string, tone?: WorkspaceNoticeTone) => void;
  onPersistedSuccess: () => void;
  /** How this workspace records a match, so the confirmed result can offer the same way next. */
  recordedWith: MatchRecordMethod;
  setConfirmOpen: (open: boolean) => void;
  setOperationError: (error: MatchWorkspaceOperationError | null) => void;
  setValidationMessage: (message: string) => void;
  values: Pick<MatchFormValues, "heldEventId" | "matchDraftId">;
  readLatestValues: () => MatchFormValues;
}) {
  const navigate = useNavigate();
  const activeRef = useRef(true);
  useLayoutEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
    };
  }, []);
  const [isNavigating, startNavigation] = useTransition();
  const navigateAfterSuccess = (destination: string, options?: NavigateOptions) => {
    startNavigation(async () => {
      await navigate(destination, options);
    });
  };
  const confirmedDraft = useConfirmedDraftRedirect({
    notify,
    onBeforeRedirect: onPersistedSuccess,
  });
  const writes = useMatchWorkspaceWrites({
    started: () => setOperationError(null),
    saved: (result) => {
      if (!activeRef.current) return;
      if (result.kind === "cancelDraft") {
        showToast({ title: "確定前の記録を削除しました", tone: "success" });
        onPersistedSuccess();
        navigateAfterSuccess(
          values.heldEventId
            ? heldEventDetailHref(values.heldEventId, heldEventPublicId)
            : "/matches",
          { replace: true },
        );
        return;
      }
      onPersistedSuccess();
      if (result.kind === "confirm") {
        // A reservation receipt on the detail page already announces the saved match.
        const insightReservation = recordedWith === "ocr" ? result.insightReservation : undefined;
        if (!insightReservation) showToast({ title: "試合を確定しました", tone: "success" });
        setConfirmOpen(false);
        navigateAfterSuccess(matchDetailHref(result.matchId), {
          state: confirmedArrivalState({
            matchId: result.matchId,
            recordedWith,
            insightReservation,
          }),
        });
        return;
      }
      showToast({
        title: result.achievementOnly ? "実績の記録を保存しました" : "試合を保存しました",
        tone: "success",
      });
      navigateAfterSuccess(matchDetailHref(result.matchId, matchPublicId), {
        state: { updatedMatchId: result.matchId },
      });
    },
    failed: async (failure) => {
      if (!activeRef.current) return;
      if (failure.kind === "confirm" && failure.draftId && isConflict(failure.error)) {
        const handled = await confirmedDraft.handleConfirmConflict(failure.draftId);
        if (handled || !activeRef.current) return;
      }
      const fallback = {
        confirm: "確定に失敗しました",
        update: "更新に失敗しました",
        cancelDraft: "確定前の記録を削除できませんでした",
      }[failure.kind];
      if (failure.kind === "confirm") setConfirmOpen(false);
      setOperationError({ kind: failure.kind, message: formatApiError(failure.error, fallback) });
    },
  });
  const { confirm, cancelDraft, update: updateMatch } = writes;
  const [, confirmAction, confirmationPending] = useActionState<null, InsightChoice>(
    async (_, choice) => {
      const request = toConfirmMatchRequest(readLatestValues());
      if (recordedWith === "ocr" && request.matchDraftId && choice === "reserve") {
        request.reserveInsight = true;
      }
      await confirm(request, choice !== undefined).catch(() => undefined);
      return null;
    },
    null,
  );
  const saveChanges = useCallback(
    (latestValues: MatchFormValues) =>
      updateMatch(
        matchId,
        toUpdateMatchRequest(latestValues),
        isAchievementOnlyUpdate(latestValues),
      ),
    [matchId, updateMatch],
  );
  const cancelDraftConfirmed = useCallback(async () => {
    if (!values.matchDraftId) {
      return;
    }
    setOperationError(null);
    setValidationMessage("");
    await cancelDraft(values.matchDraftId);
  }, [cancelDraft, setOperationError, setValidationMessage, values.matchDraftId]);

  return {
    cancelDraftConfirmed,
    cancelDraftPending: writes.cancelDraftPending,
    confirmation: { action: confirmAction, pending: confirmationPending },
    confirmedDraft,
    pending: isNavigating || writes.pending,
    saveChanges,
  };
}
