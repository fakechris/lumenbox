import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { Installation } from "../host/installation.ts";
import { apiError } from "./api-error.ts";
import { pairingRelay, phoneRelayFor, startPhoneRelay, type PhoneRelayDeps } from "./phone-relay.ts";

const privateIp = new BlockList();
privateIp.addSubnet("10.0.0.0", 8);
privateIp.addSubnet("172.16.0.0", 12);
privateIp.addSubnet("192.168.0.0", 16);

export function localNetworks(interfaces = networkInterfaces()) {
  return Object.entries(interfaces).flatMap(([name, addresses]) => {
    // Wi-Fi and wired interfaces, not tunnels, Docker bridges or public IPs.
    if (!/^(?:en\w+|eth\d+|wl\w+)$/.test(name)) return [];
    return (addresses ?? []).flatMap(({ family, internal, address, cidr }) => {
      if (internal || family !== "IPv4" || !privateIp.check(address) || !cidr) return [];
      const prefix = Number(cidr.split("/")[1]);
      if (!Number.isInteger(prefix) || prefix < 1 || prefix > 30) return [];
      const peers = new BlockList();
      peers.addSubnet(address, prefix);
      return [{ name, address, prefix, allows: (ip: string) => isIPv4(ip) && privateIp.check(ip) && peers.check(ip) }];
    });
  });
}

type Binding = { name: string; address: string; prefix: number; port: number };
type Options = Omit<PhoneRelayDeps, "relayUrl"> & {
  installation(): Installation;
  desktopLocal: boolean;
  publicUrl(): string | undefined;
  networks?: typeof localNetworks;
};

export async function phoneAccess(address: string | undefined, options: Options) {
  const { installation, desktopLocal, publicUrl, networks = localNetworks, ...deps } = options;
  let relay = phoneRelayFor(installation().mode, address, deps);
  const path = join(deps.home, "phone-lan.json");
  const eligible = () => desktopLocal && installation().mode === "single-machine" && !address && !publicUrl()?.trim();
  let saved: Binding | undefined;
  if (eligible()) {
    try {
      const value: Binding = JSON.parse(readFileSync(path, "utf8"));
      if (Number.isInteger(value.port) && value.port >= 1024 && value.port <= 65535) saved = value;
    } catch { /* No valid consent. */ }
  }
  const current = () => saved && networks().find(n => n.address === saved?.address && n.name === saved.name && n.prefix === saved.prefix);
  const active = () => !!saved && !!relay && eligible() && !!current();
  let stopped = false;
  const stop = async () => {
    const previous = relay;
    relay = undefined;
    await previous?.close();
  };

  async function open(restore: boolean) {
    if (active()) return;
    await stop();
    const previous = current();
    const network = previous ?? (restore ? undefined : networks()[0]);
    if (!network || !eligible() || stopped) return apiError("phone-lan-network");
    const next = startPhoneRelay(deps);
    try {
      const url = await next.listen({
        directListenHost: network.address, directListenPort: previous ? saved!.port : 0,
        allowDirectPeer: ip => active() && network.allows(ip),
      });
      if (!eligible() || stopped) throw new Error("Phone access stopped");
      const { name, address, prefix } = network;
      const binding = { name, address, prefix, port: Number(new URL(url).port) };
      if (!restore) {
        writeFileSync(path + ".tmp", JSON.stringify(binding), { mode: 0o600 });
        renameSync(path + ".tmp", path);
      }
      saved = binding;
      relay = next;
      return;
    } catch {
      await next.close();
      return apiError("phone-lan-start");
    }
  }

  if (saved) {
    try {
      if (await open(true)) deps.log("Phone LAN access unavailable; retry in Phones");
    } catch { deps.log("Could not restore phone access; retry in Phones"); }
  }
  let queue = Promise.resolve();
  function change(enabled: boolean) {
    const operation = queue.then(async () => {
      if (!eligible() || stopped) return apiError("phone-lan-start");
      if (enabled) return open(false);
      await stop();
      rmSync(path, { force: true });
      saved = undefined;
      return;
    }).catch(() => apiError("phone-lan-start"));
    queue = operation.then(() => {});
    return operation;
  }
  const watch = desktopLocal && !address ? setInterval(() => {
    if (saved && relay && !active()) void stop();
  }, 5000).unref() : undefined;
  return {
    pairing() {
      const { mode, ownerId } = installation();
      const lan = eligible() && ownerId ? { ownerId, state: saved ? active() ? "on" : "offline" : "off", change } : undefined;
      return { relay: pairingRelay(saved && !active() ? undefined : relay, mode), ...(lan ? { lan } : {}) };
    },
    get relay() { return relay; },
    async close() {
      stopped = true;
      clearInterval(watch);
      await queue;
      await stop();
    },
  };
}
