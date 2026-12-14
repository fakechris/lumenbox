/**
 * What the Box's Debian packages are, decided before the build rather than by the calendar (INV-3087).
 *
 * The build used to take a seven-day APT_EPOCH. Its value changed every week whether or not Debian
 * had changed anything we install. Because an ARG reaches every later RUN, the first release of
 * each week rebuilt the whole runtime and every user downloaded it again. And between those weeks
 * a security update waited for the next one.
 *
 * Now each release checks first. In the digest-pinned base, natively on each architecture, it
 * resolves every `RUN apt-install <group>` of the Dockerfile against Debian's signed indexes. That
 * covers each group's named packages, every transitive dependency and every security update. It
 * writes one lock per group: name, version, architecture, the .deb's SHA-256, size and the
 * archive it came from. The locks sit in the build context, so they are build inputs. The
 * same resolution yields the same inputs, which reuse the published Box. A changed one (a
 * Chromium fix, or only a library under it) rebuilds from the group it changed. The time of the
 * check is not an input: it goes in a receipt beside the locks, which boxInputs leaves out and
 * the release refuses once it is older than MAX_CHECK_AGE_MS. `docker/box/apt-install` installs
 * exactly the locked versions and checks every .deb against its locked digest. A check that cannot
 * complete (an index unreachable, unsigned, expired or partly fetched) stops the release. It is
 * never read as "nothing changed".
 *
 *   node scripts/box-apt.mjs resolve <amd64|arm64> [--snapshot <YYYYMMDDTHHMMSSZ>]
 *
 * `--snapshot` resolves against snapshot.debian.org at a fixed instant, to show that two checks
 * of one archive state agree. Such a lock is never accepted for a release build.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { RELEASE_PLATFORMS } from "./image-release.mjs";

export const requireLockArgs = ["--build-arg", "REQUIRE_APT_LOCK=1"];
export const LOCK_DIR = "apt-lock";
export const UNLOCKED = "unlocked\n";
export const ARCHES = RELEASE_PLATFORMS.map(platform => platform.split("/")[1]);
/** A check older than this is not used for a release build. The release workflow repeats the check each time. */
export const MAX_CHECK_AGE_MS = 24 * 3600 * 1000;
const SKEW_MS = 5 * 60 * 1000;
const sha256 = data => createHash("sha256").update(data).digest("hex");
const packageName = /^[a-z0-9][a-z0-9+.-]+$/;

/** The apt groups the Dockerfile installs, in build order: `RUN apt-install <group> <package>…`. */
export function aptGroups(dockerfile) {
  const lines = dockerfile.split("\n");
  const groups = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^RUN apt-install ([a-z][a-z0-9-]*)(.*)$/);
    if (!match) continue;
    let text = match[2];
    // As Docker reads a continuation: comment lines inside it are dropped.
    while (text.trimEnd().endsWith("\\") && !text.includes("&&") && i + 1 < lines.length) {
      const next = lines[++i];
      if (next.trim().startsWith("#")) continue;
      text = text.trimEnd().slice(0, -1) + " " + next;
    }
    const packages = text.split("&&")[0].replace(/\\\s*$/, "").trim().split(/\s+/).filter(Boolean);
    const bad = packages.filter(name => !packageName.test(name));
    if (bad.length) throw new Error(`apt group ${match[1]} names ${bad.join(", ")}, which is not a Debian package name`);
    if (!packages.length) throw new Error(`apt group ${match[1]} installs nothing`);
    if (groups.some(group => group.name === match[1])) throw new Error(`apt group ${match[1]} is declared twice`);
    groups.push({ name: match[1], packages });
  }
  if (!groups.length) throw new Error("docker/box/Dockerfile has no RUN apt-install group");
  return groups;
}

/** The digest-pinned base every check and build starts from. */
export function baseImage(dockerfile) {
  const match = dockerfile.match(/^FROM (debian@sha256:[a-f0-9]{64})\b/m);
  if (!match) throw new Error("docker/box/Dockerfile does not start from a digest-pinned Debian base");
  return match[1];
}

/**
 * The shell run inside the base. Each group is resolved cumulatively (all groups up to it), so
 * a group's lock holds what its RUN adds to what the earlier groups installed.
 */
