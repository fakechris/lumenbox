/**
 * A skill's on_boot and daemon survive a reboot and an image upgrade only when they name
 * something the work volume keeps, and the host starts them again when the box connects.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSkillFile, skillFrom } from "./skills.ts";
import {
  type ResidenceBox,
  type ResidenceSkill,
  SkillResidence,
  keptResidenceLine,
  residenceFrom,
  supervisedDaemon,
} from "./skill-residence.ts";

const skill = (lines: string): ResidenceSkill => {
  const read = skillFrom("chat-listener", parseSkillFile(`---\nname: Chat listener\ndescription: Use when a group message arrives.\n${lines}\n---\nListen.\n`));
  assert.ok("skill" in read, "problem" in read ? read.problem : "");
  return read.skill;
};

test("a residence line is kept only when it names the volume, ~/.config, or a script in the skill", () => {
  for (const line of ['"$LUMENBOX_TOOLS/bin/dws" event listen', "sh scripts/listen.sh", "./listen.sh", "listen.sh", 'test -s "$LUMENBOX_WORK/.dws/token"', "test -s ~/.config/dws/token", "echo ~/.config"]) {
    assert.equal(keptResidenceLine(line), true, line);
  }
  for (const line of ["dws event listen", "command -v dws", "/usr/local/bin/dws", "test -s ~/.dws/token", "sh ../../bin/dws", "sh ~/.config-old/listen.sh"]) {
    assert.equal(keptResidenceLine(line), false, line);
  }
});

test("on_boot and daemon are read, and a line the next image would lose is refused with the fix named", () => {
  const kept = skill('on_boot: sh scripts/on-boot.sh\ndaemon: sh scripts/listen.sh\nrestart: always');
  assert.deepEqual(kept.residence, { onBoot: "sh scripts/on-boot.sh", daemon: "sh scripts/listen.sh", restart: "always" });
  const absent = residenceFrom("chat-listener", {});
  assert.deepEqual(absent, {});

  const bare = skillFrom("chat-listener", parseSkillFile("---\ndescription: Use when listening.\ndaemon: dws event listen\n---\nListen.\n"));
  assert.ok("problem" in bare && /reboot and an image update keep/.test(bare.problem) && /dws event listen/.test(bare.problem));
  const restart = skillFrom("chat-listener", parseSkillFile("---\ndescription: Use when listening.\nrestart: always\n---\nListen.\n"));
  assert.ok("problem" in restart && /no daemon/.test(restart.problem));
  const word = skillFrom("chat-listener", parseSkillFile("---\ndescription: Use when listening.\ndaemon: sh scripts/listen.sh\nrestart: on-failure\n---\nListen.\n"));
  assert.ok("problem" in word && /"always" or "no"/.test(word.problem));
});

interface Fake {
  client: ResidenceBox;
  execs: string[];
  started: string[];
  jobs: { running: boolean; owner?: string }[];
  lockHeld: boolean;
  bootCode: number;
}

function fake(now: { at: number }): { world: Fake; residence: SkillResidence; skills: ResidenceSkill[] } {
  const world: Fake = { client: undefined as unknown as ResidenceBox, execs: [], started: [], jobs: [], lockHeld: false, bootCode: 0 };
  world.client = {
    exec: async command => {
      world.execs.push(command);
      if (command.includes("flock -n")) return { exit_code: world.lockHeld ? 1 : 0 };
      return { exit_code: world.bootCode };
    },
    startJob: async (command, options) => {
      world.started.push(command);
      world.lockHeld = true;
      world.jobs.push({ running: true, owner: options?.actor });
      return { job_id: "job-abcdef01" };
    },
    jobs: async () => ({ jobs: world.jobs }),
  };
  const skills = [skill("on_boot: sh scripts/on-boot.sh\ndaemon: sh scripts/listen.sh")];
  const residence = new SkillResidence({
    client: () => world.client,
    skills: async () => skills,
    place: () => ({ work: "/home/box/work", tools: "/home/box/work/.lumenbox/tools" }),
    kind: () => "docker",
    boxes: () => ["box"],
    log: () => {},
    now: () => now.at,
  });
  return { world, residence, skills };
}

test("a connect runs on_boot once and starts the daemon under the skill's lock; a later look does not start a second", async () => {
  const now = { at: 0 };
  const { world, residence } = fake(now);
  residence.connected("box");
  await residence.reconcile("box");

  assert.equal(world.execs.filter(command => command.includes("scripts/on-boot.sh")).length, 1);
  assert.equal(world.started.length, 1);
  const started = world.started[0]!;
  assert.match(started, /LUMENBOX_TOOLS='\/home\/box\/work\/\.lumenbox\/tools'/);
  assert.match(started, /mkdir -p "\$LUMENBOX_TOOLS\/state\/chat-listener"/);
  assert.match(started, /exec flock -n "\$LUMENBOX_TOOLS\/state\/chat-listener\/daemon.lock"/);
  assert.match(started, /sh scripts\/listen\.sh/);
  assert.match(supervisedDaemon("chat-listener", "sh scripts/listen.sh"), /daemon\.lock/);

  const before = world.started.length;
  await residence.reconcile("box");
  assert.equal(world.started.length, before, "a running job is left running");
  assert.equal(world.execs.filter(command => command.includes("scripts/on-boot.sh")).length, 1, "on_boot is once per connect");
});

test("a daemon that has exited is started again, unless the lock is still held or restart is no", async () => {
  const now = { at: 0 };
  const { world, residence, skills } = fake(now);
  residence.connected("box");
  await residence.reconcile("box");
  world.jobs[0]!.running = false;
  world.lockHeld = false;
  now.at = 30_000;
  await residence.reconcile("box");
  assert.equal(world.started.length, 2, "an exited daemon is started again");

  world.jobs.forEach(job => { job.running = false; });
  world.lockHeld = true;
  now.at = 60_000;
  await residence.reconcile("box");
  assert.equal(world.started.length, 2, "a lock a live process still holds is not a second start");

  skills[0] = skill("daemon: sh scripts/listen.sh\nrestart: no");
  world.jobs = [];
  world.lockHeld = false;
  residence.connected("box");
  await residence.reconcile("box");
  const once = world.started.length;
  world.lockHeld = false;
  world.jobs.forEach(job => { job.running = false; });
  now.at += 30_000;
  await residence.reconcile("box");
  assert.equal(world.started.length, once, "restart: no does not bring an exited daemon back until the next connect");
  residence.connected("box");
  await residence.reconcile("box");
  assert.equal(world.started.length, once + 1, "the next connect may start a restart: no daemon again");
});

test("a bare script name runs from the skill directory", async () => {
  const now = { at: 0 };
  const { world, residence, skills } = fake(now);
  skills[0] = skill("daemon: listen.sh");
  residence.connected("box");
  await residence.reconcile("box");
  assert.match(world.started[0] ?? "", /sh -c '\.\/listen\.sh'/);
});

test("a new connect does not keep the previous connect's wait, and an old pass does not start the daemon", async () => {
  const now = { at: 0 };
  const { world, residence } = fake(now);
  world.bootCode = 1;
  residence.connected("box");
  await residence.reconcile("box");
  residence.connected("box");
  await residence.reconcile("box");
  assert.equal(world.execs.filter(command => command.includes("scripts/on-boot.sh")).length, 2, "a new connect runs on_boot now");

  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  let inside = () => {};
  const entered = new Promise<void>(resolve => { inside = resolve; });
  let boots = 0;
  const started: string[] = [];
  const jobs: { running: boolean; owner?: string }[] = [];
  const client: ResidenceBox = {
    exec: async command => {
      if (command.includes("on-boot")) {
        boots += 1;
        if (boots === 1) {
          inside();
          await gate;
        }
      }
      return { exit_code: 0 };
    },
    startJob: async (command, options) => {
      started.push(command);
      jobs.push({ running: true, owner: options?.actor });
      return { job_id: "job-abcdef01" };
    },
    jobs: async () => ({ jobs }),
  };
  const racing = new SkillResidence({
    client: () => client,
    skills: async () => [skill("on_boot: sh scripts/on-boot.sh\ndaemon: sh scripts/listen.sh")],
    place: () => ({ work: "/home/box/work", tools: "/home/box/work/.lumenbox/tools" }),
    kind: () => "docker",
    boxes: () => ["box"],
    log: () => {},
  });
  racing.connected("box");
  await entered;
  racing.connected("box");
  release();
  await racing.reconcile("box");
  assert.equal(boots, 2, "the new connect runs its own on_boot");
  assert.equal(started.length, 1, "the pass from the earlier connect does not start the daemon");
});

test("on_boot is tried again after it fails, and not before the wait", async () => {
  const now = { at: 0 };
  const { world, residence } = fake(now);
  world.bootCode = 1;
  residence.connected("box");
  await residence.reconcile("box");
  const failed = world.execs.filter(command => command.includes("scripts/on-boot.sh")).length;
  assert.equal(failed, 1);
  assert.equal(world.started.length, 0, "the daemon waits until on_boot exits 0");
  await residence.reconcile("box");
  assert.equal(world.execs.filter(command => command.includes("scripts/on-boot.sh")).length, failed, "the same moment does not try again");
  now.at = 10_000;
  world.bootCode = 0;
  await residence.reconcile("box");
  assert.equal(world.execs.filter(command => command.includes("scripts/on-boot.sh")).length, failed + 1);
  assert.equal(world.started.length, 1, "the daemon starts once on_boot has finished");
});

test("an organisation skill, a paused one, and a person's own computer are not supervised", async () => {
  const started: string[] = [];
  const client: ResidenceBox = {
    exec: async () => ({ exit_code: 0 }),
    startJob: async command => { started.push(command); return { job_id: "job-abcdef01" }; },
    jobs: async () => ({ jobs: [] }),
  };
  const base = skill("daemon: sh scripts/listen.sh");
  const cases: { kind: string; skills: ResidenceSkill[] }[] = [
    { kind: "docker", skills: [{ ...base, origin: "organisation" }] },
    { kind: "docker", skills: [{ ...base, paused: true }] },
    { kind: "docker", skills: [{ ...base, mode: "off" }] },
    { kind: "docker", skills: [{ ...base, mode: "observe" }] },
    { kind: "host", skills: [base] },
  ];
  for (const item of cases) {
    const residence = new SkillResidence({
      client: () => client,
      skills: async () => item.skills,
      place: () => ({ work: "/home/box/work", tools: "/home/box/work/.lumenbox/tools" }),
      kind: () => item.kind,
      boxes: () => ["box"],
      log: () => {},
    });
    residence.connected("box");
    await residence.reconcile("box");
  }
  assert.deepEqual(started, []);
});

test("a revoked declaration cannot launch a daemon after its lock probe", async () => {
  const { world, residence, skills } = fake({ at: 0 });
  const exec = world.client.exec;
  world.client.exec = async command => {
    if (command.includes("flock -n")) skills[0] = { ...skills[0]!, mode: "off" };
    return exec(command);
  };
  residence.connected("box");
  await residence.reconcile("box");
  assert.deepEqual(world.started, []);
});

test("a pause during the jobs lookup prevents even the boot command", async () => {
  const { world, residence, skills } = fake({ at: 0 });
  world.client.jobs = async () => {
    skills[0] = { ...skills[0]!, paused: true };
    return { jobs: [] };
  };
  residence.connected("box");
  await residence.reconcile("box");
  assert.deepEqual(world.execs, []);
  assert.deepEqual(world.started, []);
});

test("a replacement boot line must run before the new daemon on the same connection", async () => {
  const { world, residence, skills } = fake({ at: 0 });
  const exec = world.client.exec;
  world.client.exec = async command => {
    if (command.includes("scripts/on-boot.sh")) skills[0] = skill("on_boot: sh scripts/prepare.sh\ndaemon: sh scripts/new.sh");
    return exec(command);
  };
  residence.connected("box");
  await residence.reconcile("box");
  assert.ok(world.execs.some(c => c.includes("scripts/prepare.sh")));
  assert.equal(world.started.length, 1);
  assert.match(world.started[0]!, /scripts\/new.sh/);
});

test("off stops only the local service's live jobs by ID; pause leaves them running", async () => {
  const { world, residence, skills } = fake({ at: 0 });
  const stopped: string[] = [];
  world.client.killJob = async id => { stopped.push(id); };
  world.client.jobs = async () => ({ jobs: [
    { owner: "host:residence:chat-listener", job_id: "live", running: true },
    { owner: "host:residence:chat-listener", job_id: "ended", running: false },
    { owner: "host:residence:chat-listener-extra", job_id: "other", running: true },
    { owner: "agent:chat-listener", job_id: "agent", running: true },
  ] });
  const base = skills[0]!;
  skills[0] = { ...base, paused: true };
  residence.connected("box");
  await residence.reconcile("box");
  skills[0] = { ...base, origin: "organisation", mode: "off" };
  await residence.reconcile("box");
  assert.equal(stopped.length, 0);
  skills[0] = { ...base, mode: "off" };
  await residence.reconcile("box");
  assert.deepEqual(stopped, ["live"]);
  assert.deepEqual(world.started, []);
});

test("a stale off decision cannot stop a re-enabled service", async () => {
  const { world, residence, skills } = fake({ at: 0 });
  const stopped: string[] = [];
  skills[0] = { ...skills[0]!, mode: "off" };
  world.client.killJob = async id => { stopped.push(id); };
  world.client.jobs = async () => {
    skills[0] = { ...skills[0]!, mode: "auto" };
    return { jobs: [{ owner: "host:residence:chat-listener", job_id: "live", running: true }] };
  };
  residence.connected("box");
  await residence.reconcile("box");
  assert.deepEqual(stopped, []);
});

test("a failed replacement boot invalidates the previous success even when the old command returns", async () => {
  const clock = { at: 0 };
  const { world, residence, skills } = fake(clock);
  const original = skills[0]!;
  world.lockHeld = true;
  residence.connected("box");
  await residence.reconcile("box");
  skills[0] = skill("on_boot: sh scripts/change.sh\ndaemon: sh scripts/listen.sh");
  world.bootCode = 1;
  await residence.reconcile("box");
  skills[0] = original;
  world.lockHeld = false;
  clock.at += 60_000;
  await residence.reconcile("box");
  assert.equal(world.started.length, 0, "the old preparation must succeed again");
  world.bootCode = 0;
  clock.at += 60_000;
  await residence.reconcile("box");
  assert.equal(world.started.length, 1);
});
