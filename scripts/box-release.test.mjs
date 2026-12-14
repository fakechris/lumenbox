import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { boxInputs, previousIndex, releasePlan } from "./box-release.mjs";
import { aptGroups, baseImage, prepareLocalLocks, requireVerifiedLocks, resolveArch, resolverScript, UNLOCKED } from "./box-apt.mjs";

test("App provenance alone reuses both platforms while payloads and runtime pins invalidate reuse", t => {
  const fail = stderr => () => { throw Object.assign(new Error(stderr), { stderr }); };
  assert.equal(previousIndex(true, fail("unreachable")), "{}");
  assert.equal(previousIndex(false, fail("repo:latest: not found")), "{}");
  assert.equal(previousIndex(false, fail("manifest unknown")), "{}");
  assert.throws(() => previousIndex(false, fail("unauthorized")), /unauthorized/);
  const root = mkdtempSync(join(tmpdir(), "box-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (name, data) => writeFileSync(join(root, name), data);
  function stamp(version, commit, code = "run()") {
    put("package.json", JSON.stringify({ name: "agentbox", version, buildCommit: commit }));
    put("boxd.cjs", `var define_BOXD_BUILD_default = { version: "${version}", commit: "${commit}" };\n${code}`);
  }
  const inputs = () => boxInputs(root, ["PI_VERSION=1"]);
  stamp("0.5.0", "a".repeat(40));
  put("hostd.mjs", "host()");
  const key = inputs();
  const index = {
    annotations: { "org.opencontainers.image.version": "0.5.0", "com.lumenbox.inputs": key },
    manifests: ["amd64", "arm64"].map(architecture => ({ platform: { os: "linux", architecture } })),
  };
  const raw = JSON.stringify(index);
  stamp("0.5.1", "b".repeat(40));
  const plan = releasePlan("0.5.1", inputs(), raw);
  assert.equal(plan.reuse, true);
  assert.equal(plan.version, "0.5.0");
  assert.match(plan.digest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(releasePlan("0.5.1", inputs(), raw, true).reuse, false);
  assert.equal(releasePlan("0.5.1", inputs(), "{}").reuse, false);
  assert.notEqual(boxInputs(root, ["PI_VERSION=2"]), key);
  put("hostd.mjs", "newHost()");
  assert.equal(releasePlan("0.5.1", inputs(), raw).reuse, false);
  put("hostd.mjs", "host()");
  stamp("0.5.1", "b".repeat(40), "changed()");
  assert.notEqual(inputs(), key);
  index.manifests.pop();
  assert.throws(() => releasePlan("0.5.1", key, JSON.stringify(index)), /lacks linux\/arm64/);
});

const BASE = "debian@sha256:" + "3".repeat(64);
const DOCKERFILE = [
  `FROM ${BASE} AS runtime`,
  "COPY apt-install apt-lock/${TARGETARCH}/desktop.lock* /etc/lumenbox/apt-lock/",
  "RUN apt-install desktop \\",
  "      xvfb \\",
  "    # a comment inside the continuation is dropped, as Docker drops it",
  "    && echo configured",
  "COPY apt-install apt-lock/${TARGETARCH}/chromium.lock* /etc/lumenbox/apt-lock/",
  "RUN apt-install chromium chromium chromium-sandbox",
].join("\n") + "\n";

/** What the resolver prints in the base: two signed indexes, then each group's cumulative downloads. */
function debian({ lib = "1.0-1", chromium = "131.0-1~deb12u1", arch = "amd64", date = "Sat, 07 Dec 2026 10:00:00 UTC" } = {}) {
  const deb = (name, version, archive = "debian") => {
    const file = `${name}_${version.replace(":", "%3a")}_${arch}.deb`;
    const digest = createHash("sha256").update(name + version + arch).digest("hex");
    return `'http://deb.debian.org/${archive}/pool/main/${name[0]}/${name}/${file}' ${file} 1000 SHA256:${digest}`;
  };
  const desktop = [deb("xvfb", "2:21.1.7-3"), deb("libxfont", lib)];
  return ["@@keyring " + "a".repeat(64),
    "@@index deb.debian.org_debian_dists_bookworm_InRelease " + "b".repeat(64), "@@field Suite stable", `@@field Date ${date}`,
    "@@index deb.debian.org_debian-security_dists_bookworm-security_InRelease " + "c".repeat(64), "@@field Suite stable-security",
    "@@group desktop", ...desktop,
    "@@group chromium", ...desktop, deb("chromium", chromium, "debian-security"), deb("chromium-sandbox", chromium, "debian-security"),
    "@@done", ""].join("\n");
}

test("a release checks Debian per architecture; the same answer reuses the Box, any package change rebuilds, a failed check stops it", t => {
  const root = mkdtempSync(join(tmpdir(), "box-apt-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "Dockerfile"), DOCKERFILE);
  writeFileSync(join(root, "boxd.cjs"), "run()");
  assert.deepEqual(aptGroups(DOCKERFILE), [{ name: "desktop", packages: ["xvfb"] }, { name: "chromium", packages: ["chromium", "chromium-sandbox"] }]);
  const script = resolverScript(aptGroups(DOCKERFILE));
  assert.match(script, /apt-get update --error-on=any /, "a partly fetched index is an error, not a warning");
  assert.match(script, /Acquire::ForceHash=sha256 --print-uris -qq --no-install-recommends xvfb chromium chromium-sandbox /, "groups resolve cumulatively");
  assert.doesNotMatch(script, /Check-Valid-Until|allow-unauthenticated|allow-insecure/);

  const day = 86400000;
  const window1 = Date.UTC(2026, 11, 7, 10);
  const check = (at, options = {}) => {
    for (const arch of ["amd64", "arm64"]) resolveArch(root, arch, { run: () => debian({ ...options, arch }), now: () => at });
    requireVerifiedLocks(root, ["amd64", "arm64"], at + 3600000);
    return boxInputs(root, ["PI_VERSION=1"]);
  };
  const lock = (group, arch = "amd64") => readFileSync(join(root, "apt-lock", arch, group + ".lock"), "utf8");
  const first = check(window1);
  assert.match(lock("desktop"), /^xvfb\t2:21\.1\.7-3\tamd64\t[a-f0-9]{64}\t1000\tdeb\.debian\.org\/debian\t/m);
  assert.doesNotMatch(lock("chromium"), /^xvfb\t/m, "a group's lock holds what it adds, not what earlier groups installed");
  assert.match(lock("chromium"), /^chromium\t131\.0-1~deb12u1\tamd64\t.*deb\.debian\.org\/debian-security\t/m);
  const published = JSON.stringify({
    annotations: { "org.opencontainers.image.version": "0.5.0", "com.lumenbox.inputs": first },
    manifests: ["amd64", "arm64"].map(architecture => ({ platform: { os: "linux", architecture } })),
  });

  const bumped = DOCKERFILE.replace(BASE, "debian@sha256:" + "4".repeat(64));
  writeFileSync(join(root, "Dockerfile"), bumped);
  assert.throws(() => requireVerifiedLocks(root, ["amd64"], window1), /lock was resolved in/);
  assert.equal(releasePlan("0.5.1", check(window1), published).reuse, false);
  writeFileSync(join(root, "Dockerfile"), DOCKERFILE);

  // The next window's first release checks again. Debian moved its index date, not a package, so it reuses the Box.
  const again = check(window1 + 8 * day, { date: "Mon, 15 Dec 2026 10:00:00 UTC" });
  assert.equal(again, first, "the time of the check is not a build input");
  const reused = releasePlan("0.5.1", again, published);
  assert.deepEqual([reused.reuse, reused.version], [true, "0.5.0"], "an App-only release adds no Box bytes");
  assert.equal(releasePlan("0.5.1", again, published, true).reuse, false, "a manual refresh still rebuilds everything");

  // Only a library under a named package moved: its group's lock changes and the release rebuilds.
  const desktop = lock("desktop");
  const browser = lock("chromium");
  const indirect = check(window1 + 9 * day, { lib: "1.0-1+deb12u1" });
  assert.notEqual(indirect, first);
  assert.equal(releasePlan("0.5.1", indirect, published).reuse, false);
  assert.notEqual(lock("desktop"), desktop);
  assert.equal(lock("chromium"), browser, "a desktop library leaves the browser group's lock alone");

  // A browser security update rebuilds from the Chromium group, leaving the earlier group's lock.
  const security = check(window1 + 10 * day, { chromium: "131.0-1~deb12u2" });
  assert.notEqual(security, first);
  assert.equal(lock("desktop"), desktop);
  assert.match(lock("chromium"), /^chromium\t131\.0-1~deb12u2\t/m);

  // An index that cannot be read stops the check, and the last good locks stay as they were.
  const before = readFileSync(join(root, "apt-lock", "amd64", "receipt.json"), "utf8");
  const unreachable = () => {
    throw Object.assign(new Error("exit 3"), { stdout: "@@fail apt-get update\nErr:1 http://deb.debian.org/debian bookworm InRelease\n  Could not resolve 'deb.debian.org'\n" });
  };
  assert.throws(() => resolveArch(root, "amd64", { run: unreachable }), /Could not confirm Debian packages for linux\/amd64; the release stops, a failed check is not "no change":\napt-get update\nErr:1/);
  assert.throws(() => resolveArch(root, "amd64", { run: () => debian().replace("@@done\n", "") }), /stopped before every group/);
  assert.throws(() => resolveArch(root, "amd64", { run: () => debian().replace(/SHA256:[a-f0-9]+/, "MD5Sum:00") }), /no SHA-256 for xvfb/);
  assert.equal(readFileSync(join(root, "apt-lock", "amd64", "receipt.json"), "utf8"), before);

  // A check is not used forever: a re-run a day later must check again. A snapshot or a tampered lock never ships.
  assert.throws(() => requireVerifiedLocks(root, ["amd64"], window1 + 10 * day + 25 * 3600000), /linux\/amd64: Debian packages were checked 25\.0 h ago, over the 24 h limit; run node scripts\/box-apt\.mjs resolve amd64/);
  writeFileSync(join(root, "apt-lock", "arm64", "chromium.lock"), lock("chromium", "arm64").replace("deb12u2", "deb12u9"));
  assert.throws(() => requireVerifiedLocks(root, ["arm64"], window1 + 10 * day), /chromium\.lock is not the lock the check wrote/);
  assert.match(resolverScript(aptGroups(DOCKERFILE), "20261201T000000Z"), /snapshot\.debian\.org\/archive\/debian-security\/20261201T000000Z/);
  resolveArch(root, "amd64", { run: () => debian(), snapshot: "20261201T000000Z", now: () => window1 });
  assert.throws(() => requireVerifiedLocks(root, ["amd64"], window1), /resolved against snapshot 20261201T000000Z, which a release never ships/);

  // A local build without a recent check still builds, unlocked, and a release refuses exactly that.
  rmSync(join(root, "apt-lock"), { recursive: true });
  assert.match(prepareLocalLocks(root, ["amd64"], window1)[0], /linux\/amd64: unlocked local build/);
  assert.equal(lock("chromium"), UNLOCKED);
  assert.throws(() => requireVerifiedLocks(root, ["amd64"], window1), /linux\/amd64: Debian packages were not checked for this build/);
});

test("every apt group in the Box's Dockerfile installs from its own architecture's lock", () => {
  const dockerfile = readFileSync(new URL("../docker/box/Dockerfile", import.meta.url), "utf8");
  const groups = aptGroups(dockerfile);
  assert.ok(groups.find(group => group.name === "chromium")?.packages.includes("chromium-sandbox"), "the browser and its sandbox are checked together");
  for (const { name } of groups) {
    const copy = `COPY apt-install apt-lock/\${TARGETARCH}/${name}.lock* /etc/lumenbox/apt-lock/\nRUN apt-install ${name} `;
    assert.ok(dockerfile.includes(copy), `${name} installs from the lock copied just before it`);
  }
  assert.doesNotMatch(dockerfile, /apt-get (update|install)|APT_EPOCH/, "every apt install goes through a lock, and the calendar is not an input");

  // INV-3088. One Debian digest, and every stage descends from it.
  const stages = dockerfile.split(/^(?=FROM )/m).filter(text => text.startsWith("FROM ")).map(text => {
    const [, from, name] = text.match(/^FROM (\S+) AS (\S+)/) ?? assert.fail(`unnamed stage: ${text.split("\n")[0]}`);
    return { from, name, text, apt: /^RUN apt-install /m.test(text) };
  });
  const stage = name => stages.find(s => s.name === name) ?? assert.fail(`no stage ${name}`);
  assert.equal(dockerfile.match(/@sha256:[a-f0-9]{64}/g)?.length, 1, "the Debian digest is written once");
  assert.equal(stages[0].from, baseImage(dockerfile));
  assert.ok(stages.slice(1).every(s => stages.some(parent => parent.name === s.from)), "no stage starts from a second base");
  // The resolver resolves groups cumulatively in file order, so they must lie on one chain.
  const chain = stages.filter(s => s.apt);
  assert.deepEqual(chain.map(s => s.name), ["system", "runtime"]);
  assert.equal(stage("system").from, stages[0].name);
  assert.equal(stage("runtime").from, "system");
  assert.equal(stage("box").from, "runtime");
  // Engines build from the base plus Node, never from the desktop or the browser.
  const engines = stages.filter(s => s.name.startsWith("engine-") && s.name !== "engine-build");
  assert.deepEqual(engines.map(s => s.name).sort(), ["engine-claude", "engine-mcode", "engine-opencode", "engine-pi"]);
  for (const engine of engines) assert.equal(engine.from, "engine-build", `${engine.name} starts from engine-build`);
  assert.equal(stage("engine-build").from, stages[0].name);
  assert.doesNotMatch(stage("engine-build").text, /^(RUN|COPY (?!--link --from=system ))/m, "engine-build only copies Node in from system");

  // Chromium is the last group and the last runtime layer: after Python and uv, before the payloads.
  const runtime = stage("runtime").text;
  assert.equal(groups.at(-1).name, "chromium");
  const browser = runtime.indexOf("RUN apt-install chromium ");
  assert.ok(runtime.indexOf("pip install") < browser && runtime.indexOf("UV_VERSION") < browser, "Chromium comes after Python and uv");
  assert.doesNotMatch(runtime.slice(browser).split("\n").slice(1).join("\n"), /^(RUN|COPY|ADD) /m, "nothing in the runtime is rebuilt by a browser update");
  assert.ok(runtime.indexOf("policies/managed/agentbox.json") < browser, "the policy layer is not rebuilt by a browser update");
  for (const check of ["test -s /etc/chromium/policies/managed/agentbox.json", "test -x /usr/bin/chromium", "test -u /usr/lib/chromium/chrome-sandbox"]) {
    assert.ok(runtime.slice(browser).includes(check), `the browser layer checks: ${check}`);
  }
  assert.match(stage("box").text, /^COPY box-chrome \/usr\/local\/bin\/box-chrome$/m, "the launcher script is a payload, after the browser");
  const missing = mkdtempSync(join(tmpdir(), "box-apt-real-"));
  try {
    writeFileSync(join(missing, "Dockerfile"), dockerfile);
    mkdirSync(join(missing, "apt-lock"));
    assert.throws(() => requireVerifiedLocks(missing, ["arm64"]), /linux\/arm64: Debian packages were not checked/);
  } finally { rmSync(missing, { recursive: true, force: true }); }
});

test("the digest for packages inherited from Debian has its own daily update check", () => {
  const config = readFileSync(new URL("../.github/dependabot.yml", import.meta.url), "utf8");
  const docker = config.split(/^  - package-ecosystem: /m).find(entry => entry.startsWith("docker\n"));
  assert.match(docker ?? "", /^    directory: "\/docker\/box"$/m);
  assert.match(docker ?? "", /^    schedule:\n      interval: daily$/m);
});
