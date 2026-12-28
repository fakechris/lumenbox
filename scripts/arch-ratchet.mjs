#!/usr/bin/env node
/**
 * The architecture ratchet (INV-1225, after SPACE's architecture-baseline): what is already
 * too big or in the wrong place is written down once, and from then on may only shrink.
 *
 * The rules, all data in `arch-baseline.json`:
 *
 *   - **size**: a production `.ts` file is at most `limit` lines (1000). Files already over it
 *     are listed with their current length as their own ceiling; a listed file may get shorter,
 *     never longer, and leaves the list when it fits again.
 *   - **width**: a production line is at most `limit` characters (240). The size rule counts lines,
 *     and was met for a while by writing longer ones — six files lost lines and gained bytes in one
 *     week, one line reaching 2682 characters (INV-1826). Files with longer lines are listed with how
 *     many they have; the count may only fall, and a file not listed has none. The word tables under
 *     `src/i18n/` are exempt: a sentence in two languages is one line by design.
 *   - **characters** (INV-2351): the two rules above count lines, and were met for a while by
 *     joining them — 43 imports on one line of `src/web/server.ts`, 2690 characters, a line it no
 *     longer counted against its ceiling, while the file grew 9% in a fortnight at a falling line
 *     count. So each file over the line limit also holds its characters (`size.chars`), and each file
 *     with over-wide lines the characters on those lines (`width.chars`); both may only fall. A
 *     character here is one that is not whitespace: breaking or joining a line changes no count, so
 *     only real size moves it, and breaking a long line is never penalised.
 *   - **env**: `process.env` is read only in the configuration and startup layers (`allowed`).
 *     Files reading it elsewhere are listed; a listed file may stop, never a new one start.
 *
 * Beside the two, `scripts/registry-guard.mjs` holds the three registries (chat commands, Settings
 * panes, the rules grammar) to their one home each, and `scripts/prompt-ratchet.mjs` holds the bytes
 * of prompt and tool list an agent is sent (`prompt-baseline.json`), and `scripts/surface-ratchet.mjs`
 * holds what somebody outside may depend on (`surface-baseline.json`, docs/106 §3); their problems are
 * this check's problems.
 *
 * Three ways to fail: a new violation; a baseline entry added or a ceiling raised (checked
 * against the merge base's copy when git can show one); an entry that no longer violates and
 * was not removed. `--write-baseline` lowers and removes, never adds; `--init` writes the first
 * baseline for a repository adopting the ratchet and is not for anything else; `--init-width` did
 * the same once for the width rule, and `--init-chars` once for the character ceilings (of the files
 * already listed, nothing else); each refuses when what it writes already exists.
 *
 *   node scripts/arch-ratchet.mjs                  check
 *   node scripts/arch-ratchet.mjs --base <commit>  check, comparing the baseline with <commit> instead of origin/main
 *   node scripts/arch-ratchet.mjs --write-baseline  lower ceilings / drop entries that now pass
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const DEFAULT_LIMIT = 1000;
export const DEFAULT_WIDTH = 240;
const WIDTH_EXEMPT = [/^src\/i18n\//];
export const BASELINE_FILE = "arch-baseline.json";
const PRODUCTION = /\.ts$/;
const EXCLUDED = [/\.test\.ts$/, /\.sweep\.ts$/, /(^|\/)testing\//, /(^|\/)fixtures\//, /\.d\.ts$/];
const ENV_READ = /\bprocess\.env\b/;

/** What the character ceilings count: everything but whitespace, so the layout of a line never moves the number. */
export const characters = text => text.replace(/\s/g, "").length;

