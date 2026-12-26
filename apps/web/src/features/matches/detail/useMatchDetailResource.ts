import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { useLocation } from "react-router";

import type {
  MatchNoteCommit,
  MatchNoteEditorSource,
  MatchNoteIntent,
  MatchNoteReadResult,
  MatchNoteSaveResult,
} from "@/features/matches/note/matchNoteEditing";
import { invalidateAfterMatchNoteReplaced } from "@/shared/api/cacheInvalidation";
import { readDetailQuery } from "@/shared/api/detailReadResult";
import { runIdempotentMutation } from "@/shared/api/idempotency";
import { replaceMatchNote } from "@/shared/api/matches";
import { commitMatchNoteCache } from "@/shared/api/matchNoteCache";
import { formatApiError, normalizeUnknownApiError } from "@/shared/api/problemDetails";
import { matchRouteDetailQueryOptions } from "@/shared/api/queryOptions";
import { useIdempotencyKeyStore } from "@/shared/api/useIdempotencyKeyStore";

/** Owns confirmed absence, note writes, and cached reads without deciding the editor's next step. */
export function useMatchDetailResource(legacyId: string, publicId?: string) {
  const queryClient = useQueryClient();
  const idempotencyKeys = useIdempotencyKeyStore();
  const detailOptions = matchRouteDetailQueryOptions(legacyId, publicId);
  const detailQuery = useQuery(detailOptions);
  // Only the edited match must hide its pre-save snapshot. Neighbouring results
  // can still show their scores while their navigation is revalidated.
  const arrival: unknown = useLocation().state;
  const invalidated = queryClient.getQueryState(detailOptions.queryKey)?.isInvalidated === true;
  const [awaitingSavedDetail, setAwaitingSavedDetail] = useState(
    () =>
      invalidated &&
      detailQuery.data?.kind === "found" &&
      typeof arrival === "object" &&
      arrival !== null &&
      "updatedMatchId" in arrival &&
      arrival.updatedMatchId === detailQuery.data.detail.matchId,
  );
  if (awaitingSavedDetail && !invalidated) setAwaitingSavedDetail(false);
  const { refetch, isFetching, isPaused, isPending } = detailQuery;
  const detailRead = readDetailQuery({
    data: awaitingSavedDetail ? undefined : detailQuery.data,
    error: detailQuery.error,
  });
  const matchId = detailRead.detail?.matchId ?? legacyId;
  const noteWrite = useMutation({
    mutationFn: async ({ body, expectedVersion }: MatchNoteIntent) => {
      const payload = { body, expectedVersion, matchId };
      return runIdempotentMutation(
        idempotencyKeys,
        "matchDetail.replaceMatchNote",
        payload,
        (options) =>
          replaceMatchNote(
            matchId,
            { ...(body === undefined ? {} : { body }), expectedVersion },
            options,
          ),
      );
    },
  });
  const writeNote = noteWrite.mutateAsync;
  const saveNote = useCallback(
    async (intent: MatchNoteIntent): Promise<MatchNoteSaveResult> => {
      try {
        const response = await writeNote(intent);
        return { kind: "saved", commit: { ...intent, matchId, version: response.version } };
      } catch (error) {
        return normalizeUnknownApiError(error).code === "MATCH_NOTE_VERSION_CONFLICT"
          ? { kind: "conflict" }
          : { kind: "failed", message: formatApiError(error, "試合メモを保存できませんでした") };
      }
    },
    [matchId, writeNote],
  );
  const readLatest = useCallback(async (): Promise<MatchNoteReadResult> => {
    try {
      const result = await refetch();
      if (!result.isSuccess) return { kind: "failed" };
      return result.data.kind === "found"
        ? { kind: "found", match: result.data.detail }
        : { kind: "notFound" };
    } catch {
      return { kind: "failed" };
    }
  }, [refetch]);
  const commitSavedNote = useCallback(
    async (saved: MatchNoteCommit): Promise<MatchNoteReadResult> => {
      try {
        await commitMatchNoteCache(queryClient, saved);
        const invalidation = invalidateAfterMatchNoteReplaced(queryClient, saved.matchId);
        const result = await readLatest();
        await invalidation;
        return result;
      } catch {
        return { kind: "failed" };
      }
    },
    [queryClient, readLatest],
  );
  const refresh = useCallback(() => {
    void refetch();
  }, [refetch]);
  const noteSource: MatchNoteEditorSource = {
    matchId,
    match: detailRead.detail,
    saveNote,
    readLatest,
    commitSavedNote,
  };
  return {
    ...detailRead,
    initialPending: isPending || (awaitingSavedDetail && (isFetching || isPaused)),
    pending: isFetching || isPaused,
    noteSource,
    refresh: { pending: isFetching || isPaused, run: refresh },
  };
}
