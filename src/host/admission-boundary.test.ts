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

function inventory(file: string, tree: Node) {
  const rows: string[] = [];
  function visit(node: Node, parent?: Node) {
    const method = isPropertyAccessExpression(node) ? node.name.text :
      isElementAccessExpression(node) && isStringLiteral(node.argumentExpression) ? node.argumentExpression.text : undefined;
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
    for (const path of program.getSourceFileNames()) {
      const file = relative(root, path).replaceAll("\\", "/");
      if (file.startsWith("../") || !file.endsWith(".ts") || file.endsWith(".test.ts") ||
          file.endsWith(".sweep.ts") || file.includes("/testing/") || file === "host/scenario.ts" || file === "evals/surface.ts") continue;
      const source = readFileSync(path, "utf8");
      if (!source.includes("sendFromUser") && !source.includes("admitFromUser")) continue;
      rows.push(...inventory(file, program.getSourceFile(path)!));
    }
    assert.deepEqual(rows.sort(), reviewed.slice().sort());
    snapshot.dispose();
  } finally { api.close(); }
});
