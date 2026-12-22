import { readFileSync } from "node:fs";
import { redactProxy } from "./docker-boundary.mjs";

export const RELEASE_PLATFORMS = ["linux/amd64", "linux/arm64"];

/** Each delegated engine the image can carry, as the contract names it, with the build pin that puts it there. */
export const ENGINE_PINS = { opencode: "OPENCODE_VERSION", claude: "CLAUDE_CODE_VERSION", pi: "PI_VERSION", mcode: "MCODE_VERSION" };
const RELEASE_ENGINE_PIN_FILE = new URL("../docker/box/engine-versions.json", import.meta.url);

/**
 * What a release carries when it declares nothing (INV-3086): the two engines that reach every
 * provider through the relay on either wire. Claude Code and MCode stay pinned in
 * engine-versions.json and are installed on request, at that pin, on the box's work volume —
 * about 109 MiB less to download on arm64, and no long-lived delegation tied to one vendor's CLI.
 */
export const DEFAULT_RELEASE_ENGINES = ["opencode", "pi"];

function engineList(variable, raw) {
  const names = [...new Set(raw.split(",").map(name => name.trim()).filter(name => name !== ""))];
  const unknown = names.filter(name => !(name in ENGINE_PINS));
  if (unknown.length) throw new Error(`${variable} names ${unknown.join(", ")}, which is not an engine; the engines are ${Object.keys(ENGINE_PINS).join(", ")}`);
  return names;
}

/**
 * Which engines this release carries (INV-2201): `LUMENBOX_RELEASE_ENGINES`, a comma-separated
 * list of contract names, e.g. `pi` for a commercial build — Claude Code may not be
 * redistributed — or all four to bake Claude Code and MCode in. Unset means
 * DEFAULT_RELEASE_ENGINES. The build's pin check and the release check both read this, so what
 * was declared is what is built and what is checked.
 */
export function releaseEngines(env) {
  const declared = env.LUMENBOX_RELEASE_ENGINES;
  if (declared === undefined) return [...DEFAULT_RELEASE_ENGINES];
  const names = engineList("LUMENBOX_RELEASE_ENGINES", declared);
  if (names.length === 0) throw new Error(`LUMENBOX_RELEASE_ENGINES is empty: name the engines this release carries (${Object.keys(ENGINE_PINS).join(", ")}), or unset it for ${DEFAULT_RELEASE_ENGINES.join(", ")}`);
  return names;
}

/**
 * Which engines the image says may be installed on request (INV-3086), written into its contract
 * as `onRequest` so a host offers them without claiming they are there. Undeclared, the default
 * release offers every engine it does not carry; a release that names its engines offers only
 * what `LUMENBOX_ON_REQUEST_ENGINES` names — none for the commercial pi-only image, whose point is
 * that Claude Code is not offered at all. An engine cannot be both carried and on request.
 */
export function releaseOnRequest(env) {
  const carried = releaseEngines(env);
  const raw = env.LUMENBOX_ON_REQUEST_ENGINES;
  if (raw === undefined) {
    return env.LUMENBOX_RELEASE_ENGINES === undefined ? Object.keys(ENGINE_PINS).filter(engine => !carried.includes(engine)) : [];
  }
  const names = engineList("LUMENBOX_ON_REQUEST_ENGINES", raw);
  const both = names.filter(engine => carried.includes(engine));
  if (both.length) throw new Error(`LUMENBOX_ON_REQUEST_ENGINES names ${both.join(", ")}, which this release already carries; an engine is either in the image or installed on request`);
  return names;
}

function onRequestArgs(env) {
  const names = releaseOnRequest(env);
  return names.length ? ["--build-arg", `ENGINES_ON_REQUEST=${names.join(",")}`] : [];
}

export function engineBuildArgs(env, say = console.log) {
  const declared = releaseEngines(env);
  const args = [];
  const missing = [];
  const undeclared = [];
  for (const [engine, name] of Object.entries(ENGINE_PINS)) {
    if (!declared.includes(engine)) {
      if (env[name]) undeclared.push(`${engine} (${name})`);
      continue;
    }
    if (env[name]) {
      args.push("--build-arg", `${name}=${env[name]}`);
      say(`${name} pinned at ${env[name]}`);
    } else missing.push(name);
  }
  // Refused in any build, not only a release: the declaration and the pins disagree, and building what was pinned would put in the image the engine the declaration left out.
  const declaration = env.LUMENBOX_RELEASE_ENGINES === undefined ? `LUMENBOX_RELEASE_ENGINES unset (${declared.join(", ")})` : `LUMENBOX_RELEASE_ENGINES=${env.LUMENBOX_RELEASE_ENGINES}`;
  if (undeclared.length) throw new Error(`${declaration} does not carry ${undeclared.join(", ")}, but its pin is set: unset the pin, or declare the engine`);
  if (missing.length) {
    if (env.LUMENBOX_RELEASE_IMAGE === "1") throw new Error(`LUMENBOX_RELEASE_IMAGE=1: refusing an unpinned release image; missing ${missing.join(", ")}`);
    say(`NOT in this image: ${missing.join(", ")} — a release image pins every engine it declares.`);
  }
  const onRequest = onRequestArgs(env);
  if (declared.length < Object.keys(ENGINE_PINS).length) {
    say(`This image carries ${declared.join(", ")} only; on request: ${releaseOnRequest(env).join(", ") || "none"}.`);
  }
  return [...args, ...onRequest];
}

