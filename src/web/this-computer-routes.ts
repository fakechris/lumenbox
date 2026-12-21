/**
 * This computer (本机) over HTTP (INV-2393): what Settings → 本机 reads, and what only the desktop
 * app's main process may change.
 *
 * `GET /api/this-computer` is the page's: the switch, the computer's name, whether it is online and
 * when it last was, and the connected folders across agents. Everything else answers only the app,
 * which proves it is the app with the shell token (`x-lumenbox-shell`). The app makes that token
 * when it starts and hands it to this server through a pipe that only this process reads
 * (config.ts `shellTokenFrom`), so it is in no environment a command could print, never reaches a
 * page, and is gone when the app quits. A grant's path therefore comes only from what the app's
 * main process sends after the person chose a folder in the system picker — never from text typed
 * on a page, in a chat, by an agent or through the client API, which all hold some other credential.
 *
 *   - `GET  /api/this-computer/daemon`  how the app starts the daemon: bundle, environment, address.
 *   - `POST /api/this-computer/daemon`  the app says how the daemon is (running, restarting, failed,
 *     stopped) every half minute; `running` registers it as this computer's native environment, the
 *     way `agentbox host up` does (host-box.ts `hostBoxChange`).
 *   - `POST /api/this-computer/connect | mode | disconnect | enabled`  the list and the switch.
 *
 * An organisation's server has none of this: the folders stay on each member's own Mac (docs/96 §9).
 */

import { timingSafeEqual } from "node:crypto";
import { closeSync, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BoxEntry } from "../box/boxes.ts";
import { boxdBundle, headlessBoxdEnv, missingBoxd } from "../box/headless-boxd.ts";
import { hostBoxChange } from "../host/host-box.ts";
import { SECRET_FILE_PATTERNS } from "../host/local-access.ts";
import type { PolicyGate } from "../host/policy.ts";
import type { BoxClient } from "../box/client.ts";
import type { BundleStore } from "../host/bundles.ts";
import { hostEntry, setThisComputerHosts, thisComputerHosts } from "../host/local-egress.ts";
import { localRulesView } from "../host/local-consent.ts";
import type { LocalReach } from "../host/local-reach.ts";
import { folderName, THIS_COMPUTER_BOX, ThisComputer, ThisComputerRefused } from "../host/this-computer.ts";
import type { WriteAdminAct } from "../host/admin-ledger.ts";
import { unrecorded } from "./admin-act.ts";
import { apiError } from "./api-error.ts";
import type { ErrorCode } from "../i18n/server-errors.ts";

type Reply = { status: number; body: unknown };

/** The port the app's daemon listens on, loopback only. */
export const THIS_COMPUTER_PORT = 13386;
/** A report older than this means the app is gone: closed, asleep, or crashed. */
const ONLINE_FOR_MS = 90_000;
/** How often "last online" is written while the daemon runs. */
const SEEN_EVERY_MS = 60_000;

export type DaemonState = "starting" | "running" | "restarting" | "failed" | "stopped" | "unconfined";
const DAEMON_STATES: readonly DaemonState[] = ["starting", "running", "restarting", "failed", "stopped", "unconfined"];

/** What the app last said about its daemon, held by the server while it runs; when it was last online is kept on disk. */
export class ThisComputerPresence {
  private last: { state: DaemonState; reason?: string; at: number; name?: string } | undefined;
  private seenWritten = 0;

  constructor(readonly store: ThisComputer, private readonly now: () => number = Date.now) {}

  report(input: { state: DaemonState; reason?: string; name?: string }): void {
    const at = this.now();
    this.last = { state: input.state, at, ...(input.reason !== undefined ? { reason: input.reason } : {}), ...(input.name !== undefined ? { name: input.name } : {}) };
    if (input.state === "running" && at - this.seenWritten >= SEEN_EVERY_MS) {
      this.seenWritten = at;
      this.store.markSeen(input.name, new Date(at));
    }
  }

