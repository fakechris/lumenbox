/** Plan a release from the actual Linux build context. The previous multi-platform index
 * records its inputs, so even a new runner needs only registry metadata to decide reuse.
 * The context includes the apt locks this run's check wrote (scripts/box-apt.mjs, INV-3087).
 * So Debian's packages are inputs. The time they were checked is not. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { requireLockArgs, ARCHES, LOCK_DIR, lockSummary, requireVerifiedLocks } from "./box-apt.mjs";
import { releaseEngineBuildArgs, requireReleasePlatforms } from "./image-release.mjs";

const hash = data => createHash("sha256").update(data).digest("hex");
const versionPattern = /^\d+\.\d+\.\d+$/;
const receipt = new RegExp(`^${LOCK_DIR}/[^/]+/receipt\\.json$`);

export function boxInputs(root, args) {
  const files = [];
  function walk(dir) {
    for (const entry of readdirSync(join(root, dir)).sort()) {
      const name = join(dir, entry);
      const path = join(root, name);
      const stat = lstatSync(path);
      if (stat.isDirectory()) { walk(name); continue; }
      if (stat.isSymbolicLink()) { files.push([name, "link", readlinkSync(path)]); continue; }
      // When Debian was asked is the receipt's business, never the image's: same answer, same inputs.
      if (receipt.test(name.split("\\").join("/"))) continue;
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
  // Both architectures, checked on this run. A missing, stale or snapshot check stops the release.
  for (const checked of requireVerifiedLocks("docker/box", ARCHES)) {
    for (const line of lockSummary(checked, "docker/box")) console.log(line);
  }
  const inputs = boxInputs("docker/box", [...requireLockArgs, ...releaseEngineBuildArgs(process.env)]);
  const raw = previousIndex(REFRESH_RUNTIME === "true", () =>
    execFileSync("docker", ["buildx", "imagetools", "inspect", "--raw", `${IMAGE}:latest`], { stdio: "pipe" }));
  const plan = releasePlan(VERSION, inputs, raw, REFRESH_RUNTIME === "true");
  console.log(`${plan.reuse ? "Reuse" : "Build"} Box ${plan.version} for App ${VERSION} (${inputs})`);
  for (const [key, value] of Object.entries(plan)) appendFileSync(GITHUB_OUTPUT, `${key}=${value}\n`);
}
