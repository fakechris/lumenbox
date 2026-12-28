import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isLoopbackPeer } from "../egress/loopback.ts";
import type { Installation } from "../host/installation.ts";
import {
  buildDirectUrls,
  type DirectNetwork,
  localNetworks,
  type MdnsAdvertiser,
  normalizeRemoteIp,
  readTailscaleMagicDns,
  startMdnsAdvertiser,
  tailscaleNetworks,
} from "../mobile-relay/direct-discovery.ts";
import { apiError } from "./api-error.ts";
import { pairingRelay, phoneRelayFor, startPhoneRelay, type PhoneRelay, type PhoneRelayDeps } from "./phone-relay.ts";

export { localNetworks };

type Binding = { name: string; address: string; prefix: number; port: number };
type Options = Omit<PhoneRelayDeps, "relayUrl"> & {
  installation(): Installation;
  desktopLocal: boolean;
  publicUrl(): string | undefined;
  networks?: typeof localNetworks;
  tailscale?: (magicDns?: string) => DirectNetwork[];
  readMagicDns?: () => Promise<string | undefined>;
  mdns?: typeof startMdnsAdvertiser;
  watchIntervalMs?: number;
};

function bindHostOf(nets: readonly DirectNetwork[]): string {
  return nets.length > 0 && nets.every(n => isLoopbackPeer(n.address)) ? nets[0]!.address : "0.0.0.0";
}

function hasLanNetwork(nets: readonly DirectNetwork[]): boolean {
  return nets.some(n => n.kind !== "tailscale");
}

function sameBinding(a: Binding | undefined, b: Binding): boolean {
  return a !== undefined && a.name === b.name && a.address === b.address && a.prefix === b.prefix && a.port === b.port;
}

