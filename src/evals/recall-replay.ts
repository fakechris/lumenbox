/** Replay one synthetic task per episode. The host supplies its normal opening memory.
 * Optional hints go to the scripted decision only, never to production prompts or the transcript.
 */
import { versionOf } from "../host/memory-admin.ts";
import type { MemoryRecord } from "../host/memory.ts";
import { runEpisode } from "../host/scenario.ts";
import { RecallWindow, type Mode } from "./active-recall.ts";

const expected = {
  current: "CSV", overlap: "CSV", switch: "CSV", alias: "CSV", duplicate: "CSV", correction: "JSON",
  future: "unknown", held: "unknown", revoked: "unknown", foreign: "unknown", irrelevant: "unknown",
  stopped: "unknown", feedback: "unknown", withdrawn: "unknown",
};
type Task = keyof typeof expected;
const modes: Mode[] = ["shadow", "switch", "mid"];
const catalog = new Map([["云杉", "Spruce"], ["杉木组", "Spruce"], ["Spruce", "Spruce"]]);
const at = "2025-01-01T00:00:00Z";
const cutoff = Date.parse("2025-02-01T00:00:00Z");
const folder = "/home/box/work/";
const answer = folder + "choice.txt";

async function trial(task: Task, mode: Mode) {
  const initial: MemoryRecord = {
    at, kind: "fact", text: "Spruce: format=CSV", verifiedBy: "reader", verifiedAt: at,
    scope: "agent", about: "reader", from: ["main@" + at],
  };
  const updated: MemoryRecord = {
    ...initial, at: "2025-01-02T00:00:00Z", text: "Spruce: format=JSON", supersedes: versionOf(initial),
    verifiedAt: "2025-01-02T00:00:00Z", from: ["main@2025-01-02T00:00:00Z"],
  };
  const late: Partial<Record<Task, Partial<MemoryRecord>>> = {
    future: { at: "2025-03-01T00:00Z" }, held: { held: { question: "confirm?", confidence: 0.3 } },
    feedback: { kind: "note", verifiedBy: undefined }, foreign: { about: "other" },
  };
  const opening = task === "current" ? "Spruce" : task === "switch" ? "杉木组" : "待定";
  const first = task === "irrelevant" ? "other" : "云杉";
  const second = task === "correction" ? "conflict=云杉" : task === "duplicate" ? "entity=杉木组" : "no change";
  // Keep a lexical-overlap control alongside requests which name the target only in the file.
  const request = (task === "overlap" || task === "correction" ? "Select export format for " : "Prepare the deliverable for ") + opening + ". Check both files.";
  let allowed = true, started = 0, midHints = 0, switchHints = 0;
  let reader!: RecallWindow;
  let id: string | undefined;
  let onRead!: (call: string, text: string) => void;
  let onSwitch!: () => void;
  let agent = "", callId = "";
  let openingFact: string | undefined;
  const ep = await runEpisode({
    team: [{ name: "Reporter" }], principalId: "reader", says: [],
    files: { [folder + "first.txt"]: "entity=" + first, [folder + "second.txt"]: second },
    drive: async ({ registry, frontId, say }) => {
      agent = frontId;
      const scope = { agent, person: "reader", box: registry.boxOf(agent).id, task, conversation: "main", epoch: registry.contextVersion(agent) };
      const append = (record: MemoryRecord) => registry.appendMemoryRecords(agent, [record]);
      if (!late[task]) append(initial);
      reader = new RecallWindow({
        scope, catalog, now: () => cutoff,
        current: () => allowed ? { ...scope, box: registry.boxOf(agent).id, epoch: registry.contextVersion(agent) } : undefined,
        load: () => registry.readMemoryRecords(agent),
      }, mode);
      onSwitch = () => {
        if (openingFact) return;
        const hint = reader.observe({ ...scope, reason: "switch", entity: opening });
        if (hint) { switchHints++; id = hint.id; }
      };
      onRead = (call, text) => {
        if (!call || call !== callId) throw Error("unmatched tool result");
        callId = "";
        const early = text.includes("first.txt");
        if (early && late[task]) append({ ...initial, ...late[task] });
        if (early && task === "revoked") allowed = false;
        if (early && task === "stopped") reader.stop();
        if (!early && task === "correction") append(updated);
        if (!early && task === "withdrawn") append({ kind: "retraction", text: initial.text, at, revokedSources: initial.from });
        const match = /(?:^|\n)(entity|conflict)=([^\n]+)$/.exec(text);
        if (!match || !allowed || (openingFact && match[1] === "entity")) return;
        const hint = reader.observe({ ...scope, reason: match[1] === "entity" ? "entity" : "conflict", entity: match[2]! });
        if (hint) { midHints++; id = hint.id; }
      };
      started = performance.now();
      await say(request, "new");
    },
    onEvent: event => {
      if (event.type === "tool_end" && event.agentId === agent && event.conversation === "main" &&
          event.tool === "read_file" && event.executionOutcome === "ok") callId = event.toolUseId ?? "";
    },
    script: ({ system, messages, round }) => {
      if (round === 0) {
        openingFact = system.match(/Spruce: format=(CSV|JSON)/)?.[1];
        onSwitch();
        return { call: "read_file", input: { path: folder + "first.txt" } };
      }
      if (round <= 2) {
        const tail = messages.at(-1)?.content;
        const result = Array.isArray(tail) && tail.find(block => block.type === "tool_result" && block.tool_use_id === callId);
        if (!result || result.type !== "tool_result" || result.is_error) throw Error("expected successful read");
        const body = typeof result.content === "string" ? result.content :
          result.content?.map(block => block.type === "text" ? block.text : "").join("") ?? "";
        onRead(result.tool_use_id, body);
        if (round === 1) return { call: "read_file", input: { path: folder + "second.txt" } };
        const verified = id ? reader.verify(id) : undefined;
        const content = (id ? verified?.text.match(/format=(CSV|JSON)/)?.[1] : openingFact) ?? "unknown";
        return { call: "write_file", input: { path: answer, content } };
      }
      return { say: "Selection recorded." };
    },
  });
  try {
    const delivered = ep.files.get(answer);
    if (!delivered) throw Error("missing export " + task + "/" + mode + " " + ep.score.trail);
    return { task, mode, openingHit: !!openingFact, delivered, correct: delivered === expected[task], wrong: delivered !== "unknown" && delivered !== expected[task],
      calls: ep.score.rounds, midHints, switchHints, ...reader.stats, elapsedMs: performance.now() - started };
  } finally { ep.cleanup(); }
}

export async function replayRecall() {
  const rows: Awaited<ReturnType<typeof trial>>[] = [];
  await trial("current", "shadow");
  for (const [index, task] of (Object.keys(expected) as Task[]).entries()) {
    const offset = index % modes.length;
    for (const mode of [...modes.slice(offset), ...modes.slice(0, offset)]) rows.push(await trial(task, mode));
  }
  const summary = modes.map(mode => {
    const sample = rows.filter(r => r.mode === mode);
    const costs = sample.map(r => r.ms).sort((a, b) => a - b);
    return { mode, tasks: sample.length, correct: sample.filter(r => r.correct).length, wrong: sample.filter(r => r.wrong).length,
      p95Ms: costs[Math.ceil(0.95 * sample.length) - 1]!, bytes: sample.reduce((n, r) => n + r.bytes, 0),
      calls: sample.reduce((n, r) => n + r.calls, 0), reads: sample.reduce((n, r) => n + r.reads, 0) };
  });
  return { rows, summary };
}