/**
 * A release build's arguments: every declared engine at its checked-in pin, never an exported
 * one. A pin exported for an undeclared engine is refused by engineBuildArgs, as before.
 */
export function releaseEngineBuildArgs(env, say = console.log) {
  const declared = releaseEngines(env);
  const pins = JSON.parse(readFileSync(RELEASE_ENGINE_PIN_FILE, "utf8"));
  const variables = Object.values(ENGINE_PINS);
  const invalid = variables.filter(name => typeof pins[name] !== "string" || pins[name].trim() !== pins[name] || !pins[name]);
  const unknown = Object.keys(pins).filter(name => !variables.includes(name));
  if (invalid.length || unknown.length) {
    throw new Error(`Invalid docker/box/engine-versions.json; missing or invalid: ${invalid.join(", ") || "none"}; unknown: ${unknown.join(", ") || "none"}`);
  }
  const pinnedEnv = { ...env };
  for (const [engine, name] of Object.entries(ENGINE_PINS)) {
    if (!declared.includes(engine)) continue;
    if (env[name] && env[name] !== pins[name]) {
      throw new Error(`${name} conflicts with docker/box/engine-versions.json; update the checked-in release pin instead`);
    }
    pinnedEnv[name] = pins[name];
  }
  return engineBuildArgs({ ...pinnedEnv, LUMENBOX_RELEASE_IMAGE: "1" }, say);
}

/**
 * Holds an image's contract to what the release declared: every declared engine present, and
 * none that was not declared. The second half is the one a single-engine build exists for — a
 * commercial image that carries Claude Code is the error, however well it works.
 */
export function requireDeclaredEngines(contract, declared, image, onRequest) {
  const engines = contract.engines ?? {};
  const missing = declared.filter(engine => !engines[engine]);
  const extra = Object.keys(engines).filter(engine => engines[engine] && !declared.includes(engine));
  const problems = [];
  if (missing.length) problems.push(`carries no ${missing.join(", ")}: rebuild with ${missing.map(engine => ENGINE_PINS[engine] ?? engine).join(", ")} exported (see build-image.mjs; LUMENBOX_RELEASE_IMAGE=1 refuses an unpinned release build)`);
  if (extra.length) problems.push(`carries ${extra.map(engine => `${engine} ${engines[engine]}`).join(", ")}, which this release does not declare (it declares ${declared.join(", ")}): rebuild without ${extra.map(engine => ENGINE_PINS[engine] ?? engine).join(", ")}, or add the engine to LUMENBOX_RELEASE_ENGINES if it may be shipped`);
  // What the image offers to install (INV-3086), held to the declaration the same way: an engine a
  // host would offer but the release did not, or the reverse, is a Delegate list that lies.
  if (onRequest !== undefined) {
    const offered = Array.isArray(contract.onRequest) ? contract.onRequest : [];
    const same = offered.length === onRequest.length && onRequest.every(engine => offered.includes(engine));
    if (!same) problems.push(`offers ${offered.join(", ") || "nothing"} on request, but this release declares ${onRequest.join(", ") || "nothing"} (LUMENBOX_ON_REQUEST_ENGINES): rebuild with the declared ENGINES_ON_REQUEST`);
  }
  if (problems.length) throw new Error(`${image} ${problems.join("; and ")}.`);
  return Object.entries(engines).filter(([, version]) => version).map(([name, version]) => `${name} ${version}`);
}

export function publicationTarget(args, repo, version) {
  const at = args.indexOf("--image");
  const image = at < 0 ? `${repo}:${version}` : args[at + 1]?.trim();
  if (!image || image.startsWith("--")) throw new Error("--image requires an image reference");
  return { image, latest: image === `${repo}:${version}` ? `${repo}:latest` : undefined };
}

/**
 * One `--driver-opt` value as buildx reads it: each value is a CSV record of `key=value` fields
 * (builder.go `csvToMap`, go-csvvalue, RFC 4180), so a value holding a comma — `no_proxy` lists
 * hosts with them — or a quote is one quoted field, its quotes doubled.
 */
