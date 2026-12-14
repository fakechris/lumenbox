/** One private registry per run. Every build starts on a fresh BuildKit node.
 * Only the baseline publishes cache, so experiments cannot prime one another. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, cpSync, openSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requireLockArgs, resolveArch } from "./box-apt.mjs";
import { boxInputs, releasePlan } from "./box-release.mjs";
import { releaseEngineBuildArgs } from "./image-release.mjs";
import { platformLayers } from "./image-delta.mjs";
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
// Exercise sibling isolation on the opt-in full image. The native image matrix checks the default pair.
const pins = [...requireLockArgs, ...releaseEngineBuildArgs({ LUMENBOX_RELEASE_ENGINES: "opencode,claude,pi,mcode" })];
const results = { arch, commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), samples: {} };
const save = () => writeFileSync(report, JSON.stringify(results, null, 2) + "\n");
let url;
const inspect = ref => JSON.parse(execFileSync("curl", ["-fsS", "-H",
  "Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json",
  url + "/manifests/" + ref.split("@").pop()], { encoding: "utf8" }));

async function sample(kind, args = pins) {
  const builder = name + "-" + kind;
  const metadata = join(dir, kind + ".json");
  const log = join(dir, kind + ".log");
  const useCache = kind === "daemon" || kind === "engine" || kind === "refresh";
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
    const layers = platformLayers(repo, repo + "@" + digest, arch, inspect);
    const baseline = new Map(results.samples.baseline?.layers);
    const transfer = await measureTransfer(baseline, layers, arch, async id => {
      const response = await fetch(url + "/blobs/" + id, { redirect: "error" });
      assert.equal(response.status, 200);
      return response.body;
    }, kind === "baseline" ? () => {} : console.log);
    const progress = readFileSync(log, "utf8");
    const cachedSteps = progress.match(/^#\d+ CACHED$/gm)?.length ?? 0;
    results.samples[kind] = { digest, layers: [...layers], cachedSteps, ...transfer };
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
} finally {
  try { docker("rm", "-fv", name); } catch { /* no registry if startup failed */ }
  try { docker("network", "rm", name); } finally { rmSync(dir, { recursive: true, force: true }); }
}
