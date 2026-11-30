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
import type { InstallationMode } from "./installation.ts";

export const BROWSER_SITES_FILE = "browser-sites.json";

/**
 * What the browser does with a private-network address nobody listed (owner's decision, 2026-11-30):
 * `open` on a personal desktop installation, where the network is the person's own; `listed` in an
 * organisation, and on a personal one whose Owner turned on "Only open private sites I list". The
 * edition is `installation.mode` (installation.ts), and anything not positively `single-machine` —
 * no field, a field this code cannot read — is an organisation, so an unclear installation gets the
 * stricter rule. Decided here, on the host, and never by the sandbox.
 */
export type PrivateRule = "open" | "listed";

export function privateRule(mode: InstallationMode, onlyListed: boolean): PrivateRule {
  return mode === "single-machine" && !onlyListed ? "open" : "listed";
}

/** How `open` is sent: every private address admitted as if listed. The never-rules are asked first (hard-deny.ts), so this reaches no loopback, metadata, gateway or cluster API address. */
export const OPEN_PRIVATE: readonly string[] = ["0.0.0.0/0", "::/0"];

export class BrowserSitesStore {
  private sites: string[];
  /** The personal installation's switch, "Only open private sites I list"; meaningless in an organisation, which lists always. */
  private only: boolean;
  private readonly path: string;

  constructor(home: string) {
    this.path = join(home, BROWSER_SITES_FILE);
    const read = this.read();
    this.sites = read.sites;
    this.only = read.onlyListed;
  }

  private read(): { sites: string[]; onlyListed: boolean } {
    if (!existsSync(this.path)) return { sites: [], onlyListed: false };
    try {
      const file = JSON.parse(readFileSync(this.path, "utf8")) as { sites?: unknown; onlyListed?: unknown };
      return { sites: browserSites(file.sites), onlyListed: file.onlyListed === true };
    } catch {
      // A file that cannot be read opens nothing it lists, and on a personal installation keeps to the list: the safe way round.
      return { sites: [], onlyListed: true };
    }
  }

  onlyListed(): boolean {
    return this.only;
  }

  /** What every browser action carries (box/browser-sites-feed.ts): the list, and everything private ahead of it when the rule is `open`. */
  sent(mode: InstallationMode): string[] {
    return privateRule(mode, this.only) === "open" ? [...OPEN_PRIVATE, ...this.sites] : [...this.sites];
  }

  list(): string[] {
    return [...this.sites];
  }

  /** Replaces the list with entries already checked (`browserSiteEntry`); written before it is used. */
  set(sites: readonly string[], onlyListed = this.only): void {
    const next = browserSites(sites);
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const temp = `${this.path}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ sites: next, onlyListed }, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, this.path);
    this.sites = next;
    this.only = onlyListed;
  }
}
