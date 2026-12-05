/**
 * What the skills index says of a skill's set-up that is owed in this box (INV-2222, INV-2744, INV-2746, docs/93 §2a).
 *
 * Every skill in a box may declare a tool to install and a sign-in (`install:`/`installed:`, `sign_in:`/
 * `sign_in_start:`/`signed_in:`). The host runs the check lines (`org-skill-setup.ts`); what they find is one of
 * three states, each with its own action, and only the first is the agent's to fix:
 *
 * - **not installed** — the `installed:` line failed: the agent runs the install line, as written.
 * - **not signed in** — the `signed_in:` line failed: only the person can sign in. The agent starts the sign-in,
 *   gives them the link or code it prints, and stops (docs/15: it never asks for or types a password).
 * - **not permitted** — the `signed_in:` line exited 77 (sysexits' EX_NOPERM): signed in, to an account without the
 *   access the skill needs. Only an Admin of that service can grant it; the agent says so and stops.
 *
 * The organisation's skills are introduced by their own head, which also says nothing runs before the person agrees;
 * a box's own are introduced by the other. Apart from that the sentences are the same.
 */

import type { Skill } from "./skills.ts";

/** What a `signed_in:` line exits with when the person is signed in without the access the skill needs. */
export const NOT_PERMITTED_EXIT = 77;

/** What opens the set-up an organisation's required skills declare (docs/109 §5). The rule about passwords is docs/15's, said where it applies. */
export const SETUP_DUE_HEAD =
  "**Set-up the organisation asks for in this box.** Nothing a skill below declares runs here until the person has agreed to it. " +
  "Where it asks for agreement: show them exactly the lines it names, ask once in this reply, and run nothing of it. " +
  "Where they agreed: run the install, say in one line that you did, and offer the sign-in — start it and give them the link or code it prints, or hand over the desktop. " +
  "Never ask for a password and never type one. If they would rather not, leave it; you will not be reminded.";

/** What opens the set-up a box's own skills (written here, a template's, a hub package's) found missing. */
export const OWN_SETUP_DUE_HEAD =
  "**Set-up this box's own skills are missing.** Their check lines ran here and failed. " +
  "Not installed: run the install line as written and say in one line that you did. " +
  "Not signed in: only the person can — start the sign-in, give them the link or code it prints (or hand over the desktop), and stop. " +
  "Not permitted: only an Admin of that service can grant it — tell the person and stop. Never ask for a password and never type one.";

/** What a skill's checks found missing, by the sentence each state is said in; the lines are as they are run in the box. */
export function owedSentence(owed: { install: boolean; signIn: boolean; permission: boolean }, lines: { install?: { run: string; check: string }; signIn?: { name: string; start: string; check: string } }): string | undefined {
  const parts: string[] = [];
  if (owed.install && lines.install !== undefined) parts.push(`not installed — install it with \`${lines.install.run}\` (done when \`${lines.install.check}\` exits 0 there)`);
  if (owed.signIn && lines.signIn !== undefined) {
    parts.push(`not signed in — only the person can: offer the ${lines.signIn.name} sign-in, \`${lines.signIn.start}\` starts it (done when \`${lines.signIn.check}\` exits 0 there)`);
  }
  if (owed.permission && lines.signIn !== undefined) parts.push(`not permitted — signed in to ${lines.signIn.name} without the access this skill needs: only an Admin of it can grant that`);
  return parts.length === 0 ? undefined : parts.join("; ");
}

/** The index's lines for what is owed: the organisation's under their head, the box's own under theirs; nothing when nothing is. */
export function setupDueLines(skills: readonly Skill[]): string[] {
  const line = (skill: Skill) => `- **${skill.name}** (\`${skill.path}\`): ${skill.setupDue}`;
  const due = skills.filter(skill => skill.setupDue !== undefined);
  const org = due.filter(skill => skill.origin === "organisation"), own = due.filter(skill => skill.origin !== "organisation");
  return [...(org.length > 0 ? ["", SETUP_DUE_HEAD, ...org.map(line)] : []), ...(own.length > 0 ? ["", OWN_SETUP_DUE_HEAD, ...own.map(line)] : [])];
}
