/**
 * Device credentials: a person's phone or desktop client (docs/106 §4.3, docs/110 §4, INV-2214).
 *
 * A device signs in once — through an organisation's DingTalk or Feishu door with PKCE, or by
 * scanning a pairing code a signed-in page shows — and from then on holds two tokens:
 *
 * - an **access token** (`lbxd_`), fifteen minutes, which the app keeps in memory and sends as
 *   `Authorization: Bearer` to `/api/v1`;
 * - a **refresh token** (`lbxr_`), which the app keeps in the phone's hardware-held keychain and
 *   trades at `POST /api/v1/auth/refresh` for a new pair. **Every refresh rotates it**: the one
 *   presented is spent, and a new one is issued in the same family.
 *
 * A spent refresh token presented again means two holders of one token — the device and somebody
 * who copied it — and the server cannot tell which is which, so it ends them both: the device is
 * removed with the reason `refresh-reuse`, and both get `access-removed`. Two exceptions keep a
 * device's own retry from signing it out. Within **30 seconds** of a token being spent, presenting it
 * again is answered `refresh-superseded` and ends nothing: the device's other process (the
 * notification extension, docs/110 §4) won the race and holds the new pair. And a retry that carries
 * the first request's `Idempotency-Key` within those 30 seconds gets the first answer again (the
 * frame's memory-only replay for answers that hold a secret, frame.ts).
 *
 * Kept: `<home>/devices.json`, 0600, replaced whole on every change, holding for each device who it
 * acts for, the sign-in it came from, its name and platform, its scopes, and the SHA-256 of every
 * token it holds — never one of its tokens. The one thing kept as given is the push gateway's
 * capability for the phone (`LumenPushToken[…]`, docs/110 §5), because it is what a wake is sent to; it
 * goes when the device ends, however it ends, and when the gateway says the app is gone (INV-2326). A spent refresh token is kept as the first 128 bits of its hash and
 * when, for 30 days — the longest an unspent one lives — so a reuse is recognised however often the
 * device refreshed; a removed device is kept until its last token's time is over, so a phone that calls later is told `access-removed` (wipe what you cached) rather than
 * "unknown token". Every sign-in, rotation, family revoke and removal is a line of `tokens.jsonl`
 * with who did it (token-ledger.ts).
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Scope } from "./client-api/schema.ts";
import type { ClientCredential } from "./mcp-tokens.ts";
import type { TokenRecord } from "./token-ledger.ts";

export const ACCESS_TTL_MS = 15 * 60_000;
/** A refresh token not used for this long is over: the device signs in again. Each rotation starts it anew. */
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;
/** However often it rotates, a device's sign-in ends a year after it was made, as the longest token this installation mints. */
export const FAMILY_TTL_MS = 365 * 24 * 60 * 60_000;
/** How long a spent refresh token may come back without ending the device: one process of the device lost the race to another. */
export const REFRESH_OVERLAP_MS = 30_000;
/** A spent refresh token is known again for as long as an unspent one could live: thirty days. */
const SPENT_KEPT_MS = REFRESH_TTL_MS;
/**
 * And at most this many per device: thirty days of a refresh every fifteen minutes (2,880), with room. Kept as the
 * first 128 bits of the hash and the time, about 50 bytes each, so a device refreshing all month costs ~150 KB.
 */
const SPENT_KEPT = 3_200;
const SPENT_HASH = 32;

export const ACCESS_PREFIX = "lbxd_";
export const REFRESH_PREFIX = "lbxr_";

/** Why a device stopped: removed by its person or an Admin, signed out from itself, its person's access ended, or its refresh token used twice. */
export type DeviceEnd = "removed" | "signed-out" | "access-ended" | "refresh-reuse";

/** How a device is woken (`PUT /api/v1/devices/self/push`): the gateway's capability for it, the app's handle, and what for. */
export interface DevicePush {
  token: string;
  connId: string;
  level: "needs-you" | "needs-you-and-completions";
  /** Quiet hours, local `HH:MM` in `timeZone`: nothing wakes it from `from` until `until`. */
  quiet?: { from: string; until: string; timeZone: string };
  updatedAt: string;
}

