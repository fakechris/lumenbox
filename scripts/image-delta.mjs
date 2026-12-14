// Compare registry blobs before shipping either architecture. No image download required.
// INV-3085: the baseline is the Box the last *published* App release pinned in its notes, never a
// tag. `latest` moves with every Box build, including one whose release later failed, so measuring
// against it reported 3.46 MiB for an arm64 update that cost a 0.5.1 user 937.92 MiB.
// These are manifest estimates; box-transfer.mjs measures what a client actually receives.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const digest = /^sha256:[0-9a-f]{64}$/;
const versionPattern = /^\d+\.\d+\.\d+$/;
const warningThreshold = 32 * 1024 * 1024;
const mib = bytes => (bytes / 1048576).toFixed(2);

/** One architecture's layers in manifest order, and the platform manifest they were read from. */
export function platformManifest(repo, ref, arch, inspect) {
  let manifest = inspect(ref);
  let resolved = ref;
  // Buildx can wrap a native build in an OCI index with attestation manifests.
  if (manifest.manifests) {
    const matches = manifest.manifests.filter(m => m.platform?.os === "linux" && m.platform.architecture === arch);
    if (matches.length !== 1 || !digest.test(matches[0].digest)) throw new Error(`Expected one linux/${arch} image in ${ref}`);
    resolved = `${repo}@${matches[0].digest}`;
    manifest = inspect(resolved);
  }
  if (!Array.isArray(manifest.layers) || !manifest.layers.length ||
      manifest.layers.some(l => !digest.test(l.digest) || !Number.isSafeInteger(l.size) || l.size < 0)) {
    throw new Error(`Invalid layers for ${ref}`);
  }
  // A blob listed twice is downloaded once, so the map counts it once.
  return { ref: resolved, order: manifest.layers.map(l => l.digest), layers: new Map(manifest.layers.map(l => [l.digest, l.size])) };
}

export function platformLayers(repo, ref, arch, inspect) {
  return platformManifest(repo, ref, arch, inspect).layers;
}

export function checkDelta(previous, next, arch, log = console.log) {
  const { added, bytes } = deltaReport(previous, next, arch);
  const summary = `linux/${arch}: ${added}/${next.size} new blobs, ${mib(bytes)} MiB vs baseline`;
  log(bytes > warningThreshold
    ? `::warning title=Large Box update::${summary}. Estimated download exceeds 32 MiB. Check cache reuse and dependency changes.`
    : summary);
  return bytes;
}

