/**
 * The shell on the person's own machine, inside the operating system's "no" (INV-1700).
 *
 * A Docker box is a wall: its whole filesystem is the agent's, and nothing the agent runs can
 * reach the machine it is on. The native-environment box (INV-438, `agentbox host up`) has no
 * wall — boxd runs as the person, and before this a `bash` call could write anywhere the person
 * can, while only the file routes checked the granted directories (headless.ts). So every
 * process this daemon starts for an agent on a headless box — a foreground command, a background
 * job, a delegated engine — is started under the same OS sandbox `RunOnHost` uses
 * (src/host/host-sandbox.ts; one concept, one home):
 *
 *   - **writes** only under the repositories granted rw, the work directory and the temp
 *     directories; a repository granted ro is read-only even when it sits under a rw one, and
 *     the credential and hook places are never writable;
 *   - **reads** only under the granted repositories, the work and temp directories, the system's
 *     directories and the places tools need to run (`confineReads`, INV-2395); the credential places
 *     (`~/.ssh`, `~/.aws`, `~/.agentbox*`…) and token files refused even there, because an agent living
 *     here is not asked before each command the way `RunOnHost` is. A refused read says which path and
 *     how the person connects a folder (`refusedReads`);
 *   - **network** only to the box's egress proxy when a relay is configured, and none otherwise;
 *     no Unix socket but the box's own, so not the person's ssh-agent, docker or tmux (INV-1716);
 *   - on Linux, a private **tmp directory**, `<work>/.tmp` (INV-1724): bubblewrap cannot refuse a connect(),
 *     so the shared /tmp, where the person's tmux and agents open sockets at any time, is not bound in.
 *     It persists between commands, so the session wrapper's files and an agent's scratch files do.
 *
 * The tools and engines an agent runs keep state under `$HOME` (`~/.npm`, `~/.cache`, `~/.claude`,
 * `~/.codex`), which the rules above refuse. Opening the home would hand the box the person's own
 * engine logins, so instead each agent gets a state directory of its own under the work directory
 * (`<work>/.state/<agent>`, INV-1710), and every confined start points the XDG directories, npm's
 * cache and the engines' homes there (`stateEnvironment`; the layout is `STATE_VARIABLES` in
 * src/host/box-paths.ts, where the host derives a delegated engine's files from it, INV-1712). The person's own engine homes are
 * hidden like the credentials. Per agent is for order, not secrecy: agents on one box are one user.
 *
 * Fail closed: where the sandbox cannot be applied, nothing runs, and the refusal says why. A bare
 * fall-back would be exactly the hole this closes. Every confined start and every refusal is a line
 * in the daemon's log, with who asked, which is the audit the box keeps of itself.
 */

import { mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { HostSandbox, sandboxViolations, type WrappedCommand } from "../host/host-sandbox.ts";
import { HOW_TO_GRANT } from "../host/host-sandbox-reads.ts";
import { mirrorOnUnixSocket } from "../host/host-egress.ts";
import { STATE_VARIABLES, stateName, toolsDir } from "../host/box-paths.ts";
import type { Repository, Roots } from "./headless.ts";
import { SCREEN_PROGRAMS, SCREEN_SERVICES, SCREEN_USER_CLIENTS } from "../cua/macos-executor.ts";

/** Refused before anything ran: the box answers 403, the host reads it as refused. */
export class ConfinementRefused extends Error {}

/** The writable temp directory every shell script assumes, beside the user's own `$TMPDIR`. */
const SYSTEM_TMP = "/tmp";

/** The environment that puts an agent's tool and engine state in `dir`; each subdirectory exists after this. */
export function stateEnvironment(dir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [variable, sub] of Object.entries(STATE_VARIABLES)) {
    env[variable] = join(dir, sub);
    // Codex refuses a CODEX_HOME that does not exist, so every one is made, not only the parent.
    mkdirSync(env[variable]!, { recursive: true, mode: 0o700 });
  }
  return env;
}

export interface ConfineContext {
  /** The directory the command starts in; starting there makes nothing writable. */
  cwd?: string;
  /** Who asked (`agent:<id>`), for the log line. */
  actor?: string;
  /** What is being started, for the log line: `exec`, `job`, `acp`. */
  what: string;
  /**
   * The folders this one command may reach, when the host says (INV-2394): the box's roots narrowed
   * to them (`Roots.narrowed`), so one agent's command on this computer reads and writes only that
   * agent's folders although the daemon holds every agent's. Never wider than the box's roots.
   */
  roots?: readonly Repository[];
}

