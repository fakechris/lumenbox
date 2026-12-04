/**
 * Where an agent's installs land in the box (INV-2732): the image's ENV, read the way Docker reads
 * it, and the profile script that puts the bin directories back after a login shell resets PATH.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const boxDir = (file: string) => fileURLToPath(new URL(`../../docker/box/${file}`, import.meta.url));
const WORK = "/home/box/work/";
/** Debian's PATH for a non-root login shell, which /etc/profile sets whatever came before. */
const LOGIN_PATH = "/usr/local/bin:/usr/bin:/bin:/usr/local/games:/usr/games";

/** Each ENV instruction's variables, with `${NAME}` resolved against the ENV before it, as Docker does. */
function imageEnv(dockerfile: string): { env: Record<string, string>; setAt: Record<string, number> } {
  const env: Record<string, string> = { PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" };
  const setAt: Record<string, number> = {};
  const instructions = dockerfile.replace(/\\\n(\s*#.*\n)*/g, " ").split("\n");
  let offset = 0;
  for (const line of instructions) {
    if (line.startsWith("ENV ")) {
      const before = { ...env };
      for (const pair of line.slice(4).trim().split(/\s+/)) {
        const [name = "", ...rest] = pair.split("=");
        env[name] = rest.join("=").replace(/\$\{(\w+)\}/g, (_, ref: string) => before[ref] ?? "");
        setAt[name] = offset;
      }
    }
    offset += line.length + 1;
  }
  return { env, setAt };
}

test("the image keeps npm's and uv's installs on the work volume, set after the engines it carries", () => {
  const dockerfile = readFileSync(boxDir("Dockerfile"), "utf8");
  const { env, setAt } = imageEnv(dockerfile);
  assert.equal(env.PIP_REQUIRE_VIRTUALENV, "1", "pip installs only into a virtual environment");
  assert.equal(env.PYTHONNOUSERSITE, "1", "nothing in ~/.local, which is the image layer, is imported");
  for (const name of ["npm_config_prefix", "npm_config_cache", "UV_CACHE_DIR", "UV_TOOL_DIR", "UV_TOOL_BIN_DIR", "UV_PYTHON_INSTALL_DIR"]) {
    assert.ok(env[name]?.startsWith(WORK), `${name} is ${env[name]}: outside ${WORK} it is lost at the next rebuild`);
  }
  // Set before an engine's `npm install -g`, the engine would land on the volume: shadowed by an old copy there, or missing on a fresh one.
  const joined = dockerfile.replace(/\\\n(\s*#.*\n)*/g, " ");
  assert.ok(setAt.npm_config_prefix! > joined.lastIndexOf("npm install -g"), "npm's prefix moves after the last engine install");
  const path = env.PATH!.split(":");
  const imageBin = path.indexOf("/usr/local/bin");
  for (const bin of [`${env.npm_config_prefix}/bin`, env.UV_TOOL_BIN_DIR!]) {
    assert.ok(path.indexOf(bin) > imageBin, `${bin} is on PATH after /usr/local/bin, so a package on the volume never shadows a pinned engine`);
  }
});

test("a login shell gets the install bins back after /etc/profile resets PATH, once", () => {
  const script = boxDir("tools-path.sh");
  const env = { PATH: LOGIN_PATH, npm_config_prefix: "/w/tools/npm", UV_TOOL_BIN_DIR: "/w/tools/bin" };
  const run = (vars: Record<string, string>, times: number) =>
    spawnSync("/bin/sh", ["-c", `${'. "$0"; '.repeat(times)}printf %s "$PATH"`, script], { env: vars, encoding: "utf8" });
  assert.equal(run(env, 1).stdout, `${LOGIN_PATH}:/w/tools/npm/bin:/w/tools/bin`, "after the image's own directories");
  assert.equal(run(env, 2).stdout, `${LOGIN_PATH}:/w/tools/npm/bin:/w/tools/bin`, "a second login shell inside the first adds nothing");
  assert.equal(run({ PATH: LOGIN_PATH }, 1).stdout, LOGIN_PATH, "without the variables, PATH is left alone");
});

test("pip outside a virtual environment refuses and says where packages go", () => {
  const pip = boxDir("no-system-pip");
  const system = spawnSync("/bin/sh", [pip, "install", "--user", "six"], { env: { PATH: LOGIN_PATH }, encoding: "utf8" });
  assert.equal(system.status, 1);
  assert.match(system.stderr, /uv venv \/home\/box\/work\/\.venv/);
  assert.match(system.stderr, /uv run --with/);
  const inVenv = spawnSync("/bin/sh", [pip, "install", "six"], { env: { PATH: LOGIN_PATH, VIRTUAL_ENV: "/home/box/work/.venv" }, encoding: "utf8" });
  assert.equal(inVenv.status, 1);
  assert.match(inVenv.stderr, /uv pip install/, "a uv-made environment has no pip: the way into it is uv pip");
});
