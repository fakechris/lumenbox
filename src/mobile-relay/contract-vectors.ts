/**
 * The relay's test vectors for the phone apps (docs/110 §1, §3.2; INV-2217): what this
 * implementation sends, from fixed keys, so a Swift or Kotlin implementation can be held to the
 * same bytes. Exported into the contract package by scripts/contract-package.mjs and replayed by
 * its check; noise.test.ts reads the official vectors from here, so they have one home.
 *
 * Six sets:
 * - **cacophony**: the Noise specification's own vectors for the two protocols the relay speaks,
 *   unmodified (their prologue is "John Galt"), from rweather/noise-c's tests/vector/cacophony.txt.
 * - **relay**: the same two protocols with this relay's prologue `lumenbox-relay/1` and the payloads
 *   it sends — a pairing request and its answer (Noise_NK), a reconnect and its admission
 *   (Noise_IK) — then two transport messages each way, and the handshake hash.
 * - **records**: the authenticated chunk framing (records.ts) under a fixed transport key, nonce 0
 *   onward, at the boundary: an empty record, a short one, one of exactly 65,509 bytes (one full
 *   chunk: 65,535 − 16-byte tag − 10-byte header) and one of 65,510 (two chunks). Large plaintexts
 *   are byte `i` = `i mod 251`, given by their SHA-256 and length rather than spelled out; a
 *   tampered record that must be refused.
 * - **mux**: a whole exchange between a phone's and a host's multiplexer (mux.ts) over the relay
 *   IK session, with a 16-byte window so credit runs out: a request and its answer, a stream whose
 *   40 bytes need two `window_update`s, its end, and the host's sleep notice. Every wire record in
 *   the order sent, with what it decrypts to.
 * - **installation id**: a personal installation's `Meta.installation.id` from the host public key
 *   (INV-2751), so a phone can check the id against the key it pinned.
 * - **pairing code**: the NK handshake in which a phone asks what a scanned code is, and the answer. In a
 *   file of its own: an app counts the handshakes of the relay set.
 */
import { createHash } from "node:crypto";
import {
  CipherState,
  LUMENBOX_RELAY_PROLOGUE,
  type NoiseSession,
  respondIk,
  respondNk,
  startIkInitiator,
  startNkInitiator,
  x25519KeypairFromPrivate,
} from "./noise.ts";
import { RelayMux } from "./mux.ts";
import { INSTALLATION_ID_DOMAIN, installationIdOf } from "./pairing.ts";
import { CHUNK_HEADER_BYTES, MAX_CHUNK_DATA_BYTES, openRecord, RECORD_KIND_BINARY, RECORD_KIND_CONTROL, RECORD_KIND_TEXT, sealRecord, type RecordKind } from "./records.ts";

type Hex = string;
export interface HandshakeVector {
  protocol: string;
  source?: string;
  prologue: Hex;
  initStatic?: Hex;
  initEphemeral: Hex;
  respStatic: Hex;
  respStaticPub: Hex;
  respEphemeral: Hex;
  handshakeHash?: Hex;
  /** [0] and [1] the handshake; [2..] transport, initiator → responder at even indexes. */
  messages: { payload: Hex; ciphertext: Hex }[];
}

const CACOPHONY = "rweather/noise-c tests/vector/cacophony.txt (MIT, Copyright (C) 2016 Southern Storm Software, Pty Ltd.), commit c2fa0ad9, sha256 e1b0c410…37538c9";

