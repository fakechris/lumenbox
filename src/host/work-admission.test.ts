import { fixtureAdmission } from "../testing/admission.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { rmSync, mkdirSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentBus, type InboundMessage } from "../agents/bus.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { Inbox } from "../agents/inbox.ts";
import { asksToContinue, WorkAttention } from "../agents/work-attention.ts";
import { TaskStore } from "./tasks.ts";
import { admitProgressMessage } from "./progress-admission.ts";
import { currentTaskOf } from "./autonomy-level.ts";
import { admittedTaskBinding } from "./execution-binding.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "../agents/testing/bus.ts";

useTempDirCleanup();

const human = (id: string): InboundMessage => ({
	id,
	admissionKind: "person" as const, fromId: "user",
	fromName: "Chris",
	principalId: "p",
	text: "Install the skill",
	priority: false,
	receivedAt: new Date().toISOString(),
});
function fixture() {
	const dir = tempDir("work-admission-");
	const registry = new AgentRegistry(join(dir, "agents")),
		agent = registry.create({ name: "Mia" });
	const path = join(dir, "tasks.jsonl");
	let inbox = new Inbox<InboundMessage>(join(dir, "inbox.jsonl"));
	let tasks = new TaskStore(path),
		focus = new WorkAttention(undefined, () => 0, tasks.workRoots);
	const bus = (
		run: (
			messages: readonly InboundMessage[],
		) => Promise<void> = async () => {},
	) =>
		new TestBus(
			registry,
			async (_a, m) => run(m),
			() => {},
			inbox,
			false,
			(id, m) => admitProgressMessage(tasks, id, m),
			focus,
			tasks.workRoots.admission(focus),
		);
	return {
		dir,
		registry,
		agent,
		path,
		get inbox() { return inbox; },
		bus,
		get tasks() {
			return tasks;
		},
		get focus() {
			return focus;
		},
		reopen() {
			inbox = new Inbox<InboundMessage>(join(dir, "inbox.jsonl"));
			tasks = new TaskStore(path);
			focus = new WorkAttention(undefined, () => 0, tasks.workRoots);
		},
		cleanup() {
			rmSync(dir, { recursive: true, force: true });
		},
	};
}

test("accepted requests have one durable task and work identity before execution; retries do not run twice", async () => {
	const f = fixture();
	try {
		const bus = f.bus();
		bus.sendFromUser(f.agent.id, "Install the skill", fixtureAdmission({
			messageId: "install",
			principalId: "p",
		}));
		const task = f.tasks.list()[0]!;
		assert.equal(task.sourceMessageId, "install");
		assert.equal(task.workRoot?.state.id, "install");
		assert.equal(task.workRoot?.requests?.[0]?.state, "queued");
		assert.equal(
			f.inbox.pending()[0]!.message.taskBinding?.progressAdmission?.rootWorkId,
			"install",
		);
		assert.equal(f.inbox.pending()[0]!.message.taskBinding?.taskId, task.id);
		f.reopen();
		assert.equal(f.focus.get(f.agent.id, "main")!.taskId, task.id);
		let runs = 0;
		const recovered = f.bus(async (messages) => {
			runs++;
			assert.equal(messages[0]!.work?.id, "install");
		});
		assert.equal(recovered.recover(), 1);
		await recovered.idle();
		recovered.sendFromUser(f.agent.id, "Install the skill", fixtureAdmission({
			messageId: "install",
			principalId: "p",
		}));
		await recovered.idle();
		assert.equal(runs, 1);
		assert.equal(f.tasks.list().length, 1);
    f.reopen();
    assert.equal(f.focus.byId("install")!.wait,"interrupted");
    assert.equal(f.tasks.list()[0]!.workRoot!.state.wait,"interrupted","the list and recovery read the same persisted interruption");
    assert.equal(f.inbox.pending().length,0,"a started effect is never re-enqueued by root recovery");
		assert.throws(
			() =>
				recovered.sendFromUser(f.agent.id, "Other contents", fixtureAdmission({
					messageId: "install",
					principalId: "p",
				})),
			/different content/,
		);
	} finally {
		f.cleanup();
	}
});

