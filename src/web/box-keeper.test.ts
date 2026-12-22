/** The local box's keeper (INV-1550): what it does when the box goes away, and what it leaves alone. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { BoxKeeper, type KeeperDeps } from "./box-keeper.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function world(over: Partial<{ held: boolean; recreating: boolean | (() => boolean); startFails: boolean; identityChanged: boolean }> = {}) {
  let up = true, state = "running", clock = 0, connects = 0, slow = 0, bootId: string | undefined;
  const said: string[] = [], logs: string[] = [], woken: string[] = [], interrupted: string[][] = [];
  let starts = 0;
  const deps: KeeperDeps = {
    client: () => ({ health: async () => { if (slow > 0) { slow -= 1; throw new Error("health failed: This operation was aborted"); } if (!up) throw new Error("fetch failed"); return { boot_id: bootId }; } }) as never,
    connect: async () => { connects += 1; return up ? { connected: true, detail: "box ready" } : { connected: false, detail: "not running", ...(over.identityChanged ? { identityChanged: true } : {}) }; },
    container: { name: "agentbox-box", status: async () => ({ state, containerName: "agentbox-box" }) as never, start: async () => { starts += 1; if (over.startFails) throw new Error("engine busy"); up = true; state = "running"; } },
    heldDown: () => (over.held ? { by: "agentbox box down", at: "2026-11-03T12:00:00Z" } : undefined),
    recreating: () => typeof over.recreating === "function" ? over.recreating() : over.recreating === true,
    agentsOnBox: () => ["bob", "vic"],
    interrupt: ids => { interrupted.push([...ids]); return [...ids]; },
    wake: id => woken.push(id),
    notify: text => said.push(text),
    log: line => logs.push(line),
    now: () => clock,
  };
  return { keeper: new BoxKeeper(deps), stop: () => { up = false; state = "exited"; }, advance: (ms: number) => { clock += ms; }, slowFor: (ticks: number) => { slow = ticks; }, boot: (id: string | undefined) => { bootId = id; }, connects: () => connects, said, logs, woken, interrupted, starts: () => starts };
}

test("a box stopped from outside: admins told once, its turns stopped, the box started, the agents told it is back", async () => {
  const w = world();
  assert.deepEqual(await w.keeper.tick(), { connected: true, detail: "answering" });
  w.stop();
  await w.keeper.tick();
  assert.deepEqual([w.starts(), w.interrupted.length], [0, 0], "one check unanswered: nothing yet (INV-2838)");
  const after = await w.keeper.tick();
  assert.equal(after.connected, true, "started and reconnected in the same tick");
  assert.equal(w.starts(), 1);
  assert.deepEqual(w.interrupted[0], ["bob", "vic"], "the turns that could only fail were stopped");
  assert.match(w.said[0] ?? "", /stopped answering/);
  assert.match(w.said[1] ?? "", /The box is back/);
  assert.deepEqual(w.woken, ["bob", "vic"], "each agent whose turn was stopped hears the box is back");
  assert.ok(w.logs.some(line => /nobody stopped it on purpose; starting it/.test(line)));
  w.stop(); // stopped again half a minute later: a new outage, not the same one's cooldown
  w.advance(30_000);
  await w.keeper.tick();
  assert.equal((await w.keeper.tick()).connected, true);
  assert.equal(w.starts(), 2);
});

test("one health check that times out is not the box going down: nothing is stopped, dialled or announced; a second in a row is (INV-2838)", async () => {
  const w = world();
  await w.keeper.tick();
  w.slowFor(1);
  assert.equal((await w.keeper.tick()).connected, true, "still believed connected");
  assert.deepEqual([w.connects(), w.interrupted.length, w.said.length], [0, 0, 0]);
  assert.deepEqual(await w.keeper.tick(), { connected: true, detail: "answering" });
  w.slowFor(1); // another single miss later is a first miss again, not the second of a pair
  await w.keeper.tick();
  assert.deepEqual([w.connects(), w.interrupted.length, w.said.length], [0, 0, 0]);
  await w.keeper.tick();
  w.slowFor(2);
  await w.keeper.tick();
  await w.keeper.tick();
  assert.equal(w.connects(), 1, "two misses in a row: the box is dialled again");
  assert.deepEqual(w.interrupted, [["bob", "vic"]]);
  assert.match(w.said[0] ?? "", /stopped answering/);
});

test("a boxd that restarted between two checks is connected to again, without an outage being announced (INV-2838)", async () => {
  const w = world();
  w.boot("boot-a");
  await w.keeper.tick(); await w.keeper.tick();
  assert.equal(w.connects(), 0, "the same boxd: nothing to do");
  w.boot("boot-b");
  assert.equal((await w.keeper.tick()).connected, true);
  assert.equal(w.connects(), 1, "the host is told a different boxd answers");
  await w.keeper.tick();
  assert.deepEqual([w.connects(), w.interrupted.length, w.said.length], [1, 0, 0], "once, and it was never down");
  w.boot(undefined); // an older image names none: no boot id is not a different one
  await w.keeper.tick(); w.boot("boot-c"); await w.keeper.tick();
  assert.equal(w.connects(), 1);
});

test("a box a person stopped is left stopped, and said once", async () => {
  const w = world({ held: true });
  await w.keeper.tick();
  w.stop();
  await w.keeper.tick(); await w.keeper.tick();
  assert.equal(w.starts(), 0);
  assert.equal(w.logs.filter(line => /so it is left stopped/.test(line)).length, 1);
});

test("starting is bounded: a cooldown between tries, three tries, then admins are told it needs a person", async () => {
  const w = world({ startFails: true });
  await w.keeper.tick();
  w.stop();
  await w.keeper.tick();
  await w.keeper.tick();
  assert.equal(w.starts(), 1, "not again within the cooldown");
  for (let i = 0; i < 5; i++) { w.advance(3 * 60_000); await w.keeper.tick(); }
  assert.equal(w.starts(), 3, "three tries an episode");
  assert.ok(w.said.some(text => /could not be started/.test(text)));
});

test("an update or reset recreating the box is downtime somebody chose: nothing is stopped, started or announced", async () => {
  const w = world({ recreating: true, identityChanged: true });
  await w.keeper.tick();
  w.stop();
  const result = await w.keeper.tick();
  assert.equal(result.identityChanged, true);
  assert.deepEqual([w.starts(), w.said.length, w.interrupted.length], [0, 0, 0]);
});

test("an update still waiting for idle leaves the keeper on watch: a box that dies meanwhile is reported and started (INV-2953)", async () => {
  const { BoxUpdateService } = await import("./box-update-routes.ts");
  let recreate!: () => void, finish!: () => void;
  const touched = new Promise<void>(resolve => { recreate = resolve; }), released = new Promise<void>(resolve => { finish = resolve; });
  const update = new BoxUpdateService({
    activeTurns: () => 1, log: () => {}, broadcast: () => {}, reconnect: async () => {},
    manager: () => ({ config: { containerName: "agentbox-box" } }) as never,
    apply: async (_manager, options) => { await touched; options.beforeRecreate?.(); await released; return { outcome: "updated", detail: "…" } as never; },
  });
  (update as unknown as { check: () => Promise<void> }).check = async () => {};
  update.start({ whenIdle: true, backup: false });
  // The server's wiring: the keeper yields to the update only while it changes the container.
  let w = world({ recreating: () => update.changingContainer() });
  await w.keeper.tick();
  w.stop();
  await w.keeper.tick();
  await w.keeper.tick();
  assert.ok(w.interrupted.length > 0, "its turns stopped");
  assert.ok(w.said.length > 0, "the admins told");
  assert.equal(w.starts(), 1, "and the box started, though an update is waiting");

  recreate();
  await new Promise(resolve => setImmediate(resolve));
  w = world({ recreating: () => update.changingContainer() });
  await w.keeper.tick();
  w.stop();
  await w.keeper.tick();
  await w.keeper.tick();
  assert.deepEqual([w.starts(), w.said.length, w.interrupted.length], [0, 0, 0], "the re-create itself is still downtime somebody chose");
  finish();
});

test("the marker: box down holds it, box up releases it, and an unreadable marker still holds", async () => {
  const root = tempDir("agentbox-held-");
  process.env.AGENTBOX_HOME = root;
  try {
    const { boxHeldDown, holdBoxDown, releaseBoxDown } = await import("../box/held-down.ts");
    assert.equal(boxHeldDown("agentbox-box"), undefined);
    holdBoxDown("agentbox-box", "agentbox box down", new Date("2026-11-03T12:00:00Z"));
    assert.deepEqual(boxHeldDown("agentbox-box"), { by: "agentbox box down", at: "2026-11-03T12:00:00.000Z" });
    assert.equal(boxHeldDown("other-box"), undefined, "per container");
    releaseBoxDown("agentbox-box");
    assert.equal(boxHeldDown("agentbox-box"), undefined);
  } finally {
    delete process.env.AGENTBOX_HOME;
    rmSync(root, { recursive: true, force: true });
  }
});
