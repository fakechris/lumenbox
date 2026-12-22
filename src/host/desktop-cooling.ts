/**
 * A desktop whose start failed moments ago, inside the box's pause before it is started again
 * (INV-2966). The box says how long (`retryAfterMs`); the host passes it on as a wait with a known
 * end — to the page as when to retry, to the agent as when to try again — never as "check the box
 * connection", which sent people looking for a fault in a box that was fine.
 */
export interface DesktopCooling {
  /** Milliseconds until the box starts this desktop again. */
  coolingMs: number;
  /** What the box said about the failed start. */
  detail: string;
}

/** Whole seconds to wait, at least one. */
export function coolingSeconds(cooling: DesktopCooling): number {
  return Math.max(1, Math.ceil(cooling.coolingMs / 1000));
}

/** For an agent's tool result: the wait, and that it is not a connection problem. */
export function desktopCoolingText(cooling: DesktopCooling): string {
  return `This agent's desktop failed to start moments ago and the box tries it again in ${coolingSeconds(cooling)} s; wait that long, then retry (the box itself is reachable). ${cooling.detail}`;
}

/** An agent's turn needs its desktop: throws, saying a wait as a wait and anything else as before. */
export function requireDesktop(started: number | DesktopCooling | undefined): void {
  if (started === undefined) throw new Error("Could not start this agent's desktop. Check the box connection and retry.");
  if (typeof started !== "number") throw new Error(desktopCoolingText(started));
}
