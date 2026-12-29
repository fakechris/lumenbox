import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One installation, one roster person. A pin identifies an opt-in, never grants access. */
export class PersonalLabs {
  constructor(private readonly home: string) {}

  private file(person: string) {
    return join(this.home, "labs", createHash("sha256").update(person).digest("hex") + ".history");
  }

  pin(person: string | undefined) {
    if (!person) return;
    try {
      const pin = readFileSync(this.file(person), "utf8");
      if (/^history-v1:[a-f0-9-]{36}$/.test(pin)) return pin;
    } catch {
      // Missing or unreadable preferences always mean off.
    }
    return;
  }

  active(person: string, pin: string | undefined) {
    return !!pin && this.pin(person) === pin;
  }

  set(person: string, enabled: boolean) {
    if (!person) throw Error("Missing person");
    const file = this.file(person);
    if (!enabled) return rmSync(file, { force: true });
    if (this.pin(person)) return;
    mkdirSync(join(this.home, "labs"), { recursive: true, mode: 0o700 });
    const temp = file + "." + randomUUID();
    try {
      writeFileSync(temp, "history-v1:" + randomUUID(), { mode: 0o600, flag: "wx" });
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
  }
}
