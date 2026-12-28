import type { SeriesInsightOverview } from "@/shared/api/seriesInsightAdmin";

/** Six non-empty conditions, four people each. Two new answers still need funding. */
export function makeSeriesInsightAdminOverview(): SeriesInsightOverview {
  return {
    supported: true,
    controls: {
      version: "v1",
      ocrEnabled: true,
      manualEnabled: true,
      dispatchEnabled: true,
      readingEnabled: true,
    },
    analysisStatus: "current",
    targets: 24,
    reusable: 22,
    inProgress: 0,
    fill: { quote: "fill-2", targets: 2, maxMicros: 280000, shortfallMicros: 0 },
    rebuild: { quote: "rebuild-24", targets: 24, maxMicros: 3360000, shortfallMicros: 0 },
    budget: {
      month: "2026-12",
      limitMicros: 20000000,
      spentMicros: 12000000,
      reservedMicros: 1000000,
      availableMicros: 7000000,
    },
    pendingRequests: 0,
    unknown: 0,
    blockingUnknown: 0,
    latestRequestStatus: "attached",
    latestBatch: {
      targets: 24,
      status: "partial",
      requiredMicros: 3360000,
      succeeded: 22,
      failed: 1,
      cancelled: 1,
      unknown: 0,
      inProgress: 0,
    },
    rebuildPending: false,
  };
}
