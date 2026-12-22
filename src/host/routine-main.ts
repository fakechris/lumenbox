import { MAIN_CONVERSATION, type AgentRegistry } from "../agents/registry.ts";
import type { InstallationMode } from "./installation.ts";
import { readSent, sentFilesKey, writeSnapshot } from "./task-deliverables.ts";
import type { Locale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";
import { hostTokens } from "../config.ts";
import { outboundRedactor } from "./redact-outbound.ts";
import type { DeliveryOutcome } from "./routine-resolve.ts";
import type { HostSink } from "./turn-events.ts";

type MainRegistry = Pick<AgentRegistry, "tryGet" | "boxOf" | "appendTranscript">;

export function mainReportAgent(registry: MainRegistry, agentId: string, mode: InstallationMode, owner: string | undefined, personOf?: (id: string) => string | undefined) {
  const agent = registry.tryGet(agentId);
  if (!agent) return undefined;
  const { members, id } = registry.boxOf(agentId);
  if (agent.profile.boxId && agent.profile.boxId !== id) return undefined;
  if (mode === "single-machine") return agent;
  if (!owner || members === "everyone" || members.length !== 1 || members[0] !== owner) return undefined;
  const stored = agent.profile.ownerUserId;
  return !stored || (personOf ? personOf(stored) : stored) === owner ? agent : undefined;
}

/** Like a goal notice, only the final report belongs in main. A page event is
 * a refresh hint. The durable append is the delivery, not a person's read. */
export function deliverMainReport(registry: MainRegistry, agentId: string, text: string, options: {
  report?: string | false | undefined;
  tasksFile?: string | null | undefined;
  locale?: Locale;
  mode: InstallationMode;
  owner: string | undefined;
  personOf?: (id: string) => string | undefined;
  secrets: Parameters<typeof outboundRedactor>[0];
  notify: HostSink | undefined;
  log: (line: string) => void;
}): DeliveryOutcome {
  const agent = mainReportAgent(registry, agentId, options.mode, options.owner, options.personOf);
  if (!agent) return { delivered: false, notSent: true, why: "The agent’s owner must be the only member of this sandbox to receive reports in main." };
  const at = new Date().toISOString(), conversation = MAIN_CONVERSATION;
  const redact = outboundRedactor([...(options.secrets ?? []), ...hostTokens()]);
  let body = redact(text);
  let reportFile: DeliveryOutcome["reportFile"];
  if (options.report !== undefined) {
    reportFile = { status: "unavailable" };
    if (options.report && options.tasksFile) {
      try {
        const bytes = Buffer.from(body);
        const sha256 = writeSnapshot(options.tasksFile, sentFilesKey(agentId, conversation), bytes);
        if (readSent(options.tasksFile, agentId, conversation, sha256)?.equals(bytes))
          reportFile = { status: "saved", name: redact(options.report), sha256, size: bytes.length };
      } catch { options.log("Report file unavailable. Delivering the text."); }
    }
    if (reportFile.status === "unavailable") body += "\n\n" + tr("routine.fileUnavailable", options.locale ?? "zh");
  }
  const files = reportFile?.status === "saved" ? { files: [{ name: reportFile.name, sha256: reportFile.sha256, size: reportFile.size }] } : {};
  registry.appendTranscript(agentId, { role: "assistant", host: true, text: body, at, ...files }, conversation);
  try {
    options.notify?.({ type: "told", conversation, scope: "conversation", agentId, agentName: agent.profile.name, text: body, at, ...files });
  } catch {
    options.log("Main report saved. Live refresh unavailable.");
  }
  return { delivered: true, ...(reportFile ? { reportFile } : {}) };
}
