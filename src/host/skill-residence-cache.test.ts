import assert from "node:assert/strict";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { attachOrgSkills, type OrgSkillsHost } from "./org-skill-sync.ts";
import { OrgSkills } from "./org-skills.ts";
import { SkillCache } from "./skill-cache.ts";
import { residenceActor } from "./skill-residence.ts";

useTempDirCleanup();

for (const initial of ["auto", "off"]) test(`an unreadable catalogue cannot use cached ${initial} to act on a job`, async () => {
  let mode = initial, readable = true, interrupted = false;
  const actions: string[] = [];
  const cache = new SkillCache(() => ({
    listDir: async path => {
      if (!readable) throw new Error("directory unavailable");
      return { entries: path.endsWith("/watch") ? [] : [{ name: "watch", type: "directory" }] };
    },
    readFile: async () => ({ content: `---\ndescription: Watch events\nmode: ${mode}\ndaemon: sh scripts/watch.sh\n---\nWatch.\n` }),
  }));
  const box = {
    jobs: async () => {
      if (!interrupted) {
        interrupted = true;
        mode = initial === "off" ? "auto" : "off";
        readable = false;
      }
      return { jobs: initial === "off" ? [{ owner: residenceActor("watch"), running: true, job_id: "one" }] : [] };
    },
    exec: async () => ({ exit_code: 0 }),
    startJob: async () => { actions.push("start"); return { job_id: "two" }; },
    killJob: async () => { actions.push("stop"); },
  };
  const host = {
    registry: { boxById: () => ({ kind: "docker" }) },
    skillsFor: () => cache, boxClientById: () => box,
  } as unknown as OrgSkillsHost;
  const library = new OrgSkills(tempDir("residence-"), { mode: () => "single-machine" });
  const { residence } = attachOrgSkills(host, library, () => {});
  residence.connected("box");
  await residence.reconcile("box");
  assert.equal(cache.current().skills[0]?.mode, initial, "prompt cache retains the last successful load");
  assert.deepEqual(actions, []);
  readable = true;
  await residence.reconcile("box");
  assert.deepEqual(actions, []);
  mode = initial;
  await residence.reconcile("box");
  assert.deepEqual(actions, [initial === "off" ? "stop" : "start"]);
});
