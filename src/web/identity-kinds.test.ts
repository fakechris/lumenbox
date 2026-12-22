/**
 * Three questions about a person, and the one fact each is answered from (INV-3418, INV-3420):
 *   - who is signed in now: the roster's current binding of a sign-in (`signedIn`, `resolve`), asked by a door;
 *   - whose a record is: the roster id written on it when it was made (`byId`, `recordPerson`);
 *   - whether that person may do it now: their role as it stands.
 * Each case below is one where a lookup that took either kind of name gave somebody another person's standing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Principals } from "../host/principals.ts";
import { redeemInvite } from "../host/invite-redeem.ts";
import { admissionFields } from "../host/prompt-options.ts";
import { askedBy, mandateMayDrive, personOf, recordIsFor, recordPerson, turnCaller, vaultPrincipal } from "../host/turn-principal.ts";
import { taskActor } from "./goal-resume.ts";
import { TaskStore } from "../host/tasks.ts";
import { WorkAttention } from "../agents/work-attention.ts";
import { waitOwner } from "./member-waits.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const link = (identity: string) => ({ identity, incarnation: 1 });
function rosterOf(people: { id: string; name: string; role: string; identities: string[] }[]): Principals {
  const path = join(tempDir("identity-kinds-"), "principals.json");
  writeFileSync(path, JSON.stringify({ installation: { mode: "organisation" }, principals: people.map(person => ({ ...person, identities: person.identities.map(link) })) }));
  return new Principals(path, { warn: () => {} });
}

/** A request as its door admits it: the name it came under, and the person the roster holds that sign-in for now. */
function requestFrom(tasks: TaskStore, focus: WorkAttention, principals: Principals, signIn: string, id: string, text: string) {
  const admitted = admissionFields({ execution: { kind: "root", source: "person", subject: signIn } } as never, signIn, principals.resolve(signIn).id);
  const prepared = tasks.workRoots.prepare("agent-1", { id, fromId: "user", fromName: "user", text, priority: false, receivedAt: new Date().toISOString(), conversation: "main", ...admitted } as never, focus) as
    { message: { taskBinding?: { taskId: string }; principalId?: string; personId?: string } };
  return { task: tasks.get(prepared.message.taskBinding!.taskId)!, message: prepared.message };
}

test("a member whose id was once her sign-in, and the newcomer who signs in under it now, are never taken for each other", () => {
  // Ada joined under an earlier build, which gave her the chat account's name as her id. The account was since taken off her.
  const principals = rosterOf([
    { id: "chat:u1", name: "Ada", role: "driver", identities: ["web:ada"] },
    { id: "p-cy", name: "Cy", role: "admin", identities: ["web:cy"] },
  ]);
  // While nobody holds the account, whoever writes from it is a stranger, and not under Ada's id.
  const stranger = principals.resolve("chat:u1");
  assert.deepEqual([principals.signedIn("chat:u1"), stranger.role, stranger.id === "chat:u1", principals.byId(stranger.id)], [undefined, "viewer", false, undefined]);
  assert.notEqual(vaultPrincipal(turnCaller("chat:u1", undefined, stranger.id)).principalId, "chat:u1", "a turn from that account reads no key of hers");

  const joined = redeemInvite(principals, { role: "viewer", expiresAt: Date.now() + 60_000 } as never, "chat:u1", "Bo");
  assert.ok(joined.kind === "joined");
  const bo = joined.person.id;
  // Who is signed in under it now: Bo. Whose a record written "chat:u1" is: Ada's. Two questions, two answers.
  assert.deepEqual([principals.signedIn("chat:u1")?.name, principals.resolve("chat:u1").id, principals.byId("chat:u1")?.name], ["Bo", bo, "Ada"]);

  const tasks = new TaskStore(null), focus = new WorkAttention();
  const { task, message } = requestFrom(tasks, focus, principals, "chat:u1", "m1", "Tidy the notes");
  assert.deepEqual([message.principalId, message.personId], ["chat:u1", bo], "the door found Bo, once");
  assert.deepEqual([task.requester, task.mandate?.by, task.workRoot?.state.principal], [bo, bo, bo], "his request is recorded under his roster id, not under the name it came by");
  const turn = turnCaller(message.principalId!, undefined, message.personId);
  assert.deepEqual([personOf(turn), vaultPrincipal(turn).principalId, askedBy(turn)], [bo, bo, { principalId: "chat:u1", personId: bo }], "his turn is his: its keys, and whatever it asks a person for");
  assert.equal(waitOwner({ agentId: "agent-1", ...askedBy(turn) }, { person: id => recordPerson(principals, id), workPrincipal: () => undefined, taskPrincipal: () => undefined }), bo);
  // Judged by his own role, not hers.
  assert.deepEqual([mandateMayDrive(principals, task.requester), mandateMayDrive(principals, "chat:u1")], [false, true]);
});

