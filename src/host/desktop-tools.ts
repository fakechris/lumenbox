/**
 * The tools that drive an agent's desktop — its screen, and the browser on it. Offered together or not at all
 * (tools.ts), and what a routine names to declare it needs a desktop (borrowed-desktop.ts).
 */
export const DESKTOP_TOOLS = new Set([
  "computer",
  "browser_open", "browser_snapshot", "browser_read", "browser_act", "browser_scroll", "browser_wait_for", "browser_pages", "browser_upload", "browser_fill_secret",
  "RunOperation", "HandOverDesktop",
]);

/** Whether the tools a routine declares (`allowed-tools:`, INV-691) name the desktop: any tool that drives the screen or the browser on it. */
export const declaresDesktop = (tools: readonly string[] | undefined): boolean => tools?.some(name => DESKTOP_TOOLS.has(name)) === true;
