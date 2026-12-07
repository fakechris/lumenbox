import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { connect as netConnect, type AddressInfo } from "node:net";
import { type DialTarget, guardedFetch, OutboundRefused } from "./outbound.ts";

interface Seen {
  method?: string;
  headers: IncomingHttpHeaders;
}

/** A local server standing in for a public one; `answer` decides each response. */
async function upstream(answer: (seen: Seen, respond: (status: number, headers: Record<string, string>, body?: string) => void) => void): Promise<{ server: Server; port: number; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const entry = { method: req.method, headers: req.headers };
      seen.push(entry);
      answer(entry, (status, headers, body) => {
        res.writeHead(status, headers);
        res.end(body ?? "");
      });
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port, seen };
}

/** Dials the local server for each name, recording the address the guard handed over. */
function dialer(ports: Record<string, number>, dialled: DialTarget[]) {
  return (target: DialTarget) => {
    dialled.push(target);
    const port = ports[target.servername ?? target.address];
    if (port === undefined) throw new Error(`test dialled an unexpected target ${JSON.stringify(target)}`);
    return netConnect({ host: "127.0.0.1", port });
  };
}

test("a name is resolved once and the judged address is the one dialled: a second answer (rebinding) never reaches a socket", async () => {
  const up = await upstream((_, respond) => respond(200, { "content-type": "application/json" }, "{\"ok\":true}"));
  try {
    const answers = [["203.0.113.10"], ["::1"]];
    let lookups = 0;
    const dialled: DialTarget[] = [];
    const response = await guardedFetch(
      "http://rebind.example.com:8080/mcp",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}", timeoutMs: 5000 },
      { lookup: async () => answers[lookups++]!, dial: dialer({ "rebind.example.com": up.port }, dialled) }
    );
    assert.equal(response.status, 200);
    assert.equal(response.text(), "{\"ok\":true}");
    assert.equal(lookups, 1, "one resolution per request, used for the check and the socket alike");
    assert.deepEqual(dialled, [{ address: "203.0.113.10", port: 8080, tls: false, servername: "rebind.example.com" }]);
    assert.equal(up.seen[0]!.headers.host, "rebind.example.com:8080", "the original name travels in Host");

    // The same name whose single answer is loopback is refused before anything is dialled.
    await assert.rejects(
      guardedFetch("http://rebind.example.com/mcp", { method: "POST", body: "{}", timeoutMs: 5000 }, { lookup: async () => ["::1"], dial: dialer({}, dialled) }),
      (error: unknown) => error instanceof OutboundRefused && error.policy && /::1/.test(error.message)
    );
    assert.equal(dialled.length, 1);
  } finally {
    up.server.close();
  }
});

test("every inside address is refused, as a literal and as any answer of a name, and nothing is dialled", async () => {
  const inside = ["127.0.0.1", "::1", "::ffff:7f00:1", "169.254.169.254", "10.0.0.5", "172.16.1.1", "192.168.1.10", "100.64.0.1", "fc00::1", "fe80::1", "0.0.0.0", "64:ff9b::7f00:1", "2002:7f00:1::", "fd00:ec2::254"];
  const dialled: DialTarget[] = [];
  const deps = { lookup: async () => ["203.0.113.10"], dial: dialer({}, dialled) };
  for (const address of inside) {
    const literal = address.includes(":") ? `[${address}]` : address;
    await assert.rejects(guardedFetch(`http://${literal}/mcp`, { method: "GET", timeoutMs: 1000 }, deps), OutboundRefused, `literal ${address}`);
    await assert.rejects(
      guardedFetch("http://name.example.com/mcp", { method: "GET", timeoutMs: 1000 }, { lookup: async () => ["203.0.113.10", address], dial: deps.dial }),
      (error: unknown) => error instanceof OutboundRefused && error.policy,
      `answer ${address}`
    );
  }
  for (const name of ["localhost", "api.localhost", "host.docker.internal", "metadata.google.internal", "kubernetes.default.svc"]) {
    await assert.rejects(guardedFetch(`http://${name}/mcp`, { method: "GET", timeoutMs: 1000 }, deps), OutboundRefused, name);
  }
  // 198.18.0.0/15: a literal (IPv4 or IPv6-embedded) names no server; a name's answer there is a fake-IP proxy's and is dialled.
  for (const bench of ["198.18.0.1", "[::ffff:198.18.0.1]", "[64:ff9b::198.18.0.1]", "[::ffff:0:198.18.0.1]", "[::198.18.0.1]", "[2002:c612:1::]", "[2001:0:c612:1::]"]) {
    await assert.rejects(guardedFetch(`http://${bench}/mcp`, { method: "GET", timeoutMs: 1000 }, deps), OutboundRefused, `literal ${bench}`);
  }
  assert.equal(dialled.length, 0);
  await assert.rejects(guardedFetch("http://fake-ip.example.com/mcp", { method: "GET", timeoutMs: 1000 }, { lookup: async () => ["198.18.0.7"], dial: dialer({}, dialled) }));
  assert.equal(dialled[0]?.address, "198.18.0.7");
});

