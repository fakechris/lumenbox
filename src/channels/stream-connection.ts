/**
 * The one owner of a long-lived inbound socket (INV-2833).
 *
 * The next connection used to be scheduled from the old socket's `close` event and from
 * nowhere else. An attempt that failed before it had a socket — the network still down,
 * the vendor's gateway answering 503, a request that never returned — left nothing to
 * close, so nothing ever tried again and the door stayed deaf until the app restarted.
 *
 * Here the connection is in exactly one of four states, and every way an attempt or a
 * socket can end goes through `lost`, which always schedules the next attempt:
 *
 *   connecting ──opened──▶ open
 *       │                   │  closed, or silent past the vendor's ping rhythm
 *       └──── failed, or no answer in OPEN_DEADLINE_MS ────┐
 *                                                           ▼
 *   connecting ◀── the retry timer fires ── waiting(retryAt, why)
 *
 *   stop() from anywhere ──▶ stopped, for good
 *
 * Each attempt has a number. Leaving an attempt raises the number, clears its timer and
 * aborts its signal, so a timer, a late promise or a close event that belongs to an
 * abandoned attempt finds the number changed and does nothing. That is also what makes
 * `stop()` final: nothing that was pending can connect after it.
 */

/** The first retry waits this long; each failure after it doubles the wait. */
export const RETRY_FIRST_MS = 5_000;
/** The longest wait between attempts, however many have failed. */
export const RETRY_CAP_MS = 60_000;
/** How long one attempt may take to reach an open socket: the gateway request and the handshake together. */
export const OPEN_DEADLINE_MS = 30_000;
/** Silence is never judged on less than this, however fast the vendor pings. */
export const SILENCE_FLOOR_MS = 60_000;
/** How many of the vendor's ping gaps may pass in silence before the socket is taken for dead. */
export const SILENCE_PING_GAPS = 3;

export type StreamState =
  | { phase: "connecting"; since: number }
  | { phase: "open"; since: number }
  /** Between attempts. `since` is when the connection was lost, not when the last attempt failed. */
  | { phase: "waiting"; since: number; retryAt: number; why: string }
  | { phase: "stopped" };

/** What one attempt is given: a signal to obey and two things to report. */
export interface StreamAttempt {
  /** Aborted when the attempt or its socket is abandoned. The opener cancels its request and closes its socket on it. */
  readonly signal: AbortSignal;
  /** A frame arrived. `ping` when it is the vendor's own keepalive. */
  heard(ping: boolean): void;
  /** The socket closed. */
  closed(why: string): void;
}

export interface StreamConnectionOptions {
  /** Goes in front of every log line, e.g. `channel dingtalk`. */
  label: string;
  log: (line: string) => void;
  /** Opens one socket: resolves when it is open, rejects when it could not be. */
  open: (attempt: StreamAttempt) => Promise<void>;
  /**
   * Whether a failure of the very first attempt should fail `start()` instead of being
   * retried: an answer that waiting cannot change, such as refused credentials.
   */
  giveUpAtStart?: (error: Error) => boolean;
}

export function retryDelay(failures: number): number {
  return Math.min(RETRY_CAP_MS, RETRY_FIRST_MS * 2 ** failures);
}

export class StreamConnection {
  private current: StreamState = { phase: "stopped" };
  /** The number of the attempt that may still act. */
  private attempt = 0;
  private abort: AbortController | undefined;
  /** The one pending timer: an attempt's deadline, the wait before a retry, or the silence limit. */
  private timer: NodeJS.Timeout | undefined;
  /** Attempts failed since the socket was last open. */
  private failures = 0;
  private lostAt: number | undefined;
  private lastPingAt: number | undefined;
  private pingGapMs: number | undefined;
  /** Held until the first attempt has an outcome. */
  private started: { resolve: () => void; reject: (error: Error) => void } | undefined;

  constructor(private readonly options: StreamConnectionOptions) {}

  state(): StreamState {
    return { ...this.current };
  }

