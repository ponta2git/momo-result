import type {
  SeriesAnalysisAdminOverview,
  SeriesAnalysisDrilldownV3,
  SeriesAnalysisMatchContextV3,
  SeriesAnalysisOptionsResponse,
  SeriesAnalysisPlaybookComparison,
  SeriesAnalysisPlaybookUncompared,
  SeriesAnalysisStatusResponse,
  SeriesComparisonAggregate,
  SeriesComparisonReviewV3,
} from "@/shared/api/seriesAnalysis";
import type { SeriesAnalysisScopeStatus } from "@/shared/api/seriesPlayerRadar";
import { memberDisplayName } from "@/shared/domain/members";
import { makePlayerRadarEvaluation } from "@/test/msw/playerRadarFixtures";

export const analysisArtifact = {
  algorithmVersion: "series-analysis-v21",
  artifactId: "artifact-current",
  artifactSchemaVersion: 15,
  gameTitleId: "gt_momotetsu_2",
  inputRevision: "12",
  publishedAt: "2026-08-09T01:02:03.000Z",
  radarBasisCreatedAt: null,
  radarBasisAppliedAt: null,
} as const;

const player = { displayName: "ぽんた", memberId: "member_ponta" } as const;
const scope = { displayName: "総合", kind: "overall", matchCount: 12 } as const;

function hydrateMemberDisplayNames<T>(value: unknown): T {
  if (Array.isArray(value)) {
    value.forEach(hydrateMemberDisplayNames);
  } else if (typeof value === "object" && value !== null) {
    const object = value as Record<string, unknown>;
    Object.values(object).forEach(hydrateMemberDisplayNames);
    if (object["memberId"] === player.memberId) object["displayName"] = player.displayName;
  }
  return value as T;
}

export function makeSeriesAnalysisOptions(): SeriesAnalysisOptionsResponse {
  return {
    defaultGameTitleId: "gt_momotetsu_2",
    schemaVersion: 1,
    titles: [
      {
        confirmedMatchCount: 12,
        displayName: "桃太郎電鉄2",
        gameTitleId: "gt_momotetsu_2",
        maps: [{ displayName: "東日本編", mapMasterId: "map_east" }],
        seasonMapPairs: [{ mapMasterId: "map_east", seasonMasterId: "season_current" }],
        seasons: [{ displayName: "今シーズン", seasonMasterId: "season_current" }],
      },
    ],
  };
}

export function makeSeriesAnalysisStatus(
  overrides: Partial<SeriesAnalysisStatusResponse> = {},
): SeriesAnalysisStatusResponse {
  return {
    artifactFreshness: "current",
    calculation: {
      finishedAt: analysisArtifact.publishedAt,
      requestedAt: "2026-08-09T01:00:00.000Z",
      startedAt: "2026-08-09T01:00:01.000Z",
      status: "succeeded",
      trigger: "match_mutation",
    },
    currentArtifact: analysisArtifact,
    desired: {
      algorithmVersion: analysisArtifact.algorithmVersion,
      artifactSchemaVersion: analysisArtifact.artifactSchemaVersion,
      inputRevision: analysisArtifact.inputRevision,
    },
    gameTitleId: analysisArtifact.gameTitleId,
    schemaVersion: 1,
    ...overrides,
  };
}

export function makeSeriesAnalysisScopeStatus(
  overrides: Partial<SeriesAnalysisScopeStatus> = {},
): SeriesAnalysisScopeStatus {
  return {
    schemaVersion: 1,
    gameTitleId: analysisArtifact.gameTitleId,
    artifactId: analysisArtifact.artifactId,
    seasonMasterId: null,
    mapMasterId: null,
    seasonName: null,
    mapName: null,
    state: "available",
    invalidFields: [],
    currentHasMatches: true,
    publishedHasMatches: true,
    ...overrides,
  };
}

const quality = { noTargetCount: 0, okCount: 8, referenceCount: 0 };

