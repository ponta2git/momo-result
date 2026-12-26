import { normalizeUnknownApiError } from "@/shared/api/problemDetails";

/** Leave rejected requests (including rate limits) to explicit recovery. */
export function retryProtectedQuery(failureCount: number, error: unknown): boolean {
  const { status } = normalizeUnknownApiError(error);
  return failureCount < 1 && (status === undefined || status === 408 || status >= 500);
}
