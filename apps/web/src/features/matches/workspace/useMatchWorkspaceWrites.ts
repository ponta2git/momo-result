import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef } from "react";

import type { InsightReceipt } from "@/features/matches/confirmedArrival";
import { invalidateAchievementReads } from "@/shared/api/achievementQueryOptions";
import { addMatchAchievements } from "@/shared/api/achievements";
import {
  invalidateAfterDraftCancelled,
  invalidateAfterMatchConfirmed,
  invalidateAfterMatchUpdated,
} from "@/shared/api/cacheInvalidation";
import { matchDetailCacheFilter } from "@/shared/api/detailCache";
import { runIdempotentMutation } from "@/shared/api/idempotency";
import { cancelMatchDraft } from "@/shared/api/matchDrafts";
import { confirmMatch, updateMatch } from "@/shared/api/matches";
import type { ConfirmMatchRequest, UpdateMatchRequest } from "@/shared/api/matches";
import { matchKeys } from "@/shared/api/queryKeys";
import { evictDraftSourceImageBlobs } from "@/shared/api/sourceImageQueries";
import { useIdempotencyKeyStore } from "@/shared/api/useIdempotencyKeyStore";
import { assertDefined } from "@/shared/lib/invariant";

type WriteKind = "confirm" | "update" | "cancelDraft";
type SavedWrite =
  | { kind: "confirm"; matchId: string; insightReservation: InsightReceipt | undefined }
  | { kind: "update"; matchId: string; achievementOnly?: boolean }
  | { kind: "cancelDraft" };
type FailedWrite =
  | { kind: "confirm"; error: unknown; draftId: string | undefined }
  | { kind: "update" | "cancelDraft"; error: unknown };

type WriteEvents = {
  started: (kind: WriteKind) => void;
  saved: (result: SavedWrite) => void;
  failed: (failure: FailedWrite) => void | Promise<void>;
};

/** Retire closed drafts before navigation without waiting on unrelated refreshes. */
export function useMatchWorkspaceWrites(events: WriteEvents): {
  cancelDraft: (draftId: string) => Promise<void>;
  cancelDraftPending: boolean;
  confirm: (request: ConfirmMatchRequest, reservationShown: boolean) => Promise<void>;
  pending: boolean;
  update: (
    matchId: string | undefined,
    request: UpdateMatchRequest,
    achievementOnly?: boolean,
  ) => void;
} {
  const queryClient = useQueryClient();
  const idempotencyKeys = useIdempotencyKeyStore();
  // Removing an observed review before a slow navigation commits would start it again.
  const closedDraft = useRef<string | undefined>(undefined);
  useLayoutEffect(
    () => () => {
      if (closedDraft.current)
        queryClient.removeQueries({ queryKey: matchKeys.draft.review(closedDraft.current) });
    },
    [queryClient],
  );
  const retireDraft = (draftId: string) => {
    evictDraftSourceImageBlobs(queryClient, draftId);
    closedDraft.current = draftId;
    queryClient.removeQueries({ queryKey: matchKeys.draft.review(draftId), type: "inactive" });
    queryClient.removeQueries({ queryKey: matchKeys.draft.detail(draftId) });
  };
  const confirm = useMutation({
    retry: false,
    onMutate: () => events.started("confirm"),
    mutationFn: ({ request }: { request: ConfirmMatchRequest; reservationShown: boolean }) =>
      runIdempotentMutation(idempotencyKeys, "matchWorkspace.confirmMatch", request, (options) =>
        confirmMatch(request, options),
      ),
    onSuccess: (response, { request, reservationShown }) => {
      if (request.matchDraftId) retireDraft(request.matchDraftId);
      void invalidateAfterMatchConfirmed(queryClient, "none");
      events.saved({
        kind: "confirm",
        matchId: response.matchId,
        insightReservation:
          response.insightReservation ??
          (request.reserveInsight ? "unknown" : reservationShown ? "not_reserved" : undefined),
      });
    },
    onError: (error, { request }) =>
      events.failed({ kind: "confirm", error, draftId: request.matchDraftId }),
  });
  const update = useMutation({
    onMutate: () => events.started("update"),
    mutationFn: ({
      matchId,
      request,
      achievementOnly,
    }: {
      matchId: string | undefined;
      request: UpdateMatchRequest;
      achievementOnly: boolean;
    }) => {
      assertDefined(matchId, "matchId");
      if (achievementOnly) {
        const additional = {
          expectedMatchVersion: request.expectedVersion,
          achievements: request.achievements ?? [],
        };
        return runIdempotentMutation(
          idempotencyKeys,
          "matchWorkspace.addAchievements",
          { matchId, request: additional },
          async (options) => {
            await addMatchAchievements(matchId, additional, options);
            return { matchId };
          },
        );
      }
      return runIdempotentMutation(
        idempotencyKeys,
        "matchWorkspace.updateMatch",
        { matchId, request },
        (options) => updateMatch(matchId, request, options),
      );
    },
    onSuccess: (response, { matchId, request, achievementOnly }) => {
      assertDefined(matchId, "matchId");
      // Do not let a pre-save read make the old version fresh again.
      void queryClient.cancelQueries(matchDetailCacheFilter(matchId));
      // The destination owns the fresh detail read, including the public-ID route.
      if (achievementOnly)
        void invalidateAchievementReads(queryClient, request.gameTitleId, "none");
      else void invalidateAfterMatchUpdated(queryClient, matchId, "none");
      events.saved({ kind: "update", matchId: response.matchId, achievementOnly });
    },
    onError: (error) => events.failed({ kind: "update", error }),
  });
  const cancel = useMutation({
    onMutate: () => events.started("cancelDraft"),
    mutationFn: (draftId: string) =>
      runIdempotentMutation(
        idempotencyKeys,
        "matchWorkspace.cancelMatchDraft",
        { draftId },
        (options) => cancelMatchDraft(draftId, options),
      ),
    onSuccess: (_, draftId) => {
      retireDraft(draftId);
      void invalidateAfterDraftCancelled(queryClient, "none");
      events.saved({ kind: "cancelDraft" });
    },
    onError: (error) => events.failed({ kind: "cancelDraft", error }),
  });
  const { mutateAsync: confirmRequest } = confirm;
  const { mutateAsync: cancelRequest } = cancel;
  const { mutate: updateRequest } = update;
  const confirmMatchRequest = useCallback(
    async (request: ConfirmMatchRequest, reservationShown: boolean) => {
      await confirmRequest({ request, reservationShown });
    },
    [confirmRequest],
  );
  const cancelDraft = useCallback(
    async (draftId: string) => {
      await cancelRequest(draftId);
    },
    [cancelRequest],
  );
  const updateMatchRequest = useCallback(
    (matchId: string | undefined, request: UpdateMatchRequest, achievementOnly = false) => {
      updateRequest({ matchId, request, achievementOnly });
    },
    [updateRequest],
  );

  return {
    cancelDraft,
    cancelDraftPending: cancel.isPending,
    confirm: confirmMatchRequest,
    pending: confirm.isPending || update.isPending || cancel.isPending,
    update: updateMatchRequest,
  };
}