export function makeSeriesAnalysisAggregate(
  artifact: SeriesComparisonAggregate["artifact"] = analysisArtifact,
): SeriesComparisonAggregate {
  const radar = makePlayerRadarEvaluation();
  for (const entry of radar.players) {
    Object.assign(entry, { displayName: memberDisplayName(entry.memberId) });
    for (const axis of entry.axes) {
      axis.score = null;
      axis.sampleQuality = "reference";
      axis.scoreUnavailableReasons = ["basis_unavailable"];
    }
  }
  return hydrateMemberDisplayNames<SeriesComparisonAggregate>({
    artifact,
    ownerComparison: {
      recordedOwnerCount: 1,
      owners: [{ ...player, targetCount: 12, qualityStatus: "ok" }],
      rows: [
        {
          ...player,
          cells: [
            {
              ownerMemberId: player.memberId,
              rank: {
                average: 11 / 6,
                distribution: [6, 3, 2, 1].map((count, index) => ({
                  rank: index + 1,
                  count,
                  rate: count / 12,
                })),
              },
              assets: { average: 150_000 },
              revenue: { average: 25_000 },
              destination: { count: 18, average: 1.5 },
              ginji: { count: 3, average: 0.25, encounterMatches: 2, encounterRate: 1 / 6 },
            },
          ],
        },
      ],
    },
    assetStyleProfiles: {
      entries: [
        {
          displayName: player.displayName,
          evidence: [
            { kind: "high_asset_rate", tone: "neutral", value: 0.25 },
            { kind: "low_asset_rate", tone: "neutral", value: 0.08 },
            { kind: "win_rate", tone: "neutral", value: 0.5 },
          ],
          memberId: player.memberId,
          metrics: {
            averageRevenueAssetRate: 0.12,
            blowoutWinCount: 2,
            destinationAverage: 1.5,
            destinationPositiveRate: 0.75,
            heavyLossCount: 1,
            highAssetCount: 3,
            highAssetRate: 0.25,
            lowerHalfMedianGap: 80_000,
            lowerHalfRate: 0.25,
            lowAssetCount: 1,
            lowAssetRate: 0.08,
            medianAssets: 130_000,
            nearMissSecondCount: 2,
            p10Assets: 50_000,
            p90P10Spread: 250_000,
            p90Assets: 300_000,
            podiumRate: 0.75,
            secondCount: 3,
            secondMedianGap: 20_000,
            secondRate: 0.25,
            winCount: 6,
            winMedianAssets: 260_000,
            winMedianMargin: 90_000,
            winRate: 0.5,
          },
          primaryKind: "steady_accumulator",
          qualityStatus: "ok",
          secondaryKind: "property_base",
          shapeKind: "upper_side",
          tags: ["property_base", "mobility_collecting"],
          targetCount: 12,
        },
      ],
      blowoutWinThreshold: 80_000,
      heavyLossThreshold: 120_000,
      highAssetThreshold: 300_000,
      lowAssetThreshold: 50_000,
      nearMissSecondThreshold: 20_000,
    },
    cardShopDestination: [
      {
        cardShopMatchCount: 5,
        cardShopRate: 0.42,
        cardShopWithoutDestinationCount: 1,
        cardShopWithoutDestinationRate: 0.2,
        denominator: 12,
        displayName: player.displayName,
        memberId: player.memberId,
        quadrants: [
          {
            averageAssets: 180_000,
            averageRank: 1.8,
            averageRevenue: 22_000,
            itemId: "card-shop:member_ponta:destination_with_shop",
            kind: "destination_with_shop",
            podiumRate: 0.8,
            qualityStatus: "ok",
            rate: 0.42,
            targetCount: 5,
            winRate: 0.4,
          },
        ],
      },
    ],
    dataQuality: {
      items: [
        {
          denominator: 12,
          hasTies: false,
          memberId: player.memberId,
          metricId: "rank.average",
          qualityStatus: "ok",
          targetCount: 12,
        },
      ],
      summary: quality,
    },
    headToHead: {
      entries: [
        {
          averageAssetsDiff: null,
          averageRankDiff: null,
          betterRankCount: 0,
          betterRankRate: null,
          itemId: "head-to-head:member_ponta:member_ponta",
          matchCount: 0,
          opponentMemberId: player.memberId,
          qualityStatus: "no_target",
          relativeIntensity: "none",
          signal: "self",
          subjectMemberId: player.memberId,
        },
      ],
    },
    highlights: [
      {
        highlightId: "highlight:rank.average",
        leaderMemberIds: [player.memberId],
        metricId: "rank.average",
        qualityStatus: "ok",
        targetCount: 12,
        value: 1.75,
      },
    ],
    histograms: {
      assets: {
        bins: [
          { index: 0, label: "-5〜-3", lowerInclusive: -5, upperExclusive: -2 },
          { index: 1, label: "-2〜0", lowerInclusive: -2, upperExclusive: 1 },
          { index: 2, label: "1〜19", lowerInclusive: 1, upperExclusive: 20 },
          { index: 3, label: "20〜37", lowerInclusive: 20, upperExclusive: 38 },
          { index: 4, label: "38〜56", lowerInclusive: 38, upperExclusive: 57 },
          { index: 5, label: "57〜74", lowerInclusive: 57, upperExclusive: 75 },
          { index: 6, label: "75以上", lowerInclusive: 75, upperExclusive: null },
        ],
        series: [{ counts: [1, 1, 1, 0, 0, 0, 0], memberId: player.memberId }],
      },
      revenue: {
        bins: [
          { index: 0, label: "0〜0", lowerInclusive: 0, upperExclusive: 1 },
          { index: 1, label: "1〜9999", lowerInclusive: 1, upperExclusive: 10_000 },
        ],
        series: [{ counts: [1, 1], memberId: player.memberId }],
      },
    },
    matchDigest: {
      flagCounts: { close_finish: 1 },
      hiddenCount: 4,
      recent: [
        {
          assetGapFirstToLast: 120_000,
          assetGapFirstToSecond: 5_000,
          flags: ["close_finish"],
          heldEventId: "event-12",
          itemId: "match:match-12",
          matchId: "match-12",
          matchIndex: 12,
          matchNoInEvent: 4,
          playedAt: "2026-08-08T12:00:00.000Z",
          qualityStatus: "ok",
          revenueTopMemberIds: [player.memberId],
          totalGinjiCount: 1,
          winnerMemberId: player.memberId,
        },
      ],
      shownCount: 8,
      totalCount: 12,
    },
    matchNoInEvent: {
      entries: [
        {
          category: "regular",
          matchNoInEvent: 1,
          players: [
            {
              averageRank: 1.5,
              displayName: player.displayName,
              memberId: player.memberId,
              podiumRate: 1,
              qualityStatus: "ok",
              targetCount: 3,
            },
          ],
        },
      ],
    },
    metricsByPlayer: [
      {
        assets: { average: 150_000, max: 350_000, median: 130_000, min: 20_000 },
        denominator: 12,
        destination: {
          conversionDelta: 0.2,
          dependenceScore: 0.3,
          lowerTargetCount: 5,
          upperTargetCount: 7,
        },
        destinationOutcome: {
          lowDestination: outcome(4, 0.25),
          top: outcome(5, 0.6),
          zeroDestination: outcome(3, 0.2),
        },
        displayName: player.displayName,
        ginji: {
          count: 3,
          encounterMatches: 2,
          encounterRate: 0.17,
          maxInSingleMatch: 2,
          multiEncounterMatchCount: 1,
          resilienceAssetsAverage: 90_000,
          resilienceRankAverage: 2.5,
          resilienceRevenueAverage: 12_000,
        },
        lowerHalf: { count: 3, rate: 0.25 },
        memberId: player.memberId,
        nonRevenue: {
          highRevenueNoWinCount: 2,
          highRevenueNoWinRate: 0.4,
          highRevenueTopCount: 5,
          rankDelta: 0.1,
        },
        playOrder: {
          assetsDiff: 10_000,
          assetsIndex: 1.05,
          breakdown: [
            {
              assetsAverage: 170_000,
              matchCount: 3,
              playOrder: 1,
              qualityStatus: "ok",
              rankAverage: 1.5,
              revenueAverage: 20_000,
            },
          ],
          revenueDiff: 2_000,
          revenueIndex: 1.1,
        },
        podium: { count: 9, rate: 0.75 },
        qualityStatus: "ok",
        rank: { average: 1.75, distribution: rankCells(), standardDeviation: 0.8 },
        revenue: { average: 18_000, max: 45_000, median: 16_000 },
        revenueOutcome: {
          lowRevenue: outcome(4, 0.25),
          nonTopWinCount: 2,
          top: outcome(5, 0.6),
        },
      },
    ],
    momentumSwitch: [
      {
        afterFourth: momentum(2, 0.5, "strength"),
        afterLower: momentum(4, 0.5, "strength"),
        afterPodium: momentum(7, 0.14, "none"),
        cells: [
          {
            count: 1,
            itemId: "momentum:member_ponta:4:1",
            nextRank: 1,
            previousRank: 4,
            qualityStatus: "reference",
            rate: 0.5,
            relativeIntensity: "medium",
            targetCount: 2,
          },
        ],
        denominator: 12,
        displayName: player.displayName,
        memberId: player.memberId,
        transitionCount: 11,
      },
    ],
    performanceProfiles: {
      averageRankScoreMedian: 3.2,
      averageRevenueAssetRateMedian: 0.1,
      entries: [
        {
          averageRankScore: 3.25,
          averageRevenueAssetRate: 0.12,
          displayName: player.displayName,
          memberId: player.memberId,
          profileKind: "steady_leader",
          qualityStatus: "ok",
          rankStandardDeviation: 0.8,
          strategyKind: "property_focused",
        },
      ],
      rankStandardDeviationMedian: 0.9,
    },
    playOrderComparison: [
      {
        bestPlayOrder: 1,
        cells: [
          {
            itemId: "play-order:member_ponta:1",
            playOrder: 1,
            podiumRate: 1,
            qualityStatus: "ok",
            rankAverage: 1.5,
            relativeIntensity: "none",
            targetCount: 3,
          },
        ],
        displayName: player.displayName,
        memberId: player.memberId,
        signal: "visible",
        spread: 0.5,
        worstPlayOrder: 4,
      },
    ],
    players: [player],
    playerRadar: {
      basis: null,
      monitoring: null,
      evaluation: {
        ...radar,
        basisChecksum: null,
        sample: {
          ...radar.sample,
          matchCount: 12,
          heldEventCount: 3,
          quality: "reference",
          mapCounts: [{ mapMasterId: "map_east", matchCount: 12, displayName: "東日本編" }],
        },
      },
    },
    rankAnalysis: {
      crownCertainty: {
        bootstrapIterations: 128,
        leaderChangeCount: 8,
        shares: [{ memberId: player.memberId, share: 0.92 }],
        status: "ok",
        successfulIterations: 128,
      },
      foldScores: [],
      heldEventCount: 8,
      improvedFoldCount: 5,
      matchCount: 12,
      modelVersion: "rank-bt-v1",
      reasonCodes: [],
      requiredImprovedFoldCount: 4,
      status: "ok",
    },
    expectedRankGap: makeExpectedRankGap(),
    rankDistribution: [
      {
        cells: rankCells().map((cell) =>
          Object.assign({}, cell, {
            itemId: `rank-distribution:${player.memberId}:${cell.rank}`,
          }),
        ),
        displayName: player.displayName,
        memberId: player.memberId,
        qualityStatus: "ok",
        total: 12,
      },
    ],
    recentRanks: [
      {
        averageRank: 1.75,
        displayName: player.displayName,
        lowerHalfStreak: 0,
        memberId: player.memberId,
        podiumRate: 0.75,
        podiumStreak: 2,
        qualityStatus: "ok",
        rows: [
          {
            itemId: "recent-rank:member_ponta:match-12",
            matchId: "match-12",
            playedAt: "2026-08-08T12:00:00.000Z",
            rank: 1,
          },
        ],
        targetCount: 1,
        usedFallback: true,
        windowSize: 20,
        winStreak: 1,
      },
    ],
    revenueRankConversion: [
      {
        cells: [
          {
            count: 4,
            finalRank: 1,
            hasRevenueTie: false,
            itemId: "revenue-rank:member_ponta:1:1",
            rate: 0.8,
            relativeIntensity: "high",
            revenueRank: 1,
          },
        ],
        displayName: player.displayName,
        memberId: player.memberId,
      },
    ],
    schemaVersion: 8,
    scope,
    source: { gameTitleId: artifact.gameTitleId },
    strategyScatter: {
      points: [
        {
          assetRank: 1,
          itemId: "strategy-point:match-12:member_ponta",
          matchId: "match-12",
          matchIndex: 12,
          memberId: player.memberId,
          playedAt: "2026-08-08T12:00:00.000Z",
          rank: 1,
          revenueAssetRate: 0.12,
          revenueManYen: 25_000,
          revenueRank: 1,
          totalAssetsManYen: 210_000,
        },
      ],
    },
    summary: {
      averageRankSpread: 0.4,
      leaderMemberIds: [player.memberId],
      quality,
      rankSpreadSignal: "visible",
      totalGinjiCount: 3,
    },
    trends: [
      {
        kind: "rank_cumulative_average",
        memberId: player.memberId,
        points: [
          {
            index: 12,
            itemId: "trend:rank_cumulative_average:member_ponta:match-12",
            matchId: "match-12",
            playedAt: "2026-08-08T12:00:00.000Z",
            value: 1.75,
          },
        ],
      },
      {
        kind: "rank_cumulative_standard_deviation",
        memberId: player.memberId,
        points: [
          {
            index: 12,
            itemId: "trend:rank_cumulative_standard_deviation:member_ponta:match-12",
            matchId: "match-12",
            playedAt: "2026-08-08T12:00:00.000Z",
            value: 0.8,
          },
        ],
      },
      {
        kind: "podium_cumulative_rate",
        memberId: player.memberId,
        points: [
          {
            index: 12,
            itemId: "trend:podium_cumulative_rate:member_ponta:match-12",
            matchId: "match-12",
            playedAt: "2026-08-08T12:00:00.000Z",
            value: 0.75,
          },
        ],
      },
      {
        kind: "lower_half_cumulative_rate",
        memberId: player.memberId,
        points: [
          {
            index: 12,
            itemId: "trend:lower_half_cumulative_rate:member_ponta:match-12",
            matchId: "match-12",
            playedAt: "2026-08-08T12:00:00.000Z",
            value: 0.25,
          },
        ],
      },
      {
        kind: "ginji_cumulative_count",
        memberId: player.memberId,
        points: [
          {
            index: 12,
            itemId: "trend:ginji_cumulative_count:member_ponta:match-12",
            matchId: "match-12",
            playedAt: "2026-08-08T12:00:00.000Z",
            value: 3,
          },
        ],
      },
    ],
  });
}

