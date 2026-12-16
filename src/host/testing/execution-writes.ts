/**
 * The production AST supplies the sites. A site gets credit only for an actual
 * completed write at its own call expression and a tested restart of that disk image.
 * No source rewriting, line-number fixtures or per-site exemption list.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, relative } from "node:path";
import { API } from "typescript/unstable/sync";
import type { Node, SourceFile } from "typescript/unstable/ast";
import { isCallExpression, isIdentifier, isImportSpecifier, isPropertyAccessExpression, isStringLiteral } from "typescript/unstable/ast/is";

const root = join(import.meta.dirname, "../..");
// Scope is the durable execution state, including queue/ledger compaction. Also pick
// up new admission, execution and recovery modules without editing the tests.
const scope = /^(?:agents\/(?:bus|inbox|work-attention|routine-identity|turn-custody|turn-exit)|host\/(?:tasks|task-archive|task-progress-storage|pending-work|fork-events|fork-tool|routine-ledger|routine-runs(?:-live)?|schedule|work-governance|work-owed|event-intake|exceptions|job-watch(?:-host)?|deliveries|outbox|turn|request-settlement|work-executor|long-request|child-scope|goal-loop)|(?:agents|host)\/[^/]*(?:execution|recovery|admission|resume|replay)[^/]*)\.ts$/;
const writes = new Set(["archiveSettled", "appendLine", "appendLineDurably", "appendFileSync", "writeFileSync", "renameSync", "writeSync", "fsyncSync", "appendFile", "writeFile", "rename", "createWriteStream"]);
type Site = { id: string; file: string; line: number; first: number; last: number; method: string };

function inventory(file: string, tree: SourceFile) {
  const sites: Site[] = [];
  function visit(node: Node) {
    if (isImportSpecifier(node) && node.propertyName && writes.has(node.propertyName.text)) {
      assert.fail(file + ": expose the ledger writer directly for crash coverage");
    }
    if (isCallExpression(node)) {
      const expression = node.expression;
      function find(callee: Node) {
        if ((isIdentifier(callee) || isStringLiteral(callee)) && writes.has(callee.text)) {
          const start = tree.getLineAndCharacterOfPosition(node.getStart(tree));
          const end = tree.getLineAndCharacterOfPosition(expression.end);
          const line = start.line + 1, first = start.character + 1;
          const id = file + ":" + line + ":" + first + " " + callee.text;
          sites.push({ file, line, first, last: end.character + 1, method: callee.text, id });
        } else if (isPropertyAccessExpression(callee)) find(callee.name);
        else if (!isCallExpression(callee)) callee.forEachChild(find);
      }
      find(node.expression);
    }
    node.forEachChild(visit);
  }
  visit(tree);
  return sites;
}

export function executionWrites(): Site[] {
  const api = new API();
  try {
    const snapshot = api.updateSnapshot({ openProjects: [join(root, "..", "tsconfig.json")] });
    const program = snapshot.getProjects()[0]!.program;
    const sites = [];
    for (const path of program.getSourceFileNames()) {
      const file = relative(root, path).replaceAll("\\", "/");
      if (!scope.test(file) || /\.(?:test|sweep)\.ts$/.test(file)) continue;
      sites.push(...inventory(file, program.getSourceFile(path)!));
    }
    snapshot.dispose();
    assert.ok(sites.length > 0);
    return sites;
  } finally { api.close(); }
}

// A stack frame in the production ledger disambiguates two writers on one line.
// Match only the immediate caller (or its jsonl helper), never a bystander's frame.
export async function captureWrites(sites: Site[], cut: (site: string) => void, workload: () => Promise<void>) {
  const restore: (() => void)[] = [];
  const failures: unknown[] = [];
  let inside = false;
  try {
    for (const key of ["appendFileSync", "writeFileSync", "renameSync", "fsyncSync", "writeSync"] as const) {
      const original = fs[key];
      const observe = (...args: unknown[]) => {
        if (inside) return Reflect.apply(original, fs, args);
        inside = true;
        try {
          const result = Reflect.apply(original, fs, args);
          const frames = new Error().stack?.split("\n").slice(2) ?? [];
          const helper = frames[0]?.includes("/host/jsonl.ts:");
          const archive = helper && key === "appendFileSync" && frames[1]?.includes("/host/jsonl.ts:");
          const writer = archive ? "archiveSettled" : helper && key === "fsyncSync" ? "appendLineDurably" : helper && key === "appendFileSync" ? "appendLine" : key;
          const location = frames[archive ? 2 : helper ? 1 : 0]?.match(/\/src\/((?:agents|host)\/[^/]+\.ts):(\d+):(\d+)\)?$/);
          if (location) {
            const [, file, line, col] = location;
            const site = sites.find(s => s.file === file && s.method === writer && s.line === Number(line) && s.first <= Number(col) && s.last >= Number(col));
            if (site) {
              try { cut(site.id); } catch (error) { failures.push(error); }
            }
          }
          return result;
        } finally { inside = false; }
      };
      Object.assign(fs, { [key]: observe });
      restore.push(() => Object.assign(fs, { [key]: original }));
    }
    syncBuiltinESMExports();
    await workload();
    if (failures.length) throw failures[0];
  } finally {
    for (const undo of restore) undo();
    syncBuiltinESMExports();
  }
}