/** The Noise specification's vectors (Revision 34), copied unmodified: the file's one NK and one IK entry. */
export const CACOPHONY_VECTORS: readonly HandshakeVector[] = [
  {
    protocol: "Noise_NK_25519_ChaChaPoly_SHA256", source: CACOPHONY,
    prologue: "4a6f686e2047616c74",
    initEphemeral: "893e28b9dc6ca8d611ab664754b8ceb7bac5117349a4439a6b0569da977c464a",
    respStatic: "4a3acbfdb163dec651dfa3194dece676d437029c62a408b4c5ea9114246e4893",
    respStaticPub: "31e0303fd6418d2f8c0e78b91f22e8caed0fbe48656dcf4767e4834f701b8f62",
    respEphemeral: "bbdb4cdbd309f1a1f2e1456967fe288cadd6f712d65dc7b7793d5e63da6b375b",
    messages: [
      { payload: "4c756477696720766f6e204d69736573", ciphertext: "ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c79448134d00711fdb390a0d178fa008f6d47d2891e5ea18ae136c3b4c23ac384efb0" },
      { payload: "4d757272617920526f746862617264", ciphertext: "95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f1448088438ea16e3701bc0d77744f117bee22451c9afa7f4cdbbcff00c04a8ee0913c88" },
      { payload: "462e20412e20486179656b", ciphertext: "a62de29ce27cb80245d440d986ed816c156e9d757d7008df2198b0" },
      { payload: "4361726c204d656e676572", ciphertext: "174a35f11c689f4530d7208618e0564ae12f2f50ba8eb4df5382ff" },
      { payload: "4a65616e2d426170746973746520536179", ciphertext: "337e475ebb8eae60f91974c4e455a5af38d1d8628d1803b160d60442874b0a1777" },
      { payload: "457567656e2042f6686d20766f6e2042617765726b", ciphertext: "047e80e060b7bb08b53c5a23dfe9920cae135b9d1dc6302fc475003062723700366346ac9d" },
    ],
  },
  {
    protocol: "Noise_IK_25519_ChaChaPoly_SHA256", source: CACOPHONY,
    prologue: "4a6f686e2047616c74",
    initStatic: "e61ef9919cde45dd5f82166404bd08e38bceb5dfdfded0a34c8df7ed542214d1",
    initEphemeral: "893e28b9dc6ca8d611ab664754b8ceb7bac5117349a4439a6b0569da977c464a",
    respStatic: "4a3acbfdb163dec651dfa3194dece676d437029c62a408b4c5ea9114246e4893",
    respStaticPub: "31e0303fd6418d2f8c0e78b91f22e8caed0fbe48656dcf4767e4834f701b8f62",
    respEphemeral: "bbdb4cdbd309f1a1f2e1456967fe288cadd6f712d65dc7b7793d5e63da6b375b",
    messages: [
      { payload: "4c756477696720766f6e204d69736573", ciphertext:
        "ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c7944718da798efbcd91528520204f904b9bd6c7413dccdc214d9" +
        "51e15253e39987f18146e8cd0873654207148333479d4d16c289f0294b29960a72f48e0b7bba2e89083169825e59642148d492020664ccf7" },
      { payload: "4d757272617920526f746862617264", ciphertext: "95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f1448088435361e70b2ed446e6c9ec387d1d6b3b840f194e373979d241b203c4acafccf5" },
      { payload: "462e20412e20486179656b", ciphertext: "050e9f3c8fac16b68dbce8f8c4bfbf6617c897f9ada4aa29aa19c8" },
      { payload: "4361726c204d656e676572", ciphertext: "344233a6cabb7141d80f3da2fedc311d9646bbb0f505afe403a667" },
      { payload: "4a65616e2d426170746973746520536179", ciphertext: "62cdeeb172ad7ade7aa7d9e069da5790f12331bfa00177787a1d0810c67dc3b2b4" },
      { payload: "457567656e2042f6686d20766f6e2042617765726b", ciphertext: "029bead1b40992327044d409d9a1f3ad8f36c3c452775d557e18bbeb2e8dfcead32d514024" },
    ],
  },
];

const hex = (value: string): Uint8Array => new Uint8Array(Buffer.from(value, "hex"));
const toHex = (bytes: Uint8Array): Hex => Buffer.from(bytes).toString("hex");
const utf8 = (text: string): Hex => Buffer.from(text, "utf8").toString("hex");
const fill = (byte: number): Hex => byte.toString(16).padStart(2, "0").repeat(32);

/** Fixed keys for the relay's own vectors: the Mac's static key, the phone's, and each side's ephemeral per handshake. */
const KEYS = { host: fill(0x11), phone: fill(0x22), nkPhoneEphemeral: fill(0x33), nkHostEphemeral: fill(0x44), ikPhoneEphemeral: fill(0x55), ikHostEphemeral: fill(0x66) };
const b64u = (value: string) => Buffer.from(value, "hex").toString("base64url");

/** What connectors.ts sends in a pairing (`pair_hello`) and answers (`pair_ready`), in its key order, with fixed values. */
function pairingPayloads(): { request: string; reply: string } {
  const phonePub = toHex(x25519KeypairFromPrivate(hex(KEYS.phone)).publicKey);
  return {
    request: JSON.stringify({ pairSecret: b64u(fill(0x77)), deviceStaticPub: b64u(phonePub), deviceName: "Ana's phone", platform: "ios" }),
    reply: JSON.stringify({ deviceId: "dev-0001", connId: "conn_0001", scopes: ["agents:read", "work:read", "chat:read", "chat:write"] }),
  };
}

