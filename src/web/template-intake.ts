/**
 * Templates as the page needs them (INV-2370): the list a person picks from, and a template a
 * person was sent, read and described before anything is made from it.
 *
 * Two words on the page: a template makes one agent, a team template makes several, which are then
 * an ordinary team. The built-in entries for one agent and for several (`CATALOG_EXPERTS`,
 * `CATALOG_CREWS`) and the template files beside them are the same thing to a person, so they are
 * listed as one; the fields the classic page reads (`kind`, `members` as slugs) stay as they were.
 */

import { CATALOG_CREWS, CATALOG_EXPERTS, shelfListing, summaryIn } from "../host/catalog.ts";
import { parseTemplate } from "../host/template.ts";
import { fromZip } from "../host/template-directory.ts";
import { catalogMembers } from "../host/catalog-install.ts";
import type { Locale } from "../i18n/locale.ts";

/** The built-in templates in the reader's language: template files, and the catalogue's entries for one agent and for a team. */
export function shelfLists(locale: Locale) {
  const marketplace = shelfListing(locale);
  const catalog = [
    ...CATALOG_EXPERTS.map(entry => ({ kind: "expert", slug: entry.slug, name: entry.name, title: entry.title, summary: summaryIn(entry, locale), domain: entry.domain, skills: entry.skills })),
    ...CATALOG_CREWS.map(crew => ({
      kind: "crew", slug: crew.slug, name: locale === "zh" ? crew.name : crew.nameEn ?? crew.name, title: "", summary: summaryIn(crew, locale), domain: crew.domain, members: crew.members,
      // Who a team template makes, by name and by what each does: the page lists them before the press.
      team: (catalogMembers(crew.slug) ?? []).map(member => ({ name: member.name, title: locale === "zh" ? member.titleZh ?? member.title : member.title })),
    })),
  ];
  return { marketplace, catalog };
}

/** A zip a browser sends is base64 inside JSON; the request body is capped at 1 MB, so the archive at about 700 KB. */
const ARCHIVE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * The template document in a request: its JSON text (`template`, as text or as an object) or a zip
 * of the directory form (`archive`, base64). `raw` is empty when the request carries neither, which
 * the caller may still satisfy another way (a share id).
 */
export function templateDocumentOf(body: Record<string, unknown>): { raw: string } | { problem: string } {
  if (typeof body.archive === "string" && body.archive !== "") {
    const text = body.archive.replace(/\s+/g, "");
    if (!ARCHIVE.test(text)) return { problem: "The archive is not a zip file." };
    const read = fromZip(Buffer.from(text, "base64"));
    return "problem" in read ? { problem: read.problem } : { raw: JSON.stringify(read.template) };
  }
  return { raw: typeof body.template === "string" ? body.template : body.template !== undefined ? JSON.stringify(body.template) : "" };
}

/** What a template holds, for a person to read before they import it: nothing is made by asking. */
export function templatePreviewOf(given: { raw: string } | { problem: string }) {
  if ("problem" in given) return given;
  if (given.raw.trim() === "") return { problem: "Choose a template file, or paste a template." };
  const parsed = parseTemplate(given.raw);
  if ("problem" in parsed) return { problem: parsed.problem };
  const { profile, skills, routines, connectors, memory } = parsed.template;
  return {
    name: profile.name, title: profile.title ?? "", description: profile.description,
    skills: skills.map(skill => skill.name), routines: routines.map(routine => routine.name), connectors, memoryCount: memory.length,
    // The document as JSON text, so the import that follows sends what was read and shown.
    document: given.raw,
  };
}
