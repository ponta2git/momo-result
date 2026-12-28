import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { runIdempotentMutation } from "@/shared/api/idempotency";
import { normalizeUnknownApiError } from "@/shared/api/problemDetails";
import { shouldShowQueryError } from "@/shared/api/queryErrorState";
import { seriesAnalysisKeys } from "@/shared/api/queryKeys";
import {
  getInsightSettlements,
  recordInsightSettlement,
} from "@/shared/api/seriesInsightSettlements";
import type {
  InsightCharge,
  SettlementCommand,
  SettlementQuery,
} from "@/shared/api/seriesInsightSettlements";
import { useIdempotencyKeyStore } from "@/shared/api/useIdempotencyKeyStore";
import type { AuthorizationLease } from "@/shared/auth/authorization";
import { canReadProtectedQuery } from "@/shared/auth/authorizationQueryAdapter";
import { useAuthorizationOperations } from "@/shared/auth/useAuthorization";

type Submission = { lease: AuthorizationLease; charge: InsightCharge; command: SettlementCommand };

export function useInsightSettlements(
  filters: SettlementQuery,
  allowed: boolean,
  onSettled: () => void,
) {
  const client = useQueryClient();
  const authorization = useAuthorizationOperations();
  const keys = useIdempotencyKeyStore();
  const queryKey = seriesAnalysisKeys.settlements(filters);
  const page = useQuery({
    queryKey,
    queryFn: ({ signal }) => getInsightSettlements(filters, { signal }),
    enabled: () => allowed && canReadProtectedQuery(authorization, client, "admin", queryKey),
    gcTime: 0,
    staleTime: Infinity,
    refetchOnMount: "always",
    retry: false,
  });

  function refreshQueue() {
    void client.invalidateQueries({ queryKey: seriesAnalysisKeys.settlementsRoot() });
  }

  const mutation = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async ({ lease, charge, command }: Submission) => {
      if (!authorization.canCommit(lease)) {
        throw new DOMException("権限を確認できません。", "AbortError");
      }
      return runIdempotentMutation(keys, "seriesAnalysis.insightSettlement", command, (options) =>
        recordInsightSettlement(command, charge.month, options),
      );
    },
    onSuccess: (_, { lease }) => {
      if (!authorization.isCurrent(lease)) return;
      refreshQueue();
      onSettled();
    },
    onError: (error, { lease }) => {
      authorization.reportError(error, lease);
      if (authorization.canCommit(lease) && normalizeUnknownApiError(error).status === 409) {
        refreshQueue();
        void client.invalidateQueries({ queryKey: seriesAnalysisKeys.insightRoot() });
      }
    },
  });

  const ready = allowed && page.isSuccess && !page.isFetching && !mutation.isPending;
  // React Query retains unchanged entries on refresh. If the displayed record
  // has changed or left this queue, a new confirmation is required.
  const canSettle = (charge: InsightCharge) =>
    ready && filters.state !== "resolved" && page.data.items.includes(charge);
  async function settle(charge: InsightCharge, command: SettlementCommand) {
    const lease = authorization.begin("admin");
    if (!lease || !canSettle(charge) || command.attemptRef !== charge.attemptRef) {
      throw new DOMException("精算対象を確認できません。", "AbortError");
    }
    await mutation.mutateAsync({ lease, charge, command });
  }

  return {
    data: page.isSuccess ? page.data : undefined,
    conflict: mutation.isError && normalizeUnknownApiError(mutation.error).status === 409,
    failed: shouldShowQueryError(page),
    refreshing: page.isFetching,
    refresh: () => {
      if (authorization.begin("admin") && !mutation.isPending) void page.refetch();
    },
    pending: mutation.isPending,
    receipt:
      mutation.data && mutation.variables && authorization.isCurrent(mutation.variables.lease)
        ? { charge: mutation.variables.charge, result: mutation.data }
        : undefined,
    reset: mutation.reset,
    canSettle,
    settle,
  };
}