/** A handshake, then transport messages alternating initiator → responder, from fixed keys. */
function handshake(kind: "NK" | "IK", payloads: [string, string], transport: string[]): { vector: HandshakeVector; initiator: NoiseSession; responder: NoiseSession } {
  const host = x25519KeypairFromPrivate(hex(KEYS.host));
  const phone = x25519KeypairFromPrivate(hex(KEYS.phone));
  const [initEphemeral, respEphemeral] = kind === "NK" ? [KEYS.nkPhoneEphemeral, KEYS.nkHostEphemeral] : [KEYS.ikPhoneEphemeral, KEYS.ikHostEphemeral];
  const started = kind === "NK"
    ? startNkInitiator({ responderStaticPublicKey: host.publicKey, prologue: LUMENBOX_RELAY_PROLOGUE, payload: Buffer.from(payloads[0]), ephemeralPrivateKey: hex(initEphemeral) })
    : startIkInitiator({ initiatorStaticKeypair: phone, responderStaticPublicKey: host.publicKey, prologue: LUMENBOX_RELAY_PROLOGUE, payload: Buffer.from(payloads[0]), ephemeralPrivateKey: hex(initEphemeral) });
  const answer = { responderStaticKeypair: host, message1: started.message1, prologue: LUMENBOX_RELAY_PROLOGUE, responsePayload: Buffer.from(payloads[1]), ephemeralPrivateKey: hex(respEphemeral) };
  const responded = kind === "NK" ? respondNk(answer) : respondIk(answer);
  const done = started.state.completeMessage2(responded.message2);
  const messages = [{ payload: utf8(payloads[0]), ciphertext: toHex(started.message1) }, { payload: utf8(payloads[1]), ciphertext: toHex(responded.message2) }];
  transport.forEach((text, i) => {
    const from = i % 2 === 0 ? done.session : responded.session;
    const to = i % 2 === 0 ? responded.session : done.session;
    const ct = from.send.encryptWithAd(new Uint8Array(0), Buffer.from(text));
    to.receive.decryptWithAd(new Uint8Array(0), ct);
    messages.push({ payload: utf8(text), ciphertext: toHex(ct) });
  });
  return {
    vector: {
      protocol: `Noise_${kind}_25519_ChaChaPoly_SHA256`, prologue: toHex(LUMENBOX_RELAY_PROLOGUE),
      ...(kind === "IK" ? { initStatic: KEYS.phone } : {}),
      initEphemeral, respStatic: KEYS.host, respStaticPub: toHex(host.publicKey), respEphemeral,
      handshakeHash: toHex(done.session.handshakeHash), messages,
    },
    initiator: done.session,
    responder: responded.session,
  };
}

export function relayVectors(): HandshakeVector[] {
  const pairing = pairingPayloads();
  const transport = ["phone to Mac, first", "Mac to phone, first", "phone to Mac, second", "Mac to phone, second"];
  return [
    handshake("NK", [pairing.request, pairing.reply], transport).vector,
    // A reconnect sends no payload; the Mac admits the device with its id and scopes (connectors.ts `ik_hello`).
    handshake("IK", ["", JSON.stringify({ deviceId: "dev-0001", scopes: ["agents:read", "work:read", "chat:read", "chat:write"] })], transport).vector,
  ];
}

/** A phone asks what the code it scanned is, and the Mac answers (client-api/pairing-code.ts): the pairing's own channel and keys, no transport after. */
export function pairingCodeVectors(): HandshakeVector[] {
  const installation = { mode: "single-machine", id: installationIdVectors().vectors[0]!.installationId, name: "Ana's Mac" };
  return [
    { status: "ready", installation, account: { name: "Ana" }, expiresInSeconds: 97, expiresAt: "2027-01-01T00:02:00Z" },
    { status: "expired", installation },
    { status: "used", installation },
    { status: "unknown" },
  ].map(answer => handshake("NK", [JSON.stringify({ describe: true, pairSecret: b64u(fill(0x77)) }), JSON.stringify(answer)], []).vector);
}

