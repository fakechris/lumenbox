/**
 * The box's two egress proxies, and what the browser was refused (INV-2368).
 *
 * The agents' proxy (8791) exists only when a relay is named, as before. The browser's (8792)
 * exists on every box with a desktop: box-chrome sends all the browser's traffic to it — loopback
 * included (`<-loopback>`), WebRTC's UDP off — so a page has no way out but a stream this box judges
 * (src/egress/dial.ts). A browser whose proxy is not running has no network: closed, not open.
 *
 * What a page may not open on the box's own loopback is listed here, because these are the ports
 * this box runs itself on: the daemon, the in-box orchestrator's web port, every desktop's browser
 * debugging port (CDP has no authentication: whoever reaches it owns the browser), VNC and noVNC,
 * and the two proxies. Anything else on loopback is the agent's own work (a dev server it started)
 * and stays reachable, as it was.
 *
 * A refusal is said where the agent reads it: the browser shows `ERR_TUNNEL_CONNECTION_FAILED` for a
 * refused HTTPS stream, which says nothing, so the refusals made while a browser action ran are put
 * on that action's result (`refusalNote`).
 */

import { readFileSync } from "node:fs";
import type { Server } from "node:net";
import { browserSites } from "../egress/browser-sites.ts";
import { BOXD_PORT, MAX_DISPLAY_INDEX, UI_PORT } from "../protocol/index.ts";
import { BROWSER_PORT, DEFAULT_PORT as EGRESS_PROXY_PORT, startEgressProxy } from "../egress/proxy.ts";

const CDP_BASE = 9222;
const VNC_BASE = 5900;
const NOVNC_BASE = 6080;

/** Why a port on the box's loopback is not the browser's to open, or undefined when it is. */
export function refusedLocalPort(port: number, boxdPorts: readonly number[]): string | undefined {
  const within = (base: number) => port >= base && port <= base + MAX_DISPLAY_INDEX;
  if (boxdPorts.includes(port) || port === BOXD_PORT) return "is this box's daemon";
  if (port === UI_PORT) return "is the orchestrator's web port";
  if (within(CDP_BASE)) return "is a browser's debugging port";
  if (within(VNC_BASE) || within(NOVNC_BASE)) return "is a desktop's screen";
  if (port === EGRESS_PROXY_PORT || port === BROWSER_PORT) return "is this box's egress proxy";
  return undefined;
}

export interface Refusal {
  seq: number;
  host: string;
  port: number;
  detail: string;
  /** The call the stream was attributed to, when one was in flight. */
  call?: string;
}

/** What the browser's proxy holds for boxd: the private sites it may open, and the last refusals, numbered, so an action can ask for the ones made while it ran. */
export class BrowserEgress {
  private next = 1;
  private readonly recent: Refusal[] = [];
  add(refusal: Omit<Refusal, "seq">): void {
    this.recent.push({ ...refusal, seq: this.next++ });
    if (this.recent.length > 50) this.recent.shift();
  }
  mark(): number {
    return this.next;
  }
  /**
   * The installation's private sites the browser may open (browser-sites.ts), as the host last sent
   * them with a browser action (`browserSites` on the request): held in memory only, so a daemon that
   * restarted opens none until the next action says which. Never from the box's disk, which an agent
   * can write.
   */
  sites: readonly string[] = [];

  /** Runs a browser action — taking the sites it carries — and puts what the browser was refused meanwhile on its result, or on its error. */
  async browse<T extends { note?: string }>(body: { call?: string; browserSites?: unknown }, run: () => Promise<T>): Promise<T> {
    if (Array.isArray(body.browserSites)) this.sites = browserSites(body.browserSites);
    return this.noted(body.call, run);
  }

  /** Runs a browser action and puts what the browser was refused meanwhile on its result, or on its error. */
  async noted<T extends { note?: string }>(call: string | undefined, run: () => Promise<T>): Promise<T> {
    const mark = this.mark();
    try {
      const result = await run();
      const note = refusalNote(this.since(mark, call));
      return note === undefined ? result : { ...result, note: [result.note, note].filter(Boolean).join(" ") };
    } catch (error) {
      const note = refusalNote(this.since(mark, call));
      if (note !== undefined && error instanceof Error) error.message = `${error.message}. ${note}`;
      throw error;
    }
  }
  /** Made since `mark`, by the action `call` names when it names one: two desktops browsing at once each hear their own. */
  since(mark: number, call?: string): Refusal[] {
    return this.recent.filter(refusal => refusal.seq >= mark && (call === undefined || refusal.call === undefined || refusal.call === call));
  }
}

/** The sentence an action's result carries for what the browser was refused while it ran. */
export function refusalNote(refusals: readonly Refusal[]): string | undefined {
  if (refusals.length === 0) return undefined;
  const shown = [...new Set(refusals.map(refusal => refusal.detail))].slice(0, 3);
  return (
    `Not opened: ${shown.join(". ")}. The browser in this box does not open this machine, the cloud metadata ` +
    "service, or a private network an Admin has not listed, and nothing was sent there."
  );
}

export interface BoxEgressOptions {
  relay: string | undefined;
  token: string;
  /** Whether this box has a desktop, and so a browser. */
  browser: boolean;
  boxdPorts: readonly number[];
  calls: { resolve(credential: string | undefined): string | undefined };
  /** The cluster's API server as the pod is told it (`KUBERNETES_SERVICE_HOST`), when in one. */
  clusterApi?: string;
  log: (line: string) => void;
}

/** The default gateway, from the kernel's routing table: on Docker the bridge's address, which is the host. Undefined off Linux. */
export function defaultGateway(table: () => string = () => readFileSync("/proc/net/route", "utf8")): string | undefined {
  let text: string;
  try { text = table(); } catch { return undefined; }
  for (const line of text.split("\n").slice(1)) {
    const [, destination, gateway] = line.trim().split(/\s+/);
    if (destination !== "00000000" || gateway === undefined || !/^[0-9A-F]{8}$/i.test(gateway)) continue;
    // Little-endian hex: 0101A8C0 is 192.168.1.1.
    return [6, 4, 2, 0].map(at => String(Number.parseInt(gateway.slice(at, at + 2), 16))).join(".");
  }
  return undefined;
}

/** Starts what this box needs; `agentsPort` is set when the agents' proxy is up. */
export function startBoxEgress(options: BoxEgressOptions): { agentsPort: number | undefined; browser: BrowserEgress } {
  const traffic = new BrowserEgress();
  const started = (server: Server, what: string) =>
    // Not fatal: a port another daemon holds leaves this one without that proxy, said in the log.
    server.on("error", error => options.log(`${what} proxy not started: ${error.message}`));
  let agentsPort: number | undefined;
  if (options.relay) {
    try {
      started(startEgressProxy({ relay: options.relay, token: options.token, calls: options.calls, log: options.log }), "egress");
      agentsPort = EGRESS_PROXY_PORT;
    } catch (error) {
      options.log(`egress proxy not started: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (options.browser) {
    try {
      const proxy = startEgressProxy({
        ...(options.relay ? { relay: options.relay } : {}),
        token: options.token,
        port: BROWSER_PORT,
        class: "browser",
        calls: options.calls,
        refusedLocal: port => refusedLocalPort(port, options.boxdPorts),
        sites: () => traffic.sites,
        never: () => [defaultGateway(), options.clusterApi].filter((address): address is string => address !== undefined && address !== ""),
        onRefused: refusal => traffic.add(refusal),
        log: options.log,
      });
      started(proxy, "browser egress");
    } catch (error) {
      options.log(`browser egress proxy not started, so the browser has no network: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { agentsPort, browser: traffic };
}
