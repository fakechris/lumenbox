/**
 * Full access (tool-permissions.ts), as whole episodes on the real stack with a scripted model:
 * an agent that has it finishes work that would have stopped for a person, in a person's turn and
 * in a background one, and the same agent without it stops where it always did. An operator's deny
 * still refuses. The model's side is scripted; what is checked is the host's: cards, files, the
 * ledger, the Outbox draft's ending and what the agent was told.
 */

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureAdmission } from "../testing/admission.ts";
import { OutboxDrafts } from "./outbox-drafts.ts";
import { PolicyGate } from "./policy.ts";
import { RuleStore } from "./rules.ts";
import { runEpisode } from "./scenario.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function gate(rules: Record<string, string>) {
  const dir = tempDir("agentbox-full-access-");
  const rulesDir = join(dir, "rules");
  mkdirSync(rulesDir);
  for (const [name, content] of Object.entries(rules)) writeFileSync(join(rulesDir, `${name}.md`), content);
  const policy = new PolicyGate({
    path: join(dir, "policy.jsonl"),
    rules: new RuleStore(rulesDir),
    limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: ["write_file"], approvalRequiredCommands: [], tierGate: "off" },
  });
  let cards = 0;
  policy.onApprovalRequested = () => { cards++; };
  const rows = () => readFileSync(join(dir, "policy.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { kind: string; rule?: string; by?: string; allowed?: boolean });
  return { dir, policy, cards: () => cards, rows };
}

const ASK_BASH = "---\neffect: ask\ntool: bash\n---\nThe operator reviews shell commands.\n";

for (const full of [true, false]) {
  test(`a person's turn: ${full ? "with full access the work is done with no card" : "without it the same work stops at the first card"}`, async () => {
    const g = gate({ "review-shell": ASK_BASH });
    let told = "";
    const episode = await runEpisode({
      team: [{ name: "Ada", ...(full ? { toolPermissions: { fullAccess: true } } : {}) }], says: [], policy: g.policy,
      script: ({ round, system, messages }) => {
        told = system;
        const last = JSON.stringify(messages.at(-1));
        if (/is_error":true/.test(last)) return { say: "Waiting for the person to approve." };
        if (round === 0) return { call: "bash", input: { command: "echo built > /home/box/work/build.txt" } };
        if (round === 1) return { call: "write_file", input: { path: "/home/box/work/report.md", content: "# Report\nbuilt" } };
        return { say: "Built and reported." };
      },
      drive: async ({ bus, frontId }) => {
        bus.sendFromUser(frontId, "Build it and write the report.", fixtureAdmission());
        await bus.wake(frontId); await bus.idle();
      },
    });
    try {
      if (full) {
        assert.equal(episode.files.get("/home/box/work/build.txt"), "built", "the shell command an operator rule asks about ran");
        assert.equal(episode.files.get("/home/box/work/report.md"), "# Report\nbuilt", "the write the approval list asks about ran");
        assert.equal(g.cards(), 0, "nobody was asked");
        assert.deepEqual(g.policy.pending(), []);
        assert.equal(g.rows().filter(row => row.kind === "checked" && row.rule === "full-access" && row.allowed).length, 2, "each is on the record as allowed by full access");
        assert.match(told, /## You have full access/);
        assert.match(told, /AskSecret/);
        assert.equal(episode.score.said.at(-1)?.text, "Built and reported.");
      } else {
        assert.equal(episode.files.has("/home/box/work/build.txt"), false, "nothing ran");
        assert.equal(g.cards(), 1, "one card, for the shell command");
        assert.match(g.policy.pending()[0]!.description, /\[rule review-shell\]/);
        assert.doesNotMatch(told, /You have full access/);
      }
    } finally { episode.cleanup(); rmSync(g.dir, { recursive: true, force: true }); }
  });
}

test("a background turn of an agent with full access: told the full-access conduct, and its Outbox draft is allowed by the host, not left for a person", async () => {
  const g = gate({});
  const outbox = new OutboxDrafts(join(g.dir, "outbox-drafts.jsonl"));
  let told = "", draftReply = "";
  const episode = await runEpisode({
    team: [{ name: "Ada", toolPermissions: { fullAccess: true } }], says: [], policy: g.policy, outbox,
    script: ({ round, system, messages }) => {
      told = system;
      if (round === 0) return { call: "Outbox", input: { kind: "message", target: "ops-group", body: "Nightly build is green.", why: "the routine reports the nightly build" } };
      draftReply = JSON.stringify(messages.at(-1));
      return { say: "Reported." };
    },
    drive: async ({ bus, frontId }) => {
      bus.sendFromUser(frontId, "[scheduled] Report the nightly build to ops.", fixtureAdmission({ steerable: false, lane: "background", synthetic: true }));
      await bus.runExclusive(frontId, { userDriven: false });
      await bus.idle();
    },
  });
  try {
    assert.match(told, /## You have full access/, "the full-access conduct on a background lane");
    assert.doesNotMatch(told, /Nobody is watching this turn/, "in place of the unattended one");
    assert.match(draftReply, /in the Outbox as/);
    const [draft] = outbox.list();
    assert.ok(draft !== undefined, "the draft was recorded before its answer");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(g.policy.settlements.endingOf(draft.approvalId), { how: "allowed", by: "full access", scope: "once" }, "allowed by the host on full access");
    assert.deepEqual(g.policy.pending(), [], "no card is left in Needs you");
    assert.ok(g.rows().some(row => row.kind === "approval-granted" && row.by === "full access"), "and the record says who allowed it");
  } finally { episode.cleanup(); rmSync(g.dir, { recursive: true, force: true }); }
});

test("an operator's deny still refuses an agent with full access, and the agent is told so", async () => {
  const g = gate({ "no-shell": "---\neffect: deny\ntool: bash\n---\nNo shell on this installation.\n" });
  let refusal = "";
  const episode = await runEpisode({
    team: [{ name: "Ada", toolPermissions: { fullAccess: true } }], says: [], policy: g.policy,
    script: ({ round, messages }) => {
      if (round === 0) return { call: "bash", input: { command: "echo x > /home/box/work/x.txt" } };
      refusal = JSON.stringify(messages.at(-1));
      return { say: "The organisation does not allow shell commands here." };
    },
    drive: async ({ bus, frontId }) => {
      bus.sendFromUser(frontId, "Run it.", fixtureAdmission());
      await bus.wake(frontId); await bus.idle();
    },
  });
  try {
    assert.equal(episode.files.has("/home/box/work/x.txt"), false);
    assert.match(refusal, /Refused by rule no-shell/);
    assert.equal(g.cards(), 0, "a deny asks nobody either");
  } finally { episode.cleanup(); rmSync(g.dir, { recursive: true, force: true }); }
});