  /**
   * Makes the first attempt and resolves when it has an outcome. A failure is retried
   * like any later one and still resolves, unless `giveUpAtStart` says it is final.
   */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.started = { resolve, reject };
      this.connect();
    });
  }

  stop(): void {
    this.leave();
    this.current = { phase: "stopped" };
    this.started?.reject(new Error(`${this.options.label}: stopped before it connected`));
    this.started = undefined;
  }

  /** Closes whatever is there and connects now, saying why. */
  reconnect(why: string): void {
    if (this.current.phase === "stopped") return;
    this.options.log(`${this.options.label}: rebuilding the connection — ${why}`);
    this.failures = 0;
    this.connect();
  }

  /** Abandons the current attempt or socket: its timer, its request or socket, and its right to report. */
  private leave(): void {
    this.attempt += 1;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.abort?.abort();
    this.abort = undefined;
  }

  /** Sets the one timer. It acts only if the attempt it was set under is still the current one. */
  private arm(ms: number, fire: () => void): void {
    clearTimeout(this.timer);
    const id = this.attempt;
    this.timer = setTimeout(() => {
      if (id === this.attempt && this.current.phase !== "stopped") fire();
    }, ms);
    this.timer.unref?.();
  }

  private connect(): void {
    this.leave();
    const id = this.attempt;
    const abort = new AbortController();
    this.abort = abort;
    this.current = { phase: "connecting", since: Date.now() };
    this.arm(OPEN_DEADLINE_MS, () => this.lost(id, new Error(`did not open within ${OPEN_DEADLINE_MS / 1000}s`)));
    this.options
      .open({
        signal: abort.signal,
        heard: ping => this.heard(id, ping),
        closed: why => this.lost(id, new Error(why)),
      })
      .then(
        () => this.opened(id),
        (error: unknown) => this.lost(id, error instanceof Error ? error : new Error(String(error)))
      );
  }

  private opened(id: number): void {
    if (id !== this.attempt || this.current.phase !== "connecting") return;
    clearTimeout(this.timer);
    const now = Date.now();
    if (this.lostAt !== undefined) {
      this.options.log(`${this.options.label}: connected again after ${Math.round((now - this.lostAt) / 1000)}s`);
    }
    this.failures = 0;
    this.lostAt = undefined;
    this.lastPingAt = undefined;
    this.pingGapMs = undefined;
    this.current = { phase: "open", since: now };
    this.started?.resolve();
    this.started = undefined;
  }

  /**
   * The read deadline. A peer that vanishes without closing — a laptop that slept, a
   * network that changed — leaves a socket that reports itself open for ever. The vendor
   * pings on a rhythm of its own that is not documented, so the rhythm is learned from
   * this socket: once two pings have arrived, a silence of SILENCE_PING_GAPS times the gap
   * between them means the socket is dead. Before that there is nothing to measure a
   * silence against, and the socket is left alone.
   */
  private heard(id: number, ping: boolean): void {
    if (id !== this.attempt || this.current.phase !== "open") return;
    const now = Date.now();
    if (ping) {
      if (this.lastPingAt !== undefined) this.pingGapMs = now - this.lastPingAt;
      this.lastPingAt = now;
    }
    if (this.pingGapMs === undefined) return;
    const limit = Math.max(SILENCE_FLOOR_MS, SILENCE_PING_GAPS * this.pingGapMs);
    this.arm(limit, () => this.lost(id, new Error(`nothing heard for ${Math.round(limit / 1000)}s`)));
  }

  /** Every ending of an attempt or a socket. Schedules the next attempt, always. */
  private lost(id: number, error: Error): void {
    if (id !== this.attempt) return;
    // Before anything else: closing the socket makes it report `closed`, which must find
    // the attempt already left.
    this.leave();
    if (this.started !== undefined && this.options.giveUpAtStart?.(error) === true) {
      this.current = { phase: "stopped" };
      this.started.reject(error);
      this.started = undefined;
      return;
    }
    const now = Date.now();
    this.lostAt ??= now;
    const delay = retryDelay(this.failures);
    this.failures += 1;
    this.current = { phase: "waiting", since: this.lostAt, retryAt: now + delay, why: error.message.slice(0, 120) };
    this.options.log(`${this.options.label}: ${error.message}; connecting again in ${delay / 1000}s (#${this.failures})`);
    this.arm(delay, () => this.connect());
    this.started?.resolve();
    this.started = undefined;
  }
}
