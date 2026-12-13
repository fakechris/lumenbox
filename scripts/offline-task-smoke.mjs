// node --experimental-transform-types scripts/offline-task-smoke.mjs <local box image>
// No network requests. A control command in the same image must be able to create a socket.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { taskCommand } from "../src/host/offline-task.ts";

const image = process.argv[2];
assert.ok(image && !image.startsWith("-"), "supply the local box image");
const run = command => execFileSync("docker", ["run", "--rm", "--pull=never", "--network=none", "--entrypoint=/bin/bash", image, "-c", command], { encoding: "utf8" });
const probe = `python3 - <<'PY'
import socket
for family in (socket.AF_INET, socket.AF_INET6, socket.AF_UNIX):
    try:
        socket.socket(family).close()
        print("allowed")
    except PermissionError:
        print("blocked")
PY`;
assert.equal(run(probe), "allowed\n".repeat(3));
const context = { taskBinding: { taskId: "t1" }, tasks: { get: () => ({ offline: true }) } };
const shell = taskCommand(`set -e
printf '%s' 'local' | cat
( ${probe}
) &
wait`, context);
assert.equal(run(shell), "local" + "blocked\n".repeat(3));
console.log("Offline shell and background child verified");
const change = taskCommand("cd /tmp; exit 7", context);
const again = taskCommand("pwd", context);
assert.equal(run(change + '\necho "$?"\n' + again), "7\n/tmp\n");
console.log("Offline shell preserves directory and exit status");
