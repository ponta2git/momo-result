import { afterAll, afterEach, beforeAll } from "vitest";

import { resetMswStores } from "@/test/msw/fixtures";
import { server } from "@/test/msw/server";

export function setupMsw(): void {
  let unhandled: Error | undefined;
  beforeAll(() =>
    server.listen({
      // The built-in strategy skips asset extensions, including our ZIP download API.
      onUnhandledFrame({ frame }) {
        unhandled ??= new Error(`Missing MSW handler for ${frame.protocol} traffic`);
        throw unhandled;
      },
    }),
  );
  afterEach(() => {
    server.resetHandlers();
    resetMswStores();
    // The application may have handled the failed request as an ordinary API error.
    const failure = unhandled;
    unhandled = undefined;
    if (failure) throw failure;
  });
  afterAll(() => server.close());
}
