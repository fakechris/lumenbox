import type { pilotApi, PilotBinding } from "./client-api/pilot.ts";
import { originRefusal } from "./browser-guard.ts";
import { createServer, type Server, type ServerResponse, type IncomingMessage } from "node:http";
import { isIP, type BlockList } from "node:net";
import { trustedProxies } from "./sign-in-limits.ts";
import { once } from "node:events";
import { createHash, randomBytes } from "node:crypto";
import { parseCookies } from "./auth.ts";
import { doorSignInHandler, type DoorSignInDeps } from "./door-sign-in.ts";
import { HSTS, type Exposure } from "./exposure.ts";
import { PilotCapacity, pilotHttp } from "./pilot-capacity.ts";
import { pilotAudit, pilotRoute, type PilotAudit } from "./pilot-policy.ts";
import { SESSION_COOKIE } from "./session.ts";
import { localeFromAcceptLanguage } from "../i18n/locale.ts";
import { signInPage, signInPolicy } from "./public-sign-in.ts";

const proof = "__Host-access";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
function deny(res: ServerResponse, receipt?: "asked") {
  if (res.headersSent) { res.destroy(); return; }
  res.removeHeader("retry-after");
  res.removeHeader("set-cookie");
  res.removeHeader("location");
  const page = signInPage(localeFromAcceptLanguage(res.req.headers["accept-language"]) ?? "zh", receipt);
  res.writeHead(receipt ? 202 : 401, {
    vary: "Accept-Language",
    "content-type": "text/html; charset=utf-8", "content-length": Buffer.byteLength(page),
    "content-security-policy": signInPolicy,
  });
  res.end(page);
}

interface Dependencies extends PilotAudit {
  pilot(binding: PilotBinding): ReturnType<typeof pilotApi>;
  proxyAddresses: string | undefined;
  clientAddresses: string | undefined;
  server: Server;
  host: string;
  exposure: Exposure;
  organisation(): boolean;
  doors: DoorSignInDeps;
  admit(request: { cookie: string }): { allow: boolean; sessionIdentity?: string };
}

// A pilot accepts one direct TLS terminator. Require it to replace, rather
// than append to, forwarded headers. Never fall back to the proxy as client.
function network(value: string | undefined, name: string): BlockList {
  const invalid = () => new Error(`Pilot requires explicit addresses or nonzero CIDRs in ${name}`);
  if (!value || value.split(",").some(item => !/^[a-fA-F0-9:.]+(?:\/[1-9]\d{0,2})?$/.test(item.trim()))) throw invalid();
  try {
    const list = trustedProxies(value);
    if (list) return list;
  } catch { /* keep the operator's address list out of logs */ }
  throw invalid();
}

function contains(list: BlockList, address: string | undefined): boolean {
  if (!address || !isIP(address)) return false;
  return list.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}

export function pilotNetwork(origin: string, proxyAddresses: string | undefined, clientAddresses: string | undefined) {
  const proxies = network(proxyAddresses, "AGENTBOX_TRUSTED_PROXIES");
  // Missing or malformed configuration must never widen an existing installation.
  const clients = clientAddresses === "any" ? undefined : network(clientAddresses, "AGENTBOX_PILOT_CLIENTS");
  const authority = new URL(origin).host;
  return (req: { socket: { remoteAddress?: string | undefined }; headers: IncomingMessage["headers"] }) => {
    const source = req.headers["x-forwarded-for"];
    return contains(proxies, req.socket.remoteAddress) && req.headers.host?.toLowerCase() === authority
      && req.headers["x-forwarded-proto"] === "https" && typeof source === "string"
      && !source.includes("%") && (clients ? contains(clients, source) : isIP(source) !== 0);
  };
}

function hidden(res: ServerResponse) {
  res.writeHead(404, { "content-length": 0, "cache-control": "no-store" });
  res.end();
}