test("task tools and execution agree; an unrelated doing task cannot be selected by conversation", () => {
	const f = fixture();
	try {
		const old = f.tasks.create({
			title: "Old audit",
			requester: f.agent.id,
			assigneeId: f.agent.id,
			conversation: "main",
		})!;
		f.tasks.update(old.id, { status: "doing" }, f.agent.id);
		const bus = f.bus();
		bus.sendFromUser(f.agent.id, "Install the skill", fixtureAdmission({
			messageId: "install",
			principalId: "p",
		}));
		const message = f.inbox.pending()[0]!.message;
		const binding = admittedTaskBinding({
			agentId: f.agent.id,
			conversation: "main",
			inbound: [message],
			tasks: f.tasks,
		});
		assert.ok(binding);
		assert.notEqual(binding.taskId, old.id);
		assert.equal(
			currentTaskOf({ agent: f.agent, tasks: f.tasks, taskBinding: binding })!
				.id,
			binding.taskId,
		);
		assert.equal(currentTaskOf({ agent: f.agent, tasks: f.tasks }), undefined);
	} finally {
		f.cleanup();
	}
});

test("admission and transition write failures fail closed, and a prepared request is retryable", () => {
	const f = fixture();
	try {
		mkdirSync(f.path);
		const bus = f.bus();
		assert.throws(() =>
			bus.sendFromUser(f.agent.id, "Install the skill", fixtureAdmission({
				messageId: "install",
				principalId: "p",
			})),
		);
		assert.equal(f.tasks.list().length, 0);
		assert.equal(f.inbox.pending().length, 0);
		assert.equal(f.focus.all().length, 0);
		rmSync(f.path, { recursive: true });
		bus.sendFromUser(f.agent.id, "Install the skill", fixtureAdmission({
			messageId: "install",
			principalId: "p",
		}));
		const work = f.focus.get(f.agent.id, "main")!;
		rmSync(f.path);
		mkdirSync(f.path);
		assert.throws(() => f.focus.settle(work, "running"));
		assert.equal(
			f.focus.byId(work.id)!.status,
			"waiting",
			"memory cannot grant authority that failed to persist",
		);
	} finally {
		f.cleanup();
	}
});

test("superseded roots remain queryable and revocable after restart without reviving late callbacks", async () => {
	const f = fixture();
	try {
		const bus = f.bus();
		bus.sendFromUser(f.agent.id, "Install the skill", fixtureAdmission({
			messageId: "install",
			principalId: "p",
		}));
		const old = f.focus.get(f.agent.id, "main")!;
		bus.sendFromUser(f.agent.id, "Different work", fixtureAdmission({
			messageId: "next",
			principalId: "p",
			workRelation: "new",
		}));
    assert.equal(f.focus.get(f.agent.id,"main")!.id,"install","queueing does not steal execution custody");
    await bus.wake(f.agent.id);await bus.idle();
		assert.equal(f.focus.get(f.agent.id, "main")!.id, "next");
		assert.equal(f.focus.valid(old, f.agent.id), false);
		f.reopen();
		assert.equal(f.focus.byId("install")!.taskId, old.taskId);
		f.focus.cancel(old, "p", "Stop historical work");
		f.reopen();
		assert.ok(f.focus.cancelled("install"));
		assert.equal(f.focus.get(f.agent.id, "main")!.id, "next");
		assert.throws(
			() =>
				f
					.bus()
					.sendFromUser(f.agent.id, "Install the skill", fixtureAdmission({
						messageId: "install",
						principalId: "p",
					})),
			/cancelled/,
		);
	} finally {
		f.cleanup();
	}
});

test("continuation is a person command at admission, never inferred by reading replay text", () => {
  const message = { ...human("m"), text: "继续" };
  assert.equal(asksToContinue(message), false);
  const command = { ...message, continuationCommand: true as const };
  assert.equal(asksToContinue(command), true);
  assert.equal(asksToContinue({ ...command, workRelation: "new" }), false);
  assert.equal(asksToContinue({ ...command, fromId: "peer" }), false);
  assert.equal(asksToContinue({ ...command, synthetic: true }), false);
  assert.equal(asksToContinue({ ...message, workRelation: "continue", text: "Other words" }), true);
});

