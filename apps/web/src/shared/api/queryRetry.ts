import { normalizeUnknownApiError } from "@/shared/api/problemDetails";

/** Leave rejected requests (including rate limits) to explicit recovery. */
export function retryProtectedQuery(failureCount: number, error: unknown): boolean {
  const { status, hasRetryAfter } = normalizeUnknownApiError(error);
  // A fixed retry delay could race the server's requested backoff.
  if (hasRetryAfter || failureCount > 0) return false;
  return status === undefined || status === 408 || status >= 500;
}
