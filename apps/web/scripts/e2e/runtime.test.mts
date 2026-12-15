import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { runCommand, stopProcessGroup } from "./runtime.mts";

test("a missing command and nonzero exit reject rather than hanging the runner", async () => {
  await assert.rejects(
    runCommand("momo-e2e-command-that-does-not-exist", [], {
      label: "missing fixture command",
    }),
    { code: "ENOENT" },
  );
  await assert.rejects(
    runCommand(process.execPath, ["-e", "process.exit(7)"], {
      label: "failed fixture command",
    }),
    /failed fixture command exited with code 7/u,
  );
});

// POSIX groups let a completed launcher retain ownership of its descendants.
// Windows uses single-process termination and does not provide this group contract.
for (const abort of [false, true]) {
  test(
    `owned descendants stop ${abort ? "when interrupted" : "after their launcher exits"}`,
    {
      skip: process.platform === "win32",
      timeout: 15_000,
    },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "momo-e2e-process-"));
      const ready = join(directory, "child.pid");
      const controller = new AbortController();
      const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        detached: true,
        stdio: "ignore",
      });
      const childCode = `require('node:fs').writeFileSync(${JSON.stringify(ready)}, String(process.pid)); setInterval(() => {}, 1000);`;
      const launcherCode = `const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(childCode)}], { stdio: 'ignore' }); ${abort ? "setInterval(() => {}, 1000);" : "child.unref(); const timer = setInterval(() => { if (require('node:fs').existsSync(process.argv[1])) { clearInterval(timer); process.exit(0); } }, 10);"}`;
      // Attach the rejection handler immediately, before driving the interruption.
      const result = runCommand(process.execPath, ["-e", launcherCode, ready], {
        label: "owned fixture launcher",
        signal: controller.signal,
      }).then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      try {
        const pid = await readStartedPid(ready);
        if (abort) controller.abort(new Error("test interruption"));
        const outcome = await result;
        assert.equal(outcome.ok, !abort);
        assert.equal(await isRunning(pid), false, "the owned descendant must be reaped");
        assert.equal(
          await isRunning(unrelated.pid),
          true,
          "another process group must remain alive",
        );
      } finally {
        controller.abort();
        await result;
        await stopProcessGroup(unrelated);
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
}

test(
  "sends TERM before forcibly stopping an uncooperative process",
  { skip: process.platform === "win32", timeout: 5_000 },
  async () => {
    const code = `
process.on("SIGTERM", () => process.send("TERM"));
process.send("ready");
setInterval(() => {}, 1_000);
`;
    const child = spawn(process.execPath, ["-e", code], {
      detached: true,
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    try {
      const [ready] = await once(child, "message");
      assert.equal(ready, "ready");
      const signals: unknown[] = [];
      child.on("message", (message) => signals.push(message));
      const exited = once(child, "exit");
      await stopProcessGroup(child, { graceMs: 1_000 });
      const [, signal] = await exited;
      assert.deepEqual(signals, ["TERM"]);
      assert.equal(signal, "SIGKILL");
    } finally {
      await stopProcessGroup(child, { signal: "SIGKILL" });
    }
  },
);

async function readStartedPid(path: string) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try {
      const pid = Number(await readFile(path, "utf8"));
      if (Number.isInteger(pid) && pid > 0) return pid;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    await delay(20);
  }
  throw new Error("The owned child did not become ready.");
}

async function isRunning(pid: number | undefined) {
  try {
    const { stdout } = await promisify(execFile)("ps", ["-p", String(pid), "-o", "stat="]);
    return stdout.trim() !== "" && !stdout.trim().startsWith("Z");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === 1) return false;
    throw error;
  }
}
