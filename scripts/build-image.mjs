/**
 * Builds the box image so that the one it replaces is still there afterwards.
 *
 * `docker build -t fakechris/lumenbox:latest` overwrites the tag in place. The previous image
 * survives as an untagged layer until the next `docker image prune`, which is to say it
 * survives until precisely the moment somebody is tidying up because something is wrong.
 * A rollback that depends on that is not a rollback.
 *
 * So three tags on every build: a content tag naming what was built, `:latest` for the
 * usual path, and `:previous` moved to whatever `:latest` used to be. One step back is
 * enough — the failure this protects against is "the image I just built is broken", and
 * nobody rolls back four versions in an incident.
 *
 * Three names: a content hash (what was built), `fakechris/lumenbox:<package version>` (the
 * local checkout default), and `:latest` (the alias). The hash stays because the image changes on
 * every edit to a Dockerfile or a bundled daemon, not only when the package version does.
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { requireLockArgs, ARCHES, prepareLocalLocks, requireVerifiedLocks } from "./box-apt.mjs";
import { boxInputs } from "./box-release.mjs";
import { dockerBoundary } from "./docker-boundary.mjs";
import { engineBuildArgs, publicationTarget, publishImage, publishImageDigest, releaseEngineBuildArgs } from "./image-release.mjs";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));

// Overridable only so the release CLI's test can hand it a context with a made-up check.
const CONTEXT = process.env.LUMENBOX_BOX_CONTEXT ?? "docker/box";
const REPO = process.env.AGENTBOX_IMAGE_REPO ?? "fakechris/lumenbox";
const VERSION = JSON.parse(readFileSync("package.json", "utf8")).version;
/** Every docker call below, its output and its failures redacted of the daemon's proxy account (INV-2014). */
const docker = dockerBoundary();
/** Exits once what was written to the terminal has gone: Docker's output now reaches it through this process. */
const exit = async code => {
  for (const stream of [process.stdout, process.stderr]) await new Promise(resolve => stream.write("", resolve));
  process.exit(code);
};
const [mode, platform, metadataFile] = process.argv.slice(2);
const releaseBuild = mode === "--push-by-digest" || process.env.LUMENBOX_RELEASE_IMAGE === "1";
const buildArgs = releaseBuild ? [...requireLockArgs, ...releaseEngineBuildArgs(process.env)] : engineBuildArgs(process.env);
// The Debian packages (INV-3087): a release image installs only a recent, complete check of its
// architectures; a local build uses one if it is there, and otherwise Debian's current versions.
const native = { x64: "amd64", arm64: "arm64" }[process.arch] ?? "amd64";
// An invalid platform checks nothing here; publishImageDigest refuses it below.
const arches = mode === "--push-by-digest" ? ARCHES.filter(arch => platform === "linux/" + arch)
  : process.argv.includes("--push") ? ARCHES : [native];
if (releaseBuild) requireVerifiedLocks(CONTEXT, arches);
else for (const line of prepareLocalLocks(CONTEXT, ARCHES)) console.log(line);
if (mode === "--push-by-digest") {
  if (process.env.BOX_INPUTS && process.env.BOX_INPUTS !== boxInputs(CONTEXT, buildArgs)) {
    throw new Error("Native Box inputs differ from the release plan");
  }
  try {
    await publishImageDigest(docker, {
      repo: REPO, platform, metadataFile, context: CONTEXT,
      buildArgs: process.env.REFRESH_RUNTIME === "true" ? ["--no-cache", ...buildArgs] : buildArgs,
    });
  } catch (error) {
    console.error(error.message);
    await exit(1);
  }
  await exit(0);
}
const pushing = process.argv.includes("--push");
if (pushing) {
  try {
    await publishImage(docker, {
      ...publicationTarget(process.argv.slice(2), REPO, VERSION), context: CONTEXT, buildArgs,
    });
  } catch (error) {
    console.error(`${error.message}\nA push to Docker Hub needs docker login on an account that can write ${REPO}.`);
    await exit(1);
  }
  await exit(0);
}

/** Everything in the build context, in a stable order, as one hash. */
function contextHash(dir) {
  const hash = createHash("sha256").update(JSON.stringify(buildArgs));
  const walk = current => {
    // Sorted, or the hash depends on the order the filesystem happens to return.
    for (const entry of readdirSync(current).sort()) {
      if (current === dir && entry === "xwatchdog") continue;
      const path = join(current, entry);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      // The name as well as the contents: renaming a file changes the image.
      hash.update(path);
      hash.update(readFileSync(path));
    }
  };
  walk(dir);
  return hash.digest("hex").slice(0, 12);
}

/** A quiet docker call: its answer, or undefined when it fails. */
const quietly = args => docker.run(args, { capture: true, quiet: true }).catch(() => undefined);

const tag = contextHash(CONTEXT);
const versioned = `${REPO}:${tag}`;

// Moved before the build, because after it `:latest` is the new one and what it used to
// point at is unnamed.
const outgoing = await quietly(["image", "inspect", "--format", "{{.Id}}", `${REPO}:latest`]);
if (outgoing) {
  await quietly(["tag", `${REPO}:latest`, `${REPO}:previous`]);
  console.log(`previous <- ${outgoing.trim().slice(7, 19)}`);
} else {
  console.log("no existing :latest, so there is nothing to roll back to yet");
}

const release = `${REPO}:${VERSION}`;
await docker.run(["build", ...buildArgs, "-t", versioned, "-t", release, "-t", `${REPO}:latest`, CONTEXT]);
console.log(`\nbuilt ${versioned}`);
console.log(`       ${release}`);
console.log(`       ${REPO}:latest -> ${tag}`);
console.log(`\nUpgrade with: agentbox box up --recreate`);
