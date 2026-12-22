/**
 * A member signed in on the web (`web:ada`) is one person on the roster (`ada`): their own key, saved in the Security
 * center as `principal:ada`, is theirs in their own turn (INV-3375). A key saved under a sign-in is matched by nobody through
 * that sign-in: it may have been re-bound to another person since (INV-3378).
 * Invented ids and fake values only.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import { fixturePrompt } from "../testing/admission.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { Orchestrator } from "./orchestrator.ts";
import { resolveProvider } from "./provider.ts";
import { fakeModel } from "./testing/fake-model.ts";
import { dispatchTool } from "./tools.ts";
import { Principals } from "./principals.ts";
import { childAdmission, childScope } from "./child-scope.ts";
import { followScope, resultScope } from "./derived-execution.ts";
import { TurnLedger } from "./resume.ts";
import { mandateMayDrive, recordIsFor, personMayDrive, personOf, resumeRefusal, turnCaller, vaultPrincipal } from "./turn-principal.ts";
import { Vault } from "./vault.ts";
import { apiKeyId } from "./vault-names.ts";

useTempDirCleanup();

const roster = (id: string) => ({ "web:ada": "ada", "web:bob": "bob", ada: "ada", bob: "bob" })[id];

/** A key saved the way the Security center saves a member's own: at the member's address, granted to them. */
function saveOwn(vault: Vault, holder: string, name: string, value: string, sandbox = false) {
  vault.setSecret({ id: apiKeyId(vault.list(), name, `principal:${holder}`)!, value, grants: [{ holder: `principal:${holder}`, ...(sandbox ? { sandbox: true as const } : {}) }] });
}

test("a turn's caller carries the roster's id when the sign-in is another one, and the Vault reads by it alone", () => {
  // The caller carries the person its message's door found; nothing is looked up when the turn starts (INV-3420).
  assert.deepEqual(turnCaller("web:ada", undefined, "ada"), { userId: "web:ada", orgReader: undefined, personId: "ada" });
  assert.deepEqual(turnCaller("ada", undefined, "ada"), { userId: "ada", orgReader: undefined, personId: "ada" }, "a name that is the roster id still says a person was found");
  assert.deepEqual(turnCaller("web:nobody", undefined), { userId: "web:nobody", orgReader: undefined }, "no door found a person: the name it came under is its key");
  assert.equal(personOf({ userId: "web:ada", personId: "ada" }), "ada");
  assert.deepEqual(vaultPrincipal({ userId: "web:ada", personId: "ada" }), { principalId: "ada" });
  assert.deepEqual(vaultPrincipal({ userId: "ada" }), { principalId: "ada" });
  assert.deepEqual(vaultPrincipal(undefined), {}, "nobody drives a schedule");
});

test("a web-signed-in member's own key reaches their sandbox command; one saved under a sign-in does not, nor another member's", async () => {
  const dir = tempDir("agentbox-turn-principal-");
  const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
  saveOwn(vault, "ada", "ACME_API_KEY", "FAKE-ADA-0123456789", true);
  saveOwn(vault, "web:ada", "OLD_API_KEY", "FAKE-OLD-0123456789", true);
  saveOwn(vault, "bob", "BOB_API_KEY", "FAKE-BOB-0123456789", true);
  const sent: Record<string, string>[] = [];
  const box = { exec: async (_command: string, options: { env?: Record<string, string> }) => {
    sent.push(options.env ?? {});
    return { stdout: "ok\n", stderr: "", exit_code: 0, timed_out: false, timeout_ms: 120_000 };
  } };
  const context = (userId: string) => ({
    agent: { id: "agent-1", profile: { name: "Helper" } }, registry: { boxOf: () => ({ id: "b1", name: "box" }) }, bus: { reportProbe: () => {} },
    box, vault, caller: turnCaller(userId, undefined, roster(userId)),
  }) as unknown as Parameters<typeof dispatchTool>[2];

  const own = await dispatchTool("bash", { command: "acme sync", secrets: ["ACME_API_KEY", "OLD_API_KEY"] }, context("web:ada"));
  // Nothing proves whose a key saved under `web:ada` is: whoever holds that sign-in now does not get it (INV-3378).
  assert.match(own.text, /OLD_API_KEY: not granted to you/);
  assert.equal(sent.length, 0, "nothing ran with a key nobody can prove is theirs");
  const mine = await dispatchTool("bash", { command: "acme sync", secrets: ["ACME_API_KEY"] }, context("web:ada"));
  assert.ok(!mine.isError, mine.text);
  assert.deepEqual(sent[0], { ACME_API_KEY: "FAKE-ADA-0123456789" });
  const other = await dispatchTool("bash", { command: "acme sync", secrets: ["BOB_API_KEY"] }, context("web:ada"));
  assert.match(other.text, /BOB_API_KEY: not granted to you/);
  assert.equal(sent.length, 1, "nothing ran with another member's key");
});

