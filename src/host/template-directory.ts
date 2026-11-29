/**
 * Directory-based template format: read and write `BotTemplate` as a directory tree
 * where skills, routines, and standing files are real files on disk — not escaped strings
 * inside a JSON blob.
 *
 * The directory is the authoring form; the JSON (`lumenbox-template/1`) is the wire format.
 * This module bridges the two: `fromDirectory` assembles a `BotTemplate` from a tree,
 * `toDirectory` explodes a template into one. `toZip`/`fromZip` add zip transport with no
 * third-party dependency (minimal zip via `node:zlib`).
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import {
  type BotTemplate,
  type TemplateSkill,
  type TemplateRoutine,
  type TemplateFillIn,
  type TemplateMemory,
  TEMPLATE_FORMAT,
  TEMPLATE_FILE_MAX_BYTES,
  parseTemplate,
} from "./template.ts";
import { SKILL_FILENAME, parseSkillFile } from "./skills.ts";

// ── constants ───────────────────────────────────────────────────────────────────────

const DIR_MANIFEST = "template.json";
const SKILLS_SUBDIR = "skills";
const ROUTINES_SUBDIR = "routines";
const STANDING_SUBDIR = "standing";

/** Is this path a directory-based template? A directory with a `template.json` inside. */
export function isTemplateDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory() && existsSync(join(path, DIR_MANIFEST));
  } catch {
    return false;
  }
}

// ── fromDirectory: directory → BotTemplate ──────────────────────────────────────────

interface DirManifest {
  format?: string;
  profile?: {
    name?: string;
    title?: string;
    description?: string;
    descriptionZh?: string;
    avatarColor?: string;
    tools?: string | string[];
  };
  memory?: { kind?: string; text?: string; at?: string }[];
  connectors?: string[];
  bundles?: unknown[];
  learnings?: unknown[];
  gettingStarted?: { skill?: string };
  meta?: Record<string, unknown>;
}

/** Recursively read all files under a directory, keyed by relative path. */
function readFilesRecursive(dir: string, prefix = ""): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      Object.assign(files, readFilesRecursive(full, rel));
    } else if (entry.isFile()) {
      const stat = statSync(full);
      if (stat.size <= TEMPLATE_FILE_MAX_BYTES) {
        try {
          files[rel] = readFileSync(full, "utf8");
        } catch {
          // skip non-text files silently
        }
      }
    }
  }
  return files;
}

/** Read a skill or routine from a subdirectory. Returns undefined if no SKILL.md. */
function readSkillDir(dir: string): { slug: string; files: Record<string, string> } | undefined {
  if (!existsSync(join(dir, SKILL_FILENAME))) return undefined;
  const slug = basename(dir);
  const files = readFilesRecursive(dir);
  if (files[SKILL_FILENAME] === undefined) return undefined;
  return { slug, files };
}

/**
 * Reads a directory-based template and returns a `BotTemplate`.
 * The directory must contain `template.json`; skills and routines are
 * discovered from `skills/` and `routines/` subdirectories.
 */
