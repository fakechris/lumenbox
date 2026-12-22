import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { DesktopStartCoolingError, DisplayManager, START_RETRY_MS } from "./displays.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("an idle managed empty desktop becomes dormant and a new demand starts a new incarnation", async () => {
  const dir = tempDir("desktop-resource-");
  let now = 0, starts = 0, stops = 0;
  const manager = new DisplayManager(() => {}, dir, {
    now: () => now, idleMs: 100,
    create: async index => { starts++; return { index, display: `:${index}`, executor: { invalidateElements() {} }, detection: {} } as never; },
    capture: async () => ({ processes: [{ pid: 41, start: "100", name: "Xvfb" }] }),
    stop: async (_index, _snapshot, authorize) => { assert.ok(authorize()); stops++; return { stopped: true }; },
    adopted: () => false,
  });
  try {
    await manager.ensure(30);
    now = 101;
    await manager.reapIdle();
    assert.equal(manager.has(30), false);
    assert.equal(manager.resources().desktops[0]?.state, "dormant");
    await manager.ensure(30);
    assert.equal(starts, 2);
    assert.equal(stops, 1);
    assert.equal(manager.resources().reclaims, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function fixture(options: { adopted?: boolean; idleMs?: number; failStop?: boolean; retryStop?: boolean } = {}) {
  const dir = tempDir("desktop-resource-");
  let now = 0, stops = 0;
  let beforeStop: (() => Promise<void>) | undefined;
  const manager = new DisplayManager(() => {}, dir, {
    now: () => now, idleMs: options.idleMs ?? 100,
    create: async index => ({ index, display: `:${index}`, executor: { invalidateElements() {} }, detection: {} }) as never,
    capture: async () => ({ processes: [{ pid: 41, start: "100", name: "Xvfb" }] }),
    stop: async (_index, _snapshot, authorize) => {
      await beforeStop?.();
      if (!authorize()) return { stopped: false };
      stops++;
      if (options.retryStop && stops === 1) return { stopped: false, retryable: true, reason: "inspection temporarily unavailable" };
      return options.failStop ? { stopped: false, failed: true, reason: "partial stop; process state unknown" } : { stopped: true };
    },
    adopted: () => options.adopted ?? false,
  });
  return { manager, tick: () => { now += 101; }, stops: () => stops,
    intercept: (fn: () => Promise<void>) => { beforeStop = fn; },
    dispose: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a viewer or operation holds reclamation until its final reference closes", async () => {
  const f = fixture();
  try {
    await f.manager.ensure(30);
    const a = f.manager.hold(30), b = f.manager.hold(30);
    f.tick(); await f.manager.reapIdle(); assert.equal(f.stops(), 0);
    a(); a(); f.tick(); await f.manager.reapIdle(); assert.equal(f.stops(), 0);
    b(); f.tick(); await f.manager.reapIdle(); assert.equal(f.stops(), 1);
  } finally { f.dispose(); }
});

test("a new request after the asynchronous process proof cancels reclamation", async () => {
  const f = fixture();
  try {
    await f.manager.ensure(30); f.tick();
    let release!: () => void;
    f.intercept(async () => { await Promise.resolve(); release = f.manager.hold(30); });
    await f.manager.reapIdle();
    assert.equal(f.stops(), 0); assert.equal(f.manager.has(30), true);
    release();
  } finally { f.dispose(); }
});

test("pin, unknown workloads, adopted desktops and disabled reclamation retain sessions", async () => {
  for (const mode of ["pin", "workload", "adopted", "disabled", "control"] as const) {
    const f = fixture({ adopted: mode === "adopted", idleMs: mode === "disabled" ? 0 : 100 });
    try {
      await f.manager.ensure(30);
      if (mode === "pin") f.manager.pin(30, true);
      if (mode === "workload") f.manager.hold(30, true)();
      if (mode === "control") f.manager.armControl(30, 1, "projection");
      f.tick(); await f.manager.reapIdle();
      assert.equal(f.stops(), 0, mode);
      assert.ok(f.manager.resources().desktops[0]?.retained_reason, mode);
    } finally { f.dispose(); }
  }
});

test("a request arriving during startup retains its workload after startup completes", async () => {
  const f = fixture();
  try {
    const release = f.manager.hold(30, true);
    await f.manager.ensure(30); release(); f.tick();
    await f.manager.reapIdle(); assert.equal(f.stops(), 0);
    assert.match(f.manager.resources().desktops[0]!.retained_reason!, /workload/);
  } finally { f.dispose(); }
});

test("a fresh demand waits for the stop result and then starts the next incarnation", async () => {
  const f = fixture();
  try {
    await f.manager.ensure(30); f.tick();
    let finish!: () => void;
    f.intercept(() => new Promise<void>(resolve => { finish = resolve; }));
    const reap = f.manager.reapIdle();
    const demand = f.manager.ensure(30);
    finish(); await reap; await demand;
    assert.equal(f.stops(), 0, "demand invalidated the stop authorization");
    assert.equal(f.manager.has(30), true);
  } finally { f.dispose(); }
});

test("readiness renews a warm desktop without creating a dormant desktop", async () => {
  const f = fixture();
  try {
    assert.equal(await f.manager.ready(30), false);
    assert.equal(f.manager.resources().starts, 0);
    await f.manager.ensure(30);
    f.tick(); assert.equal(await f.manager.ready(30), true);
    await f.manager.reapIdle(); assert.equal(f.stops(), 0);
    f.tick(); await f.manager.reapIdle();
    assert.equal(await f.manager.ready(30), false);
    assert.equal(f.manager.resources().starts, 1);
  } finally { f.dispose(); }
});


test("invalid owner indices are refused before a persistent claim can be written", () => {
  const f = fixture();
  try {
    for (const index of [0, 33, 100000, NaN, 1.5]) assert.throws(() => f.manager.assertOwner(index, "owner"));
  } finally { f.dispose(); }
});

test("a partial stop remains failed and new demand cannot reuse an uncertain desktop", async () => {
  const f = fixture({ failStop: true });
  try {
    await f.manager.ensure(30); f.tick(); await f.manager.reapIdle();
    assert.equal(f.manager.resources().desktops[0]?.state, "failed");
    assert.equal(await f.manager.ready(30), false);
    await assert.rejects(f.manager.ensure(30), /process state is unknown/);
    f.tick(); await f.manager.reapIdle(); assert.equal(f.stops(), 1);
  } finally { f.dispose(); }
});


test("a pre-commit inspection failure retains the desktop and a later complete proof may retry", async () => {
  const f = fixture({ retryStop: true });
  try {
    await f.manager.ensure(30); f.tick(); await f.manager.reapIdle();
    assert.equal(f.manager.resources().desktops[0]?.state, "ready");
    assert.match(f.manager.resources().desktops[0]!.retained_reason!, /temporarily unavailable/);
    assert.equal(f.manager.resources().reclaims, 0);
    f.tick(); await f.manager.reapIdle();
    assert.equal(f.manager.resources().desktops[0]?.state, "dormant");
    assert.equal(f.manager.resources().reclaims, 1);
  } finally { f.dispose(); }
});

function revokeForReclaim(manager: DisplayManager, epoch = 1) {
  manager.armControl(30, epoch, "controller", manager.reconcileToken);
  manager.revokeControl(30, `end-${epoch}`, epoch, manager.reconcileToken);
}

test("controller can reclaim a used desktop only after revocation and all viewers close", async () => {
  const f = fixture();
  try {
    await f.manager.ensure(30);
    f.manager.markWorkload(30);
    assert.equal((await f.manager.reclaimControlled(30, 2, f.manager.reconcileToken)).released, false);
    revokeForReclaim(f.manager);
    const viewer = f.manager.hold(30);
    assert.equal((await f.manager.reclaimControlled(30, 2, f.manager.reconcileToken)).released, false);
    viewer();
    assert.equal((await f.manager.reclaimControlled(30, 2, "previous-boot")).released, false);
    assert.equal((await f.manager.reclaimControlled(30, 2, f.manager.reconcileToken)).released, true);
    assert.equal(f.manager.has(30), false);
    assert.equal(f.stops(), 1);
    f.manager.armControl(30, 3, "next", f.manager.reconcileToken);
    await f.manager.ensure(30);
    assert.equal(f.manager.has(30), true);
  } finally { f.dispose(); }
});

test("late reclamation never stops the next controller generation", async () => {
  const f = fixture();
  try {
    await f.manager.ensure(30); revokeForReclaim(f.manager);
    f.intercept(async () => { f.manager.armControl(30, 3, "next", f.manager.reconcileToken); });
    assert.equal((await f.manager.reclaimControlled(30, 2, f.manager.reconcileToken)).released, false);
    assert.equal(f.stops(), 0);
    assert.equal(f.manager.has(30), true);
  } finally { f.dispose(); }
});

test("legacy adopted infrastructure is inspected afresh but an unknown workload blocks release", async () => {
  const dir = tempDir("desktop-reclaim-");
  let workload = true, stops = 0;
  const manager = new DisplayManager(() => {}, dir, {
    now: Date.now, idleMs: 0, adopted: () => true,
    capture: async (_index, _launch, controlled) => {
      assert.equal(controlled, true);
      return { processes: [], ...(workload ? { reason: "desktop has an untracked workload" } : {}) };
    },
    stop: async (_index, _snapshot, authorize) => { assert.ok(authorize()); stops++; return { stopped: true }; },
  });
  try {
    revokeForReclaim(manager);
    assert.equal((await manager.reclaimControlled(30, 2, manager.reconcileToken)).released, false);
    assert.equal(stops, 0);
    workload = false;
    assert.equal((await manager.reclaimControlled(30, 2, manager.reconcileToken)).released, true);
    assert.equal(stops, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a revoked desktop can recover from partial stop only through a fresh complete proof", async () => {
  const dir = tempDir("desktop-reclaim-partial-");
  let inspections = 0, attempts = 0;
  const manager = new DisplayManager(() => {}, dir, {
    now: Date.now, idleMs: 100, adopted: () => false,
    create: async index => ({ index, display: `:${index}`, executor: { invalidateElements() {} }, detection: {} }) as never,
    capture: async () => { inspections++; return { processes: [] }; },
    stop: async (_index, _snapshot, authorize) => {
      assert.ok(authorize()); attempts++;
      return attempts === 1 ? { stopped: false, failed: true, reason: "partial stop" } : { stopped: true };
    },
  });
  try {
    await manager.ensure(30); revokeForReclaim(manager);
    assert.equal((await manager.reclaimControlled(30, 2, manager.reconcileToken)).released, false);
    await assert.rejects(manager.ensure(30), /inspection required/);
    const before = inspections;
    assert.equal((await manager.reclaimControlled(30, 2, manager.reconcileToken)).released, true);
    assert.equal(inspections, before + 1);
    assert.equal(attempts, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("current-boot revocation replay reconciles a persisted tombstone for cleanup after restart", async () => {
  const dir = tempDir("desktop-reclaim-restart-");
  let stops = 0;
  const runtime = {
    now: Date.now, idleMs: 100, adopted: () => true,
    capture: async () => ({ processes: [] }),
    stop: async (_index: number, _snapshot: unknown, authorize: () => boolean) => {
      assert.ok(authorize()); stops++; return { stopped: true };
    },
  };
  try {
    const previous = new DisplayManager(() => {}, dir, runtime);
    revokeForReclaim(previous);
    const rebooted = new DisplayManager(() => {}, dir, runtime);
    assert.equal((await rebooted.reclaimControlled(30, 2, rebooted.reconcileToken)).released, false);
    assert.throws(() => rebooted.revokeControl(30, "end-1", 1, previous.reconcileToken), /reconcile token/);
    assert.deepEqual(rebooted.revokeControl(30, "end-1", 1, rebooted.reconcileToken), { epoch: 2, applied: false });
    assert.equal((await rebooted.reclaimControlled(30, 2, rebooted.reconcileToken)).released, true);
    assert.equal(stops, 1);
    rebooted.armControl(30, 3, "successor", rebooted.reconcileToken);
    rebooted.revokeControl(30, "end-1", 1, rebooted.reconcileToken);
    assert.equal((await rebooted.reclaimControlled(30, 2, rebooted.reconcileToken)).released, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an unsuccessful reinspection never clears the partial-stop safety fence", async () => {
  for (const failure of ["throw", "workload", "stop-refused"] as const) {
    const dir = tempDir("desktop-reclaim-fence-");
    let partial = false;
    const manager = new DisplayManager(() => {}, dir, {
      now: Date.now, idleMs: 100, adopted: () => false,
      create: async index => ({ index, display: `:${index}`, executor: { invalidateElements() {} }, detection: {} }) as never,
      capture: async () => {
        if (partial && failure === "throw") throw new Error("inspection unavailable");
        return { processes: [], ...(partial && failure === "workload" ? { reason: "unknown workload" } : {}) };
      },
      stop: async () => {
        if (partial) return { stopped: false, retryable: true, reason: "process set changed" };
        partial = true;
        return { stopped: false, failed: true, reason: "partial stop" };
      },
    });
    try {
      await manager.ensure(30); revokeForReclaim(manager);
      assert.equal((await manager.reclaimControlled(30, 2, manager.reconcileToken)).released, false);
      assert.equal((await manager.reclaimControlled(30, 2, manager.reconcileToken)).released, false);
      await assert.rejects(manager.ensure(30), /inspection required/, failure);
      assert.equal(manager.resources().desktops[0]!.state, "failed");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test("a desktop whose start failed is tried again at the next call for it, after a pause; one whose stop went half way still is not (INV-2852)", async () => {
  // This suite uses 30. The parallel ownership suite writes a persistent lease for 31 under /tmp.
  const dir = tempDir("desktop-start-retry-");
  let clock = 1_000_000, creates = 0;
  const manager = new DisplayManager(() => {}, dir, {
    now: () => clock, idleMs: 60_000, adopted: () => false,
    create: async index => {
      creates += 1;
      if (creates === 1) throw new Error("start-display exited 1: Xvfb did not come up");
      return ({ index, display: `:${index}`, executor: { invalidateElements() {} }, detection: {} }) as never;
    },
    capture: async () => ({ processes: [] }),
    stop: async () => ({ stopped: true }),
  });
  try {
    await assert.rejects(manager.ensure(30), /Xvfb did not come up/);
    assert.equal(manager.resources().desktops.find(d => d.index === 30)!.state, "failed");
    // At once: the same failure is not hammered, and the answer says when it will be tried.
    await assert.rejects(manager.ensure(30), /Desktop 30 did not start \(start-display exited 1: Xvfb did not come up\); it is tried again in \d+ s/);
    clock += 10_000;
    // A wait with a known end, said as one (INV-2966): the host reads how long, not a broken box.
    await assert.rejects(manager.ensure(30), (error: unknown) => error instanceof DesktopStartCoolingError && error.retryAfterMs === START_RETRY_MS - 10_000);
    clock -= 10_000;
    assert.equal(creates, 1);
    clock += START_RETRY_MS;
    const desktop = await manager.ensure(30);
    assert.equal(desktop.index, 30);
    assert.equal(creates, 2);
    assert.equal(manager.resources().desktops.find(d => d.index === 30)!.state, "ready", "it is a desktop again, without boxd restarting");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
