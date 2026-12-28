/**
 * Stages a standalone, zero-dependency `@lumenopen/lumenbox-relay` npm package in `dist-relay-npm/`.
 *
 * Usage:
 *   node scripts/pack-relay-npm.mjs [--out dist-relay-npm] [--version 0.5.25]
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, readdirSync, existsSync, lstatSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);
const flag = (name) => {
  const idx = argv.indexOf(name);
  return idx >= 0 ? argv[idx + 1] : undefined;
};

const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = (flag("--version") || rootPkg.version).replace(/^v/, "");
const outDir = resolve(root, flag("--out") || "dist-relay-npm");
const outFile = join(outDir, "dist", "cli.js");

// Never remove a caller-supplied tree. Only refresh an existing, generated relay package.
if (existsSync(outDir)) {
  const entries = readdirSync(outDir, { withFileTypes: true });
  if (lstatSync(outDir).isSymbolicLink() || (entries.length && (
    entries.some(e => e.name === "dist" ? !e.isDirectory() : !e.isFile() || !["package.json","README.md","LICENSE"].includes(e.name)) ||
    JSON.parse(readFileSync(join(outDir, "package.json"), "utf8")).name !== "@lumenopen/lumenbox-relay" ||
    readdirSync(join(outDir, "dist"), { withFileTypes: true }).some(e => !e.isFile() || e.name !== "cli.js")
  ))) throw new Error("Use an empty directory or a previously staged relay package");
}
mkdirSync(join(outDir, "dist"), { recursive: true });

const esbuildBin = join(root, "node_modules", ".bin", process.platform === "win32" ? "esbuild.cmd" : "esbuild");
const entrySource = [
  `import { runRelayCli } from ${JSON.stringify(join(root, "src/mobile-relay/relay-cli.ts"))};`,
  `const code = await runRelayCli(process.argv.slice(2), process.env, ${JSON.stringify(version)});`,
  `if (code !== 0) process.exitCode = code;`,
].join("\n");

execFileSync(
  esbuildBin,
  [
    "--bundle",
    "--platform=node",
    "--target=node22",
    "--format=esm",
    "--loader=ts",
    "--banner:js=#!/usr/bin/env node",
    `--outfile=${outFile}`,
    `--sourcefile=relay-bin.ts`,
  ],
  { input: entrySource, cwd: root, stdio: ["pipe", "inherit", "inherit"] },
);

chmodSync(outFile, 0o755);

copyFileSync(join(root, "deploy", "relay", "README.md"), join(outDir, "README.md"));
copyFileSync(join(root, "LICENSE"), join(outDir, "LICENSE"));

const relayPkg = {
  name: "@lumenopen/lumenbox-relay",
  version,
  private: false,
  description: "Standalone zero-knowledge WebSocket relay server for LumenBox personal Mac and mobile pairing.",
  type: "module",
  license: rootPkg.license || "GPL-3.0-only",
  homepage: "https://github.com/fakechris/lumenbox#readme",
  repository: {
    type: "git",
    url: "git+https://github.com/fakechris/lumenbox.git",
  },
  bugs: {
    url: "https://github.com/fakechris/lumenbox/issues",
  },
  publishConfig: {
    access: "public",
    registry: "https://registry.npmjs.org/",
  },
  engines: rootPkg.engines || { node: ">=22.18.0" },
  bin: {
    "lumenbox-relay": "./dist/cli.js",
  },
  files: ["dist", "README.md", "LICENSE"],
  keywords: [
    "lumenbox",
    "lumenopen",
    "relay",
    "websocket",
    "noise",
    "e2ee",
    "self-hosted",
  ],
  dependencies: {},
};

writeFileSync(join(outDir, "package.json"), `${JSON.stringify(relayPkg, null, 2)}\n`);
console.log(`Staged @lumenopen/lumenbox-relay@${version} -> ${outDir}`);
