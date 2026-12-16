import { join } from "node:path";
import { API } from "typescript/unstable/sync";
import type { Node } from "typescript/unstable/ast";
import { isCallExpression, isIdentifier, isPropertyAccessExpression, isIfStatement, isReturnStatement, isContinueStatement } from "typescript/unstable/ast/is";
import { register, recovery } from "./testing/execution-register.ts";

import assert from "node:assert/strict";
import { test } from "node:test";
import { executionWrites, inventory } from "./testing/execution-writes.ts";

type Writer = Pick<ReturnType<typeof executionWrites>[number], "file" | "scope" | "method">;
function check(sites: Writer[]) {
  const remaining = new Map<string, string[]>();
  for (const { file, scope, method } of sites) {
    const key = file + "#" + scope;
    if (!remaining.has(key)) remaining.set(key, []);
    remaining.get(key)!.push(method);
  }
  const states = new Map<string, string>();
  for (const [writer, methods, state, authority, recovery, dependency, continuation] of register) {
    assert.ok([state, authority, recovery, dependency, continuation].every(s => s.trim()));
    assert.equal(remaining.get(writer)?.sort().join(" "), methods, writer + ": review execution ownership");
    remaining.delete(writer);
    assert.equal(states.get(state) ?? authority, authority, state + ": conflicting terminal authority");
    states.set(state, authority);
  }
  assert.deepEqual([...remaining.keys()], [], "unregistered execution writer");
  return states.size;
}

test("execution state ownership covers each discovered writer, including additional writes in a known store", () => {
  const sites = executionWrites();
  console.log("Registered execution states", check(sites), "writer scopes", register.length, "write sites", sites.length);
  assert.throws(() => check([...sites, sites[0]!]), /review execution ownership/);
  assert.throws(() => check([...sites, { ...sites[0]!, scope: "UnknownWriter" }]), /unregistered execution writer/);
});

// Structural signals for routine control flow. A branch count is an upper
// estimate of decisions, never a count of proven independent authorities.
test("report routine control flow and reviewed recovery limits", () => {
  const api = new API();
  try {
    const snapshot = api.updateSnapshot({ openProjects: [join(import.meta.dirname, "../../tsconfig.json")] });
    const program = snapshot.getProjects()[0]!.program;
    // Scan inert fixtures in this very source file. Moving an existing write into
    // either form of class must change its registered owner even at equal counts.
    const example = (writeFileSync: () => void) => [
      class Named { save() { writeFileSync(); } },
      class { save() { writeFileSync(); } },
    ];
    assert.equal(example(() => assert.fail()).length, 2);
    const fixture = program.getSourceFile(import.meta.filename)!;
    const scopes = inventory("fixture", fixture).map(s => s.scope);
    assert.equal(scopes[0], "Named");
    assert.match(scopes[1]!, /^anonymous@/);
    const calls = new Map<string, number>();
    const branches: Record<string, number> = {};
    for (const name of ["schedule", "routine-runs-live", "routine-execution", "routine-runs"]) {
      const tree = program.getSourceFile(join(import.meta.dirname, name + ".ts"))!;
      let gates = 0;
      function visit(node: Node) {
        if (isIfStatement(node) && (isReturnStatement(node.thenStatement) || isContinueStatement(node.thenStatement))) gates++;
        if (isCallExpression(node)) {
          const fn = node.expression;
          const id = isIdentifier(fn) ? fn.text : isPropertyAccessExpression(fn) ? fn.name.text : "";
          if (["begin", "declined", "skip", "finish", "hold", "reviewRequired", "refusal", "standsDown"].includes(id))
            calls.set(id, 1 + (calls.get(id) ?? 0));
        }
        node.forEachChild(visit);
      }
      visit(tree);
      branches[name] = gates;
    }
    snapshot.dispose();
    const human = recovery.filter(([, release]) => release === "person");
    console.log("Routine lifecycle calls", Object.fromEntries(calls), "direct early exits", branches,
      "reviewed blockers", recovery.length, "person only", human.length,
      "terminal without automatic continuation", human.filter(([, , ends]) => ends).length);
    assert.equal(new Set(recovery.map(([cause]) => cause)).size, recovery.length);
  } finally { api.close(); }
});
