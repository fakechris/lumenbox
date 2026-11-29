/**
 * The directory form of a template (`lumenbox-template/2`, docs/proposal-directory-templates.md): skills and routines are
 * real files in folders, not escaped strings in one JSON document, so a person can edit, diff
 * and review them. The JSON (`lumenbox-template/1`) stays the wire format; this module is the
 * bridge, and every way in ends in `parseTemplate` — a folder or a zip is read into a file map,
 * the map is assembled into a v1 document, and that document gets exactly the validation, the
 * limits and the credential scan a v1 file gets. Nothing a v1 file could not carry gets through.
 *
 * Reading is bounded and contained: only `template.json`, `skills/` and `routines/` are read; a
 * symbolic link or a special file anywhere in them is refused (a link is how a folder reads what
 * is outside it); entries, each file and the whole are capped before anything is read; hidden
 * files are left behind, as v1 refuses their paths. Writing refuses a folder that is not empty
 * and a path that would land outside the target.
 */

import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { type BotTemplate, type TemplateFillIn, type TemplateSkill, TEMPLATE_FILE_MAX_BYTES, TEMPLATE_FORMAT, TEMPLATE_MAX_BYTES, parseTemplate } from "./template.ts";
import { SKILL_FILENAME, parseSkillFile } from "./skills.ts";
import { type ZipLimits, readZip, safeRelativePath, writeZip } from "./template-zip.ts";

type Read = { template: BotTemplate } | { problem: string };

export const TEMPLATE_DIR_FORMAT = "lumenbox-template/2";
const DIR_MANIFEST = "template.json";
const SKILLS_SUBDIR = "skills";
const ROUTINES_SUBDIR = "routines";
/** Files and folders a directory template may hold, counted across the whole tree. */
const TEMPLATE_DIR_MAX_ENTRIES = 2000;

/** Is this path a directory-based template? A real directory with a `template.json` inside. */
export function isTemplateDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory() && lstatSync(join(path, DIR_MANIFEST)).isFile();
  } catch {
    return false;
  }
}

const LIMITS: ZipLimits = { maxEntries: TEMPLATE_DIR_MAX_ENTRIES, maxFileBytes: TEMPLATE_FILE_MAX_BYTES, maxTotalBytes: TEMPLATE_MAX_BYTES };
/** A template file or zip on disk is read whole, so it is refused above this before it is read. */
export const TEMPLATE_ARCHIVE_MAX_BYTES = 2 * TEMPLATE_MAX_BYTES;
/** Longest relative path walked: a slug (64) under `routines/` plus a v1 file path (200), with room. */
const PATH_MAX = 300;

/** Hidden files and macOS archive litter stay behind: v1 refuses a path with a dot segment, and a Mac adds `.DS_Store`. */
function travels(path: string): boolean {
  return !path.split("/").some(segment => segment.startsWith(".") || segment === "__MACOSX");
}

// ── reading ─────────────────────────────────────────────────────────────────────────

/** Reads a directory template's files — the manifest, `skills/`, `routines/` — refusing links and anything over the limits. */
function readDirectoryFiles(root: string): { files: Map<string, Buffer> } | { problem: string } {
  const files = new Map<string, Buffer>();
  let entries = 0;
  let total = 0;
  const visit = (rel: string): string | undefined => {
    const full = join(root, rel);
    const stat = lstatSync(full);
    entries += 1;
    if (entries > LIMITS.maxEntries) return `The folder holds more than ${LIMITS.maxEntries} files and folders; a template holds at most that.`;
    if (stat.isSymbolicLink()) return `${rel} is a symbolic link; a template holds only files and folders, so nothing outside it is read through one.`;
    if (stat.isDirectory()) {
      for (const name of readdirSync(full).sort()) {
        const child = `${rel}/${name}`;
        if (!travels(child)) continue;
        if (child.length > PATH_MAX) return `${child.slice(0, 80)}…: the path is longer than ${PATH_MAX} characters.`;
        const problem = visit(child);
        if (problem !== undefined) return problem;
      }
      return undefined;
    }
    if (!stat.isFile()) return `${rel} is not a regular file.`;
    // O_NOFOLLOW: the file read is the one lstat saw, not a link swapped in since.
    const fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const size = fstatSync(fd).size;
      if (size > LIMITS.maxFileBytes) return `${rel} is ${size} bytes; a template file is at most ${LIMITS.maxFileBytes}.`;
      total += size;
      if (total > LIMITS.maxTotalBytes) return `The folder holds more than ${LIMITS.maxTotalBytes} bytes; a template is at most that.`;
      files.set(rel, readFileSync(fd));
    } finally {
      closeSync(fd);
    }
    return undefined;
  };
  try {
    for (const top of [DIR_MANIFEST, SKILLS_SUBDIR, ROUTINES_SUBDIR]) {
      if (lstatSync(join(root, top), { throwIfNoEntry: false }) === undefined) continue;
      const problem = visit(top);
      if (problem !== undefined) return { problem };
    }
  } catch (error) {
    return { problem: `Could not read ${root}: ${error instanceof Error ? error.message : String(error)}` };
  }
  return { files };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The fill-ins of a routine: a `fillins:` frontmatter list of `id:label`, and the "Ask the importing user for:" block v1 writes. */
