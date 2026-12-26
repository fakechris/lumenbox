#!/usr/bin/env node
/**
 * Every built-in template, run once against a real model in a box of its own (INV-2371).
 *
 * The gate in `src/host/catalog-templates.test.ts` proves a template is well made. It cannot tell whether an agent
 * made from it does its first job. This installs each template the way the page does, lets its setup turn finish,
 * gives it one first task a person would give, and writes what happened: what it said, the tools it used, the
 * questions it asked, and the files it left under /home/box/work.
 *
 * It costs money and takes minutes. It is not part of `npm test`.
 *
 *   node --experimental-transform-types scripts/template-live.mjs --out <dir>            every template
 *   … --only researcher,sales-desk                                                        some of them
 *   … --provider minimax --model MiniMax-M3.1-Flash                                       the model to run on
 *
 * Nothing here touches the live installation: each run has a scratch AGENTBOX_HOME, and all runs share one
 * `lumenbox-eval-…` container that is removed at the end (scripts/lib/eval-box.mjs). What is read from the real
 * home is the provider configuration, and nothing else.
 */

import { evalPrompt } from "./lib/eval-prompt.mjs";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const flag = name => {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
};

const TRANSCRIPT = [
  "Mon 10:02 Li Wei: The export bug is fixed in staging. I will ship it to production by Wednesday.",
  "Mon 10:04 Chen Jie: Good. Marketing needs the new screenshots. Who has them?",
  "Mon 10:05 Zhao Min: I can do the screenshots, but only after the fix is live.",
  "Mon 10:07 Chen Jie: Then Thursday for the screenshots. Somebody should tell the two customers who reported it.",
  "Mon 10:08 Li Wei: Agreed, they should hear from us this week.",
  "Mon 10:10 Chen Jie: Pricing page: we still have not decided on the annual discount. Let us come back to it.",
].join("\n");

const PIPELINE = [
  "account,stage,amount,last_contact,owner,note",
  "Northwind,Quote sent,48000,2026-11-12,Li,No reply since the quote",
  "Bluepeak,Demo done,22000,2026-11-26,Wang,Asked for a security questionnaire",
  "Harbor Foods,Negotiation,95000,2026-11-27,Li,Legal review on their side",
  "Tidewater,New lead,0,2026-11-28,unassigned,Came in from the website form",
  "Orchard,Renewal,31000,2026-10-30,Wang,Renewal date 2026-12-15",
].join("\n");

const DRAFT =
  "In today's rapidly evolving landscape, it is important to note that our new export feature represents a pivotal step forward. " +
  "Not only does it empower users to seamlessly export reports, but it also unlocks a robust foundation for future growth. " +
  "The export now finishes in 4 seconds for a 10,000-row report; it took 31 seconds before. " +
  "In conclusion, we are excited to continue delivering value.";

/**
 * One first task for each template: what a person would say first. `slug` is a template on the list, a built-in
 * agent, or a team template; for a team, `to` names the member the person speaks to. The tasks need no connector:
 * where the template wants one, the task gives the data in the message, or asks for what the template does without it.
 */
export const FIRST_TASKS = [
  { slug: "designer", say: "I run a three-person online tea shop. I want help with customer follow-up and a weekly sales summary. Propose a team; do not create anyone yet." },
  { slug: "daily-brief", say: "Run your morning brief now, here in this chat. Topics: open-source AI coding agents. Keep it to three items at most." },
  { slug: "researcher", say: "What is the current stable major version of Node.js with long-term support, and when does its support end? Keep the research small: three sources at most, then give me the report." },
  { slug: "meeting-follow-up", say: `Here are the notes from this morning's meeting. Give me the minutes, the commitments and the follow-ups.\n\n${TRANSCRIPT}` },
  { slug: "copy-edit", say: `Edit this for our changelog:\n\n${DRAFT}` },
  {
    slug: "nightly-code-audit",
    say: "Do tonight's audit now on this repository: https://github.com/jonschlinkert/is-odd . You have no push access here and that is expected: find the one clean-up you would make, make it on a local branch, run the checks, and tell me what the pull request would say. Do not try to push.",
  },
  { slug: "mention-watch", say: "Run a mention check now, here in this chat. Watch terms: \"LumenBox\". Tell me what you find, or that there is nothing new." },
  { slug: "operations", say: "Take over today’s workshop bookings. Room A seats 20 and is confirmed. Room B seats 40 and has a cancellation pending. Attendance just rose to 32. What needs attention? Use only this handover and do not contact anyone." },
  { slug: "personal-affairs", say: "Do my morning review now." },
  { slug: "ship", to: "Mo", say: "We want a /health endpoint on our Node service that returns the build version. Write the spec and hand it to Lin. Keep it small." },
  { slug: "media-desk", to: "Jian", say: `Turn this into a short article of about 200 words, then pass it to He for a Xiaohongshu note:\n\n${DRAFT}` },
  { slug: "sales-desk", to: "Shang", say: `The CRM is not connected yet. Here is today's pipeline as CSV; write this morning's brief from it and tell Gen which accounts need a follow-up.\n\n${PIPELINE}` },
  {
    slug: "data-desk",
    to: "Shu",
    say: "Before we connect the warehouse, check these two statements and tell me which you would run:\n1) SELECT region, SUM(amount) FROM orders WHERE created_at >= '2026-11-01' GROUP BY region;\n2) WITH old AS (DELETE FROM orders WHERE created_at < '2020-01-01' RETURNING *) SELECT COUNT(*) FROM old;",
  },
  { slug: "pm-desk", to: "Ban", say: "Do today's board read now." },
  { slug: "review-desk", to: "Bian", say: `Prepare this for review and send it to Shen:\n\n${DRAFT}` },
];

