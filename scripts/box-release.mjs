/** Plan a release from the actual Linux build context. The previous multi-platform index
 * records its inputs, so even a new runner needs only registry metadata to decide reuse. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { releaseEngineBuildArgs, requireReleasePlatforms } from "./image-release.mjs";

const hash = data => createHash("sha256").update(data).digest("hex");
const versionPattern = /^\d+\.\d+\.\d+$/;

// Freeze once in preflight. Both native builders must use the same interval even across midnight.
export function aptEpoch(now = Date.now()) {
  return String(Math.floor(now / (7 * 86400000)));
}

export function runtimeArgs(args, epoch) {
  if (!/^\d+$/.test(epoch)) throw new Error("Missing apt refresh interval");
  return [...args, "--build-arg", "APT_EPOCH=" + epoch];
}

export function boxInputs(root, args) {
  const files = [];
  function walk(dir) {
    for (const entry of readdirSync(join(root, dir)).sort()) {
      const name = join(dir, entry);
      const path = join(root, name);
      const stat = lstatSync(path);
      if (stat.isDirectory()) { walk(name); continue; }
      if (stat.isSymbolicLink()) { files.push([name, "link", readlinkSync(path)]); continue; }
      let data = readFileSync(path);
      // Exclude only the two generated provenance stamps. A changed bundler format
      // conservatively changes the hash. Never rewrite the bundles that ship.
      if (name === "package.json") {
        const { version, buildCommit, ...rest } = JSON.parse(data);
        data = JSON.stringify(rest);
      }
      if (name === "boxd.cjs") {
        data = data.toString().replace(/^var define_BOXD_BUILD_default = \{ version: "\d+\.\d+\.\d+", commit: "[a-f0-9]{40}" \};$/m, "// daemon build stamp");
      }
      files.push([name, stat.mode & 0o777, hash(data)]);
    }
  }
  walk("");
  return hash(JSON.stringify([args, files]));
}

export function previousIndex(refresh, inspect) {
  if (refresh) return "{}";
  try {
    return inspect();
  } catch (error) {
    if (/manifest[_ ]unknown|:latest: not found/i.test(String(error.stderr))) return "{}";
    throw error;
  }
}

export function releasePlan(version, inputs, raw, refresh = false) {
  if (!versionPattern.test(version) || !/^[a-f0-9]{64}$/.test(inputs)) throw new Error("Invalid release identity");
  const index = JSON.parse(raw);
  const annotations = index.annotations ?? {};
  const previous = annotations["org.opencontainers.image.version"];
  if (!refresh && annotations["com.lumenbox.inputs"] === inputs) {
    if (!versionPattern.test(previous)) throw new Error("Invalid previous Box version");
    requireReleasePlatforms({ images: index.manifests.map(m => m.platform ?? {}) }, previous);
    return { version: previous, inputs, reuse: true, digest: `sha256:${hash(raw)}` };
  }
  return { version, inputs, reuse: false, digest: "" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { VERSION, IMAGE, GITHUB_OUTPUT, REFRESH_RUNTIME } = process.env;
  const epoch = aptEpoch();
  const inputs = boxInputs("docker/box", runtimeArgs(releaseEngineBuildArgs(process.env), epoch));
  appendFileSync(GITHUB_OUTPUT, "epoch=" + epoch + "\n");
  const raw = previousIndex(REFRESH_RUNTIME === "true", () =>
    execFileSync("docker", ["buildx", "imagetools", "inspect", "--raw", `${IMAGE}:latest`], { stdio: "pipe" }));
  const plan = releasePlan(VERSION, inputs, raw, REFRESH_RUNTIME === "true");
  console.log(`${plan.reuse ? "Reuse" : "Build"} Box ${plan.version} for App ${VERSION} (${inputs})`);
  for (const [key, value] of Object.entries(plan)) appendFileSync(GITHUB_OUTPUT, `${key}=${value}\n`);
}