function fillInsOf(text: string): TemplateFillIn[] {
  const parsed = parseSkillFile(text);
  const fillIns: TemplateFillIn[] = [];
  const declared = parsed.meta.fillin ?? parsed.meta.fillins ?? parsed.meta.fill_ins;
  for (const part of typeof declared === "string" ? declared.split(",") : []) {
    const [id, label] = part.split(":").map(s => s.trim());
    if (id && label) fillIns.push({ id, label });
  }
  const ask = parsed.body.match(/Ask the importing user for:\n((?:- .*\n?)*)/);
  for (const line of ask?.[1]?.split("\n") ?? []) {
    const m = /^- (.+?)(?:\s*\(`?\{(\w+)\}`?\))?$/.exec(line.trim());
    if (m === null) continue;
    const label = m[1]!.trim();
    const id = m[2] ?? label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    if (!fillIns.some(f => f.id === id)) fillIns.push({ id, label });
  }
  return fillIns;
}

/** Assembles a v1 document from a directory template's files and hands it to `parseTemplate`. */
function fromFiles(raw: ReadonlyMap<string, Buffer>): Read {
  const files = new Map<string, string>();
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  for (const [path, bytes] of raw) {
    try {
      files.set(path, utf8.decode(bytes));
    } catch {
      return { problem: `${path} is not UTF-8 text; binaries do not travel in a template.` };
    }
  }
  const manifestText = files.get(DIR_MANIFEST);
  if (manifestText === undefined) return { problem: `No ${DIR_MANIFEST} found.` };
  let manifest: unknown;
  try {
    manifest = JSON.parse(manifestText);
  } catch (error) {
    return { problem: `${DIR_MANIFEST} is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!isRecord(manifest)) return { problem: `${DIR_MANIFEST} is not a JSON object.` };
  if (manifest.format !== TEMPLATE_DIR_FORMAT) {
    return { problem: `${DIR_MANIFEST} says format "${String(manifest.format ?? "(none)")}"; a template folder is ${TEMPLATE_DIR_FORMAT} (a ${TEMPLATE_FORMAT} file is imported as a file).` };
  }
  for (const key of ["skills", "routines"]) {
    if (key in manifest) return { problem: `${DIR_MANIFEST} lists ${key}; in a template folder they are ${key}/<slug>/${SKILL_FILENAME}.` };
  }

  const groups: Record<string, Map<string, Record<string, string>>> = { [SKILLS_SUBDIR]: new Map<string, Record<string, string>>(), [ROUTINES_SUBDIR]: new Map<string, Record<string, string>>() };
  for (const [path, text] of files) {
    const [top, slug, ...rest] = path.split("/");
    if (top !== SKILLS_SUBDIR && top !== ROUTINES_SUBDIR) continue;
    if (slug === undefined || rest.length === 0) return { problem: `${path}: a file in ${top}/ belongs in a folder of its own, ${top}/<slug>/.` };
    const group = groups[top]!.get(slug) ?? {};
    group[rest.join("/")] = text;
    groups[top]!.set(slug, group);
  }
  const entriesOf = (top: string) => [...groups[top]!.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (const top of [SKILLS_SUBDIR, ROUTINES_SUBDIR]) {
    for (const [slug, group] of entriesOf(top)) if (group[SKILL_FILENAME] === undefined) return { problem: `${top}/${slug} has no ${SKILL_FILENAME}.` };
  }
  // Name and description come from each SKILL.md's frontmatter inside parseTemplate, as for a v1 file without them.
  const skills: Pick<TemplateSkill, "slug" | "files">[] = entriesOf(SKILLS_SUBDIR).map(([slug, group]) => ({ slug, files: group }));
  const routines = entriesOf(ROUTINES_SUBDIR).map(([slug, group]) => ({ slug, files: group, fillIns: fillInsOf(group[SKILL_FILENAME]!) }));
  const { format: _format, ...rest } = manifest;
  return parseTemplate({ ...rest, format: TEMPLATE_FORMAT, skills, routines });
}

/** Reads a directory template. Only `template.json`, `skills/` and `routines/` are read. */
export function fromDirectory(dir: string): Read {
  if (lstatSync(join(dir, DIR_MANIFEST), { throwIfNoEntry: false }) === undefined) return { problem: `No ${DIR_MANIFEST} found in ${dir}.` };
  const read = readDirectoryFiles(dir);
  return "problem" in read ? read : fromFiles(read.files);
}

/** Reads a zipped directory template: `template.json` at the root of the zip, or in its one top folder. */
export function fromZip(buffer: Buffer): Read {
  if (buffer.length > TEMPLATE_ARCHIVE_MAX_BYTES) return { problem: `The zip is over ${TEMPLATE_ARCHIVE_MAX_BYTES} bytes; a template is far smaller.` };
  const read = readZip(buffer, LIMITS);
  if ("problem" in read) return read;
  const files = new Map([...read.files].filter(([path]) => travels(path)));
  if (files.has(DIR_MANIFEST)) return fromFiles(files);
  const tops = new Set([...files.keys()].map(path => path.split("/")[0]!));
  const [top] = tops;
  if (tops.size === 1 && files.has(`${top}/${DIR_MANIFEST}`)) {
    return fromFiles(new Map([...files].map(([path, bytes]) => [path.slice(top!.length + 1), bytes])));
  }
  return { problem: `The zip does not hold a ${DIR_MANIFEST} at its root or in a single top folder.` };
}

/**
 * Reads a template a person points at: a v1 file, a template folder, or a zip of one (detected
 * by `.zip` or its `PK` signature). The server's shelf stamps a folder template through this.
 */
export function readTemplateAt(path: string): Read {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return { problem: `${path} does not exist.` };
  if (stat.isDirectory()) return fromDirectory(path);
  if (stat.size > TEMPLATE_ARCHIVE_MAX_BYTES) return { problem: `${path} is over ${TEMPLATE_ARCHIVE_MAX_BYTES} bytes; a template is far smaller.` };
  const bytes = readFileSync(path);
  return isZip(path, bytes) ? fromZip(bytes) : parseTemplate(bytes.toString("utf8"));
}

function isZip(path: string, bytes: Buffer): boolean {
  return path.toLowerCase().endsWith(".zip") || (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b);
}

/**
 * The template at a path, as the JSON text `agentbox template import` sends: a v1 file's own
 * text, unchanged (the server parses it), or a folder's or zip's template as v1 JSON.
 */
export function readTemplatePath(path: string): { text: string } | { problem: string } {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return { problem: `${path}: no such file or directory.` };
  if (!stat.isDirectory() && stat.size > TEMPLATE_ARCHIVE_MAX_BYTES) return { problem: `${path} is over ${TEMPLATE_ARCHIVE_MAX_BYTES} bytes; a template is far smaller.` };
  const bytes = stat.isDirectory() ? undefined : readFileSync(path);
  if (bytes !== undefined && !isZip(path, bytes)) return { text: bytes.toString("utf8") };
  const read = bytes === undefined ? fromDirectory(path) : fromZip(bytes);
  return "problem" in read ? { problem: `${bytes === undefined ? "Directory" : "Zip"} template: ${read.problem}` } : { text: JSON.stringify(read.template) };
}

// ── writing ─────────────────────────────────────────────────────────────────────────

/** A template as a directory template's files. Throws on a slug or path that is not one relative name: it came from no parse. */
function toFiles(template: BotTemplate): Map<string, Buffer> {
  const manifest = {
    format: TEMPLATE_DIR_FORMAT,
    profile: template.profile,
    memory: template.memory,
    connectors: template.connectors,
    ...(template.bundles !== undefined && template.bundles.length > 0 ? { bundles: template.bundles } : {}),
    ...(template.learnings !== undefined && template.learnings.length > 0 ? { learnings: template.learnings } : {}),
    ...(template.gettingStarted !== undefined ? { gettingStarted: template.gettingStarted } : {}),
    ...(template.meta !== undefined ? { meta: template.meta } : {}),
  };
  const files = new Map<string, Buffer>([[DIR_MANIFEST, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8")]]);
  for (const [top, entries] of [[SKILLS_SUBDIR, template.skills], [ROUTINES_SUBDIR, template.routines]] as const) {
    for (const entry of entries) {
      for (const [path, content] of Object.entries(entry.files)) {
        const rel = `${top}/${entry.slug}/${path}`;
        if (entry.slug.includes("/") || !safeRelativePath(rel)) throw new Error(`"${rel}" is not a path inside the template.`);
        files.set(rel, Buffer.from(content, "utf8"));
      }
    }
  }
  return files;
}

/** Writes a template as a directory template. Refuses a target that exists and is not an empty folder. */
export function toDirectory(template: BotTemplate, dir: string): { written: string } | { problem: string } {
  const root = resolve(dir);
  const existing = lstatSync(root, { throwIfNoEntry: false });
  if (existing !== undefined && (!existing.isDirectory() || readdirSync(root).length > 0)) {
    return { problem: `${dir} already exists and is not an empty folder; choose a new path with -o.` };
  }
  let files: Map<string, Buffer>;
  try {
    files = toFiles(template);
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
  mkdirSync(root, { recursive: true });
  for (const [rel, bytes] of files) {
    const target = resolve(root, rel);
    if (!target.startsWith(root + sep)) return { problem: `"${rel}" would land outside ${dir}.` };
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes, { flag: "wx" });
  }
  return { written: root };
}

/** Packs a template as a zip of its directory form, under one top folder named for it. */
export function toZip(template: BotTemplate): Buffer {
  const folder = (template.meta?.sourceName ?? template.profile.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "template";
  return writeZip(toFiles(template), folder);
}

/**
 * Saves a template's JSON text where the flags say: one file (the default), a directory tree
 * or a zip, at `-o <path>` or under the agent's name. `said` is the line to print. The two
 * format flags are named by the command that takes them, so they are written where the
 * command's other flags are (the stable-surface check reads a command's flags from its code).
 */
export function saveTemplate(text: string, agent: string, flags: readonly string[], [directory, zipped]: readonly [string, string]): { said: string } | { problem: string } {
  const at = flags.indexOf("-o"), named = at >= 0 ? flags[at + 1] : undefined;
  const asDirectory = flags.includes(directory), asZip = flags.includes(zipped);
  if (!asDirectory && !asZip) {
    const target = named ?? `${agent}.lumenbox-template.json`;
    writeFileSync(target, text);
    return { said: `Saved ${target} (${text.length} bytes). Hand it to someone; they import it the same way.` };
  }
  const parsed = parseTemplate(text);
  if ("problem" in parsed) return { problem: `Template parse error: ${parsed.problem}` };
  if (asZip) {
    const target = named ?? `${agent}.lumenbox-template.zip`, zip = toZip(parsed.template);
    writeFileSync(target, zip);
    return { said: `Saved ${target} (${zip.length} bytes). Hand it to someone; they can import the zip directly.` };
  }
  const target = named ?? agent;
  const written = toDirectory(parsed.template, target);
  if ("problem" in written) return written;
  return { said: `Saved directory template to ${target}/. Hand it to someone; they can import the directory.` };
}

// ── shelf ───────────────────────────────────────────────────────────────────────────

/** Directory templates under a folder, in the shelf's shape; one that does not read is left off. */
export function directoryShelfTemplates(templatesDir: string): {
  slug: string; name: string; title: string; description: string; skills: string[]; routines: string[]; connectors: string[]; memoryCount: number; path: string;
}[] {
  if (!existsSync(templatesDir)) return [];
  return readdirSync(templatesDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && isTemplateDirectory(join(templatesDir, entry.name)))
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(entry => {
      const path = join(templatesDir, entry.name);
      const read = fromDirectory(path);
      if ("problem" in read) return [];
      const t = read.template;
      return [{
        slug: entry.name, name: t.profile.name, title: t.profile.title ?? "", description: t.profile.description,
        skills: t.skills.map(s => s.name), routines: t.routines.map(r => r.name), connectors: t.connectors, memoryCount: t.memory.length, path,
      }];
    });
}