const compareVersions = (a, b) => {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

/** The Box a release's notes pin; the release job appends this line (see release.yml). */
export function releasedBox(body, repo) {
  const pins = [...String(body ?? "").matchAll(/^Box image: `([^`\s]+):(\d+\.\d+\.\d+)` \(`(sha256:[0-9a-f]{64})`\)\s*$/gm)];
  const pin = pins.at(-1);
  if (!pin || pin[1] !== repo) return undefined;
  return { version: pin[2], digest: pin[3] };
}

/**
 * What a user of the newest published App release older than `version` is running. Drafts,
 * prereleases and versions with no release (a failed run) never count: nobody installed them.
 * A release that does not name its Box is a missing baseline, said as such, not an older guess.
 */
export function formalBaseline(releases, version, repo) {
  if (!versionPattern.test(version)) throw new Error(`Invalid App version ${version}`);
  const formal = releases
    .filter(r => !r.draft && !r.prerelease && /^v\d+\.\d+\.\d+$/.test(r.tag_name ?? ""))
    .map(r => ({ app: r.tag_name.slice(1), body: r.body }))
    .filter(r => compareVersions(r.app, version) < 0)
    .sort((a, b) => compareVersions(b.app, a.app));
  const previous = formal[0];
  if (!previous) return { missing: `no published App release before ${version}` };
  const box = releasedBox(previous.body, repo);
  if (!box) return { app: previous.app, missing: `the App ${previous.app} release notes do not name a ${repo} digest` };
  return { app: previous.app, box: box.version, digest: box.digest };
}

/** Which Dockerfile step made each layer, from the image config's history, when it lines up. */
export function layerComponents(order, config) {
  const steps = (config?.history ?? []).filter(step => !step.empty_layer);
  const components = new Map();
  if (steps.length !== order.length) return components;
  order.forEach((id, i) => {
    const step = String(steps[i].created_by ?? "").replace(/^(?:RUN (?:\|\d+ .*? )?)?\/bin\/sh -c (#\(nop\) )?/, "").replace(/ # buildkit$/, "").replace(/\s+/g, " ").trim();
    if (!components.has(id)) components.set(id, step.length > 120 ? `${step.slice(0, 117)}...` : step || "unknown");
  });
  return components;
}

export function deltaReport(baseline, layers, arch, components = new Map()) {
  const entries = [...layers];
  const total = entries.reduce((sum, [, size]) => sum + size, 0);
  if (!baseline) return { arch, total, layers: entries.length, baseline: false };
  const added = entries.filter(([id]) => !baseline.has(id));
  const largest = added.reduce((max, entry) => (!max || entry[1] > max[1] ? entry : max), undefined);
  return {
    arch, total, layers: entries.length, baseline: true,
    added: added.length, bytes: added.reduce((sum, [, size]) => sum + size, 0), reused: entries.length - added.length,
    largest: largest && { digest: largest[0], size: largest[1], component: components.get(largest[0]) ?? "unknown" },
  };
}

/** One line per architecture, a workflow warning when there is no baseline or the update is large. */
export function reportLine(report, base) {
  const head = `linux/${report.arch}`;
  if (!report.baseline) {
    return `::warning title=Box delta unknown::${head}: ${base.missing}, so there is no incremental estimate (not zero). A client without the previous Box downloads ${mib(report.total)} MiB compressed.`;
  }
  const largest = report.largest ? `; largest new layer ${mib(report.largest.size)} MiB from ${report.largest.component}` : "";
  const counts = `${report.added}/${report.layers} new blobs, ${mib(report.bytes)} MiB new of ${mib(report.total)} MiB compressed`;
  const summary = `${head}: manifest estimate vs Box ${base.box} (App ${base.app}): ${counts}, ${report.reused} reused${largest}`;
  return report.bytes > warningThreshold
    ? `::warning title=Large Box update::${summary}. Estimated download exceeds 32 MiB. Check cache reuse and dependency changes.`
    : summary;
}

export function summaryTable(reports, base) {
  const against = base.digest ? `Box ${base.box} pinned by App ${base.app} (\`${base.digest}\`)` : `no baseline: ${base.missing}`;
  const largest = r => (r.largest ? `${mib(r.largest.size)} MiB: ${r.largest.component.replace(/\|/g, "\\|")}` : "none");
  const rows = reports.map(r => r.baseline
    ? `| linux/${r.arch} | ${mib(r.total)} | ${mib(r.bytes)} | ${r.added}/${r.layers} | ${r.reused} | ${largest(r)} |`
    : `| linux/${r.arch} | ${mib(r.total)} | unknown | unknown | unknown | unknown |`);
  return [
    "### Box download estimate", "",
    `Compared with ${against}. Manifest estimate; client-measured bytes come from \`scripts/box-transfer.mjs\`.`, "",
    "| Platform | Compressed MiB | New MiB | New blobs | Reused | Largest new layer |",
    "|---|---|---|---|---|---|",
    ...rows, "",
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [repo, candidate, version] = process.argv.slice(2);
  if (!repo || !digest.test(String(candidate).slice(repo.length + 1)) || !String(candidate).startsWith(`${repo}@`) || !versionPattern.test(version ?? "")) {
    throw new Error("Usage: image-delta.mjs <repo> <repo>@sha256:<digest> <app-version>");
  }
  const run = (command, args) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const inspect = ref => JSON.parse(run("docker", ["buildx", "imagetools", "inspect", "--raw", ref]));
  const config = ref => {
    try { return JSON.parse(run("docker", ["buildx", "imagetools", "inspect", "--format", "{{json .Image}}", ref])); }
    catch { return undefined; }
  };
  const releases = run("gh", ["api", "--paginate", `repos/${process.env.GITHUB_REPOSITORY}/releases?per_page=100`,
    "--jq", ".[] | {tag_name, draft, prerelease, body: ((.body // \"\") | split(\"\\n\") | map(select(startswith(\"Box image: \"))) | join(\"\\n\"))}"]).split("\n").filter(Boolean).map(line => JSON.parse(line));
  const base = formalBaseline(releases, version, repo);
  const reports = ["amd64", "arm64"].map(arch => {
    const next = platformManifest(repo, candidate, arch, inspect);
    const previous = base.digest && platformLayers(repo, `${repo}@${base.digest}`, arch, inspect);
    const report = deltaReport(previous, next.layers, arch, layerComponents(next.order, config(next.ref)));
    console.log(reportLine(report, base));
    return report;
  });
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryTable(reports, base));
}
