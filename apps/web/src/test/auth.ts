import type { AuthMeResponse } from "@/shared/api/auth";

export const testDevUserAccountId = "account_ponta";
export const testDevUserStorageKey = "momoresult.devUser";

export function setDevUser(accountId: string = testDevUserAccountId): void {
  window.localStorage.setItem(testDevUserStorageKey, accountId);
}

export function makeSession() {
  return {
    accountId: testDevUserAccountId,
    displayName: "ぽんた",
    role: "admin",
    memberId: "member_ponta",
    csrfToken: crypto.randomUUID(),
  } satisfies AuthMeResponse;
}
