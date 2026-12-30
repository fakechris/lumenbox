import type Anthropic from "@anthropic-ai/sdk";
import type { InboundMessage, SpawnPoint } from "../agents/admitted-message.ts";
import type { PersonalHistory } from "./history-request.ts";
import { personalGate, type PersonalLabs } from "./personal-labs.ts";
import { boundedObservation } from "./bounded-observation.ts";

type Tool = "read_file" | "write_file";
type Observer = (evidence: Readonly<{tool: Tool; failures: 2}>, signal: AbortSignal) => Promise<"locate" | "inspect" | undefined>;
// The local observer has no tool context. Even its answer is a closed choice.
const observe: Observer = async ({tool}) => tool === "read_file" ? "locate" : "inspect";

export function workerCheck(live: () => boolean, spend: () => boolean, observer = observe, ttl = 100) {
  let previous: Tool | undefined, used = false, stopped = false, revision = 0;
  let note: { kind: "locate" | "inspect"; expires: number; revision: number } | undefined;
  const controller = new AbortController();
  const current = () => {
    try { return !stopped && live(); } catch { return false; }
  };
  return {
    stop() { stopped = true; controller.abort(); note = undefined; },
    result(tool: string, failed: boolean) {
      revision++;
      if (used || stopped) return;
      const next = failed && (tool === "read_file" || tool === "write_file") ? tool : undefined;
      const repeated = next && previous === next;
      previous = next;
      if (!repeated || !next || !current() || !spend()) return;
      used = true;
      const snapshot = revision, expires = performance.now() + ttl;
      const evidence = Object.freeze({tool:next, failures:2 as const});
      return boundedObservation(controller, ttl, signal => observer(evidence, signal)).then(kind => {
        if (kind && current() && revision === snapshot && performance.now() < expires) note = {kind,expires,revision};
      }).catch(() => undefined).finally(() => controller.abort());
    },
    request(messages: Anthropic.MessageParam[], chinese: boolean) {
      const one = note, last = messages.at(-1);
      note = undefined;
      if (!one || one.revision !== revision || !last || last.role !== "user" || !Array.isArray(last.content) ||
          !current() || performance.now() >= one.expires) return messages;
      const text = one.kind === "locate"
        ? chinese ? "可选建议：连续两次读取失败。重试前可核对目录和文件名，保持原授权范围。" :
          "Optional worker check: two reads failed. Consider checking the directory and filename within the existing scope before retrying."
        : chinese ? "可选建议：连续两次写入失败。可先核对目标现状，避免覆盖已有修改，保持原授权范围。" :
          "Optional worker check: two writes failed. Consider checking the target within the existing scope and preserving any changes before retrying.";
      return [...messages.slice(0,-1), {...last, content:[...last.content, {type:"text" as const, text}]}];
    },
  };
}

type Grant = { owner: symbol; agent: string; live: () => boolean; spent: boolean };
const parents = new WeakMap<PersonalLabs, Map<string, Grant>>();
const key = (turn: string, step: string) => JSON.stringify([turn, step]);

export function adviceFor(labs: PersonalLabs, check: PersonalHistory["mayRecall"], first?: InboundMessage) {
  const owner = Symbol();
  let stopped = false;
  return {
    stop() {
      stopped = true;
      const entries = parents.get(labs);
      if (entries) for (const [id,grant] of entries) if (grant.owner === owner) entries.delete(id);
    },
    register(agent: string, turn: string, step: string) {
      if (stopped) return;
      const live = personalGate(labs, check, first, "advice", agent);
      if (!live) return;
      let entries = parents.get(labs);
      if (!entries) { entries = new Map(); parents.set(labs,entries); }
      if (entries.has(key(turn,step))) return;
      if (entries.size >= 128) entries.delete(entries.keys().next().value!);
      entries.set(key(turn,step), {owner, agent, live, spent:false});
    },
    child(agent: string, by: SpawnPoint, active: () => boolean) {
      if (!by.turnId || !by.step) return;
      const id = key(by.turnId,by.step);
      const grant = parents.get(labs)?.get(id);
      if (!grant || grant.agent !== agent || grant.spent || !grant.live()) return;
      return workerCheck(() => parents.get(labs)?.get(id) === grant && active() && grant.live(), () => {
        if (grant.spent) return false;
        grant.spent = true;
        return true;
      });
    },
  };
}
