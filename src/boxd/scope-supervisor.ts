import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import type { Duplex } from "node:stream";

// The Linux Box ships Python. A per-command subreaper owns orphaned descendants even
// across process groups. It runs with an empty environment, outside the payload's shell.
// The private pipe is closed before exec. EOF without a final receipt proves nothing.
const supervisor = String.raw`
import ctypes, json, os, signal, subprocess, sys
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
code = 143
if os.getppid() == int(sys.argv[1]) and not stopping:
    child = subprocess.Popen(sys.argv[2:], env=env, close_fds=True)
    while not stopping:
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
const supervisors = new Map<number, ChildProcess>();
export function receiptFor(child: ChildProcess) { return receipts.get(child); }
export function stopSupervisor(pid: number): boolean {
  const child = supervisors.get(pid);
  return child !== undefined && child.kill("SIGTERM");
}

export function scopedSpawn(scoped: boolean, command: string, args: string[], options: SpawnOptions & { stdio: ["pipe" | "ignore", "pipe", "pipe"] }) {
  const launch = scoped && process.platform === "linux";
  const child = launch
    ? spawn("/usr/bin/python3", ["-I", "-S", "-c", supervisor, String(process.pid), command, ...args],
      { ...options, env: {}, stdio: [...options.stdio, "pipe"] })
    : spawn(command, args, options);
  if (launch && child.pid) {
    const pipe = child.stdio[3] as Duplex;
    const pid = child.pid;
    supervisors.set(pid, child);
    child.once("exit", () => supervisors.delete(pid));
    receipts.set(child, new Promise(resolve => {
      let result = "";
      pipe.on("data", chunk => { result += chunk.toString(); });
      pipe.once("error", () => resolve(false));
      pipe.once("close", () => resolve(result === "reaped"));
    }));
    pipe.end(JSON.stringify(options.env ?? {}) + "\n");
  }
  return child as ChildProcess & { stdin: import("node:stream").Writable; stdout: import("node:stream").Readable; stderr: import("node:stream").Readable };
}
