/**
 * This computer (本机) in the desktop app (INV-2393, docs/96 §9): the app runs this computer's
 * native-environment daemon while the person lets agents use this computer, and it is the only
 * way a folder enters the list of connected folders.
 *
 * The daemon is the same headless box daemon `agentbox host up` and an organisation node start
 * (src/box/headless-boxd.ts). The app asks the personal server how to start it
 * (`GET /api/this-computer/daemon`: the bundle, the environment, the address), starts it, waits
 * for its health answer, and tells the server how it is every half minute
 * (`POST /api/this-computer/daemon`), which registers it as this computer's native environment
 * and is how another device knows this computer is online. A daemon that dies is started again
 * after 2, 4, 8, 16, 32 seconds; the sixth exit in a row leaves it stopped and says so — `failed`,
 * with the reason, on Settings → 本机 — instead of looping. Turning the switch off and on, or
 * starting the app again, tries afresh. A daemon whose OS sandbox is not available is stopped at
 * once (`unconfined`): on someone's own computer nothing runs unconfined. Quitting the app stops
 * the daemon with it.
 *
 * A folder is connected only from here: `connect(agentId)` opens the system folder picker in the
 * main process and sends the path the person chose to the server with the shell token, which no
 * page holds. The page asks; it never names a path.
 *
 * Electron-free on purpose, like machine-use.cjs: the shell passes in the server call, the folder
 * picker, the process starter, `fetch` and the clock, so all of it is tested with doubles and a
 * fake daemon (src/web/this-computer-app.test.ts).
 */

/** Waits between a death and the next start: bounded, then it stops trying. */
const RESTART_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 32_000];
/** A daemon that stayed up this long has its restart count forgotten. */
const STABLE_AFTER_MS = 10 * 60_000;
const HEARTBEAT_MS = 30_000;

/**
 * The supervisor. `call(method, path, body)` reaches the personal server as the app (UI token and
 * shell token) and resolves with its JSON, or `{ error }`. `spawn(command, args, options)` is
 * child_process.spawn. `computerName()` is the system's name for this computer.
 */
