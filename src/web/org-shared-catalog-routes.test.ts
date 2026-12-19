import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  OrgSharedCatalogStore,
  checkPersistencePaths,
  isItemActiveForMember,
  sanitizeSharedSubmission,
} from "../host/org-shared-catalog.ts";
import { orgSharedCatalogRoute } from "./org-shared-catalog-routes.ts";

const tempDirs: string[] = [];
function makeHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "lumenbox-org-catalog-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

async function callRoute(
  store: OrgSharedCatalogStore,
  opts: {
    route: string;
    role: "admin" | "driver" | "viewer" | "none";
    principalId?: string;
    principalName?: string;
    personalBoxId?: string;
    body?: Record<string, unknown>;
  },
): Promise<{ status: number; body: Record<string, unknown>; acts: { act: string; subject: string; to?: string }[] }> {
  let status = 0;
  let resp: Record<string, unknown> = {};
  const acts: { act: string; subject: string; to?: string }[] = [];
  const handled = await orgSharedCatalogRoute(
    { store },
    {
      route: opts.route,
      role: opts.role,
      principalId: opts.principalId,
      principalName: opts.principalName,
      personalBoxId: opts.personalBoxId,
      body: async () => opts.body ?? {},
      send: (s, b) => { status = s; resp = (b ?? {}) as Record<string, unknown>; },
      refusedAdmin: () => {
        if (opts.role !== "admin") {
          status = 403;
          resp = { error: "admin only" };
          return true;
        }
        return false;
      },
      adminActRefused: a => {
        acts.push(a);
        return false;
      },
      log: () => {},
    },
  );
  assert.equal(handled, true);
  return { status, body: resp, acts };
}

