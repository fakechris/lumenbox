/**
 * A host's exit handling over a real process, for exits.test.ts: takes the home, watches its exits, and then does the one
 * thing it is asked — waits to be stopped, lets a promise reject with nobody waiting, or throws where nothing catches.
 * Its own file, because a test file's process has the test runner's listeners on it and this must have only the host's.
 */
import { untilStopped, watchExits } from "../clean-exit.ts";
import { holdHome } from "../../host/home-lock.ts";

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
  const serving = setInterval(() => {}, 60_000); // what a listening server is to the real host: the reason the process stays
  void untilStopped().then(() => { clearInterval(serving); process.exit(0); });
  process.stdout.write("ready\n");
}
