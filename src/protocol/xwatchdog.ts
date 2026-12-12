/**
 * What xwatchdog audits on a company operations jump box: commands run (Snoopy execve), which
 * window was focused, and the daemon's own lifecycle (startup, heartbeat, shutdown_signal). It
 * records actions, never keystroke content — see docs/47.
 */
export type XWatchdogEventType = "exec" | "window_focus" | "system";
export type XWatchdogEventSource = "user" | "agent" | "system";

export interface XWatchdogEvent {
  seq: number;
  type: XWatchdogEventType;
  time: string;
  source?: XWatchdogEventSource;
  probe?: boolean;
  display?: number;
  window?: string;
  detail: Record<string, unknown>;
}

export interface XWatchdogQuery {
  since?: number;
  limit?: number;
  tail?: boolean;
  /** The epoch `since` came from; a different one is answered with the tail and `reset` (INV-2952). */
  epoch?: string;
}

export interface XWatchdogEventsResult {
  events: XWatchdogEvent[];
  next_seq: number;
  has_more: boolean;
  /**
   * The sequence space `next_seq` belongs to (INV-2952). The daemon's lasts while its events file
   * does; the file reader answers in it when the daemon does not. A reader keeps it with its cursor
   * and sends both back.
   */
  epoch?: string;
  /** The cursor sent came from another epoch: this is the tail of the current one, to replace what the reader shows. */
  reset?: boolean;
  /**
   * Tamper-evidence, computed on the host the box user does not control. `daemon_up` is whether
   * the native daemon answered; `heartbeat_age_ms` is how long since its last heartbeat.
   * `at_risk` is true when the daemon is unreachable or its heartbeat has gone stale — a killed
   * or wedged auditor on a session that can sudo, which the operator must be able to see.
   */
  daemon_up?: boolean;
  heartbeat_age_ms?: number;
  at_risk?: boolean;
}
