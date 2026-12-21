/**
 * An organisation's nodes (INV-1697, docs/96 §4): machines the organisation owns, each running its
 * boxes for the organisation. Three routes, all an Admin's, all only on an organisation:
 *
 *   - `POST /api/nodes/enrol` — the app on the node machine calls it with the session an Admin just
 *     got by signing in to the organisation there (Feishu or DingTalk, through `/login`; INV-1701).
 *     The organisation issues the node credential in the reply, once. Nobody types or copies a
 *     code: the sign-in is the proof. A non-Admin's session is refused, and so is the installation's
 *     own credential, which names nobody and so could not say who enrolled the machine.
 *   - `GET /api/nodes` — every node, its boxes, whether each is connected (or failed to start, and
 *     why), and when the node was last heard (its registrations repeat as a heartbeat;
 *     box-register-routes.ts).
 *   - `POST /api/nodes/revoke` — cuts the node off: every box on it is revoked as one box is
 *     (`POST /api/boxes/revoke`), and its credential is refused from then on.
 *
 * Also here, because it is a node rule: a node's native environment box opens to members only while
 * the box says its commands run under the OS sandbox (INV-1700, `confinement` in its health).
 */

import type { TokenRecord } from "./token-ledger.ts";
import { unrecordedMint } from "./admin-act.ts";
import type { BoxEntry } from "../box/boxes.ts";
import type { ConnectCodeStore, NodeBoxFailure, Registration } from "../box/connect-codes.ts";
import { apiError } from "./api-error.ts";

type Reply = { status: number; body: unknown };

/** A node's name: what a person reads in the Boxes list, and the prefix of its boxes' names. */
export const NODE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

export interface NodeRouteDeps {
  readJson: () => Promise<Record<string, unknown>>;
  refusedAdmin: () => boolean;
  /** A node's credential, minted: its `tokens.jsonl` line first, and it throws when it cannot be written (INV-2313). Revoked: said after. */
  recordMint: (record: TokenRecord) => void;
  recordToken: (record: TokenRecord) => void;
  /** The signed-in person, or undefined for the installation's own credential. */
  person: () => string | undefined;
  installationMode: () => "single-machine" | "organisation";
  connectCodes: ConnectCodeStore;
  box: (id: string) => BoxEntry | undefined;
  connected: (id: string) => boolean;
  /** Cuts one box off, as `POST /api/boxes/revoke` does. */
  revokeBox: (id: string) => void;
  log: (line: string) => void;
}

/**
 * One box of a node, as the organisation's Boxes list shows it: the box model's state and reason
 * (INV-1692, INV-712). A box the node said did not start is `failed`, with the node's words as its
 * message (INV-2390): a registered box that stopped starting, or one that never registered at all.
 */
function nodeBoxView(registration: Registration, failure: NodeBoxFailure | undefined, deps: Pick<NodeRouteDeps, "box" | "connected">) {
  const entry = deps.box(registration.boxId);
  const connected = entry !== undefined && deps.connected(entry.id);
  const state = registration.revoked !== undefined ? "revoked" : connected ? "connected" : failure !== undefined ? "failed" : "offline";
  return {
    id: registration.boxId,
    name: registration.name,
    kind: entry?.kind === "host" ? "native" : "docker", ...(entry?.screen === "native" ? { screen: true } : {}),
    state,
    ...(state === "revoked" ? { stateReason: "NodeRevoked" } : state === "offline" ? { stateReason: "NotAnswering" } : {}),
    ...(state === "failed" ? failedView(failure!) : {}),
    members: entry?.members ?? [],
    lastSeenAt: registration.lastSeenAt,
  };
}

function failedView(failure: NodeBoxFailure) {
  return { stateReason: "DaemonDidNotStart", stateMessage: failure.reason, failedAt: failure.at };
}

/** A node's boxes: those that registered, then those that never did because they did not start. */
function nodeBoxes(boxes: Registration[], failed: NodeBoxFailure[], deps: Pick<NodeRouteDeps, "box" | "connected">) {
  const failure = (name: string) => failed.find(entry => entry.name === name);
  const never = failed.filter(entry => !boxes.some(registration => registration.name === entry.name));
  return [
    ...boxes.map(registration => nodeBoxView(registration, failure(registration.name), deps)),
    ...never.map(entry => ({ name: entry.name, kind: entry.kind === "host" ? "native" : "docker", state: "failed", ...failedView(entry), members: [] })),
  ];
}

