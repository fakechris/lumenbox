/**
 * Release notes are written one small file per pull request and assembled at release (INV-2375).
 *
 * Every pull request used to append to one accumulating `docs/releases/v<next>.md`. Measured over two
 * releases: parallel pull requests conflicted on it constantly, each conflict an update-branch and a
 * full CI round; and lines were added only when somebody was told to — at 0.4.14 the file held 11 of
 * about 35 merged items, and the notes were rebuilt from `git log` in the version pull request.
 *
 * So a pull request adds `docs/releases/next/<slug>.md`, a file nobody else writes:
 *
 *     section: Fixed
 *     inv: INV-1234
 *
 *     - A sentence a user of the product reads, in the house style of the notes.
 *
 * The first line names the section (one of SECTIONS, or `none` with a one-line reason when the
 * change has nothing a user would read); `inv:` is optional; every other non-empty line is one line
 * of the notes. The version pull request runs `--assemble <version>`, which writes the notes in the
 * fixed section order and deletes the fragments, and `--missing <tag>`, which lists merged commits
 * that changed what a user runs and carried no note.
 *
 *   node scripts/release-notes.mjs --check                 every fragment parses (npm test runs it)
 *   node scripts/release-notes.mjs --pr-check <base-ref>   this branch has a note, or says it has none
 *   node scripts/release-notes.mjs --assemble <version>    write docs/releases/v<version>.md
 *   node scripts/release-notes.mjs --missing <base-ref>    merged commits with no note since <base-ref>
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const FRAGMENT_DIR = "docs/releases/next";
export const RELEASES_DIR = "docs/releases";
/** What a person still writes in assembled notes; release-check refuses notes that carry it. */
export const PLACEHOLDER = "TO WRITE AT RELEASE";
export const NONE = "none";
const MAC_ARM64_ONLY_FROM = [0, 4, 20];

const versionAtLeast = (version, minimum) => {
  const actual = version.split(".").map(Number);
  for (let i = 0; i < minimum.length; i += 1) {
    if (actual[i] !== minimum[i]) return actual[i] > minimum[i];
  }
  return true;
};

/**
 * The sections, in the order the notes print them: the ones 0.4.14 and 0.4.15 used, then Fixed,
 * Security and Upgrading. A heading the notes need and this list lacks is added here, in its place.
 */
export const SECTIONS = [
  "Conversations",
  "The work panel",
  "Model providers",
  "Templates",
  "People",
  "Memory",
  "Work management",
  "Automations",
  "Approvals from a chat",
  "This computer",
  "Organisation administration",
  "Client API",
  "Fixed",
  "Security",
  "Upgrading",
];

/**
 * What a user runs, so what a note is owed for: the product's code, the app shell, the box image and
 * the deployment files. Tests and test fixtures are not; nor are docs, scripts or CI, whose readers
 * are the people working on this repository.
 */
