import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Box launch arguments only. Never export arbitrary container variables (PATH,
 * DOCKER_HOST, loader settings etc.) into the process launching the container.
 * Docker reads the file locally even for a remote engine. */
export function secretsOutOfArgs(args: readonly string[]) {
  const out: string[] = [], lines: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") { out.push(...args.slice(i)); break; }
    const pair = arg === "--env" || arg === "-e";
    const entry = pair ? args[i + 1] : arg.startsWith("--env=") ? arg.slice(6) :
      arg.startsWith("-e") && arg.length > 2 ? arg.slice(arg[2] === "=" ? 3 : 2) : undefined;
    if (entry === undefined || !entry.includes("=")) { out.push(arg); continue; }
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*=/.test(entry) || /[\r\n\0]/.test(entry)) {
      throw new Error("Docker environment requires single-line NAME=value entries");
    }
    lines.push(entry);
    if (pair) i++;
  }
  if (!lines.length) return { args: out, cleanup() {}, redact: (s: string) => s };
  const dir = mkdtempSync(join(tmpdir(), "lmbx-env-"));
  const path = join(dir, "env");
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  try {
    writeFileSync(path, lines.join("\n") + "\n", { flag: "wx", mode: 0o600 });
    out.splice(1, 0, "--env-file", path);
    const values = lines.map(line => line.slice(line.indexOf("=") + 1)).filter(Boolean).sort((a, b) => b.length - a.length);
    return { args: out, cleanup, redact: (s: string) => values.reduce((text, value) => text.replaceAll(value, "***"), s) };
  } catch (error) { cleanup(); throw error; }
}