test("a bare continue after mandate withdrawal cannot silently become a new task", () => {
	const f = fixture();
	try {
		const bus = f.bus();
		bus.sendFromUser(f.agent.id, "Install the skill", fixtureAdmission({ messageId: "install", principalId: "p" }));
		const task = f.tasks.list()[0]!;
		f.tasks.withdraw(task.id, "p", "Mandate withdrawn");
		// The refusal is the not-started outcome the door returns (INV-2850): its code is what a client is answered with.
		const refused = f.tasks.workRoots.checkIncomingContinuation("Continue", f.agent.id, "main", "p", f.focus);
		assert.deepEqual([refused?.how, refused?.code], ["not_started", "work-continue-withdrawn"]);
		assert.match(refused?.reason ?? "", /authorization was withdrawn/i);
		assert.equal(f.tasks.workRoots.checkIncomingContinuation("Continue", f.agent.id, "main", "other", f.focus), undefined);
		const atTheBus = bus.admitFromUser(f.agent.id, "继续", fixtureAdmission({ principalId: "p" }));
		assert.ok(typeof atTheBus === "object" && atTheBus.code === "work-continue-withdrawn", "and the bus returns the same refusal, queuing nothing");
		assert.throws(() => bus.sendFromUser(f.agent.id, "继续", fixtureAdmission({ principalId: "p" })), /authorization was withdrawn/i);
		assert.equal(f.tasks.list().length, 1);
		bus.sendFromUser(f.agent.id, "Summarize a different document", fixtureAdmission({ messageId: "other", principalId: "p", workRelation: "new" }));
		assert.equal(f.tasks.list().length, 2);
	} finally {
		f.cleanup();
	}
});

for (const [door, conversation, principalId] of [["web", "main", "p"], ["IM", "feishu-oc_room", "feishu:ou_member"]] as const) {
	test(`a crash after inbox admission but before the receipt retries the same root and progress reservation via ${door}`, async () => {
		const f = fixture();
		try {
			const bus = f.bus(),
				committed = f.tasks.workRoots.committed.bind(f.tasks.workRoots);
			f.tasks.workRoots.committed = () => {
				throw new Error("interrupted receipt");
			};
			assert.throws(
				() =>
					bus.sendFromUser(f.agent.id, "Install the skill", fixtureAdmission({
						messageId: "install",
						principalId, conversation,
					})),
				/interrupted receipt/,
			);
			assert.equal(f.tasks.list().length, 1);
			assert.equal(f.inbox.pending().length, 1);
			const reserved =
				f.inbox.pending()[0]!.message.taskBinding?.progressAdmission?.id;
			f.tasks.workRoots.committed = committed;
			f.reopen();
			let runs = 0;
			const retried = f.bus(async (messages) => {
				runs++;
				assert.equal(messages.length, 1);
				assert.equal(messages[0]!.principalId, principalId);
				assert.equal(messages[0]!.conversation ?? "main", conversation);
				assert.equal(messages[0]!.taskBinding?.progressAdmission?.id, reserved);
			});
			retried.sendFromUser(f.agent.id, "Install the skill", fixtureAdmission({
				messageId: "install",
				principalId, conversation,
			}));
			await Promise.all([retried.wake(f.agent.id), retried.wake(f.agent.id)]);
			await retried.idle();
			assert.equal(runs, 1);
			f.reopen();
			assert.equal(f.bus().recover(), 0, "a second restart cannot replay a consumed admission");
			assert.equal(f.tasks.list().length, 1);
		} finally {
			f.cleanup();
		}
	});
}