export function resolverScript(groups, snapshot) {
  if (snapshot !== undefined && !/^\d{8}T\d{6}Z$/.test(snapshot)) throw new Error("--snapshot takes YYYYMMDDTHHMMSSZ");
  const sources = "/etc/apt/sources.list.d/debian.sources";
  const lines = [
    "set -eu",
    "export DEBIAN_FRONTEND=noninteractive",
    `grep -q '^Signed-By:' ${sources} || { echo '@@fail the base names an apt source without Signed-By'; exit 3; }`,
  ];
  let update = "apt-get update --error-on=any";
  if (snapshot) {
    lines.push(`sed -i -e 's|http://deb.debian.org/debian-security$|http://snapshot.debian.org/archive/debian-security/${snapshot}|' ` +
      `-e 's|http://deb.debian.org/debian$|http://snapshot.debian.org/archive/debian/${snapshot}|' ${sources}`);
    // An archived Release is past its Valid-Until by design. The signature is still checked.
    update += " -o Acquire::Check-Valid-Until=false";
  }
  lines.push(
    `if ! ${update} >/tmp/update.log 2>&1 || grep -Eq '^(W:|E:|Err:)' /tmp/update.log; then echo '@@fail apt-get update'; cat /tmp/update.log; exit 3; fi`,
    "ls /var/lib/apt/lists/*_InRelease >/dev/null 2>&1 || { echo '@@fail no signed InRelease index'; exit 3; }",
    "for f in /var/lib/apt/lists/*_Release; do [ ! -e \"$f\" ] || { echo \"@@fail unsigned index $f\"; exit 3; }; done",
    "echo \"@@keyring $(sha256sum /usr/share/keyrings/debian-archive-keyring.gpg | cut -d' ' -f1)\"",
    "for f in /var/lib/apt/lists/*_InRelease; do",
    "  echo \"@@index $(basename \"$f\") $(sha256sum \"$f\" | cut -d' ' -f1)\"",
    "  sed -n -e '/^-----BEGIN PGP SIGNATURE/q' -e 's/^\\(Origin\\|Suite\\|Codename\\|Date\\|Valid-Until\\): /@@field \\1 /p' \"$f\"",
    "done",
  );
  const cumulative = [];
  for (const group of groups) {
    cumulative.push(...group.packages);
    lines.push(
      `echo '@@group ${group.name}'`,
      `if ! apt-get install -o Acquire::ForceHash=sha256 --print-uris -qq --no-install-recommends ${cumulative.join(" ")} >/tmp/group.log 2>&1; ` +
        `then echo '@@fail resolving ${group.name}'; cat /tmp/group.log; exit 4; fi`,
      "cat /tmp/group.log",
    );
  }
  lines.push("echo '@@done'");
  return lines.join("\n") + "\n";
}

function entryFromUri(line) {
  const match = line.match(/^'([^']+)' (\S+) (\d+) (\S+)$/);
  if (!match) return undefined;
  const [, uri, file, size, digest] = match;
  const hash = digest.match(/^SHA256:([a-f0-9]{64})$/i);
  if (!hash) throw new Error(`apt gave no SHA-256 for ${file}, so its content cannot be confirmed`);
  const parts = file.match(/^([^_]+)_([^_]+)_([^_]+)\.deb$/);
  if (!parts) throw new Error(`unexpected package file name ${file}`);
  const url = new URL(uri);
  const pool = url.pathname.indexOf("/pool/");
  if (pool < 0) throw new Error(`${file} comes from outside an archive pool: ${uri}`);
  return {
    name: parts[1], version: decodeURIComponent(parts[2]), arch: parts[3],
    sha256: hash[1].toLowerCase(), size: Number(size), archive: url.host + url.pathname.slice(0, pool), file,
  };
}

