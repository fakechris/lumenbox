import { agentTargetByName } from "../identity-target.ts";
import type { ProgressSourceAccess } from "../host/task-progress.ts";
/**
 * The person's side door, as tools (docs/14, INV-1358): what an outside MCP client — another
 * agent, a script — may ask this installation to do. Moved out of server.ts so the contract
 * (mcp-contract.ts) and the tools that honour it live together.
 */

import { randomUUID } from "node:crypto";
import type { AgentRecord, AgentRegistry } from "../agents/registry.ts";
import type { Orchestrator } from "../host/orchestrator.ts";
import type { StageWorld } from "../host/task-stage.ts";
import { describeTask, isLive, type Task, type TaskStore } from "../host/tasks.ts";
import type { TurnEvent } from "../host/turn.ts";
import { describeOutcome, mcpRequest, outcomeOf } from "./mcp-contract.ts";
import { fetchDeliverableTool } from "./mcp-deliverable-tool.ts";
import { agentNamed, coordinatorOf, mcpGoalTools } from "./mcp-goal-tools.ts";
import { taskRecord } from "./mcp-record.ts";
import { type ChangeFeed, describeWatch, WAIT_MAX_SECONDS } from "./mcp-watch.ts";
import type { McpServerTool } from "./mcp-server.ts";

export interface McpToolsDeps {
  progressAccess?: (principalId: string) => ProgressSourceAccess;
  registry: AgentRegistry;
  orchestrator: Orchestrator;
  principals: { resolve(id: string): { name: string }; list?(): readonly { id: string; name: string }[]; byId?(id: string): { id: string; aliases?: readonly string[] } | undefined };
  workDir: string;
  log: (line: string) => void;
  /** Turn events, for as long as the listener is registered: how a task learns its turn stopped itself. */
  listen: (listener: (event: TurnEvent) => void) => () => void;
  /** What the stage table reads beside a task (INV-1506); absent, a record carries no stage. */
  stageWorld?: (task: Task) => StageWorld;
  /** Whether a principal may drive an agent's box; given, the goal tools are on the door (INV-1507). */
  mayReadAgent?: (agentId: string, principalId: string) => boolean;
  mayRunDefaultBox?: (principalId: string) => boolean;
  mayDrive?: (agentId: string, principalId: string) => boolean;
  /** The board's changes as a feed; given, `watch` is on the door (INV-1508). */
  changeFeed?: ChangeFeed;
  /** Tell the task's chat, through the outbound gate as a notice (INV-1509); absent, a flag reaches the attention page only. */
  notifyTask?: (task: Task, text: string) => void;
  /** Who may read a task's files (INV-1668): the board's own rule; absent, only the task's requester. */
  mayReadTask?: (task: Task, principalId: string) => boolean;
  /** Scrubs held secrets from a reply before it is written on a task (INV-1676), as a chat reply is on its way out; absent, the reply as said. */
  redact?: (text: string) => string;
  /** Who a call naming no agent reaches (INV-2310); absent, the first agent, made if there is none. */
  coordinator?: (principalId: string) => AgentRecord | undefined;
}

