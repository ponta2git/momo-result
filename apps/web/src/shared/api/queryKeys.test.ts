// @vitest-environment node
import { describe, expect, it } from "vitest";

import { achievementKeys } from "@/shared/api/achievementQueryOptions";
import {
  evictDeletedMatchDetail,
  invalidateAfterDraftCancelled,
  invalidateAfterMatchConfirmed,
  invalidateAfterMatchDeleted,
  invalidateAfterMatchUpdated,
  invalidateAfterOcrSubmissionStarted,
} from "@/shared/api/cacheInvalidation";
import {
  heldEventKeys,
  matchKeys,
  ocrDraftKeys,
  seriesAnalysisKeys,
  seriesPlayerRadarKeys,
} from "@/shared/api/queryKeys";
import { heldEventsQueryOptions, matchListQueryOptions } from "@/shared/api/queryOptions";
import { createTestQueryClient } from "@/test/queryClient";

describe("shared query keys", () => {
  it("normalizes held-event search before using it in the query key", () => {
    expect(
      heldEventsQueryOptions({ limit: 25, page: 2, pageSize: 10, q: "  tournament  " }).queryKey,
    ).toEqual(heldEventKeys.list({ limit: 25, page: 2, pageSize: 10, q: "tournament" }));
    expect(heldEventsQueryOptions({ q: "   " }).queryKey).toEqual(heldEventKeys.list({}));
  });

  it.each([
    ["limit", { limit: 25 }, { limit: 100 }],
    ["page", { page: 1 }, { page: 2 }],
    ["pageSize", { pageSize: 10 }, { pageSize: 25 }],
    ["q", { q: "spring" }, { q: "summer" }],
  ])("partitions held-event caches when %s changes", (_name, left, right) => {
    expect(heldEventsQueryOptions(left).queryKey).not.toEqual(
      heldEventsQueryOptions(right).queryKey,
    );
  });

  it("partitions match-list cache entries by opaque cursor", () => {
    expect(matchListQueryOptions({ cursor: "cursor-a", pageSize: 25 }).queryKey).not.toEqual(
      matchListQueryOptions({ cursor: "cursor-b", pageSize: 25 }).queryKey,
    );
  });

  const mutableResults = [
    matchKeys.list({ status: "confirmed" }),
    matchKeys.summary({ status: "confirmed" }),
    matchKeys.exports({ page: 1 }),
    matchKeys.detail("match-2"),
    heldEventKeys.list({ page: 1, pageSize: 20 }),
    heldEventKeys.detail("held-1"),
    seriesAnalysisKeys.options(),
    seriesAnalysisKeys.status("gt-1"),
    seriesAnalysisKeys.adminOverview("gt-1"),
    seriesPlayerRadarKeys.state("gt-1"),
    seriesPlayerRadarKeys.scopeStatus({ gameTitleId: "gt-1" }),
    achievementKeys.publication("gt-1", "artifact-1"),
  ];
  const drafts = [
    matchKeys.draft.detail("draft-1"),
    matchKeys.draft.sourceImages("draft-1"),
    ocrDraftKeys.bulk(["ocr-draft-1"]),
    ocrDraftKeys.detail("ocr-draft-1"),
  ];
  const aggregate = seriesAnalysisKeys.aggregate({ artifactId: "artifact-1" });

  it("invalidates drafts and mutable results on confirmation but keeps the published artifact", async () => {
    const client = createTestQueryClient();
    const invalidated = [...mutableResults, ...drafts];
    for (const key of [...invalidated, aggregate]) client.setQueryData(key, { cached: true });

    await invalidateAfterMatchConfirmed(client);

    for (const key of invalidated) {
      expect(client.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
    }
    expect(client.getQueryState(aggregate)?.isInvalidated).toBe(false);
  });

  it.each([
    { change: "update", invalidate: invalidateAfterMatchUpdated },
    { change: "delete", invalidate: invalidateAfterMatchDeleted },
  ])(
    "resets all reviews and only the affected match contexts on $change",
    async ({ change, invalidate }) => {
      const client = createTestQueryClient();
      const params = { artifactId: "artifact-1", gameTitleId: "gt-1", matchId: "match-1" };
      const affected = [
        seriesAnalysisKeys.matchContext(params),
        seriesAnalysisKeys.matchContext({ ...params, seasonMasterId: "season-1" }),
        seriesAnalysisKeys.review({ gameTitleId: "gt-1", artifactId: "artifact-1" }),
        seriesAnalysisKeys.review({
          gameTitleId: "gt-1",
          artifactId: "artifact-2",
          seasonMasterId: "season-1",
        }),
      ];
      const unaffected = seriesAnalysisKeys.matchContext({ ...params, matchId: "match-2" });
      const detail = matchKeys.detail("match-1");
      const cached = { cached: true };
      for (const key of [...mutableResults, ...affected, unaffected, detail, aggregate]) {
        client.setQueryData(key, cached);
      }

      await invalidate(client, "match-1");

      for (const key of mutableResults) {
        expect(client.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
      }
      // A delete keeps the current view stable until navigation; an edit refreshes it in place.
      expect(client.getQueryState(detail)?.isInvalidated).toBe(change === "update");
      for (const key of affected) expect(client.getQueryData(key)).toBeUndefined();
      for (const key of [unaffected, aggregate]) {
        expect(client.getQueryData(key)).toEqual(cached);
        expect(client.getQueryState(key)?.isInvalidated).toBe(false);
      }
    },
  );

  it("evicts detail and identity only for the deleted match after navigation", () => {
    const client = createTestQueryClient();
    for (const id of ["match-1", "match-2"]) {
      client.setQueryData(matchKeys.detail(id), { matchId: id });
      client.setQueryData(matchKeys.identityRead(id), { kind: "found", value: { matchId: id } });
    }

    evictDeletedMatchDetail(client, "match-1");

    for (const key of [matchKeys.detail, matchKeys.identityRead]) {
      expect(client.getQueryState(key("match-1"))).toBeUndefined();
      expect(client.getQueryState(key("match-2"))).toBeDefined();
    }
  });

  it.each([
    { action: "start", invalidate: invalidateAfterOcrSubmissionStarted },
    { action: "cancel", invalidate: invalidateAfterDraftCancelled },
  ])(
    "updates the event and drafts without invalidating analysis on OCR $action",
    async ({ invalidate }) => {
      const client = createTestQueryClient();
      const invalidated = [heldEventKeys.detail("held-1"), ...drafts];
      const retained = [seriesAnalysisKeys.status("gt-1"), aggregate];
      for (const key of [...invalidated, ...retained]) client.setQueryData(key, { cached: true });

      await invalidate(client);

      for (const key of invalidated) {
        expect(client.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
      }
      for (const key of retained) {
        expect(client.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(false);
      }
    },
  );

  it("preserves OCR draft id boundaries in bulk keys", () => {
    expect(ocrDraftKeys.bulk(["draft-a,b", "draft-c"])).not.toEqual(
      ocrDraftKeys.bulk(["draft-a", "b,draft-c"]),
    );
  });
});