interface StoredDevice {
  pilotAudience?: string;
  id: string;
  /** The roster person it acts for. */
  principalId: string;
  /** The sign-in it was made from (`dingtalk:<userid>`, a page session's identity), or the roster id when nobody signed in (`via: person`). */
  identity: string;
  via: "sign-in" | "person";
  method: "oauth" | "pairing";
  /** The door it signed in through, for `oauth`. */
  providerId?: string;
  name: string;
  platform: string;
  scopes: Scope[];
  createdAt: string;
  /** To the minute. */
  lastUsedAt?: string;
  familyId: string;
  familyExpiresAt: string;
  /** The device's own signing key for step-up proofs (docs/110 §4): an id it names and a P-256 public key (SPKI, base64url). */
  stepUpKey?: { id: string; publicKey: string };
  /** Paired through the relay (personal mode, src/web/phone-relay.ts): the phone's X25519 static key it reconnects with (base64url), and its push handle. */
  relay?: { publicKey: string; connId: string };
  /** Woken by push, while it lives (INV-2326). */
  push?: DevicePush;
  access: { hash: string; expiresAt: string }[];
  /** Refresh tokens not yet spent. */
  refresh: { hash: string; issuedAt: string; expiresAt: string }[];
  /** Refresh tokens spent: the first 128 bits of each hash, and when (ms), oldest first. */
  spent?: [string, number][];
  endedAt?: string;
  endedBy?: string;
  endedWhy?: DeviceEnd;
}

/** A device as its person and the page see it: never a token, never a hash. */
export interface DeviceView {
  id: string;
  principalId: string;
  name: string;
  platform: string;
  method: "oauth" | "pairing";
  providerId?: string;
  scopes: Scope[];
  createdAt: string;
  lastUsedAt?: string;
  hasStepUpKey: boolean;
  /** Whether it asked to be woken. */
  push: boolean;
}

/** Who a device acts for and the sign-in it came from: what `holds` is asked about. */
export type DeviceHolder = { pilotAudience?: string; principalId: string; identity: string; via: "sign-in" | "person" };
type Refreshed = { tokens: IssuedTokens; device: DeviceView } | { refused: "invalid" | "expired" | "removed" | "superseded" | "reused" };

export interface IssuedTokens {
  deviceId: string;
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
  scopes: Scope[];
}

const hashOf = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
const same = (a: string, b: string) => { const left = Buffer.from(a, "hex"), right = Buffer.from(b, "hex"); return left.length === right.length && left.length > 0 && timingSafeEqual(left, right); };
const at = (ms: number) => new Date(ms).toISOString();
const viewOf = (device: StoredDevice): DeviceView => ({
  id: device.id, principalId: device.principalId, name: device.name, platform: device.platform, method: device.method,
  ...(device.providerId !== undefined ? { providerId: device.providerId } : {}), scopes: [...device.scopes], createdAt: device.createdAt,
  ...(device.lastUsedAt !== undefined ? { lastUsedAt: device.lastUsedAt } : {}), hasStepUpKey: device.stepUpKey !== undefined, push: device.push !== undefined,
});
const credentialOf = (device: StoredDevice, expiresAt: string): ClientCredential => ({
  id: device.id, kind: "device", principalId: device.principalId, label: device.name, scopes: [...device.scopes], createdAt: device.createdAt, expiresAt,
  ...(device.lastUsedAt !== undefined ? { lastUsedAt: device.lastUsedAt } : {}),
});

export interface DeviceSignInInput {
  pilotAudience?: string;
  principalId: string;
  identity: string;
  via: "sign-in" | "person";
  method: "oauth" | "pairing";
  providerId?: string;
  name: string;
  platform: string;
  scopes: readonly Scope[];
  stepUpKey?: { id: string; publicKey: string };
  relay?: { publicKey: string; connId: string };
  /** Who made it, for the record: the person, or who showed the pairing code. */
  by: string;
  /** The sign-in the pairing code was shown after (recent-sign-in.ts), for the record. */
  signedInAt?: string;
}

export class DeviceStore {
  private devices: StoredDevice[] = [];
  private readOnly = false;

  constructor(
    private readonly path?: string, warn: (line: string) => void = () => {}, private readonly record: (record: TokenRecord) => void = () => {}, private readonly now: () => Date = () => new Date(),
    /** A sign-in's line, before the device exists; throws when it cannot be written, and no device is made (docs/111 §7, INV-2313). */
    private readonly recordMint: (record: TokenRecord) => void = record,
  ) {
    if (path === undefined || !existsSync(path)) return;
    try {
      this.devices = ((JSON.parse(readFileSync(path, "utf8")) as { devices?: StoredDevice[] }).devices ?? []).filter(device => typeof device.id === "string" && Array.isArray(device.refresh));
      // Devices paired before v1.9 already carry the installation's fixed desktop-view grant.
      for (const device of this.devices) {
        if (Array.isArray(device.scopes) && device.scopes.includes("desktop:view") && !device.scopes.includes("desktop:clipboard")) device.scopes.push("desktop:clipboard");
      }
    } catch (error) {
      // Unreadable is not "no devices": every phone would be told its access was removed and wipe itself. Say so, accept none, keep the file.
      warn(`devices: ${path} is unreadable (${error instanceof Error ? error.message : String(error)}); no device is accepted until it is fixed`);
      this.readOnly = true;
    }
  }

