#!/usr/bin/env node
/**
 * The contract package the phone apps build against (docs/110 §1, INV-2217): one versioned,
 * deterministic directory, `clients/contract/`, that lumenbox-ios and lumenbox-android vendor at a
 * version and check themselves against.
 *
 *   openapi/v1.openapi.json              the document, as `docs/api/v1.openapi.json`
 *   examples/responses/<operationId>.json  a real answer of every JSON operation, from the contract tests
 *   examples/errors/<code>.json            a real refusal for every documented code (four the tests cannot
 *                                           provoke from outside are built from the error table, and say so)
 *   examples/events/<operationId>.<kind>.json  a real event of each kind a live stream sent (conversations.test.ts)
 *   examples/forward-compat/<name>.json    each answer and event as a newer server would send it: a field added to every
 *                                           object, every open enumeration's value one this version does not
 *                                           list (an inbox kind, a change type, an error code…), every 64-bit
 *                                           integer past 2^32. An app decodes
 *                                           these without failing and shows `.other(raw)`.
 *   vectors/noise-cacophony.json          the Noise specification's NK and IK vectors
 *   vectors/noise-relay.json              NK pairing and IK reconnect with prologue `lumenbox-relay/1`
 *   vectors/pairing-code.json             a phone asking what a scanned code is, and the Mac's four answers
 *   vectors/records.json                  chunk framing at the 65,509-byte boundary, and records to refuse
 *   vectors/mux.json                      a multiplexed exchange whose flow control runs out of window
 *   vectors/installation-id.json          a personal installation's `Meta.installation.id` from its host public key
 *   manifest.json                         the version, and every file with its role, schema and SHA-256
 *
 * Examples are real answers, not written by hand: `--capture` runs the two contract test files with
 * `AGENTBOX_TEST_CONTRACT_CAPTURE` set (testing/contract-world.test.ts keeps the first answer of each
 * operation and code), and replaces what varies between runs — ids, tokens, times, ports — with stable
 * stand-ins of the same shape. Vectors come from src/mobile-relay/contract-vectors.ts with fixed keys.
 *
 *   node scripts/contract-package.mjs             check: the package is what this tree builds, every example
 *                                                 fits the document, every vector replays (run by the suite)
 *   node scripts/contract-package.mjs --write     rebuild everything but the captured examples
 *   node scripts/contract-package.mjs --capture   take the examples again from the contract tests, then --write
 *
 * Its contents are on the surface ratchet (`contract/…`): a change fails `npm run arch` until
 * `PACKAGE_REVISION` rises and the baseline is written. Re-runs itself under
 * `--experimental-transform-types`, like docs-reference.mjs, because the vectors are the TypeScript's.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hermeticEnv } from "./test-env.mjs";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const PACKAGE_DIR = "clients/contract";
/** Raise with any change to what the package holds; the surface ratchet refuses a change without it. */
export const PACKAGE_REVISION = 32;
const OPENAPI = "docs/api/v1.openapi.json";
const CAPTURED_FROM = ["src/web/client-api/contract.test.ts", "src/web/client-api/contract-errors.test.ts", "src/web/client-api/conversations.test.ts"];

// --- the document ---------------------------------------------------------------------------------

/** Each JSON operation's answer schema, and each error code's status, read off the document alone. */
export function documentFacts(doc) {
  const operations = new Map();
  const streams = new Map();
  const errors = new Map();
  for (const [path, methods] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      const ref = op.responses?.["200"]?.content?.["application/json"]?.schema?.$ref;
      if (ref !== undefined) operations.set(op.operationId, { method: method.toUpperCase(), path, schema: ref.split("/").pop() });
      const event = op.responses?.["200"]?.["x-event-data"]?.$ref;
      if (event !== undefined) streams.set(op.operationId, event.split("/").pop());
      for (const [status, response] of Object.entries(op.responses ?? {})) for (const code of response["x-error-codes"] ?? []) errors.set(code, Number(status));
    }
  }
  return { operations, streams, errors };
}

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * What is wrong with `value` as `schema` of the document. Strict: no field and no enumeration value the
 * document does not have. Lenient (`strict` false): what a newer server may send, and an app must decode.
 * Written against the JSON Schema the document uses, independently of the server's own checker.
 */