test("a redirect is judged again, and a hop to another origin carries no credential", async () => {
  const second = await upstream((_, respond) => respond(200, {}, "second"));
  const first = await upstream((_, respond) => {
    if (first.seen.length === 1) respond(302, { location: "/same" });
    else if (first.seen.length === 2) respond(307, { location: "http://other.example.net/next" });
    else respond(500, {});
  });
  try {
    const dialled: DialTarget[] = [];
    const deps = { lookup: async () => ["203.0.113.10"], dial: dialer({ "one.example.com": first.port, "other.example.net": second.port }, dialled) };
    const credentials = { authorization: "Bearer member-token", cookie: "session=1", "x-api-key": "k", "mcp-session-id": "s", "content-type": "application/json" };
    const response = await guardedFetch("http://one.example.com/mcp", { method: "POST", headers: credentials, body: "{}", timeoutMs: 5000 }, deps);
    assert.equal(response.text(), "second");
    assert.equal(first.seen[1]!.headers.authorization, "Bearer member-token", "a same-origin hop keeps the credential");
    assert.equal(first.seen[1]!.method, "POST", "a same-origin 302 keeps the POST");
    const leaked = second.seen[0]!.headers;
    for (const name of ["authorization", "cookie", "x-api-key", "mcp-session-id"]) assert.equal(leaked[name], undefined, `${name} crossed origins`);
    assert.equal(leaked["content-type"], "application/json");
    assert.equal(second.seen[0]!.method, "POST", "307 keeps the method");

    // A public answer that redirects inside is refused at the hop, never dialled.
    const toLoopback = await upstream((_, respond) => respond(302, { location: "http://127.0.0.1:9000/admin" }));
    try {
      const hops: DialTarget[] = [];
      await assert.rejects(
        guardedFetch("http://pub.example.com/mcp", { method: "POST", body: "{}", timeoutMs: 5000 }, { lookup: async () => ["203.0.113.10"], dial: dialer({ "pub.example.com": toLoopback.port }, hops) }),
        (error: unknown) => error instanceof OutboundRefused && error.policy
      );
      assert.equal(hops.length, 1);
    } finally {
      toLoopback.server.close();
    }
  } finally {
    first.server.close();
    second.server.close();
  }
});

test("a dead first answer falls through to the next judged one, and a stream left open ends at the answer it carries", async () => {
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write('data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n'); // and never ended
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const dialled: string[] = [];
    const response = await guardedFetch(
      "http://dual.example.com/mcp",
      { method: "POST", body: "{}", timeoutMs: 3000, complete: () => chunk => chunk.includes('"id":1') },
      {
        lookup: async () => ["2001:db8::1", "203.0.113.10"],
        // The first judged address refuses; the second is the stand-in.
        dial: target => {
          dialled.push(target.address);
          return netConnect({ host: "127.0.0.1", port: target.address === "203.0.113.10" ? port : 1 });
        },
      }
    );
    assert.deepEqual(dialled, ["2001:db8::1", "203.0.113.10"]);
    assert.match(response.text(), /"id":1/);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("the answer is capped, and the refusal does not carry the remote body", async () => {
  const big = await upstream((_, respond) => respond(200, {}, `SECRET-${"x".repeat(5000)}`));
  try {
    await assert.rejects(
      guardedFetch("http://big.example.com/", { method: "GET", timeoutMs: 5000, maxBytes: 1000 }, { lookup: async () => ["203.0.113.10"], dial: dialer({ "big.example.com": big.port }, []) }),
      (error: unknown) => error instanceof OutboundRefused && /more than 1000 bytes/.test(error.message) && !error.message.includes("SECRET")
    );
  } finally {
    big.server.close();
  }
});

test("allowPrivate permits loopback/LAN for trusted operator config while still stripping cross-origin credentials", async () => {
  const second = await upstream((_, respond) => respond(200, {}, "private-ok"));
  const first = await upstream((_, respond) => respond(307, { location: `http://127.0.0.1:${second.port}/next` }));
  try {
    const res = await guardedFetch(`http://127.0.0.1:${first.port}/mcp`, {
      method: "POST",
      headers: { authorization: "Bearer secret-token", "content-type": "application/json" },
      body: "{}",
      timeoutMs: 3000,
      allowPrivate: true,
    });
    assert.equal(res.status, 200);
    assert.equal(res.text(), "private-ok");
    assert.equal(first.seen[0]!.headers.authorization, "Bearer secret-token");
    assert.equal(second.seen[0]!.headers.authorization, undefined, "cross-origin redirect still drops credentials even with allowPrivate");
  } finally {
    first.server.close();
    second.server.close();
  }
});
