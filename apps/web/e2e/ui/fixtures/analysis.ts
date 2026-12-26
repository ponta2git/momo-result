import type { Page, Route } from "@playwright/test";

import {
  analysisArtifact,
  makeCommonTopicSeriesAnalysisReview,
  makeSeriesAnalysisAggregate,
  makeSeriesAnalysisDrilldown,
  makeSeriesAnalysisMatchContext,
  makeSeriesAnalysisOptions,
  makeSeriesAnalysisStatus,
  makeSeriesAnalysisScopeStatus,
} from "../../../src/test/msw/seriesAnalysisFixtures";
import type { confirmedContext } from "./records";

export async function installAnalysisResponses(page: Page, context: typeof confirmedContext) {
  const { gameTitleId, gameTitleName, mapMasterId, matchId, seasonMasterId } = context;
  const masterIdSuffix = gameTitleId;
  const artifact = {
    ...analysisArtifact,
    artifactId: `artifact-e2e-${masterIdSuffix}`,
    gameTitleId,
    inputRevision: "1",
  };
  const reviewFixture = makeCommonTopicSeriesAnalysisReview();
  const analysisScope = {
    displayName: "E2Eシーズン / E2Eマップ",
    kind: "season_map" as const,
    mapMasterId,
    matchCount: reviewFixture.baseline.matchCount,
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
  const firstReview = reviewFixture.playbookByPlayer[0];
  const expandedReviewHypothesis = firstReview?.secondaryCards[0];
  const example = firstReview?.comparisons.find((comparison) => comparison.status === "primary")
    ?.examples?.supporting.positive;
  const commonExample = reviewFixture.playbookByPlayer[2]?.comparisons.find(
    (comparison) => comparison.category === "playOrder" && comparison.status === "common",
  )?.examples?.supporting.positive;
  if (!expandedReviewHypothesis || !example || !commonExample)
    throw new Error("review navigation fixture requires a secondary card and an example match");
  Object.assign(example, { matchId, matchIndex: 1 });
  Object.assign(commonExample, { matchId, matchIndex: 1, playedAt: example.playedAt });
  const matchContextFixture = makeSeriesAnalysisMatchContext();
  matchContextFixture.artifact = artifact;
  matchContextFixture.matchId = matchId;
  matchContextFixture.scope = analysisScope;
  if (matchContextFixture.match) {
    matchContextFixture.match.matchIndex = 1;
    matchContextFixture.match.focusedItemIds = [
      `recent-rank:member_ponta:${matchId}`,
      `match:${matchId}`,
    ];
  }

  const scopedQuery = { artifactId: artifact.artifactId, gameTitleId, seasonMasterId, mapMasterId };
  const drilldown = makeSeriesAnalysisDrilldown("expectedRankGap.evidence");
  drilldown.artifact = artifact;
  drilldown.scope = analysisScope;
  if (drilldown.payload.kind !== "expected_rank_gap_evidence")
    throw new Error("expected rank gap evidence fixture is required");
  const firstEvidence = drilldown.payload.above[0];
  if (!firstEvidence) throw new Error("expected rank gap fixture requires evidence");
  Object.assign(firstEvidence, { matchId, matchIndex: 1, matchNoInEvent: 1 });

  let statusPhase: "failed" | "running" = "running";
  const statusPattern = /\/api\/analytics\/series-comparison\/v2\/status(?:\?.*)?$/u;
  await page.route(/\/api\/analytics\/series-comparison\/v2\/options(?:\?.*)?$/u, async (route) => {
    readQuery(route, {});
    await route.fulfill({ json: optionsFixture });
  });
  await page.route(statusPattern, async (route) => {
    readQuery(route, { gameTitleId });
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
    expandedReviewHypothesis,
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
