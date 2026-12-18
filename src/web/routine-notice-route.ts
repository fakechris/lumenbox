import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentboxHome } from "../config.ts";

export interface NoticeRoute {
  boxId: string;
  agent: string;
  slug: string;
  purpose: "escalate" | "lifecycle";
  chatKey: string;
}

/** The operator designates internal rooms separately from business grants.
 * Never cache positive evidence across notifications or consult the box. */
export function permitsNotice(route: NoticeRoute, path = join(agentboxHome(), "routine-notices.json")): boolean {
  try {
    const rows: unknown = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(rows) && rows.some(row => row?.boxId === route.boxId && row.agent === route.agent
      && row.slug === route.slug && row.purpose === route.purpose && row.chatKey === route.chatKey);
  } catch { return false; }
}