export function reviewMatch(matchIndex: number, rank: 1 | 2 | 3 | 4, value: number) {
  return {
    matchId: `match-${matchIndex}`,
    matchIndex,
    playedAt: `2026-07-${String(matchIndex).padStart(2, "0")}T12:00:00.000Z`,
    rank,
    value,
  };
}

function reviewCounts(favorable: number, tied: number, unfavorable: number) {
  return { favorable, tied, unfavorable, total: favorable + tied + unfavorable };
}

function missingPodiumComparison(
  category: SeriesAnalysisPlaybookUncompared["category"],
  reason: SeriesAnalysisPlaybookUncompared["reason"],
  positiveCount: number | null,
  negativeCount: number | null,
): SeriesAnalysisPlaybookUncompared {
  return { category, split: "podium", playOrder: null, positiveCount, negativeCount, reason };
}

function reviewUncompared(comparisons: readonly SeriesAnalysisPlaybookComparison[] = []) {
  return [
    missingPodiumComparison("assets", "one_sided", 0, 3),
    missingPodiumComparison("playOrder", "insufficient_orders", null, null),
    missingPodiumComparison("ginji", "too_few", 1, 1),
    missingPodiumComparison("recovery", "one_sided", 3, 0),
    missingPodiumComparison("destinationPositive", "one_sided", 6, 0),
  ].filter(({ category }) => !comparisons.some((comparison) => comparison.category === category));
}

