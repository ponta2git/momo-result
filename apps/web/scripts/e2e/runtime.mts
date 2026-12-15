import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { runCommand } from "../process.mts";
import type { CommandOptions } from "../process.mts";
export { createInterruptionSignal, runCommand, stopProcessGroup } from "../process.mts";

const toolEnvironmentNames = [
  "ALL_PROXY",
  "CI",
  "COLORTERM",
  "COMSPEC",
  "COURSIER_CACHE",
  "COURSIER_REPOSITORIES",
  "CURL_CA_BUNDLE",
  "DEVELOPER_DIR",
  "FORCE_COLOR",
  "GIT_SSL_CAINFO",
  "HOME",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "IVY_HOME",
  "JAVA_HOME",
  "JAVA_OPTS",
  "JAVA_TOOL_OPTIONS",
  "JDK_JAVA_OPTIONS",
  "LANG",
  "LC_ALL",
  "LOGNAME",
  "MAVEN_OPTS",
  "NODE_EXTRA_CA_CERTS",
  "NODE_OPTIONS",
  "NO_COLOR",
  "NO_PROXY",
  "NPM_CONFIG_CAFILE",
  "PATH",
  "Path",
  "PATHEXT",
  "PLAYWRIGHT_BROWSERS_PATH",
  "PLAYWRIGHT_WORKERS",
  "PNPM_HOME",
  "PWDEBUG",
  "REQUESTS_CA_BUNDLE",
  "SBT_HOME",
  "SBT_OPTS",
  "SCALA_HOME",
  "SDKROOT",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "SystemRoot",
  "TEMP",
  "TERM",
  "TMP",
  "TMPDIR",
  "TZ",
  "USER",
  "USERPROFILE",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_RUNTIME_DIR",
  "_JAVA_OPTIONS",
  "all_proxy",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "npm_config_cafile",
];

export function runPlaywrightCommand(args: string[], options: CommandOptions) {
  // Direct CLI ownership lets SIGINT reach Playwright's teardown without a package-manager
  // launcher forwarding the same signal a second time.
  const playwrightCli = fileURLToPath(import.meta.resolve("@playwright/test/cli"));
  return runCommand(process.execPath, [playwrightCli, "test", ...args], {
    ...options,
    interruptSignal: "SIGINT",
  });
}

export function findFreePort() {
  return new Promise<number>((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (typeof address === "object" && address?.port) {
          resolvePort(address.port);
          return;
        }
        reject(new Error("Failed to allocate a local port."));
      });
    });
  });
}

export function childEnvironment(additions: NodeJS.ProcessEnv) {
  const environment: NodeJS.ProcessEnv = {};
  for (const name of toolEnvironmentNames) {
    const value = process.env[name];
    if (value !== undefined) environment[name] = value;
  }
  for (const [name, value] of Object.entries(additions)) {
    if (value !== undefined) environment[name] = value;
  }
  return environment;
}

export function configureDockerHost() {
  if (process.env["DOCKER_HOST"]) {
    return;
  }
  const dockerDesktopSocket = join(homedir(), ".docker", "run", "docker.sock");
  if (existsSync(dockerDesktopSocket)) {
    process.env["DOCKER_HOST"] = `unix://${dockerDesktopSocket}`;
  }
}
