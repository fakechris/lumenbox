/**
 * Where the installation's private sites for the sandbox's browser live (INV-2368): `<home>/browser-sites.json`.
 *
 * One list per installation, set only by an Admin (Settings → Sandboxes, web/browser-sites-routes.ts),
 * empty until then. What an entry is and what it lets through is src/egress/browser-sites.ts; this
 * keeps it, hands it to every browser action (box/browser-sites-feed.ts) and, on a cluster, to the
 * network rules (`PersonalBoxDriver.allowBrowserSites`). Kept apart from the list of sites commands
 * on this computer may reach (Settings → 本机, host/local-egress.ts): that one opens the internet to a
 * command, this one opens a private network to a page, and one list for both would give each the other's.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { browserSites } from "../egress/browser-sites.ts";

export const BROWSER_SITES_FILE = "browser-sites.json";

export class BrowserSitesStore {
  private sites: string[];
  private readonly path: string;

  constructor(home: string) {
    this.path = join(home, BROWSER_SITES_FILE);
    this.sites = this.read();
  }

  private read(): string[] {
    if (!existsSync(this.path)) return [];
    try {
      return browserSites((JSON.parse(readFileSync(this.path, "utf8")) as { sites?: unknown }).sites);
    } catch {
      // A file that cannot be read opens nothing: the safe way round for a list that only widens.
      return [];
    }
  }

  list(): string[] {
    return [...this.sites];
  }

  /** Replaces the list with entries already checked (`browserSiteEntry`); written before it is used. */
  set(sites: readonly string[]): void {
    const next = browserSites(sites);
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const temp = `${this.path}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ sites: next }, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, this.path);
    this.sites = next;
  }
}
