/** Injected into the actual daemon bundle. Unstamped source runs honestly report unknown. */
declare const __BOXD_BUILD__: { version: string; commit: string } | undefined;
export const daemonBuild = typeof __BOXD_BUILD__ === "undefined" ? { version: "unknown", commit: "unknown" } : __BOXD_BUILD__;
