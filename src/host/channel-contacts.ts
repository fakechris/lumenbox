/** A contact only names a sender at one incarnation of a channel. No login, role or box membership. */
export interface ChannelContact {
  identity: string;
  incarnation: number;
  name: string;
  allowed: boolean;
}

export function channelContact(identity: string, incarnation: number, name: string, allowed: boolean): ChannelContact | undefined {
  const colon = identity.indexOf(":");
  if (colon < 1 || colon === identity.length - 1 || (allowed && identity.startsWith("web:")) || identity.startsWith("local:")) return undefined;
  if (!Number.isSafeInteger(incarnation) || incarnation < 1) return undefined;
  return { identity, incarnation, name, allowed };
}

interface LegacyPerson {
  id: string;
  name: string;
  role: string;
  identities?: (string | { identity: string; incarnation?: number; browserExpiresAt?: number })[];
  anchors?: string[];
  aliases?: string[];
}

/** Only for unversioned desktop data. Never fold a correspondent into the Owner.
 * Ambiguous ownership or a second sign-in requires an explicit decision, not a downgrade. */
export function desktopRoster(people: unknown[]) {
  const rows = people as LegacyPerson[];
  const admins = rows.filter(row => row?.role === "admin");
  const owner = admins[0];
  if (!owner?.id || admins.length !== 1 || !owner.name) return;
  const contacts: ChannelContact[] = [];
  for (const person of rows) {
    if (person === owner) continue;
    if (!person?.id || !person.name || person.id === owner.id || !["driver", "viewer"].includes(person.role) ||
      person.anchors?.length || person.aliases?.length || !Array.isArray(person.identities) || !person.identities.length) return;
    for (const entry of person.identities) {
      const link = typeof entry === "string" ? { identity: entry } : entry;
      if (!link?.identity || link.browserExpiresAt !== undefined) return;
      // A historical role alone is not permission to run commands through this bot.
      const contact = channelContact(link.identity, link.incarnation ?? 1, person.name, false);
      if (!contact) return;
      contacts.push(contact);
    }
  }
  return { owner, contacts };
}
