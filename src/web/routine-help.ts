import type { ExceptionLedger } from "../host/exceptions.ts";
import { helpText } from "../host/routine-help.ts";
import type { RoutineNoticeDeps } from "./routine-notices.ts";

/** The ledger owns the request. A private message is a reminder, never an approval or a resolution. */
export function watchRoutineHelp(ledger: ExceptionLedger, deps: Pick<RoutineNoticeDeps, "reach" | "principals" | "localeOfPerson" | "log">) {
  let stopped = false;
  const busy = new Set<string>();
  const retries = new Map<string, NodeJS.Timeout>();
  async function send(id: string, delay = 30_000): Promise<void> {
    if (stopped || busy.has(id)) return;
    busy.add(id);
    clearTimeout(retries.get(id));
    retries.delete(id);
    let retry = true;
    try {
      const entry = ledger.get(id);
      if (!entry?.help || entry.notifiedAt || entry.resolvedAt || !entry.agent) {
        retry = false;
        return;
      }
      const { owner, kind } = entry.help;
      // Never redirect a personal request to the next owner, a business destination or a group.
      if (owner && deps.reach.ownerOf(entry.agent)?.id !== owner) return;
      const people = owner ? [owner] : deps.principals.list().map(p => p.id).filter(p => deps.principals.roleOf(p) === "admin");
      for (const person of people) {
        const locale = deps.localeOfPerson(person);
        const text = (locale === "zh" ? "请查看「需要你」。" : "Open Needs you. ") + helpText[kind][locale];
        const result = await deps.reach.tell(person, text, { about: "routine help " + id, helpId: id, exempt: true, from: entry.agent });
        if (stopped) return;
        if (result.delivered) {
          ledger.notified(id);
          retry = false;
          break;
        }
      }
    } catch {
      deps.log("Could not confirm routine help delivery for " + id);
    } finally {
      busy.delete(id);
      if (!stopped && retry) retries.set(id, setTimeout(() => void send(id, Math.min(30 * 60_000, delay * 2)), delay).unref());
    }
  }
  ledger.onHelp = entry => { if (!retries.has(entry.id)) void send(entry.id); };
  for (const entry of ledger.list()) if (entry.help && !entry.resolvedAt && !entry.notifiedAt) void send(entry.id);
  return () => {
    stopped = true;
    delete ledger.onHelp;
    for (const timer of retries.values()) clearTimeout(timer);
    retries.clear();
  };
}
