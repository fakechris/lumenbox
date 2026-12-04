/**
 * The organisation's audit export and its offline check (INV-2314, docs/111 §7): an installation with two boxes,
 * one window — every box's lines and the installation's are in it, nothing outside the window, no secret and none
 * of what is inside a box; `audit verify` passes the package whole and fails it, naming the file, when a line is
 * taken out of the middle of a ledger.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createReadStream, createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createGunzip, createGzip } from "node:zlib";
import { AgentRegistry } from "../agents/registry.ts";
import { attachedBox } from "../box/boxes.ts";
import { readTar, sha256, tarEnd, tarHeader, tarPadding } from "./audit-package.ts";
import { exportOrganisation, type OrganisationManifest } from "./org-audit-export.ts";
import { verifyAuditPackage } from "./audit-verify.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const SECRET = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ab";
const PASSWORD = "hunter2-very-long-password";
const PRIVATE = "the quarterly numbers Ada told her agent";
const line = (o: unknown) => `${JSON.stringify(o)}\n`;

function installation() {
  const root = tempDir("agentbox-org-audit-");
  const registry = new AgentRegistry(join(root, "agents"));
  writeFileSync(join(root, "grok.token"), "tok\n");
  const grok = registry.attachBox(attachedBox({ name: "grok", baseUrl: "http://127.0.0.1:13370/", tokenFile: join(root, "grok.token") }));
  const ada = registry.create({ name: "Ada", boxId: registry.box.id }).id;
  const bob = registry.create({ name: "Bob", boxId: grok.id }).id;
  writeFileSync(join(root, "administration.jsonl"), [
    line({ at: "2026-09-09T10:00:00Z", act: "people.role", by: "p-admin", person: "p-ann", before: "viewer", after: "driver" }),
    line({ at: "2026-09-10T10:00:00Z", act: "personal-box.keep", by: "p-admin", box: registry.box.id }),
    line({ at: "2026-09-10T11:00:00Z", act: "personal-box.keep", by: "p-admin", box: grok.id }),
    line({ at: "2026-09-10T12:00:00Z", act: "people.remove", by: "p-admin", person: "p-bo", reason: `token ${SECRET}` }),
    line({ at: "2026-09-10T13:00:00Z", act: "channel.save", by: "p-admin", subject: "dingtalk" }),
    line({ at: "2026-09-12T10:00:00Z", act: "people.role", by: "p-admin", person: "p-ann", before: "driver", after: "admin" }),
  ].join(""));
  writeFileSync(join(root, "sign-ins.jsonl"), line({ at: "2026-09-10T09:00:00Z", door: "door", outcome: "signed-in", account: "p-ann" }));
  writeFileSync(join(root, "vault-audit.jsonl"), line({ at: "2026-09-10T10:02:00Z", secretId: "SHOP_PASSWORD", agentId: ada, allowed: true }) + line({ at: "2026-09-10T10:03:00Z", secretId: "X", agentId: bob, allowed: false }));
  writeFileSync(join(root, "network-events.jsonl.1"), line({ at: "2026-09-10T09:03:00Z", box: registry.box.id, host: "rotated.example" }));
  writeFileSync(join(root, "network-events.jsonl"), line({ at: "2026-09-10T10:03:00Z", box: grok.id, host: "x.test" }));
  writeFileSync(join(root, "memory-audit.jsonl"), line({ at: "2026-09-10T10:05:00Z", by: "p-admin", agentId: ada, scope: "own", action: "edit", key: "k1", fromVersion: "v1", toVersion: "v2", before: PRIVATE, after: `${PRIVATE}, corrected` }));
  // A record ledger compacted to an archive (jsonl.ts): the archive's lines come first.
  writeFileSync(join(root, "policy.2026-09.jsonl"), line({ at: "2026-09-10T08:00:00Z", kind: "approval-requested", id: "a1", agentId: bob, description: "send the report" }));
  writeFileSync(join(root, "policy.jsonl"), line({ at: "2026-09-10T08:01:00Z", kind: "approval-granted", id: "a1", by: "p-bo" }));
  writeFileSync(join(root, "messages.jsonl"), line({ receivedAt: "2026-09-10T10:00:00Z", conversationKey: "web:ada", text: PRIVATE }));
  writeFileSync(join(root, "turns.jsonl"), line({ id: "t1", event: "begin", agentId: ada, at: "2026-09-10T10:00:00Z", about: PRIVATE }));
  writeFileSync(join(root, "vault.json"), JSON.stringify({ secrets: [{ id: "SHOP_PASSWORD", value: PASSWORD, grants: [] }] }));
  registry.appendTranscript(ada, { role: "user", text: `${PRIVATE}; the password is ${PASSWORD}`, at: "2026-09-10T10:00:00Z" });
  return { root, registry, grokId: grok.id };
}

async function exportTo(root: string, registry: AgentRegistry, from: string, to: string, name = "org.tar.gz"): Promise<{ path: string; manifest: OrganisationManifest }> {
  const path = join(root, name);
  const manifest = await exportOrganisation({ home: root, registry, from, to, held: new Map([["vault:SHOP_PASSWORD", PASSWORD]]) }, createWriteStream(path));
  return { path, manifest };
}

/** Every entry of a package, by name. A test reads small packages whole; the product never does. */
async function unpack(path: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  await readTar(createReadStream(path).pipe(createGunzip()), name => {
    let text = "";
    return { data: chunk => { text += chunk.toString("utf8"); }, end: () => { files.set(name, text); } };
  });
  return files;
}

