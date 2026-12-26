import { fixtureAdmission } from "../testing/admission.ts";
/**
 * A box's own skill that brings its own tool, on the real stack with a scripted model (docs/43, INV-2746): the bus,
 * the registry, the routine runner and the host's set-up accounting (`attachOrgSkills` on a personal installation)
 * are the real ones; the box is a directory here, its skills read by the real loader and its commands — the host's
 * check lines and the agent's own bash — run by a real shell over it.
 *
 * 2026-12-05: a box rebuilt over its volume lost a command-line tool its skill used, and 26 timed runs went by with
 * nothing telling the agent; the skill was the box's own, so nothing checked it at all.
 */

import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { AgentBus } from "../agents/bus.ts";
import { conversationIdle } from "../agents/conversation-idle.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { DOCKER_WORK } from "./box-paths.ts";
import { ORG_SKILL_SETUP_LEDGER } from "./org-skill-setup.ts";
import { attachOrgSkills } from "./org-skill-sync.ts";
import { OrgSkills } from "./org-skills.ts";
import { runRoutine } from "./scenario-routine.ts";
import { runEpisode, type Script } from "./scenario.ts";
import { loadSkills, type SkillsLoad } from "./skills.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** The box's work directory is `volume`: a path is mapped into it, and a command runs in a real shell with the path put in. */
function volumeBox(volume: string) {
  const at = (path: string) => join(volume, path.slice(DOCKER_WORK.length));
  const exec = async (command: string) => {
    try {
      return { stdout: execSync(command.replaceAll(DOCKER_WORK, volume), { stdio: "pipe", shell: "/bin/sh" }).toString(), stderr: "", exit_code: 0, timed_out: false };
    } catch (error) {
      return { stdout: "", stderr: String((error as { stderr?: Buffer }).stderr ?? ""), exit_code: (error as { status?: number }).status ?? 1, timed_out: false };
    }
  };
  const listDir = async (path: string) => ({ path, entries: readdirSync(at(path), { withFileTypes: true }).map(entry => ({ name: entry.name, type: entry.isDirectory() ? "directory" : "file" })) });
  const readFile = async (path: string) => ({ content: readFileSync(at(path), "utf8") });
  return { exec, listDir, readFile, downloadFile: async (path: string) => ({ base64: readFileSync(at(path)).toString("base64") }), writeFile: async () => ({}) };
}

