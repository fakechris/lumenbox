import { join } from "node:path";
import { adviceFor } from "./advice-lab.ts";
import { recallFor } from "./recall-lab.ts";
import { dispatchFor } from "./dispatch-lab.ts";
import { WorkAttention } from "../agents/work-attention.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";
import { agentboxHome } from "../config.ts";
import type { TaskStore } from "./tasks.ts";
import type { PersonalLabs } from "./personal-labs.ts";
import { historyFor, type PersonalHistory } from "./history-request.ts";
import type { Vault } from "./vault.ts";

export interface LabOptions extends PersonalHistory { labs?: PersonalLabs }

export function workFocusFor(registry: AgentRegistry, tasks: TaskStore | undefined, options: LabOptions) {
  return new WorkAttention(join(agentboxHome(), "work-attention.json"),
    (agent, conversation) => registry.contextStore(agent, conversation).current().epoch,
    tasks?.workRoots, line => console.error(`[work] ${line}`), options.historyPin, person => options.labs?.choices(person));
}

export function turnLabs(options: LabOptions & {vault?: Vault}, first?: InboundMessage) {
  const active = () => options.labs?.enabled("context", first) === true;
  return {
    adviceFor: options.labs ? adviceFor(options.labs, options.mayRecall, first) : undefined,
    recallFor: options.labs ? recallFor(options.labs, options.mayRecall, first, () => options.vault?.heldValues()) : undefined,
    dispatchFor: options.labs ? dispatchFor(options.labs, options.mayRecall, first) : undefined,
    contextDeltaBudget: active() ? { bytes: 4096, deferrable: ["team"], descriptionsOnly: true, active } : undefined,
    historyPrecheck: historyFor(options, first, () => options.vault?.heldValues() ?? new Map()),
  };
}