/** Every production source file under `root/src`, with what the two rules measure. */
export function scan(root, width = DEFAULT_WIDTH) {
  const files = [];
  const walk = dir => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      const rel = relative(root, path).split(sep).join("/");
      if (!PRODUCTION.test(rel) || EXCLUDED.some(pattern => pattern.test(rel))) continue;
      const text = readFileSync(path, "utf8");
      const lines = text.split("\n");
      const wideLines = WIDTH_EXEMPT.some(pattern => pattern.test(rel)) ? [] : lines.filter(line => line.length > width);
      const wideChars = wideLines.reduce((sum, line) => sum + characters(line), 0);
      files.push({ path: rel, lines: lines.length, chars: characters(text), wide: wideLines.length, wideChars, readsEnv: ENV_READ.test(text) });
    }
  };
  walk(join(root, "src"));
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * The problems, as sentences. `previous` is the baseline at the merge base, when known: a
 * ceiling above it or an entry it did not have is the ratchet turning the wrong way.
 */
export function verify(baseline, files, previous) {
  const problems = [];
  const limit = baseline.size?.limit ?? DEFAULT_LIMIT;
  const ceilings = baseline.size?.files ?? {};
  const allowed = new Set(baseline.env?.allowed ?? []);
  const envListed = new Set(baseline.env?.files ?? []);
  const byPath = new Map(files.map(file => [file.path, file]));

  for (const file of files) {
    const ceiling = ceilings[file.path];
    if (ceiling !== undefined) {
      if (file.lines > ceiling) problems.push(`${file.path} is ${file.lines} lines, over its ceiling of ${ceiling}: it may only get shorter`);
    } else if (file.lines > limit) {
      problems.push(`${file.path} is ${file.lines} lines, over the ${limit}-line limit, and is not in the baseline: split it (the baseline never gains entries)`);
    }
    if (file.readsEnv && !allowed.has(file.path) && !envListed.has(file.path)) {
      problems.push(`${file.path} reads process.env outside the configuration and startup layers (${[...allowed].join(", ")}): take the value as a parameter`);
    }
  }
  const width = baseline.width?.limit ?? DEFAULT_WIDTH;
  const wideCeilings = baseline.width?.files ?? {};
  for (const file of files) {
    const ceiling = wideCeilings[file.path];
    if (ceiling !== undefined) {
      if (file.wide > ceiling) problems.push(`${file.path} has ${file.wide} lines over ${width} characters, above its ceiling of ${ceiling}: break the line instead of lengthening it`);
    } else if (file.wide > 0) {
      problems.push(`${file.path} has ${file.wide} line(s) over ${width} characters and is not in the baseline: a long line is not a way under the line limit`);
    }
  }
  // The character ceilings (INV-2351) stand beside the line and wide-line ceilings, one per listed file; once the merge base has them they may not be dropped.
  const charRules = [
    { held: baseline.size?.chars, before: previous?.size?.chars, listed: ceilings, of: file => file.chars, what: "characters", key: "size.chars", fix: "it may only get smaller (joining lines does not make it so)" },
    { held: baseline.width?.chars, before: previous?.width?.chars, listed: wideCeilings, of: file => file.wideChars, what: `characters on lines over ${width}`, key: "width.chars", fix: "break the long lines instead of lengthening them" },
  ];
  for (const rule of charRules) {
    if (rule.held === undefined && rule.before === undefined) continue;
    const held = rule.held ?? {};
    for (const path of Object.keys(rule.listed)) {
      const file = byPath.get(path);
      if (file === undefined) continue;
      if (held[path] === undefined) problems.push(`${path} has no ${rule.key} ceiling (it has ${rule.of(file)} ${rule.what}, whitespace not counted): every listed file holds one`);
      else if (rule.of(file) > held[path]) problems.push(`${path} has ${rule.of(file)} ${rule.what} (whitespace not counted), over its ceiling of ${held[path]}: ${rule.fix}`);
    }
    for (const path of Object.keys(held)) if (rule.listed[path] === undefined) problems.push(`${rule.key} lists ${path}, which has no matching ceiling any more: remove the entry`);
    if (rule.before !== undefined) {
      for (const [path, ceiling] of Object.entries(held)) {
        if (rule.before[path] === undefined) problems.push(`${rule.key} gained ${path}: the ratchet only turns one way`);
        else if (ceiling > rule.before[path]) problems.push(`${path}'s ${rule.key} ceiling rose from ${rule.before[path]} to ${ceiling}: ceilings only come down`);
      }
    }
  }
  for (const [path, ceiling] of Object.entries(wideCeilings)) {
    const file = byPath.get(path);
    if (file === undefined) problems.push(`baseline lists ${path} (${ceiling} wide lines) but the file is gone: remove the entry`);
    else if (file.wide === 0) problems.push(`${path} has no line over ${width} characters any more: remove its width entry (stale entries hide regressions)`);
  }
  for (const [path, ceiling] of Object.entries(ceilings)) {
    const file = byPath.get(path);
    if (file === undefined) problems.push(`baseline lists ${path} (${ceiling} lines) but the file is gone: remove the entry`);
    else if (file.lines <= limit) problems.push(`${path} is ${file.lines} lines, within the limit: remove its baseline entry (stale entries hide regressions)`);
  }
  for (const path of envListed) {
    const file = byPath.get(path);
    if (file === undefined) problems.push(`baseline lists ${path} as an env reader but the file is gone: remove the entry`);
    else if (!file.readsEnv) problems.push(`${path} no longer reads process.env: remove its baseline entry`);
    else if (allowed.has(path)) problems.push(`${path} is both allowed and listed as a violation: keep one`);
  }
  if (previous !== undefined) {
    const before = previous.size?.files ?? {};
    // The one exchange (INV-2351): in the commit that adopts the character ceilings, a line ceiling may rise to the file's
    // current length, no further — that commit splits lines joined to get under it, and from then on the characters hold the size.
    const adoptsChars = previous.size?.chars === undefined && baseline.size?.chars !== undefined;
    for (const [path, ceiling] of Object.entries(ceilings)) {
      if (before[path] === undefined) problems.push(`baseline gained ${path}: the ratchet only turns one way (the file must fit the limit instead)`);
      else if (ceiling > before[path] && !(adoptsChars && ceiling <= (byPath.get(path)?.lines ?? 0))) problems.push(`${path}'s ceiling rose from ${before[path]} to ${ceiling}: ceilings only come down`);
    }
    // The width rule's first baseline is the one commit allowed to add entries: before it there was no list to grow.
    if (previous.width !== undefined) {
      const beforeWide = previous.width.files ?? {};
      for (const [path, ceiling] of Object.entries(wideCeilings)) {
        if (beforeWide[path] === undefined) problems.push(`the width baseline gained ${path}: the ratchet only turns one way (break the long lines instead)`);
        else if (ceiling > beforeWide[path]) problems.push(`${path}'s width ceiling rose from ${beforeWide[path]} to ${ceiling}: ceilings only come down`);
      }
      if ((previous.width.limit ?? DEFAULT_WIDTH) < width) problems.push(`the width limit rose from ${previous.width.limit ?? DEFAULT_WIDTH} to ${width}`);
    }
    if ((previous.size?.limit ?? DEFAULT_LIMIT) < limit) problems.push(`the size limit rose from ${previous.size?.limit ?? DEFAULT_LIMIT} to ${limit}`);
    const beforeEnv = new Set(previous.env?.files ?? []);
    for (const path of envListed) if (!beforeEnv.has(path)) problems.push(`baseline gained ${path} as an env reader: the ratchet only turns one way`);
    const beforeAllowed = new Set(previous.env?.allowed ?? []);
    for (const path of allowed) if (!beforeAllowed.has(path)) problems.push(`${path} was added to the env-reading layers: that list is the rule, not a baseline — change it on purpose, in its own commit, and say why`);
  }
  return problems;
}

