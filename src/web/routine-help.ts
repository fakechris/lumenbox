import type { ExceptionLedger } from "../host/exceptions.ts";
import { handler, shiftNotice, helpText } from "../host/routine-help.ts";
import type { RoutineNoticeDeps } from "./routine-notices.ts";

type HelpDeps = Pick<RoutineNoticeDeps, "reach" | "principals" | "localeOfPerson" | "log"> & {
  /** This installation's own address, when an operator has said what it is: the link in the reminder. Never a guess. */
  publicUrl?: () => string | undefined;
};

/**
 * The reminder that leaves the installation (INV-3249). Fixed host words plus what the host itself holds: which routine,
 * when, and this installation's own "Needs you" address. Nothing the model wrote: what the run asked for stays inside.
 */
export function helpReminder(input: { kind: keyof typeof helpText; locale: "zh" | "en"; routine: string; at?: string; base?: string }): string {
  const zh = input.locale === "zh", name = input.routine.split("@")[0]!.slice(0, 80);
  const when = input.at && Number.isFinite(Date.parse(input.at)) ? new Date(input.at).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "";
  const base = input.base?.replace(/\/+$/, "");
  const link = base && /^https?:\/\//.test(base) ? `${base}/?view=inbox` : "";
  return [
    zh ? `定时任务「${name}」需要你${when ? `（${when}）` : ""}。` : `The routine "${name}" needs you${when ? ` (${when})` : ""}.`,
    helpText[input.kind][input.locale],
    link ? (zh ? `在这里处理：${link}` : `Handle it here: ${link}`) : zh ? "请打开 LumenBox 的「需要你」处理。" : "Open Needs you in LumenBox to handle it.",
  ].join(zh ? "" : " ");
}

/**
 * The private reminder for a routine's request for help; an inbox receipt does not resolve the request. The organisation's
 * webhook hears the same request as its exception episode opening, through the outbox (help-webhook.ts, INV-3000).
 */
export function watchRoutineHelp(ledger: ExceptionLedger, deps: HelpDeps) {
  const controller = new AbortController();
  const { signal } = controller;
  const busy = new Set<string>();
  const retries = new Map<string, NodeJS.Timeout>();
  async function send(id: string, delay = 30_000): Promise<void> {
    const help = ledger.get(id)?.help;
    if (!help) return;
    const key = shiftNotice(id, help);
    if (signal.aborted || busy.has(key) || retries.has(key)) return;
    busy.add(key);
    let retry = true;
    try {
      const entry = ledger.get(id);
      if (!entry?.help || entry.resolvedAt || !entry.agent) {
        retry = false;
        return;
      }
      const owner = handler(entry.help), kind = entry.help.kind;
      if (entry.notifiedAt) { retry = false; return; }
      // Never redirect a personal request to the next owner, a business destination or a group.
      if (owner && key === id && deps.reach.ownerOf(entry.agent)?.id !== owner) return;
      const people = owner ? [owner] : deps.principals.list().map(p => p.id).filter(p => deps.principals.roleOf(p) === "admin");
      for (const person of people) {
        const current = ledger.get(id);
        if (signal.aborted || !current || current.resolvedAt || current.notifiedAt || !current.help || shiftNotice(id, current.help) !== key) { retry = false; return; }
        const locale = deps.localeOfPerson(person);
        const text = helpReminder({ kind, locale, routine: current.subject ?? "", ...(current.firstAt ? { at: current.firstAt } : {}), base: deps.publicUrl?.() });
        const result = await deps.reach.tell(person, text, { about: "routine help " + key, helpId: key, exempt: true, from: entry.agent });
        if (result.delivered) {
          ledger.notified(key);
          retry = false;
          break;
        }
      }
    } catch {
      if (!signal.aborted) deps.log(`Could not confirm private routine help delivery for ${id}`);
    } finally {
      busy.delete(key);
      if (!signal.aborted && retry) retries.set(key, setTimeout(() => {
        retries.delete(key);
        void send(id, Math.min(30 * 60_000, delay * 2));
      }, delay).unref());
    }
  }
  ledger.onHelp = entry => {
    if (!entry.notifiedAt) void send(entry.id);
  };
  for (const entry of ledger.list()) if (entry.help && !entry.resolvedAt) ledger.onHelp(entry);
  return () => {
    controller.abort();
    delete ledger.onHelp;
    for (const timer of retries.values()) clearTimeout(timer);
    retries.clear();
  };
}
