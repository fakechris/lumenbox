/**
 * How a command an agent runs on the person's own machine is started (INV-2408): one home for
 * `RunOnHost` (host-runner.ts) and this computer's native environment — its commands, jobs and
 * engines (src/boxd/shell-service.ts, job-service.ts, acp-service.ts, the path `local_run` takes).
 *
 * Commands used to start through a login shell (`sh -lc`, `bash -lc`) so `git`, `node`, Homebrew's
 * tools and `pi`/`claude` resolve as in the person's terminal. A login shell also runs the person's
 * profile files on every command: whatever they `export` — a key, a token — was in the command's
 * environment, and whatever they print was in its output. Now the login shell runs once per server
 * or daemon start, with its output captured; only `PATH` is taken from it, between two markers, and
 * everything else it printed or exported is discarded (`loginPath`). Commands then run in a plain
 * non-login, non-interactive bash (`agentShell`) over `minimalEnv` with that `PATH`, which reads no
 * startup file at all.
 *
 * A Docker box keeps `bash -lc`: the profile there is the image's own (docker/box), not a person's.
 */

import { spawn } from "node:child_process";
import { basename, isAbsolute } from "node:path";
import { minimalEnv } from "./minimal-env.ts";

/** The command line for one agent command on this machine: bash, not as a login shell, so no profile file is read. */
export function agentShell(command: string, login = false): { command: string; args: string[] } {
  return { command: "/bin/bash", args: [login ? "-lc" : "-c", command] };
}

/** Around `$PATH` in the login shell's output, so whatever a profile prints before or after is not mistaken for it. */
const MARK = "__LUMENBOX_LOGIN_PATH_7f3a__";
/** Shells whose `-i -l -c` and `printf` behave alike; any other `$SHELL` is replaced with bash. */
const KNOWN_SHELLS = ["bash", "zsh", "sh", "dash", "ksh", "fish"];
/** A profile that waits for something (a prompt, a network mount) is not waited for longer than this. */
const LOGIN_TIMEOUT_MS = 30_000;

export interface LoginPathOptions {
  /** Replaced in tests; else the person's `$SHELL` when it is one of the known shells, else /bin/bash. */
  shell?: string;
  timeoutMs?: number;
  /** Told once, when the login shell gave no `PATH` and the parent's is used instead. Never given the shell's output. */
  log?: (line: string) => void;
}

/** The person's login shell, from `$SHELL`, or bash when it names nothing known. */
function loginShell(parent: NodeJS.ProcessEnv): string {
  const shell = parent.SHELL ?? "";
  return isAbsolute(shell) && KNOWN_SHELLS.includes(basename(shell)) ? shell : "/bin/bash";
}

/** `PATH` from a login shell's output: the last marked value, when it is one plausible line. */
export function pathFromOutput(output: string): string | undefined {
  const found = [...output.matchAll(new RegExp(`${MARK}([^\\n]*?)${MARK}`, "g"))].pop()?.[1];
  return found !== undefined && found.includes("/") ? found : undefined;
}

/**
 * Runs the person's login shell once, interactive like their terminal (so a `PATH` their rc file
 * builds — nvm, Homebrew's `shellenv` — is found), from `minimalEnv` of `parent`, with no stdin and
 * its output captured, and answers the `PATH` it ends with. Nothing else it prints or exports is kept,
 * logged or returned. Undefined when it fails, times out or prints no marked `PATH`.
 */
export function readLoginPath(parent: NodeJS.ProcessEnv, options: LoginPathOptions = {}): Promise<string | undefined> {
  const shell = options.shell ?? loginShell(parent);
  return new Promise(resolve => {
    let output = "";
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(shell, ["-i", "-l", "-c", `printf '%s%s%s\\n' '${MARK}' "$PATH" '${MARK}'`], { env: minimalEnv(parent), stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    } catch {
      resolve(undefined);
      return;
    }
    const timer = setTimeout(() => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, options.timeoutMs ?? LOGIN_TIMEOUT_MS);
    timer.unref();
    // stdout only is searched; stderr is drained and dropped, so a profile's noise goes nowhere.
    child.stdout?.on("data", chunk => {
      if (output.length < 1_000_000) output += String(chunk);
    });
    child.stderr?.resume();
    child.on("error", () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    child.on("close", () => {
      clearTimeout(timer);
      resolve(pathFromOutput(output));
    });
  });
}

const computed = new Map<string, Promise<string>>();

/**
 * The `PATH` agent commands run with on this machine: the login shell's, computed once per process
 * for a given shell and home, or the parent's own when the login shell gives none.
 */
export function loginPath(parent: NodeJS.ProcessEnv, options: LoginPathOptions = {}): Promise<string> {
  // Under the test runner the home is the person's real one: their profile is not run unless a test names a shell (and a
  // temp home). With no HOME the shell would find the real one by itself, so then nothing is run either.
  if ((parent.AGENTBOX_TEST === "1" && options.shell === undefined) || parent.HOME === undefined) return Promise.resolve(parent.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin");
  const key = [options.shell ?? loginShell(parent), parent.HOME ?? "", parent.PATH ?? ""].join("\0");
  let path = computed.get(key);
  if (path === undefined) {
    path = readLoginPath(parent, options).then(found => {
      if (found !== undefined) return found;
      options.log?.("the login shell gave no PATH; agent commands use the PATH this process started with");
      return parent.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin";
    });
    computed.set(key, path);
  }
  return path;
}

/** `minimalEnv` of `parent` with the login `PATH`: what an agent's command on this machine starts from. */
export async function agentCommandEnv(parent: NodeJS.ProcessEnv, options: LoginPathOptions = {}): Promise<Record<string, string>> {
  return { ...minimalEnv(parent), PATH: await loginPath(parent, options) };
}
