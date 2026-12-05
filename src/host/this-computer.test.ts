/**
 * This computer's connected folders (INV-2393): the list a folder enters only from the picker, read-only first; the
 * check the host makes for one agent before anything reaches the daemon; and the daemon's roots that follow the list.
 * The routes that let only the app change the list are this-computer-routes.test.ts's; the app's supervision of the
 * daemon is this-computer-app.test.ts's.
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { folderRefusal, isSecretPath, localAccess } from "./local-access.ts";
import { ThisComputer, ThisComputerRefused } from "./this-computer.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function place() {
  const root = realpathSync(tempDir("this-computer-"));
  const home = join(root, "home"), installation = join(home, ".agentbox");
  const project = join(home, "Projects", "projectA"), contracts = join(home, "Documents", "contracts"), outside = join(home, "Downloads");
  for (const dir of [installation, project, contracts, outside, join(home, ".ssh")]) mkdirSync(dir, { recursive: true });
  const store = new ThisComputer(installation, () => new Date("2026-11-30T10:00:00Z"));
  const isDirectory = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };
  const connect = (agentId: string, path: string) => store.connect({ via: "picker", path }, { agentId, agentKnown: agentId !== "ghost", by: "Chris", isDirectory });
  return { root, home, installation, project, contracts, outside, store, connect, done: () => rmSync(root, { recursive: true, force: true }) };
}

const refusedWith = (code: string) => (error: unknown) => error instanceof ThisComputerRefused && error.code === code;

test("a picked folder is connected read-only for one agent, written whole at mode 0600 with who and when; allowing changes and disconnecting are separate steps", () => {
  const at = place();
  try {
    assert.deepEqual(at.store.read(), { enabled: false, grants: [] }, "nothing yet: the switch is off and the list empty");
    const grant = at.connect("ada", at.project);
    assert.equal(grant.mode, "ro", "read-only by default");
    assert.equal(grant.connectedBy, "Chris");
    assert.equal(grant.connectedAt, "2026-11-30T10:00:00.000Z");
    assert.equal(statSync(at.store.file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(at.store.file, "utf8")).format, 1, "the file says its format");
    assert.throws(() => at.connect("ada", at.project), refusedWith("already-connected"));
    assert.equal(at.store.setMode(grant.id, "rw").mode, "rw");
    assert.throws(() => at.store.setMode(grant.id, "admin"), refusedWith("bad-mode"));
    assert.equal(at.store.disconnect(grant.id).path, at.project);
    assert.deepEqual(at.store.read().grants, []);
    assert.ok(statSync(at.project).isDirectory(), "disconnecting leaves the folder and its files where they are");
    assert.throws(() => at.store.disconnect(grant.id), refusedWith("unknown-grant"));
  } finally {
    at.done();
  }
});

test("only a folder from the picker, for a known agent, that is not the disk, the home, a credential folder or LumenBox's own data, may be connected", () => {
  const at = place();
  try {
    assert.throws(() => at.store.connect({ via: "typed" as "picker", path: at.project }, { agentId: "ada", agentKnown: true, by: "x", isDirectory: () => true }), refusedWith("not-picked"));
    assert.throws(() => at.connect("ghost", at.project), refusedWith("unknown-agent"));
    assert.throws(() => at.connect("ada", join(at.project, "missing")), refusedWith("not-a-folder"));
    const places = { home: at.home, installationHome: at.installation };
    assert.equal(folderRefusal("/", places), "root");
    assert.equal(folderRefusal(at.home, places), "home");
    assert.equal(folderRefusal(at.root, places), "above-home");
    assert.equal(folderRefusal(join(at.home, ".ssh"), places), "credentials");
    assert.equal(folderRefusal(join(at.home, "Library"), places), "credentials", "a folder holding the Keychains");
    assert.equal(folderRefusal(at.installation, places), "installation");
    assert.equal(folderRefusal("projects", places), "not-absolute");
    assert.equal(folderRefusal(at.project, places), undefined);
  } finally {
    at.done();
  }
});

test("the check before any call for an agent: Ada's folder is not Bob's, off or offline reaches nothing, credential files are skipped, read-only refuses changes, a routine runs no command", () => {
  const at = place();
  try {
    const ada = at.connect("ada", at.project);
    at.connect("bob", at.contracts);
    writeFileSync(join(at.project, ".env"), "KEY=1");
    symlinkSync(at.outside, join(at.project, "downloads"));
    const call = (agentId: string, path: string, kind: "read" | "write" | "run", more: { online?: boolean; unattended?: boolean } = {}) =>
      localAccess(at.store.read(), { agentId, path, kind, online: more.online ?? true, ...(more.unattended !== undefined ? { unattended: more.unattended } : {}) });
    assert.equal(call("ada", join(at.project, "a.ts"), "read").ok === false && "off", "off", "the switch is off: nothing, though the grants are kept");
    at.store.setEnabled(true);
    assert.equal(at.store.read().grants.length, 2, "turning the switch changes no grant");
    assert.deepEqual(call("ada", join(at.project, "src", "a.ts"), "read"), { ok: true, grant: ada });
    const verdict = (result: ReturnType<typeof call>) => (result.ok ? "ok" : result.code);
    assert.equal(verdict(call("bob", join(at.project, "a.ts"), "read")), "outside", "a folder connected for Ada is not available to Bob");
    assert.equal(verdict(call("ada", join(at.contracts, "c.pdf"), "read")), "outside", "nor Bob's to Ada");
    assert.equal(verdict(call("ada", join(at.outside, "x"), "read")), "outside");
    assert.equal(verdict(call("ada", join(at.project, "downloads", "x"), "read")), "outside", "a link inside that points out is outside");
    assert.equal(verdict(call("ada", join(at.project, ".env"), "read")), "secret");
    assert.equal(verdict(call("ada", join(at.project, "a.ts"), "write")), "read-only");
    assert.equal(verdict(call("ada", join(at.project, "a.ts"), "read", { online: false })), "offline");
    assert.equal(verdict(call("ada", at.project, "run", { unattended: true })), "routine");
    at.store.setMode(ada.id, "rw");
    assert.equal(verdict(call("ada", join(at.project, "a.ts"), "write")), "ok", "after allowing changes");
    at.store.setEnabled(false);
    assert.equal(verdict(call("ada", join(at.project, "a.ts"), "read")), "off");
  } finally {
    at.done();
  }
});

test("credential files are named by one list: .env files, keys, certificates, key stores, and anything in .ssh or .gnupg; an .env template is not one", () => {
  for (const path of ["/p/.env", "/p/.env.local", "/p/server.pem", "/p/tls.key", "/p/cert.crt", "/p/store.p12", "/p/id_ed25519", "/p/id_rsa.pub", "/p/.ssh/config", "/p/.gnupg/x"]) assert.ok(isSecretPath(path), path);
  for (const path of ["/p/.env.example", "/p/.env.sample", "/p/src/env.ts", "/p/README.md", "/p/keys.md"]) assert.ok(!isSecretPath(path), path);
});

test("the daemon's roots are its work directory and every connected folder once, rw when any agent may change it; off, the work directory alone; a newer format is not rewritten", () => {
  const at = place();
  try {
    const ada = at.connect("ada", at.project);
    at.connect("bob", at.project);
    at.store.setMode(ada.id, "rw");
    const work = at.store.daemonPaths.workDir;
    assert.deepEqual(at.store.roots(), [{ path: work, mode: "rw" }], "the switch is off");
    at.store.setEnabled(true);
    assert.deepEqual(at.store.roots(), [{ path: work, mode: "rw" }, { path: at.project, mode: "rw" }]);
    assert.deepEqual(JSON.parse(readFileSync(at.store.daemonPaths.rootsFile, "utf8")), at.store.roots(), "the daemon's file follows every change");
    writeFileSync(at.store.file, JSON.stringify({ format: 2, enabled: true, grants: [] }));
    assert.throws(() => at.store.read(), /format 2, which this version does not know/);
    assert.throws(() => at.store.setEnabled(false), /format 2/);
    assert.equal(JSON.parse(readFileSync(at.store.file, "utf8")).format, 2, "left as it was");
  } finally {
    at.done();
  }
});
