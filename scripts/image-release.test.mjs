import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkDelta, platformLayers } from "./image-delta.mjs";
import { ENGINE_PINS, engineBuildArgs, publicationTarget, publishedEngineContract, publishImage, publishImageDigest, releaseEngineBuildArgs, releaseEngines, requireDeclaredEngines, requireReleasePlatforms } from "./image-release.mjs";

test("a native build pushes only its platform by digest without applying tags", () => {
  const opts = { repo: "fakechris/lumenbox", platform: "linux/arm64", metadataFile: "/tmp/build.json", context: "docker/box", buildArgs: ["--build-arg", "PI_VERSION=1"] };
  const calls = [];
  publishImageDigest(args => calls.push(args), opts);
  assert.deepEqual(calls, [[
    "buildx", "build", "--platform", "linux/arm64", "--metadata-file", "/tmp/build.json",
    "--cache-from", "type=registry,ref=fakechris/lumenbox:buildcache-arm64",
    "--cache-to", "type=registry,ref=fakechris/lumenbox:buildcache-arm64,mode=max",
    "--output", "type=image,name=fakechris/lumenbox,push-by-digest=true,name-canonical=true,push=true",
    "--build-arg", "PI_VERSION=1", "docker/box",
  ]]);
  const mustNotRun = () => assert.fail("invalid arguments must not invoke Docker");
  assert.throws(() => publishImageDigest(mustNotRun, { ...opts, platform: "" }), /Expected one release platform/);
  assert.throws(() => publishImageDigest(mustNotRun, { ...opts, platform: "linux/amd64,linux/arm64" }), /Expected one release platform/);
  assert.throws(() => publishImageDigest(mustNotRun, { ...opts, metadataFile: undefined }), /metadata file is required/);
});

test("a release tag must carry both runnable Linux platforms, not just attestations", () => {
  const amd64 = { os: "linux", architecture: "amd64" };
  const arm64 = { os: "linux", architecture: "arm64" };
  assert.doesNotThrow(() => requireReleasePlatforms({ images: [amd64, arm64, { os: "unknown", architecture: "unknown" }] }, "image:1"));
  assert.throws(() => requireReleasePlatforms({ images: [arm64] }, "image:1"), /image:1 lacks linux\/amd64/);
  assert.throws(() => requireReleasePlatforms({ images: [amd64] }, "image:1"), /linux\/arm64/);
  assert.throws(() => requireReleasePlatforms({}, "image:1"), /linux\/amd64, linux\/arm64/);
  const calls = [];
  const contract = publishedEngineContract(args => {
    calls.push(args[0]);
    return args[0] === "pull" ? "pulled" : JSON.stringify({ engines: { pi: "published" } });
  }, "image:1");
  assert.deepEqual(calls, ["pull", "run"], "replace any stale local tag before reading its contract");
  assert.equal(contract.engines.pi, "published");
  const pullFails = args => {
    assert.equal(args[0], "pull", "a failed pull must never inspect a stale image");
    throw new Error("registry unavailable");
  };
  assert.equal(publishedEngineContract(pullFails, "image:1", {}, () => {}), undefined, "no daemon only blocks a strict engine check");
  assert.throws(() => publishedEngineContract(pullFails, "image:1", { requireEngines: true }, () => {}),
    /could not pull published image image:1.*registry unavailable/);
  assert.equal(publishedEngineContract(() => assert.fail("skip must not pull or run"), "image:1", { skipImage: true }, () => {}), undefined);
  const unreadable = args => { if (args[0] === "run") throw new Error("missing contract"); return ""; };
  assert.equal(publishedEngineContract(unreadable, "image:1", {}, () => {}), undefined);
  assert.throws(() => publishedEngineContract(unreadable, "image:1", { requireEngines: true }), /could not read the engine contract.*missing contract/);
  assert.throws(() => publishedEngineContract(() => "not JSON", "image:1"), SyntaxError);
});