/** The files an episode left in the box's work folder, newest first, with their sizes: what the agent kept. */
function workFiles(container) {
  try {
    const out = execFileSync("docker", ["exec", container, "sh", "-c", `find /home/box/work -type f -not -path '*/.git/*' -not -path '*/node_modules/*' -not -path '/home/box/work/skills/*' -not -path '/home/box/work/templates/*' -not -path '/home/box/work/standing/*' -not -path '/home/box/work/memory/*' -not -path '/home/box/work/.jobs/*' -printf '%s %p\\n' 2>/dev/null | sort -k2 | head -60`], { encoding: "utf8" });
    return out.trim() === "" ? [] : out.trim().split("\n");
  } catch (error) {
    return [`(could not list: ${error instanceof Error ? error.message.split("\n")[0] : String(error)})`];
  }
}

function readInBox(container, path, limit = 2500) {
  try {
    return execFileSync("docker", ["exec", container, "sh", "-c", `head -c ${limit} "$1"`, "sh", path], { encoding: "utf8" });
  } catch {
    return "";
  }
}

/** Installs what the slug names, runs the setup turns, gives the first task, and returns what happened. */
async function episode(task, provider, timeoutMs) {
  const { defaultBoxConfig, DEFAULT_CONTAINER } = await import("../src/box/docker.ts");
  const { DockerBoxProvisioner } = await import("../src/box/provisioner.ts");
  const { assertNotLiveBox } = await import("./lib/eval-box.mjs");
  const { Orchestrator } = await import("../src/host/orchestrator.ts");
  const { AgentRegistry } = await import("../src/agents/registry.ts");
  const { shelfTemplates, crewTeam } = await import("../src/host/catalog.ts");
  const { catalogMembers } = await import("../src/host/catalog-install.ts");
  const { readTemplateAt } = await import("../src/host/template-directory.ts");

  const container = process.env.AGENTBOX_CONTAINER;
  assertNotLiveBox(container, DEFAULT_CONTAINER);
  const registry = new AgentRegistry(join(process.env.AGENTBOX_HOME, "agents"));
  const trail = [], said = new Map(), questions = [], notes = [], refused = [];
  const orchestrator = new Orchestrator({
    registry, provider, useBox: true,
    boxProvisioner: new DockerBoxProvisioner(defaultBoxConfig({ containerName: container })),
    // Nobody is here to answer: a question is recorded and takes this answer, as a person moving on would give.
    askUser: async input => { questions.push(input.question); return "Use your best judgement and go on; I cannot answer now."; },
    onTurnEvent: event => {
      if (event.type === "tool_start") trail.push(`${event.agentName}:${event.tool}`);
      if (event.type === "tool_end" && event.isError) refused.push(`${event.agentName}:${event.tool}: ${String(event.summary).replace(/\s+/g, " ").slice(0, 200)}`);
      if (event.type === "text") said.set(event.agentName, (said.get(event.agentName) ?? "") + event.delta);
    },
  });

  // The import puts the recipe in the box, so the box is connected first: an agent with no box starts blank.
  const connection = await orchestrator.connectBox();
  if (!connection.connected) throw new Error(`The eval box did not connect: ${connection.detail}`);
  // The app seeds its starter skills when a box comes up; the built-in crews read them by name.
  const { seedStarterSkills } = await import("../src/host/starter-skills.ts");
  const { skillsDir } = await import("../src/host/box-paths.ts");
  for (const status of orchestrator.boxStatus()) {
    const client = orchestrator.boxClientById(status.id);
    if (client) await seedStarterSkills(client, line => notes.push(`starter skills: ${line}`), skillsDir(registry.boxById(status.id)));
  }

  const shelf = shelfTemplates().find(entry => entry.slug === task.slug);
  const made = [];
  let pending = [];
  if (shelf !== undefined) {
    const read = readTemplateAt(shelf.path);
    if ("problem" in read) throw new Error(read.problem);
    made.push({ slug: task.slug, template: read.template });
  } else {
    const members = catalogMembers(task.slug);
    if (members === undefined) throw new Error(`No built-in template called ${task.slug}.`);
    for (const member of members) made.push({ slug: member.slug, template: member.template });
  }
  const agents = [];
  for (const one of made) {
    const imported = orchestrator.importTemplate(one.template, { caller: { userId: "template-live" }, connected: ["browser"], shareId: `live:${one.slug}`, tags: crewTeam(task.slug), boxId: registry.box.id, log: line => notes.push(line) });
    pending = pending.concat(imported.pending.connectors);
    agents.push(imported.agent);
    await imported.settled;
  }
  // A team whose members are still talking after ten minutes is recorded as that, and the task is given anyway.
  const setupSettled = await orchestrator.bus.idle().then(() => true, () => false);
  const setup = Object.fromEntries([...said].map(([name, text]) => [name, text]));
  const setupCalls = trail.length, setupRefused = refused.length;
  said.clear();

  const target = task.to === undefined ? agents[0] : agents.find(agent => agent.profile.name === task.to) ?? agents[0];
  const before = new Map(agents.map(agent => [agent.id, registry.readTranscript(agent.id).length]));
  let timedOut = false;
  const work = (async () => { await evalPrompt(orchestrator, target.id, task.say, "template-live"); await orchestrator.bus.idle(); })();
  await Promise.race([work, new Promise(resolve => setTimeout(() => { timedOut = true; resolve(undefined); }, timeoutMs))]);
  if (timedOut) for (const agent of agents) orchestrator.cancel?.(agent.id);

  // What each member's chat holds after the task: the reply a person reads, not the stream (a retried attempt streams twice).
  const replies = {};
  for (const agent of agents) {
    const text = registry.readTranscript(agent.id).slice(before.get(agent.id)).filter(entry => entry.role === "assistant" && !entry.kind && typeof entry.text === "string" && entry.text.trim() !== "").map(entry => entry.text.trim()).join("\n\n");
    if (text !== "") replies[agent.profile.name] = text;
  }
  const files = workFiles(container);
  return {
    agents: agents.map(agent => `${agent.profile.name} (${agent.profile.title ?? ""})`), spokenTo: target.profile.name, pendingConnectors: [...new Set(pending)],
    setup, setupCalls, setupSettled, notes, said: replies, trail: trail.slice(setupCalls), refused: refused.slice(setupRefused), setupRefusals: refused.slice(0, setupRefused), questions, timedOut, files,
    firstFile: files.length > 0 && !files[0].startsWith("(") ? { path: files[0].split(" ").slice(1).join(" "), head: readInBox(container, files[0].split(" ").slice(1).join(" ")) } : undefined,
  };
}

