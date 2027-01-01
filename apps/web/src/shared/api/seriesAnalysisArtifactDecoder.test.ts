// @vitest-environment node

import { describe, expect, it } from "vitest";

import { decodeSeriesAnalysisArtifact } from "@/shared/api/seriesAnalysisArtifactDecoder";
import {
  makeOwnerComparisonAggregate,
  makeFourPlayerSeriesAnalysisReview,
  makeSeriesAnalysisAggregate,
  makeSeriesAnalysisDrilldown,
  makeSeriesAnalysisExcludedMatchContext,
  makeSeriesAnalysisMatchContext,
  makeSeriesAnalysisReview,
} from "@/test/msw/seriesAnalysisFixtures";

import aggregateFixture from "../../../../../docs/schemas/fixtures/series-analysis/aggregate-payload-v8.json";
import drilldownFixture from "../../../../../docs/schemas/fixtures/series-analysis/drilldown-payload-v4.json";
import evidenceDrilldownFixture from "../../../../../docs/schemas/fixtures/series-analysis/expected-rank-gap-evidence-drilldown-payload-v4.json";
import matchContextFixture from "../../../../../docs/schemas/fixtures/series-analysis/match-context-payload-v2.json";

const reviewFixture = makeFourPlayerSeriesAnalysisReview();

const artifact = {
  algorithmVersion: "series-analysis-v24",
  artifactId: "artifact-1",
  artifactSchemaVersion: 16,
  gameTitleId: "title-1",
  inputRevision: "1",
  publishedAt: "2026-08-29T00:00:00Z",
  radarBasisCreatedAt: null,
  radarBasisAppliedAt: null,
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hydrateMembers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(hydrateMembers);
  if (!isObject(value)) return value;
  const hydrated = Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, hydrateMembers(child)]),
  );
  if (typeof hydrated["memberId"] === "string") hydrated["displayName"] = "プレーヤー";
  if (typeof hydrated["mapMasterId"] === "string" && typeof hydrated["matchCount"] === "number")
    hydrated["displayName"] = "マップ";
  return hydrated;
}

function artifactResponse(fixture: unknown): Record<string, unknown> {
  const hydrated = hydrateMembers(fixture);
  if (!isObject(hydrated) || !isObject(hydrated["scope"])) {
    throw new Error("Invalid series analysis test fixture.");
  }
  hydrated["artifact"] = artifact;
  hydrated["scope"]["displayName"] = "総合";
  return hydrated;
}

function includedMatchContextResponse(): Record<string, unknown> {
  const response = artifactResponse(matchContextFixture);
  const sourceMatchRevision = response["sourceMatchRevision"];
  delete response["sourceMatchRevision"];
  response["inclusion"] = { sourceMatchRevision, status: "included" };
  const match = response["match"];
  if (!isObject(match) || !Array.isArray(match["players"]) || !isObject(match["players"][0])) {
    throw new Error("Missing match context players.");
  }
  delete match["eventIndex"];
  match["ownerMemberId"] = match["players"][0]["memberId"];
  for (const player of match["players"]) {
    if (!isObject(player)) throw new Error("Invalid match player.");
    for (const privateKey of [
      "playOrder",
      "destinationCount",
      "minusStationCount",
      "cardShopCount",
    ])
      delete player[privateKey];
  }
  return response;
}

/** The API adds the saved note (or null) to every evidence row after payload validation. */
function evidenceWithNotes() {
  const stored = structuredClone(evidenceDrilldownFixture);
  for (const row of stored.payload.above) Object.assign(row, { note: null });
  for (const row of stored.payload.below) Object.assign(row, { note: "メモ" });
  return stored;
}

