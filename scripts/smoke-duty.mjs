// node --experimental-transform-types scripts/smoke-duty.mjs
// Always create a private Linux Box. The source and the recipient are local test fixtures.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { Worker, isMainThread, workerData } from "node:worker_threads";
import { join } from "node:path";
import { OutboxSender } from "../src/channels/outbox-sender.ts";
import { Outbox, outboundId } from "../src/host/outbox.ts";
import { BoxManager, defaultBoxConfig } from "../src/box/docker.ts";
import { skillsDir, toolsDir, workDir } from "../src/host/box-paths.ts";
import { SkillResidence, residenceActor, daemonLockProbe } from "../src/host/skill-residence.ts";
import { parseSkillFile, skillFrom } from "../src/host/skills.ts";
import { jobsTool } from "../src/host/jobs-tool.ts";
import { openEvalBox, assertDisposable } from "./lib/eval-box.mjs";
import { smokeHome } from "./smoke-target.mjs";

// Only this source guarantees consecutive IDs. Keep the pending set and effects in one
// transaction. The control plane must neither manufacture missing events nor deliver them.
const listener = String.raw`
import json, os, sqlite3, time
from pathlib import Path
os.chdir(Path(os.environ["LUMENBOX_TOOLS"]) / "state" / "builds")
Path("watch.pid").write_text(str(os.getpid()))
db = sqlite3.connect("consumer.db")
db.executescript("""
create table if not exists pending(id integer primary key);
create table if not exists effects(id integer);
""")
report = Path("progress.json")
while True:
    time.sleep(.15)
    source = json.loads(Path("source").read_text())
    if source is None:
        report.unlink(missing_ok=True)
        continue
    with db:
        done = db.execute("select coalesce(max(id),0) from effects").fetchone()[0]
        for n in source["live"] + source["history"]:
            if n > done:
                db.execute("insert or ignore into pending values (?)", (n,))
        while db.execute("select 1 from pending where id=?", (done+1,)).fetchone() and not Path("hold").exists():
            done += 1
            db.execute("insert into effects values (?)", (done,))
            db.execute("delete from pending where id=?", (done,))
        first = db.execute("select min(id) from pending").fetchone()[0]
    sample = dict(service="builds", source=source["head"], processed=done, observedAt=int(time.time()*1000))
    sample["nextCheckBy"] = sample["observedAt"] + 3000
    if first is not None:
        sample["nextReceived"] = first
    Path("sample.tmp").write_text(json.dumps(sample))
    Path("sample.tmp").replace(report)
`;

// A controlled destination accepts messages across two service instances. Only one of the lost receipts
// can be looked up. Keep the destination's independent audit separate from its API.
async function receipts(exec, state, home) {
  const path = join(home, "build-outbox.jsonl");
  const chatKey = "local:builds";
  const key = n => outboundId(chatKey, "event", "build-" + n);
  const adapter = {
    async sendToChat(_chat, text) {
      assert.match(text, /^[a-f0-9]{16}$/);
      await exec(`cd '${state}' && echo '${text}' >> audit`);
      if (text === key(1)) await exec(`cd '${state}' && echo '${text}' > lookup`);
      if (text !== key(3)) throw new Error("acknowledgement lost");
    },
  };
  let sender = new OutboxSender(new Outbox(path), console.log);
  const send = n => sender.send({ adapter, chatKey, text: key(n), purpose: { kind: "notice", eventReceipt: "build-" + n } });
  assert.equal((await send(1)).delivered, false);
  assert.equal((await send(2)).delivered, false);
  const restarted = new Outbox(path);
  sender = new OutboxSender(restarted, console.log);
  assert.equal(await sender.resume(() => adapter), 0);
  assert.equal((await send(3)).delivered, true);
  assert.equal(restarted.get(key(1)).uncertain, true);
  assert.equal(restarted.get(key(2)).uncertain, true);
  return async () => {
    // The replacement also has an outstanding notification to this destination.
    // The old acknowledgement must only settle its original event.
    assert.equal((await send(6)).delivered, false);
    const current = restarted.get(key(6));
    assert.equal(current.uncertain, true);
    const found = await exec(`cat '${state}/lookup'`);
    assert.equal(found, key(1));
    restarted.sent(found, "recipient-record-1");
    assert.equal((await send(1)).duplicate, true);
    assert.equal((await send(2)).delivered, false);
    assert.deepEqual(restarted.get(key(6)), current);
    assert.deepEqual(restarted.pending().map(row => row.id).sort(), [key(2), key(6)].sort());
    assert.deepEqual((await exec(`cat '${state}/audit'`)).split("\n"), [1, 2, 3, 6].map(key));
    console.log("PASS confirmed by lookup, unknown without proof, independent delivery, no duplicate");
  };
}

