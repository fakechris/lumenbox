/** Command names are not storage addresses. Legacy addresses keep their grants and are never renamed on load. */
import { createHash } from "node:crypto";
import type { SecretView } from "./vault.ts";

const member = "@member/";
const shared = "@organisation/";
const prefix = "ORG__";
const valid = /^[A-Z_][A-Z0-9_]{0,127}$/;
/** A website login's name is a lower-case slug; it is looked up the same way, never put in an environment (INV-3380). */
const lookup = /^(?:[A-Z_][A-Z0-9_]{0,127}|[a-z0-9_]{1,128})$/;
const personalId = (principal: string, name: string) => member + createHash("sha256").update(principal).digest("hex") + "/" + name;

export function commandName(id: string): string {
  if (id.startsWith(shared)) return prefix + id.slice(shared.length);
  return id.startsWith(member) ? id.slice(id.lastIndexOf("/") + 1) : id;
}

export function internalName(id: string): boolean {
  return id.startsWith(member) || id.startsWith(shared);
}

/** Never let a bundle or caller-supplied physical address stand in for the member. */
export function matchesMember(id: string, principal?: string): boolean {
  return !id.startsWith(member) || (!!principal && personalId(principal, commandName(id)) === id);
}

type Entry = Pick<SecretView, "id" | "grants">;

export function commandId(entries: readonly Pick<Entry, "id">[], name: string, principal?: string): string {
  if (!lookup.test(name)) return name;
  const scoped = name.startsWith(prefix) ? shared + name.slice(prefix.length) : principal ? personalId(principal, name) : undefined;
  return scoped && entries.some(row => row.id === scoped) ? scoped : name;
}

/**
 * Where a person's own website login goes (INV-3380): at an address of their own, unless they already hold it under its
 * plain name. It depends on nothing but the person, so saving one says nothing about what another member holds.
 */
export function ownLoginId(name: string, principal: string, holdsPlain: boolean): string {
  return holdsPlain ? name : personalId(principal, name);
}

/** The name in an id a caller handed back, when it is one of theirs; undefined for another's or the organisation's address. */
export function nameHandedBack(id: string, principal?: string): string | undefined {
  return internalName(id) && (id.startsWith(shared) || !matchesMember(id, principal)) ? undefined : commandName(id);
}

/** Keep updates to an existing single-owner key at its address. A new shared key always requires ORG__NAME. */
export function apiKeyId(entries: readonly Entry[], name: string, holder: string): string | undefined {
  const old = entries.find(row => row.id === name);
  if (internalName(name)) return undefined;
  if (holder !== "*" && !holder.startsWith("principal:")) return name;
  const principal = holder.slice("principal:".length);
  const target = holder === "*" ? shared + name : personalId(principal, name);
  if (entries.some(row => row.id === target)) return target;
  if (old && old.grants.length && old.grants.every(g => g.holder === holder)) return name;
  if (!valid.test(name) || name.startsWith(prefix)) return undefined;
  if (holder === "*" && entries.some(row => row.id === prefix + name)) return undefined;
  return holder === "*" || principal ? target : undefined;
}
