import { reserveWriter } from "../process-lock.ts";

export function withRosterLock<T>(path: string, action: () => T): T {
  const release = reserveWriter(path);
  try { return action(); } finally { release(); }
}
