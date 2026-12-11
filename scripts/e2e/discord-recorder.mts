import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** Discord's create-message boundary. The Worker owns all DB, rendering and retry behavior. */
export async function startDiscordRecorder(runDir: string, retainedChannel?: string) {
  const token = randomBytes(32).toString("hex");
  const channel = "123456789012345678";
  const channels = new Set([channel, retainedChannel]);
  const messagesFile = join(runDir, "discord-messages.jsonl");
  const holdFile = join(runDir, "control", "discord-hold-response");
  await writeFile(messagesFile, "", { flag: "wx", mode: 0o600 });
  const ids = new Map<string, string>();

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
    let id = ids.get(key);
    if (!id) {
      id = (100000000000000000n + BigInt(ids.size)).toString();
      appendFileSync(messagesFile, `${JSON.stringify({ id, channelId, body })}\n`);
      ids.set(key, id);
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
