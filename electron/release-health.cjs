const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { valid } = require("./health-contract.cjs");

function stackHash(error) {
  // Frame locations in the shipped shell only. Never use the exception text or the installation root.
  try {
    const frames = String(error.stack).split("\n").slice(1)
      .map(line => /^\s+at .*[/\\]electron[/\\]([\w-]+\.cjs:\d+:\d+)\)?$/.exec(line)?.[1])
      .filter(Boolean).slice(0, 12);
    if (frames.length) return createHash("sha256").update(frames.join("\n")).digest("hex");
  } catch {}
}

function policy(env) {
  const mode = env.LUMENBOX_HEALTH;
  const token = env.LUMENBOX_HEALTH_TOKEN;
  delete env.LUMENBOX_HEALTH_TOKEN;
  if (!mode || mode === "local") return { mode: "local" };
  if (mode === "self-hosted" && token?.length >= 32 && !/\s/.test(token)) {
    try {
      const url = new URL(env.LUMENBOX_HEALTH_ORIGIN);
      if (url.protocol === "https:" && url.href === url.origin + "/") {
        return { mode, token, endpoint: url.origin + "/v1/release-health" };
      }
    } catch {}
  }
  return { mode: "off" };
}

async function submit({ token, endpoint }, record, send) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await send(endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(record),
      });
      await response.body?.cancel();
      if (response.status < 500 && response.status !== 429) return;
    } catch {}
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)).unref());
  }
}

function begin(dir, config, release, send = fetch) {
  const marker = path.join(dir, "startup-attempts");
  const file = path.join(dir, "release-health.json");
  function write(target, contents) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(target + ".tmp", contents, { mode: 0o600 });
      fs.renameSync(target + ".tmp", target);
    } catch {} // Diagnostics must not prevent launch.
  }
  let failures = 0;
  try {
    const value = fs.readFileSync(marker, "utf8");
    if (value === "1" || value === "2") failures = Number(value);
  } catch {}
  const safeMode = failures >= 2;
  write(marker, String(Math.min(2, failures + 1)));

  let history = [];
  const current = { schema: 1, id: randomUUID(), platform: "desktop", ...release,
    startup: "unknown", session: "unknown", anr: null, safeMode };
  const enabled = config.mode !== "off" && valid(current);
  const destination = config.endpoint && createHash("sha256").update(config.endpoint).digest("hex");
  if (enabled) {
    try {
      const previous = JSON.parse(fs.readFileSync(file, "utf8"));
      history = previous.history.filter(valid).slice(-99);
      if (valid(previous.current)) {
        history.push(previous.current);
        if (destination && previous.destination === destination) void submit(config, previous.current, send);
      }
    } catch {}
  } else {
    for (const name of [file, file + ".tmp"]) {
      try { fs.rmSync(name, { force: true }); } catch {}
    }
  }
  function save() {
    if (enabled) write(file, JSON.stringify({ current, history, destination }));
  }
  save();
  return {
    safeMode,
    journey: require("./journeys.cjs").journeys(dir, enabled ? config : { mode: "off" }, release, send),
    ready() {
      if (current.startup === "ready") return;
      current.startup = "ready";
      write(marker, "0");
      save();
    },
    failed() {
      if (current.startup !== "ready") current.startup = "failed";
      save();
    },
    crash(error) {
      if (current.startup !== "ready") current.startup = "failed";
      current.session = "crash";
      if (enabled && error) current.stackHash = stackHash(error);
      save();
    },
    quit() {
      if (current.session !== "crash") current.session = "clean";
      if (current.startup === "unknown") write(marker, String(failures));
      save();
    },
  };
}

function startHealth(app, env, runtime) {
  const config = policy(env);
  const { version, buildCommit } = require("../package.json");
  const health = begin(app.getPath("userData"), config, {
    os: { darwin: "macos", linux: "linux", win32: "windows" }[runtime.platform],
    osMajor: parseInt(runtime.getSystemVersion(), 10),
    version: version.split("-")[0],
    build: /^[a-f0-9]{7,40}$/i.test(buildCommit) ? String(BigInt("0x" + buildCommit.slice(0, 16))) : "0",
    channel: !app.isPackaged ? "dev" : version.includes("-") ? "beta" : "stable",
  });
  health.traceSends = config.mode === "self-hosted" && env.LUMENBOX_SEND_TRACE === "1";
  if (health.safeMode) app.disableHardwareAcceleration();
  runtime.on("uncaughtExceptionMonitor", error => health.crash(error));
  app.on("render-process-gone", (_event, _contents, details) => {
    if (["crashed", "oom", "abnormal-exit"].includes(details.reason)) health.crash();
  });
  app.on("will-quit", () => health.quit());
  return health;
}

module.exports = { begin, policy, startHealth };
