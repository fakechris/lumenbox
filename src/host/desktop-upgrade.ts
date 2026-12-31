import { readFileSync } from "node:fs";
import { join } from "node:path";
import { channelContact, type ChannelContact } from "./channel-contacts.ts";
import { asLink } from "./org-access.ts";
import { databaseAt } from "./org-db.ts";

/** Only used for a desktop without an edition. Inspect decisions, not the existence of files:
 * even a personal installation may have a database, empty ledgers, and device invitations. */
function read(home: string, name: string): string | undefined {
  try { return readFileSync(join(home, name), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function settings(home: string, name: string): Record<string, unknown> {
  const raw = read(home, name);
  if (raw === undefined) return {};
  const record = JSON.parse(raw);
  if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error("Invalid " + name);
  return record;
}

function hasEvent(home: string, name: string, matches: (row: Record<string, unknown>) => boolean): boolean {
  return (read(home, name) ?? "").split("\n").some(line => line.trim() !== "" && matches(JSON.parse(line)));
}

export const MERGE_JOURNAL = "principal-merge.json";

export function pendingOwnershipChange(home: string): boolean {
  return settings(home, MERGE_JOURNAL).state === "pending";
}

export function organisationDecision(home: string): string | undefined {
  const db = databaseAt(home);
  if (db && db.document("personalOwner") === undefined) return "organisation database";
  const invites = settings(home, "invites.json");
  if (invites.allowOrganisationInvites === true) return "member invitations enabled";
  if (invites.invites !== undefined && !Array.isArray(invites.invites)) throw new Error("Invalid invitations");
  if (Array.isArray(invites.invites) && invites.invites.some(i => i?.principalId === undefined && typeof i?.hash === "string" && typeof i.role === "string")) return "member invitation";
  const nodes = settings(home, "connect.json").nodes;
  if (nodes !== undefined && !Array.isArray(nodes)) throw new Error("Invalid nodes");
  if (Array.isArray(nodes) && nodes.some(n => typeof n?.enrolledBy === "string" && typeof n.enrolledAt === "string")) return "organisation node enrolment";
  for (const [id, value] of Object.entries(settings(home, "directory.json"))) {
    const entry = value as { source?: { channelId?: string }; snapshot?: { people?: unknown[] } };
    if (entry?.source?.channelId === id && Array.isArray(entry.snapshot?.people)) return "directory sync";
    throw new Error("Invalid directory record");
  }
  if (hasEvent(home, "activations.jsonl", e => !!e.source && ["activate-person", "activate-department", "enrolled", "admitted"].includes(String(e.type)))) return "directory activation";
  if (hasEvent(home, "guests.jsonl", e => e.kind === "answers" && e.mode === "guests" && typeof e.agentId === "string")) return "guest service";
  return undefined;
}

/** Old channel imports used the sender address itself as the record id. Keep the original
 * binding for display, never as an Owner login. A member with independent authority, other
 * links or unknown data cannot be replaced this way. No partial migration. */
export function desktopContacts(people: unknown[], channels: ReadonlyMap<string, number>, existing: ChannelContact[]): ChannelContact[] | undefined {
  const contacts = [...existing];
  const seen = new Set(existing.map(c => c.identity));
  for (const value of people) {
    if (!value || typeof value !== "object") return;
    const row = value as Record<string, unknown>;
    if (Object.keys(row).some(key => !["id", "name", "role", "identities", "anchors", "aliases"].includes(key))) return;
    if (typeof row.name !== "string" || (row.role !== "driver" && row.role !== "viewer")) return;
    if ([row.anchors, row.aliases].some(list => list !== undefined && (!Array.isArray(list) || list.length))) return;
    if (!Array.isArray(row.identities) || row.identities.length !== 1) return;
    const entry = row.identities[0];
    if (typeof entry !== "string" && (!entry || !Number.isSafeInteger(entry.incarnation) ||
      Object.keys(entry).some(key => key !== "identity" && key !== "incarnation"))) return;
    const link = asLink(entry);
    if (!link || row.id !== link.identity || seen.has(link.identity) || link.browserExpiresAt !== undefined) return;
    const door = link.identity.split(":")[0]!;
    if (door === "web" || channels.get(door) !== link.incarnation) return;
    const contact = channelContact(link.identity, link.incarnation, row.name, false);
    if (!contact) return;
    seen.add(link.identity);
    contacts.push(contact);
  }
  return contacts;
}