test("historical recovery restores what ingress evidence shows a person sent, holds the rest as unknown, and never runs anything (INV-1808)", async () => {
	const { recoverUserRequests } = await import("./work-recovery.ts");
	const f = fixture();
	try {
		// The protocol the host wrote for an audit, as it was stored until 2026-11-04: a person's stamp, no host stamp.
		const protocol = 'Audit task t1290: "fix the import", which Bob claims is done.\n\nRead their work with ReadHistory and inspect the evidence.';
		const at = (second: number) => `2026-11-10T00:00:${String(second).padStart(2, "0")}Z`;
		const opened = (text: string, id: string, second: number, more: Record<string, unknown> = {}) =>
			f.registry.appendTranscript(f.agent.id, { role: "user", text, at: at(second), causedBy: [id], turnId: `turn-${id}`, ...more } as never);
		opened("Install the skill", "door-install", 0, { fromPerson: true }); // a chat door let it in
		opened(protocol, "old-audit", 1, { fromPerson: true }); // the old stamp, and nothing at the door
		opened("[scheduled] Send the weekly report.", "old-routine", 2, { fromPerson: true }); // from before routines were marked
		opened("[webhook] This turn was started by something calling this routine's URL.", "old-webhook", 3, { fromPerson: true });
		opened("[scheduled] Send the weekly report.", "new-routine", 4); // marked, and heard as a routine
		opened("Create an audit probe", "probe", 5, { fromPerson: true, host: true }); // the host's own stamp wins over the person's
		opened(protocol, "quoted", 6, { fromPerson: true }); // a person pasting the same protocol back, heard as theirs
		opened("Fix the report from last week", "old-web", 7, { fromPerson: true }); // a real request nothing vouches for
		opened("[first run] You were just created by chris and nobody has said anything yet.", "cue", 8, { fromPerson: true }); // heard as the person's before INV-829
		const door = { schema: "lumenbox.message/v1" as const, id: "door-install", channel: "feishu-personal", chatKey: "feishu:chat-1", identity: "ou_chris", senderLabel: "Chris", conversationKey: "feishu:chat-1", receivedAt: at(0), text: "Install the skill\nfrom the attached package", textChars: 42 };
		const heardRows: Record<string, import("../agents/heard-record.ts").HeardRow> = {
			"door-install": { id: "door-install", at: at(0), conversation: "main", speaker: { by: "person", principal: "chris" }, asked: true },
			"new-routine": { id: "new-routine", at: at(4), conversation: "main", speaker: { by: "routine" }, asked: true },
			quoted: { id: "quoted", at: at(6), conversation: "main", speaker: { by: "person", principal: "chris" }, asked: true },
			cue: { id: "cue", at: at(8), conversation: "main", speaker: { by: "person", principal: "chris" }, asked: true },
		};
		const evidence = { door: (id: string) => (id === door.id ? door : undefined), heard: (_agent: string, id: string) => heardRows[id] };

		// The old stamp proves nothing by itself: with no evidence, nothing is a person's request.
		const blind = recoverUserRequests(f.registry, f.tasks, f.agent.id);
		assert.deepEqual(blind.requests, []);
		assert.ok(blind.unknown.some(row => row.source === "door-install") && !blind.unknown.some(row => row.source === "probe"));

		const preview = recoverUserRequests(f.registry, f.tasks, f.agent.id, { evidence });
		assert.deepEqual(preview.requests.map(row => [row.source, row.evidence]), [["door-install", "door"], ["quoted", "heard"]], "what a person sent, including their quote of the host's own protocol");
		assert.deepEqual(preview.unknown.map(row => row.source).sort(), ["cue", "old-audit", "old-routine", "old-web", "old-webhook"], "a stamp with no evidence is unknown, whatever the text reads like");
		assert.equal(preview.unknown.find(row => row.source === "old-audit")!.reads, "host", "what it reads like is a note for the person deciding");
		assert.equal(f.tasks.list().length, 0, "a preview writes nothing");

		const result = recoverUserRequests(f.registry, f.tasks, f.agent.id, { apply: true, evidence });
		assert.equal(result.requests.length, 2);
		assert.equal(recoverUserRequests(f.registry, f.tasks, f.agent.id, { apply: true, evidence }).requests.length, 0, "a second run restores nothing twice");
		assert.equal(f.tasks.list().length, 2, "no host prompt and no unknown became a request");
		const task = f.tasks.list().find(row => row.sourceMessageId === "door-install")!;
		assert.equal(task.description, door.text, "the words are the door's copy, whole");
		assert.deepEqual([task.requester, task.workRoot!.state.principal, task.conversation, task.workRoot!.historical!.epoch], ["chris", "chris", "main", 0]);
		assert.deepEqual([task.workRoot!.historical!.channel, task.workRoot!.historical!.chatKey, task.workRoot!.historical!.identity], ["feishu-personal", "feishu:chat-1", "ou_chris"], "the door it came through is kept, not replaced by the web");
		assert.equal(task.workRoot!.state.unresolved, true);
		assert.equal(task.progress, undefined, "the turn's tool steps are not attributed to it");
		assert.equal(f.tasks.list().find(row => row.sourceMessageId === "quoted")!.description, protocol);

		// A person vouches for one unknown entry by name. That is recorded; the others stay unknown.
		assert.throws(() => recoverUserRequests(f.registry, f.tasks, f.agent.id, { apply: true, evidence, confirm: { sources: ["old-web"], by: " " } }), /name of the person/);
		const vouched = recoverUserRequests(f.registry, f.tasks, f.agent.id, { apply: true, evidence, confirm: { sources: ["old-web", "no-such-source"], by: "chris" } });
		assert.deepEqual(vouched.requests.map(row => [row.source, row.evidence, row.confirmedBy]), [["old-web", "confirmed", "chris"]]);
		assert.deepEqual(vouched.unmatched, ["no-such-source"]);
		const confirmedTask = f.tasks.list().find(row => row.sourceMessageId === "old-web")!;
		assert.equal(confirmedTask.workRoot!.historical!.confirmedBy, "chris");
		assert.ok(confirmedTask.workRoot!.historical!.confirmedAt);
		assert.equal(confirmedTask.workRoot!.state.principal, undefined, "who asked is still not known, and is not made up");
		assert.equal(f.tasks.list().length, 3);
		assert.equal(f.inbox.pending().length, 0, "migration is not execution");
		f.reopen();
		assert.equal(f.focus.valid(f.focus.byId("door-install")!, f.agent.id), false);
		assert.equal(f.tasks.list().find(row => row.sourceMessageId === "old-web")!.workRoot!.historical!.confirmedBy, "chris", "the confirmation survives a restart");
	} finally {
		f.cleanup();
	}
});


