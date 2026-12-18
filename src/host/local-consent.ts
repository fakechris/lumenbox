/**
 * What a person is asked before an agent changes something on this computer (本机), and the
 * standing rules that spare them the question (INV-2394, docs/96 §10).
 *
 * The question is an ordinary approval of the policy gate — the same record, card, doors and
 * scopes as every other — carrying a `LocalAsk`: what the card shows beside the exact text (where
 * the command runs, what it can read and write, which sites it can reach, what a pattern rule would
 * cover). Three kinds of "always" answer it, all held by the gate as standing grants (one home):
 *
 *   - **exact** — the command's text in that folder, for this agent: the gate's own fingerprint;
 *   - **prefix** — a command in that folder whose plain words start with the host-derived words
 *     (command-prefix.ts), for this agent;
 *   - **folder** — any command whose working directory is in that folder, for this agent: set by the
 *     person on the folder itself, never from a card. It skips the card and nothing else: the
 *     command still runs under the OS sandbox, reads and writes only what the folder allows, reaches
 *     only the allowed sites, and a routine still may not run one.
 *
 * A write into a folder connected read-only, and an overwrite of an existing file, are asked every
 * time and only once: no "always" answers them (`onceOnly`).
 */

import { createHash } from "node:crypto";
import { prefixCovers } from "./command-prefix.ts";

/** What a card about this computer shows beside the exact text. Carried by the approval and its record, never in the fingerprint. */
export interface LocalAsk {
  /** `folder`: the agent asks the person to connect one (`target`: where it says it is); only the picker answers it. */
  kind: "run" | "write" | "overwrite" | "folder";
  /** The connected folder it happens in, as the grant names it; empty for `folder`. */
  folder: string;
  /** The system's name for this computer, when known: the card says 本机 at that Mac and this name elsewhere. */
  computer?: string;
  /** For a command: the command, where it starts, what it can read and write (connected folders), which sites it can reach. */
  command?: string;
  cwd?: string;
  reads?: string[];
  writes?: string[];
  hosts?: string[];
  /** The words a pattern rule would cover; absent when only the exact text can be allowed. */
  prefix?: string[];
  /** For a write: the file on this computer it would create or replace, and for a replacement what changes. */
  target?: string;
  diff?: string;
  /** For `folder`: the conversation the agent asked in, where it hears the answer. */
  conversation?: string;
}

/** A standing rule about this computer that is not one exact text. */
export interface LocalRule {
  kind: "prefix" | "folder";
  folder: string;
  /** For `prefix`: the words. */
  words?: string[];
}

/** What an agent is told when the person answers its request for a folder: what the list shows, never what a page claims. */
export function folderAnswerNote(connected: { name: string; path: string } | undefined): string {
  return connected !== undefined
    ? `[The person connected "${connected.name}" for you, read-only: ${connected.path}. It is in local_files now.]`
    : "[The person did not connect a folder now. Do not ask again in this conversation; do without it, or say what cannot be done.]";
}

/** Read from a record: a `LocalAsk` with only the fields it may have, or undefined. */
export function localAskOf(raw: unknown): LocalAsk | undefined {
  const value = raw as Partial<LocalAsk> | null | undefined;
  if (value === null || typeof value !== "object" || typeof value.folder !== "string") return undefined;
  if (value.kind !== "run" && value.kind !== "write" && value.kind !== "overwrite" && value.kind !== "folder") return undefined;
  const strings = (list: unknown) => (Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === "string") : undefined);
  const text = (field: unknown) => (typeof field === "string" ? field : undefined);
  const out: LocalAsk = { kind: value.kind, folder: value.folder };
  for (const key of ["computer", "command", "cwd", "target", "diff", "conversation"] as const) { const found = text(value[key]); if (found !== undefined) out[key] = found; }
  for (const key of ["reads", "writes", "hosts", "prefix"] as const) { const found = strings(value[key]); if (found !== undefined) out[key] = found; }
  return out;
}

export function localRuleOf(raw: unknown): LocalRule | undefined {
  const value = raw as Partial<LocalRule> | null | undefined;
  if (value === null || typeof value !== "object" || typeof value.folder !== "string") return undefined;
  if (value.kind === "folder") return { kind: "folder", folder: value.folder };
  if (value.kind === "prefix" && Array.isArray(value.words) && value.words.length > 0 && value.words.every(word => typeof word === "string")) return { kind: "prefix", folder: value.folder, words: [...value.words] };
  return undefined;
}

/** The grant's key: one per agent, folder and rule, so granting the same rule twice is one rule. */
export function localRuleFingerprint(agentId: string, rule: LocalRule): string {
  return createHash("sha256").update(`local-rule\0${agentId}\0${rule.kind}\0${rule.folder}\0${(rule.words ?? []).join(" ")}`).digest("hex").slice(0, 32);
}

/** The rule in words, for the record and for the person's list of what holds. */
export function describeLocalRule(agentName: string, rule: LocalRule): string {
  return rule.kind === "folder"
    ? `${agentName}: run commands in ${rule.folder} without asking`
    : `${agentName}: always allow commands starting "${(rule.words ?? []).join(" ")}" in ${rule.folder}`;
}

/** Whether a standing rule covers this command, for this agent, in this folder. Only a command asks to be covered; a write never is. */
export function localRuleCovers(rule: LocalRule, ask: LocalAsk, command: string): boolean {
  if (ask.kind !== "run" || rule.folder !== ask.folder) return false;
  return rule.kind === "folder" || prefixCovers(rule.words ?? [], command);
}

/** The exact local command, kept through ledger compaction independently of card wording. */
export type LocalRun = { folder: string; command: string; cwd: string };

export function localRunOf(ask?: LocalAsk): LocalRun | undefined {
  return ask?.kind === "run" && ask.folder && ask.command && ask.cwd
    ? { folder: ask.folder, command: ask.command, cwd: ask.cwd } : undefined;
}

export function exactLocalMatch(grant: {agentId: string; localRun?: LocalRun}, agentId: string, ask?: LocalAsk): boolean {
  if (!grant.localRun && !ask) return true;
  const run = grant.localRun;
  return !!run && agentId === grant.agentId && ask?.kind === "run" &&
    ask.folder === run.folder && ask.cwd === run.cwd && ask.command === run.command;
}

/** What holds for one agent's folder, for its chip and Settings → 本机: each always-allowed command, and whether commands there run without asking. */
export interface LocalRulesView {
  commands: { fingerprint: string; kind: "exact" | "prefix"; text: string }[];
  withoutAsking: string | null;
}

export function localRulesView(grants: readonly { fingerprint: string; agentId: string; description: string; rule?: LocalRule; localRun?: LocalRun }[], agentId: string, folder: string): LocalRulesView {
  const commands: LocalRulesView["commands"] = [];
  let withoutAsking: string | null = null;
  for (const grant of grants) {
    if (grant.agentId !== agentId) continue;
    if (grant.rule?.folder === folder && grant.rule.kind === "folder") withoutAsking = grant.fingerprint;
    else if (grant.rule?.folder === folder && grant.rule.kind === "prefix") commands.push({ fingerprint: grant.fingerprint, kind: "prefix", text: (grant.rule.words ?? []).join(" ") });
    else if (grant.localRun?.folder === folder) {
      commands.push({ fingerprint: grant.fingerprint, kind: "exact", text: grant.localRun.command });
    }
  }
  return { commands, withoutAsking };
}