export function isUserFacing(path) {
  if (path === "docker/box/engine-versions.json") return false;
  if (!/^(src|electron|docker|deploy)\//.test(path)) return false;
  if (/\.test\.[cm]?[jt]s$/.test(path)) return false;
  if (path.startsWith("src/fixtures/")) return false;
  return true;
}

export const isFragmentPath = path => path.startsWith(`${FRAGMENT_DIR}/`) && path.endsWith(".md");

/** `docs/releases/v0.4.16.md` → "0.4.16"; anything else → undefined. */
export function notesVersionOf(path) {
  return /^docs\/releases\/v(\d+\.\d+\.\d+)\.md$/.exec(path)?.[1];
}

/** -1, 0 or 1, by numeric part. */
export function compareVersions(a, b) {
  const [x, y] = [a.split(".").map(Number), b.split(".").map(Number)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

/** Reads one fragment. Returns `{ section, inv, lines, problems }`; `problems` empty means it is valid. */
export function parseFragment(name, text) {
  const problems = [];
  const slug = name.replace(/\.md$/, "");
  if (!SLUG.test(slug)) problems.push(`${name}: name it by a short slug of lowercase letters, digits and hyphens (fix-unread-count.md)`);
  const all = text.replace(/\r\n/g, "\n").split("\n");
  const first = /^section:\s*(.*)$/.exec(all[0]?.trim() ?? "");
  const section = first?.[1].trim() ?? "";
  if (first === null) problems.push(`${name}: the first line names the section, "section: <name>"`);
  else if (section !== NONE && !SECTIONS.includes(section)) {
    problems.push(`${name}: section "${section}" is not one of: ${[...SECTIONS, NONE].join(", ")}`);
  }
  let inv;
  const lines = [];
  for (const raw of all.slice(1)) {
    const line = raw.trim();
    if (line === "") continue;
    const ref = /^inv:\s*(.*)$/.exec(line);
    if (ref !== null && lines.length === 0 && inv === undefined) {
      inv = ref[1].trim();
      if (!/^INV-\d+(\s*,\s*INV-\d+)*$/.test(inv)) problems.push(`${name}: inv: "${inv}" is not INV-<number> (or a comma-separated list)`);
      continue;
    }
    lines.push(line.replace(/^[-*]\s+/, ""));
  }
  if (lines.length === 0) {
    problems.push(section === NONE
      ? `${name}: section: none needs a one-line reason, so the decision is on record`
      : `${name}: no text: write the line a user reads under the section line`);
  }
  if (section === NONE && lines.length > 1) problems.push(`${name}: section: none takes one line, the reason`);
  return { name, section, inv, lines, problems };
}

/** Every fragment in `root`, parsed, sorted by name. */
export function readFragments(root) {
  const dir = join(root, FRAGMENT_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.endsWith(".md")).sort()
    .map(f => parseFragment(f, readFileSync(join(dir, f), "utf8")));
}

/** Accumulating notes files for a version above the package's: the format before fragments. */
export function legacyNotes(root, packageVersion) {
  const dir = join(root, RELEASES_DIR);
  return readdirSync(dir).map(f => notesVersionOf(`${RELEASES_DIR}/${f}`)).filter(v => v !== undefined && compareVersions(v, packageVersion) > 0)
    .map(v => `${RELEASES_DIR}/v${v}.md`);
}

/** `--check`: problems with the fragments; a legacy file is reported as a notice, not a problem. */
export function check(root, packageVersion) {
  const fragments = readFragments(root);
  const problems = fragments.flatMap(f => f.problems.map(p => `${FRAGMENT_DIR}/${p}`));
  const notices = legacyNotes(root, packageVersion).map(file =>
    `${file} is the accumulating notes file fragments replaced; it is tolerated, and --assemble folds its lines in`);
  return { fragments, problems, notices };
}

// ── the pull request's decision ──

export function fragmentHelp() {
  return `Add ${FRAGMENT_DIR}/<short-slug>.md: a first line "section: <one of ${SECTIONS.join(", ")}>", ` +
    `then the line a user reads (optional "inv: INV-<n>" under the section line). A change with nothing a user would read gets ` +
    `"section: none" and a one-line reason instead.`;
}

/**
 * What a pull request owes, from what it changed. `changes` are `{ status, path }` as
 * `git diff --name-status` gives them (A, M, D, R…); `fragments` are the parsed fragments it adds or
 * edits; `packageVersion` is the version at its head. Pure: the CLI reads git, this reads nothing.
 */
export function prDecision({ changes, fragments, packageVersion, legacyAdded = {} }) {
  const legacy = changes.filter(c => c.status !== "D" && (v => v !== undefined && compareVersions(v, packageVersion) > 0)(notesVersionOf(c.path)));
  if (legacy.length > 0) {
    const shown = legacy.map(c => {
      const added = legacyAdded[c.path] ?? [];
      return `${c.path}${added.length > 0 ? `, which this branch adds:\n${added.map(l => `    ${l}`).join("\n")}` : ""}`;
    });
    return { ok: false, reason: "legacy", message:
      `This branch edits ${shown.join("; ")}\nRelease notes no longer accumulate in one file (INV-2375). Take each line you added out of it, ` +
      `and put it in a file of its own. ${fragmentHelp()} The section is the bold heading the line sat under.` };
  }
  const broken = fragments.filter(f => f.problems.length > 0);
  if (broken.length > 0) return { ok: false, reason: "invalid", message: broken.flatMap(f => f.problems.map(p => `${FRAGMENT_DIR}/${p}`)).join("\n") };
  if (fragments.length > 0) {
    const none = fragments.every(f => f.section === NONE);
    return { ok: true, reason: none ? "none" : "fragment", message: none ? `no note, because: ${fragments[0].lines[0]}` : `${fragments.length} note(s)` };
  }
  // The version pull request: it writes the notes of the version it releases and consumes the fragments.
  const notes = changes.some(c => c.status !== "D" && notesVersionOf(c.path) !== undefined);
  const consumed = changes.some(c => c.status === "D" && isFragmentPath(c.path));
  if (notes || consumed) return { ok: true, reason: "notes", message: "the release notes themselves" };
  const facing = changes.filter(c => isUserFacing(c.path));
  if (facing.length === 0) return { ok: true, reason: "internal", message: "nothing a user runs changed" };
  const listed = facing.slice(0, 5).map(c => c.path).join(", ") + (facing.length > 5 ? `, and ${facing.length - 5} more` : "");
  return { ok: false, reason: "missing", message: `This branch changes what a user runs (${listed}) and adds no release note. ${fragmentHelp()}` };
}

// ── assembly ──

/**
 * The lines of an accumulating notes file, by section: `**Heading**` blocks under "What changed" and
 * the paragraphs of "Upgrading". A heading outside SECTIONS keeps its name; a line under none is kept
 * under "Unsorted" for the person to place.
 */
export function parseLegacy(text) {
  const sections = new Map();
  const add = (name, line) => sections.set(name, [...(sections.get(name) ?? []), line]);
  let headline;
  let intro = [];
  let part = "head";
  let current = "Unsorted";
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    const title = /^# .*?:\s*(.*)$/.exec(line);
    if (title !== null && part === "head") { headline = title[1]; continue; }
    const h2 = /^## (.*)$/.exec(line);
    if (h2 !== null) {
      part = /^(What changed|What is new)$/.test(h2[1]) ? "changes" : h2[1] === "Upgrading" ? "upgrading" : "tail";
      current = "Unsorted";
      continue;
    }
    if (line === "" || line.startsWith("<!--") || line.includes(PLACEHOLDER)) continue;
    if (part === "head") intro.push(line);
    else if (part === "upgrading") add("Upgrading", line);
    else if (part === "changes") {
      const bold = /^\*\*(.+?)\*\*$/.exec(line);
      if (bold !== null) current = SECTIONS.find(s => bold[1].startsWith(s)) ?? bold[1];
      else add(current, line.replace(/^[-*]\s+/, ""));
    }
  }
  if (headline?.includes(PLACEHOLDER)) headline = undefined;
  intro = intro.filter(l => !l.includes(PLACEHOLDER));
  return { headline, intro, sections };
}

/** The notes for `version`, from fragments and whatever an existing file for it already says. Pure. */
export function assemble(version, fragments, existing) {
  const prior = existing === undefined ? { headline: undefined, intro: [], sections: new Map() } : parseLegacy(existing);
  const sections = new Map(prior.sections);
  for (const f of fragments) if (f.section !== NONE) sections.set(f.section, [...(sections.get(f.section) ?? []), ...f.lines]);
  const features = SECTIONS.filter(s => !["Fixed", "Security", "Upgrading"].includes(s));
  const extras = [...sections.keys()].filter(s => !SECTIONS.includes(s));
  const order = [...features, ...extras, "Fixed", "Security"].filter(s => (sections.get(s) ?? []).length > 0);
  const out = [];
  out.push(`# LumenBox ${version}: ${prior.headline ?? `[${PLACEHOLDER}: the headline, what this release is for in one phrase]`}`, "");
  out.push(prior.intro.length > 0 ? prior.intro.join("\n") : `[${PLACEHOLDER}: the paragraph a user reads first]`, "");
  out.push("## What changed", "");
  for (const s of order) out.push(`**${s}**`, ...sections.get(s).map(l => `- ${l}`), "");
  out.push("## Upgrading", "");
  const upgrading = sections.get("Upgrading") ?? [];
  if (!upgrading.some(l => /loads unchanged/.test(l))) {
    out.push(`[${PLACEHOLDER}: "Data from <previous> loads unchanged", only after the upgrade run passed (docs/27, step 4)]`, "");
  }
  for (const l of upgrading) out.push(l, "");
  out.push("## macOS downloads", "");
  const appleSiliconOnlyMac = versionAtLeast(version, MAC_ARM64_ONLY_FROM);
  if (appleSiliconOnlyMac) {
    out.push(
      "Starting with 0.4.20, the Mac desktop app supports Apple Silicon only; this release has no",
      "Intel Mac installers. The last Intel-capable [0.4.19 release](https://github.com/fakechris/lumenbox/releases/tag/v0.4.19) remains available for Intel Mac users.",
      "",
    );
  }
  out.push(`- Apple Silicon: \`LumenBox-${version}-arm64.dmg\` or \`LumenBox-${version}-arm64-mac.zip\``);
  if (appleSiliconOnlyMac) out.push("");
  else out.push(`- Intel: \`LumenBox-${version}.dmg\` or \`LumenBox-${version}-mac.zip\``, "");
  out.push(`[${PLACEHOLDER}: whether these builds are notarized, and how to open them if not]`, "");
  out.push("`SHA256SUMS` identifies the exact published files.", "");
  out.push("## Box image", "");
  out.push(`\`fakechris/lumenbox:${version}\` — linux/amd64 and linux/arm64. [${PLACEHOLDER}: confirm what was pushed, and what the app offers for the box]`);
  return `${out.join("\n")}\n`;
}

// ── the command line ──

const git = (root, args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const packageVersionOf = root => JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const parseNameStatus = text => text.split("\n").filter(Boolean).map(line => {
  const parts = line.split("\t");
  return { status: parts[0][0], path: parts[parts.length - 1] };
});

/** The point a branch is compared from: where it left `base`, or `base` itself in a shallow clone. */
function forkPoint(root, base) {
  try {
    return git(root, ["merge-base", base, "HEAD"]).trim();
  } catch {
    return base;
  }
}

export function prCheck(root, base) {
  const from = forkPoint(root, base);
  const changes = parseNameStatus(git(root, ["diff", "--name-status", "--no-renames", from, "HEAD"]));
  const fragments = changes.filter(c => c.status !== "D" && isFragmentPath(c.path))
    .map(c => parseFragment(c.path.slice(FRAGMENT_DIR.length + 1), readFileSync(join(root, c.path), "utf8")));
  const legacyAdded = {};
  for (const c of changes) {
    if (notesVersionOf(c.path) === undefined) continue;
    legacyAdded[c.path] = git(root, ["diff", "--unified=0", from, "HEAD", "--", c.path]).split("\n")
      .filter(l => l.startsWith("+") && !l.startsWith("+++") && l.trim() !== "+").map(l => l.slice(1));
  }
  return prDecision({ changes, fragments, packageVersion: packageVersionOf(root), legacyAdded });
}

/** Merged commits since `base` (first parent) that changed what a user runs and carried no note. */
export function missing(root, base) {
  const log = git(root, ["log", "--first-parent", "-m", "--no-renames", "--name-status", "--format=%x01%h %s", `${base}..HEAD`]);
  const found = [];
  for (const entry of log.split("\x01").filter(e => e.trim() !== "")) {
    const [subject, ...rest] = entry.split("\n");
    const changes = parseNameStatus(rest.join("\n"));
    const noted = changes.some(c => c.status !== "D" && (isFragmentPath(c.path) || notesVersionOf(c.path) !== undefined));
    if (!noted && changes.some(c => isUserFacing(c.path))) found.push(subject.trim());
  }
  return found;
}

function main(argv) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const [command, arg] = argv;
  if (command === "--check") {
    const { fragments, problems, notices } = check(root, packageVersionOf(root));
    for (const n of notices) console.log(`[release-notes] notice: ${n}`);
    if (problems.length > 0) {
      console.error(problems.join("\n"));
      return 1;
    }
    console.log(`[release-notes] ${fragments.length} fragment(s) in ${FRAGMENT_DIR}, all valid`);
    return 0;
  }
  if (command === "--pr-check" && arg !== undefined) {
    const decision = prCheck(root, arg);
    (decision.ok ? console.log : console.error)(`[release-notes] ${decision.ok ? "ok" : "FAIL"}: ${decision.message}`);
    return decision.ok ? 0 : 1;
  }
  if (command === "--assemble" && /^\d+\.\d+\.\d+$/.test(arg ?? "")) {
    const { fragments, problems } = check(root, packageVersionOf(root));
    if (problems.length > 0) {
      console.error(`${problems.join("\n")}\n[release-notes] nothing written: fix the fragments first`);
      return 1;
    }
    const target = join(root, RELEASES_DIR, `v${arg}.md`);
    const existing = existsSync(target) ? readFileSync(target, "utf8") : undefined;
    mkdirSync(join(root, RELEASES_DIR), { recursive: true });
    writeFileSync(target, assemble(arg, fragments, existing));
    for (const f of fragments) rmSync(join(root, FRAGMENT_DIR, f.name));
    const folded = existing === undefined ? "" : `, folding in what ${RELEASES_DIR}/v${arg}.md already said`;
    console.log(`[release-notes] wrote ${RELEASES_DIR}/v${arg}.md from ${fragments.length} fragment(s)${folded}; removed them.`);
    console.log(`[release-notes] still yours: every "[${PLACEHOLDER}: …]", and node scripts/release-notes.mjs --missing v<previous>`);
    return 0;
  }
  if (command === "--missing" && arg !== undefined) {
    const found = missing(root, arg);
    for (const subject of found) console.log(subject);
    console.error(`[release-notes] ${found.length} commit(s) since ${arg} changed what a user runs and carried no note`);
    return 0;
  }
  console.error("usage: node scripts/release-notes.mjs --check | --pr-check <base-ref> | --assemble <version> | --missing <base-ref>");
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
