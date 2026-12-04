/**
 * The home's volume past 85% / 95% (INV-2338): an Admin is told on the People pane, in red past 95% with a log
 * line, a member is never shown it, and below 85% there is nothing to show.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DiskWatch, type StatfsLike } from "./disk-watch.ts";
import { peopleRoute, type PeopleDeps } from "../web/people-routes.ts";
import { Principals } from "./principals.ts";
import { InviteStore } from "../web/invite-store.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** A volume of 1000 blocks of 4 KiB with `percent` of what a writer can reach in use. */
const volume = (percent: number): StatfsLike => ({ bsize: 4096, blocks: 1000, bfree: 1000 - percent * 10, bavail: 1000 - percent * 10 });

test("past 85% an Admin is told, past 95% in red with a log line, and a member never sees it", async () => {
  const home = tempDir("agentbox-disk-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  try {
    mkdirSync(join(home, "agents", "a1"), { recursive: true });
    writeFileSync(join(home, "agents", "a1", "conversation.jsonl"), "x".repeat(300_000));
    writeFileSync(join(home, "messages.jsonl"), "x".repeat(20_000));
    let percent = 50;
    const lines: string[] = [];
    const watch = new DiskWatch(home, { statfs: () => volume(percent), log: line => lines.push(line) });
    let refused = false;
    const deps = {
      principals: new Principals(), invites: new InviteStore(), refusedAdmin: () => refused, callerId: () => undefined,
      freshSignIn: () => ({ ok: true }), lastActive: () => new Map(), doorType: () => undefined, boxesOf: () => ({ held: 0, quota: null }),
      disk: () => watch.notice(),
    } as unknown as PeopleDeps;
    const pane = async () => (await peopleRoute("GET /api/people", deps))!;
    const shown = async () => ((await pane()).body as { disk?: { level: string; percent: number; freeBytes: number; largest: { name: string; bytes: number }[] } }).disk;

    await watch.check();
    assert.equal(await shown(), undefined, "below 85% there is nothing to show");
    assert.equal(lines.length, 0);

    percent = 86;
    await watch.check();
    const warn = await shown();
    assert.deepEqual([warn?.level, warn?.percent, warn?.freeBytes], ["warn", 86, 140 * 4096]);
    assert.deepEqual(warn?.largest.map(entry => entry.name), ["agents", "messages.jsonl"], "what takes the room, largest first");
    assert.ok(warn!.largest[0]!.bytes >= 300_000);
    assert.ok(!lines.some(line => line.includes("writes will start failing")), "a warning is not the critical line");

    percent = 96;
    await watch.check();
    assert.equal((await shown())?.level, "critical");
    assert.equal(lines.filter(line => line.includes("96% full") && line.includes("writes will start failing")).length, 1, "the log says so");
    await watch.check();
    assert.equal(lines.filter(line => line.includes("writes will start failing")).length, 1, "once per crossing, not every reading");

    refused = true; // a member: the pane is an Admin's, so the reading never reaches them
    assert.deepEqual(await pane(), { status: 0, body: undefined });
    refused = false;

    percent = 60;
    await watch.check();
    assert.equal(await shown(), undefined, "back under 85%, the notice is gone");
    assert.ok(lines.at(-1)?.includes("back under 85%"));

    const broken = new DiskWatch(home, { statfs: () => { throw new Error("ENOSYS"); }, log: line => lines.push(line) });
    assert.equal(await broken.check(), undefined, "a volume that cannot be read is not called full");
    assert.ok(lines.at(-1)?.includes("cannot read the volume"));
  } finally {
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