test("legacy revocations survive migration even after the old focus file is removed",()=>{
 const f=fixture();try {
  const path=join(f.dir,"legacy-focus.json");
  writeFileSync(path,JSON.stringify({schema:1,records:[],cancellations:[{id:"revoked",owner:f.agent.id,conversation:"main",generation:1,epoch:0,by:"p",at:new Date().toISOString(),reason:"Stop",participants:[f.agent.id],resources:[]}]}));
  const focus=new WorkAttention(path,()=>0,f.tasks.workRoots);
  assert.ok(focus.cancelled("revoked"));rmSync(path);
  f.reopen();assert.ok(f.focus.cancelled("revoked"));
  assert.equal(f.focus.byId("revoked")!.status,"cancelled");
 }finally{f.cleanup();}
});

test("a cancellation committed before queue cleanup cannot block recovery of another user request",async()=>{
 const f=fixture();try{
  const bus=f.bus();bus.sendFromUser(f.agent.id,"Install the skill",fixtureAdmission({messageId:"cancelled",principalId:"p"}));
  f.focus.cancel(f.focus.byId("cancelled")!,"p","Stop before crash");
  bus.sendFromUser(f.agent.id,"Other work",fixtureAdmission({messageId:"other",principalId:"p",workRelation:"new"}));
  f.reopen();const ran:string[]=[];const recovered=f.bus(async messages=>{ran.push(messages[0]!.id);});
  assert.equal(recovered.recover(),1);await recovered.idle();
  assert.deepEqual(ran,["other"]);assert.equal(f.inbox.pending().length,0);
 }finally{f.cleanup();}
});

