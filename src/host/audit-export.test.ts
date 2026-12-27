/**
 * The audit export against a scripted home: two boxes' worth of ledgers, one box asked for,
 * one window — what comes out is that box's, inside the window, with the secrets gone, and
 * it reads back to the same records.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { attachedBox } from "../box/boxes.ts";
import { administrationLedger, AuditLedger, revokes } from "./admin-ledger.ts";
import { describeExport, exportAudit, heldValues, readAuditExport, redactLine } from "./audit-export.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const SECRET = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ab";
const PASSWORD = "hunter2-very-long-password";

test("audit export retains both sides of an epoch switch without treating the downgrade fence as a transcript", () => {
  const { root, registry, ada } = home();
  try {
    registry.contextStore(ada, "side-1").advance("new", 0);
    registry.appendTranscript(ada, { role: "user", text: "new topic", at: "2026-09-10T13:00:00Z" }, "side-1");
    const out = join(root, "epoch-export");
    exportAudit({ home: root, registry, box: registry.box.id, from: "2026-09-10T00:00:00Z", to: "2026-09-11T00:00:00Z", out });
    assert.match(readFileSync(join(out, "transcripts", ada, "side-1.jsonl"), "utf8"), /side work/);
    assert.match(readFileSync(join(out, "transcripts", ada, "side-1.epoch-1.jsonl"), "utf8"), /new topic/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function home(): { root: string; registry: AgentRegistry; ada: string; bob: string; grokId: string } {
  const root = tempDir("agentbox-audit-export-");
  const registry = new AgentRegistry(join(root, "agents"));
  const tokenFile = join(root, "grok.token");
  writeFileSync(tokenFile, "tok\n");
  const grok = registry.attachBox(attachedBox({ name: "grok", baseUrl: "http://127.0.0.1:13370/", tokenFile }));
  const ada = registry.create({ name: "Ada", boxId: registry.box.id }).id;
  const bob = registry.create({ name: "Bob", boxId: grok.id }).id;
  const line = (o: unknown) => `${JSON.stringify(o)}\n`;
  writeFileSync(join(root, "usage.jsonl"), [
    line({ seq: 1, at: "2026-09-10T10:00:00Z", agentId: ada, agentName: "Ada", inputTokens: 10 }),
    line({ seq: 2, at: "2026-09-10T11:00:00Z", agentId: bob, agentName: "Bob", inputTokens: 20 }),
    line({ seq: 3, at: "2026-08-01T11:00:00Z", agentId: ada, agentName: "Ada", inputTokens: 30 }),
    line({ seq: 4, agentId: ada, agentName: "Ada", inputTokens: 40 }),
  ].join(""));
  writeFileSync(join(root, "auto-review.jsonl"), line({ at: "2026-09-10T10:01:00Z", agent: "Ada", tool: "bash", verdict: "ALLOW", reason: `curl -H 'Authorization: Bearer ${SECRET}'` }));
  writeFileSync(join(root, "answer-review.jsonl"), line({ at: "2026-09-10T10:01:30Z", agent: "Ada", messageId: "m1", category: "PASS", reason: "direct" }));
  writeFileSync(join(root, "vault-audit.jsonl"), line({ at: "2026-09-10T10:02:00Z", secretId: "SHOP_PASSWORD", agentId: ada, allowed: true }) + line({ at: "2026-09-10T10:02:00Z", secretId: "X", agentId: bob, allowed: false }));
  // The generation a rotation moved aside (egress/events.ts): read before the live file (INV-2313).
  writeFileSync(join(root, "network-events.jsonl.1"), line({ at: "2026-09-10T09:03:00Z", box: registry.box.id, host: "rotated.example", port: 443, allowed: true }));
  // An edit of Ada's memory and one of Bob's (memory-admin.ts): each box's export carries its own agents'.
  writeFileSync(join(root, "memory-audit.jsonl"), line({ at: "2026-09-10T10:05:00Z", by: "p-admin", agentId: ada, scope: "own", action: "withdraw", key: "k1", fromVersion: "v1", before: "old" })
    + line({ at: "2026-09-10T10:05:00Z", by: "p-admin", agentId: bob, scope: "own", action: "edit", key: "k2", fromVersion: "v2", before: "a", after: "b" }));
  writeFileSync(join(root, "network-events.jsonl"), line({ at: "2026-09-10T10:03:00Z", box: registry.box.id, host: "api.github.com", port: 443, allowed: true }) + line({ at: "2026-09-10T10:03:00Z", box: grok.id, host: "x.test", port: 443, allowed: false }));
  writeFileSync(join(root, "turns.jsonl"), line({ id: "t1", event: "begin", agentId: ada, at: "2026-09-10T10:00:00Z", attempt: 1 }));
  // What an organisation skill was allowed to run, per box (INV-2222): each box's own answers travel with that box only.
  writeFileSync(join(root, "org-skill-setup.jsonl"), line({ kind: "consent", at: "2026-09-10T10:04:00Z", box: registry.box.id, slug: "hello", digest: "d1", version: 1, agreed: true, by: "p-ann", via: "chat" }) + line({ kind: "consent", at: "2026-09-10T10:04:00Z", box: grok.id, slug: "hello", digest: "d1", version: 1, agreed: false, by: "p-bo", via: "page" }));
  writeFileSync(join(root, "org-skills.jsonl"), line({ at: "2026-09-10T09:00:00Z", act: "publish", slug: "hello", by: "p-admin", version: 1 }) + line({ at: "2026-09-10T09:30:00Z", act: "offer", slug: "x", by: "p-ann" })
    + line({ at: "2026-09-10T09:40:00Z", act: "decide", slug: "x", by: "p-admin", offer: "o1", decision: "declined", reason: "duplicate" }));
  writeFileSync(join(root, "activations.jsonl"), line({ type: "told", at: "2026-09-10T10:04:00Z", by: "activation", subject: "p01", principalId: "ding:p01", delivered: false, why: "never opened a chat" })
    + line({ type: "told", at: "2026-08-01T10:04:00Z", by: "activation", subject: "p02", principalId: "ding:p02", delivered: true }));
  writeFileSync(join(root, "vault.json"), JSON.stringify({ secrets: [{ id: "SHOP_PASSWORD", value: PASSWORD, grants: [] }, { id: "short", value: "abc", grants: [] }] }));
  writeFileSync(join(root, "config.json"), JSON.stringify({ channels: { feishu: { appSecret: "feishu-app-secret-value-1" } } }));
  registry.appendTranscript(ada, { role: "user", text: `the password is ${PASSWORD}`, at: "2026-09-10T10:00:00Z" });
  registry.appendTranscript(ada, { role: "assistant", text: "noted", at: "2026-09-10T10:00:05Z" });
  registry.appendTranscript(ada, { role: "user", text: "old", at: "2026-01-01T00:00:00Z" });
  registry.appendTranscript(ada, { role: "user", text: "side work", at: "2026-09-10T12:00:00Z" }, "side-1");
  registry.appendTranscript(bob, { role: "user", text: "bob's", at: "2026-09-10T10:00:00Z" });
  return { root, registry, ada, bob, grokId: grok.id };
}

test("an export is one box's ledgers inside the window, secrets redacted, and reads back to the same records", () => {
  const { root, registry, ada, grokId } = home();
  try {
    const out = join(root, "export");
    // Credentials minted, revoked and rotated (INV-2204): side-door tokens by time alone, a box's rotation with its box.
    writeFileSync(join(root, "tokens.jsonl"), [
      { at: "2026-09-10T00:00:00Z", event: "minted", kind: "side-door", for: "ann", label: "watchdog", via: "person", by: "operator" },
      { at: "2026-09-10T00:01:00Z", event: "rotated", kind: "box", box: registry.box.id, boxName: "own", by: "ann", confirmed: true },
      { at: "2026-09-10T00:02:00Z", event: "rotated", kind: "box", box: grokId, boxName: "grok", by: "ann", confirmed: true },
    ].map(line => JSON.stringify(line)).join("\n") + "\n");
    // An Admin's acts on a box (INV-2298), written through the ledger's own writer: each with its box.
    const administer = administrationLedger(root, () => new Date("2026-09-10T00:03:00Z"));
    administer({ act: "personal-box.transfer", by: "admin", box: registry.box.id, boxName: "own", from: "ann", to: "bea", reason: "Ann left" });
    // The host clearing the previous holder's sign-ins after that hand-over (INV-2753): the box's, with what each place held.
    administer({ act: "personal-box.sign-ins-cleared", by: "host", box: registry.box.id, boxName: "own", from: "ann", to: "bea",
      items: [{ kind: "sign-ins", title: "tools", outcome: "cleared" }, { kind: "sign-ins", title: "config", outcome: "nothing there" }, { kind: "sign-ins", title: "browser", outcome: "cleared" }] });
    administer({ act: "personal-box.keep", by: "admin", box: grokId, boxName: "grok", from: "bob" });
    administer({ act: "people.role", by: "admin", role: "admin", address: "192.0.2.7", person: "bea", before: "driver", after: "admin" });
    const held = heldValues(root);
    assert.deepEqual([...held.keys()].sort(), ["config.channels.feishu.appSecret", "vault:SHOP_PASSWORD", "vault:short"]);
    const manifest = exportAudit({ home: root, registry, box: registry.box.name, from: "2026-09-01T00:00:00Z", to: "2026-09-30T00:00:00Z", out, held, now: () => new Date("2026-09-11T00:00:00Z") });
    assert.equal(manifest.box.id, registry.box.id);
    assert.deepEqual(manifest.agents, [{ id: ada, name: "Ada" }]);
    assert.equal(manifest.files["usage.jsonl"], 1, "Bob's, August's and the undated line are out");
    assert.equal(manifest.files["tokens.jsonl"], 2, "the side-door token and this box's rotation; the other box's rotation is its own");
    assert.equal(manifest.undated, 1);
    assert.equal(manifest.files["auto-review.jsonl"], 1);
    assert.equal(manifest.files["answer-review.jsonl"], 1);
    assert.equal(manifest.files["vault-audit.jsonl"], 1);
    assert.equal(manifest.files["network-events.jsonl"], 2, "the rotated generation and the live file");
    assert.match(readFileSync(join(out, "network-events.jsonl"), "utf8"), /rotated\.example[\s\S]*api\.github\.com/, "older generation first");
    assert.equal(manifest.files["memory-audit.jsonl"], 1, "Ada's memory edit; Bob's is his box's");
    assert.equal(manifest.files["turns.jsonl"], 1);
    assert.equal(manifest.files["org-skill-setup.jsonl"], 1, "this box's consent, not the other's");
    assert.equal(manifest.files["org-skills.jsonl"], 2, "who published which version and the Admin's decision on an offer; a member's offer is not this box's record");
    assert.deepEqual(readFileSync(join(out, "administration.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line).act), ["personal-box.transfer", "personal-box.sign-ins-cleared", "people.role"], "this box's hand-over and what it cleared, not the other's keep; a role is the installation's");
    const cleared = readFileSync(join(out, "administration.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)).find(line => line.act === "personal-box.sign-ins-cleared");
    assert.deepEqual([cleared.from, cleared.to, cleared.items.map((item: { title: string; outcome: string }) => `${item.title}:${item.outcome}`)], ["ann", "bea", ["tools:cleared", "config:nothing there", "browser:cleared"]], "from whom to whom, and what each place held");
    assert.equal(manifest.files["activations.jsonl"], 1, "who was let in and told is the installation's, placed by time alone");
    assert.equal(manifest.files[join("transcripts", ada, "main.jsonl")], 2);
    assert.equal(manifest.files[join("transcripts", ada, "side-1.jsonl")], 1);
    assert.deepEqual(manifest.redactions, { exact: 1, pattern: 1 });

    const everything = Object.keys(manifest.files).map(file => readFileSync(join(out, file), "utf8")).join("");
    assert.doesNotMatch(everything, new RegExp(PASSWORD));
    assert.doesNotMatch(everything, new RegExp(SECRET));
    assert.match(everything, /<redacted:vault:SHOP_PASSWORD>/);
    assert.match(everything, /Bearer <redacted:/);
    assert.doesNotMatch(everything, /bob's|Bob/);

    const back = readAuditExport(out);
    assert.equal(back.manifest.generatedAt, "2026-09-11T00:00:00.000Z");
    assert.equal(back.records["usage.jsonl"]?.[0]?.seq, 1);
    assert.equal(back.records[join("transcripts", ada, "main.jsonl")]?.[1]?.text, "noted");
    const report = describeExport(manifest, out);
    assert.match(report[0]!, /^Audit export for box/);
    assert.ok(report.some(l => /redacted: 1 held value\(s\), 1 credential-shaped/.test(l)));
    assert.ok(report.some(l => /1 line\(s\) had no readable time/.test(l)));

    // The other box, by id: only Bob's.
    const other = exportAudit({ home: root, registry, box: grokId, from: "2026-09-01T00:00:00Z", to: "2026-09-30T00:00:00Z", out: join(root, "export-grok"), held });
    assert.deepEqual(other.agents.map(a => a.name), ["Bob"]);
    assert.equal(other.files["usage.jsonl"], 1);
    assert.equal(other.files["network-events.jsonl"], 1);
    assert.equal(other.files["memory-audit.jsonl"], 1);
    assert.equal(other.files["vault-audit.jsonl"], 1);
    assert.equal(other.files["org-skill-setup.jsonl"], 1);
    assert.equal(other.files["administration.jsonl"], 2, "its own keep, and the role every box's export carries");
    assert.throws(() => exportAudit({ home: root, registry, box: "nowhere", from: "2026-09-01T00:00:00Z", to: "2026-09-30T00:00:00Z", out: join(root, "x") }), /no box nowhere; known: /);
    assert.throws(() => exportAudit({ home: root, registry, box: grokId, from: "2026-09-30T00:00:00Z", to: "2026-09-01T00:00:00Z", out: join(root, "x") }), /not two instants in order/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("redaction replaces every copy of a held value and every credential-shaped string, and leaves short values alone", () => {
  const held = new Map([["vault:K", "0123456789abcdef"], ["vault:short", "admin"]]);
  const r = redactLine('{"a":"0123456789abcdef","b":"0123456789abcdef admin"}', held);
  assert.equal(r.text, '{"a":"<redacted:vault:K>","b":"<redacted:vault:K> admin"}');
  assert.equal(r.exact, 2);
  assert.equal(r.pattern, 0);
});

test("fetched pages inside the window travel with the export, redacted, and are listed apart from the ledgers", async () => {
  const { keepFetchedPage } = await import("./fetched.ts");
  const { mkdirSync } = await import("node:fs");
  const { root, registry, ada, bob } = home();
  try {
    const page = (agent: { id: string; name: string }, at: string, text: string) =>
      keepFetchedPage(
        { url: `https://example.com/${at}`, finalUrl: `https://example.com/${at}`, text, contentType: "text/html", bytes: 1, clipped: false, meta: {}, agent, fetchedAt: new Date(at) },
        root
      );
    page({ id: ada, name: "Ada" }, "2026-09-10T10:05:00.000Z", `the page quoted the password ${PASSWORD} in full`);
    page({ id: ada, name: "Ada" }, "2026-01-01T00:00:00.000Z", "old page");
    page({ id: bob, name: "Bob" }, "2026-09-10T10:06:00.000Z", "bob's page, another box");
    // A kept X post names no agent and is taken by time alone.
    const xDir = join(root, "fetched", "x", "123");
    mkdirSync(xDir, { recursive: true });
    writeFileSync(join(xDir, "post.md"), "---\nfetched_at: 2026-09-10T10:07:00.000Z\n---\n\npost body\n");
    writeFileSync(join(xDir, "fxtwitter-v2.json"), "{}");

    const out = join(root, "export");
    const manifest = exportAudit({ home: root, registry, box: registry.box.name, from: "2026-09-01T00:00:00Z", to: "2026-09-30T00:00:00Z", out, held: heldValues(root), now: () => new Date("2026-09-11T00:00:00Z") });
    const fetched = Object.keys(manifest.fetched ?? {}).sort();
    assert.equal(fetched.length, 2, JSON.stringify(fetched));
    assert.ok(fetched.some(f => f.startsWith("fetched/2026-09/")), "Ada's page in the window");
    assert.ok(fetched.includes("fetched/x/123/post.md"), "the X post by time");
    const exported = readFileSync(join(out, fetched.find(f => f.startsWith("fetched/2026-09/"))!), "utf8");
    assert.ok(!exported.includes(PASSWORD), "the held value is gone");
    assert.match(exported, /<redacted:vault:SHOP_PASSWORD>/);
    assert.ok(!Object.keys(manifest.files).some(f => f.startsWith("fetched/")), "prose is not listed as a ledger");
    // And the ledger reader still reads the export back without choking on markdown.
    const back = readAuditExport(out);
    assert.equal(back.manifest.fetched?.["fetched/x/123/post.md"], Buffer.byteLength("---\nfetched_at: 2026-09-10T10:07:00.000Z\n---\n\npost body\n", "utf8"));
    assert.ok(describeExport(manifest, out).some(line => /fetched pages: 2 file\(s\)/.test(line)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("messages people sent to the box's conversations travel with the export, inside the window, redacted", async () => {
  const { Messages, messagesPath } = await import("../channels/messages.ts");
  const { conversationIdFor } = await import("../agents/registry.ts");
  const { root, registry, ada, bob } = home();
  try {
    const roomKey = "feishu:oc_room";
    const otherKey = "feishu:oc_elsewhere";
    // Ada (this box) talked in the room; Bob (the other box) elsewhere.
    registry.appendTranscript(ada, { role: "user", text: "hi", at: "2026-09-10T10:00:00Z" }, conversationIdFor(roomKey));
    registry.appendTranscript(bob, { role: "user", text: "hi", at: "2026-09-10T10:00:00Z" }, conversationIdFor(otherKey));
    const messages = new Messages(messagesPath(root));
    const base = { channel: "feishu", identity: "feishu:ou_x", senderLabel: "Alice", chatKey: roomKey, conversationKey: roomKey };
    messages.admitted({ ...base, id: "m-in", receivedAt: "2026-09-10T10:00:00Z", text: `the password is ${PASSWORD}` });
    messages.admitted({ ...base, id: "m-old", receivedAt: "2026-01-01T00:00:00Z", text: "old" });
    messages.admitted({ ...base, id: "m-other", chatKey: otherKey, conversationKey: otherKey, receivedAt: "2026-09-10T10:00:00Z", text: "not this box" });

    const out = join(root, "export");
    const manifest = exportAudit({ home: root, registry, box: registry.box.name, from: "2026-09-01T00:00:00Z", to: "2026-09-30T00:00:00Z", out, held: heldValues(root), now: () => new Date("2026-09-11T00:00:00Z") });
    assert.equal(manifest.files["messages.jsonl"], 1);
    const exported = readAuditExport(out).records["messages.jsonl"]!;
    assert.deepEqual(exported.map(record => record.id), ["m-in"]);
    assert.ok(!String(exported[0]!.text).includes(PASSWORD));
    assert.match(String(exported[0]!.text), /<redacted:vault:SHOP_PASSWORD>/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("kept tool results travel with the export too, redacted, and by the same window and owner", async () => {
  const { keepToolResult } = await import("./results.ts");
  const { root, registry, ada, bob } = home();
  try {
    const kept = (agent: { id: string; name: string }, at: string, text: string, id: string) =>
      keepToolResult({ text, turnId: "t1", toolUseId: id, tool: "browser_read", agent, at: new Date(at) }, root);
    kept({ id: ada, name: "Ada" }, "2026-09-10T10:05:00.000Z", `the page showed ${PASSWORD} in a form`, "u1");
    kept({ id: ada, name: "Ada" }, "2026-01-01T00:00:00.000Z", "an old call", "u2");
    kept({ id: bob, name: "Bob" }, "2026-09-10T10:06:00.000Z", "another box's call", "u3");

    const out = join(root, "export");
    const manifest = exportAudit({ home: root, registry, box: registry.box.name, from: "2026-09-01T00:00:00Z", to: "2026-09-30T00:00:00Z", out, held: heldValues(root), now: () => new Date("2026-09-11T00:00:00Z") });
    const results = Object.keys(manifest.results ?? {});
    assert.deepEqual(results, ["results/2026-09/t1-u1.txt"], JSON.stringify(results));
    const exported = readFileSync(join(out, results[0]!), "utf8");
    assert.ok(!exported.includes(PASSWORD), "the held value is gone");
    assert.match(exported, /<redacted:vault:SHOP_PASSWORD>/);
    assert.match(exported, /schema: lumenbox\.result\/v1/, "the head travels, so a reader knows what this is");
    assert.ok(!Object.keys(manifest.files).some(f => f.startsWith("results/")), "prose is not listed as a ledger");
    assert.ok(describeExport(manifest, out).some(line => /kept tool results: 1 file\(s\)/.test(line)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the export checks the evidence it is carrying, and says so when a file no longer matches", async () => {
  const { keepFetchedPage } = await import("./fetched.ts");
  const { root, registry, ada } = home();
  try {
    const keep = (at: string, text: string) =>
      keepFetchedPage(
        { url: `https://example.com/${at}`, finalUrl: `https://example.com/${at}`, text, contentType: "text/html", bytes: 1, clipped: false, meta: {}, agent: { id: ada, name: "Ada" }, fetchedAt: new Date(at) },
        root
      );
    const good = keep("2026-09-10T10:05:00.000Z", "an intact page, as it was read");
    const tampered = keep("2026-09-10T10:06:00.000Z", "a page somebody edited afterwards");

    const out = join(root, "export");
    const clean = exportAudit({ home: root, registry, box: registry.box.name, from: "2026-09-01T00:00:00Z", to: "2026-09-30T00:00:00Z", out, held: heldValues(root), now: () => new Date("2026-09-11T00:00:00Z") });
    assert.deepEqual(clean.evidence, { verified: 2, mismatched: 0, failures: [] });
    assert.ok(describeExport(clean, out).some(line => /evidence: 2 file\(s\) still match their digest/.test(line)));

    // One character changed in the body, nothing else touched. The digest was being
    // written and never read until INV-659, so this looked exactly like an intact page.
    const text = readFileSync(tampered.path, "utf8");
    writeFileSync(tampered.path, text.replace("edited", "edlted"));

    const dirty = exportAudit({ home: root, registry, box: registry.box.name, from: "2026-09-01T00:00:00Z", to: "2026-09-30T00:00:00Z", out: join(root, "export2"), held: heldValues(root), now: () => new Date("2026-09-11T00:00:00Z") });
    assert.equal(dirty.evidence?.verified, 1);
    assert.equal(dirty.evidence?.mismatched, 1);
    assert.deepEqual(dirty.evidence?.failures.map(f => f.split("/").pop()), [tampered.path.split("/").pop()]);
    assert.ok(
      describeExport(dirty, join(root, "export2")).some(line => /DO NOT match their digest/.test(line)),
      "and the human-readable report leads with the bad news"
    );
    // The export still happens. An operator asking for an audit needs both.
    assert.ok(Object.keys(dirty.fetched ?? {}).length >= 2);
    assert.ok(good.sha256.length === 64);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("network events carry the agent, turn and tool call the relay attributed them to, and an agent's events travel with its box (INV-784)", () => {
  const { root, registry, ada } = home();
  try {
    const line = (o: unknown) => `${JSON.stringify(o)}\n`;
    writeFileSync(
      join(root, "network-events.jsonl"),
      line({ at: "2026-09-10T10:04:00Z", box: "somewhere-else", host: "vendor.test", port: 443, allowed: false, reason: "not allowed", attribution: "call", agentId: ada, turnId: "t-1", toolUseId: "toolu_7", jobId: "job-0123abcd" }),
      { flag: "a" }
    );
    const out = join(root, "attributed-export");
    exportAudit({ home: root, registry, box: registry.box.id, from: "2026-09-10T00:00:00Z", to: "2026-09-11T00:00:00Z", out });
    const events = readAuditExport(out).records["network-events.jsonl"]!;
    assert.equal(events.length, 3, "the box's own events (live and rotated) and the one attributed to its agent");
    const attributed = events.find(event => event.host === "vendor.test")!;
    assert.deepEqual(
      [attributed.attribution, attributed.agentId, attributed.turnId, attributed.toolUseId, attributed.jobId],
      ["call", ada, "t-1", "toolu_7", "job-0123abcd"]
    );
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("approvals and their decisions travel with the box they were asked for, archive included, and so do delegated calls (INV-812)", () => {
  const { root, registry, ada, bob } = home();
  try {
    const line = (o: unknown) => `${JSON.stringify(o)}\n`;
    // An archived month and the live file: a decision names only the approval it answers.
    writeFileSync(join(root, "policy.2026-09.jsonl"), [
      line({ at: "2026-09-10T09:00:00Z", kind: "approval-requested", id: "ap-ada", fingerprint: "fp-ada", agentId: ada, description: `push with ${SECRET}` }),
      line({ at: "2026-09-10T09:00:00Z", kind: "approval-requested", id: "ap-bob", fingerprint: "fp-bob", agentId: bob, description: "bob's push" }),
    ].join(""));
    writeFileSync(join(root, "policy.jsonl"), [
      line({ at: "2026-09-10T09:01:00Z", kind: "approval-granted", id: "ap-ada", by: "chris" }),
      line({ at: "2026-09-10T09:01:00Z", kind: "approval-denied", id: "ap-bob", by: "chris", reason: "no" }),
      line({ at: "2026-09-10T09:02:00Z", kind: "approval-used", id: "ap-ada" }),
      line({ at: "2026-09-10T09:03:00Z", kind: "approval-revoked", fingerprint: "fp-ada", by: "chris" }),
      line({ at: "2026-09-10T09:04:00Z", kind: "checked", request: "tool", agentId: ada, allowed: true }),
      line({ at: "2026-09-10T09:05:00Z", kind: "rules-loaded", hash: "h", ids: ["r1"], problems: [] }),
    ].join(""));
    writeFileSync(join(root, "delegate-calls.jsonl"), [
      line({ at: "2026-09-10T09:06:00Z", routeKey: "r1", agentId: ada, jobId: "job-1", tool: "github__create_issue", ok: true, ms: 12 }),
      line({ at: "2026-09-10T09:06:00Z", routeKey: "r2", agentId: bob, jobId: "job-2", tool: "github__create_issue", ok: true, ms: 9 }),
    ].join(""));

    const out = join(root, "export-policy");
    const manifest = exportAudit({ home: root, registry, box: registry.box.id, from: "2026-09-01T00:00:00Z", to: "2026-09-30T00:00:00Z", out });
    const { records } = readAuditExport(out);
    const policy = records["policy.jsonl"]!;
    assert.deepEqual(policy.map(record => `${record.kind}:${record.id ?? record.fingerprint ?? ""}`), [
      "approval-requested:ap-ada",
      "approval-granted:ap-ada",
      "approval-used:ap-ada",
      "approval-revoked:fp-ada",
      "checked:",
      "rules-loaded:",
    ], "the box's request from the archive, every decision about it, nothing of the other box's");
    assert.doesNotMatch(JSON.stringify(policy), new RegExp(SECRET), "redacted like every other ledger");
    assert.equal(manifest.files["policy.jsonl"], 6);
    assert.deepEqual(records["delegate-calls.jsonl"]!.map(record => record.jobId), ["job-1"]);
    assert.equal(manifest.files["delegate-calls.jsonl"], 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a full disk: a grant is refused, a revocation waits and is written late, a restart's losses are said, and the export marks both (INV-2337)", () => {
  const { root, registry } = home();
  try {
    let clock = Date.parse("2026-09-10T10:00:00Z");
    const now = () => new Date(clock);
    const path = join(root, "administration.jsonl"), logged: string[] = [];
    // The classification is one list: taking access away revokes, a lower role revokes, everything else grants.
    assert.equal(revokes({act:"handover.revoked"}),true);
    assert.equal(revokes({act:"handover.open"}),false);
    assert.deepEqual(["people.sign-out", "people.sign-in-revoke", "people.remove", "box.revoke", "people.add", "vault.save"].map(act => revokes({ act })), [true, true, true, true, false, false]);
    assert.deepEqual([revokes({ act: "people.role", before: "admin", after: "driver" }), revokes({ act: "people.role", before: "viewer", after: "admin" })], [true, false]);

    const book = new AuditLedger(path, now, line => logged.push(line));
    mkdirSync(path); // the file refuses writes, as a full disk does
    assert.throws(() => book.append({ at: now().toISOString(), act: "people.add" }, false), /refused/);
    book.append({ at: now().toISOString(), act: "people.sign-out", person: "p-cat" }, true);
    assert.equal(book.status().pending, 1);
    clock += 60_000;
    book.append({ at: now().toISOString(), act: "people.remove", person: "p-cat" }, true);
    assert.equal(book.status().pending, 2);
    // The server stops before the disk has room: a new process finds the reserve's count and says it, on the record.
    rmSync(path, { recursive: true });
    clock += 60_000;
    const after = new AuditLedger(path, now, line => logged.push(line));
    assert.deepEqual(after.status(), { pending: 0, lost: 2 });
    assert.ok(logged.some(line => /2 line\(s\) .* were never written before the last restart/.test(line)), "the start log says it");
    // A revocation in this process that waits and is then written: its line keeps when it happened and says when it was written.
    const late = new AuditLedger(join(root, "tokens.jsonl"), now);
    mkdirSync(join(root, "tokens.jsonl"));
    late.append({ at: now().toISOString(), event: "revoked", kind: "side-door", for: "p-cat", label: "ide", by: "p-ana", reason: "revoked" }, true);
    rmSync(join(root, "tokens.jsonl"), { recursive: true });
    clock += 30_000;
    assert.equal(late.status().pending, 0, "written as soon as the file takes writes");
    const written = JSON.parse(readFileSync(join(root, "tokens.jsonl"), "utf8").trim()) as { at: string; recordedLate: string };
    assert.deepEqual([written.at, written.recordedLate], ["2026-09-10T10:02:00.000Z", "2026-09-10T10:02:30.000Z"]);

    const manifest = exportAudit({ home: root, registry, box: registry.box.id, from: "2026-09-10T00:00:00Z", to: "2026-09-11T00:00:00Z", out: join(root, "gap-export") });
    assert.deepEqual(manifest.gaps, [
      { file: "administration.jsonl", from: "2026-09-10T10:00:00.000Z", to: "2026-09-10T10:02:00.000Z", late: 0, lost: 2 },
      { file: "tokens.jsonl", from: "2026-09-10T10:02:00.000Z", to: "2026-09-10T10:02:30.000Z", late: 1, lost: 0 },
    ], "where the record was written after the fact, and where it has a hole");
    assert.ok(describeExport(manifest, "x").some(line => /administration\.jsonl: 2 line\(s\) lost/.test(line)));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
