/**
 * Many boxes, one registry (docs/30): the list migrates from the single record and keeps its
 * id, an agent is created into a box and stays there, desktops are allocated per box from
 * its floor, and a box with residents cannot be forgotten.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { BOXES_FILENAME, attachedBox, desktopIndexOn, ensureBoxes, tokenOf } from "./boxes.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function fixture() {
  const root = tempDir("agentbox-boxes-");
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("the list migrates from box.json and keeps the installation's id; a foreign list is refused", () => {
  const { root, cleanup } = fixture();
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const path = join(root, "agents", BOXES_FILENAME);
    assert.ok(existsSync(path), "boxes.json was written on first contact");
    const [own] = registry.listBoxes();
    assert.equal(own?.id, registry.box.id);
    assert.equal(own?.kind, "docker");
    assert.equal(own?.displayFloor, 1);
    assert.equal(registry.defaultBox().id, registry.box.id);

    // A second registry on the same directory reads the same list.
    assert.equal(new AgentRegistry(join(root, "agents")).listBoxes()[0]?.id, own?.id);

    // A list without this installation's box is somebody else's and must not be adopted.
    writeFileSync(path, JSON.stringify([{ id: "box_other", name: "theirs" }]));
    assert.throws(() => ensureBoxes(path, registry.box), /does not contain this installation's box/);
  } finally {
    cleanup();
  }
});

test("an agent is created into a box, stays there, and gets a desktop from that box's floor", () => {
  const { root, cleanup } = fixture();
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const tokenFile = join(root, "grok.token");
    writeFileSync(tokenFile, "secret-token\n");
    const grok = registry.attachBox(attachedBox({ name: "grok", baseUrl: "http://127.0.0.1:13370/", tokenFile, displayFloor: 10 }));
    assert.equal(grok.endpoint?.baseUrl, "http://127.0.0.1:13370");
    assert.equal(tokenOf(grok), "secret-token");
    assert.equal(readFileSync(join(root, "agents", BOXES_FILENAME), "utf8").includes("secret-token"), false, "the token is never in the record");

    const ada = registry.create({ name: "Ada" });
    const rex = registry.create({ name: "Rex" });
    const vera = registry.create({ name: "Vera", boxId: grok.id });
    const ops = registry.create({ name: "Ops", boxId: grok.id });
    assert.equal(ada.profile.boxId, registry.box.id, "the default is the installation's own box");
    assert.equal(vera.profile.boxId, grok.id);
    assert.deepEqual([ada, rex].map(record => record.profile.displayIndex), [1, 2]);
    assert.deepEqual([vera, ops].map(record => record.profile.displayIndex), [10, 11], "the attached box counts from its floor");
    assert.equal(registry.boxOf(vera.id).name, "grok");
    assert.deepEqual(registry.agentsIn(grok.id).map(record => record.profile.name).sort(), ["Ops", "Vera"]);

    // Immutable: update has no such field, and the profile on disk still says grok.
    registry.update(vera.id, { name: "Vera 2" });
    assert.equal(registry.get(vera.id).profile.boxId, grok.id);

    // Unknown box: refused at creation, not discovered at the first turn.
    assert.throws(() => registry.create({ name: "Nope", boxId: "box_missing" }), /attach it first/);
    assert.throws(() => registry.attachBox(attachedBox({ name: "grok", baseUrl: "http://x", tokenFile })), /already attached/);

    // A box with residents cannot be forgotten; the own box never can.
    assert.throws(() => registry.detachBox("grok"), /2 agent\(s\) live in grok/);
    assert.throws(() => registry.detachBox(registry.box.id), /own box cannot be detached/);
    registry.remove(vera.id, { archive: false });
    registry.remove(ops.id, { archive: false });
    registry.detachBox("grok");
    assert.equal(registry.listBoxes().length, 1);
  } finally {
    cleanup();
  }
});

test("a box name and endpoint are checked before anything is written", () => {
  assert.throws(() => attachedBox({ name: "not a name!", baseUrl: "http://x", tokenFile: "/t" }), /not a box name/);
  assert.throws(() => attachedBox({ name: "ok", baseUrl: "nope", tokenFile: "/t" }), /not a URL/);
  assert.throws(() => attachedBox({ name: "ok", baseUrl: "ftp://x", tokenFile: "/t" }), /http or https/);
  assert.equal(tokenOf(attachedBox({ name: "ok", baseUrl: "http://x", tokenFile: "/nonexistent/token" })), undefined);
});

test("an attached box can move to a new address and keep its id, its name and its agents", () => {
  const { root, cleanup } = fixture();
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const tokenFile = join(root, "grok.token");
    writeFileSync(tokenFile, "t\n");
    const grok = registry.attachBox(attachedBox({ name: "grok", baseUrl: "http://127.0.0.1:13370", tokenFile, displayFloor: 10 }));
    const kai = registry.create({ name: "Kai", boxId: grok.id });
    const moved = registry.updateBox("grok", { endpoint: { baseUrl: "http://100.114.30.43:13370/", tokenFile } });
    assert.equal(moved.id, grok.id);
    assert.equal(moved.endpoint?.baseUrl, "http://100.114.30.43:13370");
    assert.equal(moved.displayFloor, 10, "unchanged unless asked");
    assert.equal(registry.boxOf(kai.id).endpoint?.baseUrl, "http://100.114.30.43:13370");
    assert.equal(new AgentRegistry(join(root, "agents")).boxByName("grok")?.endpoint?.baseUrl, "http://100.114.30.43:13370", "written through");
    assert.throws(() => registry.updateBox(registry.box.id, { endpoint: { baseUrl: "http://x", tokenFile } }), /own box has no endpoint/);
    assert.throws(() => registry.updateBox("nope", { displayFloor: 3 }), /No box named/);
  } finally {
    cleanup();
  }
});

test("a host box is an attached box with no desktop, by kind (INV-438)", () => {
  const record = attachedBox({ name: "mac", baseUrl: "http://127.0.0.1:13380", tokenFile: "/tmp/mac.token", kind: "host", workDir: "/Users/me/agentbox-work" });
  assert.equal(record.kind, "host");
  assert.equal(record.workDir, "/Users/me/agentbox-work");
  assert.equal(attachedBox({ name: "vm", baseUrl: "http://127.0.0.1:1", tokenFile: "/t" }).kind, "attached");
  // Which desktop an agent drives (INV-1707): its own on the image; none on a host box, unless its node opened the machine's screen.
  assert.equal(desktopIndexOn({ kind: "docker" }, () => 3), 3);
  assert.equal(desktopIndexOn({ kind: "host" }, () => 3), undefined);
  assert.equal(desktopIndexOn({ kind: "host", screen: "native" }, () => 3), 1, "the machine's one screen, whichever agent asks");
  assert.equal(desktopIndexOn({ kind: "attached", screen: "native" }, () => 3), 3, "a screen is only ever a host box's");
});

test("a host box's open screen is kept in the list, and nowhere else is one read (INV-1707)", () => {
  const f = fixture();
  try {
    const own = { id: "box_own", name: "local", members: "everyone" as const, createdAt: "2026-11-07T00:00:00.000Z" };
    const entries = [
      { id: "box_own", name: "local", kind: "docker", screen: "native", displayFloor: 1, workDir: "/home/box/work", members: "everyone", createdAt: own.createdAt },
      { id: "box_mac", name: "mac", kind: "host", screen: "native", endpoint: { baseUrl: "http://10.0.0.2:13390", tokenFile: "/t" }, displayFloor: 1, workDir: "/w", members: [], createdAt: own.createdAt },
    ];
    writeFileSync(join(f.root, BOXES_FILENAME), JSON.stringify(entries));
    const read = ensureBoxes(join(f.root, BOXES_FILENAME), own as never);
    assert.equal(read[0]!.screen, undefined, "a Docker entry is read as it always was");
    assert.equal(read[1]!.screen, "native");
  } finally {
    f.cleanup();
  }
});

test("an image this installation placed stays on the box record", () => {
  const { root, cleanup } = fixture();
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const placed = { ...attachedBox({ name: "pod", baseUrl: "http://127.0.0.1:9", tokenFile: join(root, "pod.token") }), image: "fakechris/lumenbox:1.2.3" };
    registry.attachBox(placed);
    registry.updateBox(placed.id, { members: ["alice"] });
    const again = new AgentRegistry(join(root, "agents")).listBoxes().find(box => box.name === "pod");
    assert.equal(again?.image, "fakechris/lumenbox:1.2.3");
    assert.deepEqual(again?.members, ["alice"]);
  } finally {
    cleanup();
  }
});
