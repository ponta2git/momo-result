import { http, HttpResponse } from "msw/http";

import type { SeriesAnalysisRecalculationAccepted } from "@/shared/api/seriesAnalysis";
import {
  makePlayerRadarState,
  makePointRadarState,
  makePointRadarPreview,
} from "@/test/msw/playerRadarFixtures";
import {
  makeSeriesAnalysisAdminOverview,
  makeSeriesAnalysisAggregate,
  makeSeriesAnalysisDrilldown,
  makeSeriesAnalysisMatchContext,
  makeSeriesAnalysisOptions,
  makeSeriesAnalysisReview,
  makeSeriesAnalysisStatus,
  makeSeriesAnalysisScopeStatus,
} from "@/test/msw/seriesAnalysisFixtures";
import {
  makeSeriesAnalysisOutlookSummary,
  makeSeriesAnalysisOutlookWindow,
  makeSeriesAnalysisOutlookExamples,
} from "@/test/msw/seriesAnalysisOutlookFixtures";
import { makeSeriesInsightAdminOverview } from "@/test/msw/seriesInsightAdminFixtures";

/** The overall proposal has results. Its East Japan scope has no eligible matches. */
export function readyProposalHandlers(eastPreviewGate?: Promise<void>) {
  return [
    http.get("/api/admin/series-analysis/radar", () => HttpResponse.json(makePointRadarState())),
    http.get("/api/analytics/series-comparison/v2/scope-status", ({ request }) => {
      const params = new URL(request.url).searchParams;
      if (params.get("mapMasterId") !== "map_east") return;
      return HttpResponse.json(
        makeSeriesAnalysisScopeStatus({
          artifactId: params.get("artifactId"),
          mapMasterId: "map_east",
          mapName: "東日本編",
          state: "empty",
          currentHasMatches: false,
          publishedHasMatches: false,
        }),
      );
    }),
    http.get("/api/admin/series-analysis/radar/preview", async ({ request }) => {
      const preview = makePointRadarPreview();
      if (new URL(request.url).searchParams.get("mapMasterId") !== "map_east")
        return HttpResponse.json(preview);
      await eastPreviewGate;
      return HttpResponse.json({
        ...preview,
        scope: {
          ...preview.scope,
          kind: "map",
          key: "map:map_east",
          mapMasterId: "map_east",
          displayName: "東日本編",
          state: "empty",
        },
        before: null,
        after: null,
      });
    }),
  ];
}

