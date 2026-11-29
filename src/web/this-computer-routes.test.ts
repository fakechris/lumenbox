/**
 * This computer over HTTP (INV-2393): the page reads; only the desktop app — holding the shell token it handed this
 * server on a pipe — connects a folder, changes a mode, disconnects or flips the switch, so no typed path from a page,
 * an agent, the client API or a chat becomes a grant. The app's daemon reports register it the way `host up` does, and
 * a report that stops coming reads as "not online" with when it last was.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BoxEntry } from "../box/boxes.ts";
import type { AdminAct } from "../host/admin-ledger.ts";
import { ThisComputer } from "../host/this-computer.ts";
import { shellTokenFrom, thisComputerRoute, ThisComputerPresence, type ThisComputerDeps } from "./this-computer-routes.ts";

const SHELL = "s".repeat(64);

function server(mode: "single-machine" | "organisation" = "single-machine") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "this-computer-routes-")));
  const project = join(root, "Projects", "projectA");
  mkdirSync(project, { recursive: true });
  let clock = Date.parse("2026-11-30T10:00:00Z");
  const presence = new ThisComputerPresence(new ThisComputer(join(root, ".agentbox")), () => clock);
  const boxes = new Map<string, BoxEntry>();
  const lines: string[] = [];
  const acts: AdminAct[] = [];
  const ask = async (route: string, input: { shell?: string; body?: Record<string, unknown>; admin?: boolean } = {}) => {
    const deps: ThisComputerDeps = {
      presence, shellToken: SHELL, header: name => (name === "x-lumenbox-shell" ? input.shell : undefined), readJson: async () => input.body ?? {},
      agents: () => [{ id: "ada", name: "Ada" }, { id: "bob", name: "Bob" }], by: () => "Chris", record: act => acts.push(act), refusedAdmin: () => input.admin === false, installationMode: () => mode,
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
  return { root, project, presence, boxes, lines, acts, ask, later: (ms: number) => { clock += ms; }, done: () => rmSync(root, { recursive: true, force: true }) };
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

test("the shell token comes on fd 3 when the app says so, read once and then gone; otherwise there is none", () => {
  const env: { AGENTBOX_SHELL_FD?: string } = { AGENTBOX_SHELL_FD: "3" };
  const reads: number[] = [];
  assert.equal(shellTokenFrom(env, fd => { reads.push(fd); return `${SHELL}\n`; }), SHELL);
  assert.deepEqual(reads, [3]);
  assert.equal(env.AGENTBOX_SHELL_FD, undefined, "the flag leaves the environment, so nothing started later looks for it");
  assert.equal(shellTokenFrom(env, () => SHELL), undefined, "a second read finds nothing");
  assert.equal(shellTokenFrom({}, () => SHELL), undefined, "not started by the app");
});