test("a corrupt root is set aside at load: it grants no execution authority and the others still load (INV-1822)", () => {
  const f = fixture();
  try {
    const bus = f.bus();
    bus.sendFromUser(f.agent.id, "Install the skill", fixtureAdmission({ messageId: "install", principalId: "p" }));
    bus.sendFromUser(f.agent.id, "Other work", fixtureAdmission({ messageId: "other", principalId: "p", workRelation: "new" }));
    const data = f.tasks.workRoots.load();
    const corrupt = data.records.find(row => row.id === "install")!;
    corrupt.status = "not-a-state" as never;
    const lines: string[] = [];
    const focus = new WorkAttention(undefined, () => 0, { load: () => data, save: () => {} }, line => lines.push(line));
    assert.equal(focus.byId("install"), undefined, "nothing can execute under the corrupt record");
    assert.ok(focus.byId("other"), "a sound record is unaffected");
    assert.deepEqual(focus.rejected().map(row => row.id), ["install"]);
    assert.throws(() => focus.project(corrupt), /set aside/, "a retried request cannot project it back");
    assert.match(lines.join("\n"), /install/);
  } finally {
    f.cleanup();
  }
});

test("a damaged cancellation still revokes its work (INV-1822)", () => {
  const damaged = { id: "stopped", owner: "a", conversation: "main", generation: 1, epoch: 0, sourceMessages: ["m1"] } as never;
  const focus = new WorkAttention(undefined, () => 0, { load: () => ({ records: [], cancellations: [damaged] }), save: () => {} });
  assert.ok(focus.cancelled("stopped"), "a stopped piece of work does not start again because its record was damaged");
  assert.equal(focus.cancelledMessage({ id: "m1", admissionKind: "person" as const, fromId: "user", fromName: "p", text: "again", priority: false, receivedAt: "" }), true, "nor does the message that asked for it");
  assert.equal(focus.rejected().length, 1);
});

test("two accepted people or new requests in one conversation are both executed instead of dropping the first as stale",async()=>{
 const f=fixture();try {
  const ran:{id:string;work:string;principal:string}[]=[];
  const bus=f.bus(async messages=>{ran.push({id:messages[0]!.id,work:messages[0]!.work!.id,principal:messages[0]!.principalId!});});
  bus.sendFromUser(f.agent.id,"First request",fixtureAdmission({messageId:"first",principalId:"p"}));
  bus.sendFromUser(f.agent.id,"Second request",fixtureAdmission({messageId:"second",principalId:"p2"}));
  await bus.wake(f.agent.id);await bus.idle();
  assert.deepEqual(ran,[{id:"first",work:"first",principal:"p"},{id:"second",work:"second",principal:"p2"}]);
  assert.equal(f.tasks.list().length,2);
 }finally{f.cleanup();}
});

test("explicit continuation cannot acknowledge a request under another person's execution authority",()=>{
 const f=fixture();try {
  const bus=f.bus();bus.sendFromUser(f.agent.id,"First request",fixtureAdmission({messageId:"first",principalId:"p"}));
  const task=f.tasks.list()[0]!;
  assert.throws(()=>bus.sendFromUser(f.agent.id,"My follow-up",fixtureAdmission({messageId:"foreign",principalId:"other",taskBinding:{taskId:task.id,role:"executor"}})),/another principal/);
  assert.equal(f.inbox.pending().length,1);
 }finally{f.cleanup();}
});