export interface Confine {
  /** The command to spawn instead. Throws `ConfinementRefused` when the sandbox is unavailable. */
  /**
   * The command to spawn instead, and `env` to set last, over the request's own: the agent's state
   * directory (`stateEnvironment`). Throws `ConfinementRefused` when the sandbox is unavailable.
   */
  wrap(command: string, args: readonly string[], context: ConfineContext): { command: string; args: string[]; wrapped: WrappedCommand; env: Record<string, string> };
  /** The block to append to a failed command's stderr when the sandbox may be why; logged as a refusal. */
  violations(wrapped: WrappedCommand, result: { exit_code: number; stderr: string }, context: ConfineContext): string | undefined;
  /** Mirror the egress proxy's port where a Linux namespace can reach it (host-egress.ts); the mirror, to close, or undefined where none is needed. */
  bridge(port: number): { close(): void } | undefined;
  /** The rules in words, for the start-up line. */
  describe(): string;
  /** Whether commands can run under the sandbox now, for the health answer; why not when they cannot. */
  state(): { active: boolean; reason?: string };
}

export interface ConfinementOptions {
  /** A headless box is confined; a container is not (its wall is Docker). */
  headless: boolean;
  /** The granted directories, read on every call so a change is seen. */
  roots: () => Roots;
  /** Where the box's own work lives (`AGENTBOX_WORK_DIR`); always writable, and the agents' state directories are under it. */
  workDir?: string;
  /** The box's egress proxy port, once up; the only network a confined command reaches. */
  egressPort: () => number | undefined;
  log: (line: string) => void;
  /** Replaced in tests: platform, home, probe. */
  sandbox?: HostSandbox;
  /** The person's ssh-agent socket where the daemon started (`$SSH_AUTH_SOCK`): hidden from every command (INV-1716). */
  sshAuthSock?: string;
  /** The shared temp directory (`/tmp`); replaced in tests so "outside" can be somewhere real. */
  systemTmp?: string;
  /**
   * The node opened the machine's own screen (INV-1707): the programs that capture or drive it do
   * not start in a command, and the services a program of the agent's own would reach it through are
   * refused (INV-1756), so the screen is reached through the computer tool and its gates only.
   */
  screenOpen?: boolean;
}

/** What a command may not start, look up or open where the node's own screen is open (INV-1707, INV-1756). */
const SCREEN_WALL = { denyExec: SCREEN_PROGRAMS, denyServices: SCREEN_SERVICES, denyUserClients: SCREEN_USER_CLIENTS };

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * The paths a failed command names that are outside what it may read (INV-2395), and how the person
 * gives the agent one: a sentence the agent can pass on as it is. Nothing when none is named.
 */
export function refusedReads(wrapped: Pick<WrappedCommand, "readable" | "mechanism">, stderr: string): string {
  if (wrapped.readable === undefined) return "";
  // `cat: /x: Operation not permitted`; node's and python's `EPERM: …, open '/x'`. Seatbelt refuses with EPERM;
  // in bubblewrap's namespace a path outside is simply not there, so on Linux "No such file" is the refusal.
  const refusal = `Operation not permitted|Permission denied|EPERM|EACCES${wrapped.mechanism === "bwrap" ? "|No such file or directory|ENOENT" : ""}`;
  const before = new RegExp(`(/[^\\s:'"\`,()]+)['"\`]?: (?:${refusal})`, "g");
  const after = new RegExp(`(?:${refusal})[^'"\\n]*['"](/[^'"\\n]+)['"]`, "g");
  const named = [...stderr.matchAll(before), ...stderr.matchAll(after)].map(match => match[1]!);
  const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);
  const readable = (path: string) => [path, resolvedParent(path)].some(spelling => wrapped.readable!.some(root => under(spelling, root)));
  const outside = [...new Set(named)].filter(path => !readable(path));
  if (outside.length === 0) return "";
  return `Not readable from this box: ${outside.slice(0, 5).join(", ")} — outside the folders connected for this agent. ${HOW_TO_GRANT}. `;
}

/** The path with its nearest existing directory resolved (`/tmp/x/y` → `/private/tmp/x/y`), so a symlinked spelling matches. */
function resolvedParent(path: string): string {
  const parent = dirname(path);
  if (parent === path) return path;
  const resolved = real(parent);
  return join(resolved === parent ? resolvedParent(parent) : resolved, basename(path));
}

