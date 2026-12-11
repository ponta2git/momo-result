import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export type DiscordFailure = "rate-limit" | "unavailable" | "lost-response" | "forbidden";
type Attempt = { nonce: string; outcome: DiscordFailure | "success"; at: number };
export const discordRetryAfterMs = 1_500;

function scriptPath(controlDir: string, nonce: string) {
  return join(controlDir, `discord-${Buffer.from(nonce).toString("base64url")}`);
}

export async function scriptDiscordFailures(
  controlDir: string,
  nonce: string,
  failures: DiscordFailure[],
) {
  await writeFile(scriptPath(controlDir, nonce), failures.join("\n"), { flag: "wx", mode: 0o600 });
}

export async function discordAttempts(controlDir: string, nonce: string): Promise<Attempt[]> {
  const lines = await readFile(scriptPath(controlDir, nonce) + ".attempts", "utf8");
  return lines
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Attempt);
}

/** Discord's create-message boundary. The Worker owns all DB, rendering and retry behavior. */
export async function startDiscordRecorder(runDir: string, retainedChannel?: string) {
  const token = randomBytes(32).toString("hex");
  const channel = "123456789012345678";
  const channels = new Set([channel, retainedChannel]);
  const messagesFile = join(runDir, "discord-messages.jsonl");
  const controlDir = join(runDir, "control");
  const holdFile = join(controlDir, "discord-hold-response");
  await writeFile(messagesFile, "", { flag: "wx", mode: 0o600 });
  const ids = new Map<string, string>();
  const attempts = new Map<string, number>();

  async function post(request: IncomingMessage, response: ServerResponse) {
    const channelId = /^\/api\/v10\/channels\/(\d+)\/messages$/u.exec(request.url ?? "")?.[1];
    if (request.method !== "POST" || !channelId || !channels.has(channelId)) {
      response.writeHead(404).end();
      return;
    }
    if (request.headers.authorization !== `Bot ${token}`) {
      response.writeHead(401).end();
      return;
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request) {
      const buffer = Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > 64 * 1024) {
        response.writeHead(413).end();
        return;
      }
      chunks.push(buffer);
    }
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (
      typeof body?.content !== "string" ||
      !body.content.length ||
      body.content.length > 2_000 ||
      typeof body.nonce !== "string" ||
      !body.nonce.length ||
      body.nonce.length > 25 ||
      body.enforce_nonce !== true ||
      !Array.isArray(body.allowed_mentions?.parse) ||
      body.allowed_mentions.parse.length
    ) {
      response.writeHead(400).end();
      return;
    }
    const key = `${channelId}/${body.nonce}`;
    const script = scriptPath(controlDir, body.nonce);
    let outcome = "success";
    if (existsSync(script)) {
      const number = attempts.get(key) ?? 0;
      outcome = readFileSync(script, "utf8").split("\n")[number] ?? "success";
      attempts.set(key, number + 1);
      appendFileSync(
        script + ".attempts",
        `${JSON.stringify({ nonce: body.nonce, outcome, at: performance.now() })}\n`,
        { mode: 0o600 },
      );
      if (outcome === "rate-limit") {
        const seconds = discordRetryAfterMs / 1_000;
        response
          .writeHead(429, { "Content-Type": "application/json", "Retry-After": String(seconds) })
          .end(JSON.stringify({ retry_after: seconds }));
        return;
      }
      if (outcome === "unavailable" || outcome === "forbidden") {
        response.writeHead(outcome === "unavailable" ? 503 : 403).end();
        return;
      }
    }
    let id = ids.get(key);
    if (!id) {
      id = (100000000000000000n + BigInt(ids.size)).toString();
      appendFileSync(messagesFile, `${JSON.stringify({ id, channelId, body })}\n`);
      ids.set(key, id);
    }
    if (outcome === "lost-response") {
      response.destroy();
      return;
    }
    while (existsSync(holdFile) && !response.destroyed) await delay(30);
    if (!response.destroyed) {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ id }));
    }
  }

  const server = createServer((request, response) => {
    void post(request, response).catch(() => response.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing Discord fixture port.");
  return {
    port: address.port,
    channel,
    token,
    messagesFile,
    async close() {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
