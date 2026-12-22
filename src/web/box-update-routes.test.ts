/** What a box update waits for (INV-1551): only work that is really running on a box that answers. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { BoxUpdateService, upgradeNotice } from "./box-update-routes.ts";

const service = (turns: number) => new BoxUpdateService({ activeTurns: () => turns, reconnect: async () => {}, broadcast: () => {}, log: () => {} });
const busyOf = (s: BoxUpdateService, manager: unknown) => (s as unknown as { busy(m: unknown): Promise<string[]> }).busy(manager);
const box = (health: () => Promise<unknown>, jobs: () => Promise<unknown>) => ({ connect: async () => ({ health, jobs }) });

test("a stopped box, or one that does not answer, has nothing to interrupt, whatever turns are spinning on it", async () => {
  assert.deepEqual(await busyOf(service(4), { connect: async () => { throw new Error("Box agentbox-box is not running (state: exited)."); } }), []);
  assert.deepEqual(await busyOf(service(4), box(async () => { throw new Error("fetch failed"); }, async () => ({ jobs: [] }))), []);
});

test("a box that answers: its turns and running jobs are what an update waits for; unreadable jobs refuse", async () => {
  const image = { expectedRef: "new", runningId: "old", available: true, needsPull: true } as const;
  const notice = upgradeNotice(undefined, { ...image, compatibility: "upgrade-box" });
  assert.ok(notice);
  assert.match(notice.id, /^[a-f0-9]{12}$/);
  const changed = { ...image, compatibility: "upgrade-box" } as const;
  assert.equal(upgradeNotice(notice, changed), notice);
  assert.notEqual(upgradeNotice(notice, { ...changed, expectedRef: "next" })?.id, notice.id);
  assert.notEqual(upgradeNotice(notice, { ...changed, runningId: "fresh" })?.id, notice.id);
  assert.equal(upgradeNotice(notice, undefined), notice);
  assert.equal(upgradeNotice(notice, { ...image, compatibility: "unknown" }), notice);
  assert.equal(upgradeNotice(notice, { ...image, compatibility: "unknown", runningId: "new" }), undefined);
  assert.equal(upgradeNotice(notice, { ...image, available: false }), undefined);
  const running = box(async () => ({ ok: true }), async () => ({ jobs: [{ job_id: "j1", command: "npm test", running: true }, { job_id: "j2", command: "ls", running: false }] }));
  assert.deepEqual(await busyOf(service(2), running), ["2 turn(s) in progress", "job j1: npm test"]);
  await assert.rejects(busyOf(service(0), box(async () => ({ ok: true }), async () => { throw new Error("jobs timed out"); })), /jobs timed out/);
});

test("an update backs the volumes up only when asked: one default, sent to both pages and applied when a request does not say (INV-1906)", async () => {
  const { boxUpdateRoute } = await import("./box-update-routes.ts");
  const { BACKUP_BY_DEFAULT } = await import("../box/box-update.ts");
  assert.equal(BACKUP_BY_DEFAULT, false, "an update leaves the volumes alone; copying them every time costs minutes and a gigabyte");
  assert.equal(service(0).view().backupByDefault, false, "the pages read the default from the server");
  const asked: { backup: boolean }[] = [];
  const fake = { view: () => ({ checkedAt: 1 }), check: async () => {}, start: (options: { backup: boolean }) => { asked.push(options); return true; } } as unknown as BoxUpdateService;
  for (const body of [{}, { backup: true }, { backup: false }]) await boxUpdateRoute("POST /api/box/image/update", fake, { readJson: async () => body, refusedAdmin: () => false, record: () => {} });
  assert.deepEqual(asked.map(options => options.backup), [false, true, false]);
  // An update, a reset and a CPU ceiling are an Admin's acts: written first, and not started when they cannot be (INV-2313).
  const acts: string[] = [];
  await boxUpdateRoute("POST /api/box/image/update", fake, { readJson: async () => ({}), refusedAdmin: () => false, record: act => { acts.push(act.act); } });
  const unwritten = await boxUpdateRoute("POST /api/box/image/update", fake, { readJson: async () => ({}), refusedAdmin: () => false, record: () => { throw new Error("disk full"); } });
  assert.deepEqual([unwritten!.status, (unwritten!.body as { code: string }).code], [503, "admin-ledger-failed"]);
  const reset = await boxUpdateRoute("POST /api/box/reset", fake, { readJson: async () => ({ confirm: "x" }), refusedAdmin: () => false, record: () => { throw new Error("disk full"); } });
  assert.equal(reset?.status, 503, "a reset is not started either");
  assert.deepEqual([acts, asked.length], [["box.image-update"], 4], "one more update started, the refused one not");
});

test("an update that fails after the container was replaced still points the server at the box that is there (INV-2852)", async () => {
  for (const ending of ["failed", "threw", "updated", "rolled_back", "current", "waiting"] as const) {
    let reconnects = 0;
    const done = new Promise<void>(resolve => {
      const s = new BoxUpdateService({
        activeTurns: () => 0, log: () => {}, reconnect: async () => { reconnects += 1; },
        broadcast: (_line, finished) => { if (finished !== undefined) resolve(); },
        manager: () => ({ config: { containerName: "agentbox-box" } }) as never,
        apply: async () => { if (ending === "threw") throw new Error("the backup could not be written"); return { outcome: ending, detail: "…" } as never; },
      });
      (s as unknown as { check: () => Promise<void> }).check = async () => {};
      assert.equal(s.start({ whenIdle: false, backup: false }), true);
    });
    await done;
    assert.equal(reconnects, ending === "current" || ending === "waiting" ? 0 : 1, `an update that ended "${ending}"`);
  }
});

test("waiting for idle is not changing the box: only the re-create onward holds the keeper off (INV-2953)", async () => {
  let recreate!: () => void, finish!: () => void, ended!: () => void;
  const touched = new Promise<void>(resolve => { recreate = resolve; }), released = new Promise<void>(resolve => { finish = resolve; });
  const done = new Promise<void>(resolve => { ended = resolve; });
  let changingAtReconnect: boolean | undefined;
  const s: BoxUpdateService = new BoxUpdateService({
    activeTurns: () => 1, log: () => {}, broadcast: (_line, finished) => { if (finished !== undefined) ended(); },
    reconnect: async () => { changingAtReconnect = s.changingContainer(); },
    manager: () => ({ config: { containerName: "agentbox-box" } }) as never,
    // The update's own sequence: a wait for idle, then the container changed, then the outcome.
    apply: async (_manager, options) => { await touched; options.beforeRecreate?.(); await released; return { outcome: "updated", detail: "…" } as never; },
  });
  (s as unknown as { check: () => Promise<void> }).check = async () => {};
  assert.equal(s.start({ whenIdle: true, backup: false }), true);
  assert.deepEqual([s.view().running, s.changingContainer()], [true, false], "an update waiting for idle has changed nothing");
  recreate();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.changingContainer(), true, "from the re-create on, the downtime is the update's");
  finish();
  await done;
  assert.equal(changingAtReconnect, true, "held until the server is pointed at the box that came back");
  assert.equal(s.changingContainer(), false);
});

test("visible sandboxes expose version and update availability without private image references or logs", () => {
  const updater = service(0);
  assert.deepEqual(updater.versionInfo(), {});
  const state = { runningVersion: "1.2.3", expectedRef: "example.invalid/image", available: true, compatibility: "upgrade-box" };
  Object.assign(updater, { state, progress: ["internal detail"] });
  assert.deepEqual(updater.versionInfo(), { version: "1.2.3", updateAvailable: true });
  state.compatibility = "upgrade-app";
  assert.deepEqual(updater.versionInfo(), { version: "1.2.3" });
});