/** The baseline the current tree earns: each over-limit file at its own length, each env reader outside the layers listed. */
export function earned(baseline, files) {
  const limit = baseline.size?.limit ?? DEFAULT_LIMIT;
  const allowed = new Set(baseline.env?.allowed ?? []);
  const over = files.filter(file => file.lines > limit);
  const wide = files.filter(file => file.wide > 0);
  return {
    size: { limit, files: Object.fromEntries(over.map(file => [file.path, file.lines])), chars: Object.fromEntries(over.map(file => [file.path, file.chars])) },
    width: { limit: baseline.width?.limit ?? DEFAULT_WIDTH, files: Object.fromEntries(wide.map(file => [file.path, file.wide])), chars: Object.fromEntries(wide.map(file => [file.path, file.wideChars])) },
    env: { allowed: [...allowed], files: files.filter(file => file.readsEnv && !allowed.has(file.path)).map(file => file.path) },
  };
}

/** Lowers ceilings and drops entries that now pass; never adds — that is what `--init` is for, once. */
export function lowered(baseline, files) {
  const now = earned(baseline, files);
  const lower = (held, measured) => {
    const kept = {};
    for (const [path, ceiling] of Object.entries(held)) if (measured[path] !== undefined) kept[path] = Math.min(ceiling, measured[path]);
    return kept;
  };
  const size = { limit: now.size.limit, files: lower(baseline.size?.files ?? {}, now.size.files) };
  if (baseline.size?.chars !== undefined) size.chars = lower(baseline.size.chars, now.size.chars);
  const width = baseline.width === undefined ? undefined : { limit: now.width.limit, files: lower(baseline.width.files ?? {}, now.width.files) };
  if (baseline.width?.chars !== undefined) width.chars = lower(baseline.width.chars, now.width.chars);
  const envKept = (baseline.env?.files ?? []).filter(path => now.env.files.includes(path));
  return { size, ...(width !== undefined ? { width } : {}), env: { allowed: now.env.allowed, files: envKept } };
}

