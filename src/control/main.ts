/**
 * Running the control plane.
 *
 * One process holding the four things that exist so far — store, allocator, gateway, collector — with
 * every seam still substitutable from the command line. There is deliberately no daemon, no service
 * file and no supervisor here: this is the same shape as the box's own web server, and the deployment
 * question is answered in [../docs/06-deployment.md](../docs/06-deployment.md) rather than by another
 * process manager written in TypeScript.
 *
 * What it prints on startup is chosen to answer the questions someone asks when it does not work: how
 * people are authenticated, which allocator is in use, where the database is, and what the collector
 * is doing. A control plane whose configuration is invisible is one where the first incident starts
 * with reading source.
 */

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import { defaultBoxConfig, readBoxToken } from "../box/docker.ts";
import { agentboxHome } from "../config.ts";
import { startRelay } from "../relay/server.ts";
import { type Ceiling, SpendCeilings, ceilingFromQuota } from "../relay/ceiling.ts";
import { availableUpstreams } from "../relay/upstreams.ts";
import { type BoxAllocator, DEFAULT_RELAY_PROVIDER, StaticAllocator } from "./allocator.ts";
import { Collector, meterTenants } from "./collector.ts";
import { ComposeAllocator } from "./compose.ts";
import { Gateway, type IdentityProvider, PasswordListIdentity } from "./gateway.ts";
import { loadGatewayIdentityKey, publicKeyText } from "../web/gateway-identity.ts";
import { type KubeApi, kubeApiFromEnvironment } from "./kube-client.ts";
import { DEFAULT_NAMESPACE, KubernetesAllocator } from "./kubernetes.ts";
import { HealthNotifier, webhookDelivery } from "./notify.ts";
import { staticPolicy } from "./policy.ts";
import { type ControlStore, SqliteControlStore, keyWarning } from "./store.ts";
import { resolveExposure } from "../web/exposure.ts";
import { signInGuard, trustedProxies } from "../web/sign-in-limits.ts";

export interface ControlPlaneOptions {
  /** Where the gateway listens. */
  port: number;
  host: string;
  /** `compose` for one host, `kubernetes` for a cluster, `static` for one already-running box. */
  allocator: "compose" | "kubernetes" | "static";
  image: string;
  /**
   * The cluster client, when `allocator` is `kubernetes`. Injected so a test can run the whole
   * control plane against the in-memory fake; absent, credentials come from the environment
   * (in-cluster ServiceAccount, else kubeconfig — see `kubeApiFromEnvironment`).
   */
  kubeApi?: KubeApi;
  /** `user:password:tenant,...`. Absent means one is generated and printed. */
  users?: string;
  statePath?: string;
  /** Seconds between collector sweeps. 0 disables it. */
  sweepSeconds?: number;
  /**
   * Run a model relay, so no provider key enters a box.
   *
   * Off by default: turning it on changes where credentials live, and a flag that quietly moved them
   * would be the wrong kind of surprise. On, boxes are created pointing at it.
   */
  relay?: boolean;
  relayPort?: number;
  /** Which provider's capabilities relayed boxes assume. The relay decides where traffic goes. */
  relayProvider?: string;
  secureCookies?: boolean;
  /** `local`, `private` or `public` (`AGENTBOX_EXPOSURE`); absent, the bind address decides (web/exposure.ts). */
  exposure?: string;
  /**
   * Where a person reaches this gateway — `https://box.example.com` — for the share links it
   * hands out. Absent, links are built from the listening address, which is only right on a
   * laptop.
   */
  publicUrl?: string;
  out?: (line: string) => void;
}

/**
 * The session secret, minted once and kept.
 *
 * Persisted for the same reason the box's UI token is: a restart that logs everyone out is a restart
 * that looks like a bug. `AGENTBOX_SESSION_SECRET` overrides it, which is how two gateways behind a
 * load balancer share sessions.
 */
