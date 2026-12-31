/**
 * The world the alert-loop acceptance runs in (INV-3004): the host loop as an organisation runs it, with the model
 * scripted and the alert source a file.
 *
 * Real: the scheduler and its run ledger on disk, the routine's own check (the template's `check.sh`, run with
 * `/bin/sh` against a directory standing in for the box's work directory), `runRoutine`, the bus, the turns and their
 * tools, the policy gate with the routine grant ledger, the exception list, the help webhook with its outbox, sender and
 * signature (to a receiver on this machine), and the notices a routine's failure and recovery send.
 *
 * Faked: the model (a queue of plans, one per run), the alert source (`feed`), what running the agent's own program does
 * to the alert source (`programs`), and the people a notice reaches (`told`) and the business chat (`chat`).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { type AddressInfo, connect as netConnect } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mock } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import type { AgentBus } from "../../agents/bus.ts";
import { conversationIdle } from "../../agents/conversation-idle.ts";
import type { AgentRegistry } from "../../agents/registry.ts";
import type { BoxClient } from "../../box/client.ts";
import { OutboxSender } from "../../channels/outbox-sender.ts";
import type { OutboundDeps } from "../../egress/outbound.ts";
import { tempDir } from "../../testing/temp-dir.ts";
import { noteDelivery } from "../../web/exception-routes.ts";
import { helpWebhook } from "../../web/help-webhook.ts";
import { type RoutineNoticeDeps, routineNotices } from "../../web/routine-notices.ts";
import { PushBudget } from "../push-budget.ts";
import { DOCKER_WORK } from "../box-paths.ts";
import { ExceptionLedger, noteRoutineEnd, noteRoutineHelp } from "../exceptions.ts";
import { NotifyTargets, ORG_SCOPE } from "../notify-targets.ts";
import { Outbox } from "../outbox.ts";
import { PolicyGate } from "../policy.ts";
import type { ProviderProfile } from "../provider.ts";
import { TurnLedger } from "../resume.ts";
import { boxCheck } from "../routine-check.ts";
import { RoutineGrantLedger } from "../routine-grants.ts";
import { computeRoutineContentHash, createRoutineOutboundBridge } from "../routine-outbound.ts";
import { runEpisode, type ScriptContext, type ScriptedReply } from "../scenario.ts";
import { runRoutine } from "../scenario-routine.ts";
import { Scheduler } from "../schedule.ts";
import { parseSkillFile, type Skill, skillFrom } from "../skills.ts";
import { SpendLimits } from "../spend-limits.ts";
import { resolvePlaceholders } from "../template.ts";

export const SLUG = "alert-loop-watch";
export const SKILL_DIR = `${DOCKER_WORK}/skills/${SLUG}`;
export const PROGRAMS = `${DOCKER_WORK}/alert-loop/scripts`;
export const STATE_FILE = `${DOCKER_WORK}/alert-loop/state.md`;
export const CADENCE_MS = 15 * 60_000;
export const START = Date.parse("2026-12-11T00:00:00Z");
/** What the agent runs to read the alert source as it is now, in its routine's folder. */
export const SOURCE = `cd ${SKILL_DIR} && sh ./source.sh`;

/** One model reply, or one decided from what the model can see: the last tool result, the run's opening. */
export type Step = ScriptedReply | ((context: ScriptContext & { lastResult: string; opening: string }) => ScriptedReply);

/** What the agent's own program does when it runs: fixes the alert it names, unless `holds` says the fix does not hold. */
export interface Program { fixes: (alert: string) => boolean; said: string }

/** The text of the last tool result the model was sent. */
function lastToolResult(messages: readonly Anthropic.MessageParam[]): string {
  const last = messages.at(-1);
  if (last === undefined || typeof last.content === "string") return "";
  return last.content.map(block => (block.type === "tool_result" ? JSON.stringify(block.content) : "")).join("\n");
}