function weakDestinationComparison(): SeriesAnalysisPlaybookComparison {
  const comparison = secondaryComparison("destination");
  comparison.status = "weak_symptom";
  comparison.symptomDifference = 0;
  comparison.classification = null;
  comparison.eventSupport = null;
  comparison.examples = null;
  for (const metric of comparison.metrics) metric.decision = "weak_symptom";
  return comparison;
}

export function makeSeriesAnalysisReview(): SeriesComparisonReviewV3 {
  return {
    artifact: analysisArtifact,
    baseline: { matchCount: 12, playerCount: 1, qualityStatus: "ok" },
    commonPlaybookTopics: [],
    dataQuality: { items: [], summary: quality },
    playbookByPlayer: [
      {
        comparisons: [
          {
            category: "revenue",
            classification: "verify",
            eventCount: 3,
            eventSupport: "consistent",
            examples: {
              supporting: { positive: reviewMatch(1, 1, 2), negative: reviewMatch(3, 3, 0) },
              counter: { positive: reviewMatch(4, 1, 1), negative: reviewMatch(7, 2, 2) },
            },
            metrics: [
              {
                decision: "selected",
                effectEstimate: 0.5,
                eventDirections: reviewCounts(1, 0, 1),
                metricId: "playbook.driver.destinationCount",
                minimumEffect: 0.3,
                negativeMean: 1,
                pairs: reviewCounts(4, 1, 1),
                positiveMean: 7 / 3,
                withinEventEffect: 0,
                withinEventPairs: reviewCounts(1, 0, 1),
              },
              {
                decision: "tie_break",
                effectEstimate: 0.5,
                eventDirections: reviewCounts(1, 1, 0),
                metricId: "playbook.driver.minusStationAvoidance",
                minimumEffect: 0.5,
                negativeMean: 1.5,
                pairs: reviewCounts(3, 3, 0),
                positiveMean: 1,
                withinEventEffect: 0.5,
                withinEventPairs: reviewCounts(1, 1, 0),
              },
              {
                decision: "below_threshold",
                effectEstimate: 1 / 6,
                eventDirections: reviewCounts(0, 1, 1),
                metricId: "playbook.driver.cardShopCount",
                minimumEffect: 0.5,
                negativeMean: 1,
                pairs: reviewCounts(3, 1, 2),
                positiveMean: 4 / 3,
                withinEventEffect: -0.5,
                withinEventPairs: reviewCounts(0, 1, 1),
              },
            ],
            negative: { count: 2, ginjiOnly: 0, minusOnly: 2, both: 0 },
            playOrder: null,
            positive: { count: 3, ginjiOnly: 0, minusOnly: 3, both: 0 },
            sharedWithRepresentative: null,
            split: "win",
            status: "primary",
            symptomDifference: 4 / 15,
          },
          {
            category: "accident",
            classification: "reproduce",
            eventCount: 4,
            eventSupport: "consistent",
            examples: {
              supporting: { positive: reviewMatch(7, 2, 2), negative: reviewMatch(10, 4, 0) },
              counter: null,
            },
            metrics: [
              {
                decision: "weaker",
                effectEstimate: 1 / 3,
                eventDirections: reviewCounts(2, 0, 1),
                metricId: "playbook.driver.revenueRankScore",
                minimumEffect: 0.3,
                negativeMean: 3,
                pairs: reviewCounts(10, 0, 5),
                positiveMean: 1.8,
                withinEventEffect: 0.5,
                withinEventPairs: reviewCounts(3, 0, 1),
              },
              {
                decision: "selected",
                effectEstimate: 0.8,
                eventDirections: reviewCounts(2, 1, 0),
                metricId: "playbook.driver.destinationCount",
                minimumEffect: 0.3,
                negativeMean: 0,
                pairs: reviewCounts(12, 3, 0),
                positiveMean: 1.8,
                withinEventEffect: 0.75,
                withinEventPairs: reviewCounts(3, 1, 0),
              },
            ],
            negative: { count: 3, ginjiOnly: 1, minusOnly: 2, both: 0 },
            playOrder: null,
            positive: { count: 5, ginjiOnly: 1, minusOnly: 4, both: 0 },
            sharedWithRepresentative: 5,
            split: "podium",
            status: "related",
            symptomDifference: 5 / 24,
          },
          weakDestinationComparison(),
        ],
        uncompared: reviewUncompared(),
        player,
        primaryCard: {
          actionAdviceScore: 0.64,
          actionHypothesis: "収益先行時は目的地0回で終えない。",
          avoidAction: "収益だけで安全と見ない。",
          cardId: "playbook:member_ponta:revenue",
          category: "revenue",
          classification: "verify",
          conditionCoverage: { distinctMatchCount: 8, overlappingMatchCount: 5 },
          dataReason: "収益上位5戦のうち2戦は勝ち切れていません。",
          evidence: [
            {
              denominator: 12,
              label: "条件内と本人基準の差",
              metricId: "playbook.revenue.winRateDifference",
              qualityStatus: "reference",
              stabilityBand: "low",
              targetCount: 5,
              unit: "rate",
              value: 0.266667,
            },
            {
              confidenceHigh: null,
              confidenceLow: null,
              denominator: 5,
              effectEstimate: 0.5,
              label: "目的地回数差",
              method: null,
              metricId: "playbook.driver.destinationCount",
              qualityStatus: "reference",
              stabilityBand: "low",
              targetCount: 5,
              stability: null,
              supportCount: 2,
              unit: "count",
              value: 1.333333,
            },
          ],
          evidenceStrength: "low",
          heading: "収益先行時の目的地",
          plainReason: "収益だけでは順位を取り切れない試合があります。",
          postMatchCheck: "収益上位時に目的地への到着回数と勝てたかを振り返る。",
          qualityStatus: "reference",
          recommendedAction: "目的地への到着を優先する。",
          relatedCategories: ["accident"],
          stabilityBand: "low",
          supportCount: 2,
          targetCount: 5,
          triggerCondition: "収益で上位だが目的地到着がないとき。",
        },
        secondaryCards: [],
      },
    ],
    schemaVersion: 7,
    scope,
  };
}

const fourPlayerReviewPlayers = [
  { displayName: "いーゆー", memberId: "member_eu" },
  { displayName: "ぽんた", memberId: "member_ponta" },
  { displayName: "あかねまみ", memberId: "member_akane_mami" },
  { displayName: "おーたか", memberId: "member_otaka" },
] as const;
const secondaryReviewCategories = ["destination", "recovery"] as const;

