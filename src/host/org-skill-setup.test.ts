/**
 * What an agent is told of a required skill's set-up, per failure episode (INV-2744): a tool that
 * was installed and told of can be gone after a box is rebuilt over the same id and volumes, and the
 * agent must hear it again, once.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ORG_SKILL_SETUP_LEDGER, OrgSkillSetup, linesDigest } from "./org-skill-setup.ts";
import type { SkillSetup } from "./skills.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const SETUP: SkillSetup = { install: { run: "sh scripts/install.sh", check: "test -x tool" } };
const SKILL = { slug: "hello-tool", setup: SETUP };

/** A box whose install check answers what `box.installed` says, or does not answer at all when `box.up` is false. */
function harness(ledger: string | undefined) {
  const box = { installed: false, up: true, checks: 0 };
  const setup = new OrgSkillSetup(ledger, {
    client: () => ({ exec: async () => { box.checks++; if (!box.up) throw new Error("connection refused"); return { exit_code: box.installed ? 0 : 1 }; } }),
    place: () => ({ work: "/home/box/work", root: "/home/box/work/.lumenbox/org-skills", tools: "/home/box/work/.lumenbox/tools" }),
    personOpened: () => true,
    boxOf: () => "b1",
    mayConsent: () => true,
    log: () => {},
  });
  const sync = () => setup.check("b1", [SKILL]);
  /** A person's turn: what the index carries for the skill, then the turn ends. */
  const turn = async () => {
    const said = setup.due("b1", SKILL);
    await setup.noteTurn({ type: "turn_finished", agentId: "a1" });
    return said;
  };
  return { box, setup, sync, turn };
}

const told = (ledger: string) => readFileSync(ledger, "utf8").trim().split("\n").map(line => JSON.parse(line) as { kind?: string; episode?: number }).filter(line => line.kind === "told" || line.kind === "passed").map(line => `${line.kind}:${line.episode}`);

test("a told skill whose check fails again after it passed is said again, once per failure; one not reachable opens nothing", async () => {
  const ledger = join(tempDir("agentbox-org-skill-setup-"), ORG_SKILL_SETUP_LEDGER);
  const { box, setup, sync, turn } = harness(ledger);
  await sync(); // not agreed: nothing runs
  assert.equal(box.checks, 0);
  assert.equal(await setup.answer("b1", "hello-tool", true, "p-ann", "chat"), true);

  // Episode 1: not installed at the first check; said once, in the person's turn, and not in the next.
  assert.match((await turn()) ?? "", /install it with `.*sh scripts\/install\.sh`/);
  await sync();
  assert.equal(await turn(), undefined, "still failing, same episode: not said again");

  // Installed: the check passes, the episode is over. The checks still run on every sync though it was told.
  box.installed = true;
  const before = box.checks;
  await sync();
  assert.equal(box.checks, before + 1, "a told skill's check line runs on every sync");
  assert.equal(await turn(), undefined);

  // The box is unreachable: nothing is known, no episode opens, nothing is said.
  box.up = false;
  box.installed = false;
  await sync();
  assert.equal(await turn(), undefined, "an unreachable box opens no episode");

  // Rebuilt: reachable, and the tool is gone. Episode 2: said again, once.
  box.up = true;
  await sync();
  assert.match((await turn()) ?? "", /install it with `/, "the check flipped from passing to failing: the agent is told again");
  await sync();
  assert.equal(await turn(), undefined, "once per episode");

  // Passes, then fails again: episode 3, told again once.
  box.installed = true;
  await sync();
  box.installed = false;
  await sync();
  assert.match((await turn()) ?? "", /install it with `/);
  assert.equal(await turn(), undefined);
  assert.deepEqual(told(ledger), ["told:1", "passed:1", "told:2", "passed:2", "told:3"]);

  // A restarted host reads the ledger: episode 3 is open and told, so a still-failing check says nothing; a pass and a failure say it again.
  const again = harness(ledger);
  await again.sync();
  assert.equal(await again.turn(), undefined, "a restart does not repeat what this episode already said");
  again.box.installed = true;
  await again.sync();
  again.box.installed = false;
  await again.sync();
  assert.match((await again.turn()) ?? "", /install it with `/);
  assert.deepEqual(told(ledger).slice(-2), ["passed:3", "told:4"]);
});

test("a sign-in still owed does not hide an install that is gone: the install check failing after it passed is a new episode", async () => {
  const ledger = join(tempDir("agentbox-org-skill-setup-"), ORG_SKILL_SETUP_LEDGER);
  const withSignIn: SkillSetup = { ...SETUP, signIn: { name: "Hello", start: "hello login", check: "test -s session" } };
  const skill = { slug: "hello-tool", setup: withSignIn };
  let installed = false;
  const setup = new OrgSkillSetup(ledger, {
    // Only the install check can pass: the person never signs in.
    client: () => ({ exec: async (command: string) => ({ exit_code: command.includes("test -x tool") && installed ? 0 : 1 }) }),
    place: () => ({ work: "/home/box/work", root: "/home/box/work/.lumenbox/org-skills", tools: "/home/box/work/.lumenbox/tools" }),
    personOpened: () => true, boxOf: () => "b1", mayConsent: () => true, log: () => {},
  });
  const turn = async () => { const said = setup.due("b1", skill); await setup.noteTurn({ type: "turn_finished", agentId: "a1" }); return said; };
  await setup.check("b1", [skill]);
  assert.equal(await setup.answer("b1", "hello-tool", true, "p-ann", "chat"), true);
  assert.match((await turn()) ?? "", /install it with .*then offer the Hello sign-in/);
  installed = true;
  await setup.check("b1", [skill]);
  assert.equal(await turn(), undefined, "the sign-in is still owed, and was said in this episode");
  installed = false; // rebuilt
  await setup.check("b1", [skill]);
  assert.match((await turn()) ?? "", /install it with `/, "the install that passed and now fails is said again");
  assert.deepEqual(told(ledger), ["told:1", "passed:1", "told:2"]);
});

test("a ledger written before episodes: its told lines read as an episode already over, so a failure now is said", async () => {
  const ledger = join(tempDir("agentbox-org-skill-setup-"), ORG_SKILL_SETUP_LEDGER);
  const digest = linesDigest(SETUP);
  appendFileSync(ledger, [
    { kind: "consent", at: "2026-11-30T10:00:00Z", box: "b1", slug: "hello-tool", digest, version: 1, agreed: true, by: "p-ann", via: "chat" },
    { kind: "told", at: "2026-11-30T10:05:00Z", box: "b1", slug: "hello-tool", digest, agent: "a1" },
    { at: "2026-11-29T10:05:00Z", box: "b1", slug: "hello-tool" },
  ].map(line => JSON.stringify(line)).join("\n") + "\n");
  const { setup, sync, turn } = harness(ledger);
  assert.equal(setup.consent("b1", "hello-tool", digest), "agreed", "the consent is read as before");
  await sync();
  assert.match((await turn()) ?? "", /install it with `/, "an old told line does not hold back a failure now");
  assert.equal(await turn(), undefined);
  assert.deepEqual(told(ledger), ["told:undefined", "told:1"]);
});