test("local and published builds share pins and refuse incomplete release builds", () => {
  const env = { OPENCODE_VERSION: "1", CLAUDE_CODE_VERSION: "2", PI_VERSION: "3", MCODE_VERSION: "4", LUMENBOX_RELEASE_IMAGE: "1" };
  const args = engineBuildArgs(env, () => {});
  for (const name of Object.keys(env).filter(key => key.endsWith("_VERSION"))) assert.ok(args.includes(`${name}=${env[name]}`));
  assert.throws(() => engineBuildArgs({ ...env, PI_VERSION: "" }, () => {}), /refusing.*PI_VERSION/);
  assert.deepEqual(engineBuildArgs({}, () => {}), []);
});

test("release image builds use the checked-in engine pins and reject overrides", () => {
  const pins = JSON.parse(readFileSync(new URL("../docker/box/engine-versions.json", import.meta.url), "utf8"));
  const expected = Object.entries(ENGINE_PINS).flatMap(([, name]) => ["--build-arg", `${name}=${pins[name]}`]);
  assert.deepEqual(releaseEngineBuildArgs({}, () => {}), expected);
  assert.deepEqual(releaseEngineBuildArgs({ LUMENBOX_RELEASE_ENGINES: "pi", PI_VERSION: "3" }, () => {}), ["--build-arg", "PI_VERSION=3"]);
  assert.throws(() => releaseEngineBuildArgs({ LUMENBOX_RELEASE_ENGINES: "pi" }, () => {}), /refusing an unpinned release image; missing PI_VERSION/);
  assert.throws(() => releaseEngineBuildArgs({ OPENCODE_VERSION: "override" }, () => {}), /conflicts with docker\/box\/engine-versions\.json/);
});

