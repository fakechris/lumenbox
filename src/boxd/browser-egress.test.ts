/**
 * The browser's proxy (INV-2368): every stream a page can make the box's browser open — a
 * navigation, a redirect hop, a subresource, a script's fetch, a WebSocket — judged where the name
 * is resolved, and the judged address the one dialled.
 *
 * Hermetic: the "internet" is a loopback server that a fake resolver and a fake dialler stand a
 * public address in for; nothing an inside address names is ever dialled, which `dialled` proves.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, connect, type Server, type Socket } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { headlessFetch } from "./browser-recovery.ts";
import { BrowserEgress, refusalNote, refusedLocalPort } from "./browser-egress.ts";
import { proxiedGet, ProxyRefused } from "../egress/proxied-get.ts";
import { startEgressProxy } from "../egress/proxy.ts";
import { startEgressRelay, type NetworkEvent } from "../egress/relay.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const PUBLIC = "93.184.216.34";

/** A site on loopback: pages, redirects to wherever the test asks, a WebSocket upgrade, and the headers it was sent. */
async function site() {
  const seen: Record<string, string | undefined>[] = [];
  const server = createHttpServer((req, res) => {
    seen.push({ connection: req.headers.connection, host: req.headers.host });
    const to = new URL(req.url ?? "/", "http://x").searchParams.get("to");
    if (to !== null) {
      res.writeHead(302, { location: to });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<title>Site</title><p>hello from the site</p>");
  });
  server.on("upgrade", (_req, socket: Socket) => socket.end("HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n"));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as { port: number }).port, seen };
}

async function listening(server: Server): Promise<number> {
  if (!server.listening) await new Promise<void>(resolve => server.once("listening", resolve));
  return (server.address() as { port: number }).port;
}

/** A raw request through the proxy, for what proxiedGet does not send (an upgrade, a CONNECT left open). */
function raw(port: number, text: string): Promise<string> {
  return new Promise(resolve => {
    let answer = "";
    const socket = connect(port, "127.0.0.1", () => socket.write(text));
    socket.on("data", chunk => {
      answer += chunk.toString();
      if (/\r\n\r\n/.test(answer) && /^HTTP\/1\.1 (101|200)/.test(answer)) socket.end();
    });
    socket.on("close", () => resolve(answer));
    socket.on("error", () => resolve(answer));
  });
}

