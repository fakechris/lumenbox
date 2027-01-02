/**
 * Settings → Audit's export (INV-2314): only an Admin gets it, the export is on the administration ledger before it
 * happens (and does not happen when it cannot be), and the link it answers works once, for the Admin who asked, and
 * streams a package `audit verify` passes.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { Writable } from "node:stream";
import { AgentRegistry } from "../agents/registry.ts";
import { adminActor, administrationLedger } from "../host/admin-ledger.ts";
import { verifyAuditPackage } from "../host/audit-verify.ts";
import { auditExportRoute, organisationAuditStream, organisationAuditTimeline, type AuditExportDeps } from "./audit-export-routes.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** A response that keeps what was written: its head and its bytes. */
function response(): { res: ServerResponse; head: () => Record<string, unknown> | undefined; bytes: () => Buffer } {
  const chunks: Buffer[] = [];
  let head: Record<string, unknown> | undefined;
  const res = new Writable({ write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); } }) as Writable & { writeHead?: unknown };
  res.writeHead = (_status: number, headers: Record<string, unknown>) => { head = headers; return res; };
  return { res: res as unknown as ServerResponse, head: () => head, bytes: () => Buffer.concat(chunks) };
}

test("an Admin's export is written to the ledger first, and its link works once, for them, streaming a whole package", async () => {
  const home = tempDir("agentbox-audit-route-");
  try {
    const registry = new AgentRegistry(join(home, "agents"));
    writeFileSync(join(home, "sign-ins.jsonl"), `${JSON.stringify({ at: "2026-09-10T09:00:00Z", door: "door", outcome: "signed-in", account: "p-ann" })}\n`);
    const sent: { status: number; body: unknown }[] = [];
    let admin = false, dutyOnly = false;
    const deps = (caller: string, record = adminActor(administrationLedger(home), () => ({ by: caller, role: "admin" }))): AuditExportDeps => ({
      refusedAdmin: () => { if (admin) return false; sent.push({ status: 403, body: { code: "role-needed" } }); return true; },
      admin: () => admin && !dutyOnly, caller, record, readJson: async () => ({ from: "2026-09-10T00:00:00Z", to: "2026-09-11T00:00:00Z" }),
      send: (status, body) => sent.push({ status, body }), stream: organisationAuditStream(home, registry, () => new Map()),
      timeline: organisationAuditTimeline(home, registry, { byId: id => (id === "p-ann" ? { name: "Ann" } as never : undefined), list: () => [{ id: "p-ann", name: "Ann" } as never], signedIn: () => undefined }, () => new Map()),
    });
    const timeline = async (caller: string, query = "") => { await auditExportRoute("GET /api/audit", new URL(`http://x/api/audit${query}`), response().res, deps(caller)); return sent.at(-1)!; };
    const post = (caller: string, record?: AuditExportDeps["record"]) => auditExportRoute("POST /api/audit/export", new URL("http://x/api/audit/export"), response().res, deps(caller, record));
    const ledger = () => readFileSync(join(home, "administration.jsonl"), "utf8");

    // Not an Admin: refused, nothing written, no link, no timeline.
    assert.equal((await timeline("p-ann")).status, 403);
    assert.equal(await post("p-ann"), true);
    assert.equal(sent.at(-1)!.status, 403);
    assert.throws(() => ledger(), /ENOENT/, "nothing on the ledger");

    admin = true;
    // The ledger cannot be written: the export is refused and there is no link.
    assert.equal(await post("p-admin", () => { throw new Error("ENOSPC"); }), true);
    assert.equal(sent.at(-1)!.status, 503);

    await post("p-admin");
    const { url } = sent.at(-1)!.body as { url: string };
    const line = JSON.parse(ledger().trim()) as Record<string, unknown>;
    assert.deepEqual([line.act, line.by, line.subject], ["audit.export", "p-admin", "2026-09-10T00:00:00Z/2026-09-11T00:00:00Z"]);
    // The timeline shows the sign-in and the export itself, newest first; a bad window is refused.
    const page = (await timeline("p-admin")).body as { rows: { act: string; byName?: string }[] };
    assert.deepEqual(page.rows.map(row => row.act), ["audit.export", "sign-in.signed-in"]);
    assert.equal(page.rows[1]!.byName, "Ann");
    assert.deepEqual((page as unknown as { people: unknown }).people, [{ id: "p-ann", name: "Ann" }], "the person filter's choices");
    assert.deepEqual(((await timeline("p-admin", "?kind=sign-in")).body as typeof page).rows.map(row => row.act), ["sign-in.signed-in"]);
    assert.equal((await timeline("p-admin", "?from=yesterday")).status, 400);

    // Why a join request was declined is the Admins' to read: somebody with only the audit duty sees that it was, and by whom.
    writeFileSync(join(home, "activations.jsonl"), `${JSON.stringify({ at: "2026-09-10T10:00:00Z", source: {}, type: "dismiss", subject: "zoe", by: "p-ann", reason: "Nobody here knows her" })}\n`);
    const declined = async () => ((await timeline("p-admin", "?kind=activation")).body as { rows: { act: string; byName?: string; note?: string }[] }).rows.map(row => [row.act, row.byName, row.note]);
    assert.deepEqual(await declined(), [["activation.dismiss", "Ann", "Nobody here knows her"]]);
    dutyOnly = true;
    assert.deepEqual(await declined(), [["activation.dismiss", "Ann", undefined]]);
    dutyOnly = false;

    const get = async (caller: string) => {
      const out = response();
      await auditExportRoute("GET /api/audit/export/file", new URL(`http://x${url}`), out.res, deps(caller));
      return out;
    };
    await get("p-other-admin");
    assert.equal(sent.at(-1)!.status, 410, "another Admin cannot use somebody's link");
    const got = await get("p-admin");
    assert.match(String(got.head()!["content-disposition"]), /lumenbox-audit-2026-09-10-2026-09-11\.tar\.gz/);
    writeFileSync(join(home, "got.tar.gz"), got.bytes());
    assert.equal((await verifyAuditPackage(join(home, "got.tar.gz"))).ok, true);
    const sends = sent.length;
    await get("p-admin");
    assert.equal(sent.length, sends + 1);
    assert.equal(sent.at(-1)!.status, 410, "a link works once");

    // A non-Admin with a link is still refused.
    admin = false;
    await auditExportRoute("GET /api/audit/export/file", new URL(`http://x${url}`), response().res, deps("p-admin"));
    assert.equal(sent.at(-1)!.status, 403);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
