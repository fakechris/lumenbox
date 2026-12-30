import type { InboundMessage, SpawnPoint } from "../agents/admitted-message.ts";
import { personMessage } from "../agents/work-attention.ts";
import { DispatchStudy } from "./dispatch-study.ts";
import type { PersonalHistory } from "./history-request.ts";
import type { PersonalLabs, Experiment } from "./personal-labs.ts";

type Check = PersonalHistory["mayRecall"];

export function personalGate(labs: PersonalLabs, check: Check, first: InboundMessage | undefined, name: Experiment, agent: string) {
  const person = first?.personId, pin = first?.work?.labs?.[name];
  if (!first || !person || !pin || !personMessage(first) || first.work?.owner !== agent) return;
  const live = () => {
    try { return labs.pin(person, name) === pin && check?.(agent, person) === true; }
    catch { return false; }
  };
  return live() ? live : undefined;
}

type Entry = { agent: string; live: () => boolean; study: DispatchStudy };
const sessions = new WeakMap<PersonalLabs, Map<string, Entry>>();

// A missing or evicted parent just means no measurement. No prompt, path or file body goes in this table.
export function dispatchFor(labs: PersonalLabs, check: Check, first?: InboundMessage) {
  return (agent: string, turn: string, by?: SpawnPoint) => {
    let roots = sessions.get(labs);
    if (by) {
      const parent = by.turnId && by.step ? roots?.get(by.turnId) : undefined;
      return parent?.agent === agent && parent.live() ? parent.study : undefined;
    }
    const live = personalGate(labs, check, first, "dispatch", agent);
    if (!live || !first) return;
    const text = first.text;
    const ready = {
      long: /^(?:可并行委派|allow parallel delegation)[ \t]*$/im.test(text),
      entry: /^(?:入口|entry)[:：][ \t]*\S/im.test(text),
      limits: /^(?:限制|limits)[:：][ \t]*\S/im.test(text),
      acceptance: /^(?:验收|acceptance)[:：][ \t]*\S/im.test(text),
      authorized: !/(不要委派|禁止委派|do not delegate)/i.test(text),
    };
    const study = new DispatchStudy(Object.values(ready).every(Boolean) ? "advise" : "observe", ready, () => "unknown", live);
    if (!roots) { roots = new Map(); sessions.set(labs, roots); }
    if (roots.size >= 128) roots.delete(roots.keys().next().value!);
    roots.set(turn, { agent, live, study });
    return study;
  };
}
