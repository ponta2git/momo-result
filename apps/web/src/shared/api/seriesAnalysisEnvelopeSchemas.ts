import type { components } from "@/shared/api/generated";
import { decodeSeriesAnalysisContract } from "@/shared/api/seriesAnalysisContractDecoder";
import type { ContractValidator } from "@/shared/api/seriesAnalysisContractDecoder";

const loadEnvelope = () =>
  import("@/shared/api/generatedContracts/series-analysis-envelope-validators.generated");
const loadInsight = () =>
  import("@/shared/api/generatedContracts/series-analysis-insight-validators.generated");
const loadRadar = () =>
  import("@/shared/api/generatedContracts/series-analysis-radar-validators.generated");

// One OpenAPI name determines both the lazy validator export and the decoded response type.
function envelopeDecoder<Name extends keyof components["schemas"]>(
  name: Name,
  load: () => Promise<Record<`validate${Name}`, ContractValidator>>,
) {
  const validator = `validate${name}` as const;
  return (value: unknown): Promise<components["schemas"][Name]> =>
    decodeSeriesAnalysisContract(
      `envelope:${name}`,
      name,
      async () => (await load())[validator],
      value,
    );
}

export const decodeSeriesAnalysisOptions = envelopeDecoder(
  "SeriesAnalysisOptionsResponse",
  loadEnvelope,
);
export const decodeSeriesAnalysisStatus = envelopeDecoder(
  "SeriesAnalysisStatusResponse",
  loadEnvelope,
);
export const decodeSeriesAnalysisAdminOverview = envelopeDecoder(
  "SeriesAnalysisAdminOverviewResponse",
  loadEnvelope,
);
export const decodeSeriesAnalysisRecalculationAccepted = envelopeDecoder(
  "SeriesAnalysisRecalculationAcceptedResponse",
  loadEnvelope,
);
export const decodeSeriesAnalysisScopeStatus = envelopeDecoder(
  "SeriesAnalysisScopeStatusResponse",
  loadEnvelope,
);

export const decodePlayerRadarState = envelopeDecoder("SeriesPlayerRadarStateResponse", loadRadar);
export const decodePlayerRadarPreview = envelopeDecoder(
  "SeriesPlayerRadarPreviewResponse",
  loadRadar,
);
export const decodePlayerRadarOperation = envelopeDecoder(
  "SeriesPlayerRadarOperationResponse",
  loadRadar,
);
export const decodePlayerRadarRevisionList = envelopeDecoder(
  "SeriesPlayerRadarRevisionListResponse",
  loadRadar,
);
export const decodePlayerRadarRevisionDetail = envelopeDecoder(
  "SeriesPlayerRadarRevisionDetailResponse",
  loadRadar,
);

export const decodeSeriesInsightReservationEstimate = envelopeDecoder(
  "SeriesInsightReservationEstimate",
  loadInsight,
);
export const decodeSeriesInsightOverview = envelopeDecoder("SeriesInsightOverview", loadInsight);
export const decodeSeriesInsightControls = envelopeDecoder("SeriesInsightControls", loadInsight);
export const decodeSeriesInsightAccepted = envelopeDecoder("SeriesInsightAccepted", loadInsight);
export const decodeSeriesInsightSettlementPage = envelopeDecoder(
  "SeriesInsightSettlementPage",
  loadInsight,
);
export const decodeSeriesInsightSettlementReceipt = envelopeDecoder(
  "SeriesInsightSettlementReceipt",
  loadInsight,
);
