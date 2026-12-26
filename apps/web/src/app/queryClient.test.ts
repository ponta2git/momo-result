// @vitest-environment node
import { focusManager, onlineManager, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { queryClient } from "@/app/queryClient";
import { normalizeApiErrorResponse } from "@/shared/api/problemDetails";
import { retryProtectedQuery } from "@/shared/api/queryRetry";

describe("app queryClient", () => {
  it("keeps production cache and error defaults explicit", () => {
    expect(queryClient.getDefaultOptions()).toMatchObject({
      mutations: {
        retry: false,
      },
      queries: {
        retry: retryProtectedQuery,
        throwOnError: false,
      },
    });
  });

  it("leaves rejected reads to the user and bounds transient retries", () => {
    for (const status of [400, 401, 403, 404, 409, 410, 422, 429]) {
      expect(retryProtectedQuery(0, { kind: "api", status })).toBe(false);
    }
    for (const status of [undefined, 408, 503]) {
      expect(retryProtectedQuery(0, { kind: "api", status })).toBe(true);
      expect(retryProtectedQuery(1, { kind: "api", status })).toBe(false);
    }
  });

  it("does not automatically repeat a busy read before the server's requested delay", async () => {
    const options = { status: 503, headers: { "Retry-After": "30" } };
    for (const response of [
      new Response("busy", options),
      Response.json(
        {
          type: "about:blank",
          title: "Busy",
          status: 503,
          code: "ANALYSIS_READ_BUSY",
          detail: "Retry later",
        },
        options,
      ),
    ]) {
      const error = await normalizeApiErrorResponse(response);
      expect(retryProtectedQuery(0, error)).toBe(false);
    }
  });

  it("does not let an inconsistent problem body override an HTTP rate limit", async () => {
    const error = await normalizeApiErrorResponse(
      Response.json(
        {
          type: "about:blank",
          title: "Busy",
          status: 503,
          code: "SERVICE_UNAVAILABLE",
          detail: "Busy",
        },
        { status: 429 },
      ),
    );
    expect(error.status).toBe(429);
    expect(retryProtectedQuery(0, error)).toBe(false);
  });

  it("keeps stale results unchanged on focus and reconnect until the user refreshes", async () => {
    vi.useFakeTimers();
    let version = 0;
    let controlVersion = 0;
    const options = { queryKey: ["manual-refresh"], queryFn: async () => ++version };
    const controlOptions = {
      queryKey: ["automatic-refresh-control"],
      queryFn: async () => ++controlVersion,
      refetchOnReconnect: true,
      refetchOnWindowFocus: true,
    };
    queryClient.mount();
    await queryClient.fetchQuery(options);
    await queryClient.fetchQuery(controlOptions);
    const observer = new QueryObserver(queryClient, options);
    const control = new QueryObserver(queryClient, controlOptions);
    const unsubscribe = observer.subscribe(() => undefined);
    const unsubscribeControl = control.subscribe(() => undefined);

    try {
      await vi.advanceTimersByTimeAsync(60_000);
      expect(observer.getCurrentResult().data).toBe(1);

      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await vi.advanceTimersByTimeAsync(0);
      // The control proves that the signal reached mounted, stale observers.
      expect(control.getCurrentResult().data).toBe(2);
      expect(observer.getCurrentResult().data).toBe(1);

      await vi.advanceTimersByTimeAsync(60_000);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(control.getCurrentResult().data).toBe(3);
      expect(observer.getCurrentResult().data).toBe(1);

      expect((await observer.refetch()).data).toBe(2);
    } finally {
      unsubscribe();
      unsubscribeControl();
      queryClient.unmount();
      queryClient.clear();
      focusManager.setFocused(undefined);
      onlineManager.setOnline(true);
    }
  });
});
