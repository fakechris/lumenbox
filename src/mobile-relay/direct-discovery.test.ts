import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import {
  buildDirectUrls,
  isAllowedDirectCandidateUrl,
  localNetworks,
  normalizeMagicDnsName,
  normalizeRemoteIp,
  readTailscaleMagicDns,
  startMdnsAdvertiser,
  tailscaleNetworks,
} from "./direct-discovery.ts";

test("direct discovery classifies LAN, Tailscale/MagicDNS, and filters unsafe direct candidate URLs", async () => {
  const iface = (address: string, cidr = `${address}/24`) => [
    { address, netmask: "255.255.255.0", family: "IPv4" as const, mac: "", internal: false, cidr },
  ];
  const lan = localNetworks({
    en0: iface("192.168.7.4"),
    utun3: iface("100.88.1.9", "100.88.1.9/32"),
    utun1: iface("10.1.1.1"),
    en1: iface("203.0.113.1"),
  });
  assert.deepEqual(lan.map(n => n.address), ["192.168.7.4"]);
  assert.ok(lan[0]!.allows("::ffff:192.168.7.22"));
  assert.ok(!lan[0]!.allows("::ffff:192.168.8.22"));

  const ts = tailscaleNetworks(
    {
      en0: iface("192.168.7.4"),
      utun3: iface("100.88.1.9", "100.88.1.9/32"),
      utun1: iface("10.1.1.1"),
    },
    "My-Mac.Tail1234.ts.net.",
  );
  assert.equal(ts.length, 1);
  assert.equal(ts[0]!.magicDns, "my-mac.tail1234.ts.net");
  assert.ok(ts[0]!.allows("100.99.2.3"));
  assert.ok(ts[0]!.allows("::ffff:100.99.2.3"));
  assert.ok(!ts[0]!.allows("192.168.7.22"));

  assert.deepEqual(buildDirectUrls([...lan, ...ts], 7799), [
    "ws://192.168.7.4:7799/direct",
    "ws://my-mac.tail1234.ts.net:7799/direct",
    "ws://100.88.1.9:7799/direct",
  ]);

  assert.equal(normalizeRemoteIp("::ffff:192.168.1.9%en0"), "192.168.1.9");
  assert.equal(normalizeMagicDnsName("mac.tail1.ts.net."), "mac.tail1.ts.net");
  assert.equal(normalizeMagicDnsName("evil.example.com"), undefined);

  assert.ok(isAllowedDirectCandidateUrl("ws://192.168.1.5:7799/direct"));
  assert.ok(isAllowedDirectCandidateUrl("ws://100.88.1.9:7799/direct"));
  assert.ok(isAllowedDirectCandidateUrl("wss://my-mac.tail1234.ts.net:7799/direct"));
  assert.ok(isAllowedDirectCandidateUrl("ws://studio-mac.local:7799/direct"));
  assert.ok(!isAllowedDirectCandidateUrl("ws://127.0.0.1:7799/direct"));
  assert.ok(isAllowedDirectCandidateUrl("ws://127.0.0.1:7799/direct", { allowLoopback: true }));
  assert.ok(!isAllowedDirectCandidateUrl("ws://203.0.113.10:7799/direct"));
  assert.ok(!isAllowedDirectCandidateUrl("wss://attacker.example.com/direct"));
  assert.ok(!isAllowedDirectCandidateUrl("http://192.168.1.5:7799/direct"));
  assert.ok(!isAllowedDirectCandidateUrl("ws://192.168.1.5:7799/direct?x=1"));

  const dns = await readTailscaleMagicDns(((_cmd: string, _args: readonly string[], _opts: unknown, cb: (err: Error | null, stdout: string) => void) => {
    cb(null, JSON.stringify({ BackendState: "Running", Self: { DNSName: "Studio.Tail9a.ts.net." } }));
  }) as never);
  assert.equal(dns, "studio.tail9a.ts.net");

  const stoppedDns = await readTailscaleMagicDns(((_cmd: string, _args: readonly string[], _opts: unknown, cb: (err: Error | null, stdout: string) => void) => {
    cb(null, JSON.stringify({ BackendState: "Stopped", Self: { DNSName: "Studio.Tail9a.ts.net." } }));
  }) as never);
  assert.equal(stoppedDns, undefined);
});

test("mDNS advertiser registers _lumenbox._tcp with route and path TXT records and stops cleanly", () => {
  const calls: Array<{ cmd: string; args: readonly string[]; killed?: string }> = [];
  const adv = startMdnsAdvertiser({
    port: 54321,
    routeId: "host_abc12345",
    platform: "darwin",
    spawnProcess: ((cmd: string, args: readonly string[]) => {
      const entry: { cmd: string; args: readonly string[]; killed?: string } = { cmd, args };
      calls.push(entry);
      const child = new EventEmitter() as EventEmitter & { kill(sig?: string): void; unref(): void };
      child.kill = (sig?: string) => { entry.killed = sig ?? "SIGTERM"; };
      child.unref = () => {};
      return child;
    }) as never,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.cmd, "/usr/bin/dns-sd");
  assert.deepEqual(calls[0]!.args, [
    "-R",
    "LumenBox-abc12345",
    "_lumenbox._tcp",
    "local",
    "54321",
    "v=1",
    "route=host_abc12345",
    "path=/direct",
  ]);
  adv.stop();
  assert.equal(calls[0]!.killed, "SIGTERM");
});
