import { fixtureAdmission } from "../testing/admission.ts";
/**
 * A start, with requests arriving at every door before it has recovered (INV-2852).
 *
 * The last process left a chat request half done: its turn open in the ledger, its card `doing`,
 * its reply owed. This process comes up, and before its recovery has finished a second message
 * arrives in the same chat, a note is put on the bus by a door that asks nobody, and the scheduler
 * is asked to run a reminder. A host without a gate ran each of them at once, on a host that had
 * not yet read what the last process left, and then continued those live turns as if the last
 * process had left them too.
 *
 * Driven through what the server runs: the gate, the bus's hold, the channel door's hold, the
 * ordered recovery and the evidence the reply sweep and the rescue both read, on real stores with
 * the model scripted. The recovery is held at its first step by a promise the test resolves, which
 * is where the server waits on stopped work, forks and background jobs.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry, conversationIdFor } from "../agents/registry.ts";
import { ChannelManager, type InboundMessage } from "../channels/manager.ts";
import type { BoxEntry } from "../box/boxes.ts";
import { Deliveries } from "../host/deliveries.ts";
import { DeliveryRecovery } from "../host/delivery-recovery.ts";
import { Orchestrator } from "../host/orchestrator.ts";
import { Outbox } from "../host/outbox.ts";
import { resolveProviderPreset } from "../host/provider.ts";
import { PersonalBoxes } from "../host/personal-boxes.ts";
import { replyForMessage } from "../host/reply.ts";
import { StepLedger, TurnLedger } from "../host/resume.ts";
import { StartGate } from "../host/start-gate.ts";
import { inHandFor, recoverThenOpen, type Recovered } from "../host/start-recovery.ts";
import { TaskStore } from "../host/tasks.ts";
import { fakeModel } from "../host/testing/fake-model.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { type IntakeHost, wireEventIntake } from "./event-intake-wiring.ts";
import { rescueAfterRestart, settleAnsweredCard } from "./restart-rescue.ts";

useTempDirCleanup();

const CHAT = "feishu:oc_room";
const ROOM = conversationIdFor(CHAT);

const say = (text: string) => ({
  id: "m", type: "message", role: "assistant", model: "scenario",
  content: [{ type: "text", text, citations: [] }],
  stop_reason: "end_turn", stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
}) as unknown as Anthropic.Message;

/** A promise the test settles: the named signal a step waits on. */
function signal<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

/**
 * What each scripted answer is for, read from the newest thing the model was shown — the words in it,
 * not the host's context: on a provider without prompt caching the task board rides at the end of
 * the newest message, and its titles are other requests' words (INV-3006).
 */
function answerTo(params: Anthropic.MessageCreateParams): string {
  const latest = JSON.stringify(params.messages.at(-1)?.content ?? "").split("<host_context>")[0]!;
  if (latest.includes("what time is it")) return "It is noon.";
  if (latest.includes("side door")) return "Seen.";
  if (latest.includes("water the plants")) return "Watered.";
  return "Here is the summary.";
}

/**
 * Where the host's context rides, per call: in the newest message (a provider without prompt
 * caching) or in the system prompt. Recorded so each run below says which placement it covered.
 */
const inTail = (params: Anthropic.MessageCreateParams) => JSON.stringify(params.messages.at(-1)?.content ?? "").includes("<host_context>");