async function run(name, home) {
  assertDisposable(name);
  const manager = new BoxManager(defaultBoxConfig({ containerName: name }));
  let box = await manager.connect();
  const place = { kind: "docker" };
  const slug = "builds", root = skillsDir(place) + "/" + slug, state = toolsDir(place) + "/state/" + slug;
  async function declare(setting) {
    await exec(`cat > '${root}/SKILL.md' <<'SKILL'
---
description: Track build events
daemon: python3 scripts/watch.py
progress_report: offsets
${setting}
---
Watch the local stream.
SKILL`);
  }
  async function catalogue() {
    const result = skillFrom(slug, parseSkillFile(await exec(`cat '${root}/SKILL.md'`)), [], skillsDir(place));
    assert.ok(result.skill, result.problem);
    return [result.skill];
  }
  const host = () => new SkillResidence({
    client: () => box, skills: catalogue, place: () => ({ work: workDir(place), tools: toolsDir(place) }),
    kind: () => place.kind, boxes: () => [name], log: console.log,
  });
  if (!isMainThread) {
    const supervisor = host();
    supervisor.connected(name);
    await supervisor.reconcile(name);
    return;
  }
  // The entire supervisor lives in the worker. Wait for its exit before injecting
  // changes. Only the independent test driver and the Box survive between connects.
  async function connect() {
    const worker = new Worker(new URL(import.meta.url), { workerData: { name } });
    const [code] = await once(worker, "exit");
    assert.equal(code, 0);
  }
  async function exec(command) {
    const r = await box.exec(command);
    assert.equal(r.exit_code, 0, r.stderr);
    return r.stdout.trim();
  }
  async function inject(head, live = [], history = []) {
    const source = head === null ? null : { head, live, history };
    console.log("source", source);
    await exec(`cd '${state}' && echo '${JSON.stringify(source)}' > next && mv next source`);
  }
  async function check(progress, expected, first) {
    let view;
    for (let i = 0; i < 40; i++) {
      await delay(250);
      const out = await jobsTool({ action: "duty" }, {
        boxKind: place.kind, duty: { skills: await catalogue() }, offeredTools: [{ name: "read_file" }],
      }, box, () => false);
      view = JSON.parse(out.text).services[0];
      if (view.progress === progress && view.reportedBySkill?.nextReceived === first &&
          view.reportedBySkill?.processed === (progress === "unknown" ? undefined : expected.length)) break;
    }
    console.log("Jobs", view);
    assert.equal(view.process, "listed");
    assert.equal(view.progress, progress);
    assert.equal(view.reportedBySkill?.nextReceived, first);
    assert.equal(view.delivery, "unverified");
    if (progress === "gap_at_sample") {
      assert.deepEqual(view.missingAtSample, { first: expected.length + 1, last: first - 1 });
    } else assert.equal(view.missingAtSample, undefined);
    if (progress !== "unknown") assert.equal(view.reportedBySkill.processed, expected.length);
    // Read actual effects from a different connection. No unique index conceals duplicate work.
    const rows = await exec(`cd '${state}' && python3 -c 'import sqlite3,json; print(json.dumps([r[0] for r in sqlite3.connect("consumer.db").execute("select id from effects order by rowid")]))'`);
    console.log("effects", rows);
    assert.deepEqual(JSON.parse(rows), expected);
  }
  const jobs = async () => (await box.jobs()).jobs.filter(j => j.running && j.owner === residenceActor(slug));
  async function assertStopped() {
    for (let i = 0; i < 30 && (await jobs()).length; i++) await delay(200);
    assert.equal((await jobs()).length, 0);
    await exec(`export LUMENBOX_TOOLS='${toolsDir(place)}' && ${daemonLockProbe(slug)}`);
  }
  await exec(`mkdir -p '${root}/scripts' '${state}' && cat > '${root}/scripts/watch.py' <<'PY'
${listener}
PY`);
  await declare("mode: auto");
  await inject(1, [1]);
  await connect();
  await check("caught_up_at_sample", [1]);
  await inject(null);
  await check("unknown", [1]);
  await inject(3, [3, 3]);
  await check("gap_at_sample", [1], 3);
  // No host poll or active chat. Drop the live replay and retain only the persisted pending set.
  await inject(3);
  await declare("paused: true");
  await exec("touch /tmp/old-container");
  box = (await manager.up({ recreate: true })).client;
  await exec("test ! -e /tmp/old-container");
  await connect();
  assert.equal((await jobs()).length, 0);
  await declare("mode: auto");
  await connect();
  await check("gap_at_sample", [1], 3);
  await exec(`touch '${state}/hold'`);
  await inject(3, [], [2, 2]);
  await check("behind", [1], 2);
  await exec(`rm '${state}/hold'`);
  await check("caught_up_at_sample", [1, 2, 3]);
  await inject(4, [3, 4, 4]);
  await check("caught_up_at_sample", [1, 2, 3, 4]);
  assert.equal((await jobs()).length, 1);
  const reconcileReceipt = await receipts(exec, state, home);
  await declare("paused: true");
  await connect();
  assert.equal((await jobs()).length, 1);
  await declare("mode: off");
  await connect();
  await assertStopped();
  await inject(5, [5]);
  box = (await manager.up({ recreate: true })).client;
  await connect();
  assert.equal((await jobs()).length, 0);
  assert.equal(await exec(`cd '${state}' && python3 -c 'import sqlite3; print(sqlite3.connect("consumer.db").execute("select count(*) from effects").fetchone()[0])'`), "4");
  await declare("mode: auto");
  await connect();
  await check("caught_up_at_sample", [1, 2, 3, 4, 5]);
  // Freeze the disposable consumer after a sample with no lag. The old sample
  // cannot prove health, and an expired check must not cause a second launch.
  const pid = await exec(`cat '${state}/watch.pid'`);
  assert.match(pid, /^[1-9][0-9]+$/);
  await exec(`kill -STOP ${pid}`);
  await inject(6, [6]);
  await connect();
  await check("sample_overdue", [1, 2, 3, 4, 5]);
  assert.equal((await jobs()).length, 1);
  await declare("mode: observe");
  await connect();
  await assertStopped();
  await declare("mode: auto");
  await connect();
  await check("caught_up_at_sample", [1, 2, 3, 4, 5, 6]);
  console.log("PASS overdue while frozen, no competing job, explicit recovery");
  await inject(8, [8]);
  await check("gap_at_sample", [1, 2, 3, 4, 5, 6], 8);
  await reconcileReceipt();
  await check("gap_at_sample", [1, 2, 3, 4, 5, 6], 8);
  console.log("PASS old receipt settled only its event, independent consumer still reports the gap");
  console.log("PASS pause, stop by job ID, lock released, no revival after replacement");
  console.log("PASS gap, persisted buffer, paused replacement, duplicate replay, backlog and single consumer");
}

if (!isMainThread) {
  assert.equal(workerData.name, process.env.AGENTBOX_CONTAINER);
  await run(workerData.name);
} else {
  const scratch = smokeHome(process.env);
  delete process.env.AGENTBOX_TOKEN;
  delete process.env.AGENTBOX_CONTAINER;
  let ev;
  try {
    ev = await openEvalBox({ argv: ["--box", "create"], isolated: true });
    assert.ok(ev.created);
    await run(ev.name, scratch.home);
  } finally {
    try { await ev?.close(); } finally { scratch.close(); }
  }
}
