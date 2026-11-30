/**
 * The network for commands on this computer (本机), where no egress relay is configured (INV-2391,
 * INV-2394 decision 3).
 *
 * Every process an agent starts on the person's own machine — a command (`local_run`, `RunOnHost`),
 * a stdio MCP server, the native-environment daemon's commands — runs under the OS sandbox, whose
 * only network is a loopback port: the egress proxy, which hands each connection to a relay. The
 * relay used to exist only when an operator configured one (`AGENTBOX_EGRESS_RELAY`), which a
 * desktop install never does; so every such command had no network at all, `git push` and
 * `npm install` included, and nothing said why.
 *
 * Now a personal installation with no relay configured runs one itself, on loopback, in the server
 * process (egress/relay.ts, the same relay `agentbox egress relay` starts), with one box:
 * `this-computer`. What that box may reach is the one list of sites commands on this computer may
 * reach — the `egressHosts` of the bundle named `this-computer`, which Settings → 本机 edits, or
 * `DEFAULT_HOSTS` until the person has. An empty list reaches nothing (`NOTHING`): the relay reads
 * an empty list as "anywhere", which on someone's own machine is not what an empty list means.
 * Cloud metadata addresses and this machine's own ports stay refused whatever the list says
 * (egress/hard-deny.ts).
 */

import { randomBytes } from "node:crypto";
import type { AddressInfo, Server } from "node:net";
import { startEgressRelay } from "../egress/relay.ts";
import type { BundleStore } from "./bundles.ts";
import { type HostEgress, startHostEgress } from "./host-egress.ts";
import { THIS_COMPUTER_BOX } from "./this-computer.ts";

/**
 * Until the person edits the list: package registries and the code host, which is what `npm install`,
 * `pip install`, `git clone`/`push` and `gh` reach. Nothing else; the person adds what their work needs.
 */
export const DEFAULT_HOSTS: readonly string[] = [
  "registry.npmjs.org", "pypi.org", "files.pythonhosted.org", "github.com", "api.github.com", "codeload.github.com", "objects.githubusercontent.com",
];

/** A pattern no request can match: the global list, so the box's own list is the whole of what is reachable. */
export const NOTHING = "nothing.invalid";

/** The bundle holding the list, attached to this computer's box; the same name as the box. */
export const THIS_COMPUTER_BUNDLE = THIS_COMPUTER_BOX;

/** The sites commands on this computer may reach, now. */
export function thisComputerHosts(bundles: Pick<BundleStore, "get"> | undefined): string[] {
  const own = bundles?.get(THIS_COMPUTER_BUNDLE)?.egressHosts;
  return own !== undefined ? [...own] : [...DEFAULT_HOSTS];
}

/** A host as the list keeps it: a name or `*.name`, optionally `:port`, lower case; undefined when it is not one. */
export function hostEntry(raw: string): string | undefined {
  const value = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  return /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:[0-9]{1,5})?$/.test(value) && value !== NOTHING ? value : undefined;
}

export interface LocalRelay {
  /** host:port, for the proxies (AGENTBOX_EGRESS_RELAY's form). */
  relay: string;
  /** This computer's box token: what its proxies present. */
  token: string;
  close(): void;
}

/** The relay for this computer, listening on loopback. `hosts` is read on each connection, so an edit is seen at once. */
export function startLocalRelay(hosts: () => readonly string[], log: (line: string) => void): Promise<LocalRelay> {
  const token = randomBytes(24).toString("hex");
  const box = { name: THIS_COMPUTER_BOX, token, get allow() { return hosts(); } };
  return new Promise((resolve, reject) => {
    let server: Server;
    try {
      // The relay's own token is never handed to anyone: only this computer's box token is.
      server = startEgressRelay({ token: randomBytes(24).toString("hex"), port: 0, host: "127.0.0.1", allow: [NOTHING], boxes: [box], log: line => log(`this computer's relay: ${line}`) });
    } catch (error) {
      reject(error);
      return;
    }
    server.once("error", reject);
    // The web server keeps the process alive; this does not on its own (a test's server closes and its process ends).
    server.once("listening", () => {
      server.unref();
      resolve({ relay: `127.0.0.1:${(server.address() as AddressInfo).port}`, token, close: () => server.close() });
    });
  });
}

/**
 * The relay host processes use, and their proxy: the configured one when there is one, as before;
 * on a personal desktop install without one, this computer's own (`startLocalRelay`); otherwise none,
 * and then they have no network, as before.
 */
type Relayed = { relay: string; token: string; close?: () => void } | undefined;

export interface HostNetworkInput {
  configured: { relay: string; token: string } | undefined;
  personal: boolean;
  hosts: () => readonly string[];
  log: (line: string) => void;
}

export function hostNetwork(input: HostNetworkInput): { relay: Promise<Relayed>; egress: Promise<HostEgress | undefined> } {
  const own = (): Promise<Relayed> => startLocalRelay(input.hosts, input.log).catch((error: unknown) => {
    input.log(`this computer's relay: not started (${error instanceof Error ? error.message : String(error)}); commands on this computer have no network`);
    return undefined;
  });
  const relay: Promise<Relayed> = input.configured !== undefined ? Promise.resolve(input.configured) : input.personal ? own() : Promise.resolve(undefined);
  const egress = relay.then(found => found === undefined ? undefined : startHostEgress({ ...found, log: input.log }).catch((error: unknown) => {
    input.log(`host egress: not started (${error instanceof Error ? error.message : String(error)}); host processes have no network`);
    return undefined;
  }));
  return { relay, egress };
}

/** Replaces the list of sites (Settings → 本机): the bundle named `this-computer`, made and attached to this computer's box the first time. */
export function setThisComputerHosts(bundles: BundleStore, hosts: readonly string[]): void {
  const unique = [...new Set(hosts)];
  const others = bundles.list().filter(bundle => bundle.id !== THIS_COMPUTER_BUNDLE);
  const own = bundles.get(THIS_COMPUTER_BUNDLE) ?? { id: THIS_COMPUTER_BUNDLE, name: THIS_COMPUTER_BUNDLE, secretIds: [] };
  const { defaults, boxes } = bundles.attachments();
  const attached = boxes[THIS_COMPUTER_BOX] ?? [];
  bundles.save({ bundles: [...others, { ...own, egressHosts: unique }], defaults, boxes: { ...boxes, [THIS_COMPUTER_BOX]: attached.includes(THIS_COMPUTER_BUNDLE) ? attached : [...attached, THIS_COMPUTER_BUNDLE] } });
}