describe("series analysis artifact response decoder", () => {
  it.each([
    ["aggregateV5", aggregateFixture],
    ["reviewV3", reviewFixture],
    ["drilldown", drilldownFixture],
    ["matchContext", includedMatchContextResponse()],
  ] as const)("%s accepts only the current artifact generation", async (kind, fixture) => {
    const response = artifactResponse(fixture);
    await expect(decodeSeriesAnalysisArtifact(kind, response)).resolves.toBe(response);
    for (const artifactSchemaVersion of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 99]) {
      await expect(
        decodeSeriesAnalysisArtifact(kind, {
          ...response,
          artifact: { ...artifact, artifactSchemaVersion },
        }),
      ).rejects.toThrow(`Invalid series analysis ${kind} response.`);
    }
  });

  it.each([
    ["drilldown", evidenceWithNotes()],
    ["matchContext", makeSeriesAnalysisExcludedMatchContext("not_in_scope")],
  ] as const)("%s accepts hydrated note or exclusion data", async (kind, fixture) => {
    const response = artifactResponse(fixture);
    await expect(decodeSeriesAnalysisArtifact(kind, response)).resolves.toBe(response);
  });

  it.each([
    ["aggregateV5", aggregateFixture, [3, 4, 5, 6, 7]],
    ["reviewV3", reviewFixture, [3, 4, 5, 6, 7]],
    ["matchContext", includedMatchContextResponse(), [1]],
  ] as const)("%s rejects obsolete payload generations", async (kind, fixture, versions) => {
    const response = artifactResponse(fixture);
    for (const schemaVersion of versions) {
      await expect(
        decodeSeriesAnalysisArtifact(kind, {
          ...response,
          schemaVersion,
        }),
      ).rejects.toThrow(`Invalid series analysis ${kind} response.`);
    }
  });

  it("accepts the full signed asset gap range and rejects impossible gaps", async () => {
    const response = artifactResponse(aggregateFixture);
    const profiles = response["assetStyleProfiles"];
    if (!isObject(profiles)) throw new Error("Missing asset style profiles.");
    profiles["blowoutWinThreshold"] = 4_294_967_295;
    profiles["nearMissSecondThreshold"] = -4_294_967_295;
    profiles["heavyLossThreshold"] = 2_200_000_000;
    await expect(decodeSeriesAnalysisArtifact("aggregateV5", response)).resolves.toBe(response);

    profiles["heavyLossThreshold"] = 4_294_967_296;
    await expect(decodeSeriesAnalysisArtifact("aggregateV5", response)).rejects.toThrow(
      "Invalid series analysis aggregateV5 response.",
    );
  });

  it("requires owner comparison data in an aggregate", async () => {
    const response = artifactResponse(aggregateFixture);
    delete response["ownerComparison"];
    await expect(decodeSeriesAnalysisArtifact("aggregateV5", response)).rejects.toThrow(
      "Invalid series analysis aggregateV5 response.",
    );
  });

  it.each([
    ["aggregateV5", makeSeriesAnalysisAggregate()],
    ["aggregateV5", makeOwnerComparisonAggregate()],
    ["reviewV3", makeSeriesAnalysisReview()],
    ["reviewV3", makeFourPlayerSeriesAnalysisReview()],
    ["drilldown", makeSeriesAnalysisDrilldown("rank.averageHistory")],
    ["matchContext", makeSeriesAnalysisMatchContext()],
  ] as const)("keeps the %s MSW contract fixture valid", async (kind, response) => {
    await expect(decodeSeriesAnalysisArtifact(kind, response)).resolves.toBe(response);
  });

  it("accepts owner-nullable timestamps and revenue ranks", async () => {
    const drilldown = artifactResponse(drilldownFixture);
    const payload = drilldown["payload"];
    if (
      !isObject(payload) ||
      !Array.isArray(payload["eventRows"]) ||
      !isObject(payload["eventRows"][0])
    ) {
      throw new Error("Missing rank history fixture.");
    }
    payload["eventRows"][0]["firstPlayedAt"] = null;

    const matchContext = includedMatchContextResponse();
    const match = matchContext["match"];
    if (!isObject(match) || !Array.isArray(match["players"]) || !isObject(match["players"][0])) {
      throw new Error("Missing match context fixture.");
    }
    match["playedAt"] = null;
    match["players"][0]["revenueRank"] = null;

    await expect(decodeSeriesAnalysisArtifact("drilldown", drilldown)).resolves.toBe(drilldown);
    await expect(decodeSeriesAnalysisArtifact("matchContext", matchContext)).resolves.toBe(
      matchContext,
    );
  });

  it("rejects malformed nested owner data and impossible exclusion states", async () => {
    const malformedAggregate = artifactResponse(aggregateFixture);
    const summary = malformedAggregate["summary"];
    if (!isObject(summary)) throw new Error("Missing aggregate summary fixture.");
    summary["averageRankSpread"] = "unknown";

    const impossibleExclusion = includedMatchContextResponse();
    impossibleExclusion["inclusion"] = { status: "not_in_scope" };

    await expect(decodeSeriesAnalysisArtifact("aggregateV5", malformedAggregate)).rejects.toThrow(
      "Invalid series analysis aggregateV5 response.",
    );
    await expect(decodeSeriesAnalysisArtifact("matchContext", impossibleExclusion)).rejects.toThrow(
      "Invalid series analysis matchContext response.",
    );
  });

  it.each(["playbookByPlayer", "opponentComparisons", "commonPlaybookTopics"])(
    "rejects internal review data in %s",
    async (field) => {
      await expect(
        decodeSeriesAnalysisArtifact("reviewV3", { ...reviewFixture, [field]: [] }),
      ).rejects.toThrow("Invalid series analysis reviewV3 response.");
    },
  );

  it("accepts an empty overall review before the first match", async () => {
    const response = {
      ...reviewFixture,
      scope: { ...reviewFixture.scope, matchCount: 0 },
      players: [],
    };
    await expect(decodeSeriesAnalysisArtifact("reviewV3", response)).resolves.toBe(response);
  });

  it("enforces response hydration and the owner UTF-8 byte bound", async () => {
    const missingDisplayName = artifactResponse(reviewFixture);
    const players = missingDisplayName["players"];
    if (!Array.isArray(players) || !isObject(players[0])) throw new Error("Missing player.");
    delete players[0]["displayName"];

    const oversizedUtf8 = artifactResponse(aggregateFixture);
    oversizedUtf8["artifact"] = { ...artifact, artifactId: "あ".repeat(1_400) };

    await expect(decodeSeriesAnalysisArtifact("reviewV3", missingDisplayName)).rejects.toThrow(
      "Invalid series analysis reviewV3 response.",
    );
    await expect(decodeSeriesAnalysisArtifact("aggregateV5", oversizedUtf8)).rejects.toThrow(
      "Invalid series analysis aggregateV5 response.",
    );
  });

  it("does not apply the owner payload byte bound to API-hydrated display names", async () => {
    const response = artifactResponse(reviewFixture);
    const players = response["players"];
    if (!Array.isArray(players) || !isObject(players[0])) throw new Error("Missing player.");
    const player = players[0];
    const scope = response["scope"];
    if (!isObject(player) || !isObject(scope)) throw new Error("Missing hydrated fixture.");
    const longDisplayName = "あ".repeat(1_400);
    player["displayName"] = longDisplayName;
    scope["displayName"] = longDisplayName;

    await expect(decodeSeriesAnalysisArtifact("reviewV3", response)).resolves.toBe(response);
  });
});
