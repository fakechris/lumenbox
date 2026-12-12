import type { ExceptionLedger } from "../host/exceptions.ts";
import { helpText } from "../host/routine-help.ts";
import type { RoutineNoticeDeps } from "./routine-notices.ts";

type HelpDeps = Pick<RoutineNoticeDeps, "reach" | "principals" | "localeOfPerson" | "log" | "webhook">;

/** Acknowledgements are per destination. Neither an inbox receipt nor a webhook resolves the request. */
export function watchRoutineHelp(ledger: ExceptionLedger, deps: HelpDeps) {
  const controller = new AbortController();
  const { signal } = controller;
  const busy = new Set<string>();
  const retries = new Map<string, NodeJS.Timeout>();
  async function send(id: string, route: "private" | "webhook", delay = 30_000): Promise<void> {
    const key = route + id;
    if (signal.aborted || busy.has(key) || retries.has(key)) return;
    busy.add(key);
    let retry = true;
    try {
      const entry = ledger.get(id);
      if (!entry?.help || entry.resolvedAt || !entry.agent) {
        retry = false;
        return;
      }
      const { owner, kind } = entry.help;
      if (route === "webhook") {
        if (entry.webhookAt || !deps.webhook) { retry = false; return; }
        if (await deps.webhook({ id, kind, agent: entry.agent, firstAt: entry.firstAt }, signal)) {
          ledger.webhookDelivered(id);
          retry = false;
        } else deps.log("Routine help webhook unconfirmed for " + id);
        return;
      }
      if (entry.notifiedAt) { retry = false; return; }
      // Never redirect a personal request to the next owner, a business destination or a group.
      if (owner && deps.reach.ownerOf(entry.agent)?.id !== owner) return;
      const people = owner ? [owner] : deps.principals.list().map(p => p.id).filter(p => deps.principals.roleOf(p) === "admin");
      for (const person of people) {
        const current = ledger.get(id);
        if (signal.aborted || !current || current.resolvedAt || current.notifiedAt) { retry = false; return; }
        const locale = deps.localeOfPerson(person);
        const text = (locale === "zh" ? "请查看「需要你」。" : "Open Needs you. ") + helpText[kind][locale];
        const result = await deps.reach.tell(person, text, { about: "routine help " + id, helpId: id, exempt: true, from: entry.agent });
        if (result.delivered) {
          ledger.notified(id);
          retry = false;
          break;
        }
      }
    } catch {
      if (!signal.aborted) deps.log("Could not confirm " + route + " routine help delivery for " + id);
    } finally {
      busy.delete(key);
      if (!signal.aborted && retry) retries.set(key, setTimeout(() => {
        retries.delete(key);
        void send(id, route, Math.min(30 * 60_000, delay * 2));
      }, delay).unref());
    }
  }
  ledger.onHelp = entry => {
    if (!entry.notifiedAt) void send(entry.id, "private");
    if (deps.webhook && !entry.webhookAt) void send(entry.id, "webhook");
  };
  for (const entry of ledger.list()) if (entry.help && !entry.resolvedAt) ledger.onHelp(entry);
  return () => {
    controller.abort();
    delete ledger.onHelp;
    for (const timer of retries.values()) clearTimeout(timer);
    retries.clear();
  };
}
