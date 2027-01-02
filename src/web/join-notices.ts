/**
 * Messages about joining, in the chat people already use (docs/111 §2.1): the Admins hear that somebody waits, and the
 * person hears what was decided.
 *
 * - **The Admins** (`sweep`): who waits is read from the activation ledger, so nobody has to remember to say so, and a
 *   restart loses nothing. Requests that come within a minute of each other go out as one message, and no second one
 *   follows for ten minutes: what came meanwhile is in it. Somebody still waiting a day later is named once more, once.
 *   Each Admin's own choice of private messages is kept (admin-alerts.ts), which also keeps how every one of them went.
 *   Where no Admin could be reached it is tried again after ten minutes and after an hour; the Requests page then says so.
 * - **The person** (`decided`): told once an Admin let them in, or turned down what they asked. Somebody whose assistant
 *   is on its way hears from it when it is ready (assistant-ready.ts), so they hear of the decision only if they had
 *   asked. A refusal's reason is the Admins' (docs/109 §2): the message says that it was declined, and never why.
 *
 * Nothing waits for a message: a decision stands whether or not its person can be told, and the ledger keeps which.
 *
 * Kept: `<home>/join-notices.json`, 0600, replaced whole: which waiting requests the Admins were told of, and when.
 * Lost, the Admins are told of them once more.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Activations, JoinDecision, JoinRequest } from "../host/activations.ts";
import { sourceKey } from "../host/activations.ts";
import type { DirectorySource } from "../host/directory.ts";
import type { Locale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";
import type { ChannelAdapter } from "../channels/manager.ts";
import { type Delivery, outsideLink, privateNotice } from "./admin-alerts.ts";

export const JOIN_NOTICES_FILE = "join-notices.json";
const MINUTE = 60_000;
export const GROUP_MS = MINUTE, QUIET_MS = 10 * MINUTE, REMIND_MS = 24 * 60 * MINUTE;
/** After a message that reached no Admin: when it is tried again. Past these, the day's reminder is the next. */
const AGAIN_MS = [10 * MINUTE, 60 * MINUTE];
/** Names in one message; the rest are counted. */
const NAMED = 5;
const LOCALES: readonly Locale[] = ["zh", "en"];

export interface Waiting extends JoinRequest { source: DirectorySource; departments: readonly string[]; /** False only where the directory was read and does not have them. */ listed: boolean }

interface Notice { /** When the Admins were told, or it was tried. */ told: number; tries: number; reached: boolean; reminded?: true }
/** Somebody who is still to be told what was decided. */
interface Owed { source: DirectorySource; subject: string; asked: boolean; outcome: JoinDecision["outcome"]; by: string }
interface Kept { last: number; requests: Record<string, Notice>; owed: Owed[] }

export interface JoinNoticesDeps {
  activations: Activations;
  /** Everybody whose request waits for an Admin now. */
  waiting(): Waiting[];
  /** Writes to every Admin who wants it; undefined when nothing could be sent at all. */
  tellAdmins(text: Record<Locale, string>, link: string | undefined): Promise<Delivery["status"][] | undefined>;
  /** Writes to one person in their direct chat with the door's bot. */
  tell(identity: string, text: string): Promise<Delivery["status"]>;
  /** Whether the door can write to this person at all, now. */
  canTell(identity: string): boolean;
  locale(door: string): Locale;
  publicUrl(): string | undefined;
  log(line: string): void;
}

const keyOf = (request: { source: DirectorySource; subject: string; at: string }) => JSON.stringify([sourceKey(request.source), request.subject, request.at]);
/** A name somebody gave themselves, on one line and without an address in it: it goes into a message signed by the organisation's bot. */
const plain = (text: string) => text.replace(/\s+/g, " ").replace(/\b(?:https?:\/\/|www\.)\S*/gi, "…").trim().slice(0, 60);

export class JoinNotices {
  private kept: Kept = { last: 0, requests: {}, owed: [] };
  /** Owed by the server before this one, which stopped in between. */
  private left: Owed[] = [];
  private sweeping = false;

