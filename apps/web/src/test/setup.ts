import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

import { clearCsrfToken } from "@/shared/api/csrfTokenStore";
import { resetTestQueryClients } from "@/test/queryClient";
import { resetResizeObservers } from "@/test/resizeObserver";

const hasDom = typeof window !== "undefined";

let unexpectedConsoleMessages: string[] = [];

function formatConsoleArgs(args: unknown[]): string {
  return args
    .map((arg) => (arg instanceof Error ? `${arg.name}: ${arg.message}` : String(arg)))
    .join(" ");
}

beforeEach(() => {
  if (hasDom) {
    // With Vitest globals disabled, we own React's act boundary and cleanup order.
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", resetResizeObservers());
    vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  }
  unexpectedConsoleMessages = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    unexpectedConsoleMessages.push(`console.error: ${formatConsoleArgs(args)}`);
  });
  vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    unexpectedConsoleMessages.push(`console.warn: ${formatConsoleArgs(args)}`);
  });
});

afterEach(() => {
  // Unmount while browser doubles and query caches are still available to effects.
  if (hasDom) cleanup();
  resetTestQueryClients();
  clearCsrfToken();
  const consoleMessages = unexpectedConsoleMessages;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (hasDom) {
    window.localStorage.clear();
    window.sessionStorage.clear();
  }
  resetResizeObservers();
  vi.useRealTimers();
  if (consoleMessages.length > 0) {
    throw new Error(`Unexpected console output during test:\n${consoleMessages.join("\n")}`);
  }
});
