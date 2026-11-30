/**
 * The private sites the sandbox's browser may open (INV-2368): what an entry may be, what it lets
 * through, and what no entry — not even 0.0.0.0/0 — reaches.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { browserSiteEntry, browserSites, policyBlocks, siteAllows } from "./browser-sites.ts";
import { browserDenied } from "./hard-deny.ts";

test("an entry is an exact name, an address or a CIDR; what could only ever be this machine, metadata or the host is refused", () => {
  for (const [raw, entry] of [
    ["Intranet.Example.COM.", "intranet.example.com"], ["https://intranet.example.com/", "intranet.example.com"],
    ["10.20.0.5", "10.20.0.5"], ["[fd12::5]", "fd12::5"], ["10.20.0.7/16", "10.20.0.0/16"], ["0.0.0.0/0", "0.0.0.0/0"], ["::/0", "::/0"], ["fd12:0:0:0::/48", "fd12::/48"],
  ] as const) assert.deepEqual(browserSiteEntry(raw), { ok: true, entry }, raw);
  for (const raw of ["*.example.com", "example.com:8080", "", "a b", "10.0.0.0/33", "intranet/x", "http://x/y"]) assert.deepEqual(browserSiteEntry(raw), { ok: false, reason: "not-a-site" }, raw);
  for (const raw of ["127.0.0.1", "127.0.0.0/8", "169.254.169.254", "169.254.0.0/16", "169.254.1.0/24", "fd00:ec2::254", "fe80::1", "::1", "0.0.0.0", "::ffff:169.254.169.254", "224.0.0.1",
    "localhost", "foo.localhost", "host.docker.internal", "gateway.docker.internal", "metadata.google.internal", "kubernetes.default.svc"]) {
    assert.deepEqual(browserSiteEntry(raw), { ok: false, reason: "never" }, raw);
  }
  assert.deepEqual(browserSites(["10.0.0.5", "10.0.0.5", "*.x", 7, "intranet.example"]), ["10.0.0.5", "intranet.example"], "cleaned: once each, invalid dropped");
});

test("a listed name admits what it resolves to; a listed CIDR the addresses in it, in either spelling", () => {
  const sites = ["intranet.example", "10.20.0.0/16", "fd12::/48"];
  assert.equal(siteAllows("Intranet.Example.", "192.168.9.9", sites), true);
  assert.equal(siteAllows("other.example", "10.20.3.4", sites), true);
  assert.equal(siteAllows("other.example", "::ffff:10.20.3.4", sites), true);
  assert.equal(siteAllows("other.example", "fd12::9", sites), true);
  assert.equal(siteAllows("other.example", "10.21.0.1", sites), false);
  assert.equal(siteAllows("other.example", "10.20.3.4", []), false);
});

test("no list reaches loopback, link-local, metadata, the gateway or the cluster API — even 0.0.0.0/0 and ::/0", () => {
  const everything = ["0.0.0.0/0", "::/0"];
  const allowance = { allow: (address: string) => siteAllows("x.example", address, everything), never: ["172.17.0.1", "10.96.0.1"] };
  assert.equal(browserDenied("x.example", ["10.0.0.5"], allowance), undefined, "a private address the list admits");
  assert.equal(browserDenied("x.example", ["100.64.1.1"], allowance), undefined, "carrier-internal too");
  for (const answer of ["169.254.169.254", "::ffff:a9fe:a9fe", "fd00:ec2::254", "fe80::1", "127.0.0.1", "::1", "0.0.0.0", "172.17.0.1", "10.96.0.1", "64:ff9b::a9fe:a9fe"]) {
    assert.ok(browserDenied("x.example", [answer], allowance) !== undefined, answer);
  }
  for (const host of ["host.docker.internal", "metadata.google.internal", "kubernetes.default.svc", "localhost"]) assert.ok(browserDenied(host, [], allowance) !== undefined, host);
  assert.match(browserDenied("x.example", ["10.0.0.5"]) ?? "", /private network; an Admin can allow it in Settings → Sandboxes → Private sites the browser may open/, "the refusal names the setting");
  assert.doesNotMatch(browserDenied("x.example", ["169.254.169.254"]) ?? "", /an Admin can allow/, "and only where the setting could help");
});

test("on a cluster the list becomes ipBlocks: names are not carried, never-ranges inside a CIDR are excepted", () => {
  assert.deepEqual(policyBlocks(["intranet.example", "10.20.0.5", "10.20.0.0/16"]), [{ cidr: "10.20.0.5/32" }, { cidr: "10.20.0.0/16" }]);
  const [v4, v6] = policyBlocks(["0.0.0.0/0", "::/0"]);
  assert.deepEqual(v4, { cidr: "0.0.0.0/0", except: ["0.0.0.0/8", "127.0.0.0/8", "169.254.0.0/16", "224.0.0.0/3"] });
  assert.deepEqual(v6?.except, ["::/128", "::1/128", "fe80::/10", "ff00::/8", "fd00:ec2::254/128"]);
});