function secondaryComparison(
  category: (typeof secondaryReviewCategories)[number],
): SeriesAnalysisPlaybookComparison {
  const useRank = category === "destination";
  return {
    category,
    classification: "verify",
    eventCount: useRank ? 4 : 3,
    eventSupport: useRank ? "consistent" : "small_group",
    examples: {
      supporting: {
        positive: reviewMatch(11, 2, useRank ? 3 : 0),
        negative: useRank ? reviewMatch(10, 4, 4) : reviewMatch(3, 3, 1),
      },
      counter: useRank ? { positive: reviewMatch(11, 2, 3), negative: reviewMatch(3, 3, 1) } : null,
    },
    metrics: [
      {
        decision: useRank ? "selected" : "non_positive",
        effectEstimate: useRank ? 0.5 : -1,
        eventDirections: useRank ? reviewCounts(1, 0, 0) : reviewCounts(0, 0, 0),
        metricId: "playbook.driver.revenueRankScore",
        minimumEffect: 0.5,
        negativeMean: useRank ? 3.25 : 1,
        pairs: useRank ? reviewCounts(6, 0, 2) : reviewCounts(0, 0, 3),
        positiveMean: 2.5,
        withinEventEffect: useRank ? 1 : null,
        withinEventPairs: useRank ? reviewCounts(1, 0, 0) : reviewCounts(0, 0, 0),
      },
      {
        decision: useRank ? "tie_break" : "selected",
        effectEstimate: useRank ? 0.5 : 2 / 3,
        eventDirections: useRank ? reviewCounts(1, 0, 0) : reviewCounts(0, 0, 0),
        metricId: "playbook.driver.minusStationAvoidance",
        minimumEffect: 0.5,
        negativeMean: useRank ? 0.5 : 1,
        pairs: useRank ? reviewCounts(4, 4, 0) : reviewCounts(2, 1, 0),
        positiveMean: useRank ? 0 : 1 / 3,
        withinEventEffect: useRank ? 1 : null,
        withinEventPairs: useRank ? reviewCounts(1, 0, 0) : reviewCounts(0, 0, 0),
      },
      {
        decision: useRank ? "below_threshold" : "tie_break",
        effectEstimate: useRank ? 0.25 : 2 / 3,
        eventDirections: useRank ? reviewCounts(0, 1, 0) : reviewCounts(0, 0, 0),
        metricId: "playbook.driver.cardShopCount",
        minimumEffect: useRank ? 0.3 : 0.5,
        negativeMean: useRank ? 0.75 : 0,
        pairs: useRank ? reviewCounts(2, 6, 0) : reviewCounts(2, 1, 0),
        positiveMean: useRank ? 1 : 2 / 3,
        withinEventEffect: useRank ? 0 : null,
        withinEventPairs: useRank ? reviewCounts(0, 1, 0) : reviewCounts(0, 0, 0),
      },
    ],
    negative: useRank
      ? { count: 4, ginjiOnly: 1, minusOnly: 2, both: 0 }
      : { count: 1, ginjiOnly: 0, minusOnly: 1, both: 0 },
    playOrder: null,
    positive: useRank
      ? { count: 2, ginjiOnly: 1, minusOnly: 0, both: 0 }
      : { count: 3, ginjiOnly: 1, minusOnly: 1, both: 0 },
    sharedWithRepresentative: null,
    split: "podium",
    status: "secondary",
    symptomDifference: useRank ? -2 / 3 : 7 / 12,
  };
}

export function makeFourPlayerSeriesAnalysisReview(): SeriesComparisonReviewV3 {
  const response = makeSeriesAnalysisReview();
  const sourceEntry = response.playbookByPlayer[0];
  const sourceCard = sourceEntry?.primaryCard;
  if (!sourceEntry || !sourceCard) throw new Error("review fixture requires a primary card");

  response.baseline.playerCount = fourPlayerReviewPlayers.length;
  response.playbookByPlayer = fourPlayerReviewPlayers.map((fixturePlayer) => {
    const { displayName, memberId } = fixturePlayer;
    const primaryCard = structuredClone(sourceCard);
    primaryCard.cardId = `playbook:${memberId}:primary`;
    const comparisons = structuredClone(
      sourceEntry.comparisons.filter((item) => item.category !== "destination"),
    );
    const secondaryCards = secondaryReviewCategories.map((category, index) => {
      const comparison = secondaryComparison(category);
      comparisons.push(comparison);
      const selected = comparison.metrics.find((metric) => metric.decision === "selected");
      if (!selected) throw new Error("secondary fixture requires a selected metric");
      const card = structuredClone(sourceCard);
      const useRank = selected.metricId === "playbook.driver.revenueRankScore";
      card.cardId = `playbook:${memberId}:secondary:${index + 1}`;
      card.category = category;
      card.actionHypothesis = `${displayName}の補助仮説${index + 1}。`;
      card.heading = card.actionHypothesis;
      card.relatedCategories = [];
      card.targetCount = useRank ? 6 : 4;
      card.supportCount = useRank ? 2 : 1;
      card.conditionCoverage = { distinctMatchCount: card.targetCount, overlappingMatchCount: 0 };
      card.triggerCondition = useRank ? "目的地に着けていないとき。" : "前戦が下位のとき。";
      card.recommendedAction = useRank ? "物件購入で収益順位を守る。" : "マイナス駅を避ける。";
      card.avoidAction = "移動距離だけで経路を選ぶこと。";
      card.dataReason = "少数の試合に左右される可能性があります。";
      card.postMatchCheck = "該当した試合で入賞できたかを振り返る。";
      card.evidence[0] = {
        ...card.evidence[0],
        label: "条件内と本人基準の差",
        metricId: `playbook.${category}.rankScoreDifference`,
        targetCount: card.targetCount,
        unit: "score",
        value: comparison.symptomDifference,
      };
      card.evidence[1] = {
        ...card.evidence[1],
        denominator: card.targetCount,
        effectEstimate: selected.effectEstimate,
        label: useRank ? "物件収益順位スコア差" : "マイナス駅の平均回数差（下位 − 入賞）",
        metricId: selected.metricId,
        supportCount: card.supportCount,
        targetCount: card.targetCount,
        unit: useRank ? "score" : "count",
        value: useRank ? 0.75 : 2 / 3,
      };
      return card;
    });
    return {
      comparisons,
      player: { displayName, memberId },
      primaryCard,
      secondaryCards,
      uncompared: reviewUncompared(comparisons),
    };
  });
  return response;
}