/** The opening of the routine run the model is in: the newest scheduled or webhook prompt. */
function runOpening(messages: readonly Anthropic.MessageParam[]): string {
  return JSON.stringify(messages.findLast(message => message.role === "user" && /\[(scheduled|webhook)\]|routine/i.test(JSON.stringify(message.content)))?.content ?? "");
}

/** A local receiver for the help webhook, reached through the host's guarded request with its lookup answered here. */
async function receiver(servers: Server[]) {
  const received: { headers: Record<string, string>; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string") headers[name] = value;
      received.push({ headers, body });
      res.statusCode = 204;
      res.end();
    });
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const outbound: OutboundDeps = {
    lookup: async () => ["93.184.216.34"],
    dial: () => {
      const socket = netConnect(port, "127.0.0.1");
      socket.once("connect", () => socket.emit("secureConnect"));
      return socket;
    },
  };
  return { received, outbound };
}

/** A routine written to the host's alert-loop contract (fixtures/alert-loop-watch), filled in by an organisation that chose `act`, and turned on. */
export function alertLoopRoutine(extraFrontmatter = "", handling = "act"): { skill: Skill; files: Record<string, string> } {
  const dir = fileURLToPath(new URL("./fixtures/alert-loop-watch", import.meta.url));
  const values = { timezone: "UTC", open_items: `cat ${DOCKER_WORK}/alerts/feed.txt`, handling };
  const read = (name: string) => resolvePlaceholders(execFileSync("cat", [join(dir, name)], { encoding: "utf8" }), values, "Ada");
  const text = read("SKILL.md").replace(/^paused: true\n/m, extraFrontmatter);
  const parsed = skillFrom(SLUG, parseSkillFile(text));
  assert.ok("skill" in parsed, "problem" in parsed ? parsed.problem : "");
  return { skill: parsed.skill, files: { [`${SKILL_DIR}/SKILL.md`]: text, [`${SKILL_DIR}/check.sh`]: read("check.sh"), [`${SKILL_DIR}/source.sh`]: read("source.sh") } };
}

export interface World {
  bus: AgentBus;
  registry: AgentRegistry;
  frontId: string;
  files: Map<string, string>;
  scheduler: Scheduler;
  ledger: ExceptionLedger;
  /** The alert source: open alert ids and their lines. */
  feed: Map<string, string>;
  /** Whether the agent's program fixes what it is run on. */
  fixHolds: { value: boolean };
  /** Every command the box was asked to run, and the shell sends that reached it. */
  commands: string[];
  /** The plans of the runs to come, one per run, consumed in order. */
  plans: Step[][];
  /** Every routine run's opening the model saw, in order. */
  openings: string[];
  /** The model is down: every call fails like a gateway that answers 500. */
  modelDown: { value: boolean };
  /** What reached the help webhook, signed. */
  hooked: { headers: Record<string, string>; body: string }[];
  /** The webhook's signing secret, for the receiver's check. */
  secret: string;
  /** What reached a person in the app (the owner's reminders, failure and recovery lines). */
  told: string[];
  /** What reached a business chat. */
  chat: string[];
  /** Advances the clock one cadence per window, ticks, and waits for every run to settle. */
  windows: (count: number, stepMs?: number) => Promise<void>;
  /** The clock jumps without a tick: the host was down for that long. */
  down: (ms: number) => void;
  runs: () => ReturnType<Scheduler["runs"]>;
  last: () => ReturnType<Scheduler["runs"]>[number];
  /** Calls the routine's URL with a body and waits for the run. */
  webhook: (body: string) => Promise<unknown>;
  settle: () => Promise<void>;
}

/**
 * Runs `body` in a world where one organisation agent, Ada, has the alert loop turned on: `options.routine`, by default the
 * template's (`alertLoopRoutine`), its check tried both ways first as a person does before turning it on.
 */