test("work a person asked for stays theirs when a sign-in of theirs is revoked or handed to somebody else", () => {
  const principals = rosterOf([
    { id: "p-ada", name: "Ada", role: "driver", identities: ["chat:ada", "web:ada"] },
    { id: "p-bo", name: "Bo", role: "driver", identities: ["chat:bo"] },
    { id: "p-cy", name: "Cy", role: "admin", identities: ["web:cy"] },
  ]);
  const world = () => ({ mayDrive: (id: string) => mandateMayDrive(principals, id) });
  const tasks = new TaskStore(null), focus = new WorkAttention();
  const { task } = requestFrom(tasks, focus, principals, "web:ada", "m1", "Write the quarterly summary");
  assert.deepEqual([task.requester, task.mandate?.by, task.workRoot?.state.principal], ["p-ada", "p-ada", "p-ada"]);

  // An Admin revokes her browser sign-in. She is still a driver from the chat, and the work is still hers to go on with.
  principals.save(principals.list().map(person => (person.id === "p-ada" ? { ...person, identities: ["chat:ada"] } : person)));
  assert.equal(tasks.revalidate(task.id, task.requester, world()).status, "ok");
  assert.equal(recordPerson(principals, task.requester), "p-ada", "a continuation runs for her");

  // The same sign-in is linked to Bo. Nothing of hers follows it.
  principals.save(principals.list().map(person => (person.id === "p-bo" ? { ...person, identities: ["chat:bo", "web:ada"] } : person)));
  assert.equal(principals.signedIn("web:ada")?.name, "Bo");
  assert.equal(recordPerson(principals, task.requester), "p-ada", "her work still goes on for her, with her keys");
  assert.equal(tasks.revalidate(task.id, principals.resolve("web:ada").id, world()).status, "ok", "the mandate is checked against her standing");
  assert.equal(tasks.get(task.id)?.mandate?.by, "p-ada", "and nobody else's word becomes its authority");
  // Bo writes from the page under that sign-in: a request of his own, not a continuation of hers.
  const his = requestFrom(tasks, focus, principals, "web:ada", "m2", "Draft the agenda");
  assert.deepEqual([his.task.id === task.id, his.task.requester], [false, "p-bo"]);

  // She loses the driver role: that is about her, and it is what stops her work.
  principals.save(principals.list().map(person => (person.id === "p-ada" ? { ...person, role: "viewer" as const } : person)));
  assert.deepEqual(tasks.revalidate(task.id, task.requester, world()), { status: "stale", reasons: ["requester-cannot-drive"] });
});

test("a record that names a sign-in, from before records named the person, is nobody's: it is not read through today's roster", () => {
  const principals = rosterOf([
    { id: "p-ada", name: "Ada", role: "driver", identities: ["web:ada"] },
    { id: "p-bo", name: "Bo", role: "driver", identities: ["web:old"] },
  ]);
  // "web:old" was Ada's when the record was written; Bo holds it today. The record cannot say whose it was.
  assert.equal(principals.signedIn("web:old")?.name, "Bo");
  assert.equal(recordPerson(principals, "web:old"), undefined);
  assert.equal(mandateMayDrive(principals, "web:old"), false, "it commands nothing by itself");
  const world = { person: (id: string) => recordPerson(principals, id), workPrincipal: () => "web:old", taskPrincipal: () => undefined };
  assert.equal(waitOwner({ agentId: "agent-1", principalId: "web:old" }, { ...world, workPrincipal: () => undefined }), undefined, "a wait that kept only the name it was asked under");
  assert.equal(waitOwner({ agentId: "agent-1", work: { id: "w1" } as never }, world), undefined, "nor one read off work that kept only a name");
  // With no roster at all, an installation's ids are its own names.
  assert.equal(recordPerson(rosterOf([]), "gateway-user"), "gateway-user");
});

test("a request that waits on one person is answered by that person; a sign-in of theirs handed to somebody else answers nothing (INV-3422)", () => {
  const principals = rosterOf([
    { id: "p-ada", name: "Ada", role: "driver", identities: ["web:ada"] },
    { id: "p-bo", name: "Bo", role: "driver", identities: ["web:bo"] },
  ]);
  const board = new TaskStore(null), focus = new WorkAttention();
  board.agents = { has: (id: string) => id === "agent-1" } as never;
  board.sameActor = (kept, by) => recordIsFor(principals, kept, by);
  /** The page's writer for a session, as the server names them. */
  const writer = (signIn: string, id: string) => taskActor(board.get(id), principals.resolve(signIn).id, principals.resolve(signIn).role, principals, board.agents!);
  const { task } = requestFrom(board, focus, principals, "web:ada", "m1", "Sign the form");
  board.update(task.id, { status: "blocked", note: "Which one?", options: ["A", "B"] }, "agent-1");
  assert.equal(board.get(task.id)?.wait?.on, "p-ada", "it waits on her, by roster id");
  // Her browser sign-in is taken off her and given to Bo.
  principals.save(principals.list().map(person => (person.id === "p-ada" ? { ...person, identities: ["web:ada-2"] } : person.id === "p-bo" ? { ...person, identities: ["web:bo", "web:ada"] } : person)));
  assert.equal(writer("web:ada", task.id), "p-bo", "the session under her old sign-in is his");
  board.update(task.id, { note: "I think A." }, writer("web:ada", task.id));
  assert.equal(board.get(task.id)?.wait?.answer, undefined, "what he writes is a remark, not her answer");
  assert.ok(board.update(task.id, { snoozeUntil: new Date(Date.now() + 3_600_000).toISOString() }, writer("web:ada", task.id))?.coerced, "nor may he put it off");
  board.update(task.id, { note: "B." }, writer("web:ada-2", task.id));
  assert.deepEqual([board.get(task.id)?.wait?.answer?.what, board.get(task.id)?.wait?.answer?.by], ["answered", "p-ada"], "she answers it from her new sign-in");
});