export function loadSessionSecret(path: string): Buffer {
  const fromEnv = process.env.AGENTBOX_SESSION_SECRET;
  if (fromEnv !== undefined && fromEnv.trim() !== "") return Buffer.from(fromEnv.trim(), "utf8");
  if (existsSync(path)) {
    const existing = readFileSync(path, "utf8").trim();
    if (existing !== "") return Buffer.from(existing, "hex");
  }
  const secret = randomBytes(32);
  writeFileSync(path, secret.toString("hex"), { encoding: "utf8", mode: 0o600 });
  return secret;
}

export interface RunningControlPlane {
  url: string;
  store: ControlStore;
  allocator: BoxAllocator;
  collector: Collector | undefined;
  close(): Promise<void>;
}

export async function startControlPlane(
  options: ControlPlaneOptions
): Promise<RunningControlPlane> {
  const out = options.out ?? (() => {});
  // The gateway is a door people reach, held to the installation's rule (docs/106 §5 R1, docs/10
  // S-2): on a bind other machines can reach it is private, and private without HTTPS in front —
  // an https:// public address, or AGENTBOX_SECURE_COOKIES=1 — refuses here, before anything starts.
  // At public it also asks that no password on the list is in clear and none is generated (S-3), and
  // that the proxies X-Forwarded-For is believed from are named.
  const listed = options.users !== undefined && options.users.trim() !== "" ? PasswordListIdentity.parse(options.users) : undefined;
  const exposure = resolveExposure({
    host: options.host, port: options.port, declared: options.exposure ?? process.env.AGENTBOX_EXPOSURE,
    publicUrl: options.publicUrl, tlsInFront: options.secureCookies === true,
    trustedProxies: (process.env.AGENTBOX_TRUSTED_PROXIES ?? "").trim() !== "", passwords: { plain: listed?.plain ?? 0, generated: listed === undefined },
  });
  const proxies = trustedProxies(process.env.AGENTBOX_TRUSTED_PROXIES);
  const home = options.statePath ?? join(agentboxHome(), "control");
  mkdirSync(home, { recursive: true });
  // Who a proxied request is, signed; every box this plane makes is told the public half (docs/10 S-4).
  const identityKey = loadGatewayIdentityKey(join(home, "identity-key"));
  const gatewayIdentityKey = publicKeyText(identityKey);

  const store = new SqliteControlStore({ path: join(home, "control.db") });

  let allocator: BoxAllocator;
  if (options.allocator === "static") {
    // One already-running box, shared by whoever signs in. For development only, and it refuses a
    // second tenant rather than quietly handing over the first one's desktop.
    const token = readBoxToken();
    if (token === undefined) {
      throw new Error(
        "The static allocator needs an existing box: run `agentbox box up --with-host` first, " +
          "or use --allocator compose."
      );
    }
    const config = defaultBoxConfig();
    allocator = new StaticAllocator(store, {
      boxdUrl: `http://${config.host}:${config.boxdPort || 1337}`,
      uiUrl: process.env.AGENTBOX_UI_URL ?? "http://127.0.0.1:7777",
      tokens: { box: token, ui: process.env.AGENTBOX_UI_TOKEN ?? "" },
    });
  } else if (options.allocator === "kubernetes") {
    const namespace = process.env.AGENTBOX_K8S_NAMESPACE ?? DEFAULT_NAMESPACE;
    // Relay and control addresses as the *box* reaches them. In-cluster that is Service DNS, and
    // the default is the name deploy/kubernetes/control-plane.yaml gives this Deployment's
    // Service; a deployer who named it differently overrides with the env vars. The one thing
    // that must never appear here is host.docker.internal — that name means nothing in a pod.
    const controlService = `http://agentbox-control.${namespace}.svc`;
    // The ports in these URLs are the *Service*'s ports, fixed by
    // deploy/kubernetes/control-plane.yaml — not this process's listener ports. A box reaches the
    // Service, so `--port 9000` must not leak into the URL (the Service still answers on 8080). A
    // deployer who changed the Service overrides with the env vars.
    const CONTROL_SERVICE_PORT = 8080;
    const RELAY_SERVICE_PORT = 8788;
    allocator = new KubernetesAllocator(store, {
      api: options.kubeApi ?? kubeApiFromEnvironment(namespace),
      namespace,
      image: options.image,
      storageClassName: process.env.AGENTBOX_K8S_STORAGE_CLASS,
      policy: staticPolicy({
        memory: process.env.AGENTBOX_K8S_MEMORY,
        storage: process.env.AGENTBOX_K8S_STORAGE,
      }),
      controlUrl: process.env.AGENTBOX_K8S_CONTROL_URL ?? `${controlService}:${CONTROL_SERVICE_PORT}`,
      gatewayIdentityKey,
      ...(options.relay === true
        ? {
            relayUrl:
              process.env.AGENTBOX_K8S_RELAY_URL ?? `${controlService}:${RELAY_SERVICE_PORT}`,
            relayProvider: options.relayProvider ?? process.env.AGENTBOX_PROVIDER ?? DEFAULT_RELAY_PROVIDER,
          }
        : {}),
      onOutput: line => out(`  ${line}`),
    });
  } else {
    allocator = new ComposeAllocator(store, {
      image: options.image,
      onOutput: line => out(`  ${line}`),
      // The same address rule as the relay: as the container reaches this process.
      controlUrl: `http://host.docker.internal:${options.port}`,
      gatewayIdentityKey,
      ...(options.relay === true
        ? {
            // As the *container* reaches it, not as this process does. The two differ, and using
            // this process's own address is the mistake that produces a box which cannot call a
            // model at all.
            relayUrl: `http://host.docker.internal:${options.relayPort ?? 8788}`,
            relayProvider: options.relayProvider ?? process.env.AGENTBOX_PROVIDER ?? DEFAULT_RELAY_PROVIDER,
          }
        : {}),
    });
  }

  let relay: Server | undefined;
  if (options.relay === true) {
    const upstreams = availableUpstreams(line => out(`  relay: ${line}`));
    if (upstreams.size === 0) {
      throw new Error(
        "The relay has no upstream: it needs a provider credential in its own environment " +
          "(ANTHROPIC_API_KEY, MINIMAX_CODE_CN_API_KEY, …). Without one it could authenticate boxes " +
          "and then have nothing to forward to."
      );
    }
    const wanted = (options.relayProvider ?? process.env.AGENTBOX_PROVIDER ?? DEFAULT_RELAY_PROVIDER).toLowerCase();
    const upstream = upstreams.get(wanted);
    if (upstream === undefined) {
      throw new Error(
        `The relay has no credential for ${wanted}. It can serve: ${[...upstreams.keys()].join(", ")}.`
      );
    }
    // Ceilings are per tenant, in its quota, with an optional deployment-wide default. Rates
    // are configuration and never baked in — without them a money ceiling fails closed and
    // says which model it could not price, rather than letting an unpriced model through.
    const ceilings = new SpendCeilings({
      ceilingFor: ({ tenantId }) => ceilingFromQuota(store.listTenants().find(tenant => tenant.id === tenantId)?.quota) ?? defaultCeiling(),
      rates: relayRates(store),
      onRefusal: refusal => {
        out(`  relay: refused ${refusal.boxId} — ${refusal.limit} reached`);
        store.audit({
          tenantId: refusal.tenantId,
          actor: "relay",
          action: "spend.refused",
          target: refusal.boxId,
          detail: { limit: refusal.limit, spentUsd: refusal.spentUsd, spentTokens: refusal.spentTokens, resetsAt: refusal.resetsAt, reason: refusal.reason },
        });
      },
    });
    // Replayed from what the relay has already measured, so a restart does not hand every box
    // a fresh allowance — which would make the ceiling a function of uptime.
    for (const usage of store.relayUsageSince(new Date(Date.now() - 32 * 24 * 3_600_000).toISOString())) ceilings.record(usage);
    relay = startRelay({
      port: options.relayPort ?? 8788,
      // Bound to every interface, because the traffic comes from inside a container and loopback on
      // this host is not reachable from there. That is why the token check fails closed.
      host: "0.0.0.0",
      resolve: token => {
        // Looked up per request rather than cached, so revoking a token stops it without a restart.
        for (const row of store.listBoxes(["starting", "ready", "unreachable"])) {
          if (store.readToken(row.id, "relay") === token) {
            return { token, tenantId: row.tenantId, boxId: row.id, upstream };
          }
        }
        return undefined;
      },
      onUsage: usage => {
        // Measured where the request passed, which is the point: this number cannot be understated
        // by the thing being billed. Its own table, because the box's report and the relay's
        // observation are two measurements and a total that summed both would double-count.
        store.appendRelayUsage(usage);
        ceilings.record(usage);
      },
      // The hard half of the budget (INV-580). The in-box gate still explains a limit to the
      // agent; this is the one the box cannot edit, because it is not in the box.
      maySpend: client => ceilings.check({ boxId: client.boxId, tenantId: client.tenantId }),
      log: line => out(`  relay: ${line}`),
    });
  }

  let identity: IdentityProvider;
  if (listed !== undefined) {
    identity = listed;
    if (listed.plain > 0) out(`  ${listed.plain} password(s) on AGENTBOX_CONTROL_USERS are in clear; \`agentbox control hash-password\` prints what to put instead (a public gateway refuses them).`);
  } else {
    // Generated rather than defaulted to something blank or guessable, and printed once. The
    // alternative — a control plane that starts with no credential — is how a demo becomes an
    // incident.
    const password = randomBytes(12).toString("base64url");
    identity = PasswordListIdentity.parse(`admin:${password}:default`);
    out("");
    out("  No users configured, so one was generated for this run:");
    out(`    user     admin`);
    out(`    password ${password}`);
    out(`    tenant   default`);
    out("  Set AGENTBOX_CONTROL_USERS=user:password:tenant,... to keep them across restarts.");
    out("");
  }

  const gateway = new Gateway({
    store,
    allocator,
    identity,
    sessionSecret: loadSessionSecret(join(home, "session-secret")),
    identityKey,
    image: options.image,
    // Whatever this process was told about a provider is what a box is told. When the relay exists
    // this becomes a relay address and a per-box token instead of a key.
    //
    // A function rather than a snapshot: the trace URL is admin-settable at runtime
    // (PUT /api/admin/settings), and a box created after the change should carry the new
    // value without a control-plane restart. The stored setting wins over the env var.
    boxEnv: () => {
      const env: Record<string, string> = {};
      if (process.env.AGENTBOX_PROVIDER) env.AGENTBOX_PROVIDER = process.env.AGENTBOX_PROVIDER;
      const traceUrl = store.getSetting("traceUrl") ?? process.env.AGENTBOX_TRACE_URL;
      if (traceUrl !== undefined && traceUrl.trim() !== "") env.AGENTBOX_TRACE_URL = traceUrl.trim();
      return Object.keys(env).length > 0 ? env : undefined;
    },
    ...(process.env.AGENTBOX_TRACE_URL !== undefined
      ? { settingsDefaults: { traceUrl: process.env.AGENTBOX_TRACE_URL } }
      : {}),
    secureCookies: exposure.secureCookies,
    hsts: exposure.hsts,
    ...(exposure.publicOrigin !== undefined ? { publicOrigin: exposure.publicOrigin } : {}),
    behindProxy: exposure.level !== "local",
    ...(proxies !== undefined ? { trustedProxies: proxies } : {}),
    // Tries at the password form that did not get in go where sign-ins already go: the store's audit.
    signIns: signInGuard({
      enabled: exposure.level !== "local",
      // A sign-in that worked is already the `signin` row the gateway writes, with the tenant and the role.
      record: entry => entry.outcome === "signed-in" ? undefined : store.audit({
        tenantId: undefined, actor: entry.account ?? "", action: `signin.${entry.outcome}`, target: "gateway",
        detail: { address: entry.address, peer: entry.peer, reason: entry.reason, seconds: entry.seconds },
      }),
      log: line => out(`  ${line}`),
    }),
    publicUrl: options.publicUrl ?? `http://${options.host}:${options.port}`,
    log: line => out(`  ${line}`),
  });

  const server = createServer((req, res) => {
    void gateway.handle(req, res).catch(error => {
      out(`  request failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
      res.end("Internal error.\n");
    });
  });
  server.on("upgrade", (req, socket, head) => {
    void gateway.handleUpgrade(req, socket as Socket, head).catch(() => socket.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const sweepSeconds = options.sweepSeconds ?? 15;
  // Where a state change is sent, if anywhere. Without it everything is still recorded and still
  // queryable — which was the whole problem: it was reported only to whoever asked, and nobody asks
  // at three in the morning.
  const webhook = process.env.AGENTBOX_HEALTH_WEBHOOK;
  const notifier = new HealthNotifier(notice => {
    // Always to the log, whether or not a webhook is configured: an operator watching the console
    // should not have to set up a webhook to see that a box just died.
    out(`  health: ${notice.text}`);
    if (webhook !== undefined && webhook.trim() !== "") {
      webhookDelivery(webhook, line => out(`  health: ${line}`))(notice);
    }
  });

  let collector: Collector | undefined;
  if (sweepSeconds > 0) {
    collector = new Collector({
      store,
      // So a restarted box is relocated rather than written off; see Collector's `allocator` note.
      allocator,
      intervalMs: sweepSeconds * 1000,
      notifier,
      log: line => out(`  collector: ${line}`),
    });
    collector.start();
  }

  const address = server.address() as { port: number };
  const url = `http://${options.host}:${address.port}`;

  out(`control plane on ${url}`);
  out(`  allocator  ${allocator.kind}${options.allocator === "static" ? "" : ` (${options.image})`}`);
  out(`  store      ${join(home, "control.db")}`);
  // Encryption of the stored box tokens is only worth what the key's hiding place is worth, so
  // the deployment is told which one it got rather than left to assume the good one (INV-579).
  const keyTrouble = keyWarning(store.keySource);
  out(`  key        ${keyTrouble === undefined ? "AGENTBOX_CONTROL_KEY (not on disk)" : keyTrouble}`);
  out(
    `  health     ${webhook === undefined || webhook.trim() === "" ? "console only (set AGENTBOX_HEALTH_WEBHOOK to send changes somewhere)" : `console and ${webhook}`}`
  );
  out(
    `  collector  ${collector === undefined ? "disabled" : `every ${sweepSeconds}s`}` +
      `  ·  tenants ${store.listTenants().length}, boxes ${store.listBoxes(["starting", "ready", "unreachable"]).length}`
  );
  out(
    `  relay      ${
      relay === undefined
        ? "off — boxes carry a provider key, which an agent with a shell can read"
        : `on :${options.relayPort ?? 8788} (${options.relayProvider ?? process.env.AGENTBOX_PROVIDER ?? DEFAULT_RELAY_PROVIDER}); no provider key enters a box`
    }`
  );
  out(`  exposure   ${exposure.level} (${exposure.source})${exposure.hsts ? ": session cookies are Secure, responses carry HSTS" : ""}`);
  if (exposure.level === "local") for (const note of exposure.notes) out(`  ${note}`);
  if (!exposure.secureCookies) {
    // Said plainly, because the cookie is the whole session and this is the one thing about this
    // deployment that is not safe to leave as it is.
    out("  no TLS: sessions travel in the clear. Put a TLS terminator in front before real use.");
  }

  return {
    url,
    store,
    allocator,
    collector,
    async close() {
      collector?.stop();
      relay?.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
      store.close();
    },
  };
}

/** `agentbox control status` — what the control plane knows, without starting one. */
export function describeControlPlane(statePath?: string): string[] {
  const home = statePath ?? join(agentboxHome(), "control");
  const path = join(home, "control.db");
  if (!existsSync(path)) {
    return [`No control plane state at ${path}. Nothing has run yet.`];
  }
  const store = new SqliteControlStore({ path });
  try {
    const lines: string[] = [`store ${path}`];
    const keyTrouble = keyWarning(store.keySource);
    if (keyTrouble !== undefined) lines.push(`warning: ${keyTrouble}`);
    for (const tenant of store.listTenants()) {
      const box = store.boxForTenant(tenant.id);
      const health = box === undefined ? undefined : store.latestHealth(box.id);
      const meter = meterTenants(store).find(entry => entry.tenantId === tenant.id);
      lines.push(
        `${tenant.name}  ${tenant.state}  ` +
          (box === undefined
            ? "no box"
            : `${box.externalId} ${box.state}` +
              (health?.degraded === true ? " (degraded)" : "") +
              `  last seen ${box.lastSeenAt ?? "never"}`)
      );
      if (meter !== undefined && meter.records > 0) {
        lines.push(
          `    ${meter.records} rounds, ${meter.inputTokens} in, ${meter.outputTokens} out` +
            (meter.limitTokens === undefined
              ? ""
              : `, limit ${meter.limitTokens}${meter.overBudget ? " — OVER" : ""}`)
        );
      }
    }
    const audit = store.recentAudit(5);
    if (audit.length > 0) {
      lines.push("recent:");
      for (const row of audit) lines.push(`    ${row.at}  ${row.actor}  ${row.action}  ${row.target}`);
    }
    return lines;
  } finally {
    store.close();
  }
}

/**
 * A deployment-wide ceiling, for the common case of "nobody gets more than this".
 *
 * Environment rather than a flag: it belongs with the other deployment defaults, and a limit
 * that has to be remembered on the command line is a limit that is missing after a restart.
 */
function defaultCeiling(): Ceiling | undefined {
  const number = (name: string): number | undefined => {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === "") return undefined;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : undefined;
  };
  const ceiling: Ceiling = {
    ...(number("AGENTBOX_RELAY_LIMIT_USD") !== undefined ? { limitUsd: number("AGENTBOX_RELAY_LIMIT_USD")! } : {}),
    ...(number("AGENTBOX_RELAY_LIMIT_TOKENS") !== undefined ? { limitTokens: number("AGENTBOX_RELAY_LIMIT_TOKENS")! } : {}),
    ...(number("AGENTBOX_RELAY_WINDOW_HOURS") !== undefined ? { windowHours: number("AGENTBOX_RELAY_WINDOW_HOURS")! } : {}),
  };
  return ceiling.limitUsd === undefined && ceiling.limitTokens === undefined ? undefined : ceiling;
}

/** What each model costs, from the deployment's settings — never a table in source. */
function relayRates(store: Pick<ControlStore, "getSetting">): Record<string, { inputPerM: number; outputPerM: number; cacheReadPerM?: number; cacheWritePerM?: number }> {
  const raw = store.getSetting("rates") ?? process.env.AGENTBOX_RATES;
  if (raw === undefined || raw.trim() === "") return {};
  try {
    return JSON.parse(raw) as Record<string, { inputPerM: number; outputPerM: number }>;
  } catch {
    // A hand-edited rates blob should not take the control plane down. Without rates a money
    // ceiling fails closed and says so, which is the behaviour a bad blob should produce.
    return {};
  }
}
