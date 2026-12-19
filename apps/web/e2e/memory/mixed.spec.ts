import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import type { APIRequestContext } from "@playwright/test";

import type { components } from "../../src/shared/api/generated";
import {
  createRead,
  prepareFreshUpload,
  runtime,
  waitForSettledSubmission,
} from "../contracts/ocr-support";
import type { Screen } from "../contracts/ocr-support";
import { readAggregate, waitForPublished } from "../fixtures/analysis";
import { seedConfirmedContext } from "../fixtures/records";
import type { E2eRun } from "../support";
import { expect, expectGeneratedId, test } from "../system/support";

type Fixture = Awaited<ReturnType<typeof seedConfirmedContext>>;
type Artifact = Awaited<ReturnType<typeof waitForPublished>>;

test("concurrent uploads, source images, analysis and export preserve the saved data", async ({
  request,
  e2eRun,
}) => {
  const fixture = await seedConfirmedContext(request, e2eRun);
  const [artifact, sources, upload] = await Promise.all([
    waitForPublished(request, fixture.gameTitleId),
    prepareSources(request, e2eRun, fixture),
    prepareFreshUpload(request, e2eRun),
  ]);
  const imageIds = new Set(sources.map((source) => source.imageId));
  expect(imageIds.size).toBe(sources.length);

  // Reuse the same published generation and source images. Only the writes get fresh keys.
  for (const wave of ["first", "repeat"]) {
    await test.step(wave, async () => {
      const [created] = await Promise.all([
        Promise.all(sources.map(({ screen, buffer }) => upload(screen, buffer))),
        Promise.all(sources.map(({ preview }) => preview())),
        verifyAnalysis(request, fixture, artifact),
        verifyAnalysis(request, fixture, artifact),
        verifyExport(request, fixture),
      ]);
      for (const imageId of created) {
        expect(imageIds.has(imageId), "fresh image ID").toBe(false);
        imageIds.add(imageId);
      }
    });
  }
});

async function prepareSources(request: APIRequestContext, run: E2eRun, fixture: Fixture) {
  const { workerMode, images } = await runtime();
  expect(workerMode).toBe("native");
  const screens: Screen[] = ["total_assets", "revenue"];
  const operation = await createRead(request, run, fixture, screens);
  const settled = await waitForSettledSubmission(request, operation.id);
  expect(settled.matchDraftId).toBe(operation.draftId);
  expect(settled.members).toHaveLength(screens.length);
  const draftPath = "/api/match-drafts/" + operation.draftId;
  const response = await request.get(draftPath + "/review");
  expect(response.status(), "draft review").toBe(200);
  const review = (await response.json()) as components["schemas"]["MatchDraftReviewResponse"];
  expect(review.draft.matchDraftId).toBe(operation.draftId);
  return Promise.all(
    screens.map(async (screen) => {
      const member = settled.members?.find((entry) => entry.screenType === screen);
      expect(member?.status).toBe("registered");
      const jobId = expectGeneratedId(member?.jobId, "OCR job");
      const result = await request.get("/api/ocr-jobs/" + jobId);
      expect(result.status(), "OCR job result").toBe(200);
      const job = (await result.json()) as components["schemas"]["OcrJobResponse"];
      expect(job.jobId).toBe(jobId);
      expect(job.requestedScreenType).toBe(screen);
      expect(["succeeded", "needs_review"]).toContain(job.status);
      const draft = review.ocrDrafts?.find((entry) => entry.requestedScreenType === screen);
      expect(draft?.jobId).toBe(jobId);
      expect(draft?.draftId).toBe(job.draftId);
      const source = review.sourceImages?.find((entry) => entry.kind === screen);
      if (!source || !source.imageUrl.startsWith(draftPath + "/source-images/"))
        throw new Error("Missing owned source image");
      const image = images[screen];
      const buffer = await readFile(image.path);
      const preview = async () => {
        const downloaded = await request.get(source.imageUrl);
        expect(downloaded.status(), "source image").toBe(200);
        expect(
          createHash("sha256")
            .update(await downloaded.body())
            .digest("hex"),
        ).toBe(image.sha256);
      };
      return {
        screen,
        buffer,
        imageId: expectGeneratedId(job.imageId, "OCR source image"),
        preview,
      };
    }),
  );
}

async function verifyAnalysis(request: APIRequestContext, fixture: Fixture, artifact: Artifact) {
  const result = await readAggregate(request, fixture, artifact);
  expect(result.artifact).toMatchObject({
    artifactId: artifact.artifactId,
    inputRevision: artifact.inputRevision,
    gameTitleId: fixture.gameTitleId,
  });
  expect(result.scope).toMatchObject({
    matchCount: 1,
    seasonMasterId: fixture.seasonMasterId,
    mapMasterId: fixture.mapMasterId,
  });
  expect(result.strategyScatter.points.toSorted((a, b) => a.rank - b.rank)).toMatchObject(
    fixture.players.map(({ memberId, rank, totalAssetsManYen, revenueManYen }) => ({
      matchId: fixture.matchId,
      memberId,
      rank,
      totalAssetsManYen,
      revenueManYen,
    })),
  );
}

async function verifyExport(request: APIRequestContext, fixture: Fixture) {
  const query = new URLSearchParams({ format: "tsv", matchId: fixture.matchId });
  const response = await request.get("/api/exports/matches?" + query);
  expect(response.status(), "match export").toBe(200);
  const names = ["ぽんた", "あかねまみ", "おーたか", "いーゆー"];
  const rows = fixture.players.map((player, index) =>
    [
      fixture.seasonName,
      1,
      names[0],
      fixture.mapName,
      fixture.playedDate,
      1,
      player.playOrder,
      names[index],
      player.rank,
      player.totalAssetsManYen,
      player.revenueManYen,
      player.incidents.destination,
      player.incidents.plusStation,
      player.incidents.minusStation,
      player.incidents.cardStation,
      player.incidents.cardShop,
      player.incidents.suriNoGinji,
    ].join("\t"),
  );
  const header =
    "シーズン\tシーズンNo.\tオーナー\tマップ\t対戦日\t対戦No.\tプレー順\tプレーヤー名\t順位\t総資産\t収益\t目的地\tプラス駅\tマイナス駅\tカード駅\tカード売り場\tスリの銀次";
  expect(await response.text()).toBe([header, ...rows, ""].join("\r\n"));
}