/** Reads the resolver's output: the signed indexes it read, and each group's own packages. */
export function parseResolution(output, groups) {
  const failed = output.indexOf("@@fail");
  if (failed >= 0) throw new Error(output.slice(failed + 7).trim().split("\n").slice(0, 20).join("\n"));
  if (!/^@@done$/m.test(output)) throw new Error("the resolver stopped before every group was resolved");
  const indexes = [];
  let keyring;
  const cumulative = new Map();
  let current;
  for (const line of output.split("\n")) {
    if (line.startsWith("@@keyring ")) keyring = line.slice(10).trim();
    else if (line.startsWith("@@index ")) {
      const [file, digest] = line.slice(8).trim().split(" ");
      indexes.push({ file, sha256: digest, fields: {} });
    } else if (line.startsWith("@@field ")) {
      const [, key, value] = line.match(/^@@field (\S+) (.*)$/) ?? [];
      if (key && indexes.length) indexes.at(-1).fields[key] = value;
    } else if (line.startsWith("@@group ")) {
      current = line.slice(8).trim();
      cumulative.set(current, new Map());
    } else if (line === "@@done") current = undefined;
    else if (current !== undefined && line.trim() !== "") {
      const entry = entryFromUri(line.trim());
      if (!entry) throw new Error(`unexpected apt output while resolving ${current}: ${line.trim()}`);
      cumulative.get(current).set(entry.name, entry);
    }
  }
  if (!/^[a-f0-9]{64}$/.test(keyring ?? "")) throw new Error("the resolver did not report the archive keyring");
  if (!indexes.length) throw new Error("the resolver read no signed index");
  const locks = {};
  let before = new Map();
  for (const group of groups) {
    const now = cumulative.get(group.name);
    if (!now) throw new Error(`the resolver did not resolve ${group.name}`);
    const own = [];
    for (const [name, entry] of now) {
      const earlier = before.get(name);
      if (earlier && earlier.version !== entry.version) throw new Error(`${name} resolved to ${earlier.version} and then ${entry.version}`);
      if (!earlier) own.push(entry);
    }
    locks[group.name] = own.sort((a, b) => a.name.localeCompare(b.name));
    before = now;
  }
  return { keyring, indexes, locks };
}

/** One group's lock: stable text, so one resolution always gives the same bytes. */
export function lockText(group, entries) {
  const rows = entries.map(e => [e.name, e.version, e.arch, e.sha256, e.size, e.archive, e.file].join("\t"));
  return [`# apt-install ${group}: what this group adds, resolved by scripts/box-apt.mjs (INV-3087)`,
    "# name\tversion\tarch\tsha256\tsize\tarchive\tfile", ...rows].join("\n") + "\n";
}