test("the release digest CLI passes the checked-in pins to Docker", { skip: process.platform === "win32" }, t => {
  const dir = mkdtempSync(join(tmpdir(), "lumenbox-image-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const argsFile = join(dir, "docker-args.txt");
  const docker = join(dir, "docker");
  writeFileSync(docker, '#!/bin/sh\nprintf "%s\\n" "$@" > "$DOCKER_ARGS_FILE"\n', { mode: 0o700 });

  const root = fileURLToPath(new URL("..", import.meta.url));
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./build-image.mjs", import.meta.url)), "--push-by-digest", "linux/amd64", join(dir, "metadata.json")], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: [dir, process.env.PATH].filter(Boolean).join(delimiter),
      DOCKER_ARGS_FILE: argsFile,
      OPENCODE_VERSION: "",
      CLAUDE_CODE_VERSION: "",
      PI_VERSION: "",
      MCODE_VERSION: "",
    },
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const args = readFileSync(argsFile, "utf8").trimEnd().split("\n");
  const pins = JSON.parse(readFileSync(new URL("../docker/box/engine-versions.json", import.meta.url), "utf8"));
  assert.deepEqual(args.slice(0, 4), ["buildx", "build", "--platform", "linux/amd64"]);
  for (const name of Object.values(ENGINE_PINS)) assert.ok(args.includes(`${name}=${pins[name]}`), `${name} reaches Docker`);
  assert.ok(args.includes("type=image,name=fakechris/lumenbox,push-by-digest=true,name-canonical=true,push=true"));
  assert.ok(args.includes("type=registry,ref=fakechris/lumenbox:buildcache-amd64,mode=max"));
  assert.equal(args.at(-1), "docker/box");
});

test("the no-push image check watches every source input to the box build", () => {
  const workflow = readFileSync(new URL("../.github/workflows/image-build-check.yml", import.meta.url), "utf8");
  const pullRequest = workflow.slice(workflow.indexOf("  pull_request:\n"), workflow.indexOf("  push:\n"));
  const push = workflow.slice(workflow.indexOf("  push:\n"), workflow.indexOf("\npermissions:\n"));
  assert.match(pullRequest, /^      - src\/\*\*$/m);
  assert.match(push, /^      - src\/\*\*$/m);
});

test("a release declares which engines it carries, and the build and the published image are both held to it", () => {
  const all = { opencode: "1", claude: "2", pi: "3", mcode: "4" };
  // Undeclared, a release is what it has always been: all four, each required.
  assert.deepEqual(releaseEngines({}), ["opencode", "claude", "pi", "mcode"]);
  assert.deepEqual(requireDeclaredEngines({ engines: all }, releaseEngines({}), "image:1"), ["opencode 1", "claude 2", "pi 3", "mcode 4"]);
  assert.throws(() => requireDeclaredEngines({ engines: { ...all, mcode: "" } }, releaseEngines({}), "image:1"), /image:1 carries no mcode: rebuild with MCODE_VERSION exported/);
  assert.throws(() => requireDeclaredEngines({}, releaseEngines({}), "image:1"), /carries no opencode, claude, pi, mcode/);

  // A commercial build: pi alone. Only its pin is needed, and only it may be in the image.
  const commercial = { LUMENBOX_RELEASE_ENGINES: "pi", LUMENBOX_RELEASE_IMAGE: "1", PI_VERSION: "3" };
  assert.deepEqual(releaseEngines(commercial), ["pi"]);
  assert.deepEqual(engineBuildArgs(commercial, () => {}), ["--build-arg", "PI_VERSION=3"], "a release build with the one pin it declares");
  assert.throws(() => engineBuildArgs({ ...commercial, PI_VERSION: "" }, () => {}), /refusing an unpinned release image; missing PI_VERSION/);
  assert.throws(() => engineBuildArgs({ ...commercial, CLAUDE_CODE_VERSION: "2" }, () => {}), /LUMENBOX_RELEASE_ENGINES=pi does not carry claude \(CLAUDE_CODE_VERSION\), but its pin is set/, "a pin left exported from the last full build is refused, not built");
  assert.deepEqual(requireDeclaredEngines({ engines: { opencode: "", claude: "", pi: "3", mcode: "" } }, ["pi"], "image:1"), ["pi 3"], "the contract writes an absent engine as an empty field");
  assert.throws(() => requireDeclaredEngines({ engines: { opencode: "", claude: "", pi: "", mcode: "" } }, ["pi"], "image:1"), /image:1 carries no pi: rebuild with PI_VERSION exported/);
  assert.throws(() => requireDeclaredEngines({ engines: all }, ["pi"], "image:1"),
    /image:1 carries opencode 1, claude 2, mcode 4, which this release does not declare \(it declares pi\): rebuild without OPENCODE_VERSION, CLAUDE_CODE_VERSION, MCODE_VERSION/, "the image this gate exists to stop");
  assert.throws(() => requireDeclaredEngines({ engines: { pi: "", claude: "2" } }, ["pi"], "image:1"), /carries no pi.*; and carries claude 2/, "both halves are said at once");

  // The declaration itself is checked: a typo must not silently mean "no engines required".
  assert.deepEqual(releaseEngines({ LUMENBOX_RELEASE_ENGINES: " pi , opencode,pi " }), ["pi", "opencode"]);
  assert.throws(() => releaseEngines({ LUMENBOX_RELEASE_ENGINES: "pi,claude-code" }), /names claude-code, which is not an engine; the engines are opencode, claude, pi, mcode/);
  assert.throws(() => releaseEngines({ LUMENBOX_RELEASE_ENGINES: "" }), /is empty: name the engines/);
});

test("publishing creates a multi-platform builder when absent, or reuses a suitable one", () => {
  for (const argv of [[], ["--image", "registry.example:5000/team/box:custom"]]) {
    const target = publicationTarget(argv, "repo", "1");
    for (const exists of [false, true]) {
      const calls = [];
      publishImage(args => {
        calls.push(args);
        if (args[1] === "inspect") {
          assert.deepEqual(args, ["buildx", "inspect", "lumenbox-release"]);
          if (!exists) throw new Error("no builder");
          return "Name:          lumenbox-release\nDriver:        docker-container\nNodes:\n";
        }
        return "";
      }, { ...target, context: "context", buildArgs: ["--build-arg", "PI_VERSION=3"] });
      assert.equal(calls.some(args => args[1] === "create"), !exists);
      const build = calls.find(args => args[1] === "build");
      assert.equal(build[build.indexOf("--platform") + 1], "linux/amd64,linux/arm64");
      assert.ok(build.includes("--push"));
      const tags = build.flatMap((arg, i) => arg === "-t" ? [build[i + 1]] : []);
      assert.deepEqual(tags, argv.length ? [argv[1]] : ["repo:1", "repo:latest"]);
      assert.ok(build.includes("PI_VERSION=3"));
    }
  }
  for (const args of [["--image"], ["--image", ""], ["--image", "--push"]]) assert.throws(() => publicationTarget(args, "repo", "1"), /requires an image reference/);
  for (const inspection of ["Name: lumenbox-release\nDriver: docker\n", ""]) {
    assert.throws(() => publishImage(() => inspection, {}), /docker-container driver/);
  }
  assert.throws(() => publishImage(() => { throw new Error("engine offline"); }, {}), /engine offline/);
});

test("large incremental downloads warn without blocking promotion", () => {
  const id = c => `sha256:${c.repeat(64)}`;
  const base = { digest: id("a"), size: 1500000000 };
  const daemon = { digest: id("b"), size: 200000 };
  const inspect = ref => ref === "repo:latest" ? { manifests: [
    { platform: { os: "unknown", architecture: "unknown" }, digest: id("c") },
    { platform: { os: "linux", architecture: "arm64" }, digest: id("d") },
  ] } : { layers: ref === `repo@${id("d")}` ? [base] : [base, daemon, daemon] };
  const old = platformLayers("repo", "repo:latest", "arm64", inspect);
  const next = platformLayers("repo", `repo@${id("e")}`, "arm64", inspect);
  const messages = [];
  const log = line => messages.push(line);
  assert.equal(checkDelta(old, next, "arm64", log), daemon.size);
  assert.doesNotMatch(messages.pop(), /::warning/);
  const threshold = 32 * 1024 * 1024;
  checkDelta(old, new Map([[id("f"), threshold]]), "amd64", log);
  assert.doesNotMatch(messages.pop(), /::warning/);
  assert.equal(checkDelta(new Map(), next, "arm64", log), base.size + daemon.size);
  assert.match(messages.pop(), /^::warning .*linux\/arm64.*1430\.70 MiB.*exceeds 32 MiB/);
  assert.throws(() => platformLayers("repo", "repo:latest", "amd64", inspect), /Expected one/);
  assert.throws(() => platformLayers("repo", "broken", "arm64", () => ({ layers: [{}] })), /Invalid layers/);
});

test("registry transfer streams only missing compressed layers and validates both length and digest", async () => {
  const { createHash } = await import("node:crypto");
  const { measureTransfer } = await import("./box-transfer.mjs");
  const body = Buffer.from("runtime");
  const id = "sha256:" + createHash("sha256").update(body).digest("hex");
  const previous = new Map([["unchanged", 100]]);
  const layers = new Map([...previous, [id, body.length]]);
  const result = await measureTransfer(previous, layers, "arm64", async key => {
    assert.equal(key, id);
    return [body.subarray(0, 2), body.subarray(2)];
  });
  assert.deepEqual(result, { bytes: body.length, added: [id] });
  await assert.rejects(measureTransfer(previous, layers, "amd64", async () => [Buffer.from("corrupt")]));
  await assert.rejects(measureTransfer(previous, layers, "amd64", async () => [body.subarray(1)]));
});
