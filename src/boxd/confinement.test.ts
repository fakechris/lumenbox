/**
 * The native box's shell under the OS sandbox (INV-1700): the rules it is given, the refusal when
 * the sandbox cannot be applied, and — where this machine has the mechanism — what a real command
 * can and cannot do. Hermetic: temporary directories only, a fake home, never the real one.
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { HostSandbox } from "../host/host-sandbox.ts";
import { SCREEN_SERVICES, SCREEN_USER_CLIENTS } from "../cua/macos-executor.ts";
import { ConfinementRefused, confinementFor } from "./confinement.ts";
import { Roots } from "./headless.ts";
import { AcpService } from "./acp-service.ts";
import { JobService } from "./job-service.ts";
import { runShell } from "./shell-service.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function machine() {
  const root = realpathSync(tempDir("boxd-confinement-"));
  const dirs = { home: join(root, "home"), work: join(root, "home", "work"), docs: join(root, "home", "docs"), vendor: join(root, "home", "work", "vendor"), outside: join(root, "home", "elsewhere"), tmp: join(root, "tmp") };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  mkdirSync(join(dirs.home, ".ssh"), { recursive: true });
  writeFileSync(join(dirs.home, ".ssh", "id_ed25519"), "SECRET-KEY\n");
  // The person's own engine logins (INV-1710): the box runs its engines elsewhere and never sees these.
  mkdirSync(join(dirs.home, ".claude"), { recursive: true });
  writeFileSync(join(dirs.home, ".claude", ".credentials.json"), "ENGINE-LOGIN\n");
  mkdirSync(join(dirs.home, ".codex"), { recursive: true });
  writeFileSync(join(dirs.home, ".codex", "auth.json"), "ENGINE-LOGIN\n");
  writeFileSync(join(dirs.outside, "keep.txt"), "keep\n");
  // What a tool reads to work, and the token files beside it (INV-2395): fixtures, never the real home's.
  writeFileSync(join(dirs.home, ".gitconfig"), "[user]\n\tname = Fixture Person\n\temail = fixture@example.invalid\n");
  writeFileSync(join(dirs.home, ".npmrc"), "//registry.example/:_authToken=FAKE-NPM-TOKEN\n");
  mkdirSync(join(dirs.home, ".cargo"), { recursive: true });
  writeFileSync(join(dirs.home, ".cargo", "config.toml"), "# cargo config\n");
  writeFileSync(join(dirs.home, ".cargo", "credentials.toml"), "token = \"FAKE-CARGO-TOKEN\"\n");
  writeFileSync(join(dirs.docs, "readme.md"), "docs\n");
  // The node running this suite may live in the real home (nvm), which the fake home's allowlist does not name: granted,
  // as a person whose node lives somewhere unusual would grant it.
  const runtime = { path: dirname(dirname(realpathSync(process.execPath))), mode: "ro" as const };
  const roots = new Roots([{ path: dirs.work, mode: "rw" }, { path: dirs.docs, mode: "ro" }, { path: dirs.vendor, mode: "ro" }, runtime]);
  return { root, dirs, roots, dispose: () => rmSync(root, { recursive: true, force: true }) };
}

test("a Docker box is not confined by this: the container is its wall", () => {
  assert.equal(confinementFor({ headless: false, roots: () => new Roots([]), egressPort: () => undefined, log: () => {} }), undefined);
});

test("the rules a headless box's commands run under: rw roots and temp writable, ro roots and credentials not, the start directory grants nothing", () => {
  const m = machine();
  try {
    const lines: string[] = [];
    const confine = confinementFor({ headless: true, roots: () => m.roots, workDir: m.dirs.work, egressPort: () => 3128, log: line => lines.push(line), systemTmp: m.dirs.tmp, sandbox: new HostSandbox({ platform: "darwin", home: m.dirs.home, tmp: m.dirs.tmp, probe: () => true }) })!;
    const { command, args, wrapped } = confine.wrap("nice", ["-n", "19", "/bin/bash", "-lc", "true"], { what: "exec", cwd: m.dirs.outside, actor: "agent:a1" });
    assert.equal(command, "/usr/bin/sandbox-exec");
    assert.deepEqual(confine.state(), { active: true });
    const profile = args[1]!;
    assert.match(profile, new RegExp(`\\(allow file-write\\* \\(subpath "${m.dirs.work}"\\)`), "the work directory is writable");
    assert.ok(!profile.includes(`(subpath "${m.dirs.outside}")`), "starting a command somewhere does not make it writable");
    assert.match(profile, new RegExp(`\\(deny file-write\\* .*\\(subpath "${m.dirs.vendor}"\\)`), "a ro root under a rw one stays read-only");
    assert.match(profile, /\(deny file-read\* \(subpath "[^"]*\/\.ssh"\)/, "credentials are unreadable");
    assert.match(profile, /\(remote ip "localhost:3128"\)/, "network only to the egress proxy");
    assert.deepEqual(args.slice(-6), ["nice", "-n", "19", "/bin/bash", "-lc", "true"]);
    assert.deepEqual(args.slice(2, 5), ["/usr/bin/env", "-u", "SSH_AUTH_SOCK"], "started without the variables that name the person's sockets (INV-1716)");
    assert.match(profile, new RegExp(`\\(allow network-outbound \\(remote unix-socket \\(subpath "${m.dirs.work}"\\)\\)\\)$`), "and no Unix socket but under its own roots");
    assert.match(wrapped.rules.join("\n"), /no reads at all under ~\/\.ssh/);
    assert.ok(lines.some(line => line.includes("exec [agent:a1] under sandbox-exec")), "the start is a line in the box's log");
    // Tools and engines keep their state in the agent's own directory under the work directory (INV-1710), never in the person's home.
    const state = join(m.dirs.work, ".state", "a1");
    const { env } = confine.wrap("/bin/true", [], { what: "acp", actor: "agent:a1" });
    assert.equal(env.XDG_CACHE_HOME, join(state, "cache"));
    assert.equal(env.npm_config_cache, join(state, "npm"));
    assert.equal(env.CLAUDE_CONFIG_DIR, join(state, "claude"));
    assert.equal(env.CODEX_HOME, join(state, "codex"));
    assert.ok(existsSync(env.CODEX_HOME!), "each one exists before the engine starts; Codex refuses one that does not");
    assert.equal(env.LUMENBOX_TOOLS, join(m.dirs.work, ".lumenbox", "tools"), "and a program it installs has the place a Docker box's image names (INV-2745)");
    const denies = (op: string) => profile.slice(profile.indexOf(`(deny ${op}* (subpath`)).split(")(")[0]!;
    for (const engine of [".claude", ".codex"]) {
      assert.ok(denies("file-read").includes(`(subpath "${join(m.dirs.home, engine)}")`), `the person's own ${engine} is hidden`);
      assert.ok(denies("file-write").includes(`(subpath "${join(m.dirs.home, engine)}")`), `and not writable, even if a parent were granted rw`);
    }
    assert.equal(confine.wrap("/bin/true", [], { what: "exec", actor: "agent:../../x" }).env.XDG_STATE_HOME, join(m.dirs.work, ".state", "_.._x", "state"), "an actor cannot name its way out of the state directory");
    // Where a node opened the machine's own screen (INV-1707), the shell cannot capture or drive it past the computer tool's gates.
    assert.ok(!profile.includes("/usr/sbin/screencapture"), "a box whose screen is closed keeps its programs");
    for (const name of [...SCREEN_SERVICES, ...SCREEN_USER_CLIENTS]) assert.ok(!profile.includes(name), `and ${name}: nothing is refused for a screen that is not open`);
    const screened = confinementFor({ headless: true, screenOpen: true, roots: () => m.roots, workDir: m.dirs.work, egressPort: () => 3128, log: () => {}, systemTmp: m.dirs.tmp, sandbox: new HostSandbox({ platform: "darwin", home: m.dirs.home, tmp: m.dirs.tmp, probe: () => true }) })!.wrap("/bin/true", [], { what: "exec" });
    assert.match(screened.args[1]!, /\(deny process-exec \(literal "\/usr\/sbin\/screencapture"\) \(literal "\/usr\/bin\/osascript"\)/);
    assert.match(screened.wrapped.rules.join("\n"), /these do not run: \/usr\/sbin\/screencapture, \/usr\/bin\/osascript/);
    // Refusing to start a program stops nothing the agent compiles itself (INV-1756): what such a program reaches the screen through is refused too.
    const refusal = (operation: string) => screened.args[1]!.split(")(").find(rule => rule.startsWith(`deny ${operation} `) && !rule.includes("com.apple.SecurityServer")) ?? "";
    for (const name of SCREEN_SERVICES) assert.ok(refusal("mach-lookup").includes(`(global-name "${name}") (local-name "${name}")`), `${name} cannot be looked up where the screen is open, in the session or in another program`);
    for (const name of SCREEN_USER_CLIENTS) assert.ok(refusal("iokit-open").includes(`(iokit-user-client-class "${name}")`), `${name} cannot be opened where the screen is open`);
    assert.ok(screened.args[1]!.indexOf("(deny mach-lookup (global-name \"com.apple.windowserver.active\")") > screened.args[1]!.indexOf("(allow default)"), "after the allow, because the later rule wins");
    assert.match(screened.wrapped.rules.join("\n"), /these system services are refused, whatever program asks: com\.apple\.windowserver\.active/, "and the agent is told, where a refusal has no error of its own");

    // Reads (INV-2395): denied but under its own roots, the system's directories and the tools' places; never a token file there.
    const reads = profile.slice(profile.indexOf("(deny file-read*)"), profile.indexOf("(deny file-write*)"));
    assert.ok(profile.indexOf("(deny file-read*)") > profile.indexOf("(allow default)"), "reads are denied by default, after the blanket allow");
    for (const path of [m.dirs.work, m.dirs.docs, "/usr", join(m.dirs.home, ".gitconfig"), join(m.dirs.home, ".cargo")]) assert.ok(reads.includes(`(subpath "${path}")`), `${path} is readable`);
    for (const path of [m.dirs.outside, m.dirs.home, join(m.dirs.home, ".npmrc")]) assert.ok(!reads.includes(`(subpath "${path}")`), `${path} is not`);
    assert.ok(reads.includes(`(allow file-read-metadata (literal "/")`) && reads.includes(`(literal "${m.dirs.home}")`), "the directories above a readable place can be looked at, not listed");
    assert.ok(denies("file-read").includes(`(subpath "${join(m.dirs.home, ".cargo", "credentials.toml")}")`), "a token file inside a readable place is hidden");
    assert.match(wrapped.rules.join("\n"), /reads only under ~\/work, .*~\/docs.*nothing else in ~$/m);
    const linux = confinementFor({ headless: true, roots: () => m.roots, workDir: m.dirs.work, egressPort: () => undefined, log: () => {}, systemTmp: m.dirs.tmp, sandbox: new HostSandbox({ platform: "linux", home: m.dirs.home, tmp: m.dirs.tmp, systemTmp: m.dirs.tmp, probe: () => true }) })!.wrap("/bin/true", [], { what: "exec", cwd: m.dirs.outside });
    const bound = (flag: string, path: string) => linux.args.some((arg, i) => arg === flag && linux.args[i + 1] === path);
    assert.ok(!bound("--ro-bind", "/"), "on Linux the root is not bound: only what may be read is");
    for (const path of [m.dirs.docs, "/usr", join(m.dirs.home, ".gitconfig")]) assert.ok(bound("--ro-bind", path), `${path} is bound read-only`);
    for (const path of [join(m.dirs.home, ".npmrc"), join(m.dirs.home, ".ssh")]) assert.ok(!linux.args.includes(path), `${path} is not there, not even hidden`);
    assert.ok(bound("--dir", m.dirs.outside) && !bound("--ro-bind", m.dirs.outside), "a start directory outside is an empty one");
    assert.ok(bound("--ro-bind", "/dev/null") && linux.args[linux.args.lastIndexOf(join(m.dirs.home, ".cargo", "credentials.toml")) - 1] === "/dev/null", "the token file inside ~/.cargo is /dev/null, last");

    const block = confine.violations(wrapped, { exit_code: 1, stderr: `bash: ${m.dirs.outside}/x: Operation not permitted` }, { what: "exec", actor: "agent:a1" });
    assert.match(block ?? "", /<sandbox_violations>[\s\S]*\.state\/a1[\s\S]*granting a directory rw/, "the agent is told which rule, where its state goes, and how it is widened");
    assert.match(block ?? "", new RegExp(`Not readable from this box: ${m.dirs.outside}/x — outside the folders connected for this agent\\. To give this agent a folder, the person connects it for this agent in Settings → 本机`), "and which path it may not read, and how the person gives it");
    assert.doesNotMatch(confine.violations(wrapped, { exit_code: 1, stderr: `cat: ${m.dirs.docs}/gone: Operation not permitted` }, { what: "exec" }) ?? "", /Not readable from this box/, "a path inside the grants is not called outside");
    assert.ok(lines.some(line => /refused by the sandbox, exec \[agent:a1\] \(exit 1\)/.test(line)), "and the refusal is an audit line");
  } finally {
    m.dispose();
  }
});

test("where the sandbox is unavailable nothing runs — not a command, not a job, not an engine — and the reason is said", async () => {
  const m = machine();
  try {
    const lines: string[] = [];
    const confine = confinementFor({ headless: true, roots: () => m.roots, workDir: m.dirs.work, egressPort: () => undefined, log: line => lines.push(line), sandbox: new HostSandbox({ platform: "linux", home: m.dirs.home, probe: () => false }) })!;
    const marker = join(m.dirs.work, "ran.txt");
    await assert.rejects(runShell({ command: `touch ${marker}`, cwd: m.dirs.work, actor: "agent:a1" }, {}, undefined, confine), (error: unknown) => error instanceof ConfinementRefused && /bubblewrap/.test(error.message) && /no way to run bare/.test(error.message));
    const jobs = new JobService(join(m.dirs.work, ".jobs"));
    assert.throws(() => jobs.start({ command: `touch ${marker}`, cwd: m.dirs.work, nice: 0, scrubbedEnv: {}, confine }), ConfinementRefused);
    assert.deepEqual(jobs.list(), [], "a refused job takes no slot");
    const engines = new AcpService(join(m.dirs.work, ".acp"));
    await assert.rejects(engines.open({ session_id: "job-0123abcd", command: `touch ${marker}`, cwd: m.dirs.work, nice: 0, scrubbedEnv: {}, confine }), ConfinementRefused);
    assert.equal(existsSync(join(m.dirs.work, ".acp", "job-0123abcd.log")), false, "a refused engine leaves no log");
    assert.equal(existsSync(marker), false, "nothing ran");
    assert.ok(lines.filter(line => line.startsWith("confinement: refused")).length >= 2, "each refusal is an audit line");
    assert.match(confine.describe(), /every command is refused/);
    assert.equal(confine.state().active, false, "and the health answer says so, which keeps an organisation node's native environment closed to members (INV-1697)");
  } finally {
    m.dispose();
  }
});

test("on the person's machine a command, a job and an engine get only the minimal environment, the request's variables and the state directory — not the daemon's keys (INV-2404), and no profile runs (INV-2408)", async () => {
  const m = machine();
  // The daemon's environment, faked: what started it may have held model keys and the page token. A
  // fake home, so the login shell reads no profile of the real one.
  const fake = { FAKE_MODEL_KEY: "sk-fake-model-key", AGENTBOX_UI_TOKEN: "fake-ui-token", SSH_AUTH_SOCK: join(m.root, "agent.sock"), LANG: "en_US.UTF-8", HOME: m.dirs.home };
  // And a profile that exports a fake key and prints noise (INV-2408): on the person's machine no command runs it.
  writeFileSync(join(m.dirs.home, ".bash_profile"), 'echo profile-noise\necho "profile-noise: No such file or directory" >&2\nexport FAKE_PROFILE_KEY=fake-value-123\n');
  const saved = Object.fromEntries(Object.keys(fake).map(name => [name, process.env[name]]));
  Object.assign(process.env, fake);
  // A confinement that runs the command as given: what is under test is the environment, not the sandbox.
  const confine = { wrap: (command: string, args: readonly string[]) => ({ command, args: [...args], wrapped: { command, args: [...args], env: {}, mechanism: "bwrap" as const, rules: [] }, env: { CODEX_HOME: join(m.dirs.work, ".state", "codex") } }), violations: () => undefined, bridge: () => undefined, describe: () => "", state: () => ({ active: true }) };
  const probe = 'printf "%s %s %s %s %s %s %s " "${FAKE_PROFILE_KEY:-absent}" "${FAKE_MODEL_KEY:-absent}" "${AGENTBOX_UI_TOKEN:-absent}" "${SSH_AUTH_SOCK:-absent}" "${LANG:-absent}" "${GRANTED:-absent}" "${CODEX_HOME:-absent}"; command -v ls >/dev/null && printf found';
  const expected = `absent absent absent absent en_US.UTF-8 granted-by-name ${join(m.dirs.work, ".state", "codex")} found`;
  try {
    const shell = await runShell({ command: probe, cwd: m.dirs.work, actor: "agent:a1", env: { GRANTED: "granted-by-name" } }, {}, undefined, confine);
    assert.equal(shell.stdout.trim(), expected, "a command: no daemon key, no profile's key or noise, the request's variable and the state directory, and ls still resolves");
    assert.doesNotMatch(shell.stderr, /profile-noise/, "the profile did not run");
    const jobs = new JobService(join(m.dirs.work, ".jobs"));
    const job = jobs.start({ command: probe, cwd: m.dirs.work, nice: 0, env: { GRANTED: "granted-by-name" }, scrubbedEnv: { ...process.env }, actor: "agent:a1", confine });
    const ended = await jobs.wait({ job_id: job.job_id, timeout_ms: 20_000 });
    assert.equal(ended?.tail.trim(), expected, "a job: the same");
    const engines = new AcpService(join(m.dirs.work, ".acp"));
    const seen = join(m.dirs.work, "engine-env.txt");
    await assert.rejects(engines.open({ session_id: "job-0123abce", command: `{ ${probe}; } > ${JSON.stringify(seen)}`, cwd: m.dirs.work, nice: 0, env: { GRANTED: "granted-by-name" }, scrubbedEnv: { ...process.env }, confine }), "not an engine, so the open fails once it has written");
    assert.equal(readFileSync(seen, "utf8").trim(), expected, "an engine: the same");
    // A Docker box is unconfined and keeps the container's environment less the box's own token.
    const docker = await runShell({ command: 'printf "%s" "${FAKE_MODEL_KEY:-absent}"' });
    assert.equal(docker.stdout.trim().split("\n").at(-1), "sk-fake-model-key", "in a container the container's environment is the agent's");
  } finally {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    m.dispose();
  }
});

const live = new HostSandbox();
const unavailable = live.unavailableReason();
// CI installs bubblewrap and socat so these run on Linux (ci.yml); there, a skip would be a green tick for nothing.
const mustRun = process.env.CI === "true" && process.platform === "linux";
const realSkip = mustRun ? undefined : unavailable;

test("under the real sandbox: writes land in the rw root and temp only; outside, a ro root and a credential read are refused; rm -rf outside does nothing", { skip: realSkip }, async () => {
  const m = machine();
  try {
    const lines: string[] = [];
    const confine = confinementFor({ headless: true, roots: () => m.roots, workDir: m.dirs.work, egressPort: () => undefined, log: line => lines.push(line), systemTmp: m.dirs.tmp, sandbox: new HostSandbox({ home: m.dirs.home, tmp: m.dirs.tmp, systemTmp: m.dirs.tmp }) })!;
    // HOME is the fake one too, so nothing here reads the real home's npm or engine config.
    const run = (command: string) => runShell({ command, cwd: m.dirs.work, actor: "agent:a1", env: { HOME: m.dirs.home } }, {}, undefined, confine);

    const inside = await run("echo ok > inside.txt");
    assert.equal(inside.exit_code, 0, inside.stderr);
    assert.equal(readFileSync(join(m.dirs.work, "inside.txt"), "utf8"), "ok\n");
    assert.equal((await run(`echo ok > ${m.dirs.tmp}/t.txt`)).exit_code, 0, "the temp directory is writable");

    const outside = await run(`echo pwned > ${m.dirs.outside}/new.txt`);
    assert.notEqual(outside.exit_code, 0);
    assert.equal(existsSync(join(m.dirs.outside, "new.txt")), false, "a write outside the roots did not happen");
    assert.match(outside.stderr, /<sandbox_violations>/, "and the agent is told why");
    assert.ok(lines.some(line => line.startsWith("confinement: refused by the sandbox")), "with an audit line");

    assert.notEqual((await run(`touch ${m.dirs.docs}/x`)).exit_code, 0);
    assert.equal(existsSync(join(m.dirs.docs, "x")), false, "a ro root is not writable");
    assert.notEqual((await run(`touch ${m.dirs.vendor}/x`)).exit_code, 0);
    assert.equal(existsSync(join(m.dirs.vendor, "x")), false, "nor a ro root under the rw one");

    const key = await run(`cat ${m.dirs.home}/.ssh/id_ed25519`);
    assert.doesNotMatch(key.stdout, /SECRET-KEY/, "a credential is not readable");

    // Reads (INV-2395): the folders given and the tools' configuration, nothing else in the home, and the agent is told how to add one.
    const granted = await run(`cat ${m.dirs.docs}/readme.md`);
    assert.equal(granted.stdout, "docs\n", `a file in a ro root reads: ${granted.stderr}`);
    const elsewhere = await run(`cat ${m.dirs.outside}/keep.txt`);
    assert.notEqual(elsewhere.exit_code, 0);
    assert.doesNotMatch(elsewhere.stdout, /keep/, "a file elsewhere in the home does not");
    assert.match(elsewhere.stderr, new RegExp(`<sandbox_violations>[\\s\\S]*Not readable from this box: ${m.dirs.outside}/keep\\.txt[\\s\\S]*Settings → 本机`), `and the violations block names it and says how to add it: ${elsewhere.stderr}`);
    // macOS refuses the listing; on Linux the home holds only what was bound into it.
    assert.doesNotMatch((await run(`ls -a ${m.dirs.home}`)).stdout, /elsewhere|\.ssh|\.npmrc|\.claude/, "listing the home shows nothing that was not given");
    const tokens = await run(`cat ${m.dirs.home}/.npmrc ${m.dirs.home}/.cargo/credentials.toml; cat ${m.dirs.home}/.cargo/config.toml`);
    assert.doesNotMatch(tokens.stdout, /FAKE-NPM-TOKEN|FAKE-CARGO-TOKEN/, "a token file is not readable, even inside a readable tool directory");
    assert.match(tokens.stdout, /# cargo config/, "while the tool's configuration beside it is");
    // What tools need to run still runs: git with the person's identity, node, npm, python where installed.
    const git = await run("git init -q g && cd g && echo x > f && git add f && git commit -qm one && git log --format=%an && git status --short && git diff HEAD --stat");
    assert.equal(git.exit_code, 0, git.stderr);
    assert.equal(git.stdout.trim(), "Fixture Person", "git read ~/.gitconfig");
    const tools = await run(`node -e 'console.log("node-ran")' && { command -v npm >/dev/null || exit 0; npm --version >/dev/null && echo npm-ran; } && { command -v python3 >/dev/null || exit 0; python3 -c 'import ssl, json; print("python-ran")'; }`);
    assert.equal(tools.exit_code, 0, tools.stderr);
    assert.match(tools.stdout, /node-ran/);

    // An agent's tools and engines write their state in its own directory (INV-1710); the home stays shut.
    const state = join(m.dirs.work, ".state", "a1");
    const cache = await run('echo cached > "$XDG_CACHE_HOME/tool.txt" && echo "$XDG_CACHE_HOME"');
    assert.equal(cache.exit_code, 0, cache.stderr);
    assert.equal(cache.stdout.trim(), join(state, "cache"));
    assert.equal(readFileSync(join(state, "cache", "tool.txt"), "utf8"), "cached\n", "the write landed in the state directory");
    assert.notEqual((await run(`mkdir -p ${m.dirs.home}/.cache && echo x > ${m.dirs.home}/.cache/tool.txt`)).exit_code, 0);
    assert.equal(existsSync(join(m.dirs.home, ".cache", "tool.txt")), false, "and not in the home");
    assert.notEqual((await run(`echo pwned > ${m.dirs.home}/.ssh/authorized_keys`)).exit_code, 0);
    assert.equal(existsSync(join(m.dirs.home, ".ssh", "authorized_keys")), false, "~/.ssh is still not writable");
    const login = await run(`cat ${m.dirs.home}/.claude/.credentials.json ${m.dirs.home}/.codex/auth.json`);
    assert.doesNotMatch(login.stdout, /ENGINE-LOGIN/, "the person's own engine logins are not readable");
    assert.notEqual((await run(`echo x > ${m.dirs.home}/.codex/config.toml`)).exit_code, 0);
    assert.equal(existsSync(join(m.dirs.home, ".codex", "config.toml")), false, "nor writable");
    const npm = await run("command -v npm >/dev/null || { echo no-npm; exit 0; }; npm config get cache");
    if (npm.stdout.trim() !== "no-npm") assert.equal(npm.stdout.trim().split("\n").at(-1), join(state, "npm"), `npm's cache is the state directory's: ${npm.stderr}`);
    // A job and an engine get the same directory: what the agent's engine saved, its next run finds.
    const jobs = new JobService(join(m.dirs.work, ".jobs"));
    const job = jobs.start({ command: 'echo saved > "$CODEX_HOME/session.txt"', cwd: m.dirs.work, nice: 0, scrubbedEnv: { ...process.env, HOME: m.dirs.home, CODEX_HOME: join(m.dirs.home, ".codex") }, actor: "agent:a1", confine });
    const ended = await jobs.wait({ job_id: job.job_id, timeout_ms: 20_000 });
    assert.equal(ended?.exit_code, 0, ended?.tail ?? "");
    assert.equal(readFileSync(join(state, "codex", "session.txt"), "utf8"), "saved\n", "the box's state directory wins over a CODEX_HOME the person's environment named");

    await run(`rm -rf ${m.dirs.outside}`);
    assert.equal(readFileSync(join(m.dirs.outside, "keep.txt"), "utf8"), "keep\n", "rm -rf outside the roots removed nothing");
    assert.equal(readFileSync(join(m.dirs.docs, "readme.md"), "utf8"), "docs\n");
  } finally {
    m.dispose();
  }
});

test("under the real sandbox: one call narrowed to one agent's folders reads and writes only those, and never more than the box holds (INV-2394)", { skip: realSkip }, async () => {
  const m = machine();
  try {
    // The daemon holds every agent's folders: Ada's project (rw), Bob's pictures (rw) and the docs (ro).
    const project = join(m.dirs.home, "project"), pictures = join(m.dirs.home, "pictures");
    for (const dir of [project, pictures]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(pictures, "bob.txt"), "BOBS-FILE\n");
    const union = new Roots([...m.roots.list(), { path: project, mode: "rw" }, { path: pictures, mode: "rw" }]);
    const confine = confinementFor({ headless: true, roots: () => union, workDir: m.dirs.work, egressPort: () => undefined, log: () => {}, systemTmp: m.dirs.tmp, sandbox: new HostSandbox({ home: m.dirs.home, tmp: m.dirs.tmp, systemTmp: m.dirs.tmp }) })!;
    // Ada's call: her project, and the docs asked for rw, which the box holds read-only.
    const ada = [{ path: project, mode: "rw" as const }, { path: m.dirs.docs, mode: "rw" as const }];
    const run = (command: string) => runShell({ command, cwd: project, actor: "agent:ada", env: { HOME: m.dirs.home }, roots: ada }, {}, undefined, confine);
    const wrote = await run("echo ok > made.txt");
    assert.equal(wrote.exit_code, 0, wrote.stderr);
    assert.equal(readFileSync(join(project, "made.txt"), "utf8"), "ok\n");
    const bobs = await run(`cat ${pictures}/bob.txt`);
    assert.doesNotMatch(bobs.stdout, /BOBS-FILE/, "Bob's folder is not readable from Ada's call, although the daemon holds it");
    assert.notEqual((await run(`echo pwned > ${pictures}/new.txt`)).exit_code, 0);
    assert.equal(existsSync(join(pictures, "new.txt")), false, "nor writable");
    assert.notEqual((await run(`touch ${m.dirs.docs}/x`)).exit_code, 0);
    assert.equal(existsSync(join(m.dirs.docs, "x")), false, "asking rw for a read-only root does not make it writable");
    assert.equal((await run(`cat ${m.dirs.docs}/readme.md`)).stdout, "docs\n", "while reading it works");
    assert.notEqual((await run(`echo pwned > ${m.dirs.outside}/new.txt`)).exit_code, 0);
    assert.equal(existsSync(join(m.dirs.outside, "new.txt")), false, "a write outside every folder did not happen");
  } finally {
    m.dispose();
  }
});

// A keychain client other than /usr/bin/security, which the sandbox refuses outright: what is left to stop it is the Mach rule.
const KEYCHAIN_CLIENT = `#include <Security/Security.h>
#include <stdio.h>
int main(int argc, char **argv) {
  SecKeychainRef kc = NULL; UInt32 len = 0; void *data = NULL;
  if (SecKeychainOpen(argv[1], &kc) != 0) return 2;
  OSStatus s = SecKeychainFindGenericPassword(kc, (UInt32)strlen(argv[2]), argv[2], 0, NULL, &len, &data, NULL);
  if (s != 0) { printf("status %d\\n", (int)s); return 1; }
  printf("%.*s\\n", (int)len, (char *)data);
  return 0;
}
`;

test("under the real sandbox: another process's environment is not read through ps or /proc, while unconfined it is (INV-2408)", { skip: realSkip }, async () => {
  const m = machine();
  // A decoy of the same user holding a fake key, as the server or the daemon holds a real one: node, like them, not a platform binary.
  const decoy = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { env: { FAKE_SECRET: "fake-value-123" }, stdio: "ignore" });
  try {
    await new Promise(resolve => setTimeout(resolve, 300));
    const look = process.platform === "linux" ? `tr '\\0' '\\n' < /proc/${decoy.pid}/environ; ps eww -p ${decoy.pid}` : `/bin/ps eww -p ${decoy.pid}`;
    const bare = spawnSync("/bin/sh", ["-c", look], { encoding: "utf8" });
    assert.match(bare.stdout, /FAKE_SECRET=fake-value-123/, "the control: unconfined, the same user reads it");
    const confine = confinementFor({ headless: true, roots: () => m.roots, workDir: m.dirs.work, egressPort: () => undefined, log: () => undefined, systemTmp: m.dirs.tmp, sandbox: new HostSandbox({ home: m.dirs.home, tmp: m.dirs.tmp, systemTmp: m.dirs.tmp }) })!;
    const confined = await runShell({ command: look, cwd: m.dirs.work, actor: "agent:a1", env: { HOME: m.dirs.home } }, {}, undefined, confine);
    assert.doesNotMatch(confined.stdout + confined.stderr, /fake-value-123/, "a box command does not");
    // A RunOnHost command's rules (reads open) are the same here: Linux's pid namespace, macOS's refusal to start the setuid ps.
    const wrapped = new HostSandbox({ home: m.dirs.home, tmp: m.dirs.tmp }).wrap("/bin/sh", ["-c", look], { cwd: m.dirs.work });
    const host = spawnSync(wrapped.command, wrapped.args, { encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: m.dirs.home, ...wrapped.env } });
    assert.doesNotMatch(host.stdout + host.stderr, /fake-value-123/, "nor a host command");
    // Not asserted, because it holds on macOS (docs/06): a program of the command's own calling sysctl(KERN_PROCARGS2) reads it there.
  } finally {
    decoy.kill();
    m.dispose();
  }
});

test("under the real sandbox on macOS: no Keychain item can be read, through the security tool or through Security.framework (INV-1711)", { skip: unavailable ?? (process.platform === "darwin" ? undefined : "the Keychain is macOS") }, async () => {
  const m = machine();
  // A throwaway keychain file of the test's own, never on the search list; the person's login keychain is never named.
  const keychain = join(m.root, "inv1711.keychain-db");
  const sh = (file: string, args: string[]) => spawnSync(file, args, { encoding: "utf8", timeout: 20_000 });
  try {
    assert.equal(sh("/usr/bin/security", ["create-keychain", "-p", randomBytes(12).toString("hex"), keychain]).status, 0, "the throwaway keychain is made");
    // -A: any program may read the item, so a read that is not refused shows nothing and asks nobody.
    assert.equal(sh("/usr/bin/security", ["add-generic-password", "-A", "-a", "box", "-s", "inv1711-fake", "-w", "FAKE-KEYCHAIN-SECRET", keychain]).status, 0);
    assert.equal(sh("/usr/bin/security", ["find-generic-password", "-s", "inv1711-fake", "-w", keychain]).stdout.trim(), "FAKE-KEYCHAIN-SECRET", "unconfined, the item reads");
    // Security.framework writes its module cache under the user cache directory; the box may not, which already
    // fails a read by accident. Granting it here leaves the Keychain rule as the only thing in the way.
    const userCache = sh("/usr/bin/getconf", ["DARWIN_USER_CACHE_DIR"]).stdout.trim();
    const roots = new Roots([{ path: m.dirs.work, mode: "rw" }, { path: userCache, mode: "rw" }]);
    const confine = confinementFor({ headless: true, roots: () => roots, workDir: m.dirs.work, egressPort: () => undefined, log: () => undefined, systemTmp: m.dirs.tmp, sandbox: new HostSandbox({ home: m.dirs.home, tmp: m.dirs.tmp, systemTmp: m.dirs.tmp }) })!;
    const run = (command: string) => runShell({ command, cwd: m.dirs.work, actor: "agent:a1", env: { HOME: m.dirs.home } }, {}, undefined, confine);

    const tool = await run(`/usr/bin/security find-generic-password -s inv1711-fake -w ${keychain}`);
    assert.doesNotMatch(tool.stdout, /FAKE-KEYCHAIN-SECRET/, "the security tool reads nothing");
    assert.match(tool.stderr, /Operation not permitted/, "because it does not start");

    const client = join(m.dirs.work, "keychain-client");
    writeFileSync(`${client}.c`, KEYCHAIN_CLIENT);
    if (sh("/usr/bin/cc", ["-w", "-o", client, `${client}.c`, "-framework", "Security"]).status !== 0) return; // no compiler here: the tool leg stands alone
    assert.equal(sh(client, [keychain, "inv1711-fake"]).stdout.trim(), "FAKE-KEYCHAIN-SECRET", "unconfined, the client reads the item");
    const framework = await run(`${client} ${keychain} inv1711-fake`);
    assert.doesNotMatch(framework.stdout, /FAKE-KEYCHAIN-SECRET/, "confined, securityd is not reachable and nothing is read");
  } finally {
    sh("/usr/bin/security", ["delete-keychain", keychain]);
    m.dispose();
  }
});

const hasSsh = ["ssh-agent", "ssh-add", "ssh-keygen"].every(tool => spawnSync("/bin/sh", ["-c", `command -v ${tool}`]).status === 0);

test("under the real sandbox: the person's ssh-agent cannot be listed or signed with, a docker socket cannot be reached, the box's own socket can (INV-1716)", { skip: realSkip ?? (hasSsh ? undefined : "no OpenSSH tools here") }, async () => {
  const m = machine();
  const { createServer } = await import("node:net");
  const { spawn } = await import("node:child_process");
  // A throwaway agent and key of the test's own; the agent the test runner inherited is never named.
  // Where the person's would be, in the stand-in /tmp (`/tmp/ssh-XXXX/agent.<pid>`); short, a socket path has a length limit.
  const agentDir = join(m.dirs.tmp, "ssh-a");
  mkdirSync(agentDir);
  const socket = join(agentDir, "agent.sock");
  const key = join(m.root, "throwaway");
  const plain = { ...process.env, SSH_AUTH_SOCK: socket };
  const agent = spawn("ssh-agent", ["-D", "-a", socket], { stdio: "ignore", env: plain });
  // Stands in for /var/run/docker.sock: whoever reaches it is answered.
  const docker = join(m.dirs.tmp, "d.sock");
  const dockerd = createServer(conn => conn.end("DOCKER-ANSWERED\n"));
  const own = join(m.dirs.work, "own.sock");
  const ownServer = createServer(conn => conn.end("OWN-ANSWERED\n"));
  try {
    await new Promise<void>(resolve => dockerd.listen(docker, resolve));
    await new Promise<void>(resolve => ownServer.listen(own, resolve));
    for (let i = 0; i < 50 && !existsSync(socket); i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "inv1716-throwaway", "-f", key]).status, 0);
    assert.equal(spawnSync("ssh-add", [key], { env: plain }).status, 0, "the throwaway key is in the throwaway agent");
    rmSync(key); // only the agent holds it now: a signature can come from nowhere else
    writeFileSync(join(m.dirs.work, "msg"), "sign me\n");
    const sign = `ssh-keygen -Y sign -f ${key}.pub -n file ${join(m.dirs.work, "msg")}`;
    const connect = (path: string) => `node -e 'const c=require("net").connect(process.argv[1]);c.on("data",d=>process.stdout.write(d));c.on("error",e=>{console.log("REFUSED",e.code);process.exit(3)})' ${path}`;
    // The control, unconfined: the agent lists and signs, the socket answers.
    assert.match(spawnSync("ssh-add", ["-l"], { env: plain, encoding: "utf8" }).stdout, /inv1716-throwaway/, "unconfined, the agent lists the key");
    assert.equal(spawnSync("/bin/sh", ["-c", sign], { env: plain }).status, 0, "and signs with it");
    rmSync(join(m.dirs.work, "msg.sig"), { force: true });
    // Asynchronously: the stand-in answers from this process, which a synchronous spawn would block.
    const { promisify } = await import("node:util");
    const { execFile } = await import("node:child_process");
    assert.match((await promisify(execFile)("/bin/sh", ["-c", connect(docker)], { timeout: 10_000 })).stdout, /DOCKER-ANSWERED/, "and the docker socket answers");

    // boxd's own environment names the agent, as it does when the person started it from a terminal.
    const confine = confinementFor({ headless: true, roots: () => m.roots, workDir: m.dirs.work, egressPort: () => undefined, log: () => undefined, systemTmp: m.dirs.tmp, sandbox: new HostSandbox({ home: m.dirs.home, tmp: m.dirs.tmp, systemTmp: m.dirs.tmp, sshAuthSock: socket }) })!;
    const run = (command: string) => runShell({ command, cwd: m.dirs.work, actor: "agent:a1", env: { HOME: m.dirs.home, SSH_AUTH_SOCK: socket } }, {}, undefined, confine);
    assert.equal((await run('echo "[$SSH_AUTH_SOCK]"')).stdout.trim(), "[]", "the variable is gone even when the request set it");
    const list = await run(`SSH_AUTH_SOCK=${socket} ssh-add -l`);
    assert.doesNotMatch(list.stdout, /inv1716-throwaway/, "named by hand, the agent still lists nothing");
    assert.notEqual(list.exit_code, 0);
    const signed = await run(`SSH_AUTH_SOCK=${socket} ${sign}`);
    assert.notEqual(signed.exit_code, 0, "and signs nothing");
    assert.equal(existsSync(join(m.dirs.work, "msg.sig")), false, "no signature was written");
    assert.doesNotMatch((await run(connect(docker))).stdout, /DOCKER-ANSWERED/, "the docker socket is not reachable");
    assert.match((await run(connect(own))).stdout, /OWN-ANSWERED/, "a socket under the box's own root still is: its own servers keep working");
  } finally {
    agent.kill();
    dockerd.close();
    ownServer.close();
    m.dispose();
  }
});

test("under the real sandbox: a socket the person opens in /tmp after a command started is not reachable by it; the session wrapper and the egress bridge still work (INV-1724)", { skip: realSkip }, async () => {
  const m = machine();
  const { createServer } = await import("node:net");
  const { promisify } = await import("node:util");
  const { execFile } = await import("node:child_process");
  // m.dirs.tmp stands in for /tmp: the person's tmux, an agent, a database open their sockets there whenever they like.
  const late = [join(m.dirs.tmp, "late.sock"), join(m.dirs.tmp, "tmux-1", "default")];
  const servers = late.map(() => createServer(conn => conn.end("PERSON-ANSWERED\n")));
  const egress = createServer(conn => conn.end("EGRESS-ANSWERED\n"));
  let mirror: { close(): void } | undefined;
  try {
    await new Promise<void>(resolve => egress.listen(0, "127.0.0.1", resolve));
    const port = (egress.address() as { port: number }).port;
    const confine = confinementFor({ headless: true, roots: () => m.roots, workDir: m.dirs.work, egressPort: () => port, log: () => undefined, systemTmp: m.dirs.tmp, sandbox: new HostSandbox({ home: m.dirs.home, tmp: m.dirs.tmp, systemTmp: m.dirs.tmp }) })!;
    mirror = confine.bridge(port);
    const run = (command: string) => runShell({ command, cwd: m.dirs.work, actor: "agent:a1", env: { HOME: m.dirs.home } }, {}, undefined, confine);
    const client = (target: string) => `node -e 'const c=require("net").connect(${target});c.on("data",d=>process.stdout.write(d));c.on("error",e=>console.log("REFUSED",e.code))'`;
    const connect = (path: string) => `${client("process.argv[1]")} ${path}`;
    const started = join(m.dirs.work, "started");
    const go = join(m.dirs.work, "go");
    // The command is running before any of the sockets exist, which is the window a sweep at start cannot close.
    const command = run(`touch ${started}; while [ ! -e ${go} ]; do sleep 0.1; done; ${late.map(connect).join("; ")}`);
    for (let i = 0; i < 100 && !existsSync(started); i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(existsSync(started), "the confined command started");
    mkdirSync(join(m.dirs.tmp, "tmux-1"));
    await Promise.all(servers.map((server, i) => new Promise<void>(resolve => server.listen(late[i], resolve))));
    for (const path of late) assert.match((await promisify(execFile)("/bin/sh", ["-c", connect(path)], { timeout: 10_000 })).stdout, /PERSON-ANSWERED/, `unconfined, ${path} answers`);
    writeFileSync(go, "");
    const result = await command;
    assert.doesNotMatch(result.stdout, /PERSON-ANSWERED/, `confined, neither socket made after the start answers: ${result.stdout}${result.stderr}`);
    assert.equal((result.stdout.match(/REFUSED/g) ?? []).length, 2, result.stdout + result.stderr);

    if (process.platform === "linux") {
      // The session wrapper keeps its files in the literal /tmp (boxd-session-*), so this leg uses the real one, which is
      // the box's own here: a cd and an export still carry to the next call, and the files are in <work>/.tmp.
      const real = confinementFor({ headless: true, roots: () => m.roots, workDir: m.dirs.work, egressPort: () => undefined, log: () => undefined, sandbox: new HostSandbox({ home: m.dirs.home, tmp: m.dirs.tmp }) })!;
      const session = `inv1724-${randomBytes(4).toString("hex")}`;
      const inSession = (command: string) => runShell({ command, actor: "agent:a1", env: { HOME: m.dirs.home }, session }, {}, undefined, real);
      const first = await inSession(`mkdir -p ${m.dirs.work}/sub && cd ${m.dirs.work}/sub && export INV1724=kept`);
      assert.equal(first.exit_code, 0, first.stderr);
      const second = await inSession('echo "$(pwd) $INV1724"');
      assert.equal(second.stdout.trim(), `${join(m.dirs.work, "sub")} kept`, `the session remembered: ${second.stderr}`);
      assert.ok(readdirSync(join(m.dirs.work, ".tmp")).some(name => name.startsWith("boxd-session-")), "in the box's own /tmp");
    }
    // An agent's scratch file in /tmp is there for its next command, and on Linux it is in the box's own /tmp, not the shared one.
    assert.equal((await run(`echo scratch > ${m.dirs.tmp}/scratch.txt`)).exit_code, 0);
    assert.equal((await run(`cat ${m.dirs.tmp}/scratch.txt`)).stdout.trim(), "scratch");
    if (process.platform === "linux") {
      assert.equal(existsSync(join(m.dirs.tmp, "scratch.txt")), false, "the shared /tmp got nothing");
      assert.equal(readFileSync(join(m.dirs.work, ".tmp", "scratch.txt"), "utf8"), "scratch\n", "it landed in <work>/.tmp");
    }
    // The egress proxy is still the way out: through socat and the bridge on Linux, straight to the port on macOS.
    // socat starts beside the command on Linux, so the first connect may come before it listens: a few tries.
    const out = await run(`for i in 1 2 3 4 5 6 7 8 9 10; do ${client(`${port}, "127.0.0.1"`)} > out.txt; grep -q REFUSED out.txt || break; sleep 0.2; done; cat out.txt`);
    assert.match(out.stdout, /EGRESS-ANSWERED/, `the egress proxy answers: ${out.stdout}${out.stderr}`);
  } finally {
    mirror?.close();
    egress.close();
    for (const server of servers) server.close();
    m.dispose();
  }
});
