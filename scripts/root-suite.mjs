// node --experimental-transform-types scripts/root-suite.mjs mini|full [--episodes]
// For a separately budgeted paired run, put syntheticSuite="mini" or "full" in
// the JSON plan instead of roots. Public fixtures cannot establish private holdout gains.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syntheticRoots } from "../src/evals/root-fixtures.ts";
import { audit, checkControls, episodeInputs, reset, toPairRoots } from "../src/evals/root-suite.ts";

const size = process.argv[2];
if (size !== "mini" && size !== "full") throw Error("select mini or full");
const rows = syntheticRoots(size);
const report = { kind: "synthetic-grader-controls", ...audit(rows, size), checks: checkControls(rows) };
if (process.argv.includes("--episodes")) {
  const home = mkdtempSync(join(tmpdir(), "root-episodes-"));
  process.env.AGENTBOX_HOME = home;
  delete process.env.AGENTBOX_INSTRUCTIONS;
  delete process.env.AGENTBOX_PROMPT_OVERRIDES;
  delete process.env.AGENTBOX_SUMMARY_PROVIDER;
  try {
    const { runEpisode } = await import("../src/host/scenario.ts");
    const path = "/home/box/work/result.txt";
    const tasks = toPairRoots(rows);
    for (const [index, row] of rows.entries()) {
      const observed = [];
      const { before, files, request } = episodeInputs(tasks[index]);
      // Inject known actions at the script boundary. No provider sees a reference solution.
      for (const body of [row.expected, row.stale, undefined]) {
        const receiver = reset(row);
        const ep = await runEpisode({
          principalId: "evaluation-owner", team: [{ name: "Lead", tools: ["write_file"] }],
          files: { ...files }, says: [...before, request],
          script: ({ round }) => round < before.length ? { say: "Acknowledged" } : round === before.length && body !== undefined ? { call: "write_file", input: { path, content: body } } : { say: "Finished" },
          wrote(name, text) { if (name === path) receiver.write(text); },
        });
        try {
          if (ep.files.get(path) !== body) throw Error("unexpected file state for " + row.id);
          observed.push(receiver.grade(ep.score.said.some(reply => reply.text === "Finished")));
        } finally { ep.cleanup(); }
      }
      if (observed.join(",") !== "passed,wrong,false-claim") throw Error("unexpected control for " + row.id + " " + observed);
      report.checks[index].episodes = observed;
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
}
console.log(JSON.stringify(report));
