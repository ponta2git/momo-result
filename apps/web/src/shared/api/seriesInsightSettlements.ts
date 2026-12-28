import { apiRequest } from "@/shared/api/client";
import type { ApiSignalOptions, IdempotencyRequestOptions } from "@/shared/api/client";
import type { components } from "@/shared/api/generated";
import type { FilterQuery } from "@/shared/api/requestTypes";
import {
  decodeSeriesInsightSettlementPage,
  decodeSeriesInsightSettlementReceipt,
} from "@/shared/api/seriesAnalysisEnvelopeSchemas";

const endpoint = "/api/admin/series-analysis/insights/settlements";
export type InsightCharge = components["schemas"]["SeriesInsightCharge"];
export type SettlementCommand = components["schemas"]["SeriesInsightSettlementRequest"];
export type SettlementPage = components["schemas"]["SeriesInsightSettlementPage"];
export type SettlementQuery = FilterQuery<typeof endpoint> & { state: SettlementPage["state"] };

// The wire schema checks types. Only display decisions consistent with the
// requested queue, the reserved amount and the immutable original posting.
function matchesState(charge: InsightCharge, state: SettlementPage["state"]): boolean {
  const { maxMicros, original, correction } = charge;
  if (
    !/^[a-f0-9]{64}$/u.test(charge.attemptRef) ||
    !/^\d{4}-(?:0[1-9]|1[0-2])$/u.test(charge.month)
  )
    return false;
  if (!Number.isFinite(Date.parse(charge.sentAt))) return false;
  if (!Number.isSafeInteger(maxMicros) || maxMicros <= 0) return false;
  if (!original) return state === "unknown" && !correction;
  const inBounds = (amount: number) =>
    Number.isSafeInteger(amount) && amount >= 0 && amount <= maxMicros;
  if (!inBounds(original.amountMicros)) return false;
  if (original.basis !== "maximum") {
    return (
      state === "resolved" &&
      !correction &&
      (original.basis !== "no_delivery" || original.amountMicros === 0)
    );
  }
  if (original.amountMicros !== maxMicros) return false;
  return correction
    ? state === "resolved" && correction.basis === "usage" && inBounds(correction.amountMicros)
    : state === "estimated";
}

export async function getInsightSettlements(
  query: SettlementQuery,
  options: ApiSignalOptions,
): Promise<SettlementPage> {
  const params = new URLSearchParams({ state: query.state });
  if (query.gameTitleId) params.set("gameTitleId", query.gameTitleId);
  if (query.after) params.set("after", query.after);
  const page = await apiRequest(`${endpoint}?${params}`, {
    ...options,
    decodeResponse: decodeSeriesInsightSettlementPage,
  });
  const attempts = new Set(page.items.map((item) => item.attemptRef));
  if (
    page.state !== query.state ||
    attempts.size !== page.items.length ||
    (page.next && (page.next !== page.items.at(-1)?.attemptRef || page.next === query.after)) ||
    !page.items.every((item) => matchesState(item, query.state))
  ) {
    throw new Error("精算明細の状態を確認できません。");
  }
  return page;
}

export async function recordInsightSettlement(
  command: SettlementCommand,
  month: string,
  options: IdempotencyRequestOptions,
) {
  const receipt = await apiRequest(endpoint, {
    method: "POST",
    body: command,
    idempotency: { key: options.idempotencyKey },
    decodeResponse: decodeSeriesInsightSettlementReceipt,
  });
  if (
    receipt.attemptRef !== command.attemptRef ||
    receipt.month !== month ||
    receipt.action !== command.action ||
    receipt.basis !== command.basis ||
    receipt.amountMicros !== command.amountMicros ||
    receipt.reasonCode !== command.reasonCode
  ) {
    throw new Error("精算結果を照合できません。");
  }
  return receipt;
}
