import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { PermissionsPrefsStore } from "./permissions-store.ts";
import { PolicyGate } from "./policy.ts";

const tempDirs: string[] = [];
function makeHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "lumen-perm-gate-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("PermissionsPrefsStore wired into PolicyGate (INV-2791)", () => {
  it("enforces always_ask immediately in PolicyGate, preserves handsBack tools, and restores on important_only", () => {
    const home = makeHome();
    const prefs = new PermissionsPrefsStore(home);
    const gate = new PolicyGate({
      path: join(home, "policy.jsonl"),
      limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [], tierGate: "off" },
      approvalDefaultMode: principalId => prefs.get(principalId).defaultMode,
    });

    const req = (principalId?: string, tool = "bash", input: Record<string, unknown> = { command: "ls" }) => ({
      kind: "tool" as const,
      agentId: "a1",
      agentName: "Ada",
      principalId,
      tool,
      input,
    });

    // Default important_only allows ordinary sandbox command
    assert.equal(gate.check(req("u-alice")).allow, true);

    // Switching Alice to always_ask requires approval for her next tool action
    prefs.setMode("u-alice", "always_ask");
    const asked = gate.check(req("u-alice"));
    assert.equal(asked.allow, false);
    assert.ok(asked.approval, "always_ask must produce a pending approval");

    // Communication / hand-back tools still allowed so agent can talk to the person
    assert.equal(gate.check(req("u-alice", "AskUser", { question: "Proceed?" })).allow, true);
    assert.equal(gate.check(req("u-alice", "Tell", { text: "Hello" })).allow, true);

    // Other principals remain on important_only
    assert.equal(gate.check(req("u-bob")).allow, true);

    // Personal installation (no principalId -> default key)
    prefs.setMode(undefined, "always_ask");
    assert.equal(gate.check(req(undefined)).allow, false);
    prefs.setMode(undefined, "important_only");
    assert.equal(gate.check(req(undefined)).allow, true);

    // Switching Alice back to important_only restores normal behavior immediately
    prefs.setMode("u-alice", "important_only");
    assert.equal(gate.check(req("u-alice")).allow, true);
  });
});
