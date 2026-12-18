import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import type { Duplex } from "node:stream";

// The Linux Box ships Python. A per-command subreaper owns orphaned descendants even
// across process groups. It runs with an empty environment, outside the payload's shell.
// The private pipe is closed before exec. EOF without a final receipt proves nothing.
const supervisor = String.raw`
import ctypes, json, os, select, signal, subprocess, sys
libc = ctypes.CDLL(None, use_errno=True)
if libc.prctl(36, 1, 0, 0, 0): raise OSError(ctypes.get_errno(), "subreaper")
stopping = False
def stop(sig, frame):
    global stopping
    stopping = True
signal.signal(signal.SIGTERM, stop)
if libc.prctl(1, signal.SIGTERM, 0, 0, 0): raise OSError(ctypes.get_errno(), "parent death signal")
channel = os.fdopen(3, "rb", buffering=0)
env = json.loads(channel.readline())
def cancelled():
    return stopping or bool(select.select([3], [], [], 0)[0])
code = 143
if os.getppid() == int(sys.argv[1]) and not cancelled():
    child = subprocess.Popen(sys.argv[2:], env=env, close_fds=True)
    while not cancelled():
        try:
            code = child.wait(timeout=0.05)
            break
        except subprocess.TimeoutExpired: pass
# Kill only our own unreaped children. When one exits its children become ours.
while True:
    try:
        pid, _ = os.waitpid(-1, os.WNOHANG)
    except ChildProcessError: break
    if pid: continue
    with open("/proc/thread-self/children") as f:
        for item in f.read().split():
            try: os.kill(int(item), signal.SIGKILL)
            except ProcessLookupError: pass
os.write(3, b"reaped")
sys.exit(code if code >= 0 else 128-code)
`;

const receipts = new WeakMap<ChildProcess, Promise<boolean>>();
const supervisors = new Map<number, Duplex>();
const drains = new WeakMap<ChildProcess, Promise<boolean>>();
export function drainFor(child: ChildProcess) { return drains.get(child); }

// A scoped macOS command inherits a separate descriptor. A background child holding it
// after leaving the original process group keeps EOF from arriving, even with stdio
// redirected. EOF is only evidence about that descriptor. It cannot establish the exit
// of programs that explicitly closed it or handed work to a service.
function observeDrain(child: ChildProcess, pipe: Duplex) {
  drains.set(child, new Promise<boolean>(resolve => {
    let timer: NodeJS.Timeout | undefined;
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(ok);
      pipe.destroy();
    };
    // Let the original group drain on leader exit, but do not wait for an escaped
    // process forever. A timeout is an absent receipt, never evidence of exit.
    child.once("exit", () => {
      if (!done) timer = setTimeout(() => finish(false), 750);
    });
    pipe.once("end", () => finish(true));
    pipe.once("error", () => finish(false));
    pipe.once("close", () => finish(false));
    pipe.resume();
  }));
}
export function receiptFor(child: ChildProcess) { return receipts.get(child); }
export function stopSupervisor(pid: number): boolean {
  const pipe = supervisors.get(pid);
  if (!pipe) return false;
  // Half-close is observable even before Python installs its signal handlers.
  // Keep reading until the supervisor confirms all descendants were reaped.
  if (!pipe.writableEnded && !pipe.destroyed) pipe.end();
  return true;
}

export function scopedSpawn(scoped: boolean, command: string, args: string[], options: SpawnOptions & { stdio: ["pipe" | "ignore", "pipe", "pipe"] }) {
  const launch = scoped && process.platform === "linux";
  const observe = scoped && process.platform === "darwin";
  const child = launch
    ? spawn("/usr/bin/python3", ["-I", "-S", "-c", supervisor, String(process.pid), command, ...args],
      { ...options, env: {}, stdio: [...options.stdio, "pipe"] })
    : spawn(command, args, observe ? { ...options, stdio: [...options.stdio, "pipe"] } : options);
  if (observe && child.pid) observeDrain(child, child.stdio[3] as Duplex);
  if (process.platform === "darwin" && options.detached && child.pid) {
    // A fork racing a group signal can inherit the output pipes. Drain the original
    // group at leader exit, before waiting for pipe close. Never signal a joined group.
    const group = -child.pid;
    child.once("exit", (_, signal) => {
      if (signal !== "SIGKILL") return;
      try { process.kill(group, "SIGKILL"); } catch { /* Group may already be gone. */ }
    });
  }
  if (launch && child.pid) {
    const pipe = child.stdio[3] as Duplex;
    const pid = child.pid;
    supervisors.set(pid, pipe);
    child.once("exit", () => supervisors.delete(pid));
    receipts.set(child, new Promise(resolve => {
      let result = "";
      pipe.on("data", chunk => { result += chunk.toString(); });
      pipe.once("error", () => resolve(false));
      pipe.once("close", () => resolve(result === "reaped"));
    }));
    pipe.write(JSON.stringify(options.env ?? {}) + "\n");
  }
  return child as ChildProcess & { stdin: import("node:stream").Writable; stdout: import("node:stream").Readable; stderr: import("node:stream").Readable };
}
