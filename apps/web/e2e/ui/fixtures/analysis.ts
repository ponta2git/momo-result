import type { Page, Route } from "@playwright/test";

import { memberDisplayName } from "../../../src/shared/domain/members";
import { makeFourPlayerResults, makeIncidents, makeMatchDetail } from "../../../src/test/factories";
import {
  analysisArtifact,
  makeFourPlayerSeriesAnalysisReview,
  makeSeriesAnalysisAggregate,
  makeSeriesAnalysisDrilldown,
  makeSeriesAnalysisMatchContext,
  makeSeriesAnalysisOptions,
  makeSeriesAnalysisStatus,
  makeSeriesAnalysisScopeStatus,
} from "../../../src/test/msw/seriesAnalysisFixtures";
import type { confirmedContext } from "./records";

function makeReviewWithMatch(context: typeof confirmedContext) {
  const { gameTitleId, matchId } = context;
  const reviewFixture = makeFourPlayerSeriesAnalysisReview();
  // Both readings link to one confirmed game. The revenue order runs
  // opposite to the final ranks so the two cannot be mistaken for each other.
  const players = makeFourPlayerResults(
    [3, 0, 3, 2].map((destination, index) => ({
      incidents: makeIncidents({ destination }),
      revenueManYen: 7 + index,
    })),
  );
  const game = makeMatchDetail({ ...context, layoutFamily: "momotetsu_2", players });
  for (const player of reviewFixture.players) {
    if (player.previous) player.previous.artifact.gameTitleId = gameTitleId;
    const citation = (player.current ?? player.previous?.reading)?.citations[0];
    const example = citation?.examples[0];
    if (!citation || !example) continue;
    const result = players.find(({ memberId }) => memberId === player.memberId);
    if (!result) throw new Error("missing player in comparison game");
    const focused = {
      ...example,
      matchId,
      matchIndex: 1,
      playedAt: game.playedAt,
      rank: result.rank,
      value: result.incidents.destination,
    };
    if (player.memberId === "member_eu") {
      // The same loss is compared against two victories with more and fewer arrivals.
      citation.examples = [
        example,
        focused,
        {
          ...example,
          kind: "counter",
          matchId: "match-5",
          matchIndex: 5,
          playedAt: "2026-07-05T12:00:00Z",
          value: 1,
        },
        { ...focused, kind: "counter" },
      ];
    } else if (player.previous) {
      citation.examples = [
        { ...example, matchId: "match-6", matchIndex: 6, playedAt: "2026-07-06T12:00:00Z" },
        { ...focused, kind: "counter" },
      ];
    } else {
      citation.examples[0] = focused;
    }
  }
  const matchContextFixture = makeSeriesAnalysisMatchContext();
  matchContextFixture.matchId = matchId;
  if (matchContextFixture.match) {
    matchContextFixture.match.matchIndex = 1;
    matchContextFixture.match.playedAt = game.playedAt;
    matchContextFixture.match.players = players.map(
      ({ memberId, rank, revenueManYen, totalAssetsManYen }) => ({
        memberId,
        displayName: memberDisplayName(memberId),
        rank,
        previousRank: null,
        cumulativeAverageAfter: rank,
        cumulativeAverageBefore: null,
        cumulativeAverageDelta: null,
        cumulativeAverageDirection: "first_observation",
        revenueManYen,
        totalAssetsManYen,
        revenueRank: 5 - rank,
        revenueAssetRate: revenueManYen / totalAssetsManYen,
      }),
    );
    matchContextFixture.match.focusedItemIds = [
      `recent-rank:member_ponta:${matchId}`,
      `match:${matchId}`,
    ];
  }
  return { game, reviewFixture, matchContextFixture };
}

