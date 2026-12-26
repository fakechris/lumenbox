const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { validJourney, buckets } = require("./health-contract.cjs");

function bucket(ms) {
  return buckets[[1000, 5000, 30000, 120000].filter(limit => ms >= limit).length];
}

function journeys(dir, config, release, send = fetch, now = () => performance.now()) {
  const file = path.join(dir, "journeys.json");
  const idle = () => {};
  if (config.mode === "off") {
    for (const name of [file, file + ".tmp"]) {
      try { fs.rmSync(name, { force: true }); } catch {}
    }
    return () => idle;
  }
  const endpoint = config.mode === "self-hosted" && new URL("/v1/journeys", config.endpoint).href;
  const destination = endpoint && createHash("sha256").update(endpoint).update("\0").update(config.token).digest("hex");
  let rows = [];
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (destination === saved.destination) {
      rows = saved.rows.filter(row => validJourney(row.record) && row.record.platform === "desktop").slice(-100)
        .map(({ record, pending }) => ({ record, pending: pending === true }));
    }
  } catch {}

  function save() {
    try {
      fs.writeFileSync(file + ".tmp", JSON.stringify({ destination, rows }), { mode: 0o600 });
      fs.renameSync(file + ".tmp", file);
    } catch {}
  }

  let busy = false;
  async function flush() {
    if (busy || !endpoint) return;
    busy = true;
    while (true) {
      const row = rows.find(item => item.pending);
      if (!row) break;
      try {
        const response = await send(endpoint, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
          headers: { Authorization: "Bearer " + config.token, "Content-Type": "application/json" },
          body: JSON.stringify(row.record),
        });
        await response.body?.cancel();
        if (response.status !== 204 && ![400, 409].includes(response.status)) throw new Error();
        row.pending = false;
        save();
      } catch {
        setTimeout(() => { busy = false; void flush(); }, 60000).unref();
        return;
      }
    }
    busy = false;
  }

  function add(record) {
    if (!validJourney(record)) return;
    rows = rows.filter(row => row.record.id !== record.id).slice(-99);
    rows.push({ record, pending: !!endpoint });
    save();
    void flush();
  }
  save();
  void flush();
  return event => {
    const start = now();
    const attempt = { schema: 1, platform: "desktop", ...release, id: randomUUID(), event };
    add({ ...attempt, outcome: "started", duration: "none", code: "none" });
    let done = false;
    return (outcome, code = "none") => {
      if (done) return;
      done = true;
      add({ ...attempt, outcome, code, duration: bucket(now() - start) });
    };
  };
}

// The renderer only knows a local sequence number. No business identifier enters the journal.
function pageJourneys(start) {
  const pending = new Map();
  return (key, event, outcome, code) => {
    if (!Number.isSafeInteger(key) || !["first_reply", "share"].includes(event)) return;
    if (outcome === "started") {
      pending.get(key)?.finish("interrupted", "abandoned");
      if (pending.size >= 100) pending.delete(pending.keys().next().value);
      pending.set(key, { event, finish: start(event) });
    } else if (pending.get(key)?.event === event) {
      pending.get(key).finish(outcome, code);
      pending.delete(key);
    }
  };
}

async function measure(start, event, operation) {
  const finish = start(event);
  try {
    const result = await operation();
    if (event === "login" && result === undefined) finish("interrupted", "cancelled");
    else if (event === "notification" && (!result || result.error)) finish("failure", "unavailable");
    else finish("success");
    return result;
  } catch (error) {
    finish("failure", error?.code === "unreachable" ? "network" : "other");
    throw error;
  }
}

module.exports = { journeys, pageJourneys, measure };
