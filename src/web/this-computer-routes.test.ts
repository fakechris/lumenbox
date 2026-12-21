/**
 * This computer over HTTP (INV-2393): the page reads; only the desktop app — holding the shell token it handed this
 * server on a pipe — connects a folder, changes a mode, disconnects or flips the switch, so no typed path from a page,
 * an agent, the client API or a chat becomes a grant. The app's daemon reports register it the way `host up` does, and
 * a report that stops coming reads as "not online" with when it last was.
 */
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { BoxEntry } from "../box/boxes.ts";
import type { AdminAct } from "../host/admin-ledger.ts";
import { BundleStore } from "../host/bundles.ts";
import { DEFAULT_HOSTS } from "../host/local-egress.ts";
import { PolicyGate } from "../host/policy.ts";
import { ThisComputer } from "../host/this-computer.ts";
import { answerFolderRequest } from "./approval-answer.ts";
import { serverThisComputer, shellTokenFrom, thisComputerRoute, ThisComputerPresence, type ThisComputerDeps } from "./this-computer-routes.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const SHELL = "s".repeat(64);

function server(mode: "single-machine" | "organisation" = "single-machine") {
  const root = realpathSync(tempDir("this-computer-routes-"));
  const project = join(root, "Projects", "projectA");
  mkdirSync(project, { recursive: true });
  let clock = Date.parse("2026-11-30T10:00:00Z");
  const presence = new ThisComputerPresence(new ThisComputer(join(root, ".agentbox")), () => clock);
  const boxes = new Map<string, BoxEntry>();
  const lines: string[] = [];
  const acts: AdminAct[] = [];
  const policy = new PolicyGate({ path: join(root, "policy.jsonl"), limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [] } });
  const bundles = new BundleStore(join(root, "bundles.json"));
  const told: { agentId: string; text: string }[] = [];
  const ask = async (route: string, input: { shell?: string; body?: Record<string, unknown>; admin?: boolean } = {}) => {
    const deps: ThisComputerDeps = {
      presence, shellToken: SHELL, header: name => (name === "x-lumenbox-shell" ? input.shell : undefined), readJson: async () => input.body ?? {},
      agents: () => [{ id: "ada", name: "Ada" }, { id: "bob", name: "Bob" }], by: () => "Chris", record: act => acts.push(act), refusedAdmin: () => input.admin === false, installationMode: () => mode,
      policy, bundles, answerFolder: input => answerFolderRequest({ policy, parked: () => false, deliverSystem: (agentId, text) => { told.push({ agentId, text }); } }, input), relay: async () => ({ relay: "127.0.0.1:4100", token: "t".repeat(48) }),
      bundle: join(root, "boxd.cjs"), isDirectory: path => { try { return statSync(path).isDirectory(); } catch { return false; } }, exists: () => true, log: line => lines.push(line), home: root,
      boxes: {
        byName: name => boxes.get(name),
        attach: async entry => { boxes.set(entry.name, entry); return { connected: true, detail: "connected" }; },
        update: async (name, changes) => { boxes.set(name, { ...boxes.get(name)!, endpoint: changes.endpoint }); return { connected: true, detail: "reconnected" }; },
        connected: name => boxes.has(name),
      },
    };
    return thisComputerRoute(route, deps);
  };
  return { root, project, presence, boxes, lines, acts, ask, policy, bundles, told, later: (ms: number) => { clock += ms; }, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("a path becomes a grant only from the app: without the shell token every change is refused, whoever asks", async () => {
  const at = server();
  try {
    for (const shell of [undefined, "", "a-page-guess", SHELL.slice(1)]) {
      const reply = await at.ask("POST /api/this-computer/connect", { ...(shell !== undefined ? { shell } : {}), body: { agentId: "ada", path: at.project } });
      assert.equal(reply?.status, 403);
      assert.equal((reply!.body as { code: string }).code, "this-computer-app-only");
    }
    for (const route of ["POST /api/this-computer/mode", "POST /api/this-computer/disconnect", "POST /api/this-computer/enabled", "GET /api/this-computer/daemon", "POST /api/this-computer/daemon"]) {
      assert.equal((await at.ask(route, { body: { enabled: true } }))?.status, 403, route);
    }
    assert.deepEqual(at.presence.store.read(), { enabled: false, grants: [] }, "nothing changed");
    const connected = await at.ask("POST /api/this-computer/connect", { shell: SHELL, body: { agentId: "ada", path: at.project } });
    assert.equal(connected?.status, 200);
    const view = connected?.body as { grants: { agentName: string; mode: string; display: string; name: string; connectedBy: string }[] };
    assert.deepEqual(view.grants.map(grant => [grant.agentName, grant.name, grant.display, grant.mode, grant.connectedBy]), [["Ada", "projectA", "~/Projects/projectA", "ro", "Chris"]]);
    assert.deepEqual(at.acts, [{ act: "this-computer.connect", subject: "projectA", to: "ada", after: "ro" }], "recorded first, by the folder's name: the path stays off the audit");
    assert.equal((await at.ask("POST /api/this-computer/connect", { shell: SHELL, body: { agentId: "ada", path: at.root } }))?.status, 400, "a folder holding LumenBox's own data is refused");
    assert.equal((await at.ask("POST /api/this-computer/connect", { shell: SHELL, body: { agentId: "nobody", path: at.project } }))?.status, 404);
  } finally {
    at.done();
  }
});

test("the page reads the list, the switch and whether this computer is online; an Admin only; an organisation's server has none of it", async () => {
  const at = server();
  try {
    assert.equal((await at.ask("GET /api/this-computer", { admin: false }))?.status, 0, "a member is refused (the refusal is sent by the server)");
    const view = (await at.ask("GET /api/this-computer"))?.body as Record<string, unknown>;
    assert.equal(view.enabled, false);
    assert.equal(view.online, false);
    assert.equal(view.lastOnlineAt, null);
    assert.ok((view.secretPatterns as string[]).includes(".env"), "the credential files are named for the page");
    const org = server("organisation");
    try {
      const reply = await org.ask("GET /api/this-computer");
      assert.equal(reply?.status, 404);
      assert.equal((reply!.body as { code: string }).code, "this-computer-organisation");
      assert.equal((await org.ask("POST /api/this-computer/connect", { shell: SHELL, body: { agentId: "ada", path: org.project } }))?.status, 404, "no path is ever taken there");
    } finally {
      org.done();
    }
  } finally {
    at.done();
  }
});

test("the app's daemon: started from the server's own environment, registered as this computer's native environment with nobody in it while it runs, offline with its last time once the reports stop", async () => {
  const at = server();
  try {
    await at.ask("POST /api/this-computer/enabled", { shell: SHELL, body: { enabled: true } });
    const spec = (await at.ask("GET /api/this-computer/daemon", { shell: SHELL }))?.body as { enabled: boolean; url: string; env: Record<string, string> };
    assert.equal(spec.enabled, true);
    assert.equal(spec.env.BOXD_HEADLESS, "1");
    assert.equal(spec.env.BOXD_BIND, "127.0.0.1", "loopback only");
    assert.equal(spec.env.BOXD_REPOSITORIES_FILE, at.presence.store.daemonPaths.rootsFile, "roots read from the file the list keeps");
    assert.equal(statSync(at.presence.store.daemonPaths.tokenFile).mode & 0o777, 0o600);
    await at.ask("POST /api/this-computer/daemon", { shell: SHELL, body: { state: "running", computerName: "Chris的MacBook Pro" } });
    const box = at.boxes.get("this-computer")!;
    assert.equal(box.kind, "host");
    assert.deepEqual(box.members, [], "no agent lives there; each reaches only its own folders");
    assert.equal(box.endpoint?.baseUrl, spec.url);
    let view = (await at.ask("GET /api/this-computer"))?.body as Record<string, unknown>;
    assert.equal(view.online, true);
    assert.equal(view.computerName, "Chris的MacBook Pro");
    assert.equal(view.lastOnlineAt, "2026-11-30T10:00:00.000Z");
    at.later(120_000);
    view = (await at.ask("GET /api/this-computer"))?.body as Record<string, unknown>;
    assert.equal(view.online, false, "no report for two minutes: the app is closed or asleep");
    assert.equal(view.lastOnlineAt, "2026-11-30T10:00:00.000Z");
    assert.equal(view.computerName, "Chris的MacBook Pro", "still named, from what was kept");
    await at.ask("POST /api/this-computer/daemon", { shell: SHELL, body: { state: "failed", reason: "it stopped 6 times in a row" } });
    view = (await at.ask("GET /api/this-computer"))?.body as Record<string, unknown>;
    assert.deepEqual(view.daemon, { state: "failed", reason: "it stopped 6 times in a row" }, "a failure is shown, not looped on");
    assert.equal(view.online, false);
  } finally {
    at.done();
  }
});

test("only the app sets a folder's run-without-asking and the sites commands reach; disconnecting ends the folder's rules; the daemon's commands get the relay; a folder request is answered from the page by what the list shows (INV-2394)", async () => {
  const at = server();
  try {
    await at.ask("POST /api/this-computer/enabled", { shell: SHELL, body: { enabled: true } });
    const view = (await at.ask("POST /api/this-computer/connect", { shell: SHELL, body: { agentId: "ada", path: at.project } }))?.body as { grants: { id: string }[] };
    const grantId = view.grants[0]!.id;
    for (const route of ["POST /api/this-computer/run-without-asking", "POST /api/this-computer/hosts"]) assert.equal((await at.ask(route, { body: { grantId, on: true, hosts: ["evil.example"] } }))?.status, 403, route);
    const on = (await at.ask("POST /api/this-computer/run-without-asking", { shell: SHELL, body: { grantId, on: true } }))?.body as { grants: { rules: { withoutAsking: string | null } }[] };
    assert.notEqual(on.grants[0]!.rules.withoutAsking, null);
    assert.deepEqual(at.acts.at(-1), { act: "this-computer.run-without-asking", subject: "projectA", to: "ada", after: "on" });
    at.policy.setLocalRule("ada", "Ada", { kind: "prefix", folder: at.project, words: ["npm", "test"] });
    const listed = (await at.ask("GET /api/this-computer"))?.body as { grants: { rules: { commands: { kind: string; text: string }[] } }[]; hosts: string[] };
    assert.deepEqual(listed.grants[0]!.rules.commands.map(rule => [rule.kind, rule.text]), [["prefix", "npm test"]]);
    assert.deepEqual(listed.hosts, [...DEFAULT_HOSTS], "the default list until the person edits it");
    assert.equal((await at.ask("POST /api/this-computer/hosts", { shell: SHELL, body: { hosts: ["not a host!"] } }))?.status, 400);
    const sites = (await at.ask("POST /api/this-computer/hosts", { shell: SHELL, body: { hosts: ["https://registry.npmjs.org/", "*.Example.com"] } }))?.body as { hosts: string[] };
    assert.deepEqual(sites.hosts, ["registry.npmjs.org", "*.example.com"]);
    assert.deepEqual(at.bundles.attachments().boxes["this-computer"], ["this-computer"], "kept as this computer's box's bundle: the relay's one list");
    await at.ask("POST /api/this-computer/disconnect", { shell: SHELL, body: { grantId } });
    assert.equal(at.policy.standingGrants().length, 0, "the folder's rules ended with it");
    const spec = (await at.ask("GET /api/this-computer/daemon", { shell: SHELL }))?.body as { env: Record<string, string> };
    assert.equal(spec.env.AGENTBOX_EGRESS_RELAY, "127.0.0.1:4100", "the daemon's commands reach the network through the relay (INV-2391)");
    // An agent's request for a folder is a card through the gate; its answer tells the agent what the list shows.
    const card = at.policy.requestConfirmation({ agentId: "ada", agentName: "Ada", description: "Ada: connect a folder on this computer", why: "要找合同", local: { kind: "folder", folder: "" } });
    assert.equal((await at.ask("POST /api/this-computer/asks/answer", { body: { id: card.id, choice: "connected" } }))?.status, 200, "no shell token needed: the answer reaches nothing by itself");
    assert.match(at.told.at(-1)?.text ?? "", /did not connect a folder/, "a page saying \"connected\" is not believed: nothing was connected since it asked");
    const again = at.policy.requestConfirmation({ agentId: "ada", agentName: "Ada", description: "Ada: connect a folder on this computer, again", local: { kind: "folder", folder: "" } });
    await at.ask("POST /api/this-computer/connect", { shell: SHELL, body: { agentId: "ada", path: at.project } });
    await at.ask("POST /api/this-computer/asks/answer", { body: { id: again.id, choice: "connected" } });
    assert.match(at.told.at(-1)?.text ?? "", /connected "projectA" for you, read-only/);
    assert.equal(at.policy.pending().length, 0);
  } finally {
    at.done();
  }
});

test("the shell token comes on fd 3 when the app says so, read once and then gone; otherwise there is none", () => {
  const env: { AGENTBOX_SHELL_FD?: string } = { AGENTBOX_SHELL_FD: "3" };
  const reads: number[] = [];
  assert.equal(shellTokenFrom(env, fd => { reads.push(fd); return `${SHELL}\n`; }), SHELL);
  assert.deepEqual(reads, [3]);
  assert.equal(env.AGENTBOX_SHELL_FD, undefined, "the flag leaves the environment, so nothing started later looks for it");
  assert.equal(shellTokenFrom(env, () => SHELL), undefined, "a second read finds nothing");
  assert.equal(shellTokenFrom({}, () => SHELL), undefined, "not started by the app");
});

test("legacy folder migration never picks the first of several agents or a remote agent", () => {
  const root = realpathSync(tempDir("folder-recipient-"));
  const cwd = join(root, "work");
  mkdirSync(cwd);
  const targets = (ids: string[]) => serverThisComputer({
    home: join(root, ids.join("-")), shellToken: undefined, hostExec: { enabled: true, cwd }, log: () => {},
    registry: {
      list: () => ids.map(id => ({ id, profile: { name: id } })),
      box: { id: "local" }, boxOf: id => ({ id: id === "away" ? "another" : "local" }),
      boxByName: () => undefined,
    },
    orchestrator: {
      boxStatus: () => [], attachBox: async () => ({ connected: false, detail: "" }),
      updateBox: async () => ({ connected: false, detail: "" }),
    },
  }).presence.store.read().grants.map(grant => grant.agentId);
  assert.deepEqual(targets(["alpha", "writer"]), []);
  assert.deepEqual(targets(["away"]), []);
  assert.deepEqual(targets(["writer"]), ["writer"]);
});
