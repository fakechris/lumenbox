import { backupNow } from "./backup.ts";

export function cmdBackup(args: string[], out: (line: string) => void, err: (line: string) => void, dim: (line: string) => string): number {
  const to = args[0];
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const result = backupNow({ stamp, ...(to !== undefined ? { to } : {}) });
    out(`${result.files} files (${Math.round(result.bytes / 1024)}KB) -> ${result.path}`);
    // Said, because a backup that silently deleted the copy someone was relying on is worse than
    // no backup at all.
    if (result.pruned.length > 0) {
      out(dim(`pruned ${result.pruned.length} older: ${result.pruned.join(", ")}`));
    }
    out(dim("Taken without stopping anything: these files tolerate a torn last line, and so do"));
    out(dim("their readers — which is what a crash leaves behind too."));
    return 0;
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