  private save(): void {
    if (this.path === undefined || this.readOnly) return;
    const now = this.now().getTime();
    // A device ended or out of time is kept while any of its tokens could still be presented, then forgotten.
    this.devices = this.devices.filter(device => [...device.access, ...device.refresh].some(token => Date.parse(token.expiresAt) > now) || (device.endedAt === undefined && Date.parse(device.familyExpiresAt) > now));
    const partial = `${this.path}.partial`;
    writeFileSync(partial, `${JSON.stringify({ devices: this.devices }, null, 2)}\n`, { mode: 0o600 });
    chmodSync(partial, 0o600);
    renameSync(partial, this.path);
  }

  /** A new pair for a device: the tokens are in the answer and nowhere else. */
  private mintPair(device: StoredDevice, now: number): IssuedTokens {
    const accessToken = `${ACCESS_PREFIX}${randomBytes(32).toString("hex")}`, refreshToken = `${REFRESH_PREFIX}${randomBytes(32).toString("hex")}`;
    // Neither outlives the device's sign-in: a refresh a minute before its year is up gives a minute.
    const familyEnds = Date.parse(device.familyExpiresAt);
    const accessTokenExpiresAt = at(Math.min(now + ACCESS_TTL_MS, familyEnds)), refreshTokenExpiresAt = at(Math.min(now + REFRESH_TTL_MS, familyEnds));
    device.access = [...device.access.filter(token => Date.parse(token.expiresAt) > now), { hash: hashOf(accessToken), expiresAt: accessTokenExpiresAt }];
    device.refresh.push({ hash: hashOf(refreshToken), issuedAt: at(now), expiresAt: refreshTokenExpiresAt });
    return { deviceId: device.id, accessToken, accessTokenExpiresAt, refreshToken, refreshTokenExpiresAt, scopes: [...device.scopes] };
  }

  /** A device signed in: a new device, a new family, its first pair. */
  signIn(input: DeviceSignInInput): { device: DeviceView; tokens: IssuedTokens } {
    if (this.readOnly) throw new Error("devices.json is unreadable: no device can sign in until it is fixed");
    const now = this.now().getTime();
    const device: StoredDevice = {
      ...(input.pilotAudience !== undefined ? { pilotAudience: input.pilotAudience } : {}),
      id: `dev_${randomBytes(8).toString("hex")}`, principalId: input.principalId, identity: input.identity, via: input.via, method: input.method,
      ...(input.providerId !== undefined ? { providerId: input.providerId } : {}), name: input.name.trim().slice(0, 60) || "unnamed", platform: input.platform,
      scopes: [...new Set(input.scopes)], createdAt: at(now), familyId: `fam_${randomBytes(8).toString("hex")}`, familyExpiresAt: at(now + FAMILY_TTL_MS),
      ...(input.stepUpKey !== undefined ? { stepUpKey: input.stepUpKey } : {}), ...(input.relay !== undefined ? { relay: input.relay } : {}), access: [], refresh: [],
    };
    this.recordMint({
      at: device.createdAt, event: "minted", kind: "device", id: device.id, for: device.principalId, label: device.name, scopes: device.scopes, expiresAt: device.familyExpiresAt,
      method: device.method, ...(device.providerId !== undefined ? { provider: device.providerId } : {}), family: device.familyId, by: input.by,
      ...(input.signedInAt !== undefined ? { signedInAt: input.signedInAt } : {}),
    });
    const tokens = this.mintPair(device, now);
    this.devices.push(device);
    this.save();
    return { device: viewOf(device), tokens };
  }

  private byAccess(presented: string): StoredDevice | undefined {
    const hash = hashOf(presented);
    return this.devices.find(device => device.access.some(token => same(token.hash, hash)));
  }

