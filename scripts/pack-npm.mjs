/**
 * Stages a clean, self-contained `@lumenopen/lumenbox` npm package in `dist-npm/`
 * without disturbing root `package.json` (`agentbox`, Electron builder config, or release gates).
 *
 * Usage:
 *   npm run build && node scripts/pack-npm.mjs [--out dist-npm] [--version 0.5.18]
 */
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const outDir = resolve(root, flag("--out") || "dist-npm");

const cliArtifacts = ["dist/cli.js", "dist/org-pg-worker.js", "dist/catalog-data"];
const requiredArtifacts = [
  ...cliArtifacts,
  "vendor/a2ui.js",
  "docker/box/boxd.cjs",
];

for (const rel of requiredArtifacts) {
  if (!existsSync(join(root, rel))) {
    throw new Error(`Missing built artifact "${rel}". Run \`npm run build\` before packing npm.`);
  }
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const copyList = [
  ...cliArtifacts,
  "dist/third-party-licenses.txt",
  "vendor",
  "docker/box/boxd.cjs",
  "docker/box/check-documents.cjs",
  "assets/icons",
  "assets/fonts",
  "README.md",
  "README.zh.md",
  "skills/lumenbox/SKILL.md",
  "LICENSE",
];

for (const rel of copyList) {
  const src = join(root, rel);
  if (!existsSync(src)) continue;
  const dst = join(outDir, rel);
  mkdirSync(resolve(dst, ".."), { recursive: true });
  cpSync(src, dst, { recursive: true });
}

chmodSync(join(outDir, "dist/cli.js"), 0o755);

const npmPkg = {
  name: "@lumenopen/lumenbox",
  version,
  private: false,
  description: rootPkg.description,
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
  bin: rootPkg.bin,
  keywords: [
    "ai-agents",
    "computer-use",
    "docker",
    "multi-agent",
    "lumenbox",
    "lumenopen",
  ],
  dependencies: rootPkg.dependencies || {},
};

writeFileSync(join(outDir, "package.json"), `${JSON.stringify(npmPkg, null, 2)}\n`);
console.log(`Staged @lumenopen/lumenbox@${version} -> ${outDir}`);
