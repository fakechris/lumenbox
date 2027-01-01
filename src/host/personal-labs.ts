import { personMessage } from "../agents/work-attention.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";
import type { PersonalHistory } from "./history-request.ts";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One installation, one roster person. A pin identifies an opt-in, never grants access. */
export const experiments = ["context", "dispatch", "recall", "advice"] as const;
export type Experiment = typeof experiments[number];
type Feature = Experiment | "history";
export class PersonalLabs {
  constructor(private readonly home: string) {}

  /** Called once under the roster lock when creating a person on a new installation.
   * Never reconstruct preferences on login, reload or after an interrupted setup. */
  seed(person: string, personal: boolean) {
    const defaults: Feature[] = ["context", "dispatch", "advice"];
    if (personal) defaults.push("history");
    for (const name of defaults) {
      try {
        if (!lstatSync(this.file(person, name), { throwIfNoEntry: false })) this.set(person, true, name);
      } catch {
        // An unavailable preference store must not prevent sign-in. Missing pins stay off.
      }
    }
  }

  private file(person: string, name: Feature) {
    return join(this.home, "labs", createHash("sha256").update(person).digest("hex") + "." + name);
  }

  pin(person: string | undefined, name: Feature = "history") {
    if (!person) return;
    try {
      const pin = readFileSync(this.file(person, name), "utf8");
      if (pin.startsWith(name + "-v1:") && /^[a-z]+-v1:[a-f0-9-]{36}$/.test(pin)) return pin;
    } catch {
      // Missing or unreadable preferences always mean off.
    }
    return;
  }

  choices(person?: string): Partial<Record<Experiment, string>> | undefined {
    const pins: Partial<Record<Experiment, string>> = {};
    for (const name of experiments) {
      const pin = this.pin(person, name);
      if (pin) pins[name] = pin;
    }
    return Object.keys(pins).length ? pins : undefined;
  }

  enabled(name: Experiment, message?: import("../agents/admitted-message.ts").InboundMessage) {
    const pin = message?.work?.labs?.[name];
    return !!pin && !!message?.personId && this.pin(message.personId, name) === pin;
  }

  flags(person?: string) {
    return Object.fromEntries(experiments.map(name => [name + "Lab", !!this.pin(person, name)]));
  }

  active(person: string, pin: string | undefined) {
    return !!pin && this.pin(person) === pin;
  }

  set(person: string, enabled: boolean, name: Feature = "history") {
    if (!person) throw Error("Missing person");
    const file = this.file(person, name);
    // Directory reactivation can restore the same person ID. An explicit off
    // must survive removal from the roster and cannot be mistaken for first use.
    if (enabled && this.pin(person, name)) return;
    mkdirSync(join(this.home, "labs"), { recursive: true, mode: 0o700 });
    const temp = file + "." + randomUUID();
    try {
      writeFileSync(temp, enabled ? name + "-v1:" + randomUUID() : "off", { mode: 0o600, flag: "wx" });
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
  }
}

export function personalGate(labs: PersonalLabs, check: PersonalHistory["mayRecall"], first: InboundMessage | undefined, name: Experiment, agent: string) {
  const person = first?.personId, pin = first?.work?.labs?.[name];
  if (!first || !person || !pin || !personMessage(first) || first.work?.owner !== agent) return;
  const live = () => {
    try { return labs.pin(person, name) === pin && check?.(agent, person) === true; }
    catch { return false; }
  };
  return live() ? live : undefined;
}
