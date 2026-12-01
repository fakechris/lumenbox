/**
 * The installation's private sites for the sandbox's browser, handed to every browser action (INV-2368).
 *
 * boxd holds the list in memory only and takes it from each `/browser` request (`browserSites`), so a
 * change in Settings reaches every box at its next browser action and nothing on the box's disk — which
 * an agent can write — decides it. Set once by the server that owns the list
 * (host/browser-sites-store.ts); a process that never sets it (the CLI, a test) sends nothing, and the
 * box keeps what it last had.
 */

let feed: (() => readonly string[]) | undefined;

export function feedBrowserSites(next: (() => readonly string[]) | undefined): void {
  feed = next;
}

/** A browser request with the list on it, when there is one to send. */
export function withBrowserSites<T extends object>(request: T): T & { browserSites?: readonly string[] } {
  const sites = feed?.();
  return sites === undefined ? request : { ...request, browserSites: sites };
}