  /** Whether an agent's call could reach this computer now: switched on, and the daemon running by a recent report. */
  online(): boolean {
    return this.last !== undefined && this.last.state === "running" && this.now() - this.last.at < ONLINE_FOR_MS && this.store.read().enabled;
  }

  daemon(): { state: DaemonState | "absent"; reason?: string } {
    if (this.last === undefined || this.now() - this.last.at >= ONLINE_FOR_MS) return { state: "absent" };
    return { state: this.last.state, ...(this.last.reason !== undefined ? { reason: this.last.reason } : {}) };
  }

  name(): string | undefined {
    return this.last?.name ?? this.store.lastSeen().name;
  }
}

export interface ThisComputerDeps {
  presence: ThisComputerPresence;
  /** The token the app handed this server at start; undefined when no app started it. */
  shellToken: string | undefined;
  header: (name: string) => string | undefined;
  readJson: () => Promise<Record<string, unknown>>;
  agents: () => { id: string; name: string }[];
  /** Who is changing it: the person signed in. */
  by: () => string;
  /** Who answered, as the gate records an answer (auth.ts \`deciderOf\`); the name from \`by\` where not given. */
  decider?: () => string;
  /** The administration ledger, as this request writes it: every change is recorded before it takes effect (docs/111 §7). */
  record: WriteAdminAct;
  /** True when the caller is not an Admin, and the refusal was already sent: the route then answers status 0. */
  refusedAdmin: () => boolean;
  installationMode: () => "single-machine" | "organisation";
  /** The built daemon (headless-boxd.ts `boxdBundle`). */
  bundle: string;
  boxes: {
    byName: (name: string) => BoxEntry | undefined;
    attach: (entry: BoxEntry) => Promise<{ connected: boolean; detail: string }>;
    update: (name: string, changes: { endpoint: { baseUrl: string; tokenFile: string } }) => Promise<{ connected: boolean; detail: string }>;
    connected: (name: string) => boolean;
  };
  isDirectory: (path: string) => boolean;
  exists: (path: string) => boolean;
  log: (line: string) => void;
  home?: string;
  /** The gate holding the standing rules about this computer (INV-2394): shown per folder, set from it, ended with it. */
  policy?: Pick<PolicyGate, "standingGrants" | "setLocalRule" | "revokeLocal" | "revokeStanding" | "pending">;
  /** The relay this computer's commands go through (INV-2391), for the daemon's environment; undefined: none. */
  relay?: () => Promise<{ relay: string; token: string } | undefined>;
  /** The server's environment, which the daemon's is built from (`headlessBoxdEnv`, INV-2408); none in a test. */
  environment?: NodeJS.ProcessEnv;
  /** Where the list of sites lives (local-egress.ts). */
  bundles?: BundleStore;
  /** Settles an agent's request for a folder through the one path that answers approvals (approval-answer.ts \`answerFolderRequest\`). */
  answerFolder?: (input: { id: string; decider: string; connected: { name: string; path: string } | undefined }) => boolean;
}

