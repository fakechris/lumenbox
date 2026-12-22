#!/usr/bin/env node
/**
 * Owner-only experiment. Use a private local DIR, never a shared or agent-writable workspace.
 * node --experimental-transform-types scripts/review-evidence.mjs DIR PRESET [--step DIGEST]
 * DIR/window.json (owner attests scope, availability and redaction):
 * {scope:{organization,box,agent,principal,routine,grant}, cutoff:epochMs, method:string,
 *  records:[{id,title,observed:epochMs,content:string}]}
 * Alternatively set journals:{ownBox,from,through} in window.json. Supply owner-authorized
 * frozen copies of schedules.jsonl and routine-results.jsonl captured at cutoff, optionally
 * schedules.jsonl.revisions and progress.json ({progress:[{artifact,object,version,observed,summary}]}).
 * The scope and directory must identify one installation. Never point this at live state.
 * Preview locally, then --step for at most one model request. Repeat until reviewed or idle.
 * The journal contains private findings. To revoke, remove the window; discard DIR to erase history.
 */
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { evalProvider } from "./lib/eval-provider.mjs";
import { createClient } from "../src/host/provider.ts";
import { evidenceDigest, reviewStep } from "../src/host/review-evidence.ts";
import { journalEvidence } from "../src/host/review-run.ts";
import { credentialIn } from "../src/host/secret-scan.ts";

const label = z.string().trim().min(1).max(256);
const schema = z.object({
  scope: z.object({ organization: label, box: label, agent: label, principal: label, routine: label, grant: label }).strict(),
  method: z.string().trim().min(1).max(4000), cutoff: z.number().int().positive().safe(),
  records: z.array(z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,96}$/), title: label,
    observed: z.number().int().positive().safe(), content: z.string().min(1).max(32000),
  }).strict()).max(100).default([]),
  journals: z.object({ ownBox: label, from: z.number().int().safe(), through: z.number().int().safe() }).strict().optional(),
}).strict();

async function main([dir, preset, flag, approval, ...rest]) {
  if (!dir || !preset || rest.length || (flag !== undefined && (flag !== "--step" || !approval))) throw Error();
  const directory = realpathSync(dir);
  const path = join(directory, "window.json");
  const { profile, route, baseUrl } = evalProvider(preset);
  function load(filePath = path) {
    const folder = lstatSync(directory);
    const file = lstatSync(filePath);
    if (!folder.isDirectory() || folder.uid !== process.getuid?.() || (folder.mode & 0o077) ||
      !file.isFile() || file.uid !== folder.uid || file.size > (filePath === path ? 512000 : 32000000)) throw Error();
    return readFileSync(filePath, "utf8");
  }
  const raw = load();
  const { scope, method, records, cutoff, journals } = schema.parse(JSON.parse(raw));
  if (credentialIn(raw) || credentialIn(JSON.stringify({ method, records }))) throw Error();
  function snapshotFiles() {
    if (!journals) return "";
    return JSON.stringify(["schedules.jsonl", "routine-results.jsonl", "schedules.jsonl.revisions", "progress.json"].map((name, i) => {
      const file = join(directory, name);
      return i >= 2 && !existsSync(file) ? "" : load(file);
    }));
  }
  const snapshot = snapshotFiles();
  const digest = evidenceDigest(JSON.stringify([route, raw, snapshot]));
  const evidence = records.filter(r => r.observed <= cutoff).map(({ content, ...r }) => ({
    ...r, scope, digest: evidenceDigest(content), read: () => content,
  }));
  if (journals) {
    const [schedule, results, decisions, progress] = JSON.parse(snapshot);
    const rows = text => text.split("\n").filter(line => line.trim()).map(line => JSON.parse(line));
    const projected = journalEvidence(scope, { ...journals, captured: cutoff, rows: rows(schedule),
      results: rows(results), decisions: rows(decisions), progress: progress ? JSON.parse(progress).progress : [] });
    if (projected.some(item => credentialIn(item.read()))) throw Error();
    evidence.push(...projected);
  }
  if (!flag) {
    console.log(JSON.stringify({ route, digest, count: evidence.length,
      sends: "Selected records, catalog and method to this model only on --step. No actions." }));
    return;
  }
  if (approval !== digest) throw Error();
  const result = await reviewStep({
    directory, route, scope, method, cutoff, evidence, allowed: item => item.scope === scope, isCurrent: () => load() === raw && snapshotFiles() === snapshot,
    ask: async prompt => {
      const client = createClient({ ...profile, baseUrl });
      const reply = await client.messages.create({
        model: profile.model, max_tokens: 2048, messages: [{ role: "user", content: prompt }],
      }, { maxRetries: 0, timeout: 90000 });
      const u = reply.usage;
      return { text: reply.content.filter(b => b.type === "text").map(b => b.text).join(""),
        model: reply.model, tokens: u.input_tokens + u.output_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) };
    },
  });
  console.log(JSON.stringify(result));
}

main(process.argv.slice(2)).catch(() => {
  console.error("Review did not complete. Check private window, pinned model, approval digest and evidence availability before resuming.");
  process.exitCode = 1;
});
