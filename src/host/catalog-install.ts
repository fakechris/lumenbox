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
import { createByAgent } from "./agent-mutation.ts";
import type { AgentRecord, AgentRegistry } from "../agents/registry.ts";
import { type CatalogExpert, crewNamed, crewTeam, expertNamed, intersectTools, memberTemplatePath, profilesFor } from "./catalog.ts";
import { type BotTemplate, catalogTemplate } from "./template.ts";
import { fromDirectory } from "./template-directory.ts";
import { routinesWaiting } from "./template-needs.ts";
import { TemplateImportConflict, type TemplateImportPlan, type TemplateImportResult } from "./template-import-planner.ts";

/** Only a new catalog persona relies on separately provisioned skills. */
export function catalogDependencies(plans: readonly TemplateImportPlan[]): Map<string, Set<string>> {
  const needs = new Map<string, Set<string>>();
  for (const plan of plans) {
    const source = plan.options.shareId;
    if (plan.noWrite || !source?.startsWith("catalog:")) continue;
    const expert = expertNamed(source.slice("catalog:".length));
    if (!expert || plan.template.profile.description !== expert.description) continue;
    const names = needs.get(plan.targetBoxId) ?? new Set<string>();
    for (const name of expert.skills) names.add(name);
    needs.set(plan.targetBoxId, names);
  }
  return needs;
}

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

/**
 * Creates an agent beside the one whose turn this is, from a template: the host's template import, into the creator's
 * box, for the person the creator is working for, with no tool the creator does not hold. `existing` says the box
 * already has an agent from this template, and that one is returned untouched.
 */
export type CreateBesideBatch = (requests: readonly { template: BotTemplate; options: { shareId: string; tags: readonly string[] } }[]) => Promise<TemplateImportResult[]>;

export interface CatalogCreation {
  /** The slug CreateAgent was given in `from`. */
  from: string;
  /** A name to use instead of the catalogue's, for a single agent; empty for none. */
  name: string;
  /** Teams the caller named; empty for the default. */
  tags: string[];
  creator: AgentRecord;
  registry: AgentRegistry;
  /** Sends a new agent its first message from its creator. */
  greet: (agentId: string) => void;
  provision?: (slugs: string[]) => Promise<unknown>;
  /** Absent in a turn that has no host to import a template. */
  createBesideBatch?: CreateBesideBatch;
}

/** The CreateAgent branch for `from: <slug>`: one built-in agent, or every member of a team, skipping a name that is taken. */
export async function createFromCatalog(input: CatalogCreation): Promise<{ text: string; isError?: boolean }> {
  const crew = crewNamed(input.from);
  // A member that is a whole template brings routines and connectors, which only the template import installs.
  if (crew?.members.some(member => expertNamed(member) === undefined)) return createTeamFromTemplates(input);
  const { from, creator, registry } = input;
  const rows = profilesFor(from);
  if (rows === undefined) return { text: `No catalog entry named ${from}.`, isError: true };
  const existing = new Set(registry.list().map(agent => agent.profile.name));
  const needed = rows.filter(row => !existing.has(rows.length === 1 && input.name !== "" ? input.name : row.name)).flatMap(row => row.skills);
  if (needed.length && input.provision) {
    try {
      await input.provision([...new Set(needed)]);
    } catch (error) {
      return { text: error instanceof Error ? error.message : "Required skills unavailable.", isError: true };
    }
  }
  const created: { name: string; id: string }[] = [];
  const skipped: string[] = [];
  for (const row of rows) {
    const name = rows.length === 1 && input.name !== "" ? input.name : row.name;
    if (existing.has(name)) {
      skipped.push(name);
      continue;
    }
    const record = createByAgent(registry, creator.id, {
      name,
      description: row.description,
      title: row.title,
      tools: [...intersectTools(row.tools, creator.profile.tools)],
      beside: creator.id,
      // A crew arrives as a team named after it (crewTeam); a single expert joins its creator's teams, the way any new teammate does.
      tags: input.tags.length > 0 ? input.tags : crewTeam(from).length > 0 ? crewTeam(from) : (creator.profile.tags ?? []),
    });
    existing.add(name);
    created.push({ name: record.profile.name, id: record.id });
    input.greet(record.id);
  }
  if (created.length === 0) {
    return { text: skipped.length === 0 ? `Nothing to add from ${from}.` : `${from} is already on the roster (${skipped.join(", ")}).`, isError: true };
  }
  const lines = created.map(
    row => `Created agent "${row.name}" (id: ${row.id}). It exists now — on the roster, listed by Teammates, nothing to verify in the box. Message it by name with SendToAgent.`
  );
  if (skipped.length > 0) lines.push(`Already present, left as they were: ${skipped.join(", ")}.`);
  return { text: lines.join("\n") };
}

/**
 * A team whose members are whole templates: one batch is preflighted before any member is imported. Same-version
 * members already present remain untouched; any conflicting member rejects the batch before it creates a partial team.
 */
async function createTeamFromTemplates(input: CatalogCreation): Promise<{ text: string; isError?: boolean }> {
  const { from, creator, createBesideBatch } = input;
  const members = catalogMembers(from);
  if (members === undefined) return { text: `No catalog entry named ${from}.`, isError: true };
  if (createBesideBatch === undefined) return { text: `${from} is a team template, and this turn cannot install templates. Nothing was created.`, isError: true };
  let results: TemplateImportResult[];
  try {
    results = await createBesideBatch(members.map(member => ({
      template: member.template,
      options: { shareId: `catalog:${member.slug}`, tags: crewTeam(from) },
    })));
  } catch (error) {
    const outcome = error instanceof TemplateImportConflict ? "Nothing was created or changed." : "No agent was created.";
    return { text: `${from} could not be installed: ${error instanceof Error ? error.message : String(error)} ${outcome}`, isError: true };
  }
  const lines: string[] = [];
  const skipped: string[] = [];
  for (const [index, made] of results.entries()) {
    const member = members[index]!;
    const name = made.agent.profile.name;
    if (made.existing !== undefined) {
      skipped.push(name);
      continue;
    }
    const waiting = routinesWaiting(member.template, made.pending.connectors).map(entry => `"${entry.routine}" (needs ${entry.connectors.join(", ")})`);
    const routines = member.template.routines.length === 0 ? "" : " Its routines arrive paused: a person turns them on in Automations.";
    const waits = waiting.length === 0 ? "" : ` Not connected here, so these wait until a person connects it in Settings → Connectors: ${waiting.join("; ")}.`;
    lines.push(`Created agent "${name}" (id: ${made.agent.id}) on team ${from}. It is installing its own skills and routines now; nothing to verify in the box.${routines}${waits}`);
  }
  const made = lines.some(line => line.startsWith("Created agent"));
  // Asked again with everyone already here: an answer, not a fault, and it names who is here.
  if (lines.length === 0) return { text: `${from} is already here (${skipped.join(", ")}). Nothing was created.` };
  if (skipped.length > 0) lines.push(`Already here, left as they were: ${skipped.join(", ")}.`);
  return { text: lines.join("\n"), ...(made ? {} : { isError: true }) };
}
