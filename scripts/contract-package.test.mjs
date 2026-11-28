/**
 * The contract package (INV-2217, docs/110 §1): what is in clients/contract is what this tree builds, every example fits
 * the OpenAPI document, every vector replays through this implementation — and the check says so when any of that breaks.
 */

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ADDED_FIELD, checkPackage, PACKAGE_DIR, problems, ROOT, stabiliser } from "./contract-package.mjs";

test("the package in clients/contract is what this tree builds, every example fits the document and every vector replays", async () => {
  assert.deepEqual(await checkPackage(), [], "run node scripts/contract-package.mjs --write (or --capture after an API change) and commit clients/contract");
  const manifest = JSON.parse(readFileSync(join(ROOT, PACKAGE_DIR, "manifest.json"), "utf8"));
  const roles = manifest.files.map(entry => entry.role);
  assert.ok(roles.filter(role => role === "response").length >= 30 && roles.filter(role => role === "error").length >= 30, "an answer of every operation and a refusal for every code");
  assert.match(manifest.version, /^1\.\d+\.\d+$/);
});

test("a stale, wrong or extra file, an example that does not fit and a vector that does not replay are each said", async t => {
  const dir = mkdtempSync(join(tmpdir(), "inv2217-contract-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(join(ROOT, PACKAGE_DIR), dir, { recursive: true });
  const edit = (path, change) => writeFileSync(join(dir, path), `${JSON.stringify(change(JSON.parse(readFileSync(join(dir, path), "utf8"))), null, 2)}\n`);
  edit("examples/responses/getMe.json", body => ({ ...body, [ADDED_FIELD]: 1 }));
  edit("vectors/records.json", set => ({ ...set, vectors: set.vectors.map((v, i) => (i === 1 ? { ...v, wireSha256: "0".repeat(64) } : v)) }));
  rmSync(join(dir, "examples/responses/listAgents.json"));
  writeFileSync(join(dir, "extra.json"), "{}\n");
  const found = (await checkPackage(dir)).join("\n");
  assert.match(found, /examples\/responses\/getMe\.json: \$\.fieldAddedLater: not in the schema/, "a response example is held to the document strictly");
  assert.match(found, /vectors\/records\.json: not what this tree builds/);
  assert.match(found, /records: short text record seals differently/, "the vector is replayed, not only compared");
  assert.match(found, /examples\/responses\/listAgents\.json: no example of this operation/);
  assert.match(found, /extra\.json: not part of the package/);
});

test("the document's checker: strict for an example, lenient for what a newer server sends, never for a wrong type", () => {
  const doc = { components: { schemas: { Thing: { type: "object", required: ["kind"], properties: { kind: { type: "string", "x-extensible-enum": ["a"] }, at: { type: "string", format: "date-time" }, n: { type: "integer", minimum: 0 } } } } } };
  const thing = { $ref: "#/components/schemas/Thing" };
  assert.deepEqual(problems(doc, thing, { kind: "a", at: "2026-11-28T10:00:00Z", n: 1 }, true), []);
  assert.deepEqual(problems(doc, thing, { kind: "b", extra: 1 }, true), ['$.kind: "b" is not a known value', "$.extra: not in the schema"]);
  assert.deepEqual(problems(doc, thing, { kind: "b", extra: 1 }, false), []);
  assert.deepEqual(problems(doc, thing, { kind: 1, at: "2026-11-28T10:00:00.000Z", n: -1 }, false), ["$.kind: is integer, not string", "$.at: not a time to the second in UTC", "$.n: below 0"]);
  assert.deepEqual(problems(doc, thing, {}, false), ["$.kind: missing"]);
});

test("what varies between captures is replaced by stand-ins of the same shape, the same value the same everywhere", () => {
  const stable = stabiliser();
  const token = `lbxd_${"ab12".repeat(16)}`;
  const out = stable({ a: token, b: [token], id: "9224ff6c-bc53-4ae4-8ffb-e6ef3f321d70", at: "2026-11-28T23:17:53Z", later: "2026-11-28T23:32:53Z", url: "http://127.0.0.1:61234/x", word: "agents:read" });
  assert.equal(out.a, out.b[0]);
  assert.match(out.a, /^lbxd_[0-9a-f]{64}$/);
  assert.notEqual(out.a, token);
  assert.equal(out.id, "00000000-0000-4000-8000-000000000002");
  assert.deepEqual([out.at, out.later], ["2026-11-28T10:00:00Z", "2026-11-28T10:15:00Z"], "times keep their distance, to the minute");
  assert.equal(out.url, "https://lumenbox.example/x");
  assert.equal(out.word, "agents:read");
});
