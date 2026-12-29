/**
 * Where in the box a desktop request goes — and, for someone who may only watch, the view-only
 * copy of the same desktop.
 *
 * The browser's URL is identical either way, so nothing about the page depends on the role and a
 * viewer cannot reach the driving stream by editing an address: the choice is made here, from the
 * identity the gateway asserted, and boxd itself does not authenticate this path.
 *
 * Read-only used to mean only that the HTTP routes refused to mutate. The screen was proxied to
 * anyone with a session, and x11vnc was not started view-only, so a viewer could type into the
 * desktop over RFB — every mutation check passed while the person did whatever they liked.
 */
export function desktopUpstreamPath(
  pathname: string,
  search: string,
  canDrive: boolean
): string | undefined {
  return desktopRouteOf(pathname, search, canDrive)?.upstream;
}

/**
 * `/desktop/<index>/…` is the installation's own box; `/desktop/b/<boxId>/<index>/…` is an
 * attached one (docs/30). Both map to boxd's `/vnc/<index>/…` on the box named.
 */
export function desktopRouteOf(
  pathname: string,
  search: string,
  canDrive: boolean
): { boxId: string | undefined; upstream: string } | undefined {
  const match = /^\/desktop\/(?:b\/([A-Za-z0-9_-]+)\/)?(\d+)(\/.*)?$/.exec(pathname);
  if (!match) return undefined;
  const rest = match[3] ?? "/";
  return { boxId: match[1], upstream: `/${canDrive ? "vnc" : "vnc-ro"}/${match[2]}${rest}${search}` };
}