// Both placements on purpose, each with its provider named (INV-3006): an Orchestrator given no provider
// once took the first one with a key in the shell, so which placement a run covered depended on where it ran.
for (const [name, tail] of [["anthropic", false], ["deepseek", true]] as const) {
  test(`requests that arrive while a host recovers are kept and run once after it, and the interrupted turn is continued once (${name}: the host's context ${tail ? "at the end of the newest message" : "in the system prompt"})`, async () => {
    const provider = resolveProviderPreset(name)!;
    assert.equal(provider.promptCaching, !tail);
    const home = tempDir("agentbox-start-gate-");
    process.env.AGENTBOX_HOME = home;
    const registry = new AgentRegistry(join(home, "agents"));
    const ada = registry.create({ name: "Ada" });
    const turnsPath = join(home, "turns.jsonl"), stepsPath = join(home, "turn-steps.jsonl"), tasksPath = join(home, "tasks.jsonl");
    const deliveries = new Deliveries(join(home, "deliveries.jsonl"));

    // ── the process that stopped: a request accepted in the room, one tool round done, its reply owed ──
    {
      const board = new TaskStore(tasksPath);
      const task = board.create({
        title: "Summarise the release notes", requester: "p-chris", assigneeId: ada.id, conversation: ROOM, sourceMessageId: "m1",
        workRoot: { state: { id: "w1", owner: ada.id, conversation: ROOM, generation: 1, epoch: 0, status: "answered", messages: ["m1"], peers: [], awaiting: [] } },
      })!;
      board.update(task.id, { status: "doing" }, "channel");
      const at = new Date().toISOString();
      registry.appendTranscript(ada.id, { role: "user", text: "summarise the release notes", at, fromPerson: true, turnId: "t1", causedBy: ["m1"] }, ROOM);
      registry.appendTranscript(ada.id, { role: "assistant", kind: "blocks", blocks: [{ type: "tool_use", id: "c1", name: "read_file", input: { path: "notes.md" } }], at, turnId: "t1" }, ROOM);
      registry.appendTranscript(ada.id, { role: "user", kind: "results", blocks: [{ type: "tool_result", tool_use_id: "c1", content: [{ type: "text", text: "# Notes" }] }], at, turnId: "t1" }, ROOM);
      new TurnLedger(turnsPath).begin({ recoveryOwner: { kind: "request", scope: { lineage: { id: "t1", participants: [{ agent: ada.id, conversation: ROOM, box: registry.boxOf(ada.id).id }] } } }, id: "t1", agentId: ada.id, about: "summarise the release notes", conversation: ROOM, causedBy: ["m1"], taskBinding: { taskId: task.id, role: "executor" } });
      const steps = new StepLedger(stepsPath);
      steps.pending("t1", "c1", "read_file");
      steps.settled("t1", "c1");
      deliveries.open({ id: "d1", recoveryVersion: 1, kind: "request", messageId: "m1", chatKey: CHAT, conversation: ROOM, agentId: ada.id, before: 0, taskId: task.id, at });
    }
    // A personal box the last process had brought up, for the recovery that follows the gate.
    const entries: BoxEntry[] = [];
    const boxOptions = {
      home, entries: () => entries, quota: () => 1 as number | undefined, authorize: () => true, residents: () => 0,
      attach: (entry: BoxEntry) => { entries.push(entry); }, detach: () => {},
    };
    await new PersonalBoxes({ ...boxOptions, driver: { image: "image:1", start: async () => "http://127.0.0.1:1234", remove: async () => {} } }).create("alice", "request-1");

    // ── this process ──
    /** In the order the model was called: the answer each call was for. */
    const modelCalls: string[] = [];
    /** For each call, whether the host's context rode in the newest message. */
    const placements: boolean[] = [];
    const tasks = new TaskStore(tasksPath), turns = new TurnLedger(turnsPath), slowAnswer = signal();
    const orchestrator = new Orchestrator({
      registry, useBox: false, inbox: null, tasks, turns, steps: new StepLedger(stepsPath), provider,
      // The chat message's answer takes as long as the recovery does: on a host with no gate its turn is still running when the interrupted turns are read.
      client: fakeModel(async ({ params }) => { const answer = answerTo(params); modelCalls.push(answer); placements.push(inTail(params)); if (answer === "It is noon.") await slowAnswer.promise; return say(answer); }),
    });
    const gate = new StartGate<Recovered>();
    orchestrator.bus.holdUntil = gate.opened;
    const inHand = inHandFor(orchestrator, () => deliveries.pending());
    /** Everything the room was sent. */
    const chat: string[] = [];
    const replies = new DeliveryRecovery({
      deliveries, outbox: new Outbox(join(home, "outbox.jsonl")), decisionsPath: join(home, "delivery-dispositions.jsonl"),
      workingSnapshot: inHand.turns, task: id => tasks.get(id), isWorking: row => inHand.turn(row.agentId, row.conversation),
      reply: row => row.messageId !== undefined ? orchestrator.replyForMessage(row.agentId, row.messageId, row.conversation) : orchestrator.replySince(row.agentId, row.before, row.conversation),
      send: async (row, text) => { chat.push(text); settleAnsweredCard(tasks, row, orchestrator.jobWatch.openJobs(row.agentId, row.conversation).length > 0); },
    });
    let receive!: (message: InboundMessage) => Promise<string | undefined>;
    /** What the door itself sent back: the answer to a message it handled. */
    const doorSent: string[] = [];
    const channels = new ChannelManager({
      whenStarted: run => gate.admit(run),
      mayDrive: () => true, log: () => {},
      ask: async (_name, text, _identity, chatKey, _progress, _thread, _task, _interim, _stream, origin) => {
        const conversation = conversationIdFor(chatKey!);
        orchestrator.bus.sendFromUser(ada.id, text, fixtureAdmission({ conversation, steerable: false, messageId: origin!.messageId }));
        await orchestrator.bus.runExclusive(ada.id, { userDriven: true, conversation });
        return replyForMessage(registry.readTranscript(ada.id, conversation), origin!.messageId);
      },
    });
    channels.register({ name: "feishu", start: async handler => { receive = handler; }, stop() {}, send: async (...said: unknown[]) => { doorSent.push(said.filter(part => typeof part === "string").join(" | ")); return undefined; } }, true, "test");
    // The open events of the last process are looked at again on the gate's signal, not when the intake is wired.
    let eventsLookedAt: string | undefined;
    const intake = wireEventIntake(orchestrator as unknown as IntakeHost, {
      path: join(home, "events.jsonl"), started: gate.opened, log: () => {}, broadcast: () => {},
      pushBudget: { admit: () => {} } as never, channels: { tryPushToChat: async () => ({ delivered: true }) } as never, toPeople: async () => ({ delivered: true }),
    });
    const eventsRecovered = signal();
    intake.recover = async () => { eventsLookedAt = gate.phase; eventsRecovered.resolve(); };
    const boxAsked = signal<string>();
    const personalBoxes = new PersonalBoxes({
      ...boxOptions,
      driver: { image: "image:1", start: async () => "http://127.0.0.1:1234", remove: async () => {}, recover: async () => { boxAsked.resolve(gate.phase); return { state: "running" as const, drifted: false }; } },
    });

    // The server's order: doors, the first reply sweep, then (after the box) the recovery.
    channels.start();
    const firstSweep = replies.sweep();

    // Three doors, before the recovery has finished: a chat message, a note put straight on the bus, a run asked of the scheduler.
    const second = receive({ identity: "feishu:user", chatKey: CHAT, privateChat: true, senderLabel: "user", text: "what time is it", messageId: "m2" });
    orchestrator.bus.sendFromUser(ada.id, "a note through a side door", fixtureAdmission());
    const sideDoor = orchestrator.bus.wake(ada.id);
    const reminder = orchestrator.scheduler.once({ agent: ada.id, prompt: "water the plants", deliver: "", identity: "system", origin: "reminder" });

    const stoppedWork = signal();
    const recovering = recoverThenOpen({
      host: orchestrator, gate, inHand, log: () => {}, stoppedWork: () => stoppedWork.promise,
      afterOpen: [{ what: "personal boxes", run: () => personalBoxes.recover(() => {}) }],
      rescue: behind => rescueAfterRestart({
        tasks, behind, log: () => {},
        chatKeyFor: conversation => (conversation === ROOM ? CHAT : undefined),
        push: async (_chatKey, message) => { chat.push(message); },
        announce: () => {},
      }),
    });

    // The first reply sweep has gone through the whole book while the recovery is still at its first step.
    await firstSweep;
    assert.equal(gate.phase, "recovering");
    assert.equal(gate.held, 1, "the chat message is kept at the door");
    assert.equal(modelCalls.length, 0, "no turn runs before the recovery has finished");
    assert.deepEqual(turns.interrupted().map(turn => turn.id), ["t1"], "the ledger holds what the last process left and nothing this one began");
    assert.deepEqual(chat, [], "the reply of a turn that is still open is not sent");
    assert.equal(eventsLookedAt, undefined);

    stoppedWork.resolve();
    const recovered = await recovering;
    slowAnswer.resolve();

    assert.deepEqual(recovered.left, { turns: 1, replies: 1, doing: 1 });
    assert.deepEqual(recovered.turns, { resumed: 1, abandoned: 0 }, "the one interrupted turn, and no turn of this process taken for one");
    assert.deepEqual(recovered.rescued, [], "a task whose turn is continued is not called lost");
    await second;
    await Promise.all([sideDoor, reminder]);
    await orchestrator.settle();
    await replies.sweep(); // the periodic sweep, once the continued turn has ended

    const count = (answer: string) => modelCalls.filter(call => call === answer).length;
    assert.equal(count("Here is the summary."), 1, "the interrupted turn is continued once");
    assert.equal(count("It is noon."), 1, "the chat message runs once");
    assert.equal(count("Seen."), 1, "the note on the bus runs once");
    assert.equal(count("Watered."), 1, "the scheduler's run happens once");
    // The same chat: the continued turn is the person's work still, so their next message waits for it and does not cut it (INV-2950).
    assert.ok(modelCalls.indexOf("Here is the summary.") < modelCalls.indexOf("It is noon."), "in the room, the interrupted turn goes before the message that arrived after it");
    assert.deepEqual(chat, ["Here is the summary."], "the room is sent the recovered answer once, and no notice that the work was lost");
    assert.equal(doorSent.filter(line => line.includes("It is noon.")).length, 1, "and the message kept at the door is answered once");
    assert.deepEqual(turns.interrupted({ includeForks: true }), [], "no turn is left open");
    const begins = readFileSync(turnsPath, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { event?: string; id?: string }).filter(row => row.event === "begin");
    assert.equal(begins.filter(row => row.id === "t1").length, 2, "the interrupted turn began once more, under its own id");
    assert.equal(begins.length, 5, "and each of the three requests began one turn");
    assert.equal(deliveries.pending().length, 0);

    // After the gate: the personal box is asked about, and the open events looked at, on a host that has recovered.
    assert.equal(await boxAsked.promise, "open");
    await eventsRecovered.promise;
    assert.equal(eventsLookedAt, "open");
    assert.deepEqual(placements, modelCalls.map(() => tail), `every call carried the host's context ${tail ? "in its newest message" : "in the system prompt"}`);
    channels.stop();
  });
}
