import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { parseRelayCliArgs, runRelayCli } from "./relay-cli.ts";

useTempDirCleanup();

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

test("parseRelayCliArgs supports defaults, env vars, flags, and rejects invalid inputs", () => {
  const defaults = parseRelayCliArgs([], {});
  assert.deepEqual(defaults, {
    action: "serve",
    host: "0.0.0.0",
    port: 8787,
    trustedProxies: [],
    maxConnectionsPerIpPerMinute: 120,
    maxTotalSockets: 10_000,
    memoryWatermarkBytes: 0,
    adminHost: "127.0.0.1",
    adminPort: null,
    adminToken: "",
    adminShowIp: false,
    statsFile: "",
  });

  const configured = parseRelayCliArgs(
    [
      "--port",
      "9000",
      "--trusted-proxy=127.0.0.1,10.0.0.1",
      "--max-conn-per-ip",
      "60",
      "--max-memory-mb",
      "512",
      "--admin-host",
      "0.0.0.0",
      "--admin-port",
      "8788",
      "--admin-token",
      "topsecret",
      "--admin-show-ip",
      "--stats-file",
      "/tmp/relay-rrd.json",
    ],
    { RELAY_HOST: "127.0.0.1", RELAY_TRUSTED_PROXIES: "10.0.0.1,10.0.0.2" },
  );
  assert.equal(configured.host, "127.0.0.1");
  assert.equal(configured.port, 9000);
  assert.deepEqual(configured.trustedProxies, ["10.0.0.1", "10.0.0.2", "127.0.0.1"]);
  assert.equal(configured.maxConnectionsPerIpPerMinute, 60);
  assert.equal(configured.memoryWatermarkBytes, 512 * 1024 * 1024);
  assert.equal(configured.adminHost, "0.0.0.0");
  assert.equal(configured.adminPort, 8788);
  assert.equal(configured.adminToken, "topsecret");
  assert.equal(configured.adminShowIp, true);
  assert.equal(configured.statsFile, "/tmp/relay-rrd.json");

  assert.equal(parseRelayCliArgs(["--help"], {}).action, "help");
  assert.equal(parseRelayCliArgs(["-v"], {}).action, "version");
  assert.throws(() => parseRelayCliArgs(["--port", "70000"], {}), /--port/);
  assert.throws(() => parseRelayCliArgs(["--bogus"], {}), /Unknown option/);
  assert.throws(() => parseRelayCliArgs(["--host"], {}), /Missing value/);
});

test("runRelayCli prints help and version cleanly", async () => {
  const out: string[] = [];
  assert.equal(await runRelayCli(["--help"], {}, "1.2.3", { stdout: line => out.push(line) }), 0);
  assert.match(out.join("\n"), /^Usage: lumenbox-relay/);

  out.length = 0;
  assert.equal(await runRelayCli(["--version"], {}, "1.2.3", { stdout: line => out.push(line) }), 0);
  assert.deepEqual(out, ["1.2.3"]);
});

test("packed @lumenopen/lumenbox-relay binary starts, serves health/ready, and exits cleanly on SIGTERM", async () => {
  const outDir = tempDir("relay-npm-");
  execFileSync(process.execPath, [join(repoRoot, "scripts", "pack-relay-npm.mjs"), "--out", outDir, "--version", "9.9.9"], {
    cwd: repoRoot,
    stdio: "pipe",
  });

  const pkg = JSON.parse(execFileSync(process.execPath, ["-e", `process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(join(outDir, "package.json"))}, 'utf8'))`], { encoding: "utf8" })) as {
    name: string;
    version: string;
    bin: Record<string, string>;
    dependencies: Record<string, string>;
  };
  assert.equal(pkg.name, "@lumenopen/lumenbox-relay");
  assert.equal(pkg.version, "9.9.9");
  assert.deepEqual(pkg.dependencies, {});

  const binPath = join(outDir, pkg.bin["lumenbox-relay"]!);
  assert.equal(execFileSync(process.execPath, [binPath, "--version"], { encoding: "utf8" }).trim(), "9.9.9");

  const child = spawn(process.execPath, [binPath, "--host", "127.0.0.1", "--port", "0"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for relay startup: ${stdout}`)), 10_000);
    child.stdout.on("data", chunk => {
      stdout += String(chunk);
      const match = stdout.match(/listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]!);
      }
    });
    child.once("exit", code => {
      clearTimeout(timer);
      reject(new Error(`Relay exited early (${code}): ${stdout}`));
    });
  });

  const base = url.replace(/^ws:/, "http:").replace(/\/ws$/, "");
  assert.equal((await fetch(`${base}/health`)).status, 200);
  assert.equal((await fetch(`${base}/ready`)).status, 200);

  const exited = new Promise<number | null>(resolve => child.once("exit", code => resolve(code)));
  child.kill("SIGTERM");
  assert.equal(await exited, 0);
});
