/**
 * The desktop app looking after this computer's native-environment daemon (INV-2393, electron/this-computer.cjs),
 * with a fake daemon: started only while the switch is on, from the server's own description of it; started again
 * after a death on a growing wait, and after the sixth death in a row left stopped with the reason said; stopped at
 * once when its OS sandbox is unavailable; stopped with the app. And the page's one way to add a folder: the system
 * picker, opened by the app, whose answer — not anything the page sends — is the path.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { test } from "node:test";

type Call = (method: string, path: string, body?: Record<string, unknown>) => Promise<Record<string, unknown>>;
const app = createRequire(import.meta.url)("../../electron/this-computer.cjs") as {
  RESTART_DELAYS_MS: number[];
  thisComputerDaemon(options: Record<string, unknown>): { sync(): Promise<void>; stop(): void; state(): { state: string; reason?: string } };
  thisComputerCalls(options: { call: Call; pickFolder: (labels: { message: string; button: string }) => Promise<string | undefined>; daemon: { sync(): Promise<void> } }): {
    connect(agentId: string, labels?: Record<string, string>): Promise<Record<string, unknown>>;
    setEnabled(enabled: boolean): Promise<Record<string, unknown>>;
    runWithoutAsking(grantId: string, on: boolean): Promise<Record<string, unknown>>;
    setHosts(hosts: unknown[]): Promise<Record<string, unknown>>;
  };
};

class FakeDaemon extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed: string[] = [];
  kill(signal: string) { this.killed.push(signal); setImmediate(() => this.emit("exit", null, signal)); return true; }
  die(code = 1) { this.emit("exit", code, null); }
}

function harness(options: { enabled?: boolean; confined?: boolean; answers?: boolean } = {}) {
  let enabled = options.enabled ?? true;
  const reports: { state: string; reason?: string; computerName?: string }[] = [];
  const spawned: { command: string; args: string[]; env: Record<string, string>; daemon: FakeDaemon }[] = [];
  const timers: { at: number; run: () => void; id: number }[] = [];
  let clock = 0, ids = 0;
  const call: Call = async (method, path, body) => {
    if (method === "GET" && path === "/api/this-computer/daemon") return { enabled, bundle: "/app/docker/box/boxd.cjs", url: "http://127.0.0.1:13386", env: { BOXD_HEADLESS: "1", BOXD_TOKEN: "t" } };
    if (method === "POST" && path === "/api/this-computer/daemon") { reports.push(body as (typeof reports)[number]); return { ok: true }; }
    return { error: "unexpected" };
  };
  const daemon = app.thisComputerDaemon({
    call,
    spawn: (command: string, args: string[], spawnOptions: { env: Record<string, string> }) => { const fake = new FakeDaemon(); spawned.push({ command, args, env: spawnOptions.env, daemon: fake }); return fake; },
    fetchImpl: async () => {
      if (options.answers === false) throw new Error("connection refused");
      return new Response(JSON.stringify({ ok: true, headless: true, confinement: options.confined === false ? { active: false, reason: "sandbox-exec is missing" } : { active: true } }));
    },
    execPath: "/Applications/LumenBox.app/Contents/MacOS/LumenBox",
    baseEnv: { PATH: "/usr/bin", BOXD_NATIVE_SCREEN: "1", BOXD_REPOSITORIES: "[{\"path\":\"/\"}]" },
    computerName: () => "Chris的MacBook Pro",
    healthTimeoutMs: 1_000,
    now: () => clock,
    timers: {
      setTimeout: (run: () => void, ms: number) => { if (ms <= 300) { clock += ms; setImmediate(run); return 0; } const id = ++ids; timers.push({ at: clock + ms, run, id }); return id; },
      clearTimeout: (id: number) => { const at = timers.findIndex(timer => timer.id === id); if (at >= 0) timers.splice(at, 1); },
      setInterval: () => 1, clearInterval: () => {},
    },
  });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
  /** Moves the clock to the next waiting restart and runs it. */
  const wait = async () => { timers.sort((a, b) => a.at - b.at); const next = timers.shift(); if (next === undefined) return undefined; const waited = next.at - clock; clock = next.at; next.run(); await settle(); return waited; };
  return { daemon, reports, spawned, settle, wait, pending: () => timers.length, turn: (on: boolean) => { enabled = on; }, states: () => reports.map(report => report.state) };
}

test("on: the daemon starts from the server's description, without box-daemon settings the app inherited, and is reported running under the computer's name; off: it is stopped and nothing starts", async () => {
  const at = harness();
  await at.daemon.sync(); await at.settle();
  assert.equal(at.spawned.length, 1);
  const [started] = at.spawned;
  assert.deepEqual(started!.args, ["/app/docker/box/boxd.cjs"]);
  assert.equal(started!.env.ELECTRON_RUN_AS_NODE, "1", "run by the app's own binary as node");
  assert.equal(started!.env.BOXD_TOKEN, "t");
  assert.equal(started!.env.BOXD_NATIVE_SCREEN, undefined, "the screen is never opened by an inherited setting");
  assert.equal(started!.env.BOXD_REPOSITORIES, undefined, "nor roots inherited from whoever started the app");
  assert.deepEqual(at.states(), ["starting", "running"]);
  assert.equal(at.reports.at(-1)!.computerName, "Chris的MacBook Pro");
  at.turn(false);
  await at.daemon.sync(); await at.settle();
  assert.deepEqual(started!.daemon.killed, ["SIGTERM"]);
  assert.equal(at.daemon.state().state, "stopped");
  assert.equal(at.pending(), 0, "a stop asked for is not a death: nothing restarts it");
  const off = harness({ enabled: false });
  await off.daemon.sync(); await off.settle();
  assert.equal(off.spawned.length, 0, "the switch off: no daemon at all");
  assert.deepEqual(off.states(), ["stopped"]);
});

