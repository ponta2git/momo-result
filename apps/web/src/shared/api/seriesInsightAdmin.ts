import { apiRequest } from "@/shared/api/client";
import type { ApiSignalOptions, IdempotencyRequestOptions } from "@/shared/api/client";
import type { components } from "@/shared/api/generated";
import {
  decodeSeriesInsightAccepted,
  decodeSeriesInsightControls,
  decodeSeriesInsightOverview,
} from "@/shared/api/seriesAnalysisEnvelopeSchemas";

export type SeriesInsightOverview = components["schemas"]["SeriesInsightOverview"];
export type SeriesInsightRequest = components["schemas"]["SeriesInsightRequest"];
export type SeriesInsightAccepted = components["schemas"]["SeriesInsightAccepted"];
export type SeriesInsightControls = components["schemas"]["SeriesInsightControls"];
export type SeriesInsightControlsRequest = components["schemas"]["SeriesInsightControlsRequest"];

const path = "/api/admin/series-analysis/insights";

function validAmount(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

// Never offer a confirmation if the displayed balance and the two quotes disagree.
function consistentEstimates({
  budget,
  fill,
  rebuild,
  targets,
  reusable,
  inProgress,
}: SeriesInsightOverview) {
  const { availableMicros, limitMicros, reservedMicros, spentMicros } = budget;
  return (
    /^\d{4}-(?:0[1-9]|1[0-2])$/u.test(budget.month) &&
    [availableMicros, reservedMicros, spentMicros, limitMicros, reusable, inProgress].every(
      validAmount,
    ) &&
    availableMicros + spentMicros + reservedMicros === limitMicros &&
    targets % 4 === 0 &&
    rebuild.targets === targets &&
    reusable + inProgress + fill.targets === targets &&
    [fill, rebuild].every(
      (quote) =>
        quote.quote.length > 0 &&
        validAmount(quote.targets) &&
        validAmount(quote.maxMicros) &&
        (quote.targets === 0) === (quote.maxMicros === 0) &&
        quote.shortfallMicros === Math.max(quote.maxMicros - availableMicros, 0),
    )
  );
}

export async function getSeriesInsightOverview(
  gameTitleId: string,
  options: ApiSignalOptions = {},
): Promise<SeriesInsightOverview> {
  const params = new URLSearchParams({ gameTitleId });
  const overview = await apiRequest(`${path}?${params}`, {
    ...options,
    decodeResponse: decodeSeriesInsightOverview,
  });
  if (!consistentEstimates(overview)) throw new Error("AI考察の件数と費用を照合できません。");
  return overview;
}

export function requestSeriesInsight(
  body: SeriesInsightRequest,
  options: IdempotencyRequestOptions,
): Promise<SeriesInsightAccepted> {
  return apiRequest(`${path}/requests`, {
    body,
    method: "POST",
    idempotency: { key: options.idempotencyKey },
    decodeResponse: decodeSeriesInsightAccepted,
  });
}

export function configureSeriesInsight(
  body: SeriesInsightControlsRequest,
  options: IdempotencyRequestOptions,
): Promise<SeriesInsightControls> {
  return apiRequest(`${path}/controls`, {
    body,
    method: "POST",
    idempotency: { key: options.idempotencyKey },
    decodeResponse: decodeSeriesInsightControls,
  });
}
