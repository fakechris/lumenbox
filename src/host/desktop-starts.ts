/**
 * Bringing an agent's desktop up on its box: one start per desktop at a time, at most two starts
 * at once across the host, and a start abandoned when the agent's box or owner token changed
 * under it. The orchestrator says which desktop and how to tell it is still current; this says
 * how a start runs. Moved out of orchestrator.ts whole (INV-2966).
 */
import { BoxRetryLater, type BoxClient } from "../box/client.ts";
import type { DesktopCooling } from "./desktop-cooling.ts";

/** A desktop's number, the box's pause after a failed start (INV-2966), or no desktop. */
export type DesktopStart = number | DesktopCooling | undefined;

export interface DesktopStartRequest {
  /** `boxId:index:owner`: two boxes each have a desktop 1. */
  key: string;
  box: BoxClient;
  index: number;
  owner: string | undefined;
  /** Whether the agent is still on this box with this owner token. */
  current: () => boolean;
  /** A start that failed, for the agent's record; a pause is not one. */
  failed: (error: unknown) => void;
}

export class DesktopStarts {
  /** Desktops being brought up, once per process, by `boxId:index:owner`. */
  private readonly starting = new Map<string, Promise<DesktopStart>>();
  private running = 0;
  private readonly waiters: (() => void)[] = [];

  /** A box that went away or was replaced: its pending starts are not shared with what comes next. */
  forgetBox(boxId: string): void {
    for (const key of this.starting.keys()) {
      if (key.startsWith(`${boxId}:`)) this.starting.delete(key);
    }
  }

  async start(request: DesktopStartRequest): Promise<DesktopStart> {
    const { key, box, index, owner, current } = request;
    const pending = this.starting.get(key);
    if (pending) return pending;
    const start = (async (): Promise<DesktopStart> => {
      let slot = false;
      try {
        if (!current()) return undefined;
        if (typeof box.readyDisplay === "function" && await box.readyDisplay(index, owner) === true) return current() ? index : undefined;
        if (!current()) return undefined;
        if (this.running >= 2) {
          await new Promise<void>(resolve => this.waiters.push(resolve));
        } else this.running++;
        slot = true;
        // A queued request must not start a desktop on a disconnected or reassigned box.
        if (!current()) return undefined;
        // Claims the desktop as this agent's while creating it: from here on the box
        // refuses input for it that does not carry the same token.
        await box.ensureDisplay(index, owner);
        if (!current()) return undefined;
        return index;
      } catch (error) {
        // The box's pause after a failed start: a wait with a known end, not a broken box (INV-2966).
        if (error instanceof BoxRetryLater) return { coolingMs: error.retryAfterMs, detail: error.message };
        request.failed(error);
        return undefined;
      } finally {
        if (slot) {
          const next = this.waiters.shift();
          if (next) next(); else this.running--;
        }
      }
    })();
    this.starting.set(key, start);
    try { return await start; }
    finally {
      if (this.starting.get(key) === start) this.starting.delete(key);
    }
  }
}