export function makeCommonTopicSeriesAnalysisReview(): SeriesComparisonReviewV3 {
  const response = makeFourPlayerSeriesAnalysisReview();
  const playerIds = response.playbookByPlayer.map((entry) => entry.player.memberId);
  response.commonPlaybookTopics = [
    {
      category: "playOrder",
      detail: "3人に共通する場面です。試す行動は人によって異なる場合があります。",
      heading: "平均順位が低い番手での立ち回り",
      playerIds: playerIds.slice(0, 3),
      topicId: "common:playOrder",
    },
    {
      category: "accident",
      detail: "4人に共通する場面です。試す行動は人によって異なる場合があります。",
      heading: "事故後の入賞圏維持",
      playerIds,
      topicId: "common:accident",
    },
  ];
  for (const [index, entry] of response.playbookByPlayer.entries()) {
    const { primaryCard, secondaryCards, comparisons } = entry;
    const accident = comparisons.find((item) => item.category === "accident");
    if (!primaryCard || !accident) throw new Error("missing accident fixture");
    if (index < 2) {
      // Reuse two different actions already present in the individual cards.
      const category = index === 0 ? "recovery" : "destination";
      const card = secondaryCards.find((item) => item.category === category);
      const comparison = comparisons.find((item) => item.category === category);
      if (!card || !comparison) throw new Error("missing secondary fixture");
      comparison.category = "playOrder";
      comparison.playOrder = index === 0 ? 4 : 2;
      comparison.symptomDifference = index === 0 ? -0.25 : -2 / 3;
      card.category = "playOrder";
      card.heading =
        index === 0
          ? "4番手では、マイナス駅を避ける経路を選ぶ"
          : "2番手では、物件購入で収益順位を守る";
      card.actionHypothesis = card.heading;
      card.triggerCondition = `${comparison.playOrder}番手で始まったとき。`;
      card.evidence[0].metricId = "playbook.playOrder.rankScoreDifference";
      card.evidence[0].value = comparison.symptomDifference;
      if (index === 1) {
        const revenue = comparisons.find((item) => item.category === "revenue");
        if (!revenue) throw new Error("missing revenue fixture");
        revenue.status = "secondary";
        comparison.status = "primary";
        entry.primaryCard = card;
        secondaryCards[0] = primaryCard;
        comparisons.push(weakDestinationComparison());
      }
      entry.uncompared = reviewUncompared(comparisons);
      continue;
    }

    accident.status = "common";
    accident.sharedWithRepresentative = null;
    primaryCard.relatedCategories = [];
    primaryCard.conditionCoverage = {
      distinctMatchCount: primaryCard.targetCount,
      overlappingMatchCount: 0,
    };
    if (index === 2) {
      // The eight-game comparison also models a third action available only in the common topic.
      const order = structuredClone(accident);
      const [rank, visits] = order.metrics;
      if (!rank || !visits) throw new Error("missing accident metrics");
      comparisons.push({
        ...order,
        category: "playOrder",
        classification: "revise",
        playOrder: 3,
        symptomDifference: -5 / 24,
        examples: {
          supporting: { positive: reviewMatch(8, 2, 2), negative: reviewMatch(5, 3, 0) },
          counter: null,
        },
        metrics: [
          rank,
          {
            decision: "non_positive",
            effectEstimate: -4 / 15,
            eventDirections: reviewCounts(1, 1, 1),
            metricId: "playbook.driver.minusStationAvoidance",
            minimumEffect: 0.3,
            negativeMean: 2 / 3,
            pairs: reviewCounts(2, 7, 6),
            positiveMean: 1,
            withinEventEffect: -0.25,
            withinEventPairs: reviewCounts(1, 1, 2),
          },
          { ...visits, metricId: "playbook.driver.cardShopCount" },
        ],
      });
      entry.uncompared = reviewUncompared(comparisons);
    }
  }
  return response;
}

export function makeSeriesAnalysisDrilldown(metricId: string): SeriesAnalysisDrilldownV3 {
  const common = { artifact: analysisArtifact, player, schemaVersion: 4 as const, scope };
  if (metricId === "playOrder.rankHistory") {
    return {
      ...common,
      payload: {
        kind: "play_order_rank_history",
        rows: [
          {
            baselineDelta: -0.25,
            baselineRankAverage: 1.75,
            lowerHalfCount: 0,
            lowerHalfRate: 0,
            playOrder: 1,
            podiumCount: 3,
            podiumRate: 1,
            qualityStatus: "ok",
            rankAverage: 1.5,
            rankDistribution: rankCells(),
            targetCount: 3,
          },
        ],
        seriesByPlayOrder: [
          {
            changeDirection: "improved",
            cumulativeAverageRank: 1.5,
            heldEventId: "event-12",
            itemId: "play-order-history:match-12",
            matchId: "match-12",
            matchIndex: 12,
            matchNoInEvent: 4,
            occurrenceIndex: 3,
            playOrder: 1,
            playedAt: "2026-08-08T12:00:00.000Z",
            previousCumulativeAverageRank: 2,
            rank: 1,
          },
        ],
        summary: {
          bestPlayOrder: 1,
          bestPlayOrderAverageRank: 1.5,
          countsByPlayOrder: [
            { matchCount: 3, playOrder: 1 },
            { matchCount: 3, playOrder: 2 },
            { matchCount: 3, playOrder: 3 },
            { matchCount: 3, playOrder: 4 },
          ],
          currentAverageRank: 1.75,
          qualityStatus: "ok",
          spread: 1.25,
          targetCount: 12,
          worstPlayOrder: 4,
          worstPlayOrderAverageRank: 2.75,
        },
      },
    };
  }
  if (metricId === "expectedRankGap.evidence") {
    return {
      ...common,
      payload: {
        above: [
          evidenceRow({
            actualRank: 1,
            expectedRank: 2.5,
            matchIndex: 12,
            note: "売り場で現金を作って逃げ切った",
          }),
          evidenceRow({ actualRank: 2, expectedRank: 3, matchIndex: 7, note: null }),
        ],
        below: [evidenceRow({ actualRank: 4, expectedRank: 2.25, matchIndex: 9, note: null })],
        kind: "expected_rank_gap_evidence",
        summary: { aboveCount: 2, belowCount: 1, matchCount: 12, status: "ok" },
      },
    };
  }
  return {
    ...common,
    payload: {
      eventRows: [
        {
          changeDirection: "improved",
          cumulativeAverageAfter: 1.75,
          cumulativeAverageBefore: 2,
          cumulativeAverageDelta: -0.25,
          eventAverageRank: 1.5,
          eventAverageRankDelta: -0.5,
          eventRankDelta: -1,
          firstPlayedAt: "2026-08-08T12:00:00.000Z",
          heldEventId: "event-12",
          matchCount: 4,
          ranks: [2, 2, 1, 1],
        },
      ],
      kind: "rank_average_history",
      matchRows: [
        {
          changeDirection: "improved",
          cumulativeAverageRank: 1.75,
          cumulativeAverageRankDelta: -0.05,
          heldEventId: "event-12",
          itemId: "rank-history:match-12",
          matchId: "match-12",
          matchIndex: 12,
          matchNoInEvent: 4,
          playedAt: "2026-08-08T12:00:00.000Z",
          previousRank: 2,
          rank: 1,
          rankDelta: -1,
        },
      ],
      summary: {
        averageRankDeltaFromFirst: -0.25,
        currentAverageRank: 1.75,
        latestHeldEventAverageRankDelta: -0.25,
        qualityStatus: "ok",
        targetCount: 12,
      },
    },
  };
}

