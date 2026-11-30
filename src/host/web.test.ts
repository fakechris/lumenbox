/**
 * Tests for reading the web.
 *
 * The weight is on refusal rather than retrieval, because retrieval failing is visible
 * and refusal failing is not: a page an agent should never have reached comes back
 * looking exactly like a page it should have. The pages an agent reads are written by
 * strangers, and "fetch http://169.254.169.254/..." on one of them is an instruction
 * aimed at the agent.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  blockedBy,
  fetchPage,
  forbiddenAddress,
  guardUrl,
  htmlMeta,
  htmlToText,
  isSearchEngine,
  searchWeb,
  SEARCH_KEY_VARIABLE,
} from "./web.ts";

test("addresses that mean 'somewhere inside' are named as such, in both families", () => {
  // The reason this exists at all: cloud instance credentials.
  assert.match(forbiddenAddress("169.254.169.254") ?? "", /credentials/);
  assert.match(forbiddenAddress("127.0.0.1") ?? "", /this machine/);
  assert.match(forbiddenAddress("::1") ?? "", /this machine/);
  // Carrier-grade NAT stays blocked: it is what Tailscale hands out, so it really is
  // somebody's private network.
  for (const inside of [
    "10.0.0.5", "172.16.0.1", "172.31.255.254", "192.168.1.1", "fd00::1", "fe80::1", "100.100.0.1",
  ]) {
    assert.ok(forbiddenAddress(inside) !== undefined, inside);
  }
  // An IPv4 address wearing an IPv6 costume is the same address.
  assert.match(forbiddenAddress("::ffff:127.0.0.1") ?? "", /this machine/);
  assert.match(forbiddenAddress("::ffff:169.254.169.254") ?? "", /credentials/);

  // And the ranges *beside* the private ones are ordinary internet, or the check would
  // quietly cost the agent most of the web.
    // 198.18/15 among them: a transparent proxy hands these back for ordinary public
  // names, and treating it as inside costs every site on such a machine.
  for (const outside of [
    "8.8.8.8", "172.15.0.1", "172.32.0.1", "192.167.1.1", "1.1.1.1", "2606:4700::1", "198.18.2.37",
  ]) {
    assert.equal(forbiddenAddress(outside), undefined, outside);
  }
});

test("every way a URL can spell an inside address is refused as that address (INV-2363)", async () => {
  // Through the URL parser, which rewrites most of these before any check sees them:
  // [::ffff:127.0.0.1] arrives as [::ffff:7f00:1], 2130706433 and 0x7f.0.0.1 as 127.0.0.1.
  const reasons: [string, RegExp][] = [
    ["127.0.0.1", /this machine/],
    ["10.0.0.1", /private network/],
    ["192.168.1.1", /private network/],
    ["172.16.0.1", /private network/],
    ["169.254.169.254", /credentials/],
    ["100.64.0.1", /carrier-internal/],
    ["0.0.0.0", /unspecified/],
  ];
  for (const [v4, reason] of reasons) {
    const bytes = v4.split(".").map(Number) as [number, number, number, number];
    const whole = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
    const hex = `${((bytes[0] << 8) | bytes[1]).toString(16)}:${((bytes[2] << 8) | bytes[3]).toString(16)}`;
    const urls = [
      `http://${v4}/`,
      `http://${v4}./`, // trailing dot
      `http://x@${v4}/`, // userinfo
      `http://${whole}/`, // one decimal number
      `http://${bytes.map(byte => `0${byte.toString(8)}`).join(".")}/`, // octal
      `http://${bytes.map(byte => `0x${byte.toString(16)}`).join(".")}/`, // hex
      `http://${bytes[0]}.${(bytes[1] << 16) | (bytes[2] << 8) | bytes[3]}/`, // short: 127.1
      `http://[::ffff:${v4}]/`,
      `http://[::ffff:${hex}]:7777/`,
      `http://[::FFFF:${hex.toUpperCase()}]/`,
      `HTTP://[0:0:0:0:0:ffff:${hex}]/`,
      `http://[::ffff:0:${hex}]/`, // IPv4-translated
      `http://[::${v4}]/`, // IPv4-compatible, deprecated
      `http://[64:ff9b::${v4}]/`, // NAT64
      `http://[2002:${hex}::1]/`, // 6to4
    ];
    for (const url of urls) {
      await assert.rejects(guardUrl(url), reason, `${url} (${new URL(url).hostname})`);
      await assert.rejects(guardUrl(url, true), reason, `${url} from the box's browser`);
    }
  }
  for (const url of ["http://[::]/", "http://0/"]) await assert.rejects(guardUrl(url), /unspecified/, url);
  await assert.rejects(fetchPage("http://[::ffff:7f00:1]:9/secrets"), /this machine/);
  // A literal is judged without a lookup, so these stay hermetic: public in any spelling is let through.
  for (const url of ["http://93.184.216.34/", "http://[::ffff:5db8:d822]/", "http://[2606:4700::1111]/", "http://198.18.0.1/"]) {
    assert.equal((await guardUrl(url)).toString(), new URL(url).toString(), url);
  }
});

test("loopback and non-web schemes are refused before a socket is opened", async () => {
  // Port 9 is discard; nothing should listen, and nothing should try — the refusal has
  // to come from the address, not from a failed connection.
  await assert.rejects(fetchPage("http://127.0.0.1:9/secrets"), /this machine/);
  await assert.rejects(fetchPage("http://[::1]:9/secrets"), /this machine/);
  await assert.rejects(fetchPage("http://169.254.169.254/latest/meta-data/"), /credentials/);
  // The host's disk is the one machine an agent is deliberately not on.
  await assert.rejects(fetchPage("file:///etc/passwd"), /not a scheme/);
  await assert.rejects(fetchPage("not a url"), /not a URL/);
});

/** A stand-in transport, so the redirect and body handling can be exercised offline. */
const serving = (pages: Record<string, { status?: number; type?: string; body?: string; to?: string }>) =>
  async (target: URL) => {
    const page = pages[target.toString()];
    if (page === undefined) throw new Error(`test asked for an unserved url: ${target}`);
    return {
      status: page.status ?? (page.to !== undefined ? 302 : 200),
      headers: {
        ...(page.to !== undefined ? { location: page.to } : {}),
        "content-type": page.type ?? "text/html",
      },
      body: Buffer.from(page.body ?? ""),
      truncated: false,
    };
  };

