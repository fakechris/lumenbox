import { test } from "node:test";
import assert from "node:assert/strict";
import { isLoopbackHost, isLoopbackPeer } from "./loopback.ts";

// [input, peer, host, host with subdomains]. Every row says what each question answers, so a
// change to one edge shows as the row that moved.
const TABLE: [string | undefined, boolean, boolean, boolean][] = [
  ["127.0.0.1", true, true, true],
  ["127.0.0.2", true, true, true],
  ["127.255.255.254", true, true, true],
  ["::1", true, true, true],
  ["::ffff:127.0.0.1", true, true, true],
  ["::ffff:7f00:1", true, true, true], // the URL parser's spelling of the line above
  ["[::1]", false, true, true], // a URL's hostname, not an address a socket reports
  ["[::ffff:7f00:1]", false, true, true],
  ["localhost", false, true, true], // a peer is never a name
  ["LOCALHOST", false, true, true],
  ["localhost.", false, false, false], // absolute: may miss the hosts file and reach DNS
  ["foo.localhost", false, false, true], // RFC 6761 §6.3, as only some resolvers implement it
  ["a.b.localhost", false, false, true],
  [".localhost", false, false, false],
  ["localhost.evil.com", false, false, false],
  ["127.evil.com", false, false, false], // a name that starts like an address is still a name
  ["127.0.0.1.nip.io", false, false, false],
  ["evil-localhost", false, false, false],
  ["0.0.0.0", false, false, false], // unspecified: every interface, when bound
  ["::", false, false, false],
  ["[::]", false, false, false],
  ["10.0.0.1", false, false, false],
  ["172.16.0.1", false, false, false],
  ["192.168.1.1", false, false, false],
  ["fc00::1", false, false, false],
  ["::ffff:10.0.0.1", false, false, false],
  ["128.0.0.1", false, false, false],
  ["126.255.255.255", false, false, false],
  ["127.1", false, false, false], // not a literal Node reads; the URL parser normalises it first
  ["0177.0.0.1", false, false, false],
  ["localhost:7777", false, false, false], // a host with a port is not a hostname
  ["127.0.0.1:7777", false, false, false],
  ["[::1]:7777", false, false, false],
  ["relay:device-1", false, false, false], // the phone relay's virtual socket
  ["", false, false, false],
  [undefined, false, false, false],
];

test("loopback is 127/8, ::1 and their mapped forms for a peer; those or localhost for a host", () => {
  for (const [input, peer, host, sub] of TABLE) {
    const row = JSON.stringify(input);
    assert.equal(isLoopbackPeer(input), peer, `peer ${row}`);
    assert.equal(isLoopbackHost(input), host, `host ${row}`);
    assert.equal(isLoopbackHost(input, { subdomains: true }), sub, `host with subdomains ${row}`);
  }
});

test("a URL's hostname is what a host check is given, and the parser's normal forms are covered", () => {
  const hostOf = (url: string) => new URL(url).hostname;
  assert.equal(isLoopbackHost(hostOf("http://[::ffff:127.0.0.1]:8080/")), true, "parsed to [::ffff:7f00:1]");
  assert.equal(isLoopbackHost(hostOf("http://127.1/")), true, "parsed to 127.0.0.1");
  assert.equal(isLoopbackHost(hostOf("http://LocalHost:3000/")), true);
  assert.equal(isLoopbackHost(hostOf("http://localhost.evil.com/")), false);
  assert.equal(isLoopbackHost(hostOf("http://localhost@evil.com/")), false, "userinfo is not the host");
});
