/**
 * The third-party components a release ships, and their licences (docs/106 §5 R10, INV-2217).
 *
 * Read from what is installed, not from a registry: the production dependency closure is walked
 * through `node_modules` the way Node resolves it (a package's own nested `node_modules` first, then
 * each parent's), starting from package.json's `dependencies`. Each package's `package.json` gives
 * its name, version, declared licence and home; its LICENSE / LICENCE / COPYING / NOTICE files give
 * the text. The app also ships Electron, a development dependency electron-builder packs as the
 * runtime, so it is listed too; Chromium's own notices ship beside it as LICENSES.chromium.html.
 *
 * Writes `dist/third-party-licenses.txt` (every component with its licence text, for a person, and
 * the file the app carries) and `dist/third-party-licenses.json` (the list, for release-check).
 * Sorted by name and version, with no dates, so two runs over one tree write the same bytes.
 * A component with neither a declared licence nor a licence file stops it: an unknown licence is a
 * question for a person before a release, not a blank line in the list.
 *
 * Not covered here: the box image's Debian packages (each ships its copyright file under
 * /usr/share/doc in the image) and the engines a release installs into it, which carry their own.
 *
 * Run by `npm run build` (build:licenses) and by scripts/dist.mjs before packing; release-check
 * refuses a release without it.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** Shipped although declared for development: the runtime electron-builder packs the app into. */
export const SHIPPED_DEV_DEPENDENCIES = ["electron"];

const NOTICE_FILE = /^(licen[cs]e|copying|notice)([.-].*)?$/i;

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** Where `name` resolves from a package at `fromDir`, as Node would: the nearest node_modules up the tree. */
function resolvePackage(root, fromDir, name) {
  let dir = fromDir;
  for (;;) {
    const candidate = join(dir, "node_modules", name, "package.json");
    if (existsSync(candidate)) return dirname(candidate);
    if (dir === root || dirname(dir) === dir) return undefined;
    dir = dirname(dir);
    // Step out of a scoped directory too (node_modules/@scope/pkg → node_modules).
    while (dir !== root && /(^|\/)node_modules(\/@[^/]+)?$/.test(dir)) dir = dirname(dir);
  }
}

function declaredLicense(manifest) {
  const { license, licenses } = manifest;
  if (typeof license === "string" && license.trim() !== "") return license.trim();
  if (license && typeof license === "object" && typeof license.type === "string") return license.type;
  if (Array.isArray(licenses)) {
    const types = licenses.map(entry => (typeof entry === "string" ? entry : entry?.type)).filter(Boolean);
    if (types.length > 0) return types.length === 1 ? types[0] : `(${types.join(" OR ")})`;
  }
  return undefined;
}

function homeOf(manifest) {
  const repo = typeof manifest.repository === "string" ? manifest.repository : manifest.repository?.url;
  return (typeof manifest.homepage === "string" ? manifest.homepage : undefined) ?? repo ?? undefined;
}

/**
 * Every component the artifact carries, from the tree at `root`: `{ name, version, license, home, files: [{ name, text }] }`.
 * Throws naming a dependency that is declared but not installed, because a list of what is not
 * there would be a list of guesses.
 */
export function thirdPartyComponents(root) {
  const manifest = readJson(join(root, "package.json"));
  const found = new Map();
  const queue = [
    ...Object.keys(manifest.dependencies ?? {}).map(name => ({ name, from: root, optional: false, follow: true })),
    // Electron's own dependencies download the binary at install time; the app carries the binary, not them.
    ...SHIPPED_DEV_DEPENDENCIES.filter(name => manifest.devDependencies?.[name] !== undefined).map(name => ({ name, from: root, optional: false, follow: false })),
  ];
  while (queue.length > 0) {
    const { name, from, optional, follow } = queue.shift();
    const dir = resolvePackage(root, from, name);
    if (dir === undefined) {
      if (optional) continue;
      throw new Error(`${name} is a production dependency of ${relative(root, from) || "the app"} but is not installed: run npm ci, then this again.`);
    }
    if (found.has(dir)) continue;
    const own = readJson(join(dir, "package.json"));
    const files = readdirSync(dir)
      .filter(file => NOTICE_FILE.test(file))
      .sort()
      .map(file => ({ name: file, text: readFileSync(join(dir, file), "utf8").replace(/\r\n/g, "\n").trimEnd() }));
    const home = homeOf(own);
    found.set(dir, { name: own.name ?? name, version: own.version ?? "", license: declaredLicense(own), ...(home !== undefined ? { home } : {}), files });
    if (!follow) continue;
    for (const dep of Object.keys(own.dependencies ?? {})) queue.push({ name: dep, from: dir, optional: false, follow });
    for (const dep of Object.keys(own.optionalDependencies ?? {})) queue.push({ name: dep, from: dir, optional: true, follow });
  }
  const components = [...found.values()].sort((a, b) => (a.name === b.name ? (a.version < b.version ? -1 : 1) : a.name < b.name ? -1 : 1));
  const unknown = components.filter(c => c.license === undefined && c.files.length === 0);
  if (unknown.length > 0) {
    throw new Error(`no licence declared and no licence file for: ${unknown.map(c => `${c.name}@${c.version}`).join(", ")}. Find out what it is under before shipping it.`);
  }
  return components;
}

export function renderText(product, components) {
  const lines = [
    `Third-party components shipped with ${product.name} ${product.version}`,
    `${product.name} itself is licensed ${product.license}. The components below are each under their own licence, reproduced as their authors published it.`,
    `${components.length} components.`,
    "",
  ];
  for (const c of components) {
    lines.push("=".repeat(78), `${c.name} ${c.version}`, `License: ${c.license ?? "see the text below"}`);
    if (c.home !== undefined) lines.push(`Source: ${c.home}`);
    for (const file of c.files) lines.push("", `--- ${file.name}`, file.text);
    if (c.files.length === 0) lines.push("", "(the package ships no licence file; its declared licence is above)");
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export function renderJson(product, components) {
  const list = components.map(({ name, version, license, home, files }) => ({ name, version, license: license ?? null, ...(home !== undefined ? { home } : {}), files: files.map(f => f.name) }));
  return `${JSON.stringify({ product: product.name, version: product.version, components: list }, null, 2)}\n`;
}

/** Writes both files under `<root>/dist` and returns their paths and the count. */
export function writeThirdPartyLicenses(root, outDir = join(root, "dist")) {
  const manifest = readJson(join(root, "package.json"));
  const product = { name: manifest.build?.productName ?? manifest.name, version: manifest.version, license: manifest.license };
  const components = thirdPartyComponents(root);
  mkdirSync(outDir, { recursive: true });
  const text = join(outDir, "third-party-licenses.txt");
  const json = join(outDir, "third-party-licenses.json");
  writeFileSync(text, renderText(product, components));
  writeFileSync(json, renderJson(product, components));
  return { text, json, count: components.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  try {
    const written = writeThirdPartyLicenses(root);
    console.log(`[third-party-licenses] ${written.count} components → ${relative(root, written.text)}, ${relative(root, written.json)}`);
  } catch (error) {
    console.error(`[third-party-licenses] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
