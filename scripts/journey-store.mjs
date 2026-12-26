import contract from "../electron/health-contract.cjs";

// One attempt, even when a terminal arrives first or the client loses the acknowledgement.
export function journeyStore(db, retention) {
  db.exec(`CREATE TABLE IF NOT EXISTS journeys(id TEXT PRIMARY KEY, received INTEGER, body TEXT);
    CREATE INDEX IF NOT EXISTS journey_time ON journeys(received)`);
  const prune = db.prepare("DELETE FROM journeys WHERE received < unixepoch() - ?");
  const lookup = db.prepare("SELECT body FROM journeys WHERE id=?");
  const insert = db.prepare("INSERT INTO journeys VALUES (?,unixepoch(),?)");
  const finish = db.prepare("UPDATE journeys SET body=? WHERE id=?");
  return {
    recordJourney(record) {
      if (!contract.validJourney(record)) return 400;
      prune.run(retention);
      const body = JSON.stringify(record, contract.journeyFields);
      const prior = lookup.get(record.id)?.body;
      if (!prior) insert.run(record.id, body);
      else if (prior !== body) {
        const previous = JSON.parse(prior);
        const start = JSON.stringify({ ...record, outcome: "started", code: "none", duration: "none" }, contract.journeyFields);
        if (prior === start) finish.run(body, record.id);
        else if (record.outcome !== "started" || !sameAttempt(previous, record)) return 409;
      }
      return 204;
    },
    journeys() {
      prune.run(retention);
      const groups = new Map();
      for (const row of db.prepare("SELECT body FROM journeys").iterate()) {
        const { id, outcome, duration, code, ...group } = JSON.parse(row.body);
        delete group.schema;
        const key = JSON.stringify(group);
        if (!groups.has(key)) groups.set(key, { ...group, attempts: 0, pending: 0, success: 0, failure: 0, interrupted: 0, durations: {}, codes: {} });
        const g = groups.get(key);
        g.attempts++;
        if (outcome === "started") { g.pending++; continue; }
        g[outcome]++;
        g.durations[outcome] ??= {};
        const times = g.durations[outcome];
        times[duration] = (times[duration] ?? 0) + 1;
        if (code !== "none") g.codes[code] = (g.codes[code] ?? 0) + 1;
      }
      return Array.from(groups.values(), g => ({ ...g, successRate: g.success / g.attempts }));
    },
  };
}

function sameAttempt(a, b) {
  return contract.journeyFields.every(field => ["outcome", "code", "duration"].includes(field) || a[field] === b[field]);
}
