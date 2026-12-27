/**
 * Who a box is for (INV-538, docs/22 §5).
 *
 * `BoxEntry.members` has existed since boxes became a list, and has been `"everyone"` in
 * every installation ever run, checked nowhere — the field said what the model intended
 * and the code admitted anybody. That was honest while there was one person; it stops
 * being honest the moment a second identity can sign in, which is now.
 *
 * The rule is deliberately the whole of it:
 *
 * - **`"everyone"` means everyone this installation admits.** Unchanged behaviour, and the
 *   default, so a personal installation notices nothing.
 * - **A list means those principals, and nobody else.** Not "those plus admins": an admin
 *   can add themselves, in writing, in a file with an audit line — which is a different
 *   act from quietly being in every room.
 * - **No principal means the operator**, holding the installation's own credential: the
 *   CLI, a script, a single-person install. They are not a member of anything because
 *   they are not a person the roster knows; refusing them would lock the machine out of
 *   itself.
 *
 * Authority lives on the box and nowhere else (docs/22 §0): an agent has no members of
 * its own, so this function takes a box and answers for every agent in it identically.
 */

import type { Locale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";
import type { BoxEntry } from "./boxes.ts";

export function mayEnterBox(box: Pick<BoxEntry, "members">, principalId: string | undefined): boolean {
  if (principalId === undefined) return true;
  if (box.members === "everyone") return true;
  return box.members.includes(principalId);
}

/**
 * The permanent label, derived from the members and not from free text (docs/22 §5).
 *
 * A door's vendor-side population can never be the source: which groups a Feishu app is in
 * changes with no event here. `nameOf` turns a principal id into the name a person reads.
 */
export function membersLabel(box: Pick<BoxEntry, "members">, nameOf: (principalId: string) => string, locale: Locale = "zh"): string {
  if (box.members === "everyone") return tr("ui.access.sharedMembership", locale);
  if (box.members.length === 0) return tr("ui.access.noMembers", locale);
  if (box.members.length === 1) return tr("ui.access.oneMember", locale, { name: nameOf(box.members[0]!) });
  return tr("ui.access.someMembers", locale, { count: box.members.length, names: box.members.map(nameOf).join(locale === "zh" ? "、" : ", ") });
}

/** An organisation-wide grant includes future members, even before the first sign-in. */
export function teamGrant(box: { members: "everyone" | readonly string[] }): boolean {
  return box.members === "everyone" || box.members.length > 1;
}

/**
 * What `GET /api/boxes` says of who a box is for: its members, their label, and `shared` when more than one person
 * in the roster can enter it (INV-2420). Only then is it a team sandbox to a reader: "everyone" on an installation
 * whose one person is its owner is that person's sandbox, and the page says nothing about sharing it. Who may enter
 * is unchanged (`mayEnterBox`); this decides only what the page calls it.
 */
export function membershipOf(box: Pick<BoxEntry, "members">, people: readonly { id: string; name: string }[], locale: Locale = "zh", organisation = false): { members: BoxEntry["members"]; membersLabel: string; shared?: true } {
  const nameOf = (id: string): string => people.find(person => person.id === id)?.name ?? id;
  const shared = organisation ? teamGrant(box) : people.filter(person => mayEnterBox(box, person.id)).length > 1;
  return { members: box.members, membersLabel: membersLabel(box, nameOf, locale), ...(shared ? { shared: true as const } : {}) };
}

/** What somebody who is not a member is told — by name, because a blank refusal is a support ticket. */
export function refusalToEnter(boxName: string, principalName: string): string {
  return `${boxName} is not a sandbox ${principalName} is in. An admin can add you to it; nothing here is hidden from its members, and nothing is shown to anyone else.`;
}