export async function phoneAccess(address: string | undefined, options: Options) {
  const {
    installation,
    desktopLocal,
    publicUrl,
    networks = localNetworks,
    tailscale = options.networks ? () => [] : (magicDns?: string) => tailscaleNetworks(undefined, magicDns),
    readMagicDns = options.networks ? async () => undefined : () => readTailscaleMagicDns(),
    mdns = options.networks ? () => ({ stop() {} }) : startMdnsAdvertiser,
    watchIntervalMs = 5_000,
    ...deps
  } = options;

  let relay: PhoneRelay | undefined = phoneRelayFor(installation().mode, address, deps);
  const path = join(deps.home, "phone-lan.json");
  const lanEligible = () => desktopLocal && installation().mode === "single-machine" && !address && !publicUrl()?.trim();
  const relayDirectEligible = () => desktopLocal && installation().mode === "single-machine" && !!relay && !!address;

  let saved: Binding | undefined;
  if (lanEligible()) {
    try {
      const value: Binding = JSON.parse(readFileSync(path, "utf8"));
      if (Number.isInteger(value.port) && value.port >= 1024 && value.port <= 65535) saved = value;
    } catch { /* No valid consent. */ }
  }

  let cachedMagicDns: string | undefined;
  let currentNets: DirectNetwork[] = [];
  let directBindHost: string | undefined;
  let advertiser: MdnsAdvertiser | undefined;
  let advertisedPort: number | undefined;
  let stopped = false;

  const stopMdns = () => {
    advertiser?.stop();
    advertiser = undefined;
    advertisedPort = undefined;
  };

  const syncMdns = (port: number | undefined, routeId: string | undefined, nets: readonly DirectNetwork[]) => {
    const shouldAdvertise = !stopped && port !== undefined && routeId !== undefined && hasLanNetwork(nets);
    if (!shouldAdvertise) {
      stopMdns();
      return;
    }
    if (advertiser && advertisedPort === port) return;
    stopMdns();
    advertiser = mdns({ port, routeId, log: deps.log });
    advertisedPort = port;
  };

  const collectNetworks = async (): Promise<DirectNetwork[]> => {
    const lan = networks();
    const rawTs = tailscale(cachedMagicDns);
    if (rawTs.length > 0) {
      cachedMagicDns = await readMagicDns().catch(() => cachedMagicDns);
    } else {
      cachedMagicDns = undefined;
    }
    return [...lan, ...tailscale(cachedMagicDns)];
  };

  const allowDirectPeer = (remoteAddress: string, localAddress?: string): boolean => {
    if (stopped || currentNets.length === 0) return false;
    if (!lanEligible() && !relayDirectEligible()) return false;
    const remote = normalizeRemoteIp(remoteAddress);
    const local = normalizeRemoteIp(localAddress);
    return currentNets.some(n => {
      if (local && !isLoopbackPeer(n.address) && n.address !== local) return false;
      return n.allows(remote);
    });
  };

  const activeLan = () => !!saved && !!relay && lanEligible() && currentNets.length > 0 && relay.directPort() !== undefined;

  const persistBinding = (binding: Binding) => {
    writeFileSync(path + ".tmp", JSON.stringify(binding), { mode: 0o600 });
    renameSync(path + ".tmp", path);
  };

  const stopLan = async () => {
    stopMdns();
    currentNets = [];
    directBindHost = undefined;
    const previous = relay;
    relay = undefined;
    await previous?.close();
  };

  async function openLan(restore: boolean) {
    if (activeLan()) return;
    await stopLan();
    const nets = await collectNetworks();
    if (nets.length === 0 || !lanEligible() || stopped) return apiError("phone-lan-network");
    const primary = (saved && nets.find(n => n.address === saved!.address && n.name === saved!.name && n.prefix === saved!.prefix)) ?? nets[0]!;
    const bindHost = bindHostOf(nets);
    const preferredPort = saved?.port ?? 0;
    const next = startPhoneRelay(deps);
    currentNets = nets;
    try {
      let url: string;
      try {
        url = await next.listen({ directListenHost: bindHost, directListenPort: preferredPort, allowDirectPeer });
      } catch (err) {
        if (preferredPort === 0) throw err;
        url = await next.listen({ directListenHost: bindHost, directListenPort: 0, allowDirectPeer });
      }
      if (!lanEligible() || stopped) throw new Error("Phone access stopped");
      const port = Number(new URL(url).port);
      const binding: Binding = { name: primary.name, address: primary.address, prefix: primary.prefix, port };
      if (!restore || !sameBinding(saved, binding)) persistBinding(binding);
      saved = binding;
      relay = next;
      directBindHost = bindHost;
      const urls = buildDirectUrls(nets, port);
      next.setDirectCandidates(urls);
      syncMdns(port, next.routeId, nets);
      return;
    } catch {
      currentNets = [];
      directBindHost = undefined;
      stopMdns();
      await next.close();
      return apiError("phone-lan-start");
    }
  }

  async function syncRelayDirect() {
    if (!relayDirectEligible() || !relay || stopped) return;
    const nets = await collectNetworks();
    if (nets.length === 0) {
      currentNets = [];
      directBindHost = undefined;
      stopMdns();
      relay.setDirectCandidates([]);
      await relay.stopDirect();
      return;
    }
    const nextBindHost = bindHostOf(nets);
    if (relay.directPort() !== undefined && directBindHost !== nextBindHost) {
      stopMdns();
      await relay.stopDirect();
      directBindHost = undefined;
    }
    currentNets = nets;
    if (relay.directPort() === undefined) {
      try {
        await relay.listen({ directListenHost: nextBindHost, directListenPort: 0, allowDirectPeer });
        directBindHost = nextBindHost;
      } catch (err) {
        currentNets = [];
        deps.log(`phone direct: could not start local listener (${err instanceof Error ? err.message : String(err)})`);
        return;
      }
    }
    const port = relay.directPort();
    if (port === undefined) return;
    relay.setDirectCandidates(buildDirectUrls(nets, port));
    syncMdns(port, relay.routeId, nets);
  }

  async function syncLan() {
    if (!saved || !lanEligible() || stopped) return;
    const nets = await collectNetworks();
    if (nets.length === 0) {
      if (relay) await stopLan();
      return;
    }
    if (!relay || relay.directPort() === undefined || directBindHost !== bindHostOf(nets)) {
      await openLan(true);
      return;
    }
    currentNets = nets;
    const port = relay.directPort()!;
    const primary = nets.find(n => n.address === saved!.address && n.name === saved!.name && n.prefix === saved!.prefix) ?? nets[0]!;
    const binding: Binding = { name: primary.name, address: primary.address, prefix: primary.prefix, port };
    if (!sameBinding(saved, binding)) {
      try {
        persistBinding(binding);
        saved = binding;
      } catch { /* Keep serving on the active listener even if disk save fails transiently. */ }
    }
    relay.setDirectCandidates(buildDirectUrls(nets, port));
    syncMdns(port, relay.routeId, nets);
  }

  if (saved) {
    try {
      if (await openLan(true)) deps.log("Phone LAN access unavailable; retry in Phones");
    } catch { deps.log("Could not restore phone access; retry in Phones"); }
  } else if (relayDirectEligible()) {
    await syncRelayDirect();
  }

  let queue = Promise.resolve();
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const operation = queue.then(fn);
    queue = operation.then(() => {}, () => {});
    return operation;
  };

  function change(enabled: boolean) {
    return enqueue(async () => {
      if (!lanEligible() || stopped) return apiError("phone-lan-start");
      if (enabled) return openLan(false);
      await stopLan();
      rmSync(path, { force: true });
      saved = undefined;
      return;
    }).catch(() => apiError("phone-lan-start"));
  }

  const refresh = () => enqueue(async () => {
    if (stopped) return;
    if (address) await syncRelayDirect();
    else if (saved) await syncLan();
  });

  const watch = desktopLocal ? setInterval(() => {
    void refresh();
  }, watchIntervalMs).unref() : undefined;

  return {
    pairing() {
      const { mode, ownerId } = installation();
      const lan = lanEligible() && ownerId ? { ownerId, state: saved ? activeLan() ? "on" : "offline" : "off", change } : undefined;
      return { relay: pairingRelay(saved && !activeLan() ? undefined : relay, mode), ...(lan ? { lan } : {}) };
    },
    refresh,
    get relay() { return relay; },
    async close() {
      stopped = true;
      clearInterval(watch);
      await queue;
      stopMdns();
      currentNets = [];
      const previous = relay;
      relay = undefined;
      await previous?.close();
    },
  };
}