describe("org-shared-catalog sanitization, persistence check, and dual-track routes (INV-2783)", () => {
  it("strips Authorization/Cookie headers, secret env vars, and inline tokens into placeholder slots", () => {
    const out = sanitizeSharedSubmission({
      kind: "mcp",
      name: "Linear MCP",
      endpointUrl: "https://mcp.linear.app/sse?api_key=sk-secret-inline-1234567890",
      headers: {
        Authorization: "Bearer super-secret-bearer-token-xyz",
        Cookie: "session=abc123456789",
        "X-Custom": "safe-header",
      },
      env: {
        LINEAR_API_KEY: "lin_api_topsecret_value",
        LOG_LEVEL: "info",
      },
      body: "Use token ghp_1234567890abcdefghij1234567890 for tests",
    });

    assert.ok(out.redactedCount >= 4);
    assert.equal(out.sanitized.headers?.Authorization, "{{SECRET:AUTHORIZATION}}");
    assert.equal(out.sanitized.headers?.Cookie, "{{SECRET:COOKIE}}");
    assert.equal(out.sanitized.headers?.["X-Custom"], "safe-header");
    assert.equal(out.sanitized.env?.LINEAR_API_KEY, "{{SECRET:LINEAR_API_KEY}}");
    assert.equal(out.sanitized.env?.LOG_LEVEL, "info");
    const serialized = JSON.stringify(out.sanitized);
    assert.equal(serialized.includes("super-secret-bearer-token-xyz"), false);
    assert.equal(serialized.includes("lin_api_topsecret_value"), false);
    assert.equal(serialized.includes("ghp_1234567890abcdefghij1234567890"), false);
    assert.equal(serialized.includes("sk-secret-inline-1234567890"), false);
    assert.ok(out.strippedSlots.includes("AUTHORIZATION"));
    assert.ok(out.strippedSlots.includes("LINEAR_API_KEY"));

    // Every form the review of INV-2811 found kept (fakes throughout): two of one kind in one submission, a password in a
    // URL or a connection string, a query key, a bearer token in any case, flags, GitLab and fine-grained GitHub tokens, a
    // JWT. None survives anywhere, and what is not a secret is left as it was.
    const fakes = ["FAKEaaaaaaaaaaaa", "FAKEbbbbbbbbbbbb", "FAKEghpAAAAAAAAAAAAAAAA", "FAKEghpBBBBBBBBBBBBBBBB", "FAKEhunter2pass", "FAKEqk1", "FAKEqt2",
      "FAKEccccccccccccc", "AKIAFAKEFAKEFAKE1234", "glpat-FAKEdddddddddddddddd", "github_pat_FAKEeeeeeeeeeeeeeeeeeeeee", "FAKEs3cretPw", "FAKEsigFAKEsigFAKEsig"];
    const many = sanitizeSharedSubmission({
      kind: "mcp", name: "Many", endpointUrl: "https://alice:FAKEhunter2pass@example.com/mcp?api_key=FAKEqk1&token=FAKEqt2&region=eu",
      headers: { "X-A": "Bearer FAKEaaaaaaaaaaaa", "X-B": "Bearer FAKEbbbbbbbbbbbb", "X-Up": "bearer FAKEccccccccccccc", "X-Plain": "json" },
      env: { A: "ghp_FAKEghpAAAAAAAAAAAAAAAA", B: "ghp_FAKEghpBBBBBBBBBBBBBBBB", CONN: "postgres://admin:FAKEs3cretPw@db.example.com/x", MODE: "fast" },
      command: "srv", args: ["--api-key", "AKIAFAKEFAKEFAKE1234", "--auth=glpat-FAKEdddddddddddddddd", "github_pat_FAKEeeeeeeeeeeeeeeeeeeeee", "--port", "8080"],
      body: "curl -H 'authorization: bearer FAKEccccccccccccc' and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJGQUtFIn0.FAKEsigFAKEsigFAKEsig then run tests",
    });
    const kept = JSON.stringify(many.sanitized);
    for (const fake of fakes) assert.equal(kept.includes(fake), false, `${fake} was kept`);
    assert.equal(many.sanitized.endpointUrl, "https://{{SECRET:PERSONAL_URL_CREDENTIAL}}@example.com/mcp?api_key={{SECRET:PERSONAL_API_KEY}}&token={{SECRET:PERSONAL_TOKEN}}&region=eu");
    assert.deepEqual([many.sanitized.headers["X-Plain"], many.sanitized.env.MODE], ["json", "fast"]);
    assert.deepEqual(many.sanitized.args!.slice(-2), ["--port", "8080"]);
    assert.match(many.sanitized.body!, /then run tests$/);
    assert.ok(!kept.includes("{{{{"), "a slot is never cleaned again");
  });

  it("blocks volatile /tmp paths (docs/122) and accepts $LUMENBOX_TOOLS paths", () => {
    const bad = checkPersistencePaths({
      command: "/tmp/my-tool",
      args: ["--cache", "/var/tmp/state"],
    });
    assert.equal(bad.ok, false);
    assert.ok(bad.issues.length >= 2);

    const good = checkPersistencePaths({
      command: "$LUMENBOX_TOOLS/bin/my-tool",
      args: ["--state", "$LUMENBOX_TOOLS/state/my-tool"],
    });
    assert.equal(good.ok, true);
    assert.deepEqual(good.issues, []);
  });

  it("enforces review workflow, allowDirectMemberShare (shared-only), and opt-in member isolation", async () => {
    const home = makeHome();
    const store = new OrgSharedCatalogStore(home);

    // 1. Member submits an MCP with secret header -> goes to pending_review, zero plaintext on disk
    const submitRes = await callRoute(store, {
      route: "POST /api/org-catalog/submit",
      role: "driver",
      principalId: "u-alice",
      principalName: "Alice",
      personalBoxId: "box-alice",
      body: {
        kind: "mcp",
        name: "Team Jira MCP",
        description: "Query Jira issues",
        endpointUrl: "https://jira.internal/mcp",
        headers: { Authorization: "Bearer alice-private-token-999" },
        track: "required", // member cannot force required
      },
    });
    assert.equal(submitRes.status, 200);
    const submittedItem = submitRes.body.item as { id: string; status: string; track: string };
    assert.equal(submittedItem.status, "pending_review");
    assert.equal(submittedItem.track, "shared");
    const rawDisk = readFileSync(join(home, "org-shared-catalog.json"), "utf8");
    assert.equal(rawDisk.includes("alice-private-token-999"), false);

    // 2. Volatile path submission is rejected with 400
    const badRes = await callRoute(store, {
      route: "POST /api/org-catalog/submit",
      role: "driver",
      principalId: "u-alice",
      body: { kind: "skill", name: "Bad Tool", command: "/tmp/ephemeral.sh" },
    });
    assert.equal(badRes.status, 400);

    // 3. Non-admin cannot review
    const deniedReview = await callRoute(store, {
      route: "POST /api/org-catalog/review",
      role: "driver",
      principalId: "u-alice",
      body: { id: submittedItem.id, action: "approve_shared" },
    });
    assert.equal(deniedReview.status, 403);

    // 4. Admin approves into Shared track (recorded in ledger)
    const reviewRes = await callRoute(store, {
      route: "POST /api/org-catalog/review",
      role: "admin",
      principalId: "u-admin",
      body: { id: submittedItem.id, action: "approve_shared" },
    });
    assert.equal(reviewRes.status, 200);
    assert.equal(reviewRes.acts[0]?.act, "org-catalog.review");

    // 5. Dual-track opt-in isolation: Bob does NOT get the shared item until he enables it
    const storedAfterApprove = store.byId(submittedItem.id)!;
    assert.equal(isItemActiveForMember(storedAfterApprove, "u-bob"), false);

    const toggleRes = await callRoute(store, {
      route: "POST /api/org-catalog/toggle",
      role: "driver",
      principalId: "u-bob",
      personalBoxId: "box-bob",
      body: { id: submittedItem.id, enabled: true },
    });
    assert.equal(toggleRes.status, 200);
    assert.equal((toggleRes.body.item as { enabledForMe: boolean }).enabledForMe, true);
    assert.equal(isItemActiveForMember(store.byId(submittedItem.id)!, "u-bob"), true);
    assert.equal(isItemActiveForMember(store.byId(submittedItem.id)!, "u-charlie"), false);

    // 6. Admin enables allowDirectMemberShare -> Charlie's next submission publishes directly to shared (never required)
    const polRes = await callRoute(store, {
      route: "POST /api/org-catalog/policy",
      role: "admin",
      principalId: "u-admin",
      body: { allowDirectMemberShare: true },
    });
    assert.equal(polRes.status, 200);
    assert.equal(polRes.acts[0]?.act, "org-catalog.policy");

    const directRes = await callRoute(store, {
      route: "POST /api/org-catalog/submit",
      role: "driver",
      principalId: "u-charlie",
      principalName: "Charlie",
      body: { kind: "skill", name: "Release Checklist", command: "$LUMENBOX_TOOLS/bin/check", track: "required" },
    });
    assert.equal(directRes.status, 200);
    const directItem = directRes.body.item as { id: string; status: string; track: string };
    assert.equal(directItem.status, "published");
    assert.equal(directItem.track, "shared");

    // 7. Admin promotes to required -> automatically active for all members
    const promoteRes = await callRoute(store, {
      route: "POST /api/org-catalog/review",
      role: "admin",
      principalId: "u-admin",
      body: { id: directItem.id, action: "approve_required" },
    });
    assert.equal(promoteRes.status, 200);
    assert.equal(isItemActiveForMember(store.byId(directItem.id)!, "u-bob"), true);
    assert.equal(isItemActiveForMember(store.byId(directItem.id)!, "u-anyone"), true);
  });
});
