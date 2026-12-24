/**
 * The production AST supplies the sites. A site gets credit only for an actual
 * completed write at its own call expression and a tested restart of that disk image.
 * No source rewriting, line-number fixtures or per-site exemption list.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { API } from "typescript/unstable/sync";
import type { Node, SourceFile } from "typescript/unstable/ast";
import { isClassDeclaration, isClassExpression, isCallExpression, isIdentifier, isImportSpecifier, isPropertyAccessExpression, isStringLiteral } from "typescript/unstable/ast/is";

import { otherWriters } from "./other-writers.ts";

const root = join(import.meta.dirname, "../..");
const writes = new Set(["archiveSettled", "appendLine", "appendLineDurably", "appendFileSync", "writeFileSync", "renameSync", "writeSync", "fsyncSync", "appendFile", "writeFile", "rename", "createWriteStream"]);
type Site = { scope: string; id: string; file: string; line: number; first: number; last: number; method: string };

export function inventory(file: string, tree: SourceFile) {
  const sites: Site[] = [];
  const aliases = new Map<string, string>();
  function imports(node: Node) {
    if (isImportSpecifier(node) && node.propertyName && writes.has(node.propertyName.text))
      aliases.set(node.name.text, node.propertyName.text);
    node.forEachChild(imports);
  }
  imports(tree);
  function visit(node: Node, scope = "module") {
    if (isClassDeclaration(node) || isClassExpression(node)) {
      const name = node.name?.text ?? "anonymous@" + node.getStart(tree);
      scope = scope === "module" ? name : scope + "." + name;
    }
    if (isCallExpression(node)) {
      const expression = node.expression;
      function find(callee: Node) {
        if (isIdentifier(callee) || isStringLiteral(callee)) {
          const method = aliases.get(callee.text) ?? callee.text;
          if (!writes.has(method)) return;
          const start = tree.getLineAndCharacterOfPosition(node.getStart(tree));
          const end = tree.getLineAndCharacterOfPosition(expression.end);
          const line = start.line + 1, first = start.character + 1;
          const id = file + ":" + line + ":" + first + " " + method;
          sites.push({ scope, file, line, first, last: end.character + 1, method, id });
        } else if (isPropertyAccessExpression(callee)) find(callee.name);
        else if (!isCallExpression(callee)) callee.forEachChild(find);
      }
      find(node.expression);
    }
    node.forEachChild(child => visit(child, scope));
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
    const other = new Map(otherWriters);
    // Match scripts/arch-ratchet.mjs. A tsconfig exclusion cannot hide new production files.
    for (const entry of fs.readdirSync(root, { recursive: true, encoding: "utf8" })) {
      const file = entry.replaceAll("\\", "/");
      if (!file.endsWith(".ts") || /(^|\/)(testing|fixtures)\/|\.(?:test|sweep|d)\.ts$/.test(file)) continue;
      const tree = program.getSourceFile(join(root, entry));
      assert.ok(tree, file + ": production file missing from TypeScript project");
      const found = inventory(file, tree);
      const reviewed = other.get(file);
      if (!reviewed) {
        sites.push(...found);
        continue;
      }
      const counts = new Map<string, number>();
      for (const {method} of found) counts.set(method, (counts.get(method) ?? 0) + 1);
      const methods = [...counts.keys()].sort().map(m => counts.get(m) === 1 ? m : m + ":" + counts.get(m));
      assert.equal(methods.join(" "), reviewed, file + ": changed persistence needs a restart witness or explicit review");
      other.delete(file);
    }
    snapshot.dispose();
    assert.deepEqual([...other.keys()], [], "obsolete exclusions must be removed");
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
          // The production call is the first frame outside the helper file, however many of its own functions the helper goes through.
          const location = (helper ? frames.find(frame => !frame.includes("/host/jsonl.ts:")) : frames[0])?.match(/.*\/src\/(.+\.ts):(\d+):(\d+)\)?$/);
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
