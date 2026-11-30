/**
 * What no allow list can switch on (INV-1224): the cloud metadata addresses in every spelling
 * a request might use, the host itself except its explicit channels, and nothing else.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { hardDenied } from "./hard-deny.ts";

const channels = { channelPorts: [7777, 8790] };

test("cloud metadata is refused in every spelling, on every port", () => {
  for (const host of ["169.254.169.254", "169.254.170.2", "metadata.google.internal", "METADATA.GOOGLE.INTERNAL.", "metadata", "fd00:ec2::254", "[fd00:ec2::254]"]) {
    assert.equal(hardDenied(host, 80, channels), "cloud metadata address", host);
    assert.equal(hardDenied(host, 7777, channels), "cloud metadata address", `${host} even on a channel port`);
  }
});

test("the host is refused except on its explicit channels", () => {
  for (const host of ["127.0.0.1", "127.1.2.3", "localhost", "host.docker.internal", "host.lima.internal", "gateway.docker.internal", "0.0.0.0", "::1", "[::1]"]) {
    assert.equal(hardDenied(host, 7777, channels), undefined, `${host}:7777 is the web port`);
    assert.equal(hardDenied(host, 8790, channels), undefined, `${host}:8790 is the relay`);
    assert.match(hardDenied(host, 11434, channels) ?? "", /host port 11434 is not an explicit channel \(channels: 7777, 8790\)/, host);
    assert.match(hardDenied(host, 3306, channels) ?? "", /host port 3306/, host);
  }
  assert.match(hardDenied("127.0.0.1", 22, { channelPorts: [] }) ?? "", /channels: none/);
});

test("anything else is left to the allow list", () => {
  for (const host of ["example.com", "api.anthropic.com", "10.0.0.5", "192.168.1.9", "169.253.1.1", "1.169.254.1", "fe80::1"]) {
    assert.equal(hardDenied(host, 443, channels), undefined, host);
  }
});

test("the relay's flags: host ports from --host-ports, else the web port; lists split on commas", async () => {
  const { relayOptionsFromFlags } = await import("./relay-cli.ts");
  const flags = (entries: Record<string, string>) => new Map<string, unknown>(Object.entries(entries));
  assert.deepEqual(relayOptionsFromFlags(flags({}), { AGENTBOX_PORT: "7780" }), { channelPorts: [7780] });
  assert.deepEqual(relayOptionsFromFlags(flags({}), {}), { channelPorts: [7777] });
  assert.deepEqual(relayOptionsFromFlags(flags({ "--host-ports": "7777, 9000,x", "--allow": "a.com, *.b.com", "--port": "8791", "--host": "0.0.0.0", "--events": "/tmp/e.jsonl" }), {}), {
    port: 8791, host: "0.0.0.0", allow: ["a.com", "*.b.com"], channelPorts: [7777, 9000], eventsPath: "/tmp/e.jsonl",
  });
});

test("the browser's class refuses every inside address, by name, literal or answer; an operator's name excepts a private address and nothing else (INV-2368)", async () => {
  const { browserDenied } = await import("./hard-deny.ts");
  for (const [host, answers, reason] of [
    ["127.0.0.1", [], /127\.0\.0\.1 is this machine|the machine the box runs on/],
    ["[::ffff:7f00:1]", [], /127\.0\.0\.1 is this machine/],
    ["host.docker.internal", [], /the machine the box runs on/],
    ["metadata.google.internal", [], /cloud metadata address/],
    ["169.254.169.254", [], /169\.254\.169\.254 is link-local, where cloud instances keep their credentials/],
    ["[::ffff:a9fe:a9fe]", [], /169\.254\.169\.254 is link-local/],
    ["[fd00:ec2::254]", [], /fd00:ec2::254 is a cloud metadata address/],
    ["10.0.0.5", [], /10\.0\.0\.5 is a private network/],
    ["[fd12::1]", [], /fd12::1 is a private network/],
    ["[fe80::1]", [], /fe80::1 is link-local/],
    ["100.64.0.1", [], /carrier-internal/],
    ["0.0.0.0", [], /0\.0\.0\.0 is unspecified/],
    ["kubernetes.default.svc", [], /the cluster's API server/],
    ["example.com", ["93.184.216.34", "192.168.1.9"], /example\.com resolves to 192\.168\.1\.9, which is a private network/],
    ["example.com", ["::ffff:c0a8:101"], /resolves to 192\.168\.1\.1/],
    ["example.com", ["64:ff9b::a9fe:a9fe"], /link-local/],
  ] as const) {
    assert.match(browserDenied(host, answers) ?? "", reason, `${host} → ${answers.join(",")}`);
  }
  assert.equal(browserDenied("example.com", ["93.184.216.34"]), undefined);
  assert.equal(browserDenied("intranet.example", ["10.0.0.5"], { allow: () => true }), undefined, "named by the operator");
  assert.equal(browserDenied("10.0.0.5", [], { allow: () => true }), undefined);
  for (const answer of ["127.0.0.1", "169.254.169.254", "fd00:ec2::254", "fe80::1", "0.0.0.0"]) {
    assert.ok(browserDenied("intranet.example", [answer], { allow: () => true }) !== undefined, `${answer} even when named`);
  }
});
