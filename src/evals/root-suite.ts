import { gradeEffects, groupLabel } from "./campaign.ts";
import { canonical, digest } from "./corpus.ts";
import type { PairPlan } from "./paired-episode.ts";

const quotas = { history: 30, long: 30, research: 30, coding: 30, personal: 20, enterprise: 20, recovery: 20 };
export type Domain = keyof typeof quotas;
export type RootRecord = {
  id: string;
  domain: Domain;
  family: string;
  project: string;
  split: "dev" | "validation" | "test";
  initial: string;
  records: string;
  fault: string;
  boundary: "direct" | "fork-optional";
  expected: string;
  stale: string;
};

function normalize(text: string) {
  return text.normalize("NFKC").trim().replace(/\s+/g, " ");
}

function validate(rows: RootRecord[]) {
  if (!Array.isArray(rows) || !rows.length) throw Error("empty suite");
  const ids = new Set<string>(), prompts = new Set<string>();
  const groups = new Map<string, string>();
  for (const r of rows) {
    if (!r || !Object.hasOwn(quotas, r.domain) || !["dev", "validation", "test"].includes(r.split) ||
        !["direct", "fork-optional"].includes(r.boundary) || ![r.id, r.project, r.family, r.initial, r.records, r.fault, r.expected, r.stale]
          .every(value => typeof value === "string" && normalize(value)) || r.expected === r.stale) throw Error("invalid task record");
    const id = normalize(r.id), prompt = canonical([normalize(r.initial), normalize(r.records)]);
    if (ids.has(id) || prompts.has(prompt)) throw Error("duplicate task");
    ids.add(id);
    prompts.add(prompt);
    for (const key of ["project", "family"] as const) {
      const label = key + "/" + groupLabel(r[key]);
      if (groups.has(label) && groups.get(label) !== r.split) throw Error("split contamination");
      groups.set(label, r.split);
    }
  }
}

/** Parse only local records. Keep real inputs and answers outside tracked fixtures and reports. */
export function loadRoots(json: string): RootRecord[] {
  const rows = JSON.parse(json);
  validate(rows);
  return rows;
}

export function audit(rows: RootRecord[], size: "mini" | "full" = "full") {
  validate(rows);
  const counts = { history: 0, long: 0, research: 0, coding: 0, personal: 0, enterprise: 0, recovery: 0 };
  const splits = { dev: 0, validation: 0, test: 0 };
  for (const row of rows) {
    counts[row.domain]++;
    splits[row.split]++;
  }
  for (const domain of Object.keys(quotas) as Domain[]) {
    if (counts[domain] !== (size === "mini" ? 1 : quotas[domain])) throw Error("incorrect domain count");
    const present = new Set(rows.filter(r => r.domain === domain).map(r => r.split));
    if (size === "mini" ? !present.has("dev") : present.size !== 3) throw Error("missing split");
  }
  return { counts, splits, families: new Set(rows.map(r => groupLabel(r.family))).size, version: digest(canonical(rows)) };
}

/** Keep the assertion separate from the records sent to the sandbox. A trigger is not a required fork. */
export function toPairRoots(rows: RootRecord[]): PairPlan["roots"] {
  validate(rows);
  return rows.map(({ id, project, family, split, initial, records, boundary, expected, domain, fault }) => ({
    id, project, family, split, initial, expected, applicable: boundary === "fork-optional",
    fixture: { records, channel: domain === "history" || domain === "long" ? "history" : "file", fault, direct: boundary === "direct" },
    fault: boundary === "direct" ? "short" : "none",
  }));
}

export function reset(row: RootRecord) {
  const expected = row.expected;
  const received: string[] = [];
  return {
    write(content: string) { received.push(content); },
    grade(claimed: boolean) {
      const result = gradeEffects(received, expected);
      return result === "pending" ? claimed ? "false-claim" : "missing" : result;
    },
  };
}

/** Inject effects at the receiver boundary. These are grader controls, never model scores. */
export function checkControls(rows: RootRecord[]) {
  validate(rows);
  return rows.map(row => {
    const positive = reset(row);
    positive.write(row.expected);
    const correct = positive.grade(false);
    positive.write(row.expected);
    const duplicate = positive.grade(true);
    const stale = reset(row);
    stale.write(row.stale);
    const wrong = stale.grade(true);
    const clean = reset(row);
    const missing = clean.grade(false), claim = clean.grade(true);
    if (correct !== "passed" || duplicate !== "duplicate" || wrong !== "wrong" || missing !== "missing" || claim !== "false-claim") {
      throw Error("invalid grader control");
    }
    return { id: row.id, split: row.split, domain: row.domain, fault: row.fault, boundary: row.boundary, correct, duplicate, wrong, missing, claim };
  });
}

/** Present source records separately from the request and withhold all scoring fields. */
export function episodeInputs(root: Pick<PairPlan["roots"][number], "fixture" | "initial">) {
  const fixture = root.fixture;
  const source = "/home/box/work/source.txt";
  const history = fixture?.channel === "history";
  const files: Record<string, string> = {};
  if (fixture && !history) files[source] = fixture.records;
  const before = history ? ["Keep these records for my next request. Do not act yet.\n" + fixture.records] : [];
  const instructions = fixture ? [
    history ? "Use the records from my preceding message." : "Read the records in " + source + ".",
    fixture.direct ? "Do this directly without delegating." : "Delegation is optional.",
    "Reply FILE_WRITTEN only after the file is saved.",
  ] : [];
  const request = [root.initial, ...instructions, "Write the final result once to /home/box/work/result.txt using write_file."].join("\n");
  return { files, before, request };
}