/** Whether the caller is the app: the shell token, compared in constant time. */
export function fromShell(deps: Pick<ThisComputerDeps, "shellToken" | "header">): boolean {
  const held = deps.shellToken;
  const presented = deps.header("x-lumenbox-shell");
  if (held === undefined || held === "" || presented === undefined) return false;
  const a = Buffer.from(held), b = Buffer.from(presented);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A path as the list shows it: under the home folder, with `~`. */
function shown(path: string, home: string): string {
  return path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** What Settings → 本机 reads. */
export function thisComputerView(deps: Pick<ThisComputerDeps, "presence" | "agents" | "home" | "policy" | "bundles">): Record<string, unknown> {
  const { presence } = deps;
  const state = presence.store.read();
  const names = new Map(deps.agents().map(agent => [agent.id, agent.name]));
  const home = deps.home ?? homedir();
  const seen = presence.store.lastSeen();
  return {
    available: true,
    enabled: state.enabled,
    computerName: presence.name() ?? null,
    online: presence.online(),
    lastOnlineAt: seen.at ?? null,
    daemon: presence.daemon(),
    secretPatterns: SECRET_FILE_PATTERNS,
    grants: state.grants.map(grant => ({
      ...grant, name: folderName(grant.path), display: shown(grant.path, home), agentName: names.get(grant.agentId) ?? null,
      rules: localRulesView(deps.policy?.standingGrants() ?? [], grant.agentId, grant.path),
    })),
    hosts: thisComputerHosts(deps.bundles),
  };
}

function refusal(error: unknown): Reply {
  if (error instanceof ThisComputerRefused) {
    const status = error.code === "unknown-grant" || error.code === "unknown-agent" ? 404 : error.code === "already-connected" ? 409 : 400;
    return { status, body: apiError(`this-computer-${error.code}` as ErrorCode, { path: error.message }) };
  }
  throw error;
}

async function daemonReport(deps: ThisComputerDeps): Promise<Reply> {
  const body = await deps.readJson();
  const state = DAEMON_STATES.find(known => known === body.state);
  if (state === undefined) return { status: 400, body: apiError("this-computer-bad-state") };
  const name = typeof body.computerName === "string" && body.computerName.trim() !== "" ? body.computerName.trim().slice(0, 120) : undefined;
  const reason = typeof body.reason === "string" ? body.reason.slice(0, 600) : undefined;
  deps.presence.report({ state, ...(reason !== undefined ? { reason } : {}), ...(name !== undefined ? { name } : {}) });
  if (state !== "running") return { status: 200, body: { ok: true } };
  // Running: this computer's native environment, registered (or moved) the way `host up` registers one, with nobody living in it.
  const { workDir, tokenFile } = deps.presence.store.daemonPaths;
  const baseUrl = `http://127.0.0.1:${THIS_COMPUTER_PORT}`;
  const existing = deps.boxes.byName(THIS_COMPUTER_BOX);
  const change = hostBoxChange(existing, { name: THIS_COMPUTER_BOX, baseUrl, tokenFile, workDir, members: [] });
  if ("refused" in change) return { status: 409, body: { error: change.refused } };
  if ("create" in change) {
    const result = await deps.boxes.attach(change.create);
    deps.log(`this computer: its native environment is registered as ${THIS_COMPUTER_BOX}: ${result.detail}`);
    return { status: 200, body: { ok: true, ...result } };
  }
  const moved = existing?.endpoint?.baseUrl !== baseUrl || existing?.endpoint?.tokenFile !== tokenFile;
  if (!moved && deps.boxes.connected(THIS_COMPUTER_BOX)) return { status: 200, body: { ok: true, connected: true } };
  const result = await deps.boxes.update(THIS_COMPUTER_BOX, change.update);
  return { status: 200, body: { ok: true, ...result } };
}

export async function thisComputerRoute(route: string, deps: ThisComputerDeps): Promise<Reply | undefined> {
  if (!route.startsWith("GET /api/this-computer") && !route.startsWith("POST /api/this-computer")) return undefined;
  if (deps.installationMode() === "organisation") return { status: 404, body: apiError("this-computer-organisation") };
  if (route === "GET /api/this-computer") return deps.refusedAdmin() ? { status: 0, body: null } : { status: 200, body: thisComputerView(deps) };
  // An agent's request for a folder (a card through the gate, prototype B), answered from the page, the phone too: what
  // the agent is told is what the list shows — a folder connected for it since it asked — never what the page claims.
  if (route === "POST /api/this-computer/asks/answer") {
    const body = await deps.readJson();
    const asked = deps.policy?.pending().find(entry => entry.id === String(body.id ?? "") && entry.local?.kind === "folder");
    if (asked === undefined || deps.answerFolder === undefined) return { status: 404, body: apiError("approval-not-waiting") };
    const added = deps.presence.store.read().grants.filter(grant => grant.agentId === asked.agentId && grant.connectedAt >= asked.requestedAt).pop();
    deps.answerFolder({ id: asked.id, decider: deps.decider?.() ?? `user:${deps.by()}`, connected: added === undefined ? undefined : { name: folderName(added.path), path: added.path } });
    return { status: 200, body: thisComputerView(deps) };
  }
  if (!fromShell(deps)) return { status: 403, body: apiError("this-computer-app-only") };
  const store = deps.presence.store;
  if (route === "GET /api/this-computer/daemon") {
    const state = store.read();
    const { workDir, rootsFile } = store.daemonPaths;
    store.writeRoots(state);
    // The relay its commands' connections go through (INV-2391): with none, they have no network.
    const relay = await deps.relay?.();
    const net = relay === undefined ? {} : { AGENTBOX_EGRESS_RELAY: relay.relay, AGENTBOX_EGRESS_TOKEN: relay.token };
    // Built from the server's environment, not the app's (INV-2408): the app starts the daemon with this and nothing else.
    const daemon = { bind: "127.0.0.1", port: THIS_COMPUTER_PORT, token: store.daemonToken(), workDir, repositories: store.roots(state), repositoriesFile: rootsFile };
    const env = await headlessBoxdEnv({ ...deps.environment, ...net }, daemon);
    const missing = deps.exists(deps.bundle) ? {} : { missing: missingBoxd(deps.bundle) };
    return { status: 200, body: { enabled: state.enabled, bundle: deps.bundle, url: `http://127.0.0.1:${THIS_COMPUTER_PORT}`, env, ...missing } };
  }
  if (route === "POST /api/this-computer/daemon") return daemonReport(deps);
  const body = await deps.readJson();
  const state = store.read();
  const grant = state.grants.find(entry => entry.id === String(body.grantId ?? ""));
  // The act, before it takes effect: the folder by its name and the agent it is for, never the path (an organisation's audit never sees one).
  const act = route === "POST /api/this-computer/connect" ? { act: "this-computer.connect", subject: folderName(String(body.path ?? "")), to: String(body.agentId ?? ""), after: "ro" }
    : route === "POST /api/this-computer/mode"
      ? { act: "this-computer.mode", subject: grant === undefined ? "" : folderName(grant.path), to: grant?.agentId ?? "", before: grant?.mode ?? "", after: String(body.mode ?? "") }
    : route === "POST /api/this-computer/disconnect" ? { act: "this-computer.disconnect", subject: grant === undefined ? "" : folderName(grant.path), from: grant?.agentId ?? "" }
    : route === "POST /api/this-computer/enabled" ? { act: "this-computer.enabled", before: state.enabled ? "on" : "off", after: body.enabled === true ? "on" : "off" }
    : route === "POST /api/this-computer/run-without-asking" ? { act: "this-computer.run-without-asking", subject: grant === undefined ? "" : folderName(grant.path), to: grant?.agentId ?? "", after: body.on === true ? "on" : "off" }
    : route === "POST /api/this-computer/hosts" ? { act: "this-computer.hosts", after: String((Array.isArray(body.hosts) ? body.hosts : []).length) }
    : undefined;
  if (act === undefined) return undefined;
  const failed = unrecorded(deps.record, act);
  if (failed !== undefined) return failed;
  try {
    if (route === "POST /api/this-computer/connect") {
      const agentId = String(body.agentId ?? "");
      const added = store.connect({ via: "picker", path: String(body.path ?? "") }, { agentId, agentKnown: deps.agents().some(agent => agent.id === agentId), by: deps.by(), isDirectory: deps.isDirectory });
      deps.log(`this computer: ${added.path} connected read-only for ${agentId} by ${added.connectedBy}`);
    } else if (route === "POST /api/this-computer/mode") {
      const changed = store.setMode(String(body.grantId ?? ""), String(body.mode ?? ""));
      deps.log(`this computer: ${changed.path} for ${changed.agentId} is now ${changed.mode === "rw" ? "can change" : "read-only"}`);
    } else if (route === "POST /api/this-computer/disconnect") {
      const ended = store.disconnect(String(body.grantId ?? ""));
      // Its standing rules end with it (INV-2394): connecting it again starts from asking.
      const rules = deps.policy?.revokeLocal(ended.agentId, ended.path, deps.by()) ?? 0;
      deps.log(`this computer: ${ended.path} disconnected from ${ended.agentId}${rules > 0 ? `; ${rules} standing rule(s) about it ended` : ""}`);
    } else if (route === "POST /api/this-computer/run-without-asking") {
      if (grant === undefined) throw new ThisComputerRefused("unknown-grant");
      if (deps.policy === undefined) return { status: 409, body: apiError("this-computer-app-only") };
      const rule = { kind: "folder" as const, folder: grant.path };
      if (body.on === true) deps.policy.setLocalRule(grant.agentId, deps.agents().find(agent => agent.id === grant.agentId)?.name ?? grant.agentId, rule, deps.by());
      else for (const held of deps.policy.standingGrants()) if (held.agentId === grant.agentId && held.rule?.kind === "folder" && held.rule.folder === grant.path) deps.policy.revokeStanding(held.fingerprint, deps.by());
      deps.log(`this computer: commands in ${grant.path} for ${grant.agentId} ${body.on === true ? "run without asking" : "ask again"}`);
    } else if (route === "POST /api/this-computer/hosts") {
      if (deps.bundles === undefined) return { status: 409, body: apiError("this-computer-app-only") };
      const hosts = (Array.isArray(body.hosts) ? body.hosts : []).map(entry => hostEntry(String(entry)));
      if (hosts.some(entry => entry === undefined)) return { status: 400, body: apiError("this-computer-bad-host") };
      setThisComputerHosts(deps.bundles, hosts as string[]);
      deps.log(`this computer: commands may reach ${hosts.length} site(s)`);
    } else {
      store.setEnabled(body.enabled === true);
      deps.log(`this computer: agents' use of this computer turned ${body.enabled === true ? "on" : "off"}`);
    }
  } catch (error) {
    return refusal(error);
  }
  return { status: 200, body: thisComputerView(deps) };
}

/** The handover from the desktop app (INV-2393): the shell token on file descriptor 3, read once and closed, when `AGENTBOX_SHELL_FD` says it is there. */
export function shellTokenFrom(env: { AGENTBOX_SHELL_FD?: string }, read: (fd: number) => string = fd => { try { return readFileSync(fd, "utf8"); } finally { closeSync(fd); } }): string | undefined {
  if (env.AGENTBOX_SHELL_FD !== "3") return undefined;
  delete env.AGENTBOX_SHELL_FD;
  try {
    return read(3).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** What each request adds to the route: who asks, and how. */
type RequestDeps = Pick<ThisComputerDeps, "header" | "readJson" | "by" | "record" | "refusedAdmin" | "installationMode" | "decider" | "answerFolder">;

/** This computer as the web server holds it: one presence for the server's life, and the route with what each request adds. */
export function serverThisComputer(input: {
  home: string;
  shellToken: string | undefined;
  registry: { box: { id: string }; boxOf(id: string): { id: string }; list(): { id: string; profile: { name: string } }[]; boxByName(name: string): BoxEntry | undefined };
  orchestrator: {
    attachBox(entry: BoxEntry): Promise<{ connected: boolean; detail: string }>;
    updateBox(name: string, changes: { endpoint: { baseUrl: string; tokenFile: string } }): Promise<{ connected: boolean; detail: string }>;
    boxStatus(): { name: string; connected: boolean }[];
    boxClientById?(id: string): BoxClient | undefined;
    policy?: ThisComputerDeps["policy"] & Pick<PolicyGate, "requestConfirmation">;
    bundles?: BundleStore;
  };
  relay?: () => Promise<{ relay: string; token: string } | undefined>;
  environment?: NodeJS.ProcessEnv;
  /** The old host door's setting, moved into a folder once on the desktop app (`ThisComputer.migrateHostExec`). */
  hostExec?: { enabled?: boolean; cwd?: string };
  log: (line: string) => void;
}): { presence: ThisComputerPresence; reach: LocalReach; route: (route: string, request: RequestDeps) => Promise<Reply | undefined> } {
  const presence = new ThisComputerPresence(new ThisComputer(input.home));
  const bundle = boxdBundle(join(dirname(fileURLToPath(import.meta.url)), ".."));
  const isDirectory = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };
  const boxes: ThisComputerDeps["boxes"] = {
    byName: name => input.registry.boxByName(name),
    attach: entry => input.orchestrator.attachBox(entry),
    update: (name, changes) => input.orchestrator.updateBox(name, changes),
    connected: name => input.orchestrator.boxStatus().some(box => box.name === name && box.connected),
  };
  if (input.hostExec !== undefined) {
    // A legacy folder has no agent ID. A sorted roster is not evidence of its intended recipient.
    const agents = input.registry.list();
    const sole = agents.length === 1 ? agents[0] : undefined;
    const local = sole && input.registry.boxOf(sole.id).id === input.registry.box.id ? sole.id : undefined;
    const moved = presence.store.migrateHostExec(input.hostExec, local, isDirectory);
    if (moved !== undefined) input.log(`this computer: hostExec's working directory ${moved.path} is now a folder ${moved.agentId} may change (Settings → 本机)`);
  }
  const policy = input.orchestrator.policy;
  const shared = { policy, bundles: input.orchestrator.bundles, ...(input.relay !== undefined ? { relay: input.relay } : {}), ...(input.environment !== undefined ? { environment: input.environment } : {}) };
  // What a turn reaches this computer through (INV-2394): the daemon only once it is registered and connected.
  const reach: LocalReach = {
    state: () => presence.store.read(),
    online: () => presence.online(),
    computerName: () => presence.name(),
    daemon: () => {
      const entry = input.registry.boxByName(THIS_COMPUTER_BOX);
      return entry === undefined || !boxes.connected(THIS_COMPUTER_BOX) ? undefined : input.orchestrator.boxClientById?.(entry.id);
    },
    hosts: () => thisComputerHosts(input.orchestrator.bundles),
    // The card asking the person for a folder is an approval like any other card (one entry, the phone, a line after), answered only by the picker.
    ask: request => {
      const name = input.registry.list().find(agent => agent.id === request.agentId)?.profile.name ?? request.agentId;
      policy?.requestConfirmation({
        agentId: request.agentId, agentName: name, description: `${name}: connect a folder on this computer${request.near !== undefined ? ` (near ${request.near})` : ""}`, action: "connect a folder on this computer", why: request.why,
        phrase: { en: "Connect a folder on this computer", zh: "连接本机上的一个文件夹" },
        local: { kind: "folder", folder: "", ...(request.near !== undefined ? { target: request.near } : {}), ...(request.conversation !== undefined ? { conversation: request.conversation } : {}) },
      });
      input.log(`this computer: ${request.agentId} asked the person to connect a folder`);
    },
  };
  return {
    presence,
    reach,
    route: (route, request) => {
      const agents = () => input.registry.list().map(agent => ({ id: agent.id, name: agent.profile.name }));
      return thisComputerRoute(route, { ...request, ...shared, presence, shellToken: input.shellToken, agents, bundle, boxes, isDirectory, exists: existsSync, log: input.log });
    },
  };
}