  constructor(private readonly path: string | undefined, private readonly deps: JoinNoticesDeps, private readonly now: () => number = Date.now) {
    if (path === undefined || !existsSync(path)) return;
    try {
      const kept = JSON.parse(readFileSync(path, "utf8")) as Partial<Kept>;
      this.kept = { last: Number(kept.last) || 0, requests: kept.requests ?? {}, owed: kept.owed ?? [] };
      this.left = this.kept.owed;
    } catch (error) { deps.log(`join notices: ${path} is unreadable (${said(error)}); the Admins are told once more who waits`); }
  }

  private save(): void {
    if (this.path === undefined) return;
    writeFileSync(`${this.path}.partial`, `${JSON.stringify(this.kept)}\n`, { mode: 0o600 });
    renameSync(`${this.path}.partial`, this.path);
  }

  /** Whether the Admins were told about a request: undefined while it has not been tried, false when it reached none of them. */
  reached(source: DirectorySource, request: JoinRequest): boolean | undefined { return this.kept.requests[keyOf({ ...request, source })]?.reached; }

  /** Tells the Admins who waits, if there is somebody they were not told of. Called every half minute; does nothing most times. */
  async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const left = this.left;
      this.left = [];
      if (left.length > 0) void this.tell(left).catch((error: unknown) => this.deps.log(`join notices: ${said(error)}`));
      const now = this.now(), waiting = this.deps.waiting(), requests: Record<string, Notice> = {};
      for (const each of waiting) { const notice = this.kept.requests[keyOf(each)]; if (notice !== undefined) requests[keyOf(each)] = notice; }
      this.kept = { ...this.kept, requests };
      if (now - this.kept.last < QUIET_MS) return;
      const notice = (each: Waiting) => requests[keyOf(each)];
      const due = waiting.filter(each => {
        const before = notice(each);
        return before === undefined || (!before.reached && before.tries <= AGAIN_MS.length && now - before.told >= AGAIN_MS[before.tries - 1]!);
      });
      const late = waiting.filter(each => { const before = notice(each); return before !== undefined && before.reminded !== true && now - before.told >= REMIND_MS && !due.includes(each); });
      if (due.length > 0 && due.some(each => now - Date.parse(each.at) >= GROUP_MS)) await this.say(due, now, false);
      else if (late.length > 0) await this.say(late, now, true);
    } catch (error) { this.deps.log(`join notices: ${said(error)}`); } finally { this.sweeping = false; }
  }

  private async say(people: readonly Waiting[], now: number, reminder: boolean): Promise<void> {
    // Written down before it is sent: a server that stops in between leaves a message unsent, and never sends one at every start.
    for (const each of people) {
      const before = this.kept.requests[keyOf(each)];
      this.kept.requests[keyOf(each)] = { told: reminder ? before!.told : now, tries: (before?.tries ?? 0) + 1, reached: before?.reached ?? false, ...(reminder || before?.reminded === true ? { reminded: true as const } : {}) };
    }
    this.kept.last = now;
    this.save();
    const link = outsideLink(this.deps.publicUrl(), url => { url.pathname = `${url.pathname.replace(/\/+$/, "")}/admin`; url.hash = "approvals"; });
    const text = Object.fromEntries(LOCALES.map(locale => [locale, adminWords(people, reminder, link !== undefined, locale)])) as Record<Locale, string>;
    const went = await this.deps.tellAdmins(text, link);
    // Every Admin turned these messages off: their choice, and no failure to reach them.
    const reached = went !== undefined && (went.includes("accepted") || (went.length > 0 && went.every(status => status === "filtered")));
    for (const each of people) { const notice = this.kept.requests[keyOf(each)]; if (notice !== undefined) notice.reached ||= reached; }
    this.save();
    this.deps.log(`asked to join: ${reminder ? "reminded the Admins of" : "told the Admins of"} ${people.length} ${people.length === 1 ? "person" : "people"}${reached ? "" : ", and reached none of them"}`);
  }

  /**
   * An Admin let these people in, or turned their request down: each is told, one after another. Resolves to who could
   * not be told, for the Admin who decided. `asked`: they had a request waiting. Who is still to be told is written
   * down, and each is taken off before their message goes: a server that stops in between tells the rest when it is back.
   */
  async decided(source: DirectorySource, people: readonly { subject: string; asked: boolean }[], outcome: JoinDecision["outcome"], by: string): Promise<string[]> {
    const owed = people.map(person => ({ source, ...person, outcome, by }));
    this.kept.owed = [...this.kept.owed, ...owed];
    this.keepOwed();
    return this.tell(owed);
  }

  private async tell(owed: readonly Owed[]): Promise<string[]> {
    const missed: string[] = [], url = outsideLink(this.deps.publicUrl(), () => {})?.replace(/\/$/, "");
    for (const each of owed) {
      this.kept.owed = this.kept.owed.filter(other => other !== each);
      this.keepOwed();
      const { source, subject, asked, outcome, by } = each, locale = this.deps.locale(source.channelId);
      const activation = this.deps.activations.activation(source, subject), coming = outcome === "approved" && activation?.boxAskedAt !== undefined;
      if (coming && !asked) continue;
      const text = outcome === "refused" ? tr("join.told.refused", locale)
        : tr(`join.told.${asked ? "approved" : "let-in"}`, locale) + (coming ? tr("join.told.assistant", locale) : url !== undefined ? tr("join.told.sign-in", locale, { url }) : tr("join.told.sign-in-here", locale));
      const delivered = await this.deps.tell(`${source.channelId}:${subject}`, text) === "accepted";
      if (!delivered) missed.push(subject);
      try { this.deps.activations.told(source, by, { subject, ...(activation?.principalId !== undefined ? { principalId: activation.principalId } : {}) }, { delivered }, outcome); }
      catch (error) { this.deps.log(`join notices: what ${source.channelId}:${subject} was told is not written down (${said(error)})`); }
    }
    return missed;
  }

  /** People are told all the same when this cannot be kept. */
  private keepOwed(): void { try { this.save(); } catch (error) { this.deps.log(`join notices: who is still to be told is not written down (${said(error)})`); } }

  canTell(identity: string): boolean { return this.deps.canTell(identity); }
}

