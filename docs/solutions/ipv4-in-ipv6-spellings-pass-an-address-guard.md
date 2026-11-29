---
module: src/egress
tags: [ssrf, address-guard, ipv6, url-parser, egress-relay]
problem_type: best-practice
found: 2026-11-29, INV-2363
---
# An IPv4 address written as IPv6 must be judged as the IPv4 address: parse to bytes, never cut a prefix

**Symptom.** `guardUrl("http://[::ffff:7f00:1]:7777/")` and `guardUrl("http://[::ffff:a9fe:a9fe]/")` were allowed, so WebFetch and the host's browser_open check could reach this machine and the cloud metadata service; the egress relay dialled `::ffff:7f00:1` on a port that is not a channel. `0:0:0:0:0:0:0:1` read as public too.

**Cause.** The classifier stripped a leading `::ffff:` and treated the rest as IPv4 only if it had a dot. The WHATWG URL parser rewrites `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]`, so every mapped spelling arrived with a hex tail, and the check then compared IPv6 strings (`=== "::1"`) where several spellings mean the same address. The dotted tricks (`2130706433`, `0177.0.0.1`, `0x7f.0.0.1`, `127.1`, a trailing dot, userinfo) were never the hole: the URL parser canonicalises them to `127.0.0.1` before any check.

**Fix.** `src/egress/address.ts` reads an IPv6 address (after `node:net` `isIP` accepts it) as sixteen bytes and classifies any IPv4 it carries as that IPv4 address when that address is inside: mapped `::ffff:0:0/96`, translated `::ffff:0:0:0/96`, compatible `::/96` (not `::` or `::1`), NAT64 `64:ff9b::/96`, 6to4 `2002::/16`, Teredo `2001::/32` (server and XOR-ed client); `64:ff9b:1::/48` is private. What `isIP` refuses is `malformed`, which the web reader refuses. `plainAddress` returns one spelling per address (mapped as dotted IPv4, other IPv6 as the URL parser's compressed form), so a set such as the relay's metadata names matches `fd00:ec2:0:0:0:0:0:254`. A new door that judges an address calls `forbiddenAddress` / `hardDeniedAddress`; it does not compare strings of its own.

**Verify.** `node --experimental-transform-types --test src/egress/address.test.ts src/egress/relay.test.ts src/host/web.test.ts`: the tables build every spelling of 127.0.0.1, 10/8, 172.16/12, 192.168/16, 169.254.169.254, 100.64/10 and 0.0.0.0 and expect the class, at the classifier, at `guardUrl` with URL strings, and at the relay.