export function driverOptField(field) {
  return /[",\r\n]/.test(field) || field.trim() !== field ? `"${field.replaceAll('"', '""')}"` : field;
}

/**
 * The release builder and the multi-platform push, through `docker` — the boundary in
 * docker-boundary.mjs, which redacts everything Docker says (INV-2014). A docker-container builder
 * runs BuildKit in a container of its own, which does not inherit the daemon's proxy: on a machine
 * that reaches Docker Hub only through it, `docker pull` works and every buildx build fails at the
 * base image. So a new `lumenbox-release` builder is given the daemon's proxy, and one made before
 * without it is named.
 */
/** What `docker buildx inspect` says about a builder, read from its raw answer: the driver, and whether it was given a proxy. */
export function builderFacts(inspection) {
  return {
    driver: /^Driver:\s+(\S+)\s*$/m.exec(inspection)?.[1],
    proxied: /\benv\.https?_proxy=/i.test(inspection),
  };
}

export async function publishImage(docker, { image, latest, context, buildArgs }, say = console.log) {
  const builder = "lumenbox-release";
  const proxy = await docker.proxy();
  const proxied = proxy.http_proxy !== undefined || proxy.https_proxy !== undefined;
  let inspection;
  try { inspection = await docker.run(["buildx", "inspect", builder], { capture: true }); }
  catch {
    const driverOpts = Object.entries(proxy).flatMap(([name, value]) => ["--driver-opt", driverOptField(`env.${name}=${value}`)]);
    await docker.run(["buildx", "create", "--name", builder, "--driver", "docker-container", ...driverOpts]);
    if (proxied) say(`Builder ${builder} created with the Docker daemon's proxy (${[proxy.https_proxy, proxy.http_proxy].filter(Boolean).map(redactProxy).join(", ")}).`);
  }
  const facts = inspection === undefined ? undefined : builderFacts(inspection);
  if (facts !== undefined && facts.driver !== "docker-container") {
    throw new Error(`Builder ${builder} must use the docker-container driver; select a different name or remove the conflicting builder.`);
  }
  if (facts !== undefined && proxied && !facts.proxied) {
    say(`Builder ${builder} has no proxy, but the Docker daemon uses one: if the build cannot reach the registry, run \`docker buildx rm ${builder}\` and push again to recreate it with the daemon's proxy.`);
  }
  const tags = latest && latest !== image ? [image, latest] : [image];
  await docker.run(["buildx", "build", "--builder", builder, "--platform", RELEASE_PLATFORMS.join(","), "--push", ...buildArgs, ...tags.flatMap(tag => ["-t", tag]), context]);
}

export function publishImageDigest(docker, { repo, platform, metadataFile, context, buildArgs }) {
  if (!RELEASE_PLATFORMS.includes(platform)) throw new Error(`Expected one release platform: ${RELEASE_PLATFORMS.join(", ")}`);
  if (!metadataFile || metadataFile.startsWith("--")) throw new Error("A Buildx metadata file is required");
  // Native CI runners are disposable. Separate writers so the second arch cannot evict the first.
  const cache = `type=registry,ref=${repo}:buildcache-${platform.split("/")[1]}`;
  return docker.run(["buildx", "build", "--platform", platform, "--metadata-file", metadataFile,
    "--cache-from", cache, "--cache-to", `${cache},mode=max`,
    "--output", `type=image,name=${repo},push-by-digest=true,name-canonical=true,push=true`, ...buildArgs, context]);
}

export function requireReleasePlatforms(tag, image) {
  const published = new Set((tag.images ?? []).map(entry => `${entry.os}/${entry.architecture}`));
  const missing = RELEASE_PLATFORMS.filter(platform => !published.has(platform));
  if (missing.length) throw new Error(`${image} lacks ${missing.join(", ")}; run npm run push:image to publish a multi-platform release before shipping the app.`);
}

export function publishedEngineContract(run, image, { skipImage = false, requireEngines = false } = {}, say = console.log) {
  if (skipImage) {
    say("RELEASE_CHECK_SKIP_IMAGE=1 — published engine contract gate skipped");
    return undefined;
  }
  try { run(["pull", image]); }
  catch (error) {
    if (requireEngines) throw new Error(`could not pull published image ${image} for engine verification: ${error.message}`);
    say(`${image}: engine contract not checked, pull failed (set RELEASE_CHECK_REQUIRE_ENGINES=1 to insist)`);
    return undefined;
  }
  let raw;
  try { raw = run(["run", "--rm", "--entrypoint", "cat", image, "/etc/lumenbox/contract.json"]); }
  catch (error) {
    if (requireEngines) throw new Error(`could not read the engine contract from ${image}: ${error.message}`);
    say(`${image}: engine contract not checked (set RELEASE_CHECK_REQUIRE_ENGINES=1 to insist)`);
    return undefined;
  }
  return JSON.parse(raw);
}