function thisComputerDaemon({ call, spawn, fetchImpl = fetch, execPath, baseEnv = {}, computerName = () => "", log = () => {}, output = () => {}, timers = { setTimeout, clearTimeout, setInterval, clearInterval }, now = Date.now, healthTimeoutMs = 20_000 }) {
  let child = null;
  let state = { state: "stopped" };
  let failures = 0;
  let startedAt = 0;
  let restartTimer = null;
  let heartbeat = null;
  let deliberate = false;
  let generation = 0;

  const report = () => call("POST", "/api/this-computer/daemon", { ...state, computerName: computerName() }).then(answer => {
    if (answer && answer.error) log(`this computer: the server did not take the daemon's state (${answer.error})`);
  }, error => log(`this computer: could not reach the server (${error.message})`));
  const set = (next, reason) => {
    state = reason ? { state: next, reason: String(reason).slice(0, 600) } : { state: next };
    log(`this computer: daemon ${next}${reason ? `: ${reason}` : ""}`);
    return report();
  };

  async function healthy(url, mine) {
    const until = now() + healthTimeoutMs;
    let last = "no answer";
    while (now() < until && mine === generation) {
      try {
        const response = await fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(2_000) });
        if (response.ok) return await response.json().catch(() => ({}));
        last = `HTTP ${response.status}`;
      } catch (error) {
        last = error.message;
      }
      await new Promise(resolve => timers.setTimeout(resolve, 300));
    }
    throw new Error(`the daemon at ${url} did not answer (${last})`);
  }

  function kill() {
    if (!child) return;
    deliberate = true;
    try { child.kill("SIGTERM"); } catch {}
    child = null;
  }

  function scheduleRestart(reason) {
    failures += 1;
    if (failures > RESTART_DELAYS_MS.length) return set("failed", `it stopped ${failures} times in a row; the last time: ${reason}`);
    const delay = RESTART_DELAYS_MS[failures - 1];
    restartTimer = timers.setTimeout(() => { restartTimer = null; void start(); }, delay);
    return set("restarting", reason);
  }

  async function start() {
    if (child) return;
    const mine = ++generation;
    const spec = await call("GET", "/api/this-computer/daemon");
    if (mine !== generation) return;
    if (!spec || spec.error) return set("failed", `the server did not say how to start it (${spec ? spec.error : "no answer"})`);
    if (!spec.enabled) return set("stopped");
    if (spec.missing) return set("failed", spec.missing);
    await set("starting");
    // The app's own environment, without any box-daemon setting it may have inherited: the server's are the daemon's.
    const inherited = Object.fromEntries(Object.entries(baseEnv).filter(([name]) => !name.startsWith("BOXD_")));
    deliberate = false;
    const started = spawn(execPath, [spec.bundle], { env: { ...inherited, ELECTRON_RUN_AS_NODE: "1", ...spec.env }, stdio: ["ignore", "pipe", "pipe"] });
    child = started;
    startedAt = now();
    started.stdout?.on("data", chunk => output(String(chunk)));
    started.stderr?.on("data", chunk => output(String(chunk)));
    started.on("error", error => output(`spawn failed: ${error.message}\n`));
    started.on("exit", (code, signal) => {
      if (child === started) child = null;
      if (deliberate || mine !== generation) return;
      if (now() - startedAt > STABLE_AFTER_MS) failures = 0;
      void scheduleRestart(`it exited (${signal ?? code})`);
    });
    try {
      const health = await healthy(spec.url, mine);
      if (mine !== generation || child !== started) return;
      // On someone's own computer nothing runs unconfined: no sandbox, no daemon.
      if (health.confinement && health.confinement.active === false) {
        kill();
        return set("unconfined", health.confinement.reason || "the OS sandbox is not available");
      }
      return set("running");
    } catch (error) {
      if (mine !== generation || child !== started) return;
      kill();
      return scheduleRestart(error.message);
    }
  }

  return {
    /** Reads the switch and starts or stops the daemon to match it; a fresh try after a failure. */
    async sync() {
      if (restartTimer) { timers.clearTimeout(restartTimer); restartTimer = null; }
      if (!heartbeat) heartbeat = timers.setInterval(() => { void report(); }, HEARTBEAT_MS);
      const spec = await call("GET", "/api/this-computer/daemon");
      if (spec && !spec.error && !spec.enabled) {
        generation += 1;
        kill();
        failures = 0;
        return set("stopped");
      }
      if (child) return report();
      failures = 0;
      return start();
    },
    /** The app is quitting: the daemon goes with it. */
    stop() {
      generation += 1;
      if (restartTimer) timers.clearTimeout(restartTimer);
      if (heartbeat) timers.clearInterval(heartbeat);
      restartTimer = heartbeat = null;
      kill();
      state = { state: "stopped" };
    },
    state: () => ({ ...state }),
  };
}

/**
 * What the page may ask (preload `lumenboxShell.thisComputer`). `pickFolder({ message, button })`
 * opens the system folder picker and resolves with the chosen path, or undefined when the person
 * cancelled. Every change goes to the server with the shell token, and the daemon is brought in
 * line with the switch afterwards.
 */
function thisComputerCalls({ call, pickFolder, daemon }) {
  const words = value => String(value ?? "").slice(0, 200);
  return {
    get: () => call("GET", "/api/this-computer"),
    async connect(agentId, labels = {}) {
      const path = await pickFolder({ message: words(labels.message), button: words(labels.button) });
      if (path === undefined) return { cancelled: true };
      return call("POST", "/api/this-computer/connect", { agentId: String(agentId), path });
    },
    setMode: (grantId, mode) => call("POST", "/api/this-computer/mode", { grantId: String(grantId), mode: String(mode) }),
    disconnect: grantId => call("POST", "/api/this-computer/disconnect", { grantId: String(grantId) }),
    // INV-2394: the folder's "run commands without asking" and the list of sites, as the app only may change them.
    runWithoutAsking: (grantId, on) => call("POST", "/api/this-computer/run-without-asking", { grantId: String(grantId), on: on === true }),
    setHosts: hosts => call("POST", "/api/this-computer/hosts", { hosts: (Array.isArray(hosts) ? hosts : []).map(host => words(host)).slice(0, 200) }),
    async setEnabled(enabled) {
      const answer = await call("POST", "/api/this-computer/enabled", { enabled: enabled === true });
      if (!answer.error) await daemon.sync();
      return answer.error ? answer : call("GET", "/api/this-computer");
    },
  };
}

module.exports = { HEARTBEAT_MS, RESTART_DELAYS_MS, thisComputerCalls, thisComputerDaemon };
