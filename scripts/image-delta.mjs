// Compare registry blobs before promoting either architecture. No image download required.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const digest = /^sha256:[0-9a-f]{64}$/;
const warningThreshold = 32 * 1024 * 1024;

export function platformLayers(repo, ref, arch, inspect) {
  let manifest = inspect(ref);
  // Buildx can wrap a native build in an OCI index with attestation manifests.
  if (manifest.manifests) {
    const matches = manifest.manifests.filter(m => m.platform?.os === "linux" && m.platform.architecture === arch);
    if (matches.length !== 1 || !digest.test(matches[0].digest)) throw new Error(`Expected one linux/${arch} image in ${ref}`);
    manifest = inspect(`${repo}@${matches[0].digest}`);
  }
  if (!Array.isArray(manifest.layers) || !manifest.layers.length ||
      manifest.layers.some(l => !digest.test(l.digest) || !Number.isSafeInteger(l.size) || l.size < 0)) {
    throw new Error(`Invalid layers for ${ref}`);
  }
  return new Map(manifest.layers.map(l => [l.digest, l.size]));
}

export function checkDelta(previous, next, arch, log = console.log) {
  const added = [...next].filter(([id]) => !previous.has(id));
  const bytes = added.reduce((sum, [, size]) => sum + size, 0);
  const summary = `linux/${arch}: ${added.length}/${next.size} new blobs, ${(bytes / 1048576).toFixed(2)} MiB vs baseline`;
  log(bytes > warningThreshold
    ? `::warning title=Large Box update::${summary}. Estimated download exceeds 32 MiB. Check cache reuse and dependency changes.`
    : summary);
  return bytes;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [repo, arch, candidate] = process.argv.slice(2);
  if (!digest.test(candidate) || !["amd64", "arm64"].includes(arch)) throw new Error("Expected release architecture and digest");
  const inspect = ref => JSON.parse(execFileSync("docker", ["buildx", "imagetools", "inspect", "--raw", ref], { encoding: "utf8" }));
  checkDelta(platformLayers(repo, `${repo}:latest`, arch, inspect),
    platformLayers(repo, `${repo}@${candidate}`, arch, inspect), arch);
}
