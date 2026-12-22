import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { aptGroups, baseImage, writeLocks } from "./box-apt.mjs";
import { checkDelta, deltaReport, formalBaseline, layerComponents, platformLayers, platformManifest, releasedBox, reportLine, summaryTable } from "./image-delta.mjs";
import { parseDaemonProxy, redactProxies } from "./docker-boundary.mjs";
import { driverOptField, ENGINE_PINS, engineBuildArgs, publicationTarget, publishedEngineContract, publishImage, publishImageDigest, releaseEngineBuildArgs, releaseEngines, releaseOnRequest, requireDeclaredEngines, requireReleasePlatforms } from "./image-release.mjs";

test("a native build pushes only its platform by digest without applying tags", () => {
  const opts = { repo: "fakechris/lumenbox", platform: "linux/arm64", metadataFile: "/tmp/build.json", context: "docker/box", buildArgs: ["--build-arg", "PI_VERSION=1"] };
  const calls = [];
  publishImageDigest({ run: async args => { calls.push(args); } }, opts);
  assert.deepEqual(calls, [[
    "buildx", "build", "--platform", "linux/arm64", "--metadata-file", "/tmp/build.json",
    "--cache-from", "type=registry,ref=fakechris/lumenbox:buildcache-arm64",
    "--cache-to", "type=registry,ref=fakechris/lumenbox:buildcache-arm64,mode=max",
    "--output", "type=image,name=fakechris/lumenbox,push-by-digest=true,name-canonical=true,push=true",
    "--build-arg", "PI_VERSION=1", "docker/box",
  ]]);
  const mustNotRun = { run: () => assert.fail("invalid arguments must not invoke Docker") };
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
  // Baking all four in is still one declaration away (INV-3086), and then nothing is on request.
  const env = { OPENCODE_VERSION: "1", CLAUDE_CODE_VERSION: "2", PI_VERSION: "3", MCODE_VERSION: "4", LUMENBOX_RELEASE_IMAGE: "1", LUMENBOX_RELEASE_ENGINES: "opencode,claude,pi,mcode" };
  const args = engineBuildArgs(env, () => {});
  for (const name of Object.keys(env).filter(key => key.endsWith("_VERSION"))) assert.ok(args.includes(`${name}=${env[name]}`));
  assert.ok(!args.some(arg => arg.startsWith("ENGINES_ON_REQUEST=")));
  assert.throws(() => engineBuildArgs({ ...env, PI_VERSION: "" }, () => {}), /refusing.*PI_VERSION/);
  // Undeclared, the default: an exported Claude Code pin is refused rather than quietly baked in.
  const { LUMENBOX_RELEASE_ENGINES: _all, ...undeclared } = env;
  assert.throws(() => engineBuildArgs(undeclared, () => {}), /does not carry claude \(CLAUDE_CODE_VERSION\), mcode \(MCODE_VERSION\), but its pin is set/);
  assert.deepEqual(engineBuildArgs({}, () => {}), ["--build-arg", "ENGINES_ON_REQUEST=claude,mcode"]);
});

