/**
 * Another process on a home, for home-lock.test.ts: takes it, says how the run before ended, and holds it until told how
 * to leave — `stop` (on purpose) or `die`. It exits when its stdin closes and has a ceiling, so it cannot outlive its test.
 */
import { holdHome } from "../home-lock.ts";

try {
  const hold = holdHome(process.argv[2]!);
  process.stdout.write(`held ${hold.last}\n`);
  process.stdin.on("data", chunk => {
    if (String(chunk).includes("stop")) { hold.stopped("asked"); process.exit(0); }
    if (String(chunk).includes("die")) process.kill(process.pid, "SIGKILL");
  });
  process.stdin.on("end", () => process.exit(0));
  process.stdin.on("close", () => process.exit(0));
  setTimeout(() => process.exit(3), 60_000);
} catch (error) {
  process.stdout.write(`refused ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}\n`);
}