async function repack(files: Map<string, string>, path: string): Promise<void> {
  const gzip = createGzip(), out = createWriteStream(path);
  gzip.pipe(out);
  for (const [name, text] of files) { const body = Buffer.from(text); gzip.write(tarHeader(name, body.length, new Date())); gzip.write(body); gzip.write(tarPadding(body.length)); }
  gzip.end(tarEnd());
  await new Promise(resolve => out.on("close", resolve));
}

test("an Admin's export is every box and the installation for the window, no secret and nothing inside a box, and verify passes it", async () => {
  const { root, registry, grokId } = installation();
  try {
    const { path, manifest } = await exportTo(root, registry, "2026-09-10T00:00:00Z", "2026-09-11T00:00:00Z");
    const files = await unpack(path);
    const administration = files.get("audit/administration.jsonl")!;
    assert.match(administration, new RegExp(registry.box.id), "the first box's acts");
    assert.match(administration, new RegExp(grokId), "and the second's");
    assert.match(administration, /channel\.save/, "and the installation's");
    assert.doesNotMatch(administration, /2026-09-09|2026-09-12/, "nothing outside the window");
    assert.deepEqual(manifest.continuity["administration.jsonl"], { ...manifest.continuity["administration.jsonl"]!, first: 2, last: 5 });
    assert.equal(manifest.files["administration.jsonl"]!.lines, 4);
    assert.equal(manifest.files["administration.jsonl"]!.firstAt, "2026-09-10T10:00:00Z");
    assert.equal(manifest.files["administration.jsonl"]!.lastAt, "2026-09-10T13:00:00Z");
    assert.match(files.get("audit/network-events.jsonl")!, /rotated\.example[\s\S]*x\.test/, "the rotated generation, then the live file");
    assert.match(files.get("audit/policy.jsonl")!, /approval-requested[\s\S]*approval-granted/, "a record's archive, then its live file");
    assert.deepEqual(manifest.boxes.map(box => box.agents.map(agent => agent.name)), [["Ada"], ["Bob"]]);
    const everything = [...files.values()].join("\n");
    assert.ok(!everything.includes(SECRET) && !everything.includes(PASSWORD), "no credential, no secret's value");
    assert.ok(!everything.includes(PRIVATE), "no conversation, message, turn's words or memory text");
    assert.ok(![...files.keys()].some(name => /transcripts|messages|turns/.test(name)));
    assert.match(files.get("audit/memory-audit.jsonl")!, /"toVersion":"v2"/, "a memory edit says who and which versions");
    assert.ok(manifest.redactions.pattern >= 1);
    assert.deepEqual(await verifyAuditPackage(path), { ok: true, format: manifest.format, checked: Object.keys(manifest.files), problems: [] });

    // A line taken out of the middle of one ledger: verify fails and names the file — packed or unpacked.
    const lines = administration.trimEnd().split("\n");
    files.set("audit/administration.jsonl", `${[lines[0], ...lines.slice(2)].join("\n")}\n`);
    await repack(files, join(root, "cut.tar.gz"));
    const cut = await verifyAuditPackage(join(root, "cut.tar.gz"));
    assert.equal(cut.ok, false);
    assert.ok(cut.problems.length > 0 && cut.problems.every(problem => problem.startsWith("administration.jsonl:")), cut.problems.join("\n"));
    assert.ok(cut.problems.some(problem => /3 line\(s\), the manifest says 4 \(lines 2\.\.5 of the ledger\)/.test(problem)));
    // Even with the manifest's count and digest rewritten to match, the chain does not come out.
    const forged = JSON.parse(files.get("audit/manifest.json")!) as OrganisationManifest;
    const body = files.get("audit/administration.jsonl")!;
    forged.files["administration.jsonl"] = { ...forged.files["administration.jsonl"]!, lines: 3, bytes: Buffer.byteLength(body), sha256: (await import("node:crypto")).createHash("sha256").update(body).digest("hex") };
    forged.continuity["administration.jsonl"]!.last = 4;
    mkdirSync(join(root, "unpacked", "audit"), { recursive: true });
    for (const [name, text] of files) writeFileSync(join(root, "unpacked", name), name.endsWith("manifest.json") ? JSON.stringify(forged) : text);
    const unpacked = await verifyAuditPackage(join(root, "unpacked"));
    assert.deepEqual(unpacked.problems, ["administration.jsonl: its lines do not chain to the manifest's head: a line is missing, added, changed or moved (lines 2..4 of the ledger)"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a later export that starts where an earlier one ended names the earlier's last line", async () => {
  const { root, registry } = installation();
  try {
    const first = await exportTo(root, registry, "2026-09-09T00:00:00Z", "2026-09-10T10:30:00Z", "a.tar.gz");
    const second = await exportTo(root, registry, "2026-09-10T10:30:00Z", "2026-09-30T00:00:00Z", "b.tar.gz");
    const earlier = (await unpack(first.path)).get("audit/administration.jsonl")!.trimEnd().split("\n");
    assert.equal(first.manifest.continuity["administration.jsonl"]!.last + 1, second.manifest.continuity["administration.jsonl"]!.first);
    assert.equal(second.manifest.continuity["administration.jsonl"]!.before, sha256(earlier.at(-1)!));
    assert.equal(first.manifest.continuity["administration.jsonl"]!.before, null, "the first export starts at the ledger's first line");
    assert.equal(readFileSync(join(root, "administration.jsonl"), "utf8").split("\n").filter(Boolean).length, 6, "the ledger is read, never rewritten");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