test("a redirect chain is followed, and where it ended is what comes back", async () => {
  const page = await fetchPage(
    "https://example.test/start",
    serving({
      "https://example.test/start": { to: "/middle" },
      "https://example.test/middle": { to: "https://elsewhere.test/end" },
      "https://elsewhere.test/end": { body: "<title>Arrived</title><p>the content</p>" },
    })
  );
  // Reporting the URL asked for rather than the one that answered is how an agent cites
  // a source it never read.
  assert.equal(page.url, "https://elsewhere.test/end");
  assert.equal(page.title, "Arrived");
  assert.match(page.text, /the content/);
});

test("a redirect loop stops, and says where it went rather than just 'failed'", async () => {
  await assert.rejects(
    fetchPage(
      "https://example.test/a",
      serving({ "https://example.test/a": { to: "/b" }, "https://example.test/b": { to: "/a" } })
    ),
    /redirected more than 5 times/
  );
});

test("an error status is an error, not a page whose text is the error page", async () => {
  await assert.rejects(
    fetchPage("https://example.test/gone", serving({ "https://example.test/gone": { status: 404 } })),
    /HTTP 404/
  );
});

test("HTML becomes something readable, keeping the parts an agent acts on", () => {
  const { title, text } = htmlToText(`
    <html><head><title> Some  Page </title>
      <style>.a{color:red}</style><script>alert("nope")</script></head>
    <body>
      <h2>Findings</h2>
      <p>First&nbsp;paragraph &amp; some &#8212; punctuation.</p>
      <ul><li>one</li><li>two</li></ul>
      <a href="https://example.test/next">Read on</a>
      <a href="#top">Back to top</a>
      <a href="javascript:void(0)">Menu</a>
    </body></html>`);

  assert.equal(title, "Some Page");
  // Script and style are dropped with their contents — a page's JavaScript is not prose,
  // and it is where an injected instruction would rather be than in the visible text.
  assert.doesNotMatch(text, /nope|color:red/);
  // Structure the model reads meaning from survives.
  assert.match(text, /## Findings/);
  assert.match(text, /- one\n- two/);
  assert.match(text, /First paragraph & some — punctuation\./);
  // A link is the next thing to fetch, so it keeps its address.
  assert.match(text, /\[Read on\]\(https:\/\/example\.test\/next\)/);
  // Ones that go nowhere from here keep their words and lose the link.
  assert.match(text, /Back to top/);
  assert.doesNotMatch(text, /#top|javascript:/);
});

test("a page too long to send is cut, and says it was cut", async () => {
  const page = await fetchPage(
    "https://example.test/long",
    serving({ "https://example.test/long": { type: "text/plain", body: "x".repeat(60_000) } })
  );
  assert.equal(page.truncated, true);
  assert.match(page.text, /rest of page not shown/);
  assert.ok(page.text.length < 41_000, `${page.text.length}`);
});

test("searching with no key configured says so, rather than failing as if nothing exists", async () => {
  const previous = process.env[SEARCH_KEY_VARIABLE];
  delete process.env[SEARCH_KEY_VARIABLE];
  try {
    // The distinction that matters: an agent that cannot tell "no results" from "not
    // configured" reports confidently that a thing does not exist.
    await assert.rejects(searchWeb("anything"), new RegExp(SEARCH_KEY_VARIABLE));
  } finally {
    if (previous !== undefined) process.env[SEARCH_KEY_VARIABLE] = previous;
  }
});

test("a block page is a failure, not an empty answer", async () => {
  // The exact shape that caused a real wrong answer: HTTP 200, a title, prose. An agent
  // read it as "this chip does not exist anywhere" and reconciled the gap by inventing.
  const google =
    "<title>Google Search</title><body>If you're having trouble accessing Google " +
    "Search, please click here, or send feedback.</body>";
  await assert.rejects(
    fetchPage("https://example.test/s", async () => ({
      status: 200,
      headers: { "content-type": "text/html" },
      body: Buffer.from(google),
      truncated: false,
    })),
    /block or consent screen/
  );
  // And it must say what to do instead, or the agent simply gives up here.
  await assert.rejects(
    fetchPage("https://example.test/s", async () => ({
      status: 200,
      headers: { "content-type": "text/html" },
      body: Buffer.from(google),
      truncated: false,
    })),
    /browser_open/
  );

  for (const wall of [
    "<body>Just a moment...</body>",
    "<body>Enable JavaScript and cookies to continue</body>",
    "<body>Verify you are human</body>",
    "<body>Attention Required! Access denied</body>",
  ]) {
    assert.ok(blockedBy(htmlToText(wall).text) !== undefined, wall);
  }
});

test("a real article that merely mentions blocking is not treated as blocked", () => {
  // The false positive that would matter: an agent told a page was a block screen stops
  // reading a page that was fine. Length is what separates them — a block page is short
  // because there is nothing on it.
  const article = (
    "Cloudflare's interstitial says 'checking your browser' while it runs its " +
    "challenge. "
  ).repeat(40);
  assert.equal(blockedBy(article), undefined);
  assert.ok(article.length > 1500);
});

test("a status code is never handed over bare, because it gets reasoned from", async () => {
  const status = (code: number) =>
    fetchPage("https://example.test/x", async () => ({
      status: code,
      headers: {},
      body: Buffer.from(""),
      truncated: false,
    }));
  // An agent read a 401 as proof a repository existed and was merely private, and built
  // a claim on it. Sites answer 401 for absent pages too.
  await assert.rejects(status(401), /says nothing about whether the page exists/);
  await assert.rejects(status(404), /may be one you guessed/);
  await assert.rejects(status(429), /rate-limited, not told the page is absent/);
});

test("search engines are named as the wrong tool, not left to fail as a fetch", () => {
  assert.ok(isSearchEngine("https://www.google.com/search?q=thor+t5000"));
  assert.ok(isSearchEngine("https://duckduckgo.com/?q=x"));
  assert.ok(isSearchEngine("https://www.baidu.com/s?wd=x"));
  // A page that merely lives on a search engine's domain is an ordinary page.
  assert.ok(!isSearchEngine("https://www.google.com/about/"));
  assert.ok(!isSearchEngine("https://example.com/search?q=x"));
});

test("what `file:` means depends on which machine is asking", async () => {
  // On the host it reads the operator's disk — the one machine an agent is deliberately
  // not on — so a fetch refuses it.
  await assert.rejects(guardUrl("file:///etc/passwd"), /not a scheme this opens/);
  await assert.rejects(guardUrl("data:text/html,<h1>x</h1>"), /not a scheme this opens/);

  // In the box it is the agent's own filesystem, which it can already read and write with
  // its file tools. Refusing it there only stops it looking at a report it just wrote.
  const local = await guardUrl("file:///home/box/work/report.html", true);
  assert.equal(local.protocol, "file:");
  assert.equal((await guardUrl("data:text/html,<h1>x</h1>", true)).protocol, "data:");

  // The address guard still applies to anything with a host to resolve, either way.
  await assert.rejects(guardUrl("http://169.254.169.254/latest/", true), /credentials/);
  // A name the host cannot resolve is passed on, on purpose: only the box knows what it means there
  // (host.docker.internal, a cluster's service names), and the box's browser proxy judges it where it
  // resolves (INV-2368, src/egress/dial.ts). The host's check is the early, plain refusal, not the guard.
  assert.equal((await guardUrl("http://only-the-box-knows.invalid/x", true)).hostname, "only-the-box-knows.invalid");
});

test("a page of several articles keeps all of them", () => {
  // Taking the first <article> silently returned one entry from a blog index, a forum, a
  // changelog or a results page — and the agent then reported that there was one post.
  const index =
    "<body><article><h2>First</h2><p>one</p></article>" +
    "<article><h2>SECOND</h2><p>two</p></article>" +
    "<article><h2>THIRD</h2><p>three</p></article></body>";
  const { text } = htmlToText(index);
  assert.match(text, /SECOND/);
  assert.match(text, /THIRD/);

  // One article is still the content, and its navigation still goes.
  const body = "The real content here is long enough to matter and should be kept. ".repeat(5);
  const single = `<body><nav>MENUITEM Home</nav><article><h1>T</h1><p>${body}</p></article></body>`;
  assert.doesNotMatch(htmlToText(single).text, /MENUITEM/);
});

test("preformatted text keeps its indentation, because code is the payload", () => {
  // Everything else here collapses runs of spaces, which for prose is right and for code
  // is destruction: this came back flattened to the left margin as syntactically
  // plausible Python that means something else.
  const { text } = htmlToText(
    "<body><p>Example:</p><pre><code>def f():\n    if x:\n        return 1</code></pre></body>"
  );
  assert.match(text, /def f\(\):\n {4}if x:\n {8}return 1/);
  assert.match(text, /Example:/);

  // Entities inside a code block are still decoded — otherwise a generic type comes back
  // as &lt;T&gt; and the agent copies that into a file.
  assert.match(htmlToText("<pre>Map&lt;K, V&gt;</pre>").text, /Map<K, V>/);
});

test("a provider is chosen by preference, and only a failure falls through", async () => {
  // The tool was unusable for a week for want of one key (docs/14). More than one
  // provider is the fix, and the ordering rule is the part worth pinning: an empty
  // result is an *answer* and must not fall through, or "nothing matches" becomes three
  // times the latency and the same answer with no way to tell who was asked.
  const { SEARCH_PROVIDERS, configuredProviders } = await import("./web.ts");
  assert.equal(SEARCH_PROVIDERS[0]?.name, "keenable", "preference order is the file's order");

  assert.deepEqual(configuredProviders({}).map(p => p.name), [], "no key, no provider");
  assert.deepEqual(
    configuredProviders({ TAVILY_API_KEY: "x" }).map(p => p.name),
    ["tavily"],
    "a provider is offered when it alone has a key"
  );
  assert.deepEqual(
    configuredProviders({ KEENABLE_API_KEY: "x", BRAVE_SEARCH_API_KEY: "y" }).map(p => p.name),
    ["keenable", "brave"],
    "several keys are tried in preference order, not in configuration order"
  );
  // An empty string is a key nobody set, which is how it looks in a config file.
  assert.deepEqual(configuredProviders({ KEENABLE_API_KEY: "" }).map(p => p.name), []);
});

test("a page's own authorship and date are read from JSON-LD, Open Graph and meta, and nothing is invented", () => {
  const jsonLd = `<html><head><title>T</title>
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","headline":"H",
      "author":[{"@type":"Person","name":"Ada Lovelace"}],"datePublished":"2026-09-18T12:15:26Z","publisher":{"@type":"Organization","name":"The Engine"}}</script>
    <meta property="og:site_name" content="Ignored, JSON-LD came first"></head><body><p>x</p></body></html>`;
  assert.deepEqual(htmlMeta(jsonLd), { author: "Ada Lovelace", published: "2026-09-18T12:15:26Z", siteName: "The Engine" });

  const openGraph = `<html><head>
    <meta content="2026-09-01" property="article:published_time">
    <meta property="article:author" content="https://example.com/people/ada">
    <meta name="author" content="  Ada &amp; Co ">
    <meta property="og:site_name" content="Example"></head><body></body></html>`;
  // An author that is a URL is a pointer, not a name; the meta name wins.
  assert.deepEqual(htmlMeta(openGraph), { author: "Ada & Co", published: "2026-09-01", siteName: "Example" });

  const bare = "<html><head><title>Only a title</title></head><body><p>By nobody in particular.</p></body></html>";
  assert.deepEqual(htmlMeta(bare), {});

  const broken = `<html><head><script type="application/ld+json">{not json</script><meta name="date" content="2025-01-02"></head></html>`;
  assert.deepEqual(htmlMeta(broken), { published: "2025-01-02" });
});

