// node scripts/trajectory-diagnostics.mjs < work.atif.jsonl
// Or pass a JSON array of { lines, version?, family?, outcome? } with one export per root.
// Only report-local ordinals and fixed vocabulary leave this process. The optional
// io.lumenbox.diagnostic action extension carries discrete observations from a
// controlled replay. Never derive equality from a tool's name or missing arguments.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const gaps = ["imageBinding", "handoffReplay", "serviceLifetime", "delegationValue", "writeEffect"];
const valid = v => typeof v === "string" && v.length > 0;
const label = v => Number.isSafeInteger(v) && v >= 0;
function ordinal() {
  const ids = new Map();
  return value => {
    if (!valid(value)) return null;
    if (!ids.has(value)) ids.set(value, ids.size + 1);
    return ids.get(value);
  };
}
function equal(a, b) {
  return !label(a) || !label(b) ? "unknown" : a === b ? "same" : "changed";
}
function inspect(lines, outcome) {
  const events = [];
  const add = (kind, step, facts = {}) => events.push({ kind, step, ...facts });
  let previous, invalid = 0;
  const models = new Set();
  for (const [index, row] of lines.entries()) {
    if (row?.type === "extension" && row.extension?.namespace === "io.lumenbox") {
      const left = row.extension.data?.left;
      if (left?.partial || left?.truncated || left?.hidden || left?.unnamed || left?.short?.length) invalid++;
    }
    if (row?.type !== "step") {
      previous = undefined;
      continue;
    }
    const step = row.step, turn = step?.extensions?.["io.lumenbox"]?.turn;
    const actions = step?.actions;
    models.add(valid(step?.model?.name) ? step.model.name : undefined);
    const prior = previous;
    previous = undefined;
    if (!actions?.length) continue;
    if (!Array.isArray(actions) || !actions.every(a => a?.type === "tool" && valid(a.name))) {
      invalid++;
      continue;
    }
    // A parallel batch has no unique predecessor or successor.
    for (const a of actions) {
      const status = a.extensions?.["io.lumenbox"]?.status;
      const facts = a.extensions?.["io.lumenbox.diagnostic"] ?? {};
      const failed = status === "failed" || status === "refused" || a.errored === true;
      if (failed) add("failure", index + 1, { argumentRejected: typeof facts.argumentRejected === "boolean" ? facts.argumentRejected : null });
      if (actions.length !== 1 || !valid(turn) || !valid(row.trajectory_id) || !Number.isSafeInteger(step.step_id)) {
        invalid++;
        continue;
      }
      const start = valid(a.start_time) ? Date.parse(a.start_time) : NaN, end = valid(a.end_time) ? Date.parse(a.end_time) : NaN;
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || (!failed && status !== "ok")) {
        invalid++;
        continue;
      }
      previous = { turn, trajectory: row.trajectory_id, id: step.step_id, end, failed, name: a.name, facts };
      if (!prior || prior.turn !== turn || prior.trajectory !== row.trajectory_id || prior.id + 1 !== step.step_id ||
          prior.end > start || prior.facts.boot !== facts.boot) continue;
      const sameTool = prior.name === a.name;
      const args = equal(prior.facts.inputGroup, facts.inputGroup);
      if (prior.failed && sameTool) {
        add(failed ? "consecutiveErrors" : "toolRecovered", index + 1, { arguments: args });
      }
      if (prior.name === "edit_file" && !prior.failed && a.name === "read_file" && !failed) {
        add("readAfterEdit", index + 1, { target: equal(prior.facts.targetGroup, facts.targetGroup),
          purpose: facts.review === true ? "review" : "unknown" });
      }
      if (prior.name === "bash" && sameTool && prior.facts.truncated !== false) {
        add("shellPair", index + 1, { truncated: prior.facts.truncated === true ? true : null, arguments: args });
      }
    }
  }
  const expected = outcome?.kind === "file";
  const files = outcome?.deliveryEvidence?.files;
  const attachment = !expected ? "unknown" : !Array.isArray(files) || !files.length ? "missingEvidence" :
    files.some(f => f?.copy === "available") ? "copyObserved" : "noReadableCopyObserved";
  return { events, invalid, attachment, model: models.size === 1 ? [...models][0] : undefined };
}

export function diagnose(exports) {
  if (!Array.isArray(exports) || !exports.length) throw new Error("Expected local work exports");
  const version = ordinal(), family = ordinal(), model = ordinal(), roots = new Set(), groups = new Map();
  const rows = exports.map(({ lines, outcome, family: taskFamily, version: build }, i) => {
    const sessions = lines.filter(row => row?.type === "session");
    const id = sessions[0]?.session_id;
    if (!valid(id) || sessions.length !== 1 || roots.has(id) || lines.some(row => row?.type === "step" && row.session_id !== id) ||
        (outcome && outcome.id !== id)) throw new Error("Expected one distinct root and its own evidence");
    roots.add(id);
    const { model: name, ...facts } = inspect(lines, outcome);
    const dimensions = { version: version(build ?? outcome?.version), family: family(taskFamily), model: model(name) };
    const key = JSON.stringify(dimensions);
    const group = groups.get(key) ?? { ...dimensions, roots: 0, repeatedErrors: 0, sameArguments: 0, unknownArguments: 0,
      recovered: 0, rejectedArguments: 0, rejectionUnknown: 0, rereads: 0, rereadUnknown: 0, reviews: 0, truncatedReruns: 0, shellUnknown: 0,
      missingEvidence: 0, attachmentUnknown: 0, incomplete: 0 };
    group.roots++;
    const any = (kind, predicate = () => true) => facts.events.some(e => e.kind === kind && predicate(e));
    if (any("consecutiveErrors")) group.repeatedErrors++;
    if (any("consecutiveErrors", e => e.arguments === "same")) group.sameArguments++;
    if (any("consecutiveErrors", e => e.arguments === "unknown")) group.unknownArguments++;
    if (any("toolRecovered")) group.recovered++;
    if (any("failure", e => e.argumentRejected)) group.rejectedArguments++;
    if (any("failure", e => e.argumentRejected === null)) group.rejectionUnknown++;
    if (any("readAfterEdit", e => e.target === "same")) group.rereads++;
    if (any("readAfterEdit", e => e.target === "unknown")) group.rereadUnknown++;
    if (any("readAfterEdit", e => e.purpose === "review")) group.reviews++;
    if (any("shellPair", e => e.truncated && e.arguments === "same")) group.truncatedReruns++;
    if (any("shellPair", e => e.truncated === null || e.arguments === "unknown")) group.shellUnknown++;
    if (facts.attachment === "missingEvidence") group.missingEvidence++;
    if (facts.attachment === "unknown") group.attachmentUnknown++;
    if (facts.invalid) group.incomplete++;
    groups.set(key, group);
    return { root: i + 1, ...dimensions, ...facts };
  });
  return { roots: rows.length, groups: [...groups.values()], rows, unobserved: gaps };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = readFileSync(0, "utf8").trim();
    const data = input.startsWith("[") ? JSON.parse(input) : [{ lines: input.split(/\r?\n/).map(line => JSON.parse(line)) }];
    console.log(JSON.stringify(diagnose(data), null, 2));
  } catch {
    console.error("Invalid trajectory input. Supply one local ATIF work export or a JSON array of work bundles.");
    process.exitCode = 2;
  }
}