export async function installAnalysisResponses(page: Page, context: typeof confirmedContext) {
  const { gameTitleId, gameTitleName, mapMasterId, matchId, seasonMasterId } = context;
  const masterIdSuffix = gameTitleId;
  const { game, reviewFixture, matchContextFixture } = makeReviewWithMatch(context);
  const artifact: typeof reviewFixture.artifact = {
    ...analysisArtifact,
    artifactId: `artifact-e2e-${masterIdSuffix}`,
    gameTitleId,
    inputRevision: "1",
  };
  const analysisScope = {
    displayName: "E2Eシーズン / E2Eマップ",
    kind: "season_map" as const,
    mapMasterId,
    matchCount: reviewFixture.scope.matchCount,
    seasonMasterId,
  };
  const optionsFixture = makeSeriesAnalysisOptions();
  optionsFixture.defaultGameTitleId = gameTitleId;
  optionsFixture.titles = [
    {
      confirmedMatchCount: analysisScope.matchCount,
      displayName: gameTitleName,
      gameTitleId,
      maps: [{ displayName: "E2Eマップ", mapMasterId }],
      seasonMapPairs: [{ mapMasterId, seasonMasterId }],
      seasons: [{ displayName: "E2Eシーズン", seasonMasterId }],
    },
  ];
  const aggregateFixture = makeSeriesAnalysisAggregate(artifact);
  aggregateFixture.scope = analysisScope;
  const recentMatch = aggregateFixture.matchDigest.recent[0];
  if (!recentMatch) throw new Error("analysis aggregate fixture requires a recent match");
  Object.assign(recentMatch, {
    itemId: `match:${matchId}`,
    matchId,
    matchIndex: 1,
    matchNoInEvent: 1,
  });
  const recentRankEntry = aggregateFixture.recentRanks[0];
  if (recentRankEntry) {
    recentRankEntry.rows = Array.from({ length: 20 }, (_, index) => {
      const isLatest = index === 19;
      const recentMatchId = isLatest ? matchId : `e2e-recent-${String(index + 1).padStart(2, "0")}`;
      return {
        itemId: `recent-rank:member_ponta:${recentMatchId}`,
        matchId: recentMatchId,
        playedAt: `2026-07-${String(index + 1).padStart(2, "0")}T12:00:00.000Z`,
        rank: isLatest ? 1 : (([1, 2, 3, 4] as const)[index % 4] ?? 1),
      };
    });
    recentRankEntry.targetCount = 20;
  }
  reviewFixture.artifact = artifact;
  reviewFixture.scope = analysisScope;
  matchContextFixture.artifact = artifact;
  matchContextFixture.scope = analysisScope;
  await page.route(`**/api/matches/${matchId}`, (route) => route.fulfill({ json: game }));

  const scopedQuery = { artifactId: artifact.artifactId, gameTitleId, seasonMasterId, mapMasterId };
  const drilldown = makeSeriesAnalysisDrilldown("expectedRankGap.evidence");
  drilldown.artifact = artifact;
  drilldown.scope = analysisScope;
  if (drilldown.payload.kind !== "expected_rank_gap_evidence")
    throw new Error("expected rank gap evidence fixture is required");
  const firstEvidence = drilldown.payload.above[0];
  if (!firstEvidence) throw new Error("expected rank gap fixture requires evidence");
  Object.assign(firstEvidence, { matchId, matchIndex: 1, matchNoInEvent: 1 });

  let statusPhase: "failed" | "running" | "published" = "running";
  const statusPattern = /\/api\/analytics\/series-comparison\/v2\/status(?:\?.*)?$/u;
  await page.route(/\/api\/analytics\/series-comparison\/v2\/options(?:\?.*)?$/u, async (route) => {
    readQuery(route, {});
    await route.fulfill({ json: optionsFixture });
  });
  await page.route(statusPattern, async (route) => {
    readQuery(route, { gameTitleId });
    if (statusPhase === "published") {
      const status = makeSeriesAnalysisStatus({ gameTitleId, currentArtifact: artifact });
      status.desired.inputRevision = artifact.inputRevision;
      if (status.calculation) status.calculation.finishedAt = artifact.publishedAt;
      return route.fulfill({ json: status });
    }
    const calculation =
      statusPhase === "running"
        ? {
            finishedAt: null,
            requestedAt: "2026-08-09T01:05:00.000Z",
            startedAt: "2026-08-09T01:05:01.000Z",
            status: "running" as const,
            trigger: "match_mutation" as const,
          }
        : {
            finishedAt: "2026-08-09T01:06:00.000Z",
            requestedAt: "2026-08-09T01:05:00.000Z",
            startedAt: "2026-08-09T01:05:01.000Z",
            status: "failed" as const,
            trigger: "match_mutation" as const,
          };
    await route.fulfill({
      json: makeSeriesAnalysisStatus({
        artifactFreshness: "stale",
        calculation,
        currentArtifact: artifact,
        desired: {
          algorithmVersion: artifact.algorithmVersion,
          artifactSchemaVersion: artifact.artifactSchemaVersion,
          inputRevision: "2",
        },
        gameTitleId,
      }),
    });
  });
  await page.route(
    /\/api\/analytics\/series-comparison\/v2\/scope-status(?:\?.*)?$/u,
    async (route) => {
      const params = readQuery(route, { gameTitleId, seasonMasterId, mapMasterId });
      // URL identity lookup uses the latest publication; artifact reads are explicitly pinned.
      if (params.has("artifactId") && params.get("artifactId") !== artifact.artifactId)
        throw new Error("Analysis requested an unexpected artifactId");
      await route.fulfill({
        json: makeSeriesAnalysisScopeStatus({
          gameTitleId,
          artifactId: params.get("artifactId"),
          seasonMasterId: params.get("seasonMasterId"),
          mapMasterId: params.get("mapMasterId"),
          seasonName: params.has("seasonMasterId") ? "E2Eシーズン" : null,
          mapName: params.has("mapMasterId") ? "E2Eマップ" : null,
        }),
      });
    },
  );
  await page.route(
    /\/api\/analytics\/series-comparison\/v5\/aggregate(?:\?.*)?$/u,
    async (route) => {
      readQuery(route, scopedQuery);
      await route.fulfill({ json: aggregateFixture });
    },
  );
  await page.route(/\/api\/analytics\/series-comparison\/v3\/review(?:\?.*)?$/u, async (route) => {
    readQuery(route, scopedQuery);
    await route.fulfill({ json: reviewFixture });
  });
  await page.route(
    /\/api\/analytics\/series-comparison\/v2\/drilldown(?:\?.*)?$/u,
    async (route) => {
      readQuery(route, {
        ...scopedQuery,
        memberId: "member_ponta",
        metricId: "expectedRankGap.evidence",
      });
      await route.fulfill({ json: drilldown });
    },
  );
  await page.route(
    /\/api\/analytics\/series-comparison\/v3\/match-context(?:\?.*)?$/u,
    async (route) => {
      readQuery(route, { ...scopedQuery, matchId });
      await route.fulfill({ json: matchContextFixture });
    },
  );

  return {
    analysisScope,
    reviewFixture,
    publishNextAnalysis() {
      statusPhase = "published";
      artifact.artifactId += "-next";
      scopedQuery.artifactId = artifact.artifactId;
      artifact.inputRevision = "2";
      artifact.publishedAt = "2026-08-09T01:06:00.000Z";
      analysisScope.matchCount++;
      for (const title of optionsFixture.titles)
        title.confirmedMatchCount = analysisScope.matchCount;
    },
    failCalculation: () => {
      statusPhase = "failed";
    },
  };
}

// A controlled response belongs to its seeded request identity, just as the real API does.
function readQuery(route: Route, expected: Record<string, string>) {
  if (route.request().method() !== "GET") throw new Error("Analysis fixture supports reads only");
  const params = new URL(route.request().url()).searchParams;
  for (const [key, value] of Object.entries(expected)) {
    if (params.get(key) !== value) throw new Error(`Analysis requested an unexpected ${key}`);
  }
  return params;
}
