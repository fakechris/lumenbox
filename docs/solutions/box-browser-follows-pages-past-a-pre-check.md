---
module: src/egress, src/boxd, docker/box
tags: [ssrf, address-guard, browser, proxy, dns-rebinding, egress-relay, kubernetes]
problem_type: best-practice
found: 2026-11-30, INV-2368
---
# A check before the browser opens a page guards one URL: the browser's own traffic has to be judged where it resolves

**Symptom.** `browser_open` refused `http://169.254.169.254/` and a private-network address, but a public page that redirected there, an `<img>` or `<iframe>` pointing there, a script's `fetch` or `WebSocket`, a link the agent clicked, or a name that resolved outside on the host and inside in the box all reached it. A sandbox with no egress relay sent the browser straight out; with a relay, `--proxy-bypass-list="localhost;127.0.0.1;[::1];host.docker.internal"` sent the sandbox's loopback (boxd, the browsers' unauthenticated debugging ports) and the host's gate (the web port, behind which the model relay lives) around it. The fetch used while the browser is down was a bare `fetch(…, { redirect: "follow" })`.

**Cause.** The only check was `guardUrl` on the host, once, before the URL was handed to the box. Everything the browser does after that never comes back to the host; and a name the host could not resolve (`host.docker.internal`, a cluster's service names) was passed unjudged, because only the box knows what it means.

**Fix.** One enforcement point the page cannot route around, using the one classifier:
- `docker/box/box-chrome` always gives Chromium `--proxy-server=http://127.0.0.1:8792`, `--proxy-bypass-list=<-loopback>` (Chromium otherwise exempts localhost and 127/8 from any proxy on its own) and `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`. A page cannot change a launch flag; a browser whose proxy is down has no network.
- boxd starts that proxy on every desktop box, relay or not (`src/boxd/browser-egress.ts`). Each stream is decided in `src/egress/dial.ts`: the box's own loopback is opened in the box except boxd's port, 7777, 9222–9254, 5900–5932, 6080–6112 and the proxies; otherwise, with a relay, the stream carries `Class: browser` and the relay judges it; without one, the proxy resolves the name in the box. Either way the rule is `browserDenied` (`src/egress/hard-deny.ts`, over `classify()` in `address.ts`), asked of the name, the literal and every answer, and the address asked about is the one dialled — which is what defeats rebinding.
- Plain HTTP is one request per proxy stream (`Connection: close` to the origin): Chromium reuses a proxy connection for a request to another host, and a connection already piped to one destination would carry it there unjudged.
- `headlessFetch` goes through the same proxy and follows each redirect by hand (`src/egress/proxied-get.ts`).
- The refusal is put on the browser action's result (`Refusals.noted`), because for HTTPS the browser shows only `ERR_TUNNEL_CONNECTION_FAILED`.
- Kubernetes: the box's NetworkPolicy adds Egress — DNS, the control plane's pods, `0.0.0.0/0` and `::/0` except the private, carrier and link-local ranges (`src/control/kube-box.ts`).

**Verify.** `node --experimental-transform-types --test src/boxd/browser-egress.test.ts src/egress/hard-deny.test.ts src/egress/protocol.test.ts src/control/kubernetes.test.ts`: redirects to every spelling of loopback, metadata and private; names that resolve inside; rebinding (outside, then inside); CONNECT and a WebSocket upgrade; the same through a relay, with an operator-named intranet host allowed and loopback refused even when named; nothing inside ever reaches the fake dialler. With a real Chromium (any `ms-playwright` headless shell) launched with box-chrome's three flags against that proxy on loopback, a page's `<img>`, `<iframe>`, `fetch`, `WebSocket` and a redirect to 169.254.169.254 are refused, a `localhost` dev server still loads, and boxd's port does not. In a real box: `curl -x http://127.0.0.1:8792 http://169.254.169.254/` answers `403 Not opened: …`.