test("release image builds use the checked-in engine pins and reject overrides", () => {
  const pins = JSON.parse(readFileSync(new URL("../docker/box/engine-versions.json", import.meta.url), "utf8"));
  // The default release (INV-3086): opencode and pi at their pins, Claude Code and MCode on request, unbuilt.
  assert.deepEqual(releaseEngineBuildArgs({}, () => {}), [
    "--build-arg", `OPENCODE_VERSION=${pins.OPENCODE_VERSION}`, "--build-arg", `PI_VERSION=${pins.PI_VERSION}`,
    "--build-arg", "ENGINES_ON_REQUEST=claude,mcode",
  ]);
  const all = Object.values(ENGINE_PINS).flatMap(name => ["--build-arg", `${name}=${pins[name]}`]);
  assert.deepEqual(releaseEngineBuildArgs({ LUMENBOX_RELEASE_ENGINES: "opencode,claude,pi,mcode" }, () => {}), all, "an image that bakes them all in");
  // A declared subset reads its pin from the file too, so the commercial build needs nothing exported.
  assert.deepEqual(releaseEngineBuildArgs({ LUMENBOX_RELEASE_ENGINES: "pi" }, () => {}), ["--build-arg", `PI_VERSION=${pins.PI_VERSION}`]);
  assert.deepEqual(releaseEngineBuildArgs({ LUMENBOX_RELEASE_ENGINES: "pi", PI_VERSION: pins.PI_VERSION }, () => {}), ["--build-arg", `PI_VERSION=${pins.PI_VERSION}`]);
  assert.throws(() => releaseEngineBuildArgs({ OPENCODE_VERSION: "override" }, () => {}), /conflicts with docker\/box\/engine-versions\.json/);
  assert.throws(() => releaseEngineBuildArgs({ CLAUDE_CODE_VERSION: pins.CLAUDE_CODE_VERSION }, () => {}), /does not carry claude/, "the default release never bakes Claude Code in from a stale export");
});

test("the release digest CLI passes the checked-in pins to Docker", { skip: process.platform === "win32" }, t => {
  const dir = mkdtempSync(join(tmpdir(), "lumenbox-image-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const argsFile = join(dir, "docker-args.txt");
  const docker = join(dir, "docker");
  writeFileSync(docker, '#!/bin/sh\nprintf "%s\\n" "$@" > "$DOCKER_ARGS_FILE"\n', { mode: 0o700 });

  const root = fileURLToPath(new URL("..", import.meta.url));
  // The real Dockerfile in a context of its own, so a check can be made up without touching docker/box.
  const context = join(dir, "box");
  mkdirSync(context);
  const dockerfile = readFileSync(new URL("../docker/box/Dockerfile", import.meta.url), "utf8");
  writeFileSync(join(context, "Dockerfile"), dockerfile);
  const build = () => spawnSync(process.execPath, [fileURLToPath(new URL("./build-image.mjs", import.meta.url)), "--push-by-digest", "linux/amd64", join(dir, "metadata.json")], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: [dir, process.env.PATH].filter(Boolean).join(delimiter),
      DOCKER_ARGS_FILE: argsFile,
      LUMENBOX_BOX_CONTEXT: context,
      OPENCODE_VERSION: "",
      CLAUDE_CODE_VERSION: "",
      PI_VERSION: "",
      MCODE_VERSION: "",
    },
  });
  // INV-3087: no check of Debian's packages for this architecture, no release build, and Docker is never called.
  const unchecked = build();
  assert.notEqual(unchecked.status, 0);
  assert.match(unchecked.stderr, /linux\/amd64: Debian packages were not checked for this build/);
  assert.ok(!existsSync(argsFile));
  const locks = Object.fromEntries(aptGroups(dockerfile).map(group => [group.name, []]));
  writeLocks(context, "amd64", { base: baseImage(dockerfile), resolution: { keyring: "a".repeat(64), indexes: [], locks }, checkedAt: Date.now() });
  const result = build();
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const args = readFileSync(argsFile, "utf8").trimEnd().split("\n");
  const pins = JSON.parse(readFileSync(new URL("../docker/box/engine-versions.json", import.meta.url), "utf8"));
  assert.deepEqual(args.slice(0, 4), ["buildx", "build", "--platform", "linux/amd64"]);
  for (const name of ["OPENCODE_VERSION", "PI_VERSION"]) assert.ok(args.includes(`${name}=${pins[name]}`), `${name} reaches Docker`);
  for (const name of ["CLAUDE_CODE_VERSION", "MCODE_VERSION"]) assert.ok(!args.some(arg => arg.startsWith(`${name}=`)), `${name} is installed on request, not built (INV-3086)`);
  assert.ok(args.includes("ENGINES_ON_REQUEST=claude,mcode"));
  assert.ok(args.includes("REQUIRE_APT_LOCK=1"));
  assert.ok(args.includes("type=image,name=fakechris/lumenbox,push-by-digest=true,name-canonical=true,push=true"));
  assert.ok(args.includes("type=registry,ref=fakechris/lumenbox:buildcache-amd64,mode=max"));
  assert.equal(args.at(-1), context);
  assert.ok(!args.some(arg => arg.startsWith("APT_EPOCH=")), "the calendar is not a build input");
});