export function fromDirectory(dir: string): { template: BotTemplate } | { problem: string } {
  const manifestPath = join(dir, DIR_MANIFEST);
  if (!existsSync(manifestPath)) {
    return { problem: `No ${DIR_MANIFEST} found in ${dir}.` };
  }

  let manifest: DirManifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as DirManifest;
  } catch (error) {
    return { problem: `${DIR_MANIFEST} is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }

  // Read skills
  const skills: TemplateSkill[] = [];
  const skillsDir = join(dir, SKILLS_SUBDIR);
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const result = readSkillDir(join(skillsDir, entry.name));
      if (result === undefined) continue;
      const parsed = parseSkillFile(result.files[SKILL_FILENAME]!);
      const meta = parsed.meta;
      skills.push({
        slug: result.slug,
        name: (meta.name?.trim() || result.slug).slice(0, 72),
        description: (meta.description?.trim() || "").slice(0, 400),
        files: result.files,
      });
    }
  }

  // Read routines
  const routines: TemplateRoutine[] = [];
  const routinesDir = join(dir, ROUTINES_SUBDIR);
  if (existsSync(routinesDir)) {
    for (const entry of readdirSync(routinesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const result = readSkillDir(join(routinesDir, entry.name));
      if (result === undefined) continue;
      const parsed = parseSkillFile(result.files[SKILL_FILENAME]!);
      const meta = parsed.meta;
      // Extract fillIns from SKILL.md frontmatter
      const fillIns: TemplateFillIn[] = [];
      const fillInsRaw = meta.fillin ?? meta.fillins ?? meta.fill_ins;
      if (typeof fillInsRaw === "string") {
        // Parse "id:label, id:label" or just use the ask-the-importing-user block
        for (const part of fillInsRaw.split(",")) {
          const [id, label] = part.split(":").map(s => s.trim());
          if (id && label) fillIns.push({ id, label });
        }
      }
      // Also scan the body for "Ask the importing user for:" pattern
      const askMatch = parsed.body.match(/Ask the importing user for:\n((?:- .*\n?)*)/);
      if (askMatch !== null) {
        for (const line of askMatch[1]!.split("\n")) {
          const m = /^- (.+?)(?:\s*\(`?\{(\w+)\}`?\))?$/.exec(line.trim());
          if (m !== null) {
            const label = m[1]!.trim();
            const id = m[2] ?? label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
            if (!fillIns.some(f => f.id === id)) fillIns.push({ id, label });
          }
        }
      }
      routines.push({
        slug: result.slug,
        name: (meta.name?.trim() || result.slug).slice(0, 72),
        description: (meta.description?.trim() || "").slice(0, 400),
        files: result.files,
        fillIns,
      });
    }
  }

  // Assemble the BotTemplate as a v1 JSON object, then validate it through parseTemplate
  const memory: TemplateMemory[] = (manifest.memory ?? [])
    .filter((m): m is { kind: string; text: string; at?: string } => typeof m.text === "string" && m.text.trim() !== "")
    .map(m => ({
      kind: m.kind === "pitfall" ? "pitfall" as const : "fact" as const,
      text: m.text.trim(),
      ...(m.at !== undefined ? { at: m.at } : {}),
    }));

  const v1: Record<string, unknown> = {
    format: TEMPLATE_FORMAT,
    profile: manifest.profile ?? {},
    memory,
    skills,
    routines,
    connectors: manifest.connectors ?? [],
    ...(manifest.bundles !== undefined ? { bundles: manifest.bundles } : {}),
    ...(manifest.learnings !== undefined ? { learnings: manifest.learnings } : {}),
    ...(manifest.gettingStarted !== undefined ? { gettingStarted: manifest.gettingStarted } : {}),
    ...(manifest.meta !== undefined ? { meta: manifest.meta } : {}),
  };

  return parseTemplate(v1);
}

// ── toDirectory: BotTemplate → directory ────────────────────────────────────────────

/**
 * Writes a `BotTemplate` to a directory tree. Creates the directory if it doesn't exist.
 * Returns the path written to.
 */
export function toDirectory(template: BotTemplate, dir: string): void {
  mkdirSync(dir, { recursive: true });

  // Write template.json (without embedded skill/routine files)
  const manifest: Record<string, unknown> = {
    format: "lumenbox-template/2",
    profile: {
      name: template.profile.name,
      ...(template.profile.title !== undefined ? { title: template.profile.title } : {}),
      description: template.profile.description,
      ...(template.profile.avatarColor !== undefined ? { avatarColor: template.profile.avatarColor } : {}),
      ...(template.profile.tools !== undefined ? { tools: template.profile.tools } : {}),
    },
    memory: template.memory,
    connectors: template.connectors,
    ...(template.bundles !== undefined && template.bundles.length > 0 ? { bundles: template.bundles } : {}),
    ...(template.learnings !== undefined && template.learnings.length > 0 ? { learnings: template.learnings } : {}),
    ...(template.gettingStarted !== undefined ? { gettingStarted: template.gettingStarted } : {}),
    ...(template.meta !== undefined ? { meta: template.meta } : {}),
  };
  writeFileSync(join(dir, DIR_MANIFEST), JSON.stringify(manifest, null, 2) + "\n", "utf8");

  // Write skills
  const writeSkillFiles = (baseDir: string, entries: readonly TemplateSkill[]) => {
    if (entries.length === 0) return;
    mkdirSync(baseDir, { recursive: true });
    for (const entry of entries) {
      const entryDir = join(baseDir, entry.slug);
      for (const [path, content] of Object.entries(entry.files)) {
        const fullPath = join(entryDir, path);
        const parentDir = fullPath.substring(0, fullPath.lastIndexOf("/"));
        mkdirSync(parentDir, { recursive: true });
        writeFileSync(fullPath, content, "utf8");
      }
    }
  };

  writeSkillFiles(join(dir, SKILLS_SUBDIR), template.skills);
  writeSkillFiles(join(dir, ROUTINES_SUBDIR), template.routines);
}

// ── shelf: scan both formats ────────────────────────────────────────────────────────

/**
 * Discover directory-based templates alongside the existing JSON scan.
 * Returns the same `ShelfTemplate` shape that `shelfTemplates()` returns for JSON files.
 */
export function directoryShelfTemplates(templatesDir: string): {
  slug: string;
  name: string;
  title: string;
  description: string;
  descriptionZh?: string;
  skills: string[];
  routines: string[];
  connectors: string[];
  memoryCount: number;
  path: string;
}[] {
  if (!existsSync(templatesDir)) return [];
  return readdirSync(templatesDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(templatesDir, entry.name, DIR_MANIFEST)))
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(entry => {
      const dir = join(templatesDir, entry.name);
      const result = fromDirectory(dir);
      if ("problem" in result) return [];
      const t = result.template;
      const profileRaw = JSON.parse(readFileSync(join(dir, DIR_MANIFEST), "utf8")) as DirManifest;
      return [{
        slug: entry.name,
        name: t.profile.name,
        title: t.profile.title ?? "",
        description: t.profile.description,
        ...(profileRaw.profile?.descriptionZh !== undefined ? { descriptionZh: profileRaw.profile.descriptionZh } : {}),
        skills: t.skills.map(s => s.name),
        routines: t.routines.map(r => r.name),
        connectors: t.connectors,
        memoryCount: t.memory.length,
        path: dir,
      }];
    });
}

// ── zip: minimal zip create/extract using node:zlib ─────────────────────────────────

function crc32(buf: Buffer): number {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function u16(n: number): Buffer { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; }
function u32(n: number): Buffer { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }

/**
 * Pack a `BotTemplate` into a zip buffer. First writes to a temp directory via
 * `toDirectory`, then zips it up. No external dependency.
 */
export function toZip(template: BotTemplate): Buffer {
  const tmp = mkdtempSync(join(tmpdir(), "lmbox-tpl-"));
  try {
    const slug = template.meta?.sourceName ?? template.profile.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const root = join(tmp, slug);
    toDirectory(template, root);
    return zipDirectory(root, slug);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Create a zip from a directory, keeping paths relative to the given prefix. */
function zipDirectory(dir: string, prefix: string): Buffer {
  const entries: { path: string; data: Buffer }[] = [];
  const collect = (d: string, rel: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      const childFull = join(d, entry.name);
      if (entry.isDirectory()) {
        collect(childFull, childRel);
      } else if (entry.isFile()) {
        entries.push({ path: `${prefix}/${childRel}`, data: readFileSync(childFull) });
      }
    }
  };
  collect(dir, "");

  const localHeaders: Buffer[] = [];
  const centralHeaders: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuffer = Buffer.from(entry.path, "utf8");
    const compressed = deflateRawSync(entry.data, { level: 6 });
    const crc = crc32(entry.data);

    // Local file header
    const local = Buffer.concat([
      Buffer.from("504b0304", "hex"),     // local file header signature
      u16(20),                             // version needed
      u16(0),                              // flags
      u16(8),                              // compression: deflate
      u16(0), u16(0),                      // mod time/date
      u32(crc),                            // crc-32
      u32(compressed.length),              // compressed size
      u32(entry.data.length),              // uncompressed size
      u16(nameBuffer.length),              // file name length
      u16(0),                              // extra field length
      nameBuffer,
      compressed,
    ]);
    localHeaders.push(local);

    // Central directory header
    const central = Buffer.concat([
      Buffer.from("504b0102", "hex"),      // central directory signature
      u16(20),                             // version made by
      u16(20),                             // version needed
      u16(0),                              // flags
      u16(8),                              // compression: deflate
      u16(0), u16(0),                      // mod time/date
      u32(crc),
      u32(compressed.length),
      u32(entry.data.length),
      u16(nameBuffer.length),
      u16(0),                              // extra field length
      u16(0),                              // file comment length
      u16(0),                              // disk number
      u16(0),                              // internal attrs
      u32(0),                              // external attrs
      u32(offset),                         // relative offset of local header
      nameBuffer,
    ]);
    centralHeaders.push(central);
    offset += local.length;
  }

  const centralStart = offset;
  const centralSize = centralHeaders.reduce((s, b) => s + b.length, 0);

  // End of central directory
  const eocd = Buffer.concat([
    Buffer.from("504b0506", "hex"),
    u16(0), u16(0),                       // disk numbers
    u16(entries.length),                   // entries on disk
    u16(entries.length),                   // total entries
    u32(centralSize),
    u32(centralStart),
    u16(0),                               // comment length
  ]);

  return Buffer.concat([...localHeaders, ...centralHeaders, eocd]);
}

/**
 * Read a zip buffer and return a `BotTemplate`. Extracts to a temp directory,
 * reads as a directory template, then cleans up.
 */
export function fromZip(buffer: Buffer): { template: BotTemplate } | { problem: string } {
  const tmp = mkdtempSync(join(tmpdir(), "lmbox-tpl-"));
  try {
    try { unzipToDirectory(buffer, tmp); }
    catch (error) { return { problem: `Not a template archive: ${error instanceof Error ? error.message : String(error)}` }; }
    // Find the template root: either tmp itself has template.json, or a single
    // subdirectory does (common when zipping a folder)
    if (existsSync(join(tmp, DIR_MANIFEST))) {
      return fromDirectory(tmp);
    }
    const children = readdirSync(tmp, { withFileTypes: true }).filter(e => e.isDirectory());
    if (children.length === 1 && existsSync(join(tmp, children[0]!.name, DIR_MANIFEST))) {
      return fromDirectory(join(tmp, children[0]!.name));
    }
    return { problem: `Zip does not contain a ${DIR_MANIFEST} at root or in a single subdirectory.` };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * What an unpacked template may come to. A template is text: personas, SKILL.md files, a few
 * scripts. The archive may come from anybody (the page takes one a person was sent), and a few
 * kilobytes of zip can claim to inflate to gigabytes, so each file and the whole are capped and
 * the inflate stops at the cap instead of filling memory first.
 */
const UNZIP_FILE_MAX = 4 * 1024 * 1024, UNZIP_TOTAL_MAX = 16 * 1024 * 1024, UNZIP_FILES_MAX = 2_000;

/** Extract a zip buffer to a directory. Minimal parser — handles deflate and store. */
function unzipToDirectory(buffer: Buffer, dir: string): void {
  let pos = 0, files = 0, total = 0;
  while (pos + 4 <= buffer.length) {
    const sig = buffer.readUInt32LE(pos);
    if (sig !== 0x04034b50) break; // not a local file header
    const method = buffer.readUInt16LE(pos + 8);
    const compressedSize = buffer.readUInt32LE(pos + 18);
    const uncompressedSize = buffer.readUInt32LE(pos + 22);
    const nameLen = buffer.readUInt16LE(pos + 26);
    const extraLen = buffer.readUInt16LE(pos + 28);
    const name = buffer.subarray(pos + 30, pos + 30 + nameLen).toString("utf8");
    const dataStart = pos + 30 + nameLen + extraLen;
    const rawData = buffer.subarray(dataStart, dataStart + compressedSize);
    pos = dataStart + compressedSize;

    // Skip directory entries and paths that try to escape
    if (name.endsWith("/") || name.includes("..") || name.startsWith("/")) continue;

    let content: Buffer;
    if (uncompressedSize > UNZIP_FILE_MAX) throw new Error(`${name}: ${uncompressedSize} bytes is more than a template file may be (${UNZIP_FILE_MAX})`);
    if (++files > UNZIP_FILES_MAX) throw new Error(`more than ${UNZIP_FILES_MAX} files: not a template`);
    if (method === 0) {
      content = rawData;
    } else if (method === 8) {
      // The size in the header is the archive's own claim; the cap on the inflate is what holds.
      try { content = inflateRawSync(rawData, { maxOutputLength: UNZIP_FILE_MAX }); }
      catch (error) { throw new Error(`${name}: could not be unpacked within ${UNZIP_FILE_MAX} bytes (${error instanceof Error ? error.message : String(error)})`); }
      if (content.length !== uncompressedSize) {
        throw new Error(`${name}: inflated ${content.length} bytes, expected ${uncompressedSize}`);
      }
    } else {
      continue; // unsupported compression
    }

    total += content.length;
    if (total > UNZIP_TOTAL_MAX) throw new Error(`the archive unpacks to more than ${UNZIP_TOTAL_MAX} bytes: not a template`);
    const target = join(dir, name);
    mkdirSync(target.substring(0, target.lastIndexOf("/")), { recursive: true });
    writeFileSync(target, content);
  }
}

// ── a template as a person holds it: for the command line ──────────────────────────────

/** The template at a path, as its JSON text: a `.lumenbox-template.json` file, a directory with `template.json`, or a zip of one. */
export function readTemplatePath(path: string): { text: string } | { problem: string } {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return { problem: `${path}: no such file or directory.` };
  if (!stat.isDirectory() && !path.endsWith(".zip")) return { text: readFileSync(path, "utf8") };
  const read = stat.isDirectory() ? fromDirectory(path) : fromZip(readFileSync(path));
  return "problem" in read ? { problem: `${stat.isDirectory() ? "Directory" : "Zip"} template: ${read.problem}` } : { text: JSON.stringify(read.template) };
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
  toDirectory(parsed.template, target);
  return { said: `Saved directory template to ${target}/. Hand it to someone; they can import the directory.` };
}