export function makeSeriesAnalysisMatchContext(): SeriesAnalysisMatchContextV3 {
  return {
    artifact: analysisArtifact,
    inclusion: { sourceMatchRevision: "1", status: "included" },
    match: {
      ownerMemberId: player.memberId,
      features: [
        {
          evidence: [],
          featureCode: "close_finish",
          memberIds: [],
          priority: 10,
          source: "match",
          tone: "neutral",
        },
      ],
      focusedItemIds: [
        "rank-distribution:member_ponta:1",
        "play-order:member_ponta:1",
        "recent-rank:member_ponta:match-12",
        "strategy-point:match-12:member_ponta",
        "revenue-rank:member_ponta:1:1",
        "momentum:member_ponta:4:1",
        "card-shop:member_ponta:destination_with_shop",
        "trend:rank_cumulative_average:member_ponta:match-12",
        "trend:rank_cumulative_standard_deviation:member_ponta:match-12",
        "trend:podium_cumulative_rate:member_ponta:match-12",
        "trend:lower_half_cumulative_rate:member_ponta:match-12",
        "trend:ginji_cumulative_count:member_ponta:match-12",
        "match:match-12",
      ],
      matchIndex: 12,
      playedAt: "2026-08-08T12:00:00.000Z",
      players: [
        {
          cumulativeAverageAfter: 1.75,
          cumulativeAverageBefore: 1.82,
          cumulativeAverageDelta: -0.07,
          cumulativeAverageDirection: "improved",
          displayName: player.displayName,
          memberId: player.memberId,
          previousRank: 2,
          rank: 1,
          revenueAssetRate: 0.12,
          revenueManYen: 25_000,
          revenueRank: 1,
          totalAssetsManYen: 210_000,
        },
      ],
    },
    matchId: "match-12",
    schemaVersion: 1,
    scope,
  };
}

export function makeFourPlayerSeriesAnalysisMatchContext({
  matchId = "match-12",
  matchIndex = 12,
  ownerMemberId = "member_ponta",
}: {
  matchId?: string;
  matchIndex?: number;
  ownerMemberId?: string;
} = {}): SeriesAnalysisMatchContextV3 {
  const context = makeSeriesAnalysisMatchContext();
  const match = context.match;
  const first = match?.players[0];
  if (!match || !first) throw new Error("Missing match context fixture.");
  return {
    ...context,
    matchId,
    match: {
      ...match,
      matchIndex,
      ownerMemberId,
      players: fourPlayerReviewPlayers.map((member, index) =>
        Object.assign({}, first, member, { rank: index + 1 }),
      ),
    },
  };
}

export function makeSeriesAnalysisExcludedMatchContext(
  status: "match_changed_since_artifact" | "not_in_artifact" | "not_in_scope",
  matchId = "match-12",
): SeriesAnalysisMatchContextV3 {
  return {
    artifact: analysisArtifact,
    inclusion: { status },
    match: null,
    matchId,
    schemaVersion: 1,
    scope: { displayName: scope.displayName, kind: scope.kind },
  };
}

export function makeSeriesAnalysisAdminOverview(): SeriesAnalysisAdminOverview {
  return {
    globalExecution: {
      activeCampaignCount: 0,
      latestActiveCampaign: null,
      oldestQueuedAt: null,
      queuedTitleCount: 0,
      runningCount: 0,
    },
    recentJobs: [
      {
        algorithmVersion: analysisArtifact.algorithmVersion,
        attemptCount: 1,
        coalescedTriggers: [],
        elapsedMilliseconds: 1234,
        finishedAt: analysisArtifact.publishedAt,
        firstManualRequester: null,
        gameTitleId: analysisArtifact.gameTitleId,
        gameTitleName: "桃太郎電鉄2",
        inputRevision: "12",
        jobId: "job-1",
        leaseRecoveryCount: 0,
        manualRequestCount: 0,
        queueWaitMilliseconds: 100,
        requestedAt: "2026-08-09T01:00:00.000Z",
        requestedBy: "system",
        resultDisposition: "published",
        safeFailureCode: null,
        startedAt: "2026-08-09T01:00:01.000Z",
        status: "succeeded",
        transientRetryCount: 0,
        trigger: "match_mutation",
      },
    ],
    schemaVersion: 1,
    selectedTitle: {
      gameTitleId: analysisArtifact.gameTitleId,
      gameTitleName: "桃太郎電鉄2",
      pendingManualRun: null,
      status: makeSeriesAnalysisStatus(),
    },
    titleOptions: [
      {
        confirmedMatchCount: 12,
        gameTitleId: analysisArtifact.gameTitleId,
        gameTitleName: "桃太郎電鉄2",
      },
    ],
  };
}

function rankCells() {
  return [1, 2, 3, 4].map((rank) => ({
    count: rank === 1 ? 6 : 2,
    rank,
    rate: rank === 1 ? 0.5 : 1 / 6,
  }));
}

function outcome(targetCount: number, winRate: number) {
  return {
    lowerHalfCount: 1,
    lowerHalfRate: 0.2,
    podiumCount: targetCount - 1,
    podiumRate: 0.8,
    qualityStatus: "ok" as const,
    rankDistribution: rankCells(),
    targetCount,
    winCount: Math.round(targetCount * winRate),
    winRate,
  };
}

function momentum(targetCount: number, rate: number, signal: "none" | "risk" | "strength") {
  return {
    baselineRate: 0.5,
    deltaFromBaseline: rate - 0.5,
    qualityStatus: "ok" as const,
    rate,
    signal,
    successCount: Math.round(targetCount * rate),
    targetCount,
  };
}

type GapSummaryFixture = SeriesComparisonAggregate["expectedRankGap"]["players"][number];

function gapSummary(
  count: number,
  denominator: number,
  expectedRank: number | null,
  averageRank: number | null,
  signal: "trend" | "hint" | "chance" | null,
  band: number | null,
): Omit<GapSummaryFixture, "memberId" | "displayName"> {
  return {
    averageRank,
    band,
    count,
    expectedRank,
    meanGap: expectedRank === null || averageRank === null ? null : expectedRank - averageRank,
    quality: count === 0 ? "no_target" : count < 3 ? "reference" : "ok",
    share: count / denominator,
    signal,
  };
}

