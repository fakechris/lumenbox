/**
 * A host's exit handling over a real process, for exits.test.ts and home-lock-cli.test.ts: takes the home, watches its
 * exits, and then does the one thing it is asked — waits to be stopped, lets a promise reject with nobody waiting, or
 * throws where nothing catches. Its own file, because a test file's process has the test runner's listeners on it and
 * this must have only the host's.
 *
 * It cannot outlive the test that started it. What keeps it running is its stdin, which the test holds the other end of:
 * when the test's process ends — finished, timed out or killed — the pipe closes and this process exits. And it gives
 * itself a ceiling, for a parent that hangs with the pipe open.
 */
import { untilStopped, watchExits } from "../clean-exit.ts";
import { holdHome } from "../../host/home-lock.ts";

/** Longer than any test that uses it may run. */
const CEILING_MS = 60_000;

const [what, home] = [process.argv[2]!, process.argv[3]!];
const run = holdHome(home);
watchExits({ noteCleanShutdown: () => 0 }, line => process.stderr.write(`${line}\n`), run);
if (what === "reject") {
  void Promise.reject(new Error("the wake failed"));
  // One round of the event loop later the rejection has been reported; a process without a listener is gone by now.
  setImmediate(() => { process.stdout.write("still running\n"); process.exit(0); });
} else if (what === "throw") {
  setImmediate(() => { throw new Error("half way through a write"); });
} else {
  process.stdin.resume(); // what a listening server is to the real host: the reason the process stays
  process.stdin.on("end", () => process.exit(0));
  process.stdin.on("close", () => process.exit(0));
  setTimeout(() => process.exit(3), CEILING_MS);
  void untilStopped().then(() => process.exit(0));
  process.stdout.write("ready\n");
}
