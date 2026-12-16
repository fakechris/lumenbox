import { test } from "node:test";
import assert from "node:assert/strict";
import { join, relative } from "node:path";
import { readFileSync } from "node:fs";
import { API } from "typescript/unstable/sync";
import type { Node } from "typescript/unstable/ast";
import { SyntaxKind } from "typescript/unstable/ast";
import {
  isCallExpression, isElementAccessExpression, isIdentifier, isObjectLiteralExpression,
  isPropertyAccessExpression, isPropertyAssignment, isSpreadAssignment, isStringLiteral,
} from "typescript/unstable/ast/is";

// This is a review inventory, never runtime authorization. The evidence at a call
// site must survive a rename, formatting change or unrelated comment. A new caller,
// including a second call in a reviewed file, needs its own admission review.
const reviewed = [
  "agents/bus.ts delegate options",
  "evals/surface.ts synthetic",
  "host/scenario.ts",
  "agents/bus.ts host:fork",
  "host/child-scope.ts host:orchestrate childAdmission",
  "host/fork-pause.ts host:fork",
  "host/fork-tool.ts host:fork childAdmission",
  "host/fork-tool.ts host:fork childAdmission",
  "host/goal-gate.ts synthetic goal toolScope",
  "host/goal-loop.ts synthetic goal",
  "host/improve.ts synthetic toolScope",
  "host/job-watch-host.ts host:jobs synthetic",
  "host/orchestrator.ts synthetic resumeOf",
  "host/orchestrator.ts synthetic resumeOf",
  "host/orchestrator.ts delegate admissionFields",
  "host/urgent-hold.ts host:fork",
];

function inventory(file: string, tree: Node, systems: string[]) {
  const rows: string[] = [];
  function visit(node: Node, parent?: Node) {
    const method = isPropertyAccessExpression(node) ? node.name.text :
      isElementAccessExpression(node) && isStringLiteral(node.argumentExpression) ? node.argumentExpression.text : undefined;
    if (method === "deliverSystem") {
      assert.ok(parent && isCallExpression(parent) && parent.expression === node, file + ": system delivery cannot be aliased");
      systems.push(file);
    }
    if (method === "sendFromUser" || method === "admitFromUser") {
      assert.ok(parent && isCallExpression(parent) && parent.expression === node, file + ": do not alias an admission method");
      const options = parent.arguments[2];
      assert.ok(options, file + ": missing admission source");
      const facts = [file];
      if (method === "admitFromUser") facts.push("delegate");
      if (isIdentifier(options)) facts.push(options.text);
      else {
        assert.ok(isObjectLiteralExpression(options), file + ": show the admission evidence at the boundary");
        const properties = options.properties.filter(isPropertyAssignment);
        for (const name of ["origin", "synthetic", "goal", "resumeOf", "toolScope"]) {
          const field = properties.find(p => isIdentifier(p.name) && p.name.text === name);
          if (!field || isIdentifier(field.initializer) && field.initializer.text === "undefined") continue;
          if (name === "origin" && isStringLiteral(field.initializer)) facts.push(field.initializer.text);
          else if (name !== "synthetic" || field.initializer.kind === SyntaxKind.TrueKeyword) facts.push(name);
        }
        for (const p of options.properties) {
          if (isSpreadAssignment(p) && isCallExpression(p.expression) && isIdentifier(p.expression.expression)) {
            facts.push(p.expression.expression.text);
          }
        }
      }
      rows.push(facts.join(" "));
    }
    node.forEachChild(child => visit(child, node));
  }
  visit(tree);
  return rows;
}

test("every production user admission exposes its reviewed source and execution evidence", () => {
  const root = join(import.meta.dirname, ".."), api = new API();
  try {
    const snapshot = api.updateSnapshot({ openProjects: [join(root, "..", "tsconfig.json")] });
    const program = snapshot.getProjects()[0]!.program;
    const rows: string[] = [];
    const systems: string[] = [];
    for (const path of program.getSourceFileNames()) {
      const file = relative(root, path).replaceAll("\\", "/");
      if (file.startsWith("../") || !file.endsWith(".ts") || file.endsWith(".test.ts") ||
          file.endsWith(".sweep.ts") || file.includes("/testing/")) continue;
      const source = readFileSync(path, "utf8");
      if (file !== "testing/admission.ts") {
        assert.ok(!source.includes("/testing/admission.ts"), file + ": test credentials are for fixtures only");
        if (source.includes("principal-root") && !["agents/bus.ts", "agents/execution-ref.ts"].includes(file)) {
          assert.ok(["cli.ts", "host/scenario.ts", "web/server.ts", "web/mcp-tools.ts", "web/mcp-goal-tools.ts",
            "web/person-actions.ts", "web/send-message.ts"].includes(file), file + ": review this new principal issuer");
        }
      }
      if (!/sendFromUser|admitFromUser|deliverSystem/.test(source)) continue;
      rows.push(...inventory(file, program.getSourceFile(path)!, systems));
    }
    assert.deepEqual(rows.sort(), reviewed.slice().sort());
    const expected = Object.entries({
      "host/fork-recovery.ts": 1, "host/fork-tool.ts": 6, "host/orchestrator.ts": 3, "host/execution-handoff.ts": 1,
      "host/scenario.ts": 2, "host/task-attention.ts": 1, "host/tools.ts": 2,
      "web/approval-answer.ts": 3, "web/secret-requests.ts": 1, "web/server.ts": 4,
    }).flatMap(([file, count]) => Array<string>(count).fill(file));
    assert.deepEqual(systems.sort(), expected.sort(), "review every new system delivery");
    snapshot.dispose();
  } finally { api.close(); }
});
