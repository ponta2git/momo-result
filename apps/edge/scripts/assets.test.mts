import assert from "node:assert/strict";
import { test } from "node:test";

import { serveStatic, type AssetBinding } from "../src/assets.ts";

function get(path: string, fetch: AssetBinding["fetch"]) {
  const url = new URL(path, "https://example.test");
  return serveStatic(new Request(url), { fetch }, url, path);
}

test("SPA fallback releases the missing asset body before looking up the shell", async () => {
  const events: string[] = [];
  const response = await get("/matches/example", async (request) => {
    const path = new URL(request.url).pathname;
    events.push(path);
    if (path === "/index.html") return new Response("shell");
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        events.push("cancel");
      },
    });
    return new Response(body, { status: 404 });
  });

  assert.equal(await response.text(), "shell");
  assert.deepEqual(events, ["/matches/example", "cancel", "/index.html"]);
});

test("directory routes need one asset lookup and an extensionless file wins over the shell", async () => {
  for (const [path, file] of [
    ["/", "/index.html"],
    ["/matches/example/", "/index.html"],
    ["/download", "/download"],
  ] as const) {
    const lookups: string[] = [];
    const response = await get(path, async (request) => {
      const resource = new URL(request.url).pathname;
      lookups.push(resource);
      return new Response(resource);
    });
    assert.equal(await response.text(), file);
    assert.deepEqual(lookups, [file]);
  }
});

test("unavailable assets return a retryable failure, including during shell fallback", async () => {
  for (const path of ["/assets/app.js", "/matches/example"]) {
    const response = await get(path, async (request) => {
      if (new URL(request.url).pathname === "/matches/example")
        return new Response(null, { status: 404 });
      throw new Error("asset binding is unavailable");
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(await response.text(), "");
  }
});
