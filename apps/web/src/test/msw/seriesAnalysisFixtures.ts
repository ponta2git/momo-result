import type {
  SeriesAnalysisAdminOverview,
  SeriesAnalysisDrilldownV3,
  SeriesAnalysisMatchContextV3,
  SeriesAnalysisOptionsResponse,
  ReviewPlayer,
  ReviewReading,
  SeriesAnalysisStatusResponse,
  SeriesComparisonAggregate,
  SeriesComparisonReviewV3,
} from "@/shared/api/seriesAnalysis";
import type { SeriesAnalysisScopeStatus } from "@/shared/api/seriesPlayerRadar";
import { memberDisplayName } from "@/shared/domain/members";
import { makePlayerRadarEvaluation } from "@/test/msw/playerRadarFixtures";

export const analysisArtifact = {
  algorithmVersion: "series-analysis-v24",
  artifactId: "artifact-current",
  artifactSchemaVersion: 16,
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
    players: [{ ...player }],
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
        bootstrapIterations: 0,
        leaderChangeCount: 0,
        shares: [{ memberId: player.memberId, share: 0 }],
        status: "no_target",
        successfulIterations: 0,
      },
      foldScores: [],
      heldEventCount: 8,
      improvedFoldCount: 0,
      matchCount: 12,
      modelVersion: "rank-bt-v1",
      reasonCodes: ["insufficient_matches"],
      requiredImprovedFoldCount: 4,
      status: "no_target",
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
    scope: { ...scope },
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

const fourPlayerReviewPlayers = [
  { displayName: "いーゆー", memberId: "member_eu" },
  { displayName: "ぽんた", memberId: "member_ponta" },
  { displayName: "あかねまみ", memberId: "member_akane_mami" },
  { displayName: "おーたか", memberId: "member_otaka" },
] as const;

function arrivalFigure(others: number): NonNullable<ReviewReading["citations"][number]["figure"]> {
  return {
    metrics: [
      { metric: "D", decision: "selected", favorable: 3 * others - 6, tied: 3, unfavorable: 3 },
      {
        metric: "M",
        decision: "below_threshold",
        favorable: others,
        tied: others + 1,
        unfavorable: others - 1,
      },
      {
        metric: "S",
        decision: "non_positive",
        favorable: others - 1,
        tied: others,
        unfavorable: others + 1,
      },
    ],
    revenueRanks: [],
  };
}

export function setRevenueComparison(reading: ReviewReading) {
  const citation = reading.citations[0];
  const { answer } = reading;
  if (!citation || answer.status !== "proposal") throw new Error("Missing proposal");
  answer.observation = "目的地に着かなかった試合で、入賞したときは物件収益順位が上でした。";
  answer.evidence = ["H2"];
  for (const action of answer.actions) action.refs = ["H2"];
  reading.citations = [
    {
      id: "H2",
      label: "目的地への到着なし",
      comparison: "この条件に該当する試合で、物件収益順位の平均を比べます。",
      unit: "位",
      groups: [
        { label: "入賞", count: 4, mean: 1.5 },
        { label: "下位", count: 4, mean: 2.5 },
      ],
      examples: [],
      figure: {
        metrics: [
          { metric: "R", decision: "selected", favorable: 10, tied: 4, unfavorable: 2 },
          { metric: "M", decision: "non_positive", favorable: 6, tied: 5, unfavorable: 5 },
          { metric: "S", decision: "weaker", favorable: 9, tied: 3, unfavorable: 4 },
        ],
        revenueRanks: [
          { rank: 1, counts: [2, 0, 0, 1] },
          { rank: 2, counts: [1, 1, 1, 0] },
          { rank: 3.5, counts: [0, 0, 1, 1] },
        ],
      },
    },
  ];
}

