import { http, HttpResponse } from "msw/http";

import type { components } from "@/shared/api/generated";
import { mswState, now } from "@/test/msw/fixtures";
import type { LoginAccountRecord } from "@/test/msw/fixtures";

export const authHandlers = [
  http.get("/api/auth/me", ({ request }) => {
    const devUser = request.headers.get("X-Momo-Account-Id");
    if (!devUser) {
      return HttpResponse.json(
        {
          code: "UNAUTHORIZED",
          detail: "dev user is required",
          status: 401,
          title: "Unauthorized",
          type: "about:blank",
        },
        { status: 401 },
      );
    }
    const account = mswState.loginAccounts.find((item) => item.accountId === devUser);
    if (!account || !account.loginEnabled) {
      return HttpResponse.json(
        {
          code: "FORBIDDEN",
          detail: "dev user is not allowed",
          status: 403,
          title: "Forbidden",
          type: "about:blank",
        },
        { status: 403 },
      );
    }
    return HttpResponse.json({
      accountId: account.accountId,
      csrfToken: "dev",
      displayName: account.displayName,
      role: account.role,
      memberId: account.playerMemberId,
    });
  }),
  http.post("/api/auth/logout", () => new HttpResponse(null, { status: 204 })),
  http.get("/api/admin/login-accounts", () =>
    HttpResponse.json({ items: structuredClone(mswState.loginAccounts) }),
  ),
  http.post("/api/admin/login-accounts", async ({ request }) => {
    const body = (await request.json()) as components["schemas"]["CreateLoginAccountRequest"];
    const created: LoginAccountRecord = {
      accountId: `account-${body.discordUserId}`,
      createdAt: now,
      discordUserId: body.discordUserId,
      displayName: body.displayName,
      role: body.role,
      loginEnabled: body.loginEnabled,
      updatedAt: now,
    };
    if (body.playerMemberId) {
      created.playerMemberId = body.playerMemberId;
    }
    mswState.loginAccounts.push(created);
    return HttpResponse.json(created);
  }),
  http.patch("/api/admin/login-accounts/:accountId", async ({ params, request }) => {
    const accountId = String(params["accountId"]);
    const body = (await request.json()) as components["schemas"]["UpdateLoginAccountRequest"];
    const accounts = mswState.loginAccounts.map((account) =>
      account.accountId === accountId ? { ...account, ...body, updatedAt: now } : account,
    );
    const updated = accounts.find((account) => account.accountId === accountId);
    if (!updated) return HttpResponse.json({ code: "NOT_FOUND" }, { status: 404 });
    if (!accounts.some((account) => account.loginEnabled && account.role === "admin")) {
      return HttpResponse.json(
        {
          code: "LAST_ENABLED_ADMIN_REQUIRED",
          status: 409,
          title: "Enabled Administrator Required",
          detail: "ログイン可能な管理者を1人以上残してください。",
          type: "about:blank",
        },
        { status: 409 },
      );
    }
    mswState.loginAccounts = accounts;
    return HttpResponse.json(updated);
  }),
];
