import type { APIRequestContext } from "@playwright/test";

import type { components } from "../../src/shared/api/generated";
import { expect, expectOk } from "../support";

type Status = components["schemas"]["SeriesAnalysisStatusResponse"];
type Aggregate = components["schemas"]["SeriesAnalysisAggregateV5Response"];

export async function waitForPublished(
  request: APIRequestContext,
  gameTitleId: string,
  previousArtifactId?: string,
  manualAcceptedAt?: string,
): Promise<NonNullable<Status["currentArtifact"]>> {
  let status: Status | undefined;
  await expect
    .poll(
      async () => {
        const response = await request.get(
          `/api/analytics/series-comparison/v2/status?${new URLSearchParams({ gameTitleId })}`,
        );
        await expectOk(response, "analysis publication status");
        status = (await response.json()) as Status;
        const published =
          status.artifactFreshness === "current" &&
          status.currentArtifact !== null &&
          status.currentArtifact.artifactId !== previousArtifactId &&
          status.currentArtifact.inputRevision === status.desired.inputRevision &&
          (!manualAcceptedAt ||
            (status.calculation?.trigger === "manual" &&
              status.calculation.status === "succeeded" &&
              Date.parse(status.calculation.requestedAt) >= Date.parse(manualAcceptedAt)));
        return published
          ? "published"
          : `${status.artifactFreshness}; calculation=${status.calculation?.status ?? "none"}; desired=${status.desired.algorithmVersion}/${status.desired.inputRevision}`;
      },
      { timeout: 60_000, intervals: [250, 500, 1000] },
    )
    .toBe("published");
  if (!status?.currentArtifact) throw new Error("Missing published analysis artifact");
  return status.currentArtifact;
}

export async function readAggregate(
  request: APIRequestContext,
  fixture: { gameTitleId: string; seasonMasterId: string; mapMasterId: string },
  artifact: NonNullable<Status["currentArtifact"]>,
): Promise<Aggregate> {
  const query = new URLSearchParams({
    gameTitleId: fixture.gameTitleId,
    seasonMasterId: fixture.seasonMasterId,
    mapMasterId: fixture.mapMasterId,
    artifactId: artifact.artifactId,
  });
  const response = await request.get(`/api/analytics/series-comparison/v5/aggregate?${query}`);
  await expectOk(response, "published scoped aggregate");
  return (await response.json()) as Aggregate;
}