/** Writes an architecture's locks and its receipt. The check time is in the receipt only. */
export function writeLocks(context, arch, { base, snapshot, resolution, checkedAt }) {
  const dir = join(context, LOCK_DIR, arch);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const groups = {};
  for (const [group, entries] of Object.entries(resolution.locks)) {
    const text = lockText(group, entries);
    writeFileSync(join(dir, group + ".lock"), text);
    groups[group] = { packages: entries.length, sha256: sha256(text) };
  }
  const receipt = {
    receipt: 1, arch, checkedAt: new Date(checkedAt).toISOString(), base, snapshot: snapshot ?? null,
    keyring: resolution.keyring, indexes: resolution.indexes, groups,
  };
  writeFileSync(join(dir, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
  return receipt;
}

const readReceipt = dir => {
  try { return JSON.parse(readFileSync(join(dir, "receipt.json"), "utf8")); } catch { return undefined; }
};

/**
 * Holds a release build to a complete, recent, non-snapshot check of the current Dockerfile, for
 * each architecture it builds. Returns the receipts. Every refusal names what to do.
 */
export function requireVerifiedLocks(context, arches, now = Date.now()) {
  const dockerfile = readFileSync(join(context, "Dockerfile"), "utf8");
  const groups = aptGroups(dockerfile).map(group => group.name);
  const base = baseImage(dockerfile);
  const again = arch => `run node scripts/box-apt.mjs resolve ${arch} (the release workflow does this on every run)`;
  return arches.map(arch => {
    const dir = join(context, LOCK_DIR, arch);
    const receipt = readReceipt(dir);
    if (!receipt) throw new Error(`linux/${arch}: Debian packages were not checked for this build; ${again(arch)}`);
    if (receipt.snapshot) throw new Error(`linux/${arch}: the apt lock was resolved against snapshot ${receipt.snapshot}, which a release never ships; ${again(arch)}`);
    if (receipt.base !== base) throw new Error(`linux/${arch}: the apt lock was resolved in ${receipt.base}, not the Dockerfile's ${base}; ${again(arch)}`);
    const at = Date.parse(receipt.checkedAt);
    if (!Number.isFinite(at) || at > now + SKEW_MS) throw new Error(`linux/${arch}: the apt check time ${receipt.checkedAt} is not believable; ${again(arch)}`);
    const hours = (now - at) / 3600000;
    if (now - at > MAX_CHECK_AGE_MS) {
      throw new Error(`linux/${arch}: Debian packages were checked ${hours.toFixed(1)} h ago, over the ${MAX_CHECK_AGE_MS / 3600000} h limit; ${again(arch)}`);
    }
    const files = readdirSync(dir).filter(name => name.endsWith(".lock")).map(name => name.slice(0, -5)).sort();
    if (files.join() !== [...groups].sort().join() || Object.keys(receipt.groups ?? {}).sort().join() !== [...groups].sort().join()) {
      throw new Error(`linux/${arch}: the apt locks cover ${files.join(", ") || "nothing"}, the Dockerfile installs ${groups.join(", ")}; ${again(arch)}`);
    }
    for (const group of groups) {
      const text = readFileSync(join(dir, group + ".lock"), "utf8");
      if (text === UNLOCKED || sha256(text) !== receipt.groups[group].sha256) {
        throw new Error(`linux/${arch}: ${group}.lock is not the lock the check wrote; ${again(arch)}`);
      }
    }
    return receipt;
  });
}

/**
 * A local developer build: a recent check is used as it is; otherwise the architecture's locks
 * are replaced by `unlocked` placeholders, and apt-install installs Debian's current versions as
 * the build always did. Returns what was done, to be said.
 */
export function prepareLocalLocks(context, arches, now = Date.now()) {
  const dockerfile = readFileSync(join(context, "Dockerfile"), "utf8");
  const groups = aptGroups(dockerfile).map(group => group.name);
  return arches.map(arch => {
    try {
      requireVerifiedLocks(context, [arch], now);
      return `linux/${arch}: installing the apt lock checked ${readReceipt(join(context, LOCK_DIR, arch)).checkedAt}`;
    } catch (error) {
      const dir = join(context, LOCK_DIR, arch);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      for (const group of groups) writeFileSync(join(dir, group + ".lock"), UNLOCKED);
      return `linux/${arch}: unlocked local build, Debian's current versions (${error.message.replace(/;[\s\S]*$/, "")})`;
    }
  });
}

/** What a check found, for the release log: each group's size and digest, and Chromium's version. */
export function lockSummary(receipt, context) {
  const lines = [`linux/${receipt.arch}: checked ${receipt.checkedAt}${receipt.snapshot ? ` at snapshot ${receipt.snapshot}` : ""}`];
  for (const index of receipt.indexes) {
    lines.push(`  index ${index.fields.Suite ?? index.file} ${index.fields.Date ?? "undated"} sha256:${index.sha256.slice(0, 12)}`);
  }
  for (const [group, info] of Object.entries(receipt.groups)) {
    let extra = "";
    if (context) {
      const text = readFileSync(join(context, LOCK_DIR, receipt.arch, group + ".lock"), "utf8");
      const chromium = text.split("\n").find(row => row.startsWith("chromium\t"));
      if (chromium) extra = ` (chromium ${chromium.split("\t")[1]})`;
    }
    lines.push(`  ${group}: ${info.packages} packages, sha256:${info.sha256.slice(0, 12)}${extra}`);
  }
  return lines;
}

/** Runs the check in the pinned base for one architecture. Fails loudly; never an empty result. */
export function resolveArch(context, arch, { snapshot, run, now = Date.now } = {}) {
  if (!ARCHES.includes(arch)) throw new Error(`resolve takes one of ${ARCHES.join(", ")}`);
  const dockerfile = readFileSync(join(context, "Dockerfile"), "utf8");
  const groups = aptGroups(dockerfile);
  const base = baseImage(dockerfile);
  const script = resolverScript(groups, snapshot);
  const exec = run ?? (args => execFileSync("docker", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }));
  let output;
  try {
    output = exec(["run", "--rm", "--platform", "linux/" + arch, "--entrypoint", "sh", base, "-c", script]);
  } catch (error) {
    output = String(error.stdout ?? "") || String(error.stderr ?? "") || error.message;
    if (!output.includes("@@fail")) output = "@@fail " + output;
  }
  let resolution;
  try { resolution = parseResolution(output, groups); }
  catch (error) {
    throw new Error(`Could not confirm Debian packages for linux/${arch}; the release stops, a failed check is not "no change":\n${error.message}`);
  }
  return writeLocks(context, arch, { base, snapshot, resolution, checkedAt: now() });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, arch, ...rest] = process.argv.slice(2);
  if (command !== "resolve") {
    console.error("usage: node scripts/box-apt.mjs resolve <amd64|arm64> [--snapshot YYYYMMDDTHHMMSSZ]");
    process.exit(2);
  }
  const at = rest.indexOf("--snapshot");
  const snapshot = at < 0 ? undefined : rest[at + 1];
  const native = { x64: "amd64", arm64: "arm64" }[process.arch];
  if (native !== arch) console.log(`note: resolving linux/${arch} on a ${process.arch} host runs the base under emulation`);
  const context = "docker/box";
  try {
    const receipt = resolveArch(context, arch, { snapshot });
    for (const line of lockSummary(receipt, context)) console.log(line);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