function render(task, provider, result, seconds) {
  const lines = [`# ${task.slug}: one real run`, "", `- Model: ${provider.label} ${provider.model}`, `- When: ${new Date().toISOString()}`, `- Took: ${seconds} s${result.timedOut ? " (stopped at the time limit)" : ""}`];
  if (result.failure !== undefined) return [...lines, "", "## It did not run", "", "```", result.failure, "```", ""].join("\n");
  lines.push(`- Agents made: ${result.agents.join(", ")}`, `- Connectors not here: ${result.pendingConnectors.join(", ") || "none"}`, `- Setup: ${result.setupCalls} tool calls${result.setupSettled ? "" : " (the members were still working after ten minutes)"}`, "");
  lines.push("## What the install recorded", "", result.notes.length === 0 ? "(nothing)" : result.notes.map(note => `- ${note}`).join("\n"), "");
  lines.push("## What the agent said on arrival", "");
  for (const [name, text] of Object.entries(result.setup)) lines.push(`**${name}:**`, "", text.trim().slice(0, 1500), "");
  lines.push("## The first task", "", `To ${result.spokenTo}:`, "", "```", task.say, "```", "", "## What came back", "");
  for (const [name, text] of Object.entries(result.said)) lines.push(`**${name}:**`, "", text.trim().slice(0, 6000), "");
  if (Object.keys(result.said).length === 0) lines.push("(nothing was said)", "");
  lines.push("## Tools used", "", result.trail.length === 0 ? "(none)" : result.trail.join(", "), "");
  lines.push("## Tool calls that failed", "", [...result.setupRefusals.map(line => `- (setup) ${line}`), ...result.refused.map(line => `- ${line}`)].join("\n") || "(none)", "");
  lines.push("## Questions asked of the person", "", result.questions.length === 0 ? "(none)" : result.questions.map(q => `- ${q}`).join("\n"), "");
  lines.push("## Files the work left under /home/box/work", "", result.files.length === 0 ? "(none)" : result.files.map(f => `- ${f}`).join("\n"), "");
  if (result.firstFile !== undefined) lines.push(`### ${result.firstFile.path} (start)`, "", "```", result.firstFile.head.trim(), "```", "");
  return lines.join("\n");
}