export function problems(doc, schema, value, strict, at = "$") {
  if (schema.$ref !== undefined) return problems(doc, doc.components.schemas[schema.$ref.split("/").pop()], value, strict, at);
  const out = [];
  const type = Array.isArray(value) ? "array" : value === null ? "null" : Number.isInteger(value) ? "integer" : typeof value;
  if (schema.type !== undefined && !(schema.type === type || (schema.type === "object" && type === "object"))) return [`${at}: is ${type}, not ${schema.type}`];
  if (type === "string") {
    if (schema.format === "date-time" && !TIME.test(value)) out.push(`${at}: not a time to the second in UTC`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value)) out.push(`${at}: does not match ${schema.pattern}`);
    if (schema.minLength !== undefined && value.length < schema.minLength) out.push(`${at}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) out.push(`${at}: longer than ${schema.maxLength}`);
    if (strict && schema["x-extensible-enum"] !== undefined && !schema["x-extensible-enum"].includes(value)) out.push(`${at}: "${value}" is not a known value`);
  }
  if (type === "integer") {
    if (schema.minimum !== undefined && value < schema.minimum) out.push(`${at}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) out.push(`${at}: above ${schema.maximum}`);
  }
  if (type === "array" && schema.items !== undefined) value.forEach((item, i) => { out.push(...problems(doc, schema.items, item, strict, `${at}[${i}]`)); });
  if (type === "object") {
    for (const name of schema.required ?? []) if (!(name in value)) out.push(`${at}.${name}: missing`);
    for (const [name, item] of Object.entries(value)) {
      const declared = schema.properties?.[name];
      if (declared === undefined) {
        if (strict || schema.additionalProperties === false) out.push(`${at}.${name}: not in the schema`);
      } else {
        out.push(...problems(doc, declared, item, strict, `${at}.${name}`));
      }
    }
  }
  return out;
}

// --- capturing --------------------------------------------------------------------------------------