test("nothing Docker says while an image is built or published carries the proxy's account, and what it says is decided on unredacted (INV-2014)", { skip: process.platform === "win32" }, t => {
  const dir = mkdtempSync(join(tmpdir(), "lumenbox-proxy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const argsFile = join(dir, "create-args.txt");
  // A Docker whose daemon proxy ($P) has an account, and which repeats it — the URL, and the password ($PASS) on its own —
  // on stdout and stderr of every subcommand, succeeding or failing as each case says.
  writeFileSync(join(dir, "docker"), `#!/bin/sh
say() { echo "$1 via $P ($PASS)"; echo "$1 err via $P ($PASS)" >&2; }
case "$1 $2" in
  "info "*) echo "info err via $P" >&2; printf '%s\\n' "[\\"$P\\",\\"$P\\",\\"localhost,.internal\\"]"; exit 0;;
  "buildx inspect") say inspect; [ "$FAKE_INSPECT" = ok ] && { printf 'Name: lumenbox-release\\nDriver: docker-container\\nDriver Options: env.http_proxy="%s"\\n' "$P"; exit 0; }; exit 1;;
  "buildx create") printf "%s\\n" "$@" > "$CREATE_ARGS"; say create; [ "$FAKE_CREATE" = fail ] && exit 1; exit 0;;
  "buildx build") say build; [ "$FAKE_BUILD" = fail ] && exit 1; exit 0;;
  "image inspect") echo "sha256:0123456789abcdef0123"; echo "image err via $P" >&2; exit 0;;
  "tag "*) say tag; exit 0;;
  "build "*) say local-build; [ "$FAKE_BUILD" = fail ] && exit 1; exit 0;;
esac
exit 0
`, { mode: 0o700 });
  const context = join(dir, "box");
  mkdirSync(context);
  writeFileSync(join(context, "Dockerfile"), readFileSync(new URL("../docker/box/Dockerfile", import.meta.url), "utf8"));
  const run = (args, env) => spawnSync(process.execPath, [fileURLToPath(new URL("./build-image.mjs", import.meta.url)), ...args], {
    cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8",
    env: { ...process.env, PATH: [dir, process.env.PATH].filter(Boolean).join(delimiter), CREATE_ARGS: argsFile, LUMENBOX_BOX_CONTEXT: context,
      LUMENBOX_RELEASE_IMAGE: "", OPENCODE_VERSION: "", CLAUDE_CODE_VERSION: "", PI_VERSION: "", MCODE_VERSION: "", ...env },
  });
  const cases = [
    { name: "no builder, and creating it fails", args: ["--push"], fake: { FAKE_CREATE: "fail" }, ok: false, says: /create err via http:\/\/\*\*\*@proxy/ },
    { name: "builder created, the build fails", args: ["--push"], fake: { FAKE_BUILD: "fail" }, ok: false, says: /build err via/ },
    { name: "builder there, the build succeeds", args: ["--push"], fake: { FAKE_INSPECT: "ok" }, ok: true, says: /build via http:\/\/\*\*\*@proxy\.example:3128/ },
    { name: "a local build succeeds", args: [], fake: {}, ok: true, says: /local-build via/ },
    { name: "a local build fails", args: [], fake: { FAKE_BUILD: "fail" }, ok: false, says: /local-build err via/ },
  ];
  // A password worth hiding on its own; one inside "docker-container", which redacting the builder's answer would have broken;
  // and one letter, which is hidden in the URL and where it stands by itself, and read inside a word.
  for (const [password, shown] of [["s3cr%40t", ["s3cr", "ada:"]], ["tain", ["tain", "ada:"]], ["a", [":a@", "(a)"]]]) {
    const proxy = `http://ada:${password}@proxy.example:3128`;
    for (const { name, args, fake, ok, says } of cases) {
      const result = run(args, { ...fake, P: proxy, PASS: decodeURIComponent(password) });
      const printed = `${result.stdout}\n${result.stderr}`;
      assert.equal(result.status === 0, ok, `${password}, ${name}: exit ${result.status}\n${printed}`);
      assert.match(printed, says, `${password}, ${name}: what Docker said still reaches the terminal`);
      for (const secret of shown) assert.ok(!printed.includes(secret), `${password}, ${name}: "${secret}" reached the output:\n${printed}`);
    }
    // What Docker was given is the daemon's proxy itself, the host list one CSV field.
    const given = readFileSync(argsFile, "utf8").trimEnd().split("\n");
    assert.ok(given.includes(`env.https_proxy=${proxy}`));
    assert.ok(given.includes('"env.no_proxy=localhost,.internal"'));
  }
});

test("a proxy password is hidden at any length: in a URL, in a password field, and standing by itself; a letter inside a word stays readable (INV-2014)", () => {
  for (const password of ["a", "b7", "x.y", "$1", "hunter", "s3cr%40t", "p,q", "left,right", "left%2Cright", "semi;colon", "a&b}c]d", "two%20words"]) {
    const proxy = { http_proxy: `http://ada:${password}@proxy.example:3128` }, plain = decodeURIComponent(password);
    for (const [said, shown] of [
      [`dial ${proxy.http_proxy} failed`, "dial http://***@proxy.example:3128 failed"],
      [`auth (${plain}) refused`, "auth (***) refused"], [`credential '${plain}'`, "credential '***'"], [`refused ${plain}`, "refused ***"], [`"${plain}", twice: ${plain}`, '"***", twice: ***'],
      [`password=${plain} rejected`, "password=*** rejected"], [`PROXY_PASSWORD: ${plain}`, "PROXY_PASSWORD: ***"], [`{"password":"${plain}","port":1}`, '{"password":***,"port":1}'],
      [`{\\"password\\": \\"${plain}\\"}`, '{\\"password\\": ***}'], [`login --password ${plain} --tls`, "login --password *** --tls"],
    ]) assert.equal(redactProxies(said, proxy), shown, `${password}: ${said}`);
  }
  // A field says what it holds: hidden though no proxy is known to use it.
  assert.equal(redactProxies("passwd=z user=ada"), "passwd=*** user=ada");
  assert.equal(redactProxies("buildx failed: Dockerfile stage has no base image", { http_proxy: "http://ada:a@proxy.example" }), "buildx failed: Dockerfile stage has no base image");
  assert.equal(redactProxies("read the password-stdin docs; ada", { http_proxy: "http://ada@proxy.example" }), "read the password-stdin docs; ada", "an account without a password has nothing to hide on its own");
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
  const everything = { LUMENBOX_RELEASE_ENGINES: "opencode,claude,pi,mcode" };
  assert.deepEqual(releaseEngines(everything), ["opencode", "claude", "pi", "mcode"]);
  assert.deepEqual(requireDeclaredEngines({ engines: all }, releaseEngines(everything), "image:1"), ["opencode 1", "claude 2", "pi 3", "mcode 4"]);
  assert.throws(() => requireDeclaredEngines({ engines: { ...all, mcode: "" } }, releaseEngines(everything), "image:1"), /image:1 carries no mcode: rebuild with MCODE_VERSION exported/);
  assert.throws(() => requireDeclaredEngines({}, releaseEngines(everything), "image:1"), /carries no opencode, claude, pi, mcode/);

  // Undeclared (INV-3086): opencode and pi carried, Claude Code and MCode offered on request — and the
  // published image is held to both halves, so the old four-engine image is not mistaken for the new one.
  const lean = { engines: { opencode: "1", claude: "", pi: "3", mcode: "" }, onRequest: ["claude", "mcode"] };
  assert.deepEqual(releaseEngines({}), ["opencode", "pi"]);
  assert.deepEqual(releaseOnRequest({}), ["claude", "mcode"]);
  assert.deepEqual(requireDeclaredEngines(lean, releaseEngines({}), "image:2", releaseOnRequest({})), ["opencode 1", "pi 3"]);
  assert.throws(() => requireDeclaredEngines({ engines: all }, releaseEngines({}), "image:2", releaseOnRequest({})),
    /image:2 carries claude 2, mcode 4, which this release does not declare.*; and offers nothing on request, but this release declares claude, mcode/);
  assert.throws(() => requireDeclaredEngines({ ...lean, onRequest: ["claude"] }, releaseEngines({}), "image:2", releaseOnRequest({})), /offers claude on request, but this release declares claude, mcode/);
  assert.deepEqual(releaseOnRequest({ LUMENBOX_RELEASE_ENGINES: "pi" }), [], "a declared release offers nothing it did not name");
  assert.deepEqual(releaseOnRequest({ LUMENBOX_RELEASE_ENGINES: "pi", LUMENBOX_ON_REQUEST_ENGINES: "opencode" }), ["opencode"]);
  assert.throws(() => releaseOnRequest({ LUMENBOX_ON_REQUEST_ENGINES: "pi" }), /names pi, which this release already carries/);
  assert.throws(() => releaseOnRequest({ LUMENBOX_ON_REQUEST_ENGINES: "claude-code" }), /LUMENBOX_ON_REQUEST_ENGINES names claude-code, which is not an engine/);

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

/** A docker boundary for the unit tests: no proxy unless given, `answer(args)` for every call. */
const fakeDocker = (answer, proxy = {}) => ({ proxy: async () => proxy, run: async args => answer(args) });

test("publishing creates a multi-platform builder when absent, or reuses a suitable one", async () => {
  for (const argv of [[], ["--image", "registry.example:5000/team/box:custom"]]) {
    const target = publicationTarget(argv, "repo", "1");
    for (const exists of [false, true]) {
      const calls = [];
      await publishImage(fakeDocker(args => {
        calls.push(args);
        if (args[1] === "inspect") {
          assert.deepEqual(args, ["buildx", "inspect", "lumenbox-release"]);
          if (!exists) throw new Error("no builder");
          return "Name:          lumenbox-release\nDriver:        docker-container\nNodes:\n";
        }
        return "";
      }), { ...target, context: "context", buildArgs: ["--build-arg", "PI_VERSION=3"] });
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
    await assert.rejects(publishImage(fakeDocker(() => inspection), {}), /docker-container driver/);
  }
  await assert.rejects(publishImage(fakeDocker(() => { throw new Error("engine offline"); }), {}), /engine offline/);
});

test("a new release builder takes the Docker daemon's proxy, and an old one without it is named", async () => {
  const target = { image: "repo:1", context: "context", buildArgs: [] };
  const docker = async ({ info, inspection }) => {
    const calls = [];
    const said = [];
    await publishImage(fakeDocker(args => {
      calls.push(args);
      if (args[1] === "inspect") { if (inspection === undefined) throw new Error("no builder"); return inspection; }
      return "";
    }, parseDaemonProxy(info)), target, line => said.push(line));
    return { create: calls.find(args => args[1] === "create"), said: said.join("\n") };
  };
  const proxied = '["http://ada:secret@proxy.example:3128","http://ada:secret@proxy.example:3128","localhost,.internal"]\n';
  const { create, said } = await docker({ info: proxied });
  // buildx reads each --driver-opt as a CSV record of key=value fields (builder.go csvToMap): a list of hosts is one quoted field.
  assert.deepEqual(create, ["buildx", "create", "--name", "lumenbox-release", "--driver", "docker-container",
    "--driver-opt", "env.http_proxy=http://ada:secret@proxy.example:3128",
    "--driver-opt", "env.https_proxy=http://ada:secret@proxy.example:3128",
    "--driver-opt", '"env.no_proxy=localhost,.internal"']);
  assert.equal(driverOptField('env.no_proxy=a"b,c'), '"env.no_proxy=a""b,c"', "a quote inside is doubled");
  assert.match(said, /proxy\.example:3128/);
  assert.doesNotMatch(said, /secret|ada:/, "the proxy's account never reaches the output");

  for (const info of ['["","",""]', "", "not json"]) {
    assert.deepEqual((await docker({ info })).create, ["buildx", "create", "--name", "lumenbox-release", "--driver", "docker-container"], "no daemon proxy, the same builder as before");
  }

  const plain = "Name: lumenbox-release\nDriver: docker-container\nNodes:\nDriver Options: image=\"moby/buildkit\"\n";
  assert.match((await docker({ info: proxied, inspection: plain })).said, /docker buildx rm lumenbox-release/);
  const withProxy = plain.replace('image=', 'env.https_proxy="http://ada:secret@proxy.example:3128" image=');
  assert.equal((await docker({ info: proxied, inspection: withProxy })).said, "");
  assert.equal((await docker({ info: '["","",""]', inspection: plain })).said, "");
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

test("a release measures each architecture against the Box the last published App release pinned, not latest", () => {
  const repo = "fakechris/lumenbox";
  const id = c => `sha256:${c.repeat(64)}`;
  const notes = (box, digest) => `## Box image\n\nPull ${repo}:${box}.\n\nBox image: \`${repo}:${box}\` (\`${digest}\`)\n`;
  // The arm64 history INV-3085 was opened for: 0.5.2 pushed its Box (and moved latest), then its
  // release failed. Sizes reproduce the recorded 937.92 MiB against 0.5.1 and 3.46 MiB against 0.5.2.
  const daemon = 3628073;
  const runtime = 983480402 - daemon;
  const images = {
    [id("1")]: [{ digest: id("a"), size: 900000000 }, { digest: id("b"), size: 2000000 }], // Box 0.5.1
    [id("2")]: [{ digest: id("c"), size: runtime }, { digest: id("b"), size: 2000000 }], // Box 0.5.2, never released
    [id("3")]: [{ digest: id("c"), size: runtime }, { digest: id("d"), size: daemon }, { digest: id("d"), size: daemon }], // candidate; d listed twice
  };
  // Each index digest names its image by its first hex digit; so does each platform manifest under it.
  const platform = (image, arch) => `sha256:${image}${arch === "amd64" ? "a" : "b"}${"0".repeat(62)}`;
  const inspect = ref => {
    const at = ref.split("@")[1];
    if (images[at]) {
      return { manifests: [{ platform: { os: "unknown", architecture: "unknown" }, digest: id("f") },
        ...["amd64", "arm64"].map(arch => ({ platform: { os: "linux", architecture: arch }, digest: platform(at[7], arch) }))] };
    }
    return { layers: images[id(at[7])] };
  };
  const released = [
    { tag_name: "v0.5.0", draft: false, prerelease: false, body: notes("0.5.0", id("0")) },
    { tag_name: "v0.5.1", draft: false, prerelease: false, body: notes("0.5.1", id("1")) },
    { tag_name: "v0.5.2", draft: true, prerelease: false, body: notes("0.5.2", id("2")) }, // the failed run's leftover draft
    { tag_name: "v0.5.3-rc.1", draft: false, prerelease: true, body: notes("0.5.2", id("2")) },
  ];

  // Skipping a version: 0.5.2 has no published release, so 0.5.3 is compared with 0.5.1.
  const base = formalBaseline(released, "0.5.3", repo);
  assert.deepEqual(base, { app: "0.5.1", box: "0.5.1", digest: id("1") });
  for (const arch of ["amd64", "arm64"]) {
    const next = platformManifest(repo, `${repo}@${id("3")}`, arch, inspect);
    assert.deepEqual(next.order, [id("c"), id("d"), id("d")]);
    const components = layerComponents(next.order, { history: [
      { created_by: "ARG APT_EPOCH", empty_layer: true },
      { created_by: "RUN /bin/sh -c apt-get install -y chromium # buildkit" },
      { created_by: "COPY boxd.cjs /opt/lumenbox/ # buildkit" },
      { created_by: "COPY boxd.cjs /opt/lumenbox/ # buildkit" },
    ] });
    const report = deltaReport(platformLayers(repo, `${repo}@${base.digest}`, arch, inspect), next.layers, arch, components);
    assert.equal(report.bytes, 983480402, "a blob listed twice is downloaded once");
    assert.deepEqual([report.added, report.layers, report.reused], [2, 2, 0]);
    assert.equal(report.largest.component, "apt-get install -y chromium");
    assert.match(reportLine(report, base), new RegExp(`^::warning title=Large Box update::linux/${arch}: manifest estimate vs Box 0\\.5\\.1 \\(App 0\\.5\\.1\\): 2/2 new blobs, 937\\.92 MiB new`));
    // What measuring against latest (0.5.2) said, and why it was wrong.
    const wrong = deltaReport(platformLayers(repo, `${repo}@${id("2")}`, arch, inspect), next.layers, arch);
    assert.equal((wrong.bytes / 1048576).toFixed(2), "3.46");
    assert.doesNotMatch(reportLine(wrong, { app: "0.5.2", box: "0.5.2" }), /::warning/, "small updates only inform");
  }

  // A whole Box reused across App releases: the App names the older Box, and the same image costs nothing.
  const reused = formalBaseline([{ tag_name: "v0.5.4", draft: false, prerelease: false, body: notes("0.5.1", id("1")) }], "0.5.5", repo);
  assert.deepEqual(reused, { app: "0.5.4", box: "0.5.1", digest: id("1") });
  const same = deltaReport(platformLayers(repo, `${repo}@${id("1")}`, "arm64", inspect), platformLayers(repo, `${repo}@${id("1")}`, "arm64", inspect), "arm64");
  assert.deepEqual([same.bytes, same.added, same.reused, same.largest], [0, 0, 2, undefined]);
  assert.doesNotMatch(reportLine(same, reused), /::warning/);

  // No baseline is said as such, with the cold-client download, never as zero.
  for (const [releases, why] of [[[], /no published App release before 0\.5\.3/], [[{ tag_name: "v0.4.9", draft: false, prerelease: false, body: "notes" }], /App 0\.4\.9 release notes do not name/]]) {
    const missing = formalBaseline(releases, "0.5.3", repo);
    assert.equal(missing.digest, undefined);
    const cold = deltaReport(undefined, platformLayers(repo, `${repo}@${id("3")}`, "amd64", inspect), "amd64");
    assert.equal(cold.total, 983480402, "a cold client downloads every distinct compressed blob");
    const line = reportLine(cold, missing);
    assert.match(line, /^::warning title=Box delta unknown::linux\/amd64: /);
    assert.match(line, why);
    assert.match(line, /not zero\)\. A client without the previous Box downloads 937\.92 MiB compressed/);
    assert.match(summaryTable([cold], missing), /\| linux\/amd64 \| 937\.92 \| unknown \|/);
  }
  assert.match(summaryTable([deltaReport(new Map(), new Map([[id("e"), 1048576]]), "arm64")], base), /pinned by App 0\.5\.1.*\n[\s\S]*\| linux\/arm64 \| 1\.00 \| 1\.00 \| 1\/1 \| 0 \| 1\.00 MiB: unknown \|/);
  assert.equal(releasedBox(notes("0.5.1", id("1")), "someone/else"), undefined, "a pin for another repository is not ours");
  assert.equal(layerComponents([id("c")], { history: [] }).size, 0, "history that does not line up names nothing");
  assert.throws(() => formalBaseline(released, "0.5", repo), /Invalid App version/);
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