/** The relay IK session pair the mux vectors run over (a fresh one each call: the same keys give the same session). */
function ikSessions(): { phone: NoiseSession; host: NoiseSession } {
  const { initiator, responder } = handshake("IK", ["", JSON.stringify({ deviceId: "dev-0001", scopes: ["agents:read", "work:read", "chat:read", "chat:write"] })], []);
  return { phone: initiator, host: responder };
}

// --- records ------------------------------------------------------------------------------------

export const RECORD_KEY: Hex = fill(0x88);
/** The bytes of a large vector's plaintext: byte `i` is `i mod 251`. */
export function patterned(length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) out[i] = i % 251;
  return out;
}

export interface RecordVector {
  name: string;
  kind: RecordKind;
  streamId: number;
  /** The nonce the first chunk is sealed with; each vector starts from a fresh state. */
  firstNonce: 0;
  plaintextLength: number;
  /** Spelled out when short; otherwise `patterned(plaintextLength)`. */
  plaintext?: Hex;
  plaintextPattern?: "i mod 251";
  chunks: { flags: number; dataLength: number; ciphertextLength: number }[];
  wireLength: number;
  wire?: Hex;
  wireSha256: Hex;
  wireHead: Hex;
}

const SPELL_OUT = 256;

function recordVector(name: string, kind: RecordKind, streamId: number, plaintext: Uint8Array): RecordVector {
  const wire = sealRecord(new CipherState(hex(RECORD_KEY)), { kind, streamId, payload: plaintext });
  const chunks: RecordVector["chunks"] = [];
  for (let at = 0, i = 0; at < wire.byteLength; i += 1) {
    const ciphertextLength = Buffer.from(wire.buffer, wire.byteOffset + at, 2).readUInt16BE(0);
    const dataLength = ciphertextLength - 16 - CHUNK_HEADER_BYTES;
    const last = at + 2 + ciphertextLength >= wire.byteLength;
    chunks.push({ flags: (i === 0 ? 1 : 0) | (last ? 2 : 0), dataLength, ciphertextLength });
    at += 2 + ciphertextLength;
  }
  const short = plaintext.byteLength <= SPELL_OUT;
  return {
    name, kind, streamId, firstNonce: 0, plaintextLength: plaintext.byteLength,
    ...(short ? { plaintext: toHex(plaintext) } : { plaintextPattern: "i mod 251" as const }),
    chunks, wireLength: wire.byteLength, ...(short ? { wire: toHex(wire) } : {}),
    wireSha256: createHash("sha256").update(wire).digest("hex"), wireHead: toHex(wire.subarray(0, 64)),
  };
}

export function recordVectors(): { key: Hex; maxChunkData: number; vectors: RecordVector[]; refused: { name: string; wire: Hex; because: string }[] } {
  const vectors = [
    recordVector("empty text record", RECORD_KIND_TEXT, 1, new Uint8Array(0)),
    recordVector("short text record", RECORD_KIND_TEXT, 3, Buffer.from("hello, phone")),
    recordVector("control record on stream 0", RECORD_KIND_CONTROL, 0, Buffer.from(JSON.stringify({ type: "window_update", streamId: 5, deltaBytes: 16 }))),
    recordVector("one full chunk: 65,509 bytes", RECORD_KIND_BINARY, 5, patterned(MAX_CHUNK_DATA_BYTES)),
    recordVector("one byte over: 65,510 bytes in two chunks", RECORD_KIND_BINARY, 7, patterned(MAX_CHUNK_DATA_BYTES + 1)),
  ];
  const short = Buffer.from(vectors[1]!.wire!, "hex");
  const tampered = Buffer.from(short);
  tampered.writeUInt8(tampered.readUInt8(tampered.byteLength - 1) ^ 0x01, tampered.byteLength - 1);
  return {
    key: RECORD_KEY, maxChunkData: MAX_CHUNK_DATA_BYTES, vectors,
    refused: [
      { name: "the short text record with its tag's last bit flipped", wire: toHex(tampered), because: "decrypt_failed" },
      { name: "the short text record cut after its length prefix", wire: toHex(short.subarray(0, 2)), because: "truncated" },
    ],
  };
}

// --- mux ----------------------------------------------------------------------------------------

export interface MuxRecord {
  from: "phone" | "host";
  wire: Hex;
  kind: RecordKind;
  streamId: number;
  /** A control record's JSON as sent, byte for byte; a data record's bytes as hex. */
  control?: string;
  data?: Hex;
}