function makeReading(readingId: string, tradeoff = false): ReviewReading {
  const refs = ["H1"];
  return {
    readingId,
    answer: {
      status: "proposal",
      presentation: tradeoff ? "tradeoff" : "branch",
      headline: tradeoff
        ? "近道に入る前に、赤マスの後に残る資金を考える"
        : "先着の見込みが変わるときにカードを切る",
      observation: "勝った試合では、ほかの試合より目的地への到着が多い傾向があります。",
      mechanism:
        "相手より先に到着できれば、自分が援助金を得るうえに、相手がその資金を使って物件を買う機会も減らせます。",
      reasoning: tradeoff
        ? "赤マスで資金を失うと、次の目的地を追うカードまで買えなくなるかもしれません。近道を急ぐ価値は、損をした後に何を買えるかで変わります。"
        : "相手に先着されれば目的地は変わります。距離を詰めても先着できないなら、次の目的地を追うためにカードを残す価値があります。",
      alternative:
        "移動手段に余裕があったからこそ、到着を重ねられたとも考えられます。代わりのカードが残るなら、今回の先着を優先しやすくなります。",
      question: tradeoff
        ? "相手が迫っています。赤マスに止まっても移動カードを買える余裕がありますか？"
        : "カードを使うと、相手の手番より先に目的地へ届きそうですか？",
      check: "到着回数と最終順位の関係を振り返ってみましょう。",
      limitations: "手札や経路は記録していないため、どの移動手段が有利だったかは分かりません。",
      evidence: refs,
      actions: [
        {
          when: tradeoff
            ? "赤マスのある近道なら先着を狙える"
            : "移動カードなら届きそうで、次の手番までに相手も先着を狙えるとき",
          goal: "優勝を狙う",
          choose: tradeoff
            ? "近道で目的地を狙う"
            : "売り場を見送り、移動カードで目的地へ向かいます。",
          benefit: "援助金を自分の物件購入に使えます。",
          concession: tradeoff
            ? "赤マスに止まると買い物の資金が減ります。"
            : "外すと次の移動手段が減ります。",
          watch: "相手の次の手番で先着されそうかを見ます。",
          switch: tradeoff
            ? "先着されたら、新しい目的地までの距離を見直します。"
            : "一人が離れても競う相手が残れば直行を続け、全員が離れたらカードを残します。",
          refs,
        },
        {
          when: tradeoff
            ? "赤マスのある近道なら先着を狙える"
            : "次の手番も残り、すぐに届きそうな相手がいないとき",
          goal: "下位を避ける",
          choose: tradeoff
            ? "青マスに止まれる道を選ぶ"
            : "カードを残し、通常のサイコロで目的地に近づきます。",
          benefit: "次の目的地を追う準備ができます。",
          concession: "相手に援助金を譲るかもしれません。",
          watch: "目的地に近い人と自分の位置を比べます。",
          switch: tradeoff
            ? "相手が遠回りしたら、先着できるか考え直します。"
            : "先着されそうで手持ちで届くなら、次の手番で移動カードを使います。",
          refs,
        },
      ],
    },
    citations: [
      {
        id: "H1",
        label: "物件収益順位が1.5位以内",
        figure: arrivalFigure(9),
        comparison: [
          "勝利した試合のほうが、目的地への平均到着回数が多くなっています。",
          "",
          "全12戦（3開催）のうち、優勝は3戦（25%）、2位は3戦（25%）、3・4位は6戦（50%）でした。",
          "同じ開催内で両群の試合を組み合わせました。優勝側が優位な組が多いのは2開催、逆は0開催、同数は1開催でした。",
          "開催を一つずつ除いても、平均到着回数の差の向きは変わりませんでした。",
        ].join("\n"),
        unit: "回",
        groups: [
          { label: "優勝", count: 3, mean: 7 / 3 },
          { label: "優勝以外", count: 9, mean: 1 },
        ],
        examples: [
          {
            kind: "support",
            matchId: "match-7",
            matchIndex: 7,
            playedAt: "2026-07-07T12:00:00.000Z",
            rank: 1,
            value: 3,
            opponentRank: null,
            opponentValue: null,
          },
          {
            kind: "counter",
            matchId: "match-10",
            matchIndex: 10,
            playedAt: "2026-07-10T12:00:00.000Z",
            rank: 4,
            value: 3,
            opponentRank: null,
            opponentValue: null,
          },
        ],
      },
    ],
  };
}

export function makeSeriesAnalysisReview(): SeriesComparisonReviewV3 {
  return {
    artifact: { ...analysisArtifact },
    scope: { ...scope },
    schemaVersion: 8,
    players: [{ ...player, status: "ready", current: makeReading("sample"), previous: null }],
  };
}

export function makeFourPlayerSeriesAnalysisReview(): SeriesComparisonReviewV3 {
  const response = makeSeriesAnalysisReview();
  response.players = fourPlayerReviewPlayers.map((person, index): ReviewPlayer => {
    const reading = makeReading(`sample-${person.memberId}`, index === 1);
    if (index === 2) {
      reading.answer = {
        status: "hold",
        hold: "この条件では勝利した試合がなく、勝利時との比較ができません。",
        holdRefs: ["arrival"],
        check: "次に目的地へ到着した試合の順位を確認しましょう。",
      };
      reading.citations = [
        {
          id: "arrival",
          label: "目的地への到着回数",
          comparison: "勝利した試合とそれ以外の試合",
          unit: "回",
          groups: [
            { label: "勝利", count: 0, mean: null },
            { label: "非勝利", count: 12, mean: 1 },
          ],
          examples: [],
        },
      ];
    }
    if (index === 3) {
      return {
        ...person,
        status: "generating",
        current: null,
        previous: {
          artifact: {
            ...analysisArtifact,
            artifactId: "previous",
            inputRevision: "11",
            publishedAt: "2026-08-01T12:00:00.000Z",
          },
          matchCount: 11,
          reading: {
            ...reading,
            citations: reading.citations.map((c) => ({
              ...c,
              figure: arrivalFigure(8),
              comparison: "全11戦を最終順位で分けて、目的地への平均到着回数を比べました。",
              groups: [
                { label: "優勝", count: 3, mean: 7 / 3 },
                { label: "優勝以外", count: 8, mean: 1 },
              ],
            })),
          },
        },
      };
    }
    return { ...person, status: "ready", current: reading, previous: null };
  });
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
    schemaVersion: 2,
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
    schemaVersion: 2,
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