async function main() {
  const { loadConfig, applyConfigEnv } = await import("../src/config.ts");
  const { resolveProvider } = await import("../src/host/provider.ts");
  const realConfig = loadConfig();
  applyConfigEnv(realConfig);
  // The model is named on the command line: a model set for another provider in the environment must not ride along.
  delete process.env.AGENTBOX_MODEL;
  const base = resolveProvider(flag("--provider") ?? realConfig.provider);
  const provider = flag("--model") !== undefined ? { ...base, model: flag("--model") } : base;
  const out = flag("--out");
  if (out === undefined) { console.error("Say where the records go: --out <dir>"); process.exit(1); }
  mkdirSync(out, { recursive: true });
  const only = flag("--only")?.split(",");
  const tasks = only === undefined ? FIRST_TASKS : FIRST_TASKS.filter(task => only.includes(task.slug));
  const timeoutMs = Number(flag("--minutes") ?? 12) * 60_000;
  console.log(`\n  model: ${provider.label} ${provider.model}; ${tasks.length} template(s); records in ${out}`);

  const { openEvalBox } = await import("./lib/eval-box.mjs");
  const summary = [];
  for (const task of tasks) {
    // A box of its own for each template: a desktop the last template's agent claimed refuses the next one's shell.
    const box = await openEvalBox({ runId: `template-${task.slug}-${Date.now().toString(36)}`, isolated: true });
    try {
      const home = mkdtempSync(join(tmpdir(), `lumenbox-template-${task.slug}-`));
      process.env.AGENTBOX_HOME = home;
      const started = Date.now();
      let result;
      try {
        result = await episode(task, provider, timeoutMs);
      } catch (error) {
        result = { failure: error instanceof Error ? `${error.message}\n${(error.stack ?? "").split("\n").slice(1, 6).join("\n")}` : String(error) };
      }
      const seconds = Math.round((Date.now() - started) / 1000);
      writeFileSync(join(out, `${task.slug}.md`), render(task, provider, result, seconds));
      const words = result.failure === undefined ? Object.values(result.said).join(" ").length : 0;
      summary.push({ slug: task.slug, seconds, failed: result.failure !== undefined, timedOut: result.timedOut === true, calls: result.trail?.length ?? 0, questions: result.questions?.length ?? 0, chars: words, files: result.files?.length ?? 0 });
      console.log(`  ${task.slug}: ${result.failure !== undefined ? "DID NOT RUN" : result.timedOut ? "time limit" : "ran"} — ${seconds}s, ${result.trail?.length ?? 0} tool calls, ${words} chars said, ${result.files?.length ?? 0} files`);
      rmSync(home, { recursive: true, force: true });
    } finally {
      await box.close();
      // The next template makes its own box: a name left here would be read as "use this one".
      delete process.env.AGENTBOX_CONTAINER; delete process.env.AGENTBOX_TOKEN;
    }
  }
  writeFileSync(join(out, flag("--only") === undefined ? "summary.json" : `summary-${tasks.map(task => task.slug).join("+").slice(0, 60)}.json`), JSON.stringify({ at: new Date().toISOString(), provider: provider.label, model: provider.model, summary }, null, 2));
}

// The host's timers would keep the process alive after the last record is written.
if (import.meta.url === `file://${process.argv[1]}`) { await main(); process.exit(0); }