/** A second listener, never selected by a request header. Only this port belongs behind the pilot ingress. */
export async function startPilot(config: { channel: string | undefined; port: number; ready?(port: number): void }, deps: Dependencies) {
  const id = config.channel;
  if (id === undefined) {
    if (deps.clientAddresses !== undefined) throw new Error("AGENTBOX_PILOT_CLIENTS requires AGENTBOX_PILOT_DINGTALK_CHANNEL");
    return;
  }
  const { server, host, exposure, doors } = deps;
  const origin = exposure.publicOrigin;
  const record = () => doors.records().find(r => r.id === id && r.type === "dingtalk");
  const generation = record()?.incarnation;
  const base = doors.envBase(id);
  const app = doors.env(base + "_CLIENT_ID");
  const active = () => deps.organisation() && record()?.incarnation === generation && doors.env(base + "_CLIENT_ID") === app
    && !!doors.env(base + "_CLIENT_SECRET") && doors.publicUrl()?.replace(/\/+$/, "") === origin;
  if (!/^[a-zA-Z0-9_-]+$/.test(id) || generation === undefined || !app || !active() || !origin?.startsWith("https://")
      || exposure.level !== "public" || exposure.behindGateway || !exposure.secureCookies) {
    throw new Error("Pilot requires an organisation, a configured DingTalk channel and direct public exposure behind a trusted HTTPS proxy.");
  }

  const permitted = pilotNetwork(origin, deps.proxyAddresses, deps.clientAddresses);

  // Ordinary sessions (including invitations and account switching) cannot substitute for this browser flow.
  const grants = new Map<string, { session: string; person: string; expires: number }>();
  const audit = pilotAudit(deps);
  const capacity = new PilotCapacity();
  const native = deps.pilot({ channel: id, origin, active, audience: digest(JSON.stringify([origin, id, generation, app])) });
  const login = doorSignInHandler({
    ...doors, device: native.pending, attempts: audit.attempts, employeeOnlyDenial: deny, send: res => deny(res),
    fetch(input, init) {
      const deadline = AbortSignal.timeout(10_000);
      return doors.fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
    },
    admit(channel, subject, name, allowRequest) {
      return active() && channel === id ? doors.admit(channel, subject, name, allowRequest) : "refused";
    },
    sessionCookie(identity, person) {
      const issued = doors.sessionCookie(identity, person);
      const cookies = Array.isArray(issued) ? issued : [issued];
      const raw = parseCookies(cookies[0]).get(SESSION_COOKIE);
      if (!raw || !active()) throw new Error("Sign-in unavailable");
      for (const [key, grant] of grants) if (grant.expires <= Date.now()) grants.delete(key);
      if (grants.size >= 1024) throw new Error("Sign-in unavailable");
      const nonce = randomBytes(32).toString("hex");
      grants.set(digest(nonce), { session: digest(raw), person, expires: Date.now() + 3600000 });
      return [...cookies, proof + "=" + nonce + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600"];
    },
  });
  function allowed(req: IncomingMessage) {
    const cookie = req.headers.cookie;
    if (!cookie || req.headers.authorization) return false;
    const cookies = parseCookies(cookie);
    const grant = grants.get(digest(cookies.get(proof) ?? ""));
    if (!grant || grant.expires <= Date.now() || grant.session !== digest(cookies.get(SESSION_COOKIE) ?? "")) return false;
    doors.principals.reload();
    const decision = deps.admit({ cookie });
    const identity = decision.sessionIdentity;
    return decision.allow && identity?.startsWith(id + ":") && doors.principals.resolve(identity).id === grant.person && active();
  }
  // Diagnostic only. A missing or unrecognised cookie does not prove a prior login.
  function rejection(req: IncomingMessage) {
    const cookies = parseCookies(req.headers.cookie ?? "");
    const nonce = cookies.get(proof);
    if (!nonce || req.headers.authorization) return "grant-required";
    const grant = grants.get(digest(nonce));
    if (!grant) return "grant-unknown";
    if (grant.session !== digest(cookies.get(SESSION_COOKIE) ?? "")) return "grant-mismatch";
    return grant.expires <= Date.now() ? "grant-expired" : "grant-required";
  }
  // Streaming HTTP and upgraded connections must lose access too.
  const streams = new Set<IncomingMessage>();
  const sweep = () => {
    native.recheckStreams();
    for (const req of streams) {
      try { if (allowed(req)) continue; } catch { /* fail closed */ }
      req.socket.destroy();
    }
  };
  const listener = createServer(pilotHttp, (req, res) => {
    if (!permitted(req)) return hidden(res);
    res.setHeader("cache-control", "private, no-store");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-robots-tag", "noindex, nofollow");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("strict-transport-security", HSTS);
    try {
      const route = pilotRoute(req, id);
      const address = req.headers["x-forwarded-for"] as string; // validated by permitted()
      if (route === "native" || route === "start") {
        if (!active() || originRefusal(req, origin)) return hidden(res);
        if (route === "start" && (!capacity.start(address) || audit.attempts.blocked(res) !== undefined)) {
          res.writeHead(429, { "retry-after": "60" });
          return res.end();
        }
        void native.handle(req, res, new URL(req.url!, origin)).catch(() => res.destroy());
      } else if (route === "enter" || route === "device" || route === "callback") {
        if (route !== "callback") {
          if (!capacity.start(address) || !active() || audit.attempts.blocked(res) !== undefined) return deny(res);
          void login(new URL(route === "device" ? req.url! : "/auth/" + id, origin), res).catch(() => deny(res));
        } else {
          void capacity.callback(address, async () => {
            if (!active()) return deny(res);
            await login(new URL(req.url!, origin), res);
          }).then(accepted => { if (!accepted) deny(res); }).catch(() => deny(res));
        }
      } else if (route === "browser" && allowed(req)) {
        streams.add(req);
        res.once("close", () => streams.delete(req));
        if (req.method === "POST" && req.url?.split("?")[0] === "/api/logout") {
          const key = digest(parseCookies(req.headers.cookie).get(proof) ?? "");
          res.once("finish", () => {
            if (res.statusCode === 200) { streams.delete(req); grants.delete(key); sweep(); }
          });
        }
        server.emit("request", req, res);
      } else {
        if (req.url?.startsWith("/api/")) audit.denied(req, route === "deny" ? "route-unavailable" : rejection(req));
        deny(res);
      }
    } catch { deny(res); }
  });
  listener.maxConnections = 256;
  listener.on("upgrade", (req, socket, head) => {
    try {
      if (!permitted(req)) { socket.destroy(); return; }
      if (pilotRoute(req, id, true) === "browser" && allowed(req)) {
        streams.add(req);
        socket.once("close", () => streams.delete(req));
        server.emit("upgrade", req, socket, head);
        return;
      }
      audit.denied(req, "upgrade-refused");
    } catch { /* fail closed */ }
    socket.destroy();
  });
  listener.on("checkContinue", (_req, res) => hidden(res));
  await once(listener.listen(config.port, host), "listening");
  const address = listener.address();
  if (address && typeof address !== "string") config.ready?.(address.port);
  const timer = setInterval(sweep, 15000);
  timer.unref();
  return () => {
    clearInterval(timer);
    listener.close();
    listener.closeAllConnections();
    grants.clear();
    sweep();
  };
}