export const MUX_WINDOW_BYTES = 16;
export const MUX_SLEEP_AT = "2026-11-28T10:00:00.000Z";

/** Runs the exchange and returns every wire record in the order it was sent. Deterministic: the same code gives the same list. */
export async function muxVectors(): Promise<{ windowBytes: number; records: MuxRecord[] }> {
  const live = ikSessions();
  const reader = ikSessions();
  const sent: { from: "phone" | "host"; wire: Uint8Array }[] = [];
  const queue: { to: "phone" | "host"; wire: Uint8Array }[] = [];
  let phone: RelayMux | undefined;
  let host: RelayMux | undefined;
  const pump = async () => {
    for (let spins = 0; spins < 1000; spins += 1) {
      const next = queue.shift();
      if (next !== undefined) (next.to === "host" ? host : phone)!.receiveWire(next.wire);
      await new Promise(resolve => setImmediate(resolve));
      if (queue.length === 0 && next === undefined) return;
    }
  };
  host = new RelayMux({
    role: "host", session: live.host, initialWindowBytes: MUX_WINDOW_BYTES, deviceId: "dev-0001",
    sendWire: wire => { sent.push({ from: "host", wire }); queue.push({ to: "phone", wire }); },
    handlers: {
      onHttpRequest: async () => ({ status: 200, headers: { "content-type": "application/json" }, body: Buffer.from("{\"ok\":true}") }),
      onOpenStream: async (_req, stream) => { await stream.send(patterned(40), true); stream.close(); },
    },
  });
  phone = new RelayMux({
    role: "client", session: live.phone, initialWindowBytes: MUX_WINDOW_BYTES,
    sendWire: wire => { sent.push({ from: "phone", wire }); queue.push({ to: "host", wire }); },
  });
  const answered = phone.request({ method: "GET", path: "/api/v1/meta", headers: { accept: "application/json" } });
  await pump();
  await answered;
  const opened = phone.openStream({ target: "events", path: "/api/v1/events" });
  await pump();
  const stream = await opened;
  const closed = new Promise<void>(resolve => stream.onClose(() => resolve()));
  stream.onData(() => {});
  await pump();
  await closed;
  host.notifyHostSleeping("suspend", MUX_SLEEP_AT);
  await pump();
  phone.close();
  host.close();
  const records = sent.map(({ from, wire }): MuxRecord => {
    const opened = openRecord((from === "phone" ? reader.host : reader.phone).receive, wire);
    const base = { from, wire: toHex(wire), kind: opened.kind, streamId: opened.streamId };
    return opened.kind === RECORD_KIND_CONTROL ? { ...base, control: Buffer.from(opened.payload).toString("utf8") } : { ...base, data: toHex(opened.payload) };
  });
  return { windowBytes: MUX_WINDOW_BYTES, records };
}

// --- replay -------------------------------------------------------------------------------------

/** Every way a handshake vector disagrees with this implementation; empty when it reproduces byte for byte. */
export function replayHandshake(vector: HandshakeVector): string[] {
  const problems: string[] = [];
  const name = `${vector.protocol} (${vector.prologue === toHex(LUMENBOX_RELAY_PROLOGUE) ? "lumenbox-relay/1" : "specification"})`;
  const resp = x25519KeypairFromPrivate(hex(vector.respStatic));
  if (toHex(resp.publicKey) !== vector.respStaticPub) problems.push(`${name}: the responder's public key`);
  const [m0, m1] = [vector.messages[0]!, vector.messages[1]!];
  const nk = vector.protocol.startsWith("Noise_NK");
  const prologue = hex(vector.prologue);
  const started = nk
    ? startNkInitiator({ responderStaticPublicKey: resp.publicKey, prologue, payload: hex(m0.payload), ephemeralPrivateKey: hex(vector.initEphemeral) })
    : startIkInitiator({ initiatorStaticKeypair: x25519KeypairFromPrivate(hex(vector.initStatic!)), responderStaticPublicKey: resp.publicKey, prologue, payload: hex(m0.payload), ephemeralPrivateKey: hex(vector.initEphemeral) });
  if (toHex(started.message1) !== m0.ciphertext) problems.push(`${name}: message 0`);
  const answer = { responderStaticKeypair: resp, message1: hex(m0.ciphertext), prologue, responsePayload: hex(m1.payload), ephemeralPrivateKey: hex(vector.respEphemeral) };
  const responded = nk ? respondNk(answer) : respondIk(answer);
  if (toHex(responded.clientPayload) !== m0.payload) problems.push(`${name}: message 0's payload`);
  if (toHex(responded.message2) !== m1.ciphertext) problems.push(`${name}: message 1`);
  const done = started.state.completeMessage2(hex(m1.ciphertext));
  if (toHex(done.payload) !== m1.payload) problems.push(`${name}: message 1's payload`);
  if (vector.handshakeHash !== undefined && toHex(done.session.handshakeHash) !== vector.handshakeHash) problems.push(`${name}: the handshake hash`);
  for (let i = 2; i < vector.messages.length; i += 1) {
    const message = vector.messages[i]!;
    const [from, to] = i % 2 === 0 ? [done.session, responded.session] : [responded.session, done.session];
    if (toHex(from.send.encryptWithAd(new Uint8Array(0), hex(message.payload))) !== message.ciphertext) problems.push(`${name}: transport message ${i}`);
    if (toHex(to.receive.decryptWithAd(new Uint8Array(0), hex(message.ciphertext))) !== message.payload) problems.push(`${name}: transport message ${i} opened`);
  }
  return problems;
}

