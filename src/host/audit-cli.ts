/**
 * `agentbox audit …` (INV-433, INV-2314): `export --box` packs one box's ledgers as a directory, `export --all` the
 * whole installation's audit as one `.tar.gz` (org-audit-export.ts), and `verify <package>` checks a package
 * offline (audit-verify.ts). cli.ts parses the flags; this does the work, so the command's surface stays in the
 * dispatch where the surface ratchet reads it.
 */

import { createWriteStream, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AgentRegistry } from "../agents/registry.ts";
import { administrationLedger } from "./admin-ledger.ts";
import { describeExport, exportAudit, heldValues } from "./audit-export.ts";
import { describeVerify, verifyAuditPackage } from "./audit-verify.ts";
import { describeOrganisationExport, exportOrganisation, exportWindow } from "./org-audit-export.ts";

export interface AuditFlags { box?: string; all: boolean; from?: string; to?: string; out?: string; package?: string }

export interface AuditIo { home: string; registry: () => AgentRegistry; out(line: string): void; err(line: string): void; now?: () => Date }

export const AUDIT_USAGE = "usage: agentbox audit export --box <id|name> | --all [--from <iso>] [--to <iso>] [--out <path>]; agentbox audit verify <package>";

export async function auditCommand(sub: string | undefined, flags: AuditFlags, io: AuditIo): Promise<number> {
  const fail = (what: string, error: unknown) => { io.err(`audit ${what}: ${error instanceof Error ? error.message : String(error)}`); return 1; };
  if (sub === "verify") {
    if (flags.package === undefined) { io.err(AUDIT_USAGE); return 2; }
    try {
      const report = await verifyAuditPackage(flags.package);
      for (const line of describeVerify(report, flags.package)) io.out(line);
      return report.ok ? 0 : 1;
    } catch (error) { return fail("verify", error); }
  }
  if (sub !== "export") { io.err(AUDIT_USAGE); return 2; }
  const now = (io.now ?? (() => new Date()))();
  const from = flags.from ?? new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const to = flags.to ?? now.toISOString();
  const stamp = (iso: string) => iso.slice(0, 10);
  const registry = io.registry();
  if (flags.all) {
    const out = flags.out ?? join(io.home, "exports", `audit-organisation-${stamp(from)}-${stamp(to)}.tar.gz`);
    try {
      exportWindow(from, to);
      // The export is an audit act like any other: on the record first, or not done (docs/111 §3).
      administrationLedger(io.home)({ act: "audit.export", by: "operator", door: "cli", subject: `${from}/${to}` });
      mkdirSync(dirname(out), { recursive: true });
      const manifest = await exportOrganisation({ home: io.home, registry, from, to, held: heldValues(io.home) }, createWriteStream(out, { mode: 0o600 }));
      for (const line of describeOrganisationExport(manifest, out)) io.out(line);
      return 0;
    } catch (error) { return fail("export", error); }
  }
  const box = flags.box ?? registry.box.id;
  const outDir = flags.out ?? join(io.home, "exports", `audit-${box.replace(/[^A-Za-z0-9._-]/g, "_")}-${stamp(from)}-${stamp(to)}`);
  try {
    const manifest = exportAudit({ home: io.home, registry, box, from, to, out: outDir, held: heldValues(io.home) });
    for (const line of describeExport(manifest, outDir)) io.out(line);
    return 0;
  } catch (error) { return fail("export", error); }
}
