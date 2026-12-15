// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  preferHeldEventItem,
  syncHeldEventCreatedCache,
  syncHeldEventDeletedCache,
} from "@/shared/api/heldEventCache";
import type { HeldEventResponse } from "@/shared/api/heldEvents";
import {
  clearPrincipalRequestScope,
  principalRequestSignal,
} from "@/shared/api/principalRequestScope";
import { heldEventKeys } from "@/shared/api/queryKeys";
import { createDeferred } from "@/test/deferred";
import { createTestQueryClient } from "@/test/queryClient";

const olderEvent: HeldEventResponse = {
  draftCount: 0,
  id: "held-old",
  heldAt: "2026-01-01T00:00:00.000Z",
  matchCount: 1,
  nextMatchNo: 2,
};

const newerEvent: HeldEventResponse = {
  draftCount: 0,
  id: "held-new",
  heldAt: "2026-01-02T00:00:00.000Z",
  matchCount: 0,
  nextMatchNo: 1,
};

describe("held event cache contract", () => {
  it("uses the individual event for an off-page selection and a stale page entry", () => {
    expect(preferHeldEventItem([newerEvent], olderEvent)).toEqual([olderEvent, newerEvent]);
    expect(preferHeldEventItem([newerEvent], { ...newerEvent, matchCount: 9 })).toEqual([
      { ...newerEvent, matchCount: 9 },
    ]);
  });

  it("seeds the created event summary while leaving page membership to the server", async () => {
    const queryClient = createTestQueryClient();
    const pageListKey = heldEventKeys.list({ page: 1, pageSize: 25 });
    const pageList = { items: [olderEvent] };
    queryClient.setQueryData(heldEventKeys.summary(olderEvent.id), olderEvent);
    queryClient.setQueryData(pageListKey, pageList);
    queryClient.setQueryData(heldEventKeys.latest(), { latestHeldEventId: olderEvent.id });

    await syncHeldEventCreatedCache(queryClient, newerEvent, principalRequestSignal(queryClient));

    expect(queryClient.getQueryData(heldEventKeys.summary(newerEvent.id))).toEqual(newerEvent);
    expect(queryClient.getQueryData(heldEventKeys.detail(newerEvent.id))).toBeUndefined();
    expect(queryClient.getQueryData(pageListKey)).toBe(pageList);
    expect(queryClient.getQueryState(heldEventKeys.summary(newerEvent.id))?.isInvalidated).toBe(
      false,
    );
    expect(queryClient.getQueryState(heldEventKeys.summary(olderEvent.id))?.isInvalidated).toBe(
      false,
    );
    expect(queryClient.getQueryState(pageListKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(heldEventKeys.latest())?.isInvalidated).toBe(true);
  });

  it("leaves a new account's summary read intact when an earlier creation finishes", async () => {
    const queryClient = createTestQueryClient();
    const previous = principalRequestSignal(queryClient);
    clearPrincipalRequestScope(queryClient);
    const queryKey = heldEventKeys.summary(newerEvent.id);
    const response = createDeferred<HeldEventResponse>();
    const read = queryClient.fetchQuery({ queryKey, queryFn: () => response.promise });

    await syncHeldEventCreatedCache(queryClient, newerEvent, previous);
    const current = { ...newerEvent, matchCount: 1, nextMatchNo: 2 };
    response.resolve(current);

    await expect(read).resolves.toEqual(current);
    expect(queryClient.getQueryData(queryKey)).toEqual(current);
  });

  it("skips the cache update if the account changes while canceling an older read", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(heldEventKeys.latest(), { latestHeldEventId: olderEvent.id });

    const previous = principalRequestSignal(queryClient);
    const sync = syncHeldEventCreatedCache(queryClient, newerEvent, previous);
    clearPrincipalRequestScope(queryClient);
    await sync;

    expect(queryClient.getQueryData(heldEventKeys.summary(newerEvent.id))).toBeUndefined();
    expect(queryClient.getQueryState(heldEventKeys.latest())?.isInvalidated).toBe(false);
  });

  it("evicts the deleted event's detail and summary and invalidates list pages", async () => {
    const queryClient = createTestQueryClient();
    const pageListKey = heldEventKeys.list({ page: 2, pageSize: 25 });
    const pageList = { items: [newerEvent] };
    queryClient.setQueryData(heldEventKeys.detail(newerEvent.id), newerEvent);
    queryClient.setQueryData(heldEventKeys.publicDetail("1"), {
      kind: "found",
      detail: { ...newerEvent, publicId: "1" },
      navigation: { kind: "unavailable" },
    });
    queryClient.setQueryData(heldEventKeys.detail("1"), { id: "1", publicId: "2" });
    queryClient.setQueryData(heldEventKeys.summary(newerEvent.id), newerEvent);
    queryClient.setQueryData(heldEventKeys.summaryRead(newerEvent.id), {
      kind: "found",
      value: newerEvent,
    });
    queryClient.setQueryData(heldEventKeys.summary(olderEvent.id), olderEvent);
    queryClient.setQueryData(pageListKey, pageList);
    queryClient.setQueryData(heldEventKeys.latest(), { latestHeldEventId: newerEvent.id });
    const contextKey = heldEventKeys.recordContext("canonical-event-id");
    queryClient.setQueryData(contextKey, { kind: "found", value: { event: newerEvent } });

    await syncHeldEventDeletedCache(queryClient, newerEvent.id);

    expect(queryClient.getQueryData(heldEventKeys.detail(newerEvent.id))).toBeUndefined();
    expect(queryClient.getQueryData(heldEventKeys.publicDetail("1"))).toBeUndefined();
    expect(queryClient.getQueryData(heldEventKeys.detail("1"))).toEqual({ id: "1", publicId: "2" });
    expect(queryClient.getQueryData(heldEventKeys.summary(newerEvent.id))).toBeUndefined();
    expect(queryClient.getQueryData(heldEventKeys.summaryRead(newerEvent.id))).toBeUndefined();
    expect(queryClient.getQueryData(contextKey)).toBeUndefined();
    expect(queryClient.getQueryData(heldEventKeys.summary(olderEvent.id))).toEqual(olderEvent);
    expect(queryClient.getQueryData(pageListKey)).toBe(pageList);
    expect(queryClient.getQueryState(heldEventKeys.summary(olderEvent.id))?.isInvalidated).toBe(
      false,
    );
    expect(queryClient.getQueryState(pageListKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(heldEventKeys.latest())?.isInvalidated).toBe(true);
  });
});
