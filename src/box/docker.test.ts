/**
 * Tests for what a volume archive is allowed to carry out of the box.
 *
 * A backup exists so nothing unrebuildable is lost. The spool is the opposite of that: a
 * 24-hour buffer holding the *untruncated* output of every command an agent ran — the
 * text the transcript deliberately keeps only 2 KB of, and the likeliest place a
 * `cat .env` or a token-bearing build log survives in full. It was in every upgrade
 * archive, which turned an expiring buffer inside the container into a permanent copy
 * outside it, in a directory nobody reviews (docs/15).
 *
 * A unit test rather than an end-to-end one: the archive is built by `tar` inside a
 * container, so the thing worth pinning here is the exclude list itself and the fact that
 * the spool path it names is the path the box actually writes to.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { BACKUP_EXCLUDES, BOX_IMAGE_REPO, BoxManager, boxImageRef, boxTokenPath, boxUiToken, defaultBoxConfig, DockerError, ensureLocalImage, loadBoxToken, networkNameFor, packageVersion, readBoxToken, uiToken, RecreateRefusedError } from "./docker.ts";
import { SPILL_AT_BYTES, SPOOL_DIR } from "../boxd/shell-service.ts";
import { DEFAULT_RECORDINGS_DIR } from "../boxd/record-service.ts";
import { DURABLE_RESULT_CHARS } from "../protocol/index.ts";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inspectImagePlatformProblem, imagePlatformProblem } from "./image-platform.ts";
import { saveConfig } from "../config.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("platform diagnostics name both platforms and a native install path", () => {
  const problem = imagePlatformProblem("image:1", "linux/arm64\n", "linux/amd64\n")!;
  for (const detail of ["image:1", "linux/arm64", "linux/amd64", "npm run build:image", "Go toolchain", "agentbox box up --recreate", "release image"]) {
    assert.ok(problem.includes(detail), `missing ${detail}: ${problem}`);
  }
  // The registry usually has the right one: the first thing to try is a pull for the server's platform (INV-2896).
  assert.ok(problem.includes("docker pull --platform linux/amd64 image:1"), `missing the pull for the server's platform: ${problem}`);
  assert.ok(problem.indexOf("docker pull --platform") < problem.indexOf("npm run build:image"), "the pull comes before the checkout build");
  assert.equal(imagePlatformProblem("image:1", "linux/arm64", "linux/arm64"), undefined);
  assert.equal(imagePlatformProblem("image:1", "", "linux/amd64"), undefined);
  assert.equal(imagePlatformProblem("image:1", "linux/arm64", "  "), undefined);
});

test("box up checks the local image before creating any container", async () => {
  const home = tempDir("agentbox-platform-");
  const previousPath = process.env.PATH;
  const log = join(home, "calls");
  const imageAnswer = join(home, "platform");
  const serverAnswer = join(home, "server");
  const absent = join(home, "absent");
  const pullFails = join(home, "pull-fails");
  const pullFixes = join(home, "pull-fixes"); // a pull that brings the image for the server's platform
  writeFileSync(join(home, "docker"), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === 'version') {
  if (args.includes('{{.Server.Os}}/{{.Server.Arch}}')) {
    const answer = fs.readFileSync(${JSON.stringify(serverAnswer)}, 'utf8');
    if (answer === 'fail') process.exit(1);
    console.log(answer);
  } else console.log('29');
} else if (args[0] === 'image' && args.includes('{{.Os}}/{{.Architecture}}')) {
  const answer = fs.readFileSync(${JSON.stringify(imageAnswer)}, 'utf8');
  if (answer === 'fail') process.exit(1);
  console.log(answer);
} else if (args[0] === 'image' && args.length === 3) {
  if (fs.existsSync(${JSON.stringify(absent)})) { console.error('No such image: ' + args[2]); process.exit(1); }
  console.log('sha256:present');
} else if (args[0] === 'pull') {
  if (fs.existsSync(${JSON.stringify(pullFails)})) { console.error('unauthorized: authentication required'); process.exit(1); }
  fs.rmSync(${JSON.stringify(absent)}, { force: true });
  if (fs.existsSync(${JSON.stringify(pullFixes)})) fs.writeFileSync(${JSON.stringify(imageAnswer)}, fs.readFileSync(${JSON.stringify(serverAnswer)}, 'utf8'));
  console.log('pulled ' + args[args.length - 1]);
} else if (args[0] === 'inspect' || (args[0] === 'network' && args[1] === 'inspect')) { console.error('No such object'); process.exit(1); }
else if (args[0] === 'run') { console.error('reached run'); process.exit(1); }
else if (args[0] === 'buildx' && args[1] === 'inspect') console.log('Driver: docker-container');
else if (args[0] === 'buildx' && args[1] === 'build') { console.error('reached publish'); process.exit(1); }
`, { mode: 0o755 });
  process.env.PATH = `${home}:${previousPath}`;
  try {
    const manager = new BoxManager({ containerName: "platform-test", image: "image:1", token: "t", host: "127.0.0.1", boxdPort: 0,
      displayWidth: 1280, displayHeight: 800, runArgs: [] });
    for (const [image, server, refuses] of [
      ["linux/arm64", "linux/amd64", true], ["linux/arm64", "linux/arm64", false],
      ["linux/amd64", "linux/amd64", false], ["", "linux/amd64", false],
      ["linux/arm64", "", false], ["fail", "linux/amd64", false], ["linux/arm64", "fail", false],
    ] as const) {
      writeFileSync(log, "");
      writeFileSync(imageAnswer, image);
      writeFileSync(serverAnswer, server);
      await assert.rejects(manager.up(), refuses ? /platform is linux\/arm64.*server platform is linux\/amd64/ : /reached run/);
      const calls = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
      assert.equal(calls.some(args => args[0] === "run" || args[0] === "create"), !refuses);
      if (refuses) assert.ok(!calls.some(args => args[0] === "network"), "refuse before network/gate creation too");
    }
    writeFileSync(log, "");
    writeFileSync(imageAnswer, "linux/arm64");
    writeFileSync(serverAnswer, "linux/amd64");
    manager.state = async () => "exited";
    let removed = false;
    manager.down = async () => { removed = true; };
    await assert.rejects(manager.up({ recreate: true }), (error: unknown) => {
      assert.ok(error instanceof RecreateRefusedError);
      assert.match(error.message, /platform is linux\/arm64/);
      return true;
    });
    assert.equal(removed, false);
    const recreateCalls = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
    assert.ok(!recreateCalls.some(args => args[0] === "run" || args[0] === "create"));

    // An image that never arrives must leave the old container serving, not take the box down first (INV-2801).
    writeFileSync(log, "");
    writeFileSync(absent, "");
    writeFileSync(pullFails, "");
    writeFileSync(imageAnswer, "linux/arm64");
    writeFileSync(serverAnswer, "linux/arm64");
    let stateCalls = 0;
    manager.state = async () => (stateCalls++ === 0 ? "running" : "missing");
    await assert.rejects(manager.up({ recreate: true }), /Could not pull image:1/);
    assert.equal(removed, false, "the old container was not removed for an image that never arrived");
    assert.ok(readFileSync(log, "utf8").includes('["pull","--platform","linux/arm64","image:1"]'), "the pull, for the server's platform, was attempted before any removal");

    writeFileSync(log, "");
    writeFileSync(absent, "");
    rmSync(pullFails, { force: true });
    stateCalls = 0;
    removed = false;
    await assert.rejects(manager.up({ recreate: true }), /reached run/);
    assert.equal(removed, true, "with the image on disk, the box is recreated");

    // On disk under the right name but made for another platform — a release run on this machine leaves
    // one behind — it is pulled for the server's platform first, and the old box goes only after (INV-2896).
    rmSync(absent, { force: true });
    writeFileSync(imageAnswer, "linux/amd64");
    writeFileSync(serverAnswer, "linux/arm64");
    writeFileSync(pullFixes, "");
    writeFileSync(log, "");
    stateCalls = 0;
    removed = false;
    let pulledBeforeRemoval = false;
    manager.down = async () => { removed = true; pulledBeforeRemoval = readFileSync(log, "utf8").includes('"pull"'); };
    await assert.rejects(manager.up({ recreate: true }), /reached run/);
    assert.ok(readFileSync(log, "utf8").includes('["pull","--platform","linux/arm64","image:1"]'), "an image of the wrong platform is pulled for the server's");
    assert.deepEqual([removed, pulledBeforeRemoval], [true, true], "the old box goes only after the right image has arrived");

    writeFileSync(imageAnswer, "linux/amd64");
    writeFileSync(log, "");
    manager.state = async () => "missing";
    await assert.rejects(manager.up(), /reached run/);
    assert.ok(readFileSync(log, "utf8").includes('["pull","--platform","linux/arm64","image:1"]'), "a new box is not started on an image of the wrong platform either");

    // A pull that fails leaves the old box serving and every local image where it is, and says both things.
    rmSync(pullFixes, { force: true });
    writeFileSync(pullFails, "");
    writeFileSync(imageAnswer, "linux/amd64");
    writeFileSync(log, "");
    stateCalls = 0;
    manager.state = async () => (stateCalls++ === 0 ? "running" : "missing");
    removed = false;
    await assert.rejects(manager.up({ recreate: true }), /platform is linux\/amd64.*server platform is linux\/arm64.*Pulling it again for this platform failed: docker pull failed/);
    assert.equal(removed, false, "the old box was not removed for a pull that failed");
    const failedPull = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
    assert.ok(!failedPull.some(args => ["run", "create", "rmi"].includes(args[0]!) || (args[0] === "image" && args[1] === "rm")), "no container created, no local image removed");
    rmSync(pullFails, { force: true });
    writeFileSync(log, "");
    const output: string[] = [];
    await assert.rejects(manager.push(line => output.push(line)), /failed/);
    assert.ok(output.some(line => line.includes("reached publish")));
    const pushCalls = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
    const build = pushCalls.find(args => args[0] === "buildx" && args[1] === "build")!;
    assert.deepEqual(build.flatMap((arg, i) => arg === "-t" ? [build[i + 1]] : []), [manager.config.image]);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(home, { recursive: true, force: true });
  }
});

test("platform probing tolerates inspection errors", async () => {
  assert.equal(await inspectImagePlatformProblem(async () => { throw new Error("engine unavailable"); }, "image:1"), undefined);
});

test("checkouts use a local tag and packaged releases use the verified Box digest", () => {
  const version = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
  assert.equal(packageVersion(), version);
  assert.equal(boxImageRef(), `${BOX_IMAGE_REPO}:${version}`);
  assert.equal(BOX_IMAGE_REPO, "fakechris/lumenbox");
  const pin = { version: "0.4.28", digest: `sha256:${"a".repeat(64)}` };
  assert.equal(boxImageRef(undefined, pin), `${BOX_IMAGE_REPO}@${pin.digest}`);
  assert.equal(boxImageRef("custom", pin), `${BOX_IMAGE_REPO}:custom`);
  const home = tempDir("agentbox-image-");
  const previousImage = process.env.AGENTBOX_IMAGE;
  const previousHome = process.env.AGENTBOX_HOME;
  delete process.env.AGENTBOX_IMAGE;
  process.env.AGENTBOX_HOME = home;
  try {
    assert.equal(defaultBoxConfig().image, `fakechris/lumenbox:${version}`);
  } finally {
    if (previousImage === undefined) delete process.env.AGENTBOX_IMAGE;
    else process.env.AGENTBOX_IMAGE = previousImage;
    if (previousHome === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  }
});

test("a missing image is pulled, and a failed pull says how to build it", async () => {
  let pulled = false;
  const lines: string[] = [];
  const note = (line: string) => {
    lines.push(line);
  };
  await ensureLocalImage(
    "fakechris/lumenbox:0.3.0",
    { exists: async () => true, pull: async () => { pulled = true; } },
    note,
  );
  assert.equal(pulled, false);
  assert.deepEqual(lines, []);

  await ensureLocalImage(
    "fakechris/lumenbox:0.3.0",
    { exists: async () => false, pull: async () => { pulled = true; } },
    note,
  );
  assert.equal(pulled, true);
  // The size and the wait travel with the announcement (INV-856): the pull is the one
  // long silent step of a first run, and a quiet minute reads as "stuck".
  const announcement = lines[0] ?? "";
  assert.match(announcement, /^image fakechris\/lumenbox:0\.3\.0 is not on this machine; pulling it/);
  assert.match(announcement, /750MB|a few minutes/);

  // "denied" is a registry that answered — classified as no-such-image, and it still
  // names `box build` for the reader who has a checkout (last, not first).
  await assert.rejects(
    () => ensureLocalImage("fakechris/lumenbox:0.3.0", {
      exists: async () => false,
      pull: async () => { throw new Error("denied"); },
    }),
    (error: unknown) => {
      assert.ok(error instanceof DockerError);
      assert.match(error.message, /agentbox box build/);
      assert.match(error.message, /fakechris\/lumenbox:0\.3\.0/);
      return true;
    },
  );
});

test("an image that is here but made for another platform is pulled again for this one, and kept until that works (INV-2896)", async () => {
  const lines: string[] = [];
  let pulls = 0;
  const probe = (mismatch: string | undefined, pull: () => Promise<void> = async () => { pulls++; }) => ({ exists: async () => true, mismatch: async () => mismatch, pull });

  await ensureLocalImage("fakechris/lumenbox:0.4.28", probe(undefined), line => lines.push(line));
  assert.deepEqual([pulls, lines], [0, []], "the right platform is used as it is");

  await ensureLocalImage("fakechris/lumenbox:0.4.28", { exists: async () => true, pull: async () => { pulls++; } }, line => lines.push(line));
  assert.equal(pulls, 0, "a probe that says nothing about the platform changes nothing");

  await ensureLocalImage("fakechris/lumenbox:0.4.28", probe("Cannot start image: its platform is linux/amd64, but the Docker server platform is linux/arm64."), line => lines.push(line));
  assert.equal(pulls, 1, "the wrong platform is pulled again");
  assert.match(lines[0] ?? "", /is on this machine, but made for another platform.*pulling the one for this platform/);
  assert.ok(!/750MB/.test(lines[0] ?? ""), "it is not announced as a first download");

  let asked = false;
  await ensureLocalImage("fakechris/lumenbox:0.4.28", { exists: async () => false, mismatch: async () => { asked = true; return "unreachable"; }, pull: async () => { pulls++; } });
  assert.deepEqual([asked, pulls], [false, 2], "an image that is not here has no platform to ask about");

  // A pull that fails says the platform problem and why the pull failed; the registry's
  // answer is not turned into "no such image" for an image that is on disk.
  const problem = "Cannot start image fakechris/lumenbox:0.4.28: its platform is linux/amd64, but the Docker server platform is linux/arm64.";
  await assert.rejects(
    () => ensureLocalImage("fakechris/lumenbox:0.4.28", probe(problem, async () => { throw new Error("Client.Timeout during request"); })),
    (error: unknown) => {
      assert.ok(error instanceof DockerError);
      assert.ok(error.message.startsWith(problem), error.message);
      assert.match(error.message, /Pulling it again for this platform failed: Client\.Timeout during request/);
      assert.ok(!/registry did not answer/.test(error.message));
      return true;
    },
  );
});

test("a registry that has the tag but not this platform is not reported as a missing tag or a silent network (INV-2896)", async () => {
  for (const detail of ["no matching manifest for linux/arm64/v8 in the manifest list entries", "image with reference fakechris/lumenbox:0.4.28 was found but does not provide the specified platform (linux/arm64)"]) {
    await assert.rejects(
      () => ensureLocalImage("fakechris/lumenbox:0.4.28", { exists: async () => false, pull: async () => { throw new Error(detail); } }),
      (error: unknown) => {
        assert.ok(error instanceof DockerError);
        assert.match(error.message, /the registry has this tag, but no image for this Docker server's platform/);
        assert.match(error.message, /agentbox box build/);
        assert.ok(error.message.includes(detail), "the registry's own words stay");
        assert.ok(!/registry did not answer|no such image or tag/.test(error.message), error.message);
        return true;
      },
    );
  }
});

test("a pull failure says whether the registry answered or never answered (INV-856)", async () => {
  // A registry with no such tag: a just-released app racing its image, or a mistyped
  // mirror. The fix is "update the app or fix the setting", not a network lecture.
  await assert.rejects(
    () => ensureLocalImage("fakechris/lumenbox:9.9.9", {
      exists: async () => false,
      pull: async () => { throw new Error("manifest for fakechris/lumenbox:9.9.9 not found"); },
    }),
    (error: unknown) => {
      assert.ok(error instanceof DockerError);
      assert.match(error.message, /no such image or tag/);
      assert.match(error.message, /update the app/);
      return true;
    },
  );

  // A registry that never answered — the common case behind a network where Docker Hub
  // needs a mirror. The message leads with the network and names the mirror entrance.
  await assert.rejects(
    () => ensureLocalImage("fakechris/lumenbox:0.3.0", {
      exists: async () => false,
      pull: async () => { throw new Error("Client.Timeout during request"); },
    }),
    (error: unknown) => {
      assert.ok(error instanceof DockerError);
      assert.match(error.message, /registry did not answer/);
      assert.match(error.message, /mirror/i);
      assert.match(error.message, /agentbox box build/);
      return true;
    },
  );
});

test("the image comes from the config file when the environment does not name one (INV-856)", () => {
  // A Finder-launched app has no shell to export AGENTBOX_IMAGE into, so config.json is
  // the entrance a mirror has to use — and the environment still wins when it is set.
  const home = tempDir("agentbox-boximage-");
  const previousHome = process.env.AGENTBOX_HOME;
  const previousImage = process.env.AGENTBOX_IMAGE;
  process.env.AGENTBOX_HOME = home;
  delete process.env.AGENTBOX_IMAGE;
  try {
    const version = packageVersion();
    assert.equal(defaultBoxConfig().image, `fakechris/lumenbox:${version}`, "no config, no override");
    writeFileSync(join(home, "config.json"), JSON.stringify({ boxImage: "mirror.example.com/lumenbox:0.3.0" }));
    assert.equal(defaultBoxConfig().image, "mirror.example.com/lumenbox:0.3.0", "config override holds");
    process.env.AGENTBOX_IMAGE = "pinned.example.com/lumenbox:0.3.0";
    assert.equal(defaultBoxConfig().image, "pinned.example.com/lumenbox:0.3.0", "environment wins");
  } finally {
    if (previousHome === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previousHome;
    if (previousImage === undefined) delete process.env.AGENTBOX_IMAGE;
    else process.env.AGENTBOX_IMAGE = previousImage;
    rmSync(home, { recursive: true, force: true });
  }
});

test("the daemon is published to loopback, because its VNC upgrade is unauthenticated", () => {
  // Measured on a running installation, 2026-08-28, before this was fixed: from the
  // machine's LAN address, `/health` answered and a WebSocket upgrade to
  // `/vnc/1/websockify` returned 101 and streamed the desktop. The RFB upgrade is
  // deliberately unauthenticated *on the premise* that only the host's loopback proxy
  // can reach it (src/boxd/main.ts) — and the publication contradicted the premise, so
  // anyone on the same network could watch and drive the agents.
  //
  // Pinned as an argument-shape assertion rather than a mock: the property is about what
  // is handed to Docker.
  const args = new BoxManager({
    containerName: "agentbox-test",
    image: "agentbox/box:latest",
    host: "127.0.0.1",
    token: "t",
    boxdPort: 0,
    displayWidth: 1280,
    displayHeight: 800,
    runArgs: [],
  }).runArguments();
  const publications = args
    .map((argument: string, index: number) => (argument === "--publish" ? args[index + 1] : undefined))
    .filter((value: string | undefined): value is string => value !== undefined);
  assert.ok(publications.length > 0, "the daemon must be published somehow");
  for (const publication of publications) {
    assert.ok(
      publication.startsWith("127.0.0.1:"),
      `every published port must be bound to loopback; got "${publication}"`
    );
  }
});

test("a box runs on its own network rather than the shared default bridge", () => {
  // One layer, not the boundary. Measured on Docker 29/OrbStack: a container on the
  // default bridge still reached a box's daemon at its private-network address, because
  // that engine's DOCKER-FORWARD chain accepts forwarding out of every bridge. So this
  // is kept for the engines where it does isolate, and the daemon's upgrade path was
  // authenticated instead of left resting on it. What this test pins is the topology,
  // not a reachability claim it cannot make from here.
  const args = new BoxManager({
    containerName: "agentbox-test",
    image: "agentbox/box:latest",
    host: "127.0.0.1",
    token: "t",
    boxdPort: 0,
    displayWidth: 1280,
    displayHeight: 800,
    runArgs: [],
  }).runArguments();
  const networkAt = args.indexOf("--network");
  assert.ok(networkAt >= 0, "the container must be placed on a named network");
  assert.equal(args[networkAt + 1], networkNameFor("agentbox-test"));
  // The name is derived from the container's, so create and teardown agree without a
  // lookup — a network whose name must be looked up somewhere is one that gets orphaned.
  assert.match(networkNameFor("agentbox-test"), /agentbox-test/);
  assert.notEqual(networkNameFor("agentbox-a"), networkNameFor("agentbox-b"));
});

test("a new Docker sandbox gets the region and effective timezone", t => {
  const home = tempDir("agentbox-box-region-");
  const env = ["AGENTBOX_HOME", "AGENTBOX_BOX_REGION", "AGENTBOX_BOX_TIMEZONE"] as const;
  const previous = env.map(key => process.env[key]);
  t.after(() => {
    env.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; });
    rmSync(home, { recursive: true, force: true });
  });
  process.env.AGENTBOX_HOME = home;
  delete process.env.AGENTBOX_BOX_REGION;
  delete process.env.AGENTBOX_BOX_TIMEZONE;
  const manager = new BoxManager(defaultBoxConfig({
    containerName: "region-test", image: "image:1", token: "t", host: "127.0.0.1", boxdPort: 0,
    displayWidth: 1280, displayHeight: 800, runArgs: [],
  }));
  const args = () => manager.runArguments().filter(value => /^BOX_(REGION|TIMEZONE)=/.test(value));
  assert.deepEqual(args(), []);
  saveConfig({ boxRegion: "cn" });
  assert.deepEqual(args(), ["BOX_REGION=cn", "BOX_TIMEZONE=Asia/Shanghai"]);
  saveConfig({ boxRegion: "global", boxTimezone: "America/New_York" });
  assert.deepEqual(args(), ["BOX_REGION=global", "BOX_TIMEZONE=America/New_York"]);
  process.env.AGENTBOX_BOX_TIMEZONE = "../../etc/passwd";
  process.env.AGENTBOX_BOX_REGION = "cn";
  assert.deepEqual(args(), ["BOX_REGION=cn", "BOX_TIMEZONE=America/New_York"]);
  saveConfig({ boxTimezone: null });
  assert.deepEqual(args(), ["BOX_REGION=cn", "BOX_TIMEZONE=Asia/Shanghai"]);
});

test("the MiniMax Global key is forwarded only to a non-relayed box with an in-box host", t => {
  const name = "MINIMAX_CODE_GLOBAL_API_KEY";
  const previous = process.env[name];
  const fixture = "fixture-global-key";
  process.env[name] = fixture;
  t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  for (const [withHost, relayed, forwarded] of [[true, false, true], [true, true, false], [false, false, false]] as const) {
    const args = new BoxManager({
      containerName: "minimax-global-test", image: "image:1", token: "t", host: "127.0.0.1", boxdPort: 0,
      displayWidth: 1280, displayHeight: 800, runArgs: [], withHost, relayed, uiToken: "test-ui",
    }).runArguments();
    assert.equal(args.some((arg, i) => arg === "--env" && args[i + 1] === `${name}=${fixture}`), forwarded);
  }
});

test("the spool does not travel out of the box in a backup", () => {
  assert.ok(
    BACKUP_EXCLUDES.includes("./.spool"),
    `the spool must be excluded from volume archives; excludes are ${BACKUP_EXCLUDES.join(", ")}`
  );
});

test("recordings are disposable and stay out of volume backups (INV-1949)", () => {
  // Pinned to the daemon's constant: a recordings directory that moved would otherwise put
  // every recording back into every archive without a test noticing.
  const WORK_ROOT = "/home/box/work";
  assert.ok(DEFAULT_RECORDINGS_DIR.startsWith(`${WORK_ROOT}/`));
  const relative = `.${DEFAULT_RECORDINGS_DIR.slice(WORK_ROOT.length)}`;
  assert.ok(
    BACKUP_EXCLUDES.includes(relative),
    `the exclude list does not cover ${relative}; it has ${BACKUP_EXCLUDES.join(", ")}`
  );
});

test("the excluded path is the path the box actually spools to", () => {
  // The exclude is written relative to the volume root, because that is what `tar -C /src`
  // sees. If the daemon's SPOOL_DIR ever moves out from under /home/box/work, the exclude
  // silently stops matching and the leak comes back — which is exactly the shape of bug
  // this test exists to catch, so it is pinned to the constant rather than to a string.
  const WORK_ROOT = "/home/box/work";
  assert.ok(
    SPOOL_DIR.startsWith(`${WORK_ROOT}/`),
    `SPOOL_DIR (${SPOOL_DIR}) is expected to live under the work volume`
  );
  const relative = `.${SPOOL_DIR.slice(WORK_ROOT.length)}`;
  assert.ok(
    BACKUP_EXCLUDES.includes(relative),
    `the exclude list does not cover ${relative}; it has ${BACKUP_EXCLUDES.join(", ")}`
  );
});

test("the spool's location cannot be moved out from under the exclusion", () => {
  // The test above pins the exclusion to SPOOL_DIR's *value*, which was not enough: the
  // constant used to read `process.env.BOXD_SPOOL_DIR ?? …`, so a daemon started with
  // that variable set spooled somewhere the literal exclusion did not cover, and every
  // upgrade archive carried the output again. The adversarial review of docs/15 found it.
  // A test that reads the same environment as the code cannot catch that, so this asserts
  // the property that makes it impossible: the path is fixed.
  const source = readFileSync(new URL("../boxd/shell-service.ts", import.meta.url), "utf8");
  const declaration = /export const SPOOL_DIR\s*=\s*([^;]+);/.exec(source)?.[1] ?? "";
  assert.ok(
    !/process\.env/.test(declaration),
    `SPOOL_DIR must not be configurable, or the backup exclusion is a lie; got: ${declaration.trim()}`
  );
});

test("spilling happens before anything durable is truncated", () => {
  // Three thresholds existed and this one was measured against the wrong one: spilling
  // began at 16KB while the transcript kept 2KB, so a 2,500-character result was shown to
  // the model whole, stored as a head, and given no pointer to its tail.
  assert.ok(
    SPILL_AT_BYTES <= DURABLE_RESULT_CHARS,
    `output is spilled at ${SPILL_AT_BYTES} bytes but only ${DURABLE_RESULT_CHARS} ` +
      `characters survive durably, so results between the two lose their tail with no pointer`
  );
});

test("each box gets its own token, and a new one inherits nothing", () => {
  // One `~/.agentbox/token` was shared by every box this host started. Harmless while
  // there was only ever one, and exactly the failure the control plane's own allocator
  // warns about: "one token across the fleet would mean anyone who reached one tenant's
  // box could reach another". A box that belongs to one person is the whole of the
  // identity design, and a shared key would make that boundary a wish.
  const dir = tempDir("agentbox-token-");
  const home = process.env.AGENTBOX_HOME;
  const explicit = process.env.AGENTBOX_TOKEN;
  try {
    process.env.AGENTBOX_HOME = dir;
    delete process.env.AGENTBOX_TOKEN;

    const mine = loadBoxToken("agentbox-box");
    const theirs = loadBoxToken("agentbox-identity-dana");
    assert.notEqual(mine, theirs, "two boxes, two keys");
    assert.equal(loadBoxToken("agentbox-box"), mine, "stable across calls, or a running box locks out");
    assert.match(boxTokenPath("agentbox-identity-dana"), /tokens\/agentbox-identity-dana$/);
  } finally {
    if (home === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = home;
    if (explicit !== undefined) process.env.AGENTBOX_TOKEN = explicit;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the box running right now keeps working, and only it may read the old shared token", () => {
  // Its environment has the old token baked in and cannot be edited in place, so the
  // default container still reads the legacy file. Any other box must not: inheriting is
  // how one key came to open every door.
  const dir = tempDir("agentbox-token-");
  const home = process.env.AGENTBOX_HOME;
  const explicit = process.env.AGENTBOX_TOKEN;
  try {
    process.env.AGENTBOX_HOME = dir;
    delete process.env.AGENTBOX_TOKEN;
    writeFileSync(join(dir, "token"), "legacy-shared-token\n", { mode: 0o600 });

    assert.equal(readBoxToken("agentbox-box"), "legacy-shared-token");
    assert.equal(readBoxToken("agentbox-identity-dana"), undefined);
  } finally {
    if (home === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = home;
    if (explicit !== undefined) process.env.AGENTBOX_TOKEN = explicit;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the machine's web and the box's web hold different secrets (INV-572)", () => {
  const home = tempDir("agentbox-tokens-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  try {
    const mine = uiToken();
    const box = boxUiToken();
    assert.notEqual(mine, box, "one secret behind two doors means one leak is two doors");
    assert.ok(mine.length >= 16 && box.length >= 16);

    // Both stable across calls: a restart must not invalidate an open tab.
    assert.equal(uiToken(), mine);
    assert.equal(boxUiToken(), box);

    // Both private, because either one drives everything behind its own door.
    for (const name of ["ui-token", "box-ui-token"]) {
      assert.equal(statSync(join(home, name)).mode & 0o777, 0o600, `${name} is readable by others`);
    }

    // An installation that only ever had the old file keeps it, and gains the new one.
    rmSync(join(home, "box-ui-token"));
    const minted = boxUiToken();
    assert.notEqual(minted, box, "a fresh mint, not a derivation of the one it is separating from");
    assert.equal(uiToken(), mine, "and the machine's own is untouched");
  } finally {
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