export function mcpServerTools(deps: McpToolsDeps): McpServerTool[] {
  const { registry, orchestrator, principals, workDir, log } = deps;
  const nameOf = (id: string) => registry.tryGet(id)?.profile.name ?? id;
  // Work a token started before INV-2074 is kept under the sign-in that asked for it; it is still the person's.
  const owns = (requester: string | undefined, principalId: string) => requester === principalId || 
    (requester !== undefined && principals.byId?.(requester)?.id === principalId); // the requester a task keeps is a roster id; one a merge folded away is found by it
  const recordOf = (task: Task, principalId: string) => taskRecord(task, { progressAccess: deps.progressAccess?.(principalId) ?? { agent: () => false, box: () => false }, nameOf, forksOf: id => orchestrator.pendingWork?.forks?.ofTask(id) ?? [], ...(deps.stageWorld !== undefined ? { stageWorld: deps.stageWorld } : {}) });
  /** task_status, once: the text it always said, and the same tasks as the record has them (INV-1506). */
  const statusOf = (input: Record<string, unknown>, principalId: string): { text: string; structured: Record<string, unknown> } => {
    const board = orchestrator.tasks;
    if (board === undefined) return { text: "This installation has no task board.", structured: { tasks: [] } };
    const id = typeof input.task_id === "string" ? input.task_id : "";
    if (id === "") {
      const mine = board.list().filter(task => deps.mayReadTask?.(task, principalId) !== false && (input.scope === "all" || owns(task.requester, principalId)) && isLive(task.status));
      return {
        text: mine.length === 0 ? "Nothing of yours is still open." : mine.map(task => `${describeOutcome(outcomeOf(task))}\n${describeTask(task, nameOf, board)}`).join("\n"),
        structured: { tasks: mine.map(task => recordOf(task, principalId)) },
      };
    }
    const task = board.get(id);
    if (task === undefined || deps.mayReadTask?.(task, principalId) === false) return { text: `No task ${id}.`, structured: { tasks: [] } };
    const history = task.history
      .map(change => `  ${change.at} ${nameOf(change.by)} ${change.status ?? ""} ${change.reply === true ? "replied: " : ""}${change.note ?? ""}`.trimEnd())
      .join("\n");
    // The division of work (INV-1667): one line per fork of its turns, how it stands, and the brief.
    const forks = (orchestrator.pendingWork?.forks?.ofTask(task.id) ?? []).map(fork => `  fork ${fork.child} ${fork.status}${fork.reason !== undefined ? ` (${fork.reason})` : ""} "${fork.brief}" last ${fork.lastAt}`);
    return { text: `${describeOutcome(outcomeOf(task))}\n${describeTask(task, nameOf, board)}\n${history}${forks.length > 0 ? `\nforks:\n${forks.join("\n")}` : ""}`, structured: { tasks: [recordOf(task, principalId)] } };
  };
  return [
    {
      name: "assign_task",
      description:
        "Hand a piece of work to this installation's team of agents. They have a " +
        "persistent Linux box with a desktop and a browser, so this is for work that " +
        "needs a computer of its own or outlives your session. Returns a task id; ask " +
        "about it later with task_status rather than waiting. Send an Idempotency-Key " +
        "(header, _meta.idempotencyKey or idempotency_key) to make a retry return this answer instead of a second task.",
      inputSchema: {
        type: "object",
        properties: {
          brief: { type: "string", description: "The whole request, self-contained." },
          agent: { type: "string", description: "Which agent, by name. Omit for the coordinator." },
        },
        required: ["brief"],
      },
      readOnly: false,
      run: async (input, principalId) => {
        const brief = String(input.brief ?? "").trim();
        if (brief === "") throw new Error("A task needs a brief.");
        const agent = agentNamed(registry, input.agent, () => coordinatorOf(deps, principalId), a => deps.mayReadAgent?.(a.id, principalId) !== false);
        if (deps.mayDrive && !deps.mayDrive(agent.id, principalId)) throw new Error("You may not assign work to this agent.");
        const task = orchestrator.tasks?.create({
          title: brief.split("\n", 1)[0] ?? brief,
          description: brief,
          requester: principalId,
          assigneeId: agent.id,
        });
        // The turn's own stop (INV-1354 budget, the loop detector) is written on the task before
        // it closes, so task_status can say `incomplete (turn_budget)` rather than `done`.
        const stop = task === undefined ? () => {} : deps.listen(event => {
          if (event.agentId !== agent.id || event.taskId !== task.id || (event.conversation !== undefined && event.conversation !== "main")) return;
          if (event.type === "turn_budget_hit") orchestrator.tasks?.deliveryCommand(task.id, "handoff", agent.id, { stopReason: "turn_budget", note: `incomplete (turn_budget): ${event.calls} model calls, handed back` });
          if (event.type === "stuck") orchestrator.tasks?.deliveryCommand(task.id, "handoff", agent.id, { stopReason: "rounds", note: `incomplete (rounds): ${event.reason.split("\n")[0]?.slice(0, 160) ?? "stopped"}` });
        });
        // Not awaited: the caller gets an id now and asks later, which is the only
        // shape that works for work measured in minutes. The task closes when the turn does,
        // and first records what the agent said at the end of it (INV-1676): an agent that
        // answered in prose and wrote no note otherwise leaves the caller "completed" and nothing else.
        // The reply is read by the message's own id, so a turn queued beside it is never taken for its answer.
        const messageId = randomUUID();
        void orchestrator
          .prompt(agent.id, brief, { userId: principalId, personId: principalId }, { ...mcpRequest(principalId), messageId, ...(task ? { taskBinding: { taskId: task.id, role: "executor" as const } } : {}) })
          .then(() => {
            if (task === undefined) return;
            const said = orchestrator.replyForMessage(agent.id, messageId);
            orchestrator.tasks?.recordReply(task.id, agent.id, deps.redact !== undefined ? deps.redact(said) : said);
            orchestrator.tasks?.turnFinished(task.id);
          })
          .catch(error => {
            const detail = error instanceof Error ? error.message : String(error);
            log(`mcp task failed: ${detail}`);
            if (task !== undefined) orchestrator.tasks?.update(task.id, { status: "blocked", note: `turn failed: ${detail.slice(0, 200)}` }, agent.id);
          })
          .finally(stop);
        return task === undefined
          ? `${agent.profile.name} is on it.`
          : `${task.id} — ${agent.profile.name} is on it. Ask task_status about ${task.id}.\nstatus: in_progress`;
      },
    },
    {
      name: "task_status",
      description:
        "How a task is going: its state (in_progress | completed | failed | incomplete | cancelled, " +
        "with the reason), who has it, and every move anybody made on it. With no id, the tasks you asked for that are still open. " +
        "structuredContent carries the same tasks as data: outcome, stage, mandate, recent history, the agent's final reply, and a goal's checklist and spend.",
      inputSchema: {
        type: "object",
        properties: { task_id: { type: "string", description: "A task id like t42." }, scope: { type: "string", enum: ["mine", "all"], description: "With no id: your open tasks (mine, default) or every open task (all)." } },
      },
      readOnly: true,
      run: async (input, principalId) => statusOf(input, principalId).text,
      runWithRecord: async (input, principalId) => statusOf(input, principalId),
    },
    {
      name: "list_agents",
      description: "Who is on this installation's team, and what each is for.",
      inputSchema: { type: "object", properties: {} },
      readOnly: true,
      run: async (_, principalId) =>
        registry.list().filter(a => deps.mayReadAgent?.(a.id, principalId) !== false)
          .map(agent => `${agent.profile.name}${agent.profile.title ? ` (${agent.profile.title})` : ""} — ${agent.profile.description.slice(0, 160)}`)
          .join("\n") || "No agents yet.",
    },
    {
      name: "run_on_box",
      description:
        "Run a shell command on this installation's box — a persistent Linux machine " +
        "with a real filesystem, where installed tools stay installed and files " +
        "outlive your session. Not your machine and not a scratch container.",
      inputSchema: {
        type: "object",
        properties: {
          command: { type: "string" },
          cwd: { type: "string", description: "Defaults to the work directory." },
        },
        required: ["command"],
      },
      readOnly: false,
      run: async (input, principalId) => {
        if (deps.mayRunDefaultBox?.(principalId) === false) throw new Error("You may not run commands in the default box.");
        const client = orchestrator.boxClient();
        if (client === undefined) throw new Error("No box is running on this installation.");
        const command = String(input.command ?? "").trim();
        if (command === "") throw new Error("Nothing to run.");
        // The same gate a resident agent's shell passes, judged under the caller's own
        // name — so an outside agent cannot do what the person holding its token may
        // not, and a dangerous command raises a card to that person's phone.
        const decision = orchestrator.policy.check({
          kind: "tool",
          agentId: `mcp:${principalId}`,
          agentName: principals.resolve(principalId).name,
          tool: "bash",
          input: { command },
        });
        if (!decision.allow) throw new Error(decision.reason);
        const result = await client.exec(command, {
          cwd: typeof input.cwd === "string" ? input.cwd : workDir,
          timeoutMs: 120_000,
          // An outside MCP client driving the shell as a person, not one of our agents:
          // the same principal the policy check above was made against.
          actor: `mcp:${principalId}`,
        });
        return [
          `exit code: ${result.exit_code}`,
          result.stdout.trim() ? `stdout:\n${result.stdout}` : "",
          result.stderr.trim() ? `stderr:\n${result.stderr}` : "",
        ]
          .filter(Boolean)
          .join("\n\n");
      },
    },
    {
      name: "box_screenshot",
      description:
        "See the box's desktop as it is now. Useful after asking the team for " +
        "something visual, or before driving it yourself.",
      inputSchema: {
        type: "object",
        properties: { agent: { type: "string", description: "Whose desktop. Specify the agent if more than one is available." } },
      },
      readOnly: true,
      run: async (input, principalId) => {
        const all = registry.list(), visible = all.filter(agent => deps.mayDrive?.(agent.id, principalId) === true);
        const name = typeof input.agent === "string" ? input.agent.trim() : "";
        const agent = all.some(a => a.id === name) ? visible.find(a => a.id === name)
          : name ? agentTargetByName(visible, name) : visible.length === 1 ? visible[0] : undefined;
        if (!agent) throw new Error("Specify one accessible agent by ID to select a desktop.");
        const client = orchestrator.boxClient(agent.id);
        if (client === undefined) throw new Error("No box is running for that agent.");
        const shot = await client.computer([{ action: "screenshot" }], {
          display: registry.displayIndexFor(agent.id),
          owner: registry.boxOwnerTokenFor(agent.id),
        });
        // A path rather than the bytes: this bridge carries text, and a screenshot the
        // caller can fetch beats a megabyte of base64 it did not ask for.
        const path = `${workDir}/.mcp-shots/${agent.id}-${Date.now()}.webp`;
        await client.exec(`mkdir -p ${workDir}/.mcp-shots`, { actor: "host:mcp-screenshot" });
        await client.uploadFile(path, shot.screenshot);
        return `Saved the current desktop of ${agent.profile.name} to ${path}.`;
      },
    },
    ...(deps.mayDrive !== undefined ? mcpGoalTools({ registry, orchestrator, coordinator: deps.coordinator,
      mayDrive: deps.mayDrive, nameOf: id => principals.resolve(id).name, aliasesOf: id => principals.byId?.(id)?.aliases ?? [], owns, log }) : []),
    ...(deps.changeFeed !== undefined ? [watchTool(deps.changeFeed, owns, (id, principal) => {
      if (!deps.mayReadTask) return true;
      const task = orchestrator.tasks?.get(id);
      return !!task && deps.mayReadTask(task, principal);
    })] : []),
    ...(orchestrator.tasks !== undefined ? [raiseAttentionTool(orchestrator.tasks, deps)] : []),
    ...(orchestrator.tasks !== undefined ? [fetchDeliverableTool(orchestrator.tasks, deps.mayReadTask ?? ((task, principalId) => owns(task.requester, principalId)))] : []),
  ];
}