/**
 * The guards that run as their own process because they import the TypeScript product: the registry
 * guard (INV-1660) — a chat command, a Settings pane or a rule-file key outside its one home — and
 * the prompt ratchet (INV-1857) — the bytes of prompt and tool list an agent is sent, held in
 * `prompt-baseline.json` — and the surface ratchet (INV-2201) — the stable list of docs/106 §3, held in
 * `surface-baseline.json` — and the page-state guard (INV-2853, INV-3827) — top-level vars in the page scripts, calls
 * of `refreshSoon()` and the page scripts' own calls of `getJson()`, held in `page-state-baseline.json`. Their problems are this check's problems; what one
 * says when it passes is passed on.
 */
function guard(root, script, args = []) {
  const run = spawnSync(process.execPath, [join(root, "scripts", script), ...args], { cwd: root, encoding: "utf8" });
  const lines = `${run.stdout ?? ""}${run.stderr ?? ""}`.split("\n").filter(line => line.trim() !== "");
  if (run.status === 0) return { problems: [], said: lines };
  return { problems: lines.length > 0 ? lines : [`${script} exited ${run.status} without saying why`], said: [] };
}

/**
 * The baseline at the merge base with main. Without a named base, a checkout that cannot find origin/main is compared with
 * nothing, as before. A base named with --base is a promise that the comparison runs: when it cannot be read this throws,
 * so a check against a ref that does not exist fails instead of passing with the comparison skipped.
 */