/** One person's direct chat with the door's bot, as `JoinNoticesDeps` writes to it. */
export const personDoor = (adapter: (key: string) => ChannelAdapter | undefined, type: (door: string) => string | undefined): Pick<JoinNoticesDeps, "tell" | "canTell"> => {
  const typeOf = (identity: string) => type(identity.split(":")[0]!) ?? "";
  return {
    tell: (identity, text) => privateNotice(adapter(identity), typeOf(identity), identity, text),
    canTell: identity => ["dingtalk", "feishu"].includes(typeOf(identity)) && adapter(identity)?.sendToChat !== undefined,
  };
};

const said = (error: unknown) => error instanceof Error ? error.message : String(error);

/** The Admins' message: who waits, with the department that helps to place them, and what to do about it. */
export function adminWords(people: readonly Waiting[], reminder: boolean, linked: boolean, locale: Locale): string {
  const named = people.slice(0, NAMED).map(each => {
    const about = each.listed ? each.departments.map(plain).join(tr("join.admins.and", locale)) : tr("join.admins.unlisted", locale);
    return about === "" ? plain(each.name) : tr("join.admins.person", locale, { name: plain(each.name), about });
  }).join(tr("join.admins.and", locale));
  const names = people.length > NAMED ? tr("join.admins.more", locale, { names: named, n: people.length - NAMED }) : named;
  const first = tr(`join.admins.${reminder ? "still" : "asked"}${people.length === 1 ? "" : "-many"}`, locale, { names, n: people.length });
  return `${first}\n${tr(linked ? "join.admins.open" : "join.admins.find", locale)}`;
}