test("the browser's proxy with no relay: every hop, every resolved answer and every kind of stream is judged in the box, and the judged address is dialled", async () => {
  const { server, port, seen } = await site();
  const dev = createServer(socket => socket.end("HTTP/1.1 200 OK\r\ncontent-length: 7\r\nconnection: close\r\n\r\nmy work"));
  const devPort = await listening(dev.listen(0, "127.0.0.1"));
  let rebinds = 0;
  const answers: Record<string, () => string[]> = {
    "public.example": () => [PUBLIC],
    "inside.example": () => ["10.0.0.5"],
    "metadata.example": () => ["169.254.169.254"],
    "mapped.example": () => ["::ffff:7f00:1"],
    "mixed.example": () => [PUBLIC, "fd12::1"],
    // DNS rebinding: outside the first time it is asked, inside the second.
    "rebind.example": () => [rebinds++ === 0 ? PUBLIC : "127.0.0.1"],
  };
  const looked: string[] = [];
  const dialled: string[] = [];
  const refusals: string[] = [];
  const proxy = startEgressProxy({
    token: "unused-without-a-relay",
    port: 0,
    class: "browser",
    refusedLocal: p => refusedLocalPort(p, [1337]),
    lookup: async host => {
      looked.push(host);
      const found = answers[host];
      if (found === undefined) throw new Error(`ENOTFOUND ${host}`);
      return found().map(address => ({ address, family: address.includes(":") ? 6 : 4 }));
    },
    dial: (address, p) => {
      dialled.push(`${address}:${p}`);
      // The stand-in for the internet: the one public address is the site; the box's loopback is itself.
      if (address === PUBLIC || address === "127.0.0.1" || address === "::1") return connect({ host: "127.0.0.1", port: p });
      throw new Error(`dialled ${address}, which should have been refused`);
    },
    onRefused: refusal => refusals.push(refusal.detail),
  });
  const proxyPort = await listening(proxy);
  const get = (url: string) => headlessFetch(url, (target, headers) => proxiedGet(target, { host: "127.0.0.1", port: proxyPort }, headers));
  const base = `http://public.example:${port}/`;
  const via = (to: string) => `${base}?to=${encodeURIComponent(to)}`;
  try {
    assert.match((await get(base)).text, /hello from the site/);
    assert.equal(seen.at(-1)?.connection, "close", "one request per stream: a reused proxy connection would carry the next request unjudged");

    // Redirects, each hop judged: this machine (the box's daemon and debugging ports), metadata, mapped spellings, private.
    for (const [to, refused] of [
      ["http://127.0.0.1:1337/files", /127\.0\.0\.1:1337 is this box's daemon/],
      ["http://localhost:9223/json/version", /localhost:9223 is a browser's debugging port/],
      ["http://[::ffff:127.0.0.1]:5901/", /is a desktop's screen/],
      ["http://169.254.169.254/latest/meta-data/", /169\.254\.169\.254 is link-local, where cloud instances keep their credentials/],
      ["http://[::ffff:a9fe:a9fe]/latest/meta-data/", /169\.254\.169\.254 is link-local/],
      ["http://10.0.0.5/admin", /10\.0\.0\.5 is a private network/],
      ["http://192.168.1.1/", /is a private network/],
      ["http://host.docker.internal:7777/api/vault", /host\.docker\.internal is the machine the box runs on/],
      [`http://inside.example:${port}/`, /inside\.example resolves to 10\.0\.0\.5, which is a private network/],
      ["http://metadata.example/", /resolves to 169\.254\.169\.254/],
      ["http://mapped.example/", /mapped\.example resolves to 127\.0\.0\.1, which is this machine/],
      ["http://mixed.example/", /resolves to fd12::1, which is a private network/],
    ] as const) {
      await assert.rejects(get(via(to)), (error: Error) => error instanceof ProxyRefused && refused.test(error.message), to);
    }
    // The box's own loopback otherwise is the agent's own work, reached in the box.
    assert.equal((await get(`http://localhost:${devPort}/`)).text, "my work");

    // HTTPS is a CONNECT: refused before any TLS, with the reason.
    await assert.rejects(get("https://10.0.0.5/"), /Not opened: 10\.0\.0\.5 is a private network/);
    await assert.rejects(get("https://inside.example/"), /Not opened: inside\.example resolves to 10\.0\.0\.5/);
    assert.match(await raw(proxyPort, "CONNECT [::ffff:a9fe:a9fe]:443 HTTP/1.1\r\nhost: x\r\n\r\n"), /^HTTP\/1\.1 403[\s\S]*Not opened: 169\.254\.169\.254/);
    assert.match(await raw(proxyPort, `CONNECT public.example:${port} HTTP/1.1\r\nhost: x\r\n\r\n`), /^HTTP\/1\.1 200 Connection Established/);

    // A WebSocket from a page script: an upgrade to the site passes through; one to an inside address is refused.
    const upgrade = (host: string) => `GET http://${host}/socket HTTP/1.1\r\nhost: ${host}\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\nsec-websocket-version: 13\r\n\r\n`;
    assert.match(await raw(proxyPort, upgrade(`public.example:${port}`)), /^HTTP\/1\.1 101/);
    assert.match(await raw(proxyPort, upgrade("10.0.0.5")), /^HTTP\/1\.1 403[\s\S]*Not opened/);

    // Rebinding: the first answer is judged and dialled; the second, inside, is refused before any socket.
    assert.match((await get(`http://rebind.example:${port}/`)).text, /hello/);
    await assert.rejects(get(`http://rebind.example:${port}/`), /rebind\.example resolves to 127\.0\.0\.1, which is this machine/);

    assert.deepEqual(dialled.filter(entry => !entry.startsWith(PUBLIC) && !entry.startsWith("127.0.0.1:") && !entry.startsWith("::1:")), [], "nothing inside was dialled");
    assert.ok(!dialled.some(entry => /^127\.0\.0\.1:(1337|9223|5901)$/.test(entry)), "no control port was dialled");
    assert.ok(!looked.includes("host.docker.internal") && !looked.includes("localhost"), "a name refused, or the box's own, is never asked of DNS");
    assert.ok(refusals.length >= 15, "every refusal is reported for the action's result");
  } finally {
    proxy.close();
    server.close();
    dev.close();
  }
});

test("the browser's proxy with a relay: the relay holds a browser stream to the browser's rules, an agent's to its own, and the box's loopback never leaves the box", async () => {
  const { server, port } = await site();
  const events: NetworkEvent[] = [];
  let rebinds = 0;
  const answers: Record<string, () => string[]> = {
    "public.example": () => [PUBLIC],
    "intranet.example": () => ["10.0.0.5"],
    "home.example": () => ["127.0.0.1"],
    // Named, so a private answer would pass; the second answer is the metadata service, which no name excepts.
    "rebind.example": () => [rebinds++ === 0 ? PUBLIC : "169.254.169.254"],
  };
  const reached: string[] = [];
  const relay = startEgressRelay({
    token: "relay-token-1234567890",
    port: 0,
    allow: ["public.example", "rebind.example", "intranet.example", "home.example", "10.0.0.6", "host.docker.internal"],
    channelPorts: [port, 7777],
    onEvent: event => events.push(event),
    lookup: async host => {
      const found = answers[host];
      if (found === undefined) throw new Error(`ENOTFOUND ${host}`);
      return found().map(address => ({ address, family: 4 }));
    },
    // The site stands in for the public address and for the one private address the operator named.
    dial: address => {
      reached.push(address);
      return connect({ host: "127.0.0.1", port: [PUBLIC, "10.0.0.5", "10.0.0.6", "127.0.0.1"].includes(address) ? port : 9 });
    },
  });
  const relayPort = await listening(relay);
  const proxy = (cls?: "browser") =>
    startEgressProxy({ relay: `127.0.0.1:${relayPort}`, token: "relay-token-1234567890", port: 0, ...(cls !== undefined ? { class: cls, refusedLocal: (p: number) => refusedLocalPort(p, [1337]) } : {}) });
  const browser = proxy("browser");
  const agents = proxy();
  const browserPort = await listening(browser);
  const agentsPort = await listening(agents);
  const get = (proxyPort: number, url: string) => headlessFetch(url, (target, headers) => proxiedGet(target, { host: "127.0.0.1", port: proxyPort }, headers));
  try {
    assert.match((await get(browserPort, `http://public.example:${port}/`)).text, /hello/);
    // Named by the operator: a private address the browser may open. Loopback is never one, named or on a channel port.
    assert.match((await get(browserPort, `http://intranet.example:${port}/`)).text, /hello/);
    assert.match((await get(browserPort, `http://10.0.0.6:${port}/`)).text, /hello/, "a named private literal");
    await assert.rejects(get(browserPort, `http://home.example:${port}/`), /home\.example resolves to 127\.0\.0\.1, which is this machine/);
    await assert.rejects(get(browserPort, "http://host.docker.internal:7777/"), /host\.docker\.internal is the machine the box runs on/);
    // A public page that redirects to an unnamed private address or to metadata: refused at that hop.
    await assert.rejects(get(browserPort, `http://public.example:${port}/?to=${encodeURIComponent("http://10.0.0.7/")}`), /10\.0\.0\.7 is a private network/);
    await assert.rejects(get(browserPort, `http://public.example:${port}/?to=${encodeURIComponent("http://[::ffff:a9fe:a9fe]/")}`), /cloud metadata|link-local/);
    // Rebinding at the relay: the second answer is judged too.
    assert.match((await get(browserPort, `http://rebind.example:${port}/`)).text, /hello/);
    await assert.rejects(get(browserPort, `http://rebind.example:${port}/`), /rebind\.example resolves to 169\.254\.169\.254, which is link-local/);
    // The same named host:port through the agents' proxy is the relay's ordinary rules: home.example on a channel port is allowed.
    assert.match((await get(agentsPort, `http://home.example:${port}/`)).text, /hello/, "the agents' class is unchanged");
    // The box's loopback, for the browser, is opened in the box: the relay never hears of it.
    const before = events.length;
    await assert.rejects(get(browserPort, "http://127.0.0.1:1337/"), /is this box's daemon/);
    assert.equal(events.length, before, "the box's loopback is not the relay's business");
    assert.deepEqual(reached.filter(address => address === "127.0.0.1"), ["127.0.0.1"], "only the agents' stream reached a loopback address");
    const refused = events.filter(event => event.allowed === false);
    assert.ok(refused.every(event => event.reason === "hard-denied"), "a browser refusal is recorded as one no list could allow");
  } finally {
    browser.close();
    agents.close();
    relay.close();
    server.close();
  }
});

test("what the browser was refused while an action ran is said on that action's result, and only that action's", async () => {
  const refusals = new BrowserEgress();
  refusals.add({ host: "old.example", port: 80, detail: "before the action" });
  const result = await refusals.noted("call-a", async () => {
    refusals.add({ host: "10.0.0.5", port: 443, detail: "10.0.0.5 is a private network", call: "call-a" });
    refusals.add({ host: "x", port: 80, detail: "another desktop's", call: "call-b" });
    return { note: "Opened." };
  });
  assert.equal(result.note, `Opened. ${refusalNote([{ seq: 0, host: "10.0.0.5", port: 443, detail: "10.0.0.5 is a private network" }])}`);
  assert.match(result.note ?? "", /^Opened\. Not opened: 10\.0\.0\.5 is a private network\. The browser in this box does not open/);
  await assert.rejects(
    refusals.noted(undefined, async () => {
      refusals.add({ host: "169.254.169.254", port: 80, detail: "169.254.169.254 is link-local" });
      throw new Error("Could not open http://169.254.169.254/: net::ERR_TUNNEL_CONNECTION_FAILED");
    }),
    /ERR_TUNNEL_CONNECTION_FAILED\. Not opened: 169\.254\.169\.254 is link-local/
  );
  assert.deepEqual((await refusals.noted("call-c", async (): Promise<{ note?: string }> => ({}))).note, undefined, "nothing refused, nothing said");
});

test("the installation's private sites, without a relay and through one: a listed LAN host opens, the rest stays refused, and a listed name is still pinned per stream", async () => {
  const { server, port } = await site();
  let rebinds = 0;
  const answers: Record<string, () => string[]> = {
    "intranet.example": () => ["10.20.0.5"],
    "unlisted.example": () => ["10.30.0.5"],
    // Listed by name: the first answer is a private address it may open, the second the metadata service.
    "rebind.example": () => [rebinds++ === 0 ? "10.20.0.6" : "169.254.169.254"],
  };
  const dialled: string[] = [];
  const lookup = async (host: string) => {
    const found = answers[host];
    if (found === undefined) throw new Error(`ENOTFOUND ${host}`);
    return found().map(address => ({ address, family: 4 }));
  };
  // Every allowed private address is the site; nothing else may be dialled.
  const dial = (address: string) => {
    dialled.push(address);
    if (!["10.20.0.5", "10.20.0.6", "10.40.0.9"].includes(address)) throw new Error(`dialled ${address}`);
    return connect({ host: "127.0.0.1", port });
  };
  const traffic = new BrowserEgress();
  // What boxd takes from the host's request: the list, cleaned; anything that is not a site is dropped.
  await traffic.browse({ browserSites: ["intranet.example", "rebind.example", "10.40.0.0/16", "0.0.0.0/0", "::/0", "*.bad"] }, async () => ({}));
  assert.deepEqual(traffic.sites, ["intranet.example", "rebind.example", "10.40.0.0/16", "0.0.0.0/0", "::/0"]);
  const proxy = startEgressProxy({ token: "unused", port: 0, class: "browser", sites: () => traffic.sites, never: () => ["172.17.0.1"], refusedLocal: p => refusedLocalPort(p, [1337]), lookup, dial: address => dial(address) });
  const proxyPort = await listening(proxy);
  const get = (url: string) => headlessFetch(url, (target, headers) => proxiedGet(target, { host: "127.0.0.1", port: proxyPort }, headers));
  try {
    assert.match((await get(`http://intranet.example:${port}/`)).text, /hello/, "a listed name opens its private address");
    assert.match((await get(`http://10.40.0.9:${port}/`)).text, /hello/, "a listed CIDR opens an address in it");
    // 0.0.0.0/0 is listed, and still: metadata, the gateway, the box's control ports, the host's names.
    for (const [url, refused] of [
      ["http://169.254.169.254/latest/meta-data/", /link-local/], ["http://[::ffff:a9fe:a9fe]/", /link-local/], ["http://172.17.0.1/", /gateway/],
      ["http://127.0.0.1:1337/", /this box's daemon/], ["http://host.docker.internal/", /the machine the box runs on/], ["http://kubernetes.default.svc/", /cluster's API server/],
    ] as const) await assert.rejects(get(url), refused, url);
    assert.match((await get(`http://rebind.example:${port}/`)).text, /hello/);
    await assert.rejects(get(`http://rebind.example:${port}/`), /rebind\.example resolves to 169\.254\.169\.254, which is link-local/, "a listed name rebinding to metadata is refused");
    assert.deepEqual(dialled, ["10.20.0.5", "10.40.0.9", "10.20.0.6"], "only what was judged, each once");
    // An empty list again: the LAN host is refused, and the refusal says where an Admin allows it.
    await traffic.browse({ browserSites: [] }, async () => ({}));
    await assert.rejects(get(`http://intranet.example:${port}/`), /private network; an Admin can allow it in Settings → Sandboxes → Private sites the browser may open/);
    await assert.rejects(get(`http://unlisted.example:${port}/`), /unlisted\.example resolves to 10\.30\.0\.5/);
  } finally {
    proxy.close();
  }

  // Through a relay: the box hands the relay what could admit the stream, and the relay judges where it resolves.
  const relay = startEgressRelay({ token: "relay-token-1234567890", port: 0, lookup, dial: address => dial(address) });
  const relayPort = await listening(relay);
  const viaRelay = startEgressProxy({ relay: `127.0.0.1:${relayPort}`, token: "relay-token-1234567890", port: 0, class: "browser", sites: () => ["intranet.example", "10.40.0.0/16"] });
  const relayedPort = await listening(viaRelay);
  const relayed = (url: string) => headlessFetch(url, (target, headers) => proxiedGet(target, { host: "127.0.0.1", port: relayedPort }, headers));
  try {
    assert.match((await relayed(`http://intranet.example:${port}/`)).text, /hello/);
    assert.match((await relayed(`http://10.40.0.9:${port}/`)).text, /hello/);
    await assert.rejects(relayed(`http://unlisted.example:${port}/`), /10\.30\.0\.5, which is a private network/);
  } finally {
    viaRelay.close();
    relay.close();
    server.close();
  }
});

test("the edition's default, as the host sends it: a personal installation opens an unlisted LAN address and still refuses the never-rules; with its switch on, or in an organisation, the LAN address is refused and the setting named", async () => {
  const { BrowserSitesStore } = await import("../host/browser-sites-store.ts");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { server, port } = await site();
  const home = tempDir("browser-default-");
  const dialled: string[] = [];
  const lookup = async (host: string) => {
    const found = ({ "nas.home": ["192.168.1.20"], "cgnat.example": ["100.64.3.3"], "meta.example": ["169.254.169.254"] } as Record<string, string[]>)[host];
    if (found === undefined) throw new Error(`ENOTFOUND ${host}`);
    return found.map(address => ({ address, family: 4 }));
  };
  const traffic = new BrowserEgress();
  const proxy = startEgressProxy({ token: "unused", port: 0, class: "browser", sites: () => traffic.sites, never: () => ["172.17.0.1"], refusedLocal: p => refusedLocalPort(p, [1337]), lookup,
    dial: address => { dialled.push(address); if (!["192.168.1.20", "100.64.3.3", "10.9.9.9"].includes(address)) throw new Error(`dialled ${address}`); return connect({ host: "127.0.0.1", port }); } });
  const proxyPort = await listening(proxy);
  const get = (url: string) => headlessFetch(url, (target, headers) => proxiedGet(target, { host: "127.0.0.1", port: proxyPort }, headers));
  const store = new BrowserSitesStore(home);
  try {
    // Personal, switch off (the default): what the host sends opens every private address and nothing the never-rules hold.
    await traffic.browse({ browserSites: store.sent("single-machine") }, async () => ({}));
    assert.match((await get(`http://nas.home:${port}/`)).text, /hello/, "an unlisted LAN host opens");
    assert.match((await get(`http://10.9.9.9:${port}/`)).text, /hello/);
    assert.match((await get(`http://cgnat.example:${port}/`)).text, /hello/, "carrier-internal too");
    for (const [url, refused] of [["http://169.254.169.254/", /link-local/], ["http://meta.example/", /link-local/], ["http://172.17.0.1/", /gateway/], ["http://127.0.0.1:1337/", /this box's daemon/], ["http://localhost:9222/", /debugging port/], ["http://host.docker.internal/", /the machine the box runs on/]] as const) {
      await assert.rejects(get(url), (error: Error) => refused.test(error.message) && !/an Admin can allow/.test(error.message), url);
    }
    // Personal, "Only open private sites I list" on: the same LAN host is refused, and the refusal names the setting.
    store.set([], true);
    await traffic.browse({ browserSites: store.sent("single-machine") }, async () => ({}));
    await assert.rejects(get(`http://nas.home:${port}/`), /192\.168\.1\.20, which is a private network; an Admin can allow it in Settings → Sandboxes → Private sites the browser may open/);
    // An organisation (and an unclear edition, which is one): refused by default.
    store.set([], false);
    await traffic.browse({ browserSites: store.sent("organisation") }, async () => ({}));
    await assert.rejects(get(`http://10.9.9.9:${port}/`), /10\.9\.9\.9 is a private network; an Admin can allow it/);
    assert.deepEqual(dialled, ["192.168.1.20", "10.9.9.9", "100.64.3.3"], "nothing refused was dialled");
  } finally {
    proxy.close();
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});
