import { join } from "node:path";
import { writeFileSync } from "node:fs";

/** Opt a fresh test organisation into code sign-in before the server starts. */
export function enableTestInvites(home: string): void {
  writeFileSync(join(home, "invites.json"), JSON.stringify({ allowOrganisationInvites: true, invites: [] }), { flag: "wx", mode: 0o600 });
}
