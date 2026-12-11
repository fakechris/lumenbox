/**
 * A second process asking for a container, for container-intent.test.ts: the terminal's `box up --recreate` as far as the
 * intent is concerned. Prints whether it acted or found the container busy. Its own file, so the process has no test runner in it.
 */
import { ContainerBusyError, withContainerIntent } from "../container-intent.ts";

try {
  await withContainerIntent(process.argv[2]!, "re-create", { dir: process.argv[3]! }, async () => { process.stdout.write("acted\n"); });
} catch (error) {
  process.stdout.write(`${error instanceof ContainerBusyError ? "busy" : "failed"}: ${error instanceof Error ? error.message : String(error)}\n`);
}
