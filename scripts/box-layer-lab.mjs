/** One private registry per run. Every build starts on a fresh BuildKit node.
 * Only the baseline publishes cache, so experiments cannot prime one another.
 *
 * Samples, each measured in compressed registry bytes against the baseline (full, all four engines):
 *   app      App-only release: inputs equal, the published digest reused, 0 bytes.
 *   recheck  Debian checked twice: equal locks mean equal inputs.
 *   daemon   a boxd edit: only the last three layers change.
 *   engine   Pi alone re-pinned: only Pi's layer changes; the runtime and the other engines stay.
 *   default  the default release (INV-3086): OpenCode and Pi only. What dropping Claude Code and
 *            MCode saves a cold client, and proof that the shared layers are the same blobs.
 *   chromium only the Chromium group rebuilt (INV-3088): every layer before its lock, every engine
 *            and the hostd/boxd/package layers stay. The rest is the measured cost of a browser update.
 *   cold, refresh  no cache: what a first install downloads, and a forced system refresh.
 *
 * Simulation boundaries, also written into the report: see BOUNDARIES below. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, cpSync, openSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requireLockArgs, resolveArch } from "./box-apt.mjs";
import { boxInputs, releasePlan } from "./box-release.mjs";
import { releaseEngineBuildArgs } from "./image-release.mjs";
import { layerComponents, platformManifest } from "./image-delta.mjs";
import { measureTransfer } from "./box-transfer.mjs";

const [arch, report] = process.argv.slice(2);
assert.ok(["amd64", "arm64"].includes(arch) && report);
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const name = "box-lab-" + randomUUID().slice(0, 12);
const registry = name + ":5000";
const repo = registry + "/lab";
const cache = "type=registry,ref=" + repo + ":buildcache-" + arch;
const dir = mkdtempSync(join(tmpdir(), "box-layer-"));
const context = join(dir, "box");
const config = join(dir, "buildkit.toml");
// Exercise sibling isolation on the opt-in full image. The default pair is measured beside it.
const pins = [...requireLockArgs, ...releaseEngineBuildArgs({ LUMENBOX_RELEASE_ENGINES: "opencode,claude,pi,mcode" })];
const defaults = [...requireLockArgs, ...releaseEngineBuildArgs({})];
const BOUNDARIES = [
  "chromium: the Chromium lock gains a comment line, which apt-install ignores, so its COPY and RUN rebuild and install " +
    "the same locked packages. A real update installs different .deb files of about the same size: the bytes are representative, not exact.",
  "chromium: a real update may also move a library an earlier group locked (GTK, NSS, fonts). That group's lock then changes, " +
    "it rebuilds, and the release log names it. This sample does not simulate that.",
  "chromium: layers after the browser that are not COPY --link (chown, payloads, links, contract) rebuild on a new parent; " +
    "their bytes are counted here.",
  "default: built from the baseline's cache, so newBytes is what a full-image client lacks; defaultBytes is what a cold client downloads.",
  "One architecture per job, a private registry and BuildKit node per run. Bytes are registry blob bytes, never cache-hit counts.",
];
const results = { arch, commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), boundaries: BOUNDARIES, samples: {} };
const save = () => writeFileSync(report, JSON.stringify(results, null, 2) + "\n");
let url;
const inspect = ref => JSON.parse(execFileSync("curl", ["-fsS", "-H",
  "Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json",
  url + "/manifests/" + ref.split("@").pop()], { encoding: "utf8" }));

async function sample(kind, args = pins) {
  const builder = name + "-" + kind;
  const metadata = join(dir, kind + ".json");
  const log = join(dir, kind + ".log");
  const useCache = ["daemon", "engine", "default", "chromium", "refresh"].includes(kind);
  const flags = kind === "baseline" ? ["--cache-to", cache + ",mode=max"] :
    useCache ? ["--cache-from", cache] : [];
  if (kind === "refresh") flags.push("--no-cache");
  docker("buildx", "create", "--name", builder, "--driver", "docker-container", "--driver-opt",
    "network=" + name, "--driver-opt", "image=moby/buildkit@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c",
    "--buildkitd-config", config);
  try {
    const fd = openSync(log, "w");
    try {
      execFileSync("docker", ["buildx", "build", "--builder", builder, "--progress=plain",
        "--platform", "linux/" + arch, ...flags, ...args, "--metadata-file", metadata,
        "--push", "--tag", repo + ":" + kind, context], { stdio: ["ignore", "inherit", fd] });
    } catch (error) {
      console.error(readFileSync(log, "utf8").slice(-3000));
      throw error;
    } finally { closeSync(fd); }
    const digest = JSON.parse(readFileSync(metadata))["containerimage.digest"];
    assert.match(digest, /^sha256:[a-f0-9]{64}$/);
    const manifest = platformManifest(repo, repo + "@" + digest, arch, inspect);
    const layers = manifest.layers;
    // The Dockerfile step behind each layer, from the image config's history, so a report says what changed.
    const configBlob = await fetch(url + "/blobs/" + inspect(manifest.ref).config.digest, { redirect: "error" });
    assert.equal(configBlob.status, 200);
    const names = layerComponents(manifest.order, await configBlob.json());
    const baseline = new Map(results.samples.baseline?.layers);
    const transfer = await measureTransfer(baseline, layers, arch, async id => {
      const response = await fetch(url + "/blobs/" + id, { redirect: "error" });
      assert.equal(response.status, 200);
      return response.body;
    }, kind === "baseline" ? () => {} : console.log);
    const progress = readFileSync(log, "utf8");
    const cachedSteps = progress.match(/^#\d+ CACHED$/gm)?.length ?? 0;
    const total = [...layers.values()].reduce((sum, size) => sum + size, 0);
    results.samples[kind] = {
      digest, layers: [...layers], order: manifest.order, steps: manifest.order.map(id => names.get(id) ?? "unknown"),
      cachedSteps, total, ...transfer, newLayers: transfer.added.map(id => [names.get(id) ?? "unknown", layers.get(id)]),
    };
    console.log(kind, digest, cachedSteps, "cached steps,", transfer.bytes, "blob bytes");
    save();
  } finally { docker("buildx", "rm", builder); }
}

try {
  cpSync("docker/box", context, { recursive: true, preserveTimestamps: true });
  writeFileSync(config, `[registry."${registry}"]\n  http = true\n`);
  docker("network", "create", name);
  docker("run", "-d", "--name", name, "--network", name, "-p", "127.0.0.1::5000",
    "registry@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373");
  url = "http://" + docker("port", name, "5000/tcp") + "/v2/lab";
  await sample("baseline");
  const inputs = boxInputs(context, pins);
  const pkgPath = join(context, "package.json");
  const pkg = readFileSync(pkgPath);
  const daemon = join(context, "boxd.cjs");
  const original = readFileSync(daemon);
  const version = JSON.parse(pkg).version;
  const next = version.replace(/\d+$/, n => String(Number(n) + 1));
  writeFileSync(pkgPath, JSON.stringify({ ...JSON.parse(pkg), version: next, buildCommit: "a".repeat(40) }));
  writeFileSync(daemon, original.toString().replace(/(var define_BOXD_BUILD_default = ).*;/,
    `$1{ version: "${next}", commit: "${"a".repeat(40)}" };`));
  // Both platform jobs independently exercise the planner. Its index requires both entries.
  const plan = releasePlan(next, boxInputs(context, pins), JSON.stringify({
    annotations: { "com.lumenbox.inputs": inputs, "org.opencontainers.image.version": version },
    manifests: ["amd64", "arm64"].map(architecture => ({ platform: { os: "linux", architecture } })),
  }));
  assert.ok(plan.reuse);
  assert.notEqual(readFileSync(daemon, "utf8"), original.toString());
  results.samples.app = { reuse: true, digest: results.samples.baseline.digest, bytes: 0 };
  save();
  writeFileSync(pkgPath, pkg);
  writeFileSync(daemon, original);
  // Debian checked a second time (INV-3087), beside the context so the samples below are untouched.
  // Equal locks mean equal inputs and the baseline digest reused. Unequal only if Debian published between.
  const again = join(dir, "recheck");
  mkdirSync(again);
  writeFileSync(join(again, "Dockerfile"), readFileSync(join(context, "Dockerfile")));
  const recheck = resolveArch(again, arch);
  const locks = Object.keys(recheck.groups).map(group => join("apt-lock", arch, group + ".lock"));
  const same = locks.every(lock => readFileSync(join(again, lock), "utf8") === readFileSync(join(context, lock), "utf8"));
  results.samples.recheck = { checkedAt: recheck.checkedAt, sameLocks: same, digest: same ? results.samples.baseline.digest : "rebuild" };
  console.log("recheck", same ? "same Debian packages: inputs and digest reused" : "Debian changed between the two checks");
  save();
  appendFileSync(daemon, "\n// daemon change\n");
  await sample("daemon");
  writeFileSync(daemon, original);
  const engine = pins.map(arg => arg.startsWith("PI_VERSION=") ? "PI_VERSION=0.86.0" : arg);
  assert.notDeepEqual(engine, pins);
  await sample("engine", engine);
  // INV-3086's default: OpenCode and Pi only, from the same cache.
  await sample("default", defaults);
  // INV-3088: only the Chromium group rebuilt. See BOUNDARIES for what this does and does not simulate.
  const browserLock = join(context, "apt-lock", arch, "chromium.lock");
  const locked = readFileSync(browserLock, "utf8");
  assert.match(locked, /^chromium\t/m, "the Chromium sample needs this run's checked lock");
  writeFileSync(browserLock, locked + "# box-layer-lab: simulated Chromium update, same packages\n");
  try { await sample("chromium"); } finally { writeFileSync(browserLock, locked); }
  await sample("cold");
  await sample("refresh");
  const { baseline, daemon: changed } = results.samples;
  assert.ok(changed.cachedSteps > 0 && baseline.layers.length > 3);
  assert.deepEqual(changed.layers.slice(0, -3), baseline.layers.slice(0, -3), "runtime or host rebuilt");
  assert.notEqual(changed.layers.at(-3)[0], baseline.layers.at(-3)[0]);
  // The four engine copies precede links, contract, hostd, boxd, package and seal.
  // A large engine is allowed. Replacing another engine's unchanged layer is a regression.
  const updated = results.samples.engine.layers;
  assert.equal(updated.length, baseline.layers.length);
  assert.deepEqual(updated.slice(0, -8), baseline.layers.slice(0, -8), "Pi update invalidated runtime, OpenCode or Claude");
  assert.notEqual(updated.at(-8)[0], baseline.layers.at(-8)[0], "expected a new Pi layer");
  assert.deepEqual(updated.at(-7), baseline.layers.at(-7), "Pi update invalidated mcode");

  // INV-3086: the default image shares every runtime and payload blob and the OpenCode and Pi layers.
  // By membership, not position: its two empty engine copies may be one blob.
  const lean = results.samples.default;
  const kept = new Set(lean.order);
  assert.ok(baseline.order.slice(0, -10).every(id => kept.has(id)), "the default image rebuilt a runtime or payload layer");
  assert.ok(kept.has(baseline.order.at(-10)) && kept.has(baseline.order.at(-8)), "the default image rebuilt the OpenCode or Pi layer");
  results.inv3086 = { fullBytes: baseline.total, defaultBytes: lean.total, savedBytes: baseline.total - lean.total };

  // INV-3088: a Chromium-only rebuild. Everything up to its lock COPY is the same blob, so are the four
  // engines and hostd, boxd and package (all COPY --link). Anything else that changed is listed with its bytes.
  const browser = results.samples.chromium;
  const at = baseline.steps.findIndex(step => step.includes("chromium.lock"));
  assert.ok(at > 0 && baseline.steps[at + 1]?.includes("apt-install chromium"), "the baseline's history names the Chromium lock and layer");
  assert.equal(browser.order.length, baseline.order.length);
  assert.deepEqual(browser.order.slice(0, at), baseline.order.slice(0, at), "a Chromium update rebuilt a desktop, tools, Python or policy layer");
  assert.notEqual(browser.order[at + 1], baseline.order[at + 1], "expected a new Chromium layer");
  assert.deepEqual(browser.order.slice(-10, -6), baseline.order.slice(-10, -6), "a Chromium update rebuilt an engine layer");
  assert.deepEqual(browser.order.slice(-4, -1), baseline.order.slice(-4, -1), "a Chromium update rebuilt hostd, boxd or package");
  const sizes = new Map(baseline.layers);
  results.chromiumOnly = {
    browserLayerBytes: sizes.get(baseline.order[at + 1]), newBytes: browser.bytes, newLayers: browser.newLayers,
    reusedBefore: at, totalBytes: browser.total,
  };
  save();
  console.log("INV-3086 default vs full:", results.inv3086);
  console.log("INV-3088 Chromium-only:", browser.bytes, "new bytes in", browser.added.length, "blobs");
} finally {
  try { docker("rm", "-fv", name); } catch { /* no registry if startup failed */ }
  try { docker("network", "rm", name); } finally { rmSync(dir, { recursive: true, force: true }); }
}