test("in a whole turn a web-signed-in member's saved key counts as theirs: AskSecret does not ask them for it again", async () => {
  const dir = tempDir("agentbox-turn-principal-");
  const saved = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const ada = registry.create({ name: "Helper" });
    const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
    saveOwn(vault, "ada", "ACME_API_KEY", "FAKE-ADA-0123456789", true);
    // A sandbox that answers every call; nothing in this turn runs a command.
    const box = new Proxy({ health: async () => ({ ok: true, resolution: undefined }), ensureDisplay: async () => ({ display: 1 }) },
      { get: (target, key) => (key in target ? target[key as keyof typeof target] : async () => ({})) }) as unknown as BoxClient;
    const asked: unknown[] = [];
    let result = "";
    const usage = { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const client = fakeModel(({ index, params }) => {
      if (index === 0) {
        return { id: "m1", type: "message", role: "assistant", model: "fake", stop_reason: "tool_use", stop_sequence: null, usage,
          content: [{ type: "tool_use", id: "t1", name: "AskSecret", input: { items: [{ id: "ACME_API_KEY", description: "The service key" }] } }] } as unknown as Anthropic.Message;
      }
      const last = params.messages.at(-1)?.content;
      result = JSON.stringify(last);
      return { id: "m2", type: "message", role: "assistant", model: "fake", stop_reason: "end_turn", stop_sequence: null, usage,
        content: [{ type: "text", text: "done", citations: null }] } as unknown as Anthropic.Message;
    });
    const orchestrator = new Orchestrator({
      registry, provider: { ...resolveProvider("anthropic"), label: "Fake", model: "fake" }, client, useBox: true, boxClient: box, inbox: null, turns: null, vault, askSecret: request => { asked.push(request); return "in the app"; }, signedInAs: id => roster(id) ?? id,
    });
    assert.equal((await orchestrator.connectBox()).connected, true);
    await orchestrator.prompt(ada.id, "Sync the service.", { userId: "web:ada" }, fixturePrompt({ userId: "web:ada" }, {}));
    assert.match(result, /ACME_API_KEY: already saved for you/, result);
    assert.deepEqual(asked, [], "no card asked them for a key they have");
  } finally {
    if (saved === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = saved;
  }
});

test("a sign-in re-bound to another person does not carry the grants and own keys saved under it to them, nor keep them for the first one (INV-3378)", () => {
  const dir = tempDir("agentbox-turn-principal-");
  const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
  // Saved under the sign-in `web:ada` while Ada held it: a grant to it, and a key at its address.
  vault.setSecret({ id: "ACME_API_KEY", value: "FAKE-OLD-0123456789", grants: [{ holder: "principal:web:ada", sandbox: true }] });
  saveOwn(vault, "web:ada", "OLD_API_KEY", "FAKE-OWN-0123456789", true);
  const ownAddress = apiKeyId(vault.list(), "OLD_API_KEY", "principal:web:ada")!;
  // The sign-in now belongs to Bo; Ada keeps her chat door.
  const rebound = (id: string) => ({ "web:ada": "bo", "feishu:ou_ada": "ada", ada: "ada", bo: "bo" })[id];
  for (const signIn of ["web:ada", "feishu:ou_ada"]) {
    const caller = { agentId: "agent-1", ...vaultPrincipal(turnCaller(signIn, undefined, rebound(signIn))) };
    assert.equal(vault.covers("ACME_API_KEY", caller, new Date(), "sandbox"), false, `${signIn}: a grant to the sign-in is nobody's provable grant`);
    assert.equal(vault.covers(ownAddress, caller, new Date(), "sandbox"), false, `${signIn}: a key at the sign-in's address is nobody's provable key`);
    assert.equal(vault.commandId("OLD_API_KEY", caller.principalId), "OLD_API_KEY", `${signIn}: the name does not find the sign-in's key`);
  }
});

test("who may command an agent now is asked of the roster id itself: a leaver kept as a viewer may not, and a sign-in somebody else holds answers for nobody (INV-3378)", () => {
  const principals = new Principals(join(tempDir("person-may-drive-"), "principals.json"));
  const everyone = { members: "everyone" } as never, onlyBo = { members: ["bo"] } as never;
  const admin = { id: "admin", name: "Admin", role: "admin" as const, identities: ["web:admin"], anchors: [] }, bo = { id: "bo", name: "Bo", role: "driver" as const, identities: ["web:bo"], anchors: [] };
  // Ada joined by invite, so her roster id is her first sign-in.
  principals.save([admin, bo, { id: "web:ada", name: "Ada", role: "driver", identities: ["web:ada"], anchors: [] }]);
  assert.equal(personMayDrive(principals, "web:ada", everyone), true);
  assert.equal(personMayDrive(principals, "web:ada", onlyBo), false, "a driver, but no longer let into that box");
  // The directory no longer lists her: she stays on the roster, a viewer with no sign-in.
  principals.save([admin, bo, { id: "web:ada", name: "Ada", role: "viewer", identities: [], anchors: [] }]);
  assert.equal(personMayDrive(principals, "web:ada", everyone), false);
  // Removed, and her sign-in is Bo's: his role is not the answer for her.
  principals.save([admin, { ...bo, identities: ["web:bo", "web:ada"] }]);
  assert.equal(personMayDrive(principals, "web:ada", everyone), undefined);
});

test("an open turn's record names a roster person only when a person asked: a contact's or a peer's carries none (INV-3378)", async () => {
  const dir = tempDir("person-stamp-"), saved = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  try {
    const registry = new AgentRegistry(join(dir, "agents")), helper = registry.create({ name: "Helper" });
    const begun: { principalId?: string | undefined; personId?: string | undefined }[] = [];
    const turns = new TurnLedger(join(dir, "turns.jsonl")), begin = turns.begin.bind(turns);
    turns.begin = options => { begun.push({ principalId: options.principalId, personId: options.personId }); return begin(options); };
    const message = { id: "m", type: "message", role: "assistant", model: "fake", stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, content: [{ type: "text", text: "ok", citations: null }] } as unknown as Anthropic.Message;
    const host = new Orchestrator({ registry, provider: { ...resolveProvider("anthropic"), label: "Fake", model: "fake" }, client: fakeModel(() => message, { create: () => message }), inbox: null, turns, signedInAs: id => roster(id) ?? id });
    await host.prompt(helper.id, "hello", { userId: "web:ada" }, fixturePrompt({ userId: "web:ada" }, {}));
    await host.prompt(helper.id, "hello", { userId: "ada" }, fixturePrompt({ userId: "ada" }, {}));
    await host.prompt(helper.id, "hello", { userId: "feishu:guest" }, { execution: { kind: "root", source: "integration", subject: "feishu:guest" } });
    assert.deepEqual(begun, [{ principalId: "web:ada", personId: "ada" }, { principalId: "ada", personId: "ada" }, { principalId: "feishu:guest", personId: undefined }]);
  } finally {
    if (saved === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = saved;
  }
});

test("a fork, work handed on and its result keep the parent turn's person, also when the roster id is the sign-in: re-bound since, their resume is refused, never Bo's (INV-3378)", () => {
  const person = (of: { principalId?: string | undefined; personId?: string | undefined }) => [of.principalId, of.personId];
  for (const id of ["ada", "web:ada", undefined]) { // her own roster id; the one a person who joined by invite has; a contact, who has none
    const caller = turnCaller("web:ada", undefined, id);
    const context = { agent: { id: "helper" }, caller, executionCheck: { lineage: { id: "l", participants: [] } } } as never;
    const handed = followScope(context), result = resultScope(handed, "helper", "main");
    const inherited: Record<string, { principalId?: string | undefined; personId?: string | undefined }> = { fork: childAdmission(childScope(context), "fork"), handed: handed!, result, "result's scope": result.childScope! };
    for (const [name, of] of Object.entries(inherited)) {
      assert.deepEqual(person(of), ["web:ada", id], `${name}, roster id ${id}`);
      // The roster has nobody by her id now, and `web:ada` signs Bo in.
      const refused = resumeRefusal({ principalId: "web:ada", ...(id !== undefined ? { personId: of.personId! } : {}), resumeOf: { id: "t" } }, () => undefined);
      assert.equal(refused !== undefined, id !== undefined, `${name}, roster id ${id}: ${refused}`);
    }
  }
});

test("a personal installation's page signed in as nobody is its owner; an organisation's is whatever the roster says (INV-3415)", () => {
  // `known`: roster ids and their roles. A mandate names a roster id; a sign-in of any spelling is not looked up (INV-3420).
  const roster = (mode: "single-machine" | "organisation", known: Record<string, "viewer" | "driver"> = {}, signIns: readonly string[] = []) => ({
    installation: () => ({ mode }) as ReturnType<Principals["installation"]>, byId: (id: string) => (id in known ? { id, name: id, role: known[id]!, identities: [] } : undefined),
    isKnown: (id: string) => signIns.includes(id),
  });
  assert.equal(mandateMayDrive(roster("single-machine"), "web"), true);
  assert.equal(mandateMayDrive(roster("organisation"), "web"), false);
  assert.equal(mandateMayDrive(roster("single-machine"), "feishu:stranger"), false, "a stranger in a chat gains nothing");
  assert.equal(mandateMayDrive(roster("single-machine", {}, ["web"]), "web"), false, "a roster that names it is believed");
  assert.equal(mandateMayDrive(roster("organisation", { ada: "driver" }, ["web:ada"]), "ada"), true);
  assert.equal(mandateMayDrive(roster("organisation", { ada: "driver" }, ["web:ada"]), "web:ada"), false, "her sign-in is not her: a mandate that names one is nobody's provable authority");
});

test("a record is its person's by the roster id it kept; a sign-in is never how it is matched (INV-3422)", () => {
  const people = [{ id: "p-ada", aliases: ["p-ada-before"] }, { id: "p-bo" }];
  const roster = (mode: "single-machine" | "organisation") => ({
    installation: () => ({ mode }) as ReturnType<Principals["installation"]>, list: () => people as unknown as ReturnType<Principals["list"]>,
    byId: (id: string) => people.find(person => person.id === id || person.aliases?.includes(id)) as ReturnType<Principals["byId"]>,
  });
  const org = roster("organisation");
  assert.equal(recordIsFor(org, "p-ada", "p-ada"), true);
  assert.equal(recordIsFor(org, "p-ada-before", "p-ada"), true, "a record written before a merge is still hers");
  assert.equal(recordIsFor(org, "p-ada", "p-bo"), false, "a colleague in the same sandbox is not her");
  assert.equal(recordIsFor(org, "web:ada", "p-bo"), false, "a record that kept a sign-in is not whoever holds that sign-in today");
  assert.equal(recordIsFor(org, "web:ada", "p-ada"), false, "nor provably the one who held it then");
  assert.equal(recordIsFor(org, "p-ada", "web"), false, "nor is the page signed in as nobody: managing an installation is not deciding for its people");
  assert.equal(recordIsFor(roster("single-machine"), "chat:me", "web"), true, "one person's machine: the page and the chat are both them");
});
  const org = roster("organisation");
  assert.equal(samePerson(org, "p-ada", "p-ada"), true);
  assert.equal(samePerson(org, "p-ada", "chat:ada"), true, "her sign-in is her");
  assert.equal(samePerson(org, "p-ada", "p-bo"), false, "a colleague in the same sandbox is not");
  assert.equal(samePerson(org, "p-ada", "web"), false, "nor is the page signed in as nobody: managing an installation is not deciding for its people");
  assert.equal(samePerson(org, "chat:gone", "chat:other"), false, "two ids the roster does not know are nobody's but their own");
  assert.equal(samePerson(roster("single-machine"), "chat:me", "web"), true, "one person's machine: the page and the chat are both them");
});