export const seriesAnalysisHandlers = [
  http.get("/api/analytics/series-comparison/v1/outlook-summary", async ({ request }) => {
    const params = new URL(request.url).searchParams;
    const response = await makeSeriesAnalysisOutlookSummary();
    response.artifact = {
      ...response.artifact,
      artifactId: params.get("artifactId") ?? response.artifact.artifactId,
      gameTitleId: params.get("gameTitleId") ?? response.artifact.gameTitleId,
    };
    response.source.gameTitleId = response.artifact.gameTitleId;
    const seasonMasterId = params.get("seasonMasterId");
    if (seasonMasterId) response.scope = { ...response.scope, kind: "season", seasonMasterId };
    return HttpResponse.json(response);
  }),
  http.get("/api/analytics/series-comparison/v1/outlook-window", async ({ request }) => {
    const params = new URL(request.url).searchParams;
    const response = await makeSeriesAnalysisOutlookWindow(Number(params.get("windowSize")), {
      memberId: params.get("memberId") ?? "member_eu",
    });
    response.artifact = {
      ...response.artifact,
      artifactId: params.get("artifactId") ?? response.artifact.artifactId,
      gameTitleId: params.get("gameTitleId") ?? response.artifact.gameTitleId,
    };
    response.source.gameTitleId = response.artifact.gameTitleId;
    return HttpResponse.json(response);
  }),
  http.get("/api/analytics/series-comparison/v1/outlook-examples", async ({ request }) => {
    const params = new URL(request.url).searchParams;
    const response = await makeSeriesAnalysisOutlookExamples({
      memberId: params.get("memberId") ?? "member_eu",
    });
    response.artifact = {
      ...response.artifact,
      artifactId: params.get("artifactId") ?? response.artifact.artifactId,
      gameTitleId: params.get("gameTitleId") ?? response.artifact.gameTitleId,
    };
    response.source.gameTitleId = response.artifact.gameTitleId;
    return HttpResponse.json(response);
  }),
  http.get("/api/admin/series-analysis/radar", ({ request }) =>
    HttpResponse.json(
      makePlayerRadarState(
        new URL(request.url).searchParams.get("gameTitleId") ?? "gt_momotetsu_2",
      ),
    ),
  ),
  http.get("/api/analytics/series-comparison/v2/scope-status", ({ request }) => {
    const params = new URL(request.url).searchParams;
    const seasonMasterId = params.get("seasonMasterId");
    const mapMasterId = params.get("mapMasterId");
    const title = makeSeriesAnalysisOptions().titles.find(
      (entry) => entry.gameTitleId === params.get("gameTitleId"),
    );
    const season = title?.seasons.find((entry) => entry.seasonMasterId === seasonMasterId);
    const map = title?.maps.find((entry) => entry.mapMasterId === mapMasterId);
    const invalidFields = [
      ...(seasonMasterId && !season ? ["seasonMasterId"] : []),
      ...(mapMasterId && !map ? ["mapMasterId"] : []),
    ];
    return HttpResponse.json(
      makeSeriesAnalysisScopeStatus({
        gameTitleId: params.get("gameTitleId") ?? "gt_momotetsu_2",
        artifactId: params.get("artifactId"),
        seasonMasterId,
        mapMasterId,
        seasonName: season?.displayName ?? null,
        mapName: map?.displayName ?? null,
        state: invalidFields.length > 0 ? "invalid" : "available",
        invalidFields,
      }),
    );
  }),
  http.get("/api/analytics/series-comparison/v2/options", () =>
    HttpResponse.json(makeSeriesAnalysisOptions()),
  ),
  http.get("/api/analytics/series-comparison/v2/status", () =>
    HttpResponse.json(makeSeriesAnalysisStatus()),
  ),
  http.get("/api/analytics/series-comparison/v5/aggregate", () =>
    HttpResponse.json(makeSeriesAnalysisAggregate()),
  ),
  http.get("/api/analytics/series-comparison/v3/review", () =>
    HttpResponse.json(makeSeriesAnalysisReview()),
  ),
  http.get("/api/analytics/series-comparison/v2/drilldown", ({ request }) =>
    HttpResponse.json(
      makeSeriesAnalysisDrilldown(new URL(request.url).searchParams.get("metricId") ?? ""),
    ),
  ),
  http.get("/api/analytics/series-comparison/v3/match-context", ({ request }) => {
    const matchId = new URL(request.url).searchParams.get("matchId") ?? "match-12";
    const context = makeSeriesAnalysisMatchContext();
    return HttpResponse.json({
      ...context,
      matchId,
      match: context.match
        ? {
            ...context.match,
            focusedItemIds: context.match.focusedItemIds.map((itemId) =>
              itemId.replace("match-12", matchId),
            ),
            matchIndex: matchId === "match-1" ? 1 : context.match.matchIndex,
          }
        : null,
    });
  }),
  http.get("/api/analytics/series-comparison/v2/insight-reservation", () =>
    HttpResponse.json({
      available: false,
      targets: 0,
      maxMicros: 0,
      pendingReservation: false,
      generating: false,
    }),
  ),
  http.get("/api/admin/series-analysis/insights", () =>
    HttpResponse.json(makeSeriesInsightAdminOverview()),
  ),
  http.get("/api/admin/series-analysis/overview", () =>
    HttpResponse.json(makeSeriesAnalysisAdminOverview()),
  ),
  http.post("/api/admin/series-analysis/recalculations", () =>
    HttpResponse.json(
      {
        acceptedAt: "2026-08-09T02:00:00.000Z",
        campaign: null,
        requestId: "request-title",
        schemaVersion: 1,
        target: {
          gameTitleId: "gt_momotetsu_2",
          jobId: "job-2",
          requestDisposition: "created_job",
        },
        targetCount: 1,
      } satisfies SeriesAnalysisRecalculationAccepted,
      { status: 202 },
    ),
  ),
  http.post("/api/admin/series-analysis/recalculations/all", () =>
    HttpResponse.json(
      {
        acceptedAt: "2026-08-09T02:00:00.000Z",
        campaign: { campaignId: "campaign-1", status: "expanding" },
        requestId: "request-all",
        schemaVersion: 1,
        target: null,
        targetCount: 1,
      } satisfies SeriesAnalysisRecalculationAccepted,
      { status: 202 },
    ),
  ),
];
