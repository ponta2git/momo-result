// @vitest-environment node

import { describe, expect, it } from "vitest";

import { prepareSeriesAnalysisDisplayBundle } from "@/features/seriesComparison/model/seriesAnalysisDisplayBundle";
import {
  analysisArtifact,
  makeSeriesAnalysisAggregate,
  makeSeriesAnalysisExcludedMatchContext,
  makeSeriesAnalysisMatchContext,
  makeSeriesAnalysisReview,
} from "@/test/msw/seriesAnalysisFixtures";

const selection = {
  focusMatchId: "match-12",
  gameTitleId: analysisArtifact.gameTitleId,
};

describe("series analysis display bundle", () => {
  it("only joins a review to the selected match in the same publication", () => {
    const artifact = { ...analysisArtifact, artifactId: "artifact-next" };
    const request = {
      activeView: "review",
      aggregate: undefined,
      artifactId: artifact.artifactId,
      matchContext: makeSeriesAnalysisMatchContext(),
      review: makeSeriesAnalysisReview(),
      selection,
    } as const;
    expect(prepareSeriesAnalysisDisplayBundle(request)).toEqual({
      candidate: undefined,
      resolution: { kind: "waiting" },
    });

    const review = { ...request.review, artifact };
    const matchContext = { ...request.matchContext, artifact };
    for (const mismatch of [request.matchContext, { ...matchContext, matchId: "match-13" }]) {
      expect(
        prepareSeriesAnalysisDisplayBundle({ ...request, review, matchContext: mismatch }),
      ).toMatchObject({
        candidate: { kind: "review", review, matchContext: undefined },
        resolution: { kind: "waiting" },
      });
    }
    expect(
      prepareSeriesAnalysisDisplayBundle({ ...request, review, matchContext }).resolution,
    ).toEqual({
      kind: "ready",
      value: { kind: "review", view: "review", review, matchContext },
    });
  });

  it.each([
    { gameTitleId: "other-title" },
    { seasonMasterId: "season_current" },
    { mapMasterId: "map_east" },
  ])("rejects a mismatched scope before exposing a focus exclusion for %o", (scope) => {
    const request = {
      activeView: "overview",
      aggregate: makeSeriesAnalysisAggregate(),
      artifactId: analysisArtifact.artifactId,
      matchContext: makeSeriesAnalysisExcludedMatchContext("not_in_artifact"),
      review: undefined,
      selection,
    } as const;
    expect(
      prepareSeriesAnalysisDisplayBundle({ ...request, selection: { ...selection, ...scope } }),
    ).toEqual({
      candidate: undefined,
      resolution: { kind: "waiting" },
    });
    expect(prepareSeriesAnalysisDisplayBundle(request).resolution).toEqual({
      kind: "excluded",
      status: "not_in_artifact",
    });
  });
});
