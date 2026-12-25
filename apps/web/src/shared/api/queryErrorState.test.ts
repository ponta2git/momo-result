// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  isInitialQueryLoading,
  shouldShowBlockingQueryError,
  shouldShowQueryError,
  shouldShowStaleShield,
} from "./queryErrorState";

describe("queryErrorState", () => {
  const failure = new Error("unavailable");
  const cached = { id: "cached" };

  it.each([
    {
      name: "first read failed",
      data: undefined,
      error: failure,
      isFetching: false,
      visible: true,
      blocking: true,
    },
    {
      name: "refresh failed",
      data: cached,
      error: failure,
      isFetching: false,
      visible: true,
      blocking: false,
    },
    {
      name: "retry in progress",
      data: undefined,
      error: failure,
      isFetching: true,
      visible: false,
      blocking: false,
    },
    {
      name: "no error",
      data: undefined,
      error: null,
      isFetching: false,
      visible: false,
      blocking: false,
    },
  ])(
    "distinguishes blocking and local errors ($name)",
    ({ data, error, isFetching, visible, blocking }) => {
      const state = { data, error, isError: error !== null, isFetching };
      expect(shouldShowQueryError(state)).toBe(visible);
      expect(shouldShowBlockingQueryError(state)).toBe(blocking);
    },
  );

  it.each([
    ["initial load", { data: undefined, isFetching: true, isLoading: true }, true],
    ["first retry", { data: undefined, isFetching: true, isLoading: false }, true],
    ["refresh", { data: cached, isFetching: true, isLoading: false }, false],
    ["idle", { data: undefined, isFetching: false, isLoading: false }, false],
  ] as const)("reports initial loading during %s", (_name, state, expected) => {
    expect(isInitialQueryLoading(state)).toBe(expected);
  });

  it.each([
    ["selection settling", { isSettling: true }, true],
    ["refreshing placeholder", { isPlaceholderData: true, isRefreshing: true }, true],
    ["settled placeholder", { isPlaceholderData: true, isRefreshing: false }, false],
    ["refreshing visible data", { hasVisibleData: true, isRefreshing: true }, true],
    ["no visible data", { hasVisibleData: false, isRefreshing: true }, false],
    ["settled results", { hasVisibleData: true, isRefreshing: false }, false],
  ] as const)("guards the displayed results (%s)", (_name, state, expected) => {
    expect(shouldShowStaleShield(state)).toBe(expected);
  });
});
