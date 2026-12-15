import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  discordAttempts,
  scriptDiscordFailures,
} from "../../apps/web/scripts/e2e/discord-control.mts";
import { command, requireSuccess } from "./worker-smoke-support.mts";

/** A pre-cutover analysis with its original plan; part zero was already delivered. */
export async function seedRetainedNotifications(
  container: string,
  controlDir: string,
  signal: AbortSignal,
) {
  const path = new URL(
    "../../apps/processing-worker/crates/notifications/src/render/fixtures/legacy-analysis.json",
    import.meta.url,
  );
  const fixture = JSON.parse(await readFile(path, "utf8")) as {
    payload: { notificationId: string; sourceJobId: string; data: { matches: unknown[] } };
    context: { channelId: string; webOrigin: string };
    rendererVersion: number;
    parts: { content: string; nonce: string }[];
  };
  assert.ok(fixture.parts.length > 1);
  assert.deepEqual(fixture.payload.data.matches, []); // This aggregate-only result has no match targets.
  const lastPart = fixture.parts.at(-1);
  assert.ok(lastPart);
  await scriptDiscordFailures(controlDir, lastPart.nonce, ["forbidden"]);
  const id = fixture.payload.notificationId;
  const cancelled = {
    ...fixture.payload,
    notificationId: id + "-cancelled",
    sourceJobId: fixture.payload.sourceJobId + "-cancelled",
  };
  const previousMessage = "999999999999999999";
  async function sql(statement: string, variables: Record<string, string> = {}) {
    const args = [
      "exec",
      "-i",
      container,
      "psql",
      "-XAtq",
      "-U",
      "postgres",
      "-d",
      "mom24_e2e",
      "-v",
      "ON_ERROR_STOP=1",
      ...Object.entries(variables).flatMap(([key, value]) => ["-v", `${key}=${value}`]),
    ];
    return requireSuccess(
      await command("docker", args, { input: statement, timeoutMs: 10_000, signal }),
      "Retained result fixture",
    );
  }
  await sql(
    `
    BEGIN;
    CREATE TEMP TABLE fixture (payload jsonb, status text);
    INSERT INTO fixture VALUES (:'pending'::jsonb, 'PENDING'), (:'cancelled'::jsonb, 'CANCELLED');
    INSERT INTO discord_notifications
      (id, family, kind, dedupe_key, schema_version, payload, payload_hash, status, attempt_count,
       cancel_reason, terminal_at, part_count, renderer_version, delivery_context)
    SELECT payload->>'notificationId', 'result', payload->>'kind', payload->>'notificationId',
      1, payload, encode(sha256(convert_to(payload::text,'UTF8')),'hex'), status,
      CASE WHEN status='PENDING' THEN 1 ELSE 0 END,
      CASE WHEN status='CANCELLED' THEN 'setting_off' END, CASE WHEN status='CANCELLED' THEN now() END,
      CASE WHEN status='PENDING' THEN :part_count ELSE 0 END, CASE WHEN status='PENDING' THEN :renderer END,
      CASE WHEN status='PENDING' THEN :'context'::jsonb END FROM fixture;
    INSERT INTO discord_notification_results (notification_id, kind, source_job_id, occurred_at, settings_generation)
      SELECT payload->>'notificationId', payload->>'kind', payload->>'sourceJobId', (payload->>'occurredAt')::timestamptz,
        (payload->>'settingsGeneration')::bigint FROM fixture;
    INSERT INTO discord_notification_parts
      (notification_id, part_no, status, attempt_count, send_started_at, delivered_at, delivered_message_id)
    SELECT :'id', i, CASE WHEN i=0 THEN 'DELIVERED' ELSE 'PENDING' END,
      CASE WHEN i=0 THEN 1 ELSE 0 END, CASE WHEN i=0 THEN now() END,
      CASE WHEN i=0 THEN now() END, CASE WHEN i=0 THEN :'previous_message' END
    FROM generate_series(0,:part_count-1) AS i;
    COMMIT;
  `,
    {
      pending: JSON.stringify(fixture.payload),
      cancelled: JSON.stringify(cancelled),
      context: JSON.stringify(fixture.context),
      part_count: String(fixture.parts.length),
      renderer: String(fixture.rendererVersion),
      id,
      previous_message: previousMessage,
    },
  );

  return {
    id,
    channel: fixture.context.channelId,
    async reached(status: "FAILED" | "DELIVERED", cycle: number) {
      const result = await sql(
        `SELECT n.status=:'status' AND n.retry_cycle=:cycle
        AND p.attempt_count=:cycle+1 AND (p.delivered_message_id IS NOT NULL)=(n.status='DELIVERED')
        FROM discord_notifications n JOIN discord_notification_parts p ON p.notification_id=n.id
        WHERE n.id=:'id' AND p.part_no=n.part_count-1;`,
        { id, status, cycle: String(cycle) },
      );
      return result === "t";
    },
    async verify(messagesFile: string) {
      const recorded = (await readFile(messagesFile, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(
          (line) =>
            JSON.parse(line) as {
              id: string;
              channelId: string;
              body: { content: string; nonce: string };
            },
        );
      assert.deepEqual(
        recorded.map(({ channelId, body }) => ({
          channelId,
          content: body.content,
          nonce: body.nonce,
        })),
        fixture.parts.slice(1).map((part) => ({ channelId: fixture.context.channelId, ...part })),
      );
      const evidence = await sql(
        `SELECT delivered_message_id FROM discord_notification_parts
        WHERE notification_id=:'id' AND status='DELIVERED' ORDER BY part_no;`,
        { id },
      );
      assert.deepEqual(evidence.split("\n"), [
        previousMessage,
        ...recorded.map((message) => message.id),
      ]);
      assert.equal(new Set(evidence.split("\n")).size, fixture.parts.length);
      assert.deepEqual(
        (await discordAttempts(controlDir, lastPart.nonce)).map((attempt) => attempt.outcome),
        ["forbidden", "success"],
      );
      assert.equal(
        await sql("SELECT status FROM discord_notifications WHERE id=:'id';", {
          id: cancelled.notificationId,
        }),
        "CANCELLED",
      );
    },
  };
}