/** The confinement for this daemon, or undefined where the box itself is the wall. */
export function confinementFor(options: ConfinementOptions): Confine | undefined {
  if (!options.headless) return undefined;
  const sandbox = options.sandbox ?? new HostSandbox(options.sshAuthSock !== undefined ? { sshAuthSock: options.sshAuthSock } : {});
  const systemTmp = real(options.systemTmp ?? SYSTEM_TMP);
  let mirror: { close(): void } | undefined;
  // The box's own /tmp on Linux, beside its state directories; with no work directory, an empty one per command.
  const privateTmp = () => {
    if (sandbox.mechanism !== "bwrap" || options.workDir === undefined || options.workDir === "") return {};
    const dir = join(options.workDir, ".tmp");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return { privateTmp: dir };
  };
  const rules = (context?: ConfineContext) => {
    const repositories = (context?.roots !== undefined ? options.roots().narrowed(context.roots) : options.roots()).list();
    const writable = repositories.filter(entry => entry.mode === "rw").map(entry => entry.path);
    const home = options.workDir !== undefined && options.workDir !== "" ? options.workDir : writable[0];
    const port = options.egressPort();
    return {
      // With no work directory and no rw repository, the temp directory is the only writable place.
      cwd: home ?? systemTmp,
      allowWrite: [...writable, systemTmp],
      readOnly: repositories.filter(entry => entry.mode === "ro").map(entry => entry.path),
      loopbackPorts: port === undefined ? [] : [port],
      hideCredentials: true,
      confineReads: true,
      ...(options.screenOpen === true ? SCREEN_WALL : {}),
      ...privateTmp(),
    };
  };
  const who = (context: ConfineContext) => `${context.what} [${context.actor ?? "unlabelled"}]`;
  // Under the work directory, which is writable; with none, under the temp directory, which is too.
  const stateRoot = () => join(options.workDir !== undefined && options.workDir !== "" ? options.workDir : systemTmp, ".state");
  const widen = (context?: ConfineContext) =>
    `Tools and engines keep their state in ${context === undefined ? join(stateRoot(), "<agent>") : join(stateRoot(), stateName(context.actor))} ($${Object.keys(STATE_VARIABLES).join(", $")}), not in the person's home, whose engine logins this box never sees. ` +
    "The person widens the rules by granting a directory rw in the box's bundle (agentbox host up --repo)";
  return {
    wrap(command, args, context) {
      const reason = sandbox.unavailableReason();
      if (reason !== undefined) {
        options.log(`confinement: refused ${who(context)}: the OS sandbox is unavailable (${reason})`);
        throw new ConfinementRefused(
          `Not run: this box is the person's own machine, and commands here run only inside the OS sandbox, which is unavailable (${reason}). ` +
            "Nothing was started. The person can fix the sandbox on this machine; there is no way to run bare."
        );
      }
      const wrapped = sandbox.wrap(command, args, { ...rules(context), ...(context.cwd !== undefined ? { runIn: context.cwd } : {}) });
      const env = stateEnvironment(join(stateRoot(), stateName(context.actor)));
      // Where a program the agent installs, and its state, are kept: what a Docker box's image sets (INV-2745).
      if (options.workDir !== undefined && options.workDir !== "") env.LUMENBOX_TOOLS = toolsDir({ kind: "host", workDir: options.workDir });
      options.log(`confinement: ${who(context)} under ${wrapped.mechanism}`);
      return { command: wrapped.command, args: wrapped.args, wrapped, env };
    },
    violations(wrapped, result, context) {
      const reads = refusedReads(wrapped, result.stderr);
      const block = sandboxViolations(wrapped, { code: result.exit_code, stderr: result.stderr }, `${reads}${widen(context)}`, reads !== "");
      if (block !== undefined) options.log(`confinement: refused by the sandbox, ${who(context)} (exit ${result.exit_code}): ${result.stderr.trim().split("\n").at(-1)?.slice(0, 200) ?? ""}`);
      return block;
    },
    bridge(port) {
      if (sandbox.mechanism !== "bwrap") return undefined;
      // Where the sandbox binds it from: the two must name one directory.
      mirror ??= mirrorOnUnixSocket(port, sandbox.tempDir);
      return mirror;
    },
    state() {
      const reason = sandbox.unavailableReason();
      return reason === undefined ? { active: true } : { active: false, reason };
    },
    describe() {
      const reason = sandbox.unavailableReason();
      if (reason !== undefined) return `every command is refused: the OS sandbox is unavailable (${reason})`;
      return `commands run under ${sandbox.mechanism}: ${sandbox.wrap("/bin/true", [], rules()).rules.join("; ")}; ${widen()}`;
    },
  };
}