  /**
   * The device credential an access token is, or why not. `holds` says whether the sign-in the device was
   * made from is still its person's: a sign-in an Admin took away ends the device with it.
   */
  clientFor(presented: string | undefined, holds: (device: DeviceHolder) => boolean): { credential: ClientCredential } | { refused: "invalid" | "expired" | "removed" } {
    if (presented === undefined || !presented.startsWith(ACCESS_PREFIX) || this.readOnly) return { refused: "invalid" };
    const device = this.byAccess(presented);
    if (device === undefined) return { refused: "invalid" };
    if (device.endedAt !== undefined || !holds(device)) return { refused: "removed" };
    const token = device.access.find(entry => same(entry.hash, hashOf(presented)))!;
    if (Date.parse(token.expiresAt) <= this.now().getTime()) return { refused: "expired" };
    return { credential: credentialOf(device, token.expiresAt) };
  }

  /**
   * A refresh token for a new pair, or why not: `invalid` (not one this store issued), `expired`, `removed`
   * (the device ended), `superseded` (spent within the last 30 seconds: nothing ends), `reused` (spent
   * longer ago: the device ends now, for both holders).
   */
  refresh(presented: string, holds: (device: DeviceHolder) => boolean): Refreshed {
    if (!presented.startsWith(REFRESH_PREFIX) || this.readOnly) return { refused: "invalid" };
    const hash = hashOf(presented), now = this.now().getTime();
    const short = hash.slice(0, SPENT_HASH);
    const spentOf = (device: StoredDevice) => device.spent?.find(([prefix]) => same(prefix, short));
    const device = this.devices.find(entry => entry.refresh.some(token => same(token.hash, hash)) || spentOf(entry) !== undefined);
    if (device === undefined) return { refused: "invalid" };
    if (device.endedAt !== undefined || !holds(device)) return { refused: "removed" };
    const token = device.refresh.find(entry => same(entry.hash, hash));
    if (token === undefined) {
      if (now - spentOf(device)![1] <= REFRESH_OVERLAP_MS) return { refused: "superseded" };
      this.end(device, "refresh-reuse", "refresh-reuse");
      return { refused: "reused" };
    }
    if (Date.parse(token.expiresAt) <= now) return { refused: "expired" };
    // A rotation that cannot be written is not made: the device keeps the token it presented, as the file does.
    const before = structuredClone(device);
    device.lastUsedAt = `${at(now).slice(0, 16)}:00.000Z`;
    // Spent: kept as a short hash for thirty days, to know it again; the unspent ones that are still in time stay.
    device.refresh = device.refresh.filter(entry => entry !== token && Date.parse(entry.expiresAt) > now);
    device.spent = [...(device.spent ?? []).filter(([, when]) => now - when < SPENT_KEPT_MS), [short, now] as [string, number]].slice(-SPENT_KEPT);
    const tokens = this.mintPair(device, now);
    try {
      this.save();
    } catch (error) {
      const index = this.devices.findIndex(entry => entry.id === before.id);
      if (index >= 0) this.devices[index] = before; else this.devices.push(before);
      throw error;
    }
    this.record({ at: at(now), event: "rotated", kind: "device", id: device.id, for: device.principalId, family: device.familyId, by: device.principalId });
    return { tokens, device: viewOf(device) };
  }

  /** Notes a use, to the minute, and answers that minute: the file is written at most once a minute per device. */
  touch(id: string): string {
    const minute = `${this.now().toISOString().slice(0, 16)}:00.000Z`;
    const device = this.devices.find(entry => entry.id === id);
    if (device === undefined || device.lastUsedAt === minute) return minute;
    device.lastUsedAt = minute;
    this.save();
    return minute;
  }

  /** A person's devices that still sign in, newest first. */
  list(principalId: string): DeviceView[] {
    const now = this.now().getTime();
    return this.devices.filter(device => device.principalId === principalId && device.endedAt === undefined && Date.parse(device.familyExpiresAt) > now).reverse().map(viewOf);
  }

  /** Whether device `id` still works: not ended, its family's time not over, its sign-in still its person's. What an open desktop asks (INV-2214). */
  live(id: string, holds: (device: DeviceHolder) => boolean): boolean {
    const device = this.devices.find(entry => entry.id === id);
    return device !== undefined && device.endedAt === undefined && Date.parse(device.familyExpiresAt) > this.now().getTime() && holds(device);
  }

  /** The device `id`, live, when `may` allows it. */
  get(id: string, may: (device: DeviceView) => boolean = () => true): DeviceView | undefined {
    const device = this.devices.find(entry => entry.id === id && entry.endedAt === undefined);
    return device !== undefined && may(viewOf(device)) ? viewOf(device) : undefined;
  }

