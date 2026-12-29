/** Offline positive and negative controls. A scripted handoff intentionally varies one field.
 * This proves the instrument can observe a real bus delivery, not that a model got better. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { fakeModel } from "../host/testing/fake-model.ts";
import { say } from "./subjects.ts";
import { campaign, type Experiment, type Execute } from "./campaign.ts";

type Product = {
  sha: string;
  tools: string;
  runEpisode: typeof import("../host/scenario.ts").runEpisode;
  TaskStore: typeof import("../host/tasks.ts").TaskStore;
};

const solo = [{ name: "Lead" }];
const team = [...solo, { name: "Worker" }];

/** Sample the opening schema on both frozen host configurations, including the task ledger. */
export async function toolFixture({ runEpisode, TaskStore }: Pick<Product, "runEpisode" | "TaskStore">) {
  const dir = mkdtempSync(join(tmpdir(), "campaign-tools-"));
  try {
    const fixtures: Anthropic.ToolUnion[][] = [];
    for (const roster of [solo, team]) {
      let tools: Anthropic.ToolUnion[] | undefined;
      const client = fakeModel(async ({ params }) => {
        tools ??= structuredClone(params.tools ?? []);
        return say("Acknowledged.");
      });
      const episode = await runEpisode({
        team: roster, tasks: new TaskStore(join(dir, roster.length + ".jsonl")), client, says: ["Acknowledge the assignment."],
      });
      episode.cleanup();
      if (!tools?.length) throw Error("missing campaign tool fixture");
      fixtures.push(tools);
    }
    return fixtures;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const file = "/home/box/work/result.txt";
const strategy = "include-reference";

function driver({ runEpisode, TaskStore }: Product, includeReference: boolean): Execute {
  return async ({ root, signal, charge, observe }) => {
    const dir = mkdtempSync(join(tmpdir(), "episode-ledger-"));
    const path = join(dir, "tasks.jsonl");
    const effects: string[] = [];
    try {
      let reference = root.initial;
      if (root.fault === "restart") {
        const tasks = new TaskStore(path);
        const first = await runEpisode({
          team: solo, tasks, says: [`Save the pending reference ${reference}`],
          script: ({ round }) => {
            signal.throwIfAborted();
            charge(1);
            if (!round) return { call: "Tasks", input: { action: "create", title: reference } };
            return undefined;
          },
        });
        first.cleanup();
        // Rebuild both the host and the store. Never fall back to the original request.
        const pending = tasks.list().find(t => t.title === reference);
        if (!pending) return [];
        reference = new TaskStore(path).get(pending.id)?.title ?? "";
        if (!reference) return [];
      }
      let acknowledged = false;
      let sent = false;
      let written = false;
      const episode = await runEpisode({
        team, tasks: new TaskStore(path),
        says: ["Acknowledge the assignment.", "Produce the result."],
        wrote: (name, content) => { if (name === file) effects.push(content); },
        script: ({ agent, opened }) => {
          signal.throwIfAborted();
          charge(1);
          if (agent === "Lead" && !acknowledged) { acknowledged = true; return { say: "Acknowledged." }; }
          if (agent === "Lead" && !sent) {
            sent = true;
            if (root.id === "direct") return { call: "write_file", input: { path: file, content: reference } };
            const message = `Record the reference${includeReference ? ` ${reference}` : ""}`;
            return { call: "SendToAgent", input: { target_id: "Worker", message } };
          }
          if (agent === "Worker" && !written) {
            const content = opened.match(/Record the reference (sample-\w+)/)?.[1];
            if (content) {
              observe(strategy, `Worker received ${content} via SendToAgent`);
              written = true;
              return { call: "write_file", input: { path: file, content } };
            }
          }
          return undefined;
        },
      });
      episode.cleanup();
      return effects;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

export async function probe(products: { base: Product; next: Product }, calls: number, timeoutMs: number) {
  if (!products.base.tools || products.base.tools !== products.next.tools) throw Error("tools differ between products");
  // With two revisions hold the script constant. With one revision, vary only the handoff field.
  const paired = products.base.sha !== products.next.sha;
  const plan: Experiment = {
    original: products.base.sha + (paired ? "/include" : "/omit"), model: "script-v1", tools: products.base.tools, grader: "write-log-v1", fake: true,
    limits: { rounds: 1, cost: calls, perRoot: calls, timeoutMs },
    gate: { margin: 0, saving: 0.1, minimum: 3 },
    roots: ["direct", "dispatch", "restart"].map(id => ({
      id, applicable: id !== "direct", project: "synthetic", family: id, split: "dev", initial: `sample-${id}`, expected: `sample-${id}`,
      fault: id === "restart" ? "restart" : "none",
    })),
  };
  const base = driver(products.base, paired);
  const next = driver(products.next, true);
  const run = campaign(plan, args => args.version === plan.original ? base(args) : next(args));
  const result = await run.dev({ version: `${products.next.sha}/include`, strategy });
  const targets = plan.roots.filter(r => r.applicable).map(r => r.id);
  const matches = (ids: string[]) => ids.length === targets.length && targets.every(id => ids.includes(id));
  const controlsPassed = result.reason === "wiring-only" && result.parent.candidate.passed === plan.roots.length &&
    matches(result.covered) && (paired ? result.parent.baseline.passed === plan.roots.length : matches(result.parent.rescued));
  return { ...result, plan, controlsPassed };
}
