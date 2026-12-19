import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import { describe, expect, it, vi } from "vitest";

import { getCsrfToken } from "@/shared/api/csrfTokenStore";
import { useAuthSession } from "@/shared/auth/useAuthSession";
import { makeSession } from "@/test/auth";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";

setupMsw();

describe("useAuthSession logout", () => {
  it("retains the session and drafts on 503 and clears them when a retry confirms expiry", async () => {
    vi.stubEnv("DEV", false);
    const session = makeSession();
    server.use(
      http.get("/api/auth/me", () => HttpResponse.json(session)),
      http.post("/api/auth/logout", () => new HttpResponse(null, { status: 503 }), { once: true }),
      http.post("/api/auth/logout", () => new HttpResponse(null, { status: 401 })),
    );
    const client = createTestQueryClient();
    const { result } = renderHook(useAuthSession, {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => expect(result.current.auth?.accountId).toBe(session.accountId));
    const draftKey = "momoresult.matchWorkspaceDraft.v2.account_ponta.review.session-1";
    sessionStorage.setItem(draftKey, "unsaved changes");
    sessionStorage.setItem("momoresult.masterHandoff.legacy-handoff", "legacy handoff");
    expect(getCsrfToken() === session.csrfToken).toBe(true);

    act(() => result.current.logout());
    await waitFor(() => expect(result.current.logoutError?.status).toBe(503));
    expect(result.current.auth?.accountId).toBe(session.accountId);
    expect(getCsrfToken() === session.csrfToken).toBe(true);
    expect(sessionStorage.getItem(draftKey)).toBe("unsaved changes");

    act(() => result.current.logout());
    await waitFor(() => expect(result.current.isUnauthorized).toBe(true));
    expect(result.current.logoutError).toBeUndefined();
    expect(getCsrfToken()).toBeUndefined();
    expect(sessionStorage.length).toBe(0);
  });
});