/** Placeholders of the same shape for what differs between runs: ids, tokens and times, the same value the same everywhere. */
export function stabiliser() {
  const seen = new Map();
  let base;
  const stand = (raw, make) => {
    if (!seen.has(raw)) seen.set(raw, make(seen.size + 1));
    return seen.get(raw);
  };
  const digits = (n, length, alphabet) => {
    let out = "";
    for (let block = 0; out.length < length; block += 1) {
      for (const byte of createHash("sha256").update(`lumenbox-contract-${n}-${block}`).digest()) out += alphabet[byte % alphabet.length];
    }
    return out.slice(0, length);
  };
  const HEX = "0123456789abcdef";
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const atMinute = ms => Math.round(ms / 60_000) * 60_000;
  const time = raw => {
    const ms = Date.parse(raw);
    base ??= ms;
    const shifted = new Date(Date.UTC(2026, 10, 28, 10, 0, 0) + atMinute(ms - base)).toISOString();
    return shifted;
  };
  const rules = [
    [/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, raw => (raw.includes(".") ? time(raw) : time(raw).replace(/\.\d+Z$/, "Z"))],
    [/\d{4}-\d{2}-\d{2} \d{2}:\d{2}Z/g, raw => `${time(raw.replace(" ", "T").replace("Z", ":00Z")).replace("T", " ").slice(0, 16)}Z`],
    [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, raw => stand(raw, n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`)],
    [/https?:\/\/(?:127\.0\.0\.1|localhost):\d+/g, () => "https://lumenbox.example"],
    // Opaque ids and secrets: a run of 10 or more id characters with at least two digits and two letters, its prefix kept.
    [/(?<![A-Za-z0-9_-])(?:[a-z]{1,5}_)?[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/g, raw => {
      if ((raw.match(/\d/g) ?? []).length < 2 || (raw.match(/[A-Za-z]/g) ?? []).length < 2 || /^\d{4}-\d{2}/.test(raw) || /^[a-z]+(-[a-z0-9]+)*$/.test(raw) && !/\d{3}/.test(raw)) return raw;
      const prefix = /^[a-z]{1,5}_/.exec(raw)?.[0] ?? "";
      const rest = raw.slice(prefix.length);
      return stand(raw, n => prefix + digits(n, rest.length, /^[0-9a-f]+$/.test(rest) ? HEX : B64));
    }],
  ];
  const string = value => rules.reduce((text, [pattern, replace]) => text.replace(pattern, replace), value);
  const walk = value => (typeof value === "string" ? string(value) : Array.isArray(value) ? value.map(walk) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)])) : value);
  return walk;
}

function capture() {
  const dir = mkdtempSync(join(tmpdir(), "lumenbox-contract-capture-"));
  try {
    for (const file of CAPTURED_FROM) {
      const run = spawnSync(process.execPath, [join(ROOT, "scripts/flaky.mjs"), file, "--runs", "1"], {
        cwd: ROOT, encoding: "utf8", env: { ...hermeticEnv(), AGENTBOX_TEST_CONTRACT_CAPTURE: dir }, maxBuffer: 1 << 26,
      });
      if (run.status !== 0) throw new Error(`${file} failed while capturing:\n${(run.stdout + run.stderr).split("\n").slice(-30).join("\n")}`);
    }
    const names = readdirSync(dir).filter(name => name.endsWith(".json")).sort();
    const stable = stabiliser();
    const out = { responses: {}, errors: {}, events: {} };
    for (const name of names) {
      const [kind, id] = name.replace(/\.json$/, "").split("--");
      out[kind === "error" ? "errors" : kind === "event" ? "events" : "responses"][id] = stable(JSON.parse(readFileSync(join(dir, name), "utf8")));
    }
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- building ---------------------------------------------------------------------------------------

const json = value => `${JSON.stringify(value, null, 2)}\n`;
const sha256 = text => createHash("sha256").update(text).digest("hex");
const REQUEST_ID = "00000000-0000-4000-8000-000000000000";
export const ADDED_FIELD = "fieldAddedLater";
export const ADDED_VALUE = "added-later";

/** Past 2^32 and inside a double's exact integers: what a 32-bit decoder gets wrong and every 64-bit one reads. */
export const BIG_INTEGER = 9007199254740001;

/** The answer as a newer server would send it: a field added to every object, every open enumeration a value this version does not list, every 64-bit integer past 2^32. */
export function newerServer(doc, schema, value) {
  if (schema.$ref !== undefined) return newerServer(doc, doc.components.schemas[schema.$ref.split("/").pop()], value);
  if (typeof value === "string" && schema["x-extensible-enum"] !== undefined) return ADDED_VALUE;
  if (Number.isInteger(value) && schema.format === "int64" && schema.maximum === undefined) return BIG_INTEGER;
  if (Array.isArray(value)) return value.map(item => newerServer(doc, schema.items ?? {}, item));
  if (value && typeof value === "object") {
    const next = Object.fromEntries(Object.entries(value).map(([name, item]) => [name, schema.properties?.[name] ? newerServer(doc, schema.properties[name], item) : item]));
    return { ...next, [ADDED_FIELD]: { note: "A field this version of the document does not have." } };
  }
  return value;
}

function readCaptured(dir) {
  const read = sub => {
    const at = join(dir, "examples", sub);
    if (!existsSync(at)) return {};
    return Object.fromEntries(readdirSync(at).filter(name => name.endsWith(".json")).sort().map(name => [name.replace(/\.json$/, ""), JSON.parse(readFileSync(join(at, name), "utf8"))]));
  };
  // Only what the contract tests answered is captured; an error built from the table is built again.
  const manifest = existsSync(join(dir, "manifest.json")) ? JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) : { files: [] };
  const built = new Set(manifest.files.filter(entry => entry.role === "error" && entry.source !== "contract test").map(entry => entry.code));
  const errors = Object.fromEntries(Object.entries(read("errors")).filter(([code]) => !built.has(code)));
  return { responses: read("responses"), errors, events: read("events") };
}

/** Every file of the package, path → text, from the document, the examples given and the vectors this tree makes. */
export async function buildPackage(captured, root = ROOT) {
  const docText = readFileSync(join(root, OPENAPI), "utf8");
  const doc = JSON.parse(docText);
  const { operations, streams, errors } = documentFacts(doc);
  const vectors = await import(pathToFileURL(join(root, "src/mobile-relay/contract-vectors.ts")).href);
  const { SERVER_ERRORS } = await import(pathToFileURL(join(root, "src/i18n/server-errors.ts")).href);
  const files = new Map();
  const entries = [];
  const add = (path, text, about) => { files.set(path, text); entries.push({ path, ...about }); };

  add("openapi/v1.openapi.json", docText, { role: "openapi" });
  for (const [operationId, { schema }] of [...operations].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const body = captured.responses[operationId];
    if (body === undefined) continue;
    add(`examples/responses/${operationId}.json`, json(body), { role: "response", operationId, schema, source: "contract test" });
    add(`examples/forward-compat/${operationId}.json`, json(newerServer(doc, { $ref: `#/components/schemas/${schema}` }, body)), { role: "forward-compat", operationId, schema, source: `examples/responses/${operationId}.json, as a newer server` });
  }
  for (const [name, body] of Object.entries(captured.events ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const schema = streams.get(name.split(".")[0]);
    if (schema === undefined) continue;
    add(`examples/events/${name}.json`, json(body), { role: "event", operationId: name.split(".")[0], schema, source: "a live stream in a contract test" });
    add(`examples/forward-compat/${name}.json`, json(newerServer(doc, { $ref: `#/components/schemas/${schema}` }, body)), { role: "forward-compat", operationId: name.split(".")[0], schema, source: `examples/events/${name}.json, as a newer server` });
  }
  for (const [code, status] of [...errors].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const real = captured.errors[code];
    const words = (SERVER_ERRORS[`err.${code}`]?.[1] ?? code).replace(/\{requestId\}/g, REQUEST_ID).replace(/\{[a-zA-Z]+\}/g, "…");
    const body = real ?? { code, error: words, requestId: REQUEST_ID };
    add(`examples/errors/${code}.json`, json(body), { role: "error", code, status, schema: "Error", source: real !== undefined ? "contract test" : "the error table (not provoked from outside)" });
  }
  const someError = captured.errors["api-not-found"] ?? { code: "api-not-found", error: "Not found.", requestId: REQUEST_ID };
  add("examples/forward-compat/error.json", json(newerServer(doc, { $ref: "#/components/schemas/Error" }, someError)), { role: "forward-compat", schema: "Error", source: "examples/errors/api-not-found.json, a code this version does not know" });

  add("vectors/noise-cacophony.json", json({ about: "The Noise specification's vectors (Revision 34), unmodified. messages[0..1] the handshake; then transport, initiator → responder at even indexes.", vectors: vectors.CACOPHONY_VECTORS }), { role: "vectors" });
  add("vectors/noise-relay.json", json({ about: "This relay's handshakes from fixed keys, prologue lumenbox-relay/1 (hex of its UTF-8): NK pairing with the pair_hello / pair_ready payloads, IK reconnect with an empty payload and the admission; two transport messages each way.", vectors: vectors.relayVectors() }), { role: "vectors" });
  add("vectors/pairing-code.json", json({ about: "A phone asks a Mac what a scanned code is, without spending it: the NK handshake of a pairing, with { describe, pairSecret } in pair_hello and a PairingCodeDescription (openapi/v1.openapi.json) in pair_ready; one per status. No transport message follows.", vectors: vectors.pairingCodeVectors() }), { role: "vectors" });
  add("vectors/records.json", json({ about: "Chunk framing under a fixed key from nonce 0: plaintext chunk kind(1) flags(1) totalLength(u32 BE) streamId(u32 BE) data(<= maxChunkData); wire (u16 BE length || ciphertext)+. flags: 1 first, 2 final. A large plaintext is byte i = i mod 251.", ...vectors.recordVectors() }), { role: "vectors" });
  add("vectors/installation-id.json", json({ about: "A personal installation's Meta.installation.id: \"key_\" + base64url(first 16 bytes of SHA-256(UTF-8 domain || 32-byte host public key)). hostPub is base64url, as the pairing QR code's fragment carries it.", ...vectors.installationIdVectors() }), { role: "vectors" });
  add("vectors/mux.json", json({ about: "A phone's and a host's multiplexer over the IK session of noise-relay.json (each direction's transport cipher from nonce 0), window 16 bytes: every wire record in the order sent, and what it decrypts to.", ...(await vectors.muxVectors()) }), { role: "vectors" });

  const version = `${doc.info.version}.${PACKAGE_REVISION}`;
  const manifest = {
    name: "lumenbox-contract", version, api: doc.info.version,
    about: "What the LumenBox server promises a client, for lumenbox-ios and lumenbox-android to vendor at a version. Built by scripts/contract-package.mjs; every example fits openapi/v1.openapi.json and every vector replays there.",
    files: entries.map(entry => ({ ...entry, sha256: sha256(files.get(entry.path)), bytes: Buffer.byteLength(files.get(entry.path)) })),
  };
  files.set("manifest.json", json(manifest));
  return files;
}

// --- checking ---------------------------------------------------------------------------------------

/** Every way the package at `dir` is not right: stale against this tree, an example that does not fit, a vector that does not replay. */
export async function checkPackage(dir = join(ROOT, PACKAGE_DIR), root = ROOT) {
  const out = [];
  const captured = readCaptured(dir);
  const built = await buildPackage(captured, root);
  const onDisk = new Set();
  const walk = sub => { for (const name of readdirSync(join(dir, sub), { withFileTypes: true })) name.isDirectory() ? walk(join(sub, name.name)) : onDisk.add(join(sub, name.name)); };
  if (existsSync(dir)) walk("");
  for (const [path, text] of built) {
    if (!onDisk.has(path)) out.push(`${path}: missing — run node scripts/contract-package.mjs --write`);
    else if (readFileSync(join(dir, path), "utf8") !== text) out.push(`${path}: not what this tree builds — run node scripts/contract-package.mjs --write`);
  }
  for (const path of onDisk) if (!built.has(path)) out.push(`${path}: not part of the package`);

  const doc = JSON.parse(built.get("openapi/v1.openapi.json"));
  const { operations, streams, errors } = documentFacts(doc);
  for (const operationId of streams.keys()) if (operationId === "streamConversation" && !Object.keys(captured.events).some(name => name.startsWith(`${operationId}.`))) out.push(`examples/events/${operationId}.*.json: no event of this stream — run node scripts/contract-package.mjs --capture`);
  for (const operationId of operations.keys()) if (captured.responses[operationId] === undefined) out.push(`examples/responses/${operationId}.json: no example of this operation — run node scripts/contract-package.mjs --capture`);
  const manifest = JSON.parse(built.get("manifest.json"));
  for (const entry of manifest.files) {
    const value = JSON.parse(built.get(entry.path));
    if (entry.role === "response" || entry.role === "error" || entry.role === "event") {
      for (const problem of problems(doc, { $ref: `#/components/schemas/${entry.schema}` }, value, true)) out.push(`${entry.path}: ${problem}`);
    }
    if (entry.role === "error") {
      if (value.code !== entry.code) out.push(`${entry.path}: names ${value.code}`);
      if (errors.get(entry.code) !== entry.status) out.push(`${entry.path}: status ${entry.status}, the document says ${errors.get(entry.code)}`);
    }
    if (entry.role === "forward-compat") {
      for (const problem of problems(doc, { $ref: `#/components/schemas/${entry.schema}` }, value, false)) out.push(`${entry.path}: ${problem}`);
      const strict = problems(doc, { $ref: `#/components/schemas/${entry.schema}` }, value, true);
      if (!strict.some(p => p.endsWith("not in the schema"))) out.push(`${entry.path}: has no field a newer server adds`);
      if (JSON.stringify(value).includes(`"${ADDED_VALUE}"`) && !strict.some(p => p.endsWith("is not a known value"))) out.push(`${entry.path}: its unknown values are not unknown`);
    }
  }
  // The three a client is most likely to meet, named by the item: an inbox kind, a change type and an error code it does not know.
  const sample = (path, test, what) => { const text = built.get(path); if (text === undefined || !test(JSON.parse(text))) out.push(`${path}: has no ${what}`); };
  sample("examples/forward-compat/listInbox.json", body => body.items?.some(item => item.kind === ADDED_VALUE), "inbox item of an unknown kind");
  sample("examples/forward-compat/getChanges.json", body => body.items?.some(item => item.type === ADDED_VALUE), "change of an unknown type");
  sample("examples/forward-compat/error.json", body => body.code === ADDED_VALUE, "unknown error code");

  const vectors = await import(pathToFileURL(join(root, "src/mobile-relay/contract-vectors.ts")).href);
  // What the apps vendor is the file on disk: that is what is replayed, not this tree's rebuild of it.
  const read = path => JSON.parse(existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf8") : built.get(path));
  for (const vector of [...read("vectors/noise-cacophony.json").vectors, ...read("vectors/noise-relay.json").vectors, ...read("vectors/pairing-code.json").vectors]) out.push(...vectors.replayHandshake(vector));
  // And what the Mac says in the channel is the same answer as the operation's.
  for (const vector of read("vectors/pairing-code.json").vectors) {
    const answer = JSON.parse(Buffer.from(vector.messages[1].payload, "hex").toString("utf8"));
    for (const problem of problems(doc, { $ref: "#/components/schemas/PairingCodeDescription" }, answer, true)) out.push(`vectors/pairing-code.json: ${problem}`);
  }
  out.push(...vectors.replayRecords(read("vectors/records.json")));
  out.push(...(await vectors.replayMux(read("vectors/mux.json"))));
  out.push(...vectors.replayInstallationIds(read("vectors/installation-id.json")));
  return out;
}

export function writePackage(files, dir = join(ROOT, PACKAGE_DIR)) {
  rmSync(dir, { recursive: true, force: true });
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

async function main(args) {
  const dir = join(ROOT, PACKAGE_DIR);
  if (args.includes("--capture") || args.includes("--write")) {
    const captured = args.includes("--capture") ? capture() : readCaptured(dir);
    const files = await buildPackage(captured);
    writePackage(files);
    console.log(`[contract] ${relative(ROOT, dir)}: ${files.size} files, version ${JSON.parse(files.get("manifest.json")).version}`);
  }
  const found = await checkPackage(dir);
  if (found.length > 0) {
    console.error(`[contract] ${found.length} problem(s):\n  ${found.join("\n  ")}`);
    return 1;
  }
  console.log("[contract] ok: the package is what this tree builds; every example fits the document; every vector replays");
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.AGENTBOX_CONTRACT_PACKAGE_CHILD === "1") {
    process.exitCode = await main(process.argv.slice(2));
  } else {
    const child = spawnSync(process.execPath, ["--experimental-transform-types", "--no-warnings", fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
      cwd: ROOT, stdio: "inherit", env: { ...hermeticEnv(), AGENTBOX_CONTRACT_PACKAGE_CHILD: "1" },
    });
    process.exitCode = child.status ?? 1;
  }
}
