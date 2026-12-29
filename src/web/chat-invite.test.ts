import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { Principals } from "../host/principals.ts";
import { InviteStore } from "./invite-store.ts";
import { bindInvite } from "./chat-invite.ts";
import { CodeAttempts } from "./code-attempts.ts";
import { signInGuard, type SignInRecord } from "./sign-in-limits.ts";

useTempDirCleanup();

test("chat obeys the switch, refuses privileged credentials and rechecks promotions at redemption", () => {
  const path = join(tempDir("chat-policy-"), "principals.json");
  const setRole = (role: string) => writeFileSync(path, JSON.stringify({
    installation: { mode: "organisation" }, principals: [{ id: "member", name: "Member", role, identities: ["example:one"] }],
  }));
  setRole("driver");
  const principals = new Principals(path);
  const invites = new InviteStore(undefined, () => {}, Date.now(), true);
  const events: SignInRecord[] = [];
  const signIns = signInGuard({ enabled: true, record: event => events.push(event), log() {} });
  const codeAttempts = new CodeAttempts();
  const bind = (code: string) => bindInvite(code, "example:second", "Second", {
    invites, principals, signIns, codeAttempts, clearKnock() {}, log() {},
  });
  assert.match(bind("ABC123"), /disabled/);
  assert.equal(events.at(-1)?.reason, "invites-disabled");
  invites.configure(true);
  const expiresAt = Date.now() + 60_000;
  invites.set("ABCDEFGHIJKLMNOP", { role: "admin", inviteId: "example", expiresAt });
  assert.match(bind("ABCDEFGHIJKLMNOP"), /sign-in page/);
  invites.set("ABC123", { role: "driver", principalId: "member", expiresAt });
  setRole("admin");
  bind("ABC123");
  assert.equal(principals.isKnown("example:second"), false);
  invites.set("DEF456", { role: "viewer", expiresAt });
  assert.match(bind("DEF456"), /viewer/);
  assert.equal(events.at(-1)?.outcome, "signed-in");
  assert.doesNotMatch(JSON.stringify(events), /ABC123|DEF456/);
});