export async function nodeRoute(route: string, deps: NodeRouteDeps): Promise<Reply | undefined> {
  if (!route.startsWith("GET /api/nodes") && !route.startsWith("POST /api/nodes")) return undefined;
  if (deps.refusedAdmin()) return { status: 0, body: null };
  if (deps.installationMode() !== "organisation") return { status: 409, body: apiError("nodes-personal") };
  const { connectCodes, log } = deps;
  if (route === "GET /api/nodes") {
    const nodes = connectCodes.listNodes().map(({ boxes, failedBoxes, ...node }) => ({ ...node, boxes: nodeBoxes(boxes, failedBoxes ?? [], deps) }));
    return { status: 200, body: { nodes } };
  }
  const body = await deps.readJson();
  if (route === "POST /api/nodes/enrol") {
    const person = deps.person();
    if (person === undefined) return { status: 403, body: apiError("node-enrol-person-needed") };
    const name = String(body.name ?? "").trim();
    if (!NODE_NAME.test(name)) return { status: 400, body: apiError("node-name-invalid") };
    const unwritten = unrecordedMint(() => deps.recordMint({ at: new Date().toISOString(), event: "minted", kind: "node", label: name, by: person }));
    if (unwritten) return unwritten;
    const enrolled = connectCodes.enrolNode({ name, by: person });
    if (!enrolled.ok) return { status: 409, body: apiError("node-name-revoked", { name }) };
    log(`nodes: ${name} (${enrolled.node.id}) enrolled by ${person}`);
    return { status: 200, body: { node: enrolled.node, credential: enrolled.credential } };
  }
  if (route === "POST /api/nodes/revoke") {
    const which = String(body.node ?? "");
    const boxes = connectCodes.revokeNode(which, deps.person() ?? "operator");
    if (boxes === undefined) return { status: 404, body: apiError("node-named-unknown", { node: which }) };
    for (const id of boxes) deps.revokeBox(id);
    deps.recordToken({ at: new Date().toISOString(), event: "revoked", kind: "node", label: which, by: deps.person() ?? "operator", boxes });
    log(`nodes: ${which} revoked by ${deps.person() ?? "operator"}; ${boxes.length} box(es) cut off`);
    return { status: 200, body: { revoked: which, boxes } };
  }
  return undefined;
}

/** What `GET /api/boxes` adds to a node's box: which node it is on. */
export function nodeOfBox(connectCodes: ConnectCodeStore, boxId: string): { node: { id: string; name: string } } | Record<string, never> {
  const nodeId = connectCodes.registrationOf(boxId)?.nodeId;
  const node = nodeId === undefined ? undefined : connectCodes.listNodes().find(candidate => candidate.id === nodeId);
  return node === undefined ? {} : { node: { id: node.id, name: node.name } };
}

/** Include the version reported by this registration only, never the installation image. */
export function registeredBoxInfo(codes: ConnectCodeStore, id: string, connected: boolean) {
  const registration = codes.registrationOf(id);
  if (!registration) return undefined;
  return { ...nodeOfBox(codes, id), state: codes.stateOf(id, connected), lastSeenAt: registration.lastSeenAt,
    ...(registration.version !== undefined ? { version: registration.version } : {}) };
}

/**
 * Whether members may be set on this box now: a node's native environment opens to anybody only
 * while its health says commands run under the OS sandbox. Answers the refusal, or undefined.
 */
export async function nodeMembersRefusal(
  connectCodes: ConnectCodeStore,
  entry: BoxEntry,
  members: "everyone" | string[],
  confinement: () => Promise<{ active: boolean; reason?: string } | undefined>
): Promise<Reply | undefined> {
  if (entry.kind !== "host" || connectCodes.registrationOf(entry.id)?.nodeId === undefined) return undefined;
  if (Array.isArray(members) && members.length === 0) return undefined;
  const state = await confinement().catch(() => undefined);
  if (state?.active === true) return undefined;
  return { status: 409, body: apiError("node-native-unconfined", { box: entry.name, reason: state?.reason ?? "the box is not answering" }) };
}