/** `watch` (INV-1508): what moved since the cursor, or the next move, within the caller's wait. */
function watchTool(feed: ChangeFeed, owns: (requester: string | undefined, principalId: string) => boolean, readable: (id: string, principal: string) => boolean): McpServerTool {
  const runWatch = async (input: Record<string, unknown>, principalId: string, signal?: AbortSignal) => {
    const since = typeof input.since === "string" ? input.since : undefined;
    const seconds = typeof input.wait_seconds === "number" && Number.isFinite(input.wait_seconds) ? Math.max(0, Math.min(WAIT_MAX_SECONDS, input.wait_seconds)) : 25;
    const all = input.scope === "all";
    const result = await feed.wait(since, event => (all || owns(event.requester, principalId)) && readable(event.taskId, principalId), seconds * 1000, signal);
    return { text: describeWatch(result), structured: { ...result } as Record<string, unknown> };
  };
  return {
    name: "watch",
    description:
      "What changed since your cursor: a task's status, its stage, its goal's status, and the forks of its turns (fork.spawned, fork.started, fork.fenced, fork.reported, fork.merged, fork.dropped). Waits up to wait_seconds (max " +
      `${WAIT_MAX_SECONDS}) for the next change when there is none. Call first without since to get a cursor. ` +
      "reset: true means some changes are gone; read task_status again. scope: mine (default, tasks you asked for) or all.",
    inputSchema: {
      type: "object",
      properties: {
        since: { type: "string", description: "The cursor the last watch returned." },
        wait_seconds: { type: "number" },
        scope: { type: "string", enum: ["mine", "all"] },
      },
    },
    readOnly: true,
    run: async (input, principalId, meta) => (await runWatch(input, principalId, meta?.signal)).text,
    runWithRecord: async (input, principalId, meta) => runWatch(input, principalId, meta?.signal),
  };
}