/** A judged 12-match scope: the card shop's top level is a trend and carries its background. */
export function makeExpectedRankGap(): SeriesComparisonAggregate["expectedRankGap"] {
  const level = (
    minimumCount: number,
    maximumCount: number | null,
    overall: ReturnType<typeof gapSummary>,
    mine: ReturnType<typeof gapSummary>,
  ) => ({
    byPlayer: [{ ...mine, displayName: player.displayName, memberId: player.memberId }],
    maximumCount,
    minimumCount,
    overall,
  });
  const quiet = (item: "card_station" | "plus_station") => ({
    background: null,
    conclusion: "順位との結び付きは見られない",
    item,
    levels: [
      level(
        0,
        0,
        gapSummary(16, 48, 2.5, 2.48, "chance", 0.2),
        gapSummary(4, 12, 2.5, 2.4, "chance", 0.3),
      ),
      level(
        1,
        1,
        gapSummary(16, 48, 2.5, 2.52, "chance", 0.2),
        gapSummary(4, 12, 2.5, 2.6, "chance", 0.3),
      ),
      level(
        2,
        null,
        gapSummary(16, 48, 2.5, 2.5, "chance", 0.2),
        gapSummary(4, 12, 2.5, 2.5, "chance", 0.3),
      ),
    ],
  });
  const rare = (item: "ginji" | "minus_station") => ({
    background: null,
    conclusion: "順位との結び付きは見られない",
    item,
    levels: [
      level(
        0,
        0,
        gapSummary(46, 48, 2.5, 2.49, "chance", 0.05),
        gapSummary(11, 12, 2.5, 2.45, "chance", 0.1),
      ),
      level(
        1,
        null,
        gapSummary(2, 48, 2.5, 2.75, null, null),
        gapSummary(1, 12, 2.5, 3, null, null),
      ),
    ],
  });
  return {
    hasMergedLayers: true,
    items: [
      {
        background: {
          rows: [
            {
              levelIndex: 0,
              values: [
                { marked: false, value: 0.001 },
                { marked: false, value: -1200 },
                { marked: true, value: 0.4 },
                { marked: false, value: 0.1 },
                { marked: false, value: 0 },
                { marked: false, value: 0.01 },
              ],
            },
            {
              levelIndex: 2,
              values: [
                { marked: false, value: -0.002 },
                { marked: false, value: 2400 },
                { marked: false, value: -0.2 },
                { marked: false, value: -0.1 },
                { marked: false, value: 0 },
                { marked: false, value: -0.01 },
              ],
            },
          ],
          summary: "物件収益のシェアに差は見られない。0回の試合はプラス駅が多い",
          variables: [
            "revenue_share",
            "total_assets",
            "plus_station",
            "card_station",
            "minus_station",
            "ginji",
          ],
        },
        conclusion: "0回は見込みより下位、2回以上は上位の傾向",
        item: "card_shop",
        levels: [
          level(
            0,
            0,
            gapSummary(20, 48, 2.45, 2.7, "trend", 0.1),
            gapSummary(6, 12, 2.5, 2.9, "hint", 0.35),
          ),
          level(
            1,
            1,
            gapSummary(18, 48, 2.5, 2.45, "chance", 0.12),
            gapSummary(4, 12, 2.5, 2.5, "chance", 0.4),
          ),
          level(
            2,
            null,
            gapSummary(10, 48, 2.6, 2.2, "trend", 0.2),
            gapSummary(2, 12, 2.5, 2, null, null),
          ),
        ],
      },
      quiet("plus_station"),
      quiet("card_station"),
      rare("minus_station"),
      rare("ginji"),
    ],
    layers: [
      { count: 12, destinationLevels: [0, 1, 2], expectedRank: 1.5, revenueRank: 1 },
      { count: 12, destinationLevels: [0, 1], expectedRank: 2.25, revenueRank: 2 },
      { count: 12, destinationLevels: [0], expectedRank: 2.75, revenueRank: 3 },
      { count: 12, destinationLevels: [0], expectedRank: 3.5, revenueRank: 4 },
    ],
    matchCount: 12,
    permutationCount: 2000,
    players: [
      {
        ...gapSummary(12, 12, 2.5, 2.65, "trend", 0.12),
        displayName: player.displayName,
        memberId: player.memberId,
      },
    ],
    reasonCodes: [],
    status: "ok",
  };
}

function evidenceRow({
  actualRank,
  expectedRank,
  matchIndex,
  note,
}: {
  actualRank: 1 | 2 | 3 | 4;
  expectedRank: number;
  matchIndex: number;
  note: string | null;
}) {
  return {
    actualRank,
    evidence: unexpectedEvidence(),
    expectedRank,
    gap: expectedRank - actualRank,
    heldEventId: `event-${matchIndex}`,
    matchId: `match-${matchIndex}`,
    matchIndex,
    matchNoInEvent: 1,
    note,
    playedAt: "2026-08-08T12:00:00.000Z",
    revenueRank: 2 as const,
  };
}

function unexpectedEvidence() {
  return {
    cardShopCount: 1,
    cardStationCount: 2,
    destinationCount: 1,
    ginjiCount: 0,
    minusStationCount: 1,
    plusStationCount: 3,
    revenueManYen: 25_000,
  };
}

/** Hand-calculated MOM-3 example: two games with owner A, one with B; C and D have none. */
export function makeOwnerComparisonAggregate(): SeriesComparisonAggregate {
  const members = [
    { memberId: "member_ponta", displayName: "ぽんた" },
    { memberId: "member_akane_mami", displayName: "あかねまみ" },
    { memberId: "member_otaka", displayName: "おたか" },
    { memberId: "member_eu", displayName: "EU" },
  ];
  const ranks = [
    [1, 3, 4],
    [2, 1, 3],
    [3, 4, 2],
    [4, 2, 1],
  ];
  return {
    ...makeSeriesAnalysisAggregate(),
    scope: { ...scope, matchCount: 3 },
    ownerComparison: {
      recordedOwnerCount: 2,
      owners: members.map((member, index) => ({
        memberId: member.memberId,
        displayName: member.displayName,
        targetCount: index === 0 ? 2 : index === 1 ? 1 : 0,
        qualityStatus: index < 2 ? "reference" : "no_target",
      })),
      rows: members.map(({ memberId, displayName }, index) => ({
        memberId,
        displayName,
        cells: members.map((owner, ownerIndex) => {
          const observed =
            ownerIndex === 0
              ? ranks[index]!.slice(0, 2)
              : ownerIndex === 1
                ? ranks[index]!.slice(2)
                : [];
          const count = observed.length;
          return {
            ownerMemberId: owner.memberId,
            rank: {
              average: count ? observed.reduce((sum, rank) => sum + rank, 0) / count : null,
              distribution: [1, 2, 3, 4].map((rank) => ({
                rank,
                count: observed.filter((value) => value === rank).length,
                rate: count ? observed.filter((value) => value === rank).length / count : null,
              })),
            },
            assets: { average: count ? 100 : null },
            revenue: { average: count ? 10 : null },
            destination: {
              count: ownerIndex === 0 ? 2 : 0,
              average: count ? (ownerIndex === 0 ? 1 : 0) : null,
            },
            ginji: {
              count: ownerIndex === 0 ? 3 : 0,
              average: count ? (ownerIndex === 0 ? 1.5 : 0) : null,
              encounterMatches: ownerIndex === 0 ? 1 : 0,
              encounterRate: count ? (ownerIndex === 0 ? 0.5 : 0) : null,
            },
          };
        }),
      })),
    },
  };
}