test("a box's own skill declares its tool: rebuilt over the volume without it, the next timed run is told the install line, runs it, the check passes and the line is gone (INV-2746)", { timeout: 60_000 }, async () => {
  const home = tempDir("agentbox-own-skill-home-");
  const volume = tempDir("agentbox-own-skill-volume-");
  // The box's own skill, as an agent or a template would leave it: the example tool, its install and its check; no sign-in.
  const fixture = join(import.meta.dirname, "fixtures", "org-skill-hello");
  const skillDir = join(volume, "skills", "hello-cli");
  for (const dir of ["scripts", "vendor"]) mkdirSync(join(skillDir, dir), { recursive: true });
  for (const file of ["scripts/install.sh", "scripts/hello", "vendor/hello"]) cpSync(join(fixture, file), join(skillDir, file));
  writeFileSync(join(skillDir, "SKILL.md"), readFileSync(join(fixture, "SKILL.md"), "utf8").replace("name: Hello tool", "name: Hello CLI").replace(/^sign_in.*\n|^signed_in.*\n/gm, ""));
  const binary = join(volume, ".lumenbox", "tools", "bin", "hello");
  const box = volumeBox(volume);

  let registryOf: AgentRegistry | undefined;
  let loaded: SkillsLoad = { skills: [], problems: [], read: false };
  const read = async (): Promise<SkillsLoad> => {
    loaded = await loadSkills(box, [], `${DOCKER_WORK}/skills`, host.orgSkillRoot("box"));
    return loaded;
  };
  const host = {
    registry: {
      listBoxes: () => [{ id: "box", name: "box" }], boxById: () => undefined, tryGet: () => ({}), boxOf: () => ({ id: "box" }),
      readTranscript: (agentId: string, conversation?: string) => registryOf?.readTranscript(agentId, conversation) ?? [],
    },
    boxClientById: () => box,
    skillsFor: () => ({ refresh: read, readFresh: read }),
    orgSkillRoot: (_: string): import("./skills.ts").OrgSkillRoot | undefined => undefined,
    boxConnected: (_: string): void => {}, busNoted: (_: unknown): void => {}, turnOpening: async (): Promise<void> => {},
  };
  // A personal installation: no organisation, no library, no consent to give.
  const { setup, check } = attachOrgSkills(host, new OrgSkills(home, { mode: () => "single-machine" }), () => {}, { setupLedger: join(home, ORG_SKILL_SETUP_LEDGER) });
  let looked: Promise<void> = Promise.resolve();

  // Installed some time ago, by the agent, as its skill says; the box connects and its checks pass.
  assert.equal((await box.exec(`cd '${DOCKER_WORK}/skills/hello-cli' && export LUMENBOX_WORK='${DOCKER_WORK}' LUMENBOX_TOOLS='${DOCKER_WORK}/.lumenbox/tools' && sh scripts/install.sh`)).exit_code, 0);
  await check("box");
  assert.ok(existsSync(binary));

  const systems: { routine: boolean; system: string }[] = [];
  const script: Script = ({ system, messages }) => {
    const last = JSON.stringify(messages.at(-1)?.content ?? "");
    const fresh = !last.includes("tool_result");
    const routine = JSON.stringify(messages).includes("[scheduled]");
    if (fresh) systems.push({ routine, system });
    const owed = /not installed — install it with `([^`]+)`/.exec(system)?.[1];
    if (owed !== undefined && fresh) return { call: "bash", input: { command: owed }, saying: "Installing the Hello tool first." };
    if (owed !== undefined) return { say: "Hello is installed again; the report follows." };
    return { say: "Signed-in user: ann. Nothing else to report." };
  };
  const result = await runEpisode({
    team: [{ name: "Ada" }], says: [], script, maxRounds: 50,
    // The agent's bash is the box's shell: its install lands in the volume.
    shell: async command => box.exec(command),
    skills: () => loaded.skills,
    onBusEvent: event => { if (event.type === "turn_finished") looked = setup.noteTurn(event); },
    drive: async ({ bus, registry, frontId, say }: { bus: AgentBus; registry: AgentRegistry; frontId: string; say: (line: string) => Promise<void> }) => {
      registryOf = registry;
      const timedRun = async () => {
        await runRoutine({
          registry, bus, usage: { spentByTurns: () => 0 },
          prompt: (who, text, options) => registry.withContext(who, options.conversation ?? "main", async () => {
            bus.sendFromUser(who, text, fixtureAdmission(options));
            await bus.runExclusive(who, { userDriven: true, conversation: options.conversation ?? "main" });
          }),
          settleIn: (agentId, conversation) => conversationIdle(bus, agentId, conversation),
        }, { agent: frontId, prompt: "[scheduled] hello-report: say who Hello says is signed in.", slug: "hello-report",
          run: { id: "timed", routineSlug: "hello-report", key: "hello-report", conversation: "routine/hello-report", trigger: "window", state: "taken" } });
        await looked;
        await host.skillsFor().refresh();
      };
      await say("who am I signed in as at Hello?");
      // The image is updated and the box rebuilt over the same id and volume; the tool, outside what the image keeps or not, is gone. It connects again.
      rmSync(binary);
      host.boxConnected("box");
      for (let waited = 0; !loaded.skills.some(skill => skill.setupDue !== undefined); waited += 10) {
        assert.ok(waited < 10_000, "the host checked the box's own skill when it connected");
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      await timedRun();
      assert.ok(existsSync(binary), "the agent ran the install line in the timed run, and the tool is back in the volume");
      await timedRun();
    },
  });
  try {
    assert.deepEqual(systems.map(entry => entry.routine), [false, true, true]);
    assert.doesNotMatch(systems[0]!.system, /Set-up this box's own skills/, "installed: nothing owed");
    assert.match(systems[1]!.system, /\*\*Set-up this box's own skills are missing\.\*\*/, "after the rebuild the timed run's index says so");
    assert.ok(systems[1]!.system.includes(`**Hello CLI** (\`${DOCKER_WORK}/skills/hello-cli/SKILL.md\`): not installed — install it with \`cd '${DOCKER_WORK}/skills/hello-cli' && export LUMENBOX_WORK='${DOCKER_WORK}' LUMENBOX_TOOLS='${DOCKER_WORK}/.lumenbox/tools' && mkdir -p "$LUMENBOX_TOOLS/state/hello-cli" && sh scripts/install.sh\``), "the install line, as the host would run it");
    assert.doesNotMatch(systems[1]!.system, /the person agreed|agree hello-cli/, "the box's own skill asks nobody to agree");
    assert.doesNotMatch(systems[2]!.system, /Set-up this box's own skills|install it with/, "the check passed after the run, and the line is gone");
    assert.equal(result.observations.filter(entry => entry.kind === "call" && entry.name === "bash").length, 1);
    // A timed run is nobody's turn: nothing was written down as told. The episode closed with the check passing.
    const ledger = existsSync(join(home, ORG_SKILL_SETUP_LEDGER)) ? readFileSync(join(home, ORG_SKILL_SETUP_LEDGER), "utf8") : "";
    assert.doesNotMatch(ledger, /"kind":"told"/);
    assert.ok(existsSync(dirname(binary)));
  } finally {
    result.cleanup();
  }
});
