/**
 * A connector uses the secret the vault holds now, not the one it held when the connector was last edited (INV-2852).
 *
 * A custom connector's secret is written into its server's headers or environment when the list of servers is built, and
 * the list was rebuilt only when a connector was added, edited or removed. Replacing the secret in the vault — the old key
 * revoked upstream — changed nothing the connector sent: every call answered 401 while the vault showed the new value and
 * the connector showed as connected, until someone edited it or restarted the host.
 *
 * So a change in the vault rebuilds the list. It is cheap: a server whose configuration did not change is kept as it
 * runs (mcp.ts `sameServer`), and one whose secret did is started again with it.
 */
export function connectorsFollowVault(vault: { onChange(listener: () => void): void }, reload: () => { changed: readonly { name: string }[] } | undefined, log: (line: string) => void): void {
  vault.onChange(() => {
    try {
      const diff = reload();
      if (diff !== undefined && diff.changed.length > 0) log(`connectors: ${diff.changed.map(server => server.name).join(", ")} started again with what the vault holds now`);
    } catch (error) {
      log(`connectors: not reloaded after a change in the vault (${error instanceof Error ? error.message : String(error)})`);
    }
  });
}