export async function withAlertLoop(body: (world: World) => Promise<void>, options: { routine?: ReturnType<typeof alertLoopRoutine>; continuous?: boolean; approveOutbound?: boolean } = {}): Promise<void> {
  const dir = tempDir("agentbox-alert-loop-"), disk = join(dir, "box"), servers: Server[] = [];
  const routine = options.routine ?? alertLoopRoutine();
  const feed = new Map<string, string>(), commands: string[] = [], plans: Step[][] = [], openings: string[] = [];
  const fixHolds = { value: true }, modelDown = { value: false }, told: string[] = [], chat: string[] = [];
  mkdirSync(join(disk, "skills", SLUG), { recursive: true });
  mkdirSync(join(disk, "alerts"), { recursive: true });
  for (const [path, content] of Object.entries(routine.files)) writeFileSync(path.replace(DOCKER_WORK, disk), content.replaceAll(DOCKER_WORK, disk));
  const writeFeed = () => writeFileSync(join(disk, "alerts", "feed.txt"), [...feed.values()].map(line => `${line}\n`).join(""));
  writeFeed();
  mock.timers.enable({ apis: ["Date"], now: START });

  let plan: Step[] | undefined;
  const script = (context: ScriptContext): ScriptedReply | undefined => {
    if (modelDown.value) throw new Error("the model gateway answered 500: internal server error");
    // The host's own summariser, when a long run is compacted: a summary, and the run's plan is untouched.
    if (context.agent !== "Ada") return { say: "Working history: the alert loop run is scanning log parts with its own program; it goes on from the next part." };
    // A turn whose last round withholds tools (turn.ts, not a continuous agent's): the model says where it is, as a real one must.
    if (context.toolChoice?.type === "none") return { say: "Partial: still working through the plan; the rest follows." };
    if (plan === undefined || plan.length === 0) {
      const next = plans.shift();
      if (next === undefined) return { say: "(no plan for this run)" };
      plan = [...next]; // a plan pushed twice is two runs of the same steps
      openings.push(runOpening(context.messages));
    }
    const step = plan.shift()!;
    return typeof step === "function" ? step({ ...context, lastResult: lastToolResult(context.messages), opening: runOpening(context.messages) }) : step;
  };

  /** The box's shell: the routine's folder and its state run for real on disk; the agent's program acts on the alert source. */
  const shell = (files: Map<string, string>) => async (command: string) => {
    commands.push(command);
    writeFeed();
    const onDisk = command.includes(SKILL_DIR) || command.includes("/tmp/routine-check-") || command.includes(`${DOCKER_WORK}/.lumenbox/`);
    if (onDisk) {
      const local = command.replaceAll(DOCKER_WORK, disk).replaceAll("/tmp/routine-check-", join(dir, "tmp-check-")).replaceAll(`cat ${DOCKER_WORK}`, `cat ${disk}`);
      try {
        const stdout = execFileSync("/bin/sh", ["-c", local], { encoding: "utf8" });
        const snapshot = "/.lumenbox/routine-state/" + SLUG + "/current";
        if (existsSync(disk + snapshot)) files.set(DOCKER_WORK + snapshot, readFileSync(disk + snapshot, "utf8"));
        return { stdout, stderr: "", exit_code: 0, timed_out: false };
      } catch (error) {
        const failed = error as { status?: number; stdout?: string; stderr?: string };
        return { stdout: failed.stdout ?? "", stderr: failed.stderr ?? "", exit_code: failed.status ?? 1, timed_out: false };
      }
    }
    const program = /^sh (\S+\.sh) (\S+)$/.exec(command.trim());
    if (program !== null && program[1]!.startsWith(PROGRAMS)) {
      if (!files.has(program[1]!)) return { stdout: "", stderr: `sh: ${program[1]}: No such file`, exit_code: 127, timed_out: false };
      const alert = program[2]!;
      if (fixHolds.value) { feed.delete(alert); writeFeed(); }
      return { stdout: `fixed ${alert}\n`, stderr: "", exit_code: 0, timed_out: false };
    }
    return { stdout: `(ran) ${command}`, stderr: "", exit_code: 0, timed_out: false };
  };

  const ledger = new ExceptionLedger(join(dir, "exceptions.jsonl"), { now: () => new Date() });
  const routineGrants = new RoutineGrantLedger({ path: join(dir, "routine-grants.jsonl") });
  const policy = new PolicyGate({
    path: join(dir, "policy.jsonl"), routineGrants, spentSince: () => 0,
    limits: { budgetWindowHours: 24, wakesPerWindow: 10_000, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [] },
  });
  const continuous = options.continuous ?? true;
  const spendLimits = new SpendLimits({
    alertsOnly: () => continuous, ledger: () => [], rates: () => ({}), nameOf: id => id, notify: () => {}, log: () => {},
    isPaused: () => false, pause: async () => {}, resume: async () => {},
  });
  const turns = new TurnLedger(join(dir, "turns.jsonl"));
  const { received: hooked, outbound } = await receiver(servers);
  let boxRef: Map<string, string> | undefined;
  const routineBox = {
    readFile: async (path: string) => {
      const content = boxRef?.get(path);
      if (content === undefined) throw new Error(`ENOENT: ${path}`);
      return { path, content, total_lines: content.split("\n").length, truncated: false };
    },
    listDir: async (path: string) => ({
      path,
      entries: [...(boxRef?.keys() ?? [])].filter(name => name.startsWith(`${path}/`) && !name.slice(path.length + 1).includes("/")).map(name => ({ name: name.slice(path.length + 1), type: "file", size: 1 })),
    }),
  } as unknown as BoxClient;
  let boxId: string | undefined;
  const bridge = createRoutineOutboundBridge({
    skillsFor: async () => ({ boxId, skills: [{ ...routine.skill, path: `${SKILL_DIR}/SKILL.md` }] }), boxFor: () => routineBox, ownerOf: () => "chris",
    deliver: async (_chatKey, text) => { chat.push(text); return { delivered: true }; },
  });

  try {
    const result = await runEpisode({
      team: [{ name: "Ada" }], skills: [routine.skill], says: [], script, maxRounds: 100_000, files: routine.files, policy, spendLimits, turns, routineOutbound: bridge,
      // Pinned, so a model key in the shell never chooses another provider for these turns (INV-3006).
      provider: { label: "scenario", model: "scenario", contextWindow: 200_000, maxTokens: 1024 } as ProviderProfile,
      shell: async (command: string) => shell(boxRef!)(command),
      drive: async ({ bus, registry, frontId, files }) => {
        boxId = registry.boxOf(frontId).id;
        boxRef = files;
        const pending: Promise<unknown>[] = [];
        const check = boxCheck({ registry, boxFor: () => ({ exec: shell(files) }), boxEntryOf: agentId => registry.boxOf(agentId), policy });
        const scheduled = { ...routine.skill, path: `${SKILL_DIR}/SKILL.md` };
        if (options.approveOutbound) {
          assert.ok(scheduled.outbound?.length);
          routineGrants.approve({
            slug: SLUG, agentId: frontId, grants: scheduled.outbound, by: "user:chris",
            contentHash: await computeRoutineContentHash(routineBox, scheduled),
          });
        }
        const scheduler: Scheduler = new Scheduler({
          due: async () => [scheduled] as never,
          hooked: async () => [scheduled] as never,
          check,
          run: (agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin, _urgency, token) => {
            const run = runRoutine({
              registry, bus, usage: { spentByTurns: () => 0 }, turns,
              prompt: (who, text, promptOptions) => registry.withContext(who, promptOptions.conversation ?? "main", async () => {
                bus.sendFromUser(who, text, promptOptions);
                await bus.runExclusive(who, { userDriven: true, conversation: promptOptions.conversation ?? "main" });
              }),
              settleIn: (agentId, conversation) => conversationIdle(bus, agentId, conversation),
            }, { agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin, run: token });
            pending.push(run.catch(() => {}));
            return run;
          },
          defaultAgent: () => frontId,
          path: join(dir, "schedules.jsonl"),
          finished: (skill, agent, outcome, reason, code, ids) => noteRoutineEnd(ledger, scheduler.keyOf(skill), agent, outcome, reason, code, ids),
          requestHelp: (key, agent, kind, ids) => noteRoutineHelp(ledger, key, agent, kind, "chris", ids),
          idle: { lastPersonAt: () => undefined, continuous: () => continuous },
        });
        const outbox = new Outbox(join(dir, "outbox.jsonl"), () => new Date());
        const sender = new OutboxSender(outbox, () => {}, async () => {}, () => new Date(), (event, detail) => noteDelivery(ledger, event, detail, () => undefined));
        // The organisation's help webhook (INV-3000): the host's real one, its receiver on this machine reached through the guarded request.
        const targets = new NotifyTargets(join(dir, "notify-webhook.json"), () => new Date());
        const set = targets.set(ORG_SCOPE, "https://hooks.example/lumenbox");
        assert.ok(set.ok);
        const help = helpWebhook({ ledger, targets, sender, outbox, enabled: () => true, nameOf: () => "Ada", origin: () => "https://team.example/", log: () => {}, now: () => new Date(), outbound });
        const stopNotices = routineNotices(scheduler, {
          followUps: { compose: () => undefined, reserve: () => {}, release: () => {}, record: () => {} }, pushBudget: new PushBudget(),
          channels: { tryPushToChat: async (_chatKey: string, text: string) => { chat.push(text); return { delivered: true }; } },
          reach: { ownerOf: () => ({ id: "chris" }), tell: async (_to: string, text: string) => { told.push(text); return { delivered: true }; } },
          principals: { list: () => [{ id: "chris" }], roleOf: () => "admin" }, registry: { tryGet: () => ({ profile: { name: "Ada" } }), box: { id: registry.box.id } },
          broadcast: () => {}, localeOfPerson: () => "en", log: () => {}, eventsPath: join(dir, "events.jsonl"),
          orchestrator: {
            exceptions: ledger, spendLimits: { alertsOnly: () => continuous }, scheduler: { intake: undefined }, bus: {}, registry: { tryGet: () => ({ profile: { name: "Ada" } }), box: { id: registry.box.id }, readTranscript: () => [] },
            settleIn: async () => {}, replyForMessage: () => "",
          },
        } as unknown as RoutineNoticeDeps);
        const settle = async () => {
          for (let round = 0; round < 50; round++) {
            while (pending.length > 0) await Promise.all(pending.splice(0));
            await new Promise<void>(resolve => setTimeout(resolve, 2));
          }
        };
        let now = START;
        const world: World = {
          bus, registry, frontId, files, scheduler, ledger, feed, fixHolds, commands, plans, openings, modelDown, hooked, secret: set.ok ? set.secret ?? "" : "", told, chat,
          windows: async (count, stepMs = CADENCE_MS) => {
            for (let n = 0; n < count; n++) {
              now += stepMs;
              mock.timers.setTime(now);
              await scheduler.tick();
              await settle();
            }
          },
          down: ms => { now += ms; mock.timers.setTime(now); },
          runs: () => scheduler.runs(SLUG, 100_000).reverse(),
          last: () => scheduler.runs(SLUG, 1)[0]!,
          webhook: async text => { const fired = await scheduler.fireWebhook({ slug: SLUG }, text); await settle(); return fired; },
          settle,
        };
        try {
          // A new installation normally has no alerts during the trial.
          const tried = await scheduler.checks.try(SLUG);
          feed.clear();
          writeFeed();
          assert.ok(tried.ok && tried.check.ready, `the check is tried both ways before it is relied on: ${JSON.stringify(tried)}`);
          await body(world);
        } finally {
          stopNotices();
          help.stop();
        }
      },
    });
    assert.deepEqual(plans, [], "every planned run happened");
    result.cleanup();
  } finally {
    mock.timers.reset();
    for (const server of servers) { server.closeAllConnections(); server.close(); }
  }
}