test("a plan the host left waiting with no request behind it is released at load; a person's waiting plan is not", () => {
	const dir = tempDir("work-stranded-");
	try {
		const path = join(dir, "tasks.jsonl");
		const before = new TaskStore(path);
		const root = (id: string, conversation: string, messages: string[]) => ({
			state: { id, owner: "mia", conversation, generation: 1, epoch: 0, status: "waiting" as const, wait: "plan" as const, reason: "unfinished plan", messages, peers: [], awaiting: [] },
		});
		// As the record stood in the field: the host's own card, doing, its work waiting on a plan, no message in it.
		const stranded = before.create({ title: "Host work: 39b1a312", requester: "host", assigneeId: "mia", conversation: "main", origin: { kind: "internal", workId: "39b1a312" }, durable: true, workRoot: root("39b1a312", "main", []) })!;
		const persons = before.create({ title: "Plan the offsite", requester: "p", assigneeId: "mia", conversation: "chat-1", durable: true, workRoot: root("person-work", "chat-1", ["m1"]) })!;

		const after = new TaskStore(path);
		const focus = new WorkAttention(undefined, () => 0, after.workRoots);
		assert.notEqual(focus.get("mia", "main")?.status, "waiting", "nothing holds the conversation the host's own plan was stranded in");
		assert.equal(after.get(stranded.id)?.status, "done", "and its card is closed, saying why");
		assert.match(after.get(stranded.id)?.history.at(-1)?.note ?? "", /no request was behind this plan/);
		assert.equal(focus.get("mia", "chat-1")?.status, "waiting", "a person's unfinished plan still waits for them");
		assert.equal(after.get(persons.id)?.status === "done", false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("handed-back work needs an explicit continuation, including after a restart", async () => {
  for (const relation of [undefined, "continue", "new"] as const) {
    const f = fixture();
    try {
      const first = f.bus();
      first.sendFromUser(f.agent.id, "First", fixtureAdmission({messageId:"first",principalId:"p"}));
      await first.wake(f.agent.id); await first.idle();
      const current = f.focus.get(f.agent.id,"main")!;
      f.focus.settle(current,"waiting","no registered continuation","handoff");
      f.reopen();
      const second = f.bus();
      second.sendFromUser(f.agent.id, "Same sentence", fixtureAdmission({messageId:"second",principalId:"p",workRelation:relation}));
      await second.wake(f.agent.id); await second.idle();
      const active = f.focus.get(f.agent.id,"main")!;
      assert.equal(active.id,relation === "continue" ? "first":"second");
      if (relation !== "continue") {
        assert.equal(f.focus.valid(current,f.agent.id),false);
        assert.equal(f.focus.byId("first")?.wait,"handoff");
      }
    } finally {f.cleanup();}
  }
});

test("new admissions require a live issuer and do not turn unowned text into human work", () => {
  const f = fixture(), bus = f.bus(), agent = f.agent.id;
  function compileOnly() {
    // @ts-expect-error Admission always names its authority.
    bus.sendFromUser(agent, "missing");
    // @ts-expect-error A plain string is not a verified principal.
    bus.admitFromUser(agent, "forged", {execution:{kind:"root",source:"person",subject:"p"}});
    // @ts-expect-error A child needs its execution reference.
    bus.sendFromUser(agent, "unbound", {execution:{kind:"derived",source:"child"}});
  }
  void compileOnly;
  const real = fixtureAdmission({principalId:"p"});
  for (const invalid of [undefined, {}, JSON.parse(JSON.stringify(real)), {...real,principalId:"other"},
    {...real, origin:"host:test"}, {execution:{kind:"derived",source:"routine",id:"other"},routineRunId:"r"}]) {
    assert.throws(() => bus.sendFromUser(agent, "same bytes", invalid), /requires a verified principal/);
  }
  assert.equal(f.inbox.pending().length, 0);
  bus.sendFromUser(agent, "same bytes", {execution:{kind:"host",source:"notice"}});
  const notice = bus.drain(agent, "main")[0]!;
  assert.equal(notice.admissionKind, "host");
  assert.deepEqual(notice.toolScope, []);
  assert.equal(notice.work, undefined);
  bus.sendFromUser(agent, "same bytes", real);
  const admitted = bus.drain(agent, "main")[0]!;
  assert.equal(admitted.admissionKind, "person");
  assert.ok(admitted.work);
});

for (const status of ["done", "dropped"] as const) test("stale focus after " + status + " cannot capture fresh input or revive a task", () => {
	const f = fixture();
	try {
		const admission = f.tasks.workRoots.admission(f.focus);
		const first = admission.prepare(f.agent.id, human("first"));
		assert.ok("message" in first);
		const task = first.message.taskBinding!.taskId;
		f.tasks.update(task, { status }, status === "dropped" ? "p" : f.agent.id);
		assert.equal(f.tasks.get(task)?.status, status);
		const continued = admission.prepare(f.agent.id, { ...human("explicit"), workRelation: "continue" });
		assert.ok("how" in continued && continued.how === "not_started");
		const next = admission.prepare(f.agent.id, human("fresh"));
		assert.ok("message" in next);
		assert.equal(next.message.work?.id, "fresh");
		assert.notEqual(next.message.taskBinding?.taskId, task);
		assert.equal(f.tasks.get(task)?.status, status);
	} finally { f.cleanup(); }
});
