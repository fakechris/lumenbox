// A separate, opt-in collector. Never start a listener in the product web server.
import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { journeyStore } from "./journey-store.mjs";
import contract from "../electron/health-contract.cjs";

const retention = 30 * 86400;

export function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY, received INTEGER, body TEXT);
    CREATE INDEX IF NOT EXISTS by_time ON reports(received)`);
  const prune = db.prepare("DELETE FROM reports WHERE received < unixepoch() - ?");
  const insert = db.prepare("INSERT OR IGNORE INTO reports VALUES (?,unixepoch(),?)");
  const lookup = db.prepare("SELECT body FROM reports WHERE id=?");
  return {
    ...journeyStore(db, retention),
    close: () => db.close(),
    record(event) {
      if (!contract.valid(event)) return 400;
      const body = JSON.stringify(event, contract.fields);
      prune.run(retention);
      if (insert.run(event.id, body).changes) return 204;
      return lookup.get(event.id)?.body === body ? 204 : 409;
    },
    summary() {
      prune.run(retention);
      return summarize(db.prepare("SELECT body FROM reports").iterate());
    },
  };
}

export function collector(store, token) {
  if (!token || token.length < 32 || /\s/.test(token)) throw new Error("Set a dedicated HEALTH_WRITE_TOKEN (32+ characters)");
  const expected = Buffer.from(`Bearer ${token}`);
  return createServer({ requestTimeout: 10000 }, async (req, res) => {
    function end(code) {
      res.writeHead(code, { Connection: "close" }).end();
    }
    if (req.method !== "POST" || !["/v1/release-health", "/v1/journeys"].includes(req.url)) return end(404);
    const actual = Buffer.from(req.headers.authorization ?? "");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return end(401);
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return end(415);
    const chunks = [];
    let size = 0;
    let event;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 2048) return end(413);
        chunks.push(chunk);
      }
      event = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      return end(400);
    }
    try {
      end(req.url === "/v1/journeys" ? store.recordJourney(event) : store.record(event));
    } catch {
      end(503);
    }
  });
}

function metric(count, denominator, total) {
  return { count, denominator, unknown: total - denominator, rate: denominator ? count / denominator : null };
}

function summarize(rows) {
  const groups = new Map();
  for (const row of rows) {
    const event = JSON.parse(row.body);
    const { platform, version, build, os = platform, osMajor, channel } = event;
    const release = { platform, version, build, os, osMajor, channel };
    const key = JSON.stringify(release);
    if (!groups.has(key)) groups.set(key, {
      release, total: 0, ready: 0, failed: 0, clean: 0, crash: 0, anr: 0, observed: 0, safeMode: 0, stacks: {},
    });
    const g = groups.get(key);
    g.total++;
    if (event.startup !== "unknown") g[event.startup]++;
    if (event.session !== "unknown") g[event.session]++;
    if (event.safeMode) g.safeMode++;
    if (event.anr !== null) g.observed++;
    if (event.anr) g.anr++;
    if (event.stackHash) g.stacks[event.stackHash] = (g.stacks[event.stackHash] ?? 0) + 1;
  }
  return Array.from(groups.values(), g => {
    const startupFailure = metric(g.failed, g.failed + g.ready, g.total);
    const crashFree = metric(g.clean, g.clean + g.crash, g.total);
    const anr = g.release.platform === "android" ? metric(g.anr, g.observed, g.total) : undefined;
    const alerts = [];
    if (startupFailure.denominator >= 20 && startupFailure.rate >= 0.05) alerts.push("startupFailure");
    if (crashFree.denominator >= 20 && crashFree.rate <= 0.99) alerts.push("crashFree");
    if (anr && anr.denominator >= 20 && anr.rate >= 0.01) alerts.push("anr");
    return { ...g.release, total: g.total, safeMode: g.safeMode, startupFailure, crashFree, anr, stacks: g.stacks, alerts };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , command, path] = process.argv;
  if (!path || !["serve", "report", "local", "journeys", "local-journeys"].includes(command)) throw new Error("Expected serve|report|journeys <database> or local|local-journeys <json>");
  process.umask(0o077);
  const local = command.startsWith("local");
  if (!local && command !== "serve" && !existsSync(path)) throw new Error("Missing collector database");
  const store = openStore(local ? ":memory:" : path);
  if (command === "serve") {
    collector(store, process.env.HEALTH_WRITE_TOKEN).listen(8788, "127.0.0.1");
  } else {
    if (command === "local") {
      const { history, current } = JSON.parse(readFileSync(path, "utf8"));
      for (const event of [...history, current]) {
        if (store.record(event) !== 204) throw new Error("Invalid desktop history");
      }
    }
    if (command === "local-journeys") {
      for (const row of JSON.parse(readFileSync(path, "utf8")).rows) {
        if (store.recordJourney(row.record) !== 204) throw new Error("Invalid journey history");
      }
    }
    const report = command.endsWith("journeys") ? store.journeys() : store.summary();
    store.close();
    console.log(JSON.stringify(report, null, 2));
    if (report.some(group => group.alerts?.length)) process.exitCode = 2;
  }
}
