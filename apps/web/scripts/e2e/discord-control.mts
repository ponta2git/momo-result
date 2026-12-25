import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type DiscordFailure = "rate-limit" | "unavailable" | "lost-response" | "forbidden";
type Attempt = { nonce: string; outcome: DiscordFailure | "success"; at: number };
export const discordRetryAfterMs = 1_500;

export function discordScriptPath(controlDir: string, nonce: string) {
  return join(controlDir, `discord-${Buffer.from(nonce).toString("base64url")}`);
}

export async function scriptDiscordFailures(
  controlDir: string,
  nonce: string,
  failures: DiscordFailure[],
) {
  await writeFile(discordScriptPath(controlDir, nonce), failures.join("\n"), {
    flag: "wx",
    mode: 0o600,
  });
}

export async function discordAttempts(controlDir: string, nonce: string): Promise<Attempt[]> {
  const lines = await readFile(discordScriptPath(controlDir, nonce) + ".attempts", "utf8");
  return lines
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Attempt);
}
