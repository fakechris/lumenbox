/**
 * A routine is offered every tool its own prompt tells it to call (INV-2974).
 *
 * The prompt a run opens with says "call NothingToSay" when there is nothing to report and "use SendRoutineMessage" for
 * a message; a routine that declares `allowed-tools` is offered only those, plus what the host adds. The two must agree,
 * or a run with nothing to say ends in prose that is delivered to the chat instead of in a deliberate silence.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { catalogDataDir } from "./catalog.ts";
import { listenerPrompt, routineToolScope, triggerPrompt } from "./routine-prompt.ts";
import { runRoutine, type RoutineRunHost } from "./routine-run.ts";
import { allowedToolsFrom, KNOWN_TOOL_NAMES } from "./skills.ts";
import { webhookPrompt } from "./webhooks.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** Every built-in routine on the list or in a team (not the kept legacy ones), with its frontmatter. */
function builtInRoutines(): { name: string; head: string }[] {
  const root = join(catalogDataDir(), "templates");
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter(path => /(^|\/)routines\/[^/]+\/SKILL\.md$/.test(path) && !path.startsWith("legacy/"))
    .map(path => ({ name: path, head: /^---\n([\s\S]*?)\n---/.exec(readFileSync(join(root, path), "utf8"))?.[1] ?? "" }));
}

const field = (head: string, key: string) => new RegExp(`^${key}:\\s*(.+)$`, "m").exec(head)?.[1]?.trim();

/** The prompt a routine opens with, as the host writes it for what starts it. */
function openingPrompt(head: string): string {
  const deliver = field(head, "deliver"), when = field(head, "deliver_when") as "always" | "changed" | undefined;
  if (field(head, "schedule") !== undefined) return triggerPrompt("X", "/skills/x/SKILL.md", "daily", deliver, undefined, when);
  return [listenerPrompt("X", "/skills/x/SKILL.md", { text: "hi", sender: "a", chatKey: "c" }), webhookPrompt({ skillName: "X", path: "/skills/x/SKILL.md", body: "{}" })].join("\n");
}

/** The tools a prompt tells the routine to call or use, by name. */
function toldToCall(prompt: string): string[] {
  return [...new Set([...prompt.matchAll(/\b(?:call|use)\s+`?([A-Z][A-Za-z]+)`?/g)].map(match => match[1]!))].filter(name => KNOWN_TOOL_NAMES.has(name));
}

test("every tool a built-in routine's prompt tells it to call is offered to it, and the template declares NothingToSay where it is told to stay silent (INV-2974)", () => {
  const routines = builtInRoutines().filter(routine => field(routine.head, "allowed-tools") !== undefined);
  assert.ok(routines.length >= 10);
  const silent: string[] = [];
  for (const routine of routines) {
    const declared = allowedToolsFrom(field(routine.head, "allowed-tools")!, KNOWN_TOOL_NAMES).tools;
    const told = toldToCall(openingPrompt(routine.head));
    for (const tool of told) assert.ok(routineToolScope(declared).includes(tool), `${routine.name}: its prompt tells it to call ${tool}, which it is not offered`);
    if (told.includes("NothingToSay")) {
      assert.ok(declared.includes("NothingToSay"), `${routine.name}: told to call NothingToSay, so its allowed-tools says so`);
      silent.push(routine.name.split("/").at(-2)!);
    }
  }
  // The seven the bug named; morning-affairs reports every run and is not told to stay silent.
  for (const slug of ["morning-brief", "mention-check", "due-commitments", "daily-security-posture", "nightly-audit", "morning-sales-brief", "friday-report"]) {
    assert.ok(silent.includes(slug), `${slug} is told to call NothingToSay`);
  }
  assert.ok(!silent.includes("morning-affairs"));
});

test("a run of a routine that declares allowed-tools is offered NothingToSay with them, as the host offers its own tools (INV-2974)", async () => {
  const registry = new AgentRegistry(join(tempDir("routine-scope-"), "agents"));
  const mia = registry.create({ name: "Mia" });
  let offered: readonly string[] | undefined;
  const host: RoutineRunHost = {
    registry,
    usage: { spentByTurns: () => 0 },
    bus: { workAttention: undefined, pauseOf: () => undefined, dropAdmissionsWhere: () => 0, isActive: () => false, heard: undefined } as never,
    prompt: async (_agent, _text, options) => { offered = options.toolScope; },
    settleIn: async () => {},
  };
  await runRoutine(host, { agent: mia.id, prompt: "[scheduled] brief", slug: "morning-brief", deliver: "dingtalk:c", toolScope: ["WebSearch", "WebFetch", "read_file"] });
  assert.ok(offered?.includes("NothingToSay"), `offered: ${offered?.join(", ")}`);
  assert.ok(offered?.includes("WebSearch") && !offered.includes("Fork"), "what it declared, and nothing it did not");
});