export function replayRecords(set: ReturnType<typeof recordVectors>): string[] {
  const problems: string[] = [];
  if (set.maxChunkData !== MAX_CHUNK_DATA_BYTES) problems.push(`records: the chunk limit is ${MAX_CHUNK_DATA_BYTES}, the package says ${set.maxChunkData}`);
  for (const vector of set.vectors) {
    const plaintext = vector.plaintext !== undefined ? hex(vector.plaintext) : patterned(vector.plaintextLength);
    const wire = sealRecord(new CipherState(hex(set.key)), { kind: vector.kind, streamId: vector.streamId, payload: plaintext });
    if (createHash("sha256").update(wire).digest("hex") !== vector.wireSha256 || (vector.wire !== undefined && toHex(wire) !== vector.wire)) problems.push(`records: ${vector.name} seals differently`);
    const opened = openRecord(new CipherState(hex(set.key)), wire);
    if (opened.kind !== vector.kind || opened.streamId !== vector.streamId || toHex(opened.payload) !== toHex(plaintext)) problems.push(`records: ${vector.name} opens differently`);
  }
  for (const bad of set.refused) {
    let refused = false;
    try { openRecord(new CipherState(hex(set.key)), hex(bad.wire)); } catch { refused = true; }
    if (!refused) problems.push(`records: ${bad.name} was accepted`);
  }
  return problems;
}

export async function replayMux(set: { windowBytes: number; records: MuxRecord[] }): Promise<string[]> {
  const now = await muxVectors();
  if (now.windowBytes !== set.windowBytes) return [`mux: window ${now.windowBytes}, the package says ${set.windowBytes}`];
  if (now.records.length !== set.records.length) return [`mux: ${now.records.length} records sent, the package has ${set.records.length}`];
  return now.records.flatMap((record, i) => (JSON.stringify(record) === JSON.stringify(set.records[i]) ? [] : [`mux: record ${i} (${record.from}, ${record.control ?? "data"}) differs`]));
}

// --- installation id ----------------------------------------------------------------------------

export interface InstallationIdVector { hostPub: string; installationId: string }

/** A personal installation's `Meta.installation.id` from the host public key a QR code's `hostPub` carries (pairing.ts `installationIdOf`, INV-2751). */
export function installationIdVectors(): { domain: string; vectors: InstallationIdVector[] } {
  const keys = [x25519KeypairFromPrivate(hex(KEYS.host)).publicKey, x25519KeypairFromPrivate(hex(KEYS.phone)).publicKey];
  return { domain: INSTALLATION_ID_DOMAIN, vectors: keys.map(key => ({ hostPub: Buffer.from(key).toString("base64url"), installationId: installationIdOf(key) })) };
}

export function replayInstallationIds(set: { domain: string; vectors: InstallationIdVector[] }): string[] {
  const problems = set.domain === INSTALLATION_ID_DOMAIN ? [] : [`installation id: the domain is ${INSTALLATION_ID_DOMAIN}, the package says ${set.domain}`];
  for (const vector of set.vectors) {
    const id = installationIdOf(new Uint8Array(Buffer.from(vector.hostPub, "base64url")));
    if (id !== vector.installationId) problems.push(`installation id: ${vector.hostPub} gives ${id}, the package says ${vector.installationId}`);
  }
  return problems;
}
