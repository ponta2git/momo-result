import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { runIdempotentMutation } from "@/shared/api/idempotency";
import { normalizeUnknownApiError } from "@/shared/api/problemDetails";
import { shouldShowQueryError } from "@/shared/api/queryErrorState";
import { seriesAnalysisKeys } from "@/shared/api/queryKeys";
import {
  configureSeriesInsight,
  getSeriesInsightOverview,
  requestSeriesInsight,
} from "@/shared/api/seriesInsightAdmin";
import type {
  SeriesInsightControlsRequest,
  SeriesInsightRequest,
} from "@/shared/api/seriesInsightAdmin";
import { useIdempotencyKeyStore } from "@/shared/api/useIdempotencyKeyStore";
import type { AuthorizationLease } from "@/shared/auth/authorization";
import { canReadProtectedQuery } from "@/shared/auth/authorizationQueryAdapter";
import { useAuthorization } from "@/shared/auth/useAuthorization";

type Command =
  | { kind: "request"; body: SeriesInsightRequest }
  | { kind: "configure"; body: SeriesInsightControlsRequest };
type Submission = Command & { lease: AuthorizationLease };

export function useInsightAdministration(gameTitleId: string, active: boolean) {
  const client = useQueryClient();
  const authorization = useAuthorization();
  const keys = useIdempotencyKeyStore();
  const queryKey = seriesAnalysisKeys.insightOverview(gameTitleId);
  const canRead = () => canReadProtectedQuery(authorization, client, "operations", queryKey);
  const enabled = active && canRead();
  const overview = useQuery({
    queryKey,
    queryFn: ({ signal }) => getSeriesInsightOverview(gameTitleId, { signal }),
    enabled: () => enabled && canRead(),
    // Refresh on entry, on an explicit request, or after a mutation. No polling on tab changes.
    refetchOnMount: "always",
    staleTime: Infinity,
    retry: false,
  });

  // The remaining balance is shared across all titles.
  function refreshBudget() {
    void client.invalidateQueries({ queryKey: seriesAnalysisKeys.insightRoot() });
  }

  const command = useMutation({
    mutationFn: async (submission: Submission) => {
      if (!authorization.canCommit(submission.lease)) {
        throw new DOMException("権限を確認できません。", "AbortError");
      }
      const { body } = submission;
      if (submission.kind === "request") {
        const receipt = await runIdempotentMutation(
          keys,
          "seriesAnalysis.insightRequest",
          body,
          (options) => requestSeriesInsight(submission.body, options),
        );
        return receipt.status;
      }
      await runIdempotentMutation(keys, "seriesAnalysis.insightControls", body, (options) =>
        configureSeriesInsight(submission.body, options),
      );
      return "configured" as const;
    },
    onSuccess: (_, submission) => {
      if (!authorization.isCurrent(submission.lease)) return;
      refreshBudget();
      if (submission.kind === "configure") {
        void client.invalidateQueries({ queryKey: seriesAnalysisKeys.reviewRoot() });
      }
    },
    onError: (error, { lease }) => {
      authorization.reportError(error, lease);
      if (authorization.canCommit(lease) && normalizeUnknownApiError(error).status === 409) {
        refreshBudget();
      }
    },
  });

  const current = command.variables && authorization.isCurrent(command.variables.lease);
  const pending = Boolean(current && command.isPending);
  const ready = enabled && !pending && !overview.isFetching && overview.isSuccess;
  async function submit(operation: Command) {
    const lease = authorization.begin(operation.kind === "configure" ? "admin" : "operations");
    if (!lease || !ready || operation.body.gameTitleId !== gameTitleId) {
      throw new DOMException("この操作はできません。", "AbortError");
    }
    await command.mutateAsync({ ...operation, lease });
  }
  return {
    data: authorization.retained.operations ? overview.data : undefined,
    error: shouldShowQueryError(overview),
    refreshing: overview.isFetching,
    refreshDisabled: !active || !authorization.allowed.operations || pending || overview.isFetching,
    refresh: () => {
      if (active && authorization.begin("operations")) {
        command.reset();
        void overview.refetch();
      }
    },
    refreshBudget,
    admin: authorization.retained.admin,
    canConfigure: ready && authorization.allowed.admin,
    canRequest: ready,
    receipt: current ? command.data : undefined,
    submit,
  };
}