test("a daemon that dies is started again after 2, 4, 8, 16, 32 seconds; the sixth death in a row leaves it failed, said with the reason, and no seventh start", async () => {
  const at = harness();
  await at.daemon.sync(); await at.settle();
  const waits: number[] = [];
  for (let death = 1; death <= 6; death++) {
    at.spawned.at(-1)!.daemon.die(1);
    await at.settle();
    if (death <= 5) {
      assert.equal(at.daemon.state().state, "restarting", `death ${death}: restarting, and the page can see it`);
      waits.push((await at.wait())!);
    }
  }
  assert.deepEqual(waits, app.RESTART_DELAYS_MS);
  assert.equal(at.spawned.length, 6);
  assert.equal(at.daemon.state().state, "failed");
  assert.match(at.daemon.state().reason ?? "", /stopped 6 times in a row/);
  assert.equal(at.pending(), 0, "no loop: nothing is waiting to start it again");
  await at.daemon.sync(); await at.settle();
  assert.equal(at.spawned.length, 7, "turning it on again (or starting the app) is a fresh try");
});

test("a daemon whose OS sandbox is unavailable is stopped at once and said to be unconfined; one that never answers is stopped and retried", async () => {
  const unconfined = harness({ confined: false });
  await unconfined.daemon.sync(); await unconfined.settle();
  assert.deepEqual(unconfined.spawned[0]!.daemon.killed, ["SIGTERM"]);
  assert.deepEqual(unconfined.daemon.state(), { state: "unconfined", reason: "sandbox-exec is missing" });
  assert.equal(unconfined.pending(), 0, "not retried: starting it again changes nothing");
  const silent = harness({ answers: false });
  await silent.daemon.sync(); await silent.settle();
  assert.deepEqual(silent.spawned[0]!.daemon.killed, ["SIGTERM"]);
  assert.equal(silent.daemon.state().state, "restarting");
  assert.match(silent.daemon.state().reason ?? "", /did not answer \(connection refused\)/);
});

test("the app quitting stops the daemon, and a restart that was waiting does not happen", async () => {
  const at = harness();
  await at.daemon.sync(); await at.settle();
  at.spawned[0]!.daemon.die(1); await at.settle();
  assert.equal(at.pending(), 1);
  at.daemon.stop();
  assert.equal(at.pending(), 0);
  const fresh = harness();
  await fresh.daemon.sync(); await fresh.settle();
  fresh.daemon.stop(); await fresh.settle();
  assert.deepEqual(fresh.spawned[0]!.daemon.killed, ["SIGTERM"]);
  assert.equal(fresh.spawned.length, 1, "its exit is not a death to restart");
});

test("connecting a folder: the app opens the system picker for the agent and sends the path the person chose; cancelled, nothing is sent", async () => {
  const sent: { method: string; path: string; body?: Record<string, unknown> }[] = [];
  let choice: string | undefined;
  const asked: { message: string; button: string }[] = [];
  const calls = app.thisComputerCalls({
    call: async (method, path, body) => { sent.push({ method, path, ...(body !== undefined ? { body } : {}) }); return { ok: true }; },
    pickFolder: async labels => { asked.push(labels); return choice; },
    daemon: { sync: async () => { sent.push({ method: "SYNC", path: "" }); } },
  });
  assert.deepEqual(await calls.connect("ada", { message: "Choose a folder Ada may read", button: "Connect", path: "/etc" }), { cancelled: true });
  assert.equal(sent.length, 0, "cancelled: nothing reaches the server");
  assert.deepEqual(asked, [{ message: "Choose a folder Ada may read", button: "Connect" }], "the page names only the words; a path it sends is not even read");
  choice = "/Users/chris/Projects/projectA";
  await calls.connect("ada", { message: "m", button: "b" });
  assert.deepEqual(sent, [{ method: "POST", path: "/api/this-computer/connect", body: { agentId: "ada", path: "/Users/chris/Projects/projectA" } }]);
  await calls.setEnabled(true);
  assert.deepEqual(sent.slice(1).map(entry => entry.method + " " + entry.path), ["POST /api/this-computer/enabled", "SYNC ", "GET /api/this-computer"], "the switch, then the daemon brought in line");
  // INV-2394: a folder's "run without asking" and the list of sites go the same way, from the app only.
  await calls.runWithoutAsking("lg_1", true);
  await calls.setHosts(["github.com", 7]);
  assert.deepEqual(sent.slice(-2), [{ method: "POST", path: "/api/this-computer/run-without-asking", body: { grantId: "lg_1", on: true } }, { method: "POST", path: "/api/this-computer/hosts", body: { hosts: ["github.com", "7"] } }]);
});
