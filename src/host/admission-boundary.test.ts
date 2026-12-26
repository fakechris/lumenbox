import { test } from "node:test";
import assert from "node:assert/strict";
import { join, relative } from "node:path";
import { readFileSync } from "node:fs";
import { API } from "typescript/unstable/sync";
import type { Node } from "typescript/unstable/ast";
import { SyntaxKind } from "typescript/unstable/ast";
import {
  isCallExpression, isElementAccessExpression, isIdentifier, isImportDeclaration, isImportSpecifier,
  isNamedImports, isNoSubstitutionTemplateLiteral, isObjectLiteralExpression,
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
  "host/orchestrator.ts synthetic resumeOf resumeSelection",
  "host/orchestrator.ts synthetic resumeOf resumeSelection",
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

// A verifier may check a seal but must never mint one. Direct named imports
// keep re-exports, namespace imports and aliases out of these exceptions.
// Review new issuance sites even when the file already authenticates callers.
const issuers: Record<string, number> = {
  "cli.ts": 2, "web/server.ts": 2, "web/person-actions.ts": 1, "web/send-message.ts": 1,
  "host/scenario.ts": 1, "testing/admission.ts": 1,
};

function principalImports(file: string, tree: Node) {
  const expected = file === "agents/bus.ts" ? "issuedHere" :
    file === "agents/execution-ref.ts" ? "VerifiedPrincipal" : issuers[file] ? "personRoot" : undefined;
  let calls = 0;
  function visit(node: Node, parent?: Node) {
    if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) {
      const name = node.text.replaceAll("\\", "/").split(/[?#]/)[0]!;
      if (/(^|\/)principal-root(?:\.[jt]s)?$/.test(name)) {
        assert.ok(expected && parent && isImportDeclaration(parent), file + ": unreviewed principal import");
        const clause = parent.importClause, bindings = clause?.namedBindings;
        assert.ok(!clause?.name && bindings && isNamedImports(bindings), file + ": named principal imports only");
        const imports = bindings.elements.map(item => [item.propertyName?.text ?? item.name.text, item.name.text]);
        assert.deepEqual(imports, [[expected, expected]], file + ": only the reviewed principal binding may be imported");
      }
      if (/(^|\/)testing\/admission(?:\.[jt]s)?$/.test(name))
        assert.ok(file.includes("/testing/"), file + ": test credentials are for fixtures only");
    }
    if (isIdentifier(node) && node.text === "personRoot" && parent && !isImportSpecifier(parent)) {
      assert.ok(parent && isCallExpression(parent) && parent.expression === node, file + ": do not alias or re-export the principal issuer");
      calls++;
    }
    node.forEachChild(child => visit(child, node));
  }
  visit(tree);
  assert.equal(calls, issuers[file] ?? 0, file + ": review each human issuer call");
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
          file.endsWith(".sweep.ts")) continue;
      const source = readFileSync(path, "utf8");
      if (file !== "agents/principal-root.ts" && (issuers[file] || /principal-root|personRoot|testing\/admission|\\[ux]/.test(source)))
        principalImports(file, program.getSourceFile(path)!);
      if (file.includes("/testing/")) continue;
      if (!/sendFromUser|admitFromUser|deliverSystem/.test(source)) continue;
      rows.push(...inventory(file, program.getSourceFile(path)!, systems));
    }
    assert.deepEqual(rows.sort(), reviewed.slice().sort());
    const expected = Object.entries({
      // fork-recovery: the restart sweep's note for a fork it dropped is that fork's report (fork-report.ts); `keepDropped` sends
      // its reminder, the host's own text, only while the request it is for has the focus.
      "host/fork-recovery.ts": 2, "host/fork-tool.ts": 6, "host/orchestrator.ts": 3, "host/execution-handoff.ts": 1,
      // job-watch-host: a job's end whose starter is no longer at the request goes to the request's owner, under that request
      // (a notice with nothing to act with when it is set aside; dropped when it is over). The text is the host's own job note.
      "host/job-watch-host.ts": 1, "host/scenario.ts": 2, "host/task-attention.ts": 1, "host/tools.ts": 2,
      "web/approval-answer.ts": 3, "web/secret-requests.ts": 3, "web/server.ts": 3,
    }).flatMap(([file, count]) => Array<string>(count).fill(file));
    assert.deepEqual(systems.sort(), expected.sort(), "review every new system delivery");
    snapshot.dispose();
  } finally { api.close(); }
});