/** `raise_attention` (INV-1509, docs/91): a supervisor's one way to speak — a flag a person sees, never a move of the work. */
function raiseAttentionTool(board: TaskStore, { principals, notifyTask: notify, mayReadTask }: McpToolsDeps): McpServerTool {
  return {
    name: "raise_attention",
    description:
      "Ask a person to look at a task: a line on it, an item on its requester's \"needs you\" list, a notice in its chat. " +
      "It changes nothing about the work. The same note on the same task within six hours is the same flag. Ended tasks refuse.",
    inputSchema: {
      type: "object",
      properties: { task_id: { type: "string" }, note: { type: "string", description: "What a person should look at and why, one line." } },
      required: ["task_id", "note"],
    },
    readOnly: false,
    run: async (input, principalId) => {
      const id = String(input.task_id ?? "");
      const note = String(input.note ?? "").trim();
      if (note === "") throw new Error("A flag needs a note: what should a person look at, and why.");
      const target = board.get(id);
      if (!target || mayReadTask?.(target, principalId) === false) throw new Error(`No task ${id}.`);
      const outcome = board.flag(id, principalId, note, new Date());
      if (outcome === "missing") throw new Error(`No task ${id}.`);
      if (outcome === "ended") throw new Error(`Task ${id} has ended; there is nothing for a person to look at.`);
      if (outcome === "already") return `Task ${id} already carries that flag; nobody is told twice.`;
      const task = board.get(id)!;
      const person = (who: string) => principals.list?.().find(entry => entry.id === who)?.name ?? principals.resolve(who).name;
      notify?.(task, `${task.id}「${task.title}」needs a look — ${person(principalId)}: ${task.flag?.note ?? note}`);
      return `Flagged ${id} for ${person(task.requester)}: it is on their "needs you" list${notify !== undefined ? ", and in its chat if it has one" : ""}.`;
    },
  };
}