  /** The live device that reconnects through the relay with this static key, while its sign-in is still its person's; and its push handle. */
  byRelayKey(publicKey: string, holds: (device: DeviceHolder) => boolean): { device: DeviceView; connId: string } | undefined {
    const now = this.now().getTime();
    const device = this.readOnly ? undefined : this.devices.find(entry => entry.relay?.publicKey === publicKey && entry.endedAt === undefined && Date.parse(entry.familyExpiresAt) > now);
    return device !== undefined && holds(device) ? { device: viewOf(device), connId: device.relay!.connId } : undefined;
  }

  /** The step-up key a device registered, for checking its proofs (INV-2214 part 2). */
  stepUpKeyOf(id: string): { id: string; publicKey: string } | undefined {
    return this.devices.find(entry => entry.id === id && entry.endedAt === undefined)?.stepUpKey;
  }

  /** How live device `id` is to be woken from now on; undefined when there is no such device. */
  setPush(id: string, push: Omit<DevicePush, "updatedAt">): DevicePush | undefined {
    const device = this.devices.find(entry => entry.id === id && entry.endedAt === undefined);
    if (device === undefined || this.readOnly) return undefined;
    // One phone, one installation of the app: the same capability on another device of this store is that device's no longer.
    for (const other of this.devices) if (other !== device && other.push?.token === push.token) delete other.push;
    device.push = { ...push, updatedAt: at(this.now().getTime()) };
    this.save();
    return device.push;
  }

  /** Device `id` is woken no more. Whether it was. */
  clearPush(id: string): boolean {
    const device = this.devices.find(entry => entry.id === id);
    if (device?.push === undefined) return false;
    const before = device.push;
    delete device.push;
    // Not written, not cleared: a retry finds it still there, and so does a restart.
    try { this.save(); } catch (error) { device.push = before; throw error; }
    return true;
  }

  /** The gateway said the app behind this capability is gone (`DeviceNotRegistered`): whichever device held it is woken no more. */
  dropPushToken(token: string): number {
    const holding = this.devices.filter(device => device.push?.token === token);
    for (const device of holding) delete device.push;
    if (holding.length > 0) this.save();
    return holding.length;
  }

  /**
   * Every device that may be woken now — live, its sign-in still its person's, and holding a token it can still read with or
   * refresh (one idle past its refresh token's thirty days signs in again, as a new device) — as the credential a call on its behalf is made with.
   */
  pushTargets(holds: (device: DeviceHolder) => boolean): { credential: ClientCredential; push: DevicePush }[] {
    const now = this.now().getTime();
    const usable = (device: StoredDevice) => [...device.access, ...device.refresh].some(token => Date.parse(token.expiresAt) > now);
    return this.devices.filter(device => device.push !== undefined && device.endedAt === undefined && Date.parse(device.familyExpiresAt) > now && usable(device) && holds(device))
      .map(device => ({ credential: credentialOf(device, device.familyExpiresAt), push: device.push! }));
  }

  private end(device: StoredDevice, why: DeviceEnd, by: string): void {
    // An ended device is woken no more: its push token goes with it, whoever ended it and why.
    delete device.push;
    device.endedAt = at(this.now().getTime());
    device.endedBy = by;
    device.endedWhy = why;
    this.save();
    this.record({ at: device.endedAt, event: "revoked", kind: "device", id: device.id, for: device.principalId, label: device.name, family: device.familyId, by, reason: why });
  }

  /** Ends the device `id` when `may` allows it: its tokens stop at once. False when none matches. */
  remove(id: string, why: Exclude<DeviceEnd, "refresh-reuse" | "access-ended">, by: string, may: (device: DeviceView) => boolean = () => true): boolean {
    const device = this.devices.find(entry => entry.id === id && entry.endedAt === undefined && may(viewOf(entry)));
    if (device === undefined) return false;
    this.end(device, why, by);
    return true;
  }

  /**
   * Devices that end when somebody's access does (a directory sync's *left*, an Admin removing them, a
   * sign-out everywhere). `signInOnly`: only those made from these sign-ins, for a person who keeps another
   * way in; otherwise every device of these people or sign-ins. How many ended.
   */
  endFor(ids: readonly string[], signInOnly: boolean, by: string, why: DeviceEnd = "access-ended"): number {
    const ending = this.devices.filter(device => device.endedAt === undefined && ((ids.includes(device.identity) && device.via === "sign-in") || (!signInOnly && ids.includes(device.principalId))));
    for (const device of ending) this.end(device, why, by);
    return ending.length;
  }
}
