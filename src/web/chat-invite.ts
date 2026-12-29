import { PersonalInstallationOnly } from "../host/installation.ts";
import { redeemInvite } from "../host/invite-redeem.ts";
import type { Principals } from "../host/principals.ts";
import type { InviteStore } from "./invite-store.ts";
import type { CodeAttempts } from "./code-attempts.ts";
import type { SignInGuard } from "./sign-in-limits.ts";

interface ChatAdmission {
  principals: Principals;
  invites: InviteStore;
  codeAttempts: CodeAttempts;
  signIns: SignInGuard;
  clearKnock(identity: string): void;
  log(line: string): void;
}

export function bindInvite(code: string, identity: string, senderLabel: string, deps: ChatAdmission): string {
  const { principals, invites, codeAttempts, signIns, clearKnock, log } = deps;
  const attempt = { door: "chat-bind", address: identity } as const;
  const delay = signIns.blocked(attempt);
  if (delay) return `Too many attempts. Try again in ${delay} seconds.`;
  if (!invites.enabled) { signIns.failed(attempt, "invites-disabled"); return "Invitations are disabled. Use your organisation sign-in."; }
  const wait = codeAttempts.waitFor(`chat:${identity}`);
  if (wait !== undefined) return `Too many wrong codes; try again in ${wait} seconds.`;
  const invite = invites.get(code);
  if (principals.installation().mode === "organisation" && invite?.role === "admin") return "Use the organisation sign-in page for administrator access.";
  if (invite === undefined || invite.expiresAt < Date.now()) {
    invites.delete(code);
    signIns.failed(attempt, "wrong-code");
    if (codeAttempts.failed(`chat:${identity}`)) log(`channel bind: too many wrong codes (${identity}); refusing codes for a while`);
    return "That code is not live — a code works once, until it expires (15 minutes unless the admin chose longer). Ask for a fresh one.";
  }
  // An identity that already belongs to somebody is not re-linkable by code —
  // the save layer would drop the duplicate claim silently, and this reply
  // would then lie about what happened. Said here instead, before the code is
  // spent. (The identity arrived on the live wire, so its incarnation is
  // current by construction; the knock path is where observation and commit
  // can drift apart.)
  if (principals.isKnown(identity)) {
    const owner = principals.resolve(identity);
    return `This id is already linked to ${owner.name}. Nothing to do — just say what you need done.`;
  }
  // Deleted before the roster write: a code that races two senders admits one.
  invites.delete(code);
  let redeemed: ReturnType<typeof redeemInvite>;
  try { redeemed = redeemInvite(principals, invite, identity, senderLabel); } catch (error) { if (error instanceof PersonalInstallationOnly) return error.message; throw error; }
  clearKnock(identity);
  if (redeemed.kind === "gone") return "That code was made for someone no longer on this installation. Ask for a fresh one.";
  signIns.succeeded({ ...attempt, account: redeemed.person.id });
  log(`channel bind: ${identity} ${redeemed.kind === "linked" ? `linked to ${redeemed.person.name}` : `joined as ${invite.role}`}`);
  return redeemed.kind === "linked"
    ? `Linked — you are ${redeemed.person.name} (${redeemed.person.role}) here now. Just say what you need done.`
    : `You're in as ${invite.role}. Just say what you need done; @AgentName first picks who does it.`;
}
