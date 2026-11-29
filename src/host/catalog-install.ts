/**
 * What a built-in catalogue slug makes (INV-2371): one agent, or every member of a team template, each as the
 * template it is installed from.
 *
 * A member is one of two things. A persona in `CATALOG_EXPERTS` is an agent that needs only its description and its
 * tools. A folder in `templates/members/` is a whole template, for a member that needs what a persona cannot carry: a
 * routine that runs each morning, a connector it reads. Both install the same way, through the template import, so a
 * team's routines arrive paused and a missing connector is said, as for any template.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type CatalogExpert, crewNamed, expertNamed, memberTemplatePath } from "./catalog.ts";
import { type BotTemplate, catalogTemplate } from "./template.ts";
import { fromDirectory } from "./template-directory.ts";

export interface CatalogMember {
  slug: string;
  name: string;
  title: string;
  /** What it does, in Chinese, when its file says so beside the English. */
  titleZh?: string;
  template: BotTemplate;
  /** The persona it is, when it is one: the tool list is the persona's own. */
  expert?: CatalogExpert;
}

function memberOf(slug: string): CatalogMember | undefined {
  const expert = expertNamed(slug);
  if (expert !== undefined) return { slug, name: expert.name, title: expert.title, template: catalogTemplate(expert), expert };
  const path = memberTemplatePath(slug);
  if (path === undefined) return undefined;
  const read = fromDirectory(path);
  // A member that ships with the app and does not read is a fault in the app, not a choice to offer a person.
  if ("problem" in read) throw new Error(`The built-in template members/${slug} does not read: ${read.problem}`);
  const { profile } = read.template;
  // The Chinese title is for the list only: the parsed template does not carry it, so it is read from the file.
  const titleZh = (JSON.parse(readFileSync(join(path, "template.json"), "utf8")) as { profile?: { titleZh?: unknown } }).profile?.titleZh;
  const said = typeof titleZh === "string" && titleZh.trim() !== "" ? { titleZh: titleZh.trim() } : {};
  return { slug, name: profile.name, title: profile.title ?? "", ...said, template: { ...read.template, meta: { ...read.template.meta, createdBy: "lumenbox catalog", sourceName: slug } } };
}

/** The agents a slug installs, in order: one for an agent's slug, every member for a team template's. Undefined when the slug names neither. */
export function catalogMembers(slug: string): CatalogMember[] | undefined {
  const crew = crewNamed(slug);
  if (crew === undefined) {
    const one = expertNamed(slug) !== undefined ? memberOf(slug) : undefined;
    return one === undefined ? undefined : [one];
  }
  const members: CatalogMember[] = [];
  for (const member of crew.members) {
    const row = memberOf(member);
    if (row === undefined) return undefined;
    members.push(row);
  }
  return members;
}
