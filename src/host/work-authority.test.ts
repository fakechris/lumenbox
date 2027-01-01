import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { API } from "typescript/sync";

// Match the declaration, not the variable name. Approvals, jobs and a dozen
// other objects have their own unrelated settle() methods.
test("only Work decides a request's disposition and creates failure notices", () => {
  const root = join(import.meta.dirname, "..");
  const authority = "host/request-settlement.ts", attention = "agents/work-attention.ts";
  const offenders: string[] = [];
  const observed = new Set<string>();
  const api = new API();
  try {
    const { project } = api.createSnapshot({ openFiles: [join(root, authority)] }).operation.openedFiles[0];
    for (const path of project.parsedCommandLine.fileNames) {
      const file = relative(root, path);
      if (file.startsWith("..") || /\/testing\/|\.(?:test|sweep)\.ts$/.test(file)) continue;
      const text = readFileSync(path, "utf8");
      if (file !== authority && !/^(?:web|i18n)\//.test(file)) {
        if (text.includes("ui.next.chat.ended.empty")) offenders.push(file + " retry text");
        if (/\bhostNotice["']?\s*:|\bas WorkNotice\b|\bturnFailedNote\b/.test(text) && file !== "host/transient.ts") offenders.push(file + " notice creation");
      }
      if (file === attention) continue;
      const matches = [...text.matchAll(/\b(?:finishRunning|settle)\b/g)];
      if (!matches.length) continue;
      const symbols = project.checker.getSymbolAtPosition(path, matches.map(m => m.index + 1));
      for (const symbol of symbols) {
        if (symbol?.getParent()?.name !== "WorkAttention") continue;
        if (file === authority) observed.add(symbol.name);
        else offenders.push(file + " " + symbol.name);
      }
    }
  } finally { api.close(); }
  assert.deepEqual([...observed].sort(), ["finishRunning", "settle"], "guard must resolve the real writers");
  assert.deepEqual(offenders, [], "send work facts to request-settlement.ts");
});