export function previousBaseline(root, named) {
  try {
    const base = execFileSync("git", ["merge-base", "HEAD", named ?? "origin/main"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const text = execFileSync("git", ["show", `${base}:${BASELINE_FILE}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return JSON.parse(text);
  } catch (error) {
    if (named === undefined) return undefined;
    throw new Error(`cannot read ${BASELINE_FILE} at the merge base with --base ${named}: ${String(error.stderr || error.message).trim().split("\n")[0]}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = process.cwd();
  const args = new Set(process.argv.slice(2));
  const files = scan(root);
  const path = join(root, BASELINE_FILE);
  if (args.has("--init")) {
    const seed = { size: { limit: DEFAULT_LIMIT }, env: { allowed: ["src/config.ts", "src/cli.ts", "src/boxd/main.ts", "src/control/main.ts"] } };
    writeFileSync(path, `${JSON.stringify(earned(seed, files), null, 2)}\n`);
    console.log(`[arch] wrote the first ${BASELINE_FILE}`);
    process.exit(0);
  }
  const baseline = JSON.parse(readFileSync(path, "utf8"));
  if (args.has("--init-width")) {
    if (baseline.width !== undefined) { console.error("[arch] the width baseline exists: it is lowered with --write-baseline, never written again"); process.exit(1); }
    const { size, env } = baseline;
    writeFileSync(path, `${JSON.stringify({ size, width: earned(baseline, files).width, env }, null, 2)}\n`);
    console.log(`[arch] wrote the width baseline`);
    process.exit(0);
  }
  if (args.has("--init-chars")) {
    if (baseline.size?.chars !== undefined || baseline.width?.chars !== undefined) { console.error("[arch] the character ceilings exist: they are lowered with --write-baseline, never written again"); process.exit(1); }
    const now = earned(baseline, files);
    const only = (listed, measured) => Object.fromEntries(Object.keys(listed ?? {}).filter(path => measured[path] !== undefined).map(path => [path, measured[path]]));
    baseline.size.chars = only(baseline.size.files, now.size.chars);
    if (baseline.width !== undefined) baseline.width.chars = only(baseline.width.files, now.width.chars);
    writeFileSync(path, `${JSON.stringify(baseline, null, 2)}\n`);
    console.log("[arch] wrote the character ceilings of the listed files");
    process.exit(0);
  }
  if (args.has("--write-baseline")) {
    const next = lowered(baseline, files);
    writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`[arch] ${BASELINE_FILE}: ${Object.keys(next.size.files).length} oversized file(s), ${next.env.files.length} env reader(s) outside the layers (lowered or removed only)`);
    const pageState = spawnSync(process.execPath, [join(root, "scripts", "page-state-guard.mjs"), "--write-baseline"], { cwd: root, stdio: "inherit" }).status ?? 1;
    process.exit(pageState || (spawnSync(process.execPath, [join(root, "scripts", "prompt-ratchet.mjs"), "--write-baseline"], { cwd: root, stdio: "inherit" }).status ?? 1));
  }
  // `--base <commit>` names main when origin/main is not it (merge-check's freshly fetched main).
  const baseAt = process.argv.indexOf("--base");
  const named = baseAt > 0 ? process.argv[baseAt + 1] : undefined;
  if (baseAt > 0 && (!named || named.startsWith("--"))) { console.error("[arch] --base needs a commit"); process.exit(1); }
  let previous;
  try { previous = previousBaseline(root, named); } catch (error) { console.error(`[arch] ${error.message}`); process.exit(1); }
  const prompt = guard(root, "prompt-ratchet.mjs");
  const surface = guard(root, "surface-ratchet.mjs"); // the stable surface (INV-2201): additions by saying so, removals through src/deprecations.ts
  const pageState = guard(root, "page-state-guard.mjs"); // the page's state in its store (INV-2853): no new top-level var, no new refreshSoon()
  const problems = [...verify(baseline, files, previous), ...guard(root, "registry-guard.mjs").problems, ...prompt.problems, ...surface.problems, ...pageState.problems];
  if (problems.length > 0) {
    console.error(`[arch] ${problems.length} problem(s):\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  const over = Object.keys(baseline.size?.files ?? {}).length;
  const wide = Object.values(baseline.width?.files ?? {}).reduce((sum, count) => sum + count, 0);
  const chars = Object.values(baseline.size?.chars ?? {}).reduce((sum, count) => sum + count, 0);
  console.log(`[arch] ok: ${files.length} production files; ${over} over the limit and held at their ceilings (${chars} characters among them); ${wide} over-wide line(s) held and falling; ${(baseline.env?.files ?? []).length} env reader(s) held outside the layers${previous === undefined ? " (no merge base to compare the baseline with)" : ""}`);
  for (const line of [...prompt.said, ...surface.said, ...pageState.said]) console.log(line);
}
