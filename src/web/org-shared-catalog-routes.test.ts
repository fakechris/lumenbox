import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  OrgSharedCatalogStore,
  checkPersistencePaths,
  isItemActiveForMember,
  sanitizeSharedSubmission,
} from "../host/org-shared-catalog.ts";
import { CustomConnectorStore } from "../host/custom-connectors.ts";
import { appConnectorRoute } from "./app-connector-routes.ts";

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
  // Through the route the server calls, as a member signed in on the web: the login id is not the roster id (INV-2819).
  const handled = await appConnectorRoute(
    { store: new CustomConnectorStore(makeHome()), vault: {}, oauthProviders: () => [], oauthConnected: () => [], mcpStatuses: () => [], orgCatalog: store },
    {
      route: opts.route,
      locale: "en",
      role: opts.role,
      isOrganisation: true,
      visibleBoxIds: [],
      ...(opts.principalId !== undefined ? { personId: opts.principalId, identity: `web:${opts.principalId}@example.test` } : {}),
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
    assert.equal(many.sanitized.endpointUrl, "https://{{SECRET:PERSONAL_URL_USER}}:{{SECRET:PERSONAL_URL_PASSWORD}}@example.com/mcp?api_key={{SECRET:PERSONAL_API_KEY}}&token={{SECRET:PERSONAL_TOKEN}}&region=eu");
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

    // 7. Promoting to required is refused (INV-2811): nothing installed it for anyone. An item left over as required
    //    from before is on only for a member who turned it on.
    const promoteRes = await callRoute(store, {
      route: "POST /api/org-catalog/review",
      role: "admin",
      principalId: "u-admin",
      body: { id: directItem.id, action: "approve_required" },
    });
    assert.equal(promoteRes.status, 400);
    assert.equal(store.byId(directItem.id)!.track, "shared");
    assert.equal(isItemActiveForMember({ ...store.byId(directItem.id)!, track: "required" }, "u-anyone"), false);
  });
});

// INV-2811: a catalog written before this cleaning, as main's own store wrote it (a9c0ccf1; fakes throughout), is cleaned
// as it is loaded and written back clean, so what members and the admin read of an older item carries no credential.
// Cleaning it again changes nothing.
describe("an older catalog on upgrade", () => {
  it("is cleaned as it is loaded, written back clean, and left alone the next time", async () => {
    const dir = mkdtempSync(join(tmpdir(), "shcat-upgrade-"));
    try {
      const file = join(dir, "org-shared-catalog.json");
      writeFileSync(file, JSON.stringify(OLD_CATALOG));
      const store = new OrgSharedCatalogStore(dir);
      const onDisk = readFileSync(file, "utf8");
      for (const fake of ["FAKEoldPw", "FAKEoldKey", "FAKEoldBBBBBBBB", "FAKEoldDb", "FAKEoldCCCCCCCC", "FAKEoldDDDDDDDDDDDDDDDD"]) {
        assert.equal(onDisk.includes(fake), false, `${fake} left on disk`);
        assert.equal(JSON.stringify(store.listAll()).includes(fake), false, `${fake} still read`);
      }
      const linear = store.byId("item-linear")!;
      assert.equal(linear.headers["X-A"], "{{SECRET:X_A}}", "a slot already there stays as it was");
      assert.ok(linear.secretSlots.includes("X_A") && linear.secretSlots.length > 1);
      const member = await callRoute(store, { route: "GET /api/org-catalog", role: "driver", principalId: "u-bob" });
      assert.equal(JSON.stringify(member.body).includes("FAKEold"), false);
      const again = new OrgSharedCatalogStore(dir);
      assert.equal(readFileSync(file, "utf8"), onDisk, "a clean catalog is not rewritten");
      assert.deepEqual(again.listAll(), store.listAll());
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// A catalog that cannot be read is not taken for an empty one the next save writes over, and an item that cannot be
// cleaned is kept as stored, with nothing written back, so no record is lost to either.
describe("a catalog that cannot be cleaned or read", () => {
  it("keeps every stored record", async () => {
    const dir = mkdtempSync(join(tmpdir(), "shcat-broken-"));
    try {
      const file = join(dir, "org-shared-catalog.json");
      const broken = { ...OLD_CATALOG, items: [...OLD_CATALOG.items, { ...OLD_CATALOG.items[0], id: "item-odd", endpointUrl: 12345 }] };
      writeFileSync(file, JSON.stringify(broken));
      const store = new OrgSharedCatalogStore(dir);
      assert.equal(readFileSync(file, "utf8"), JSON.stringify(broken), "nothing was written back over the stored records");
      assert.equal(store.listAll().length, 3, "the item that could not be cleaned is still there");
      // Kept, and shown to nobody as it is: members do not get it, the admin is told it is there and why, and it is not offered.
      const member = await callRoute(store, { route: "GET /api/org-catalog", role: "driver", principalId: "u-bob" });
      assert.equal(JSON.stringify(member.body).includes("item-odd"), false);
      assert.equal("needsAttention" in member.body, false);
      const adminView = await callRoute(store, { route: "GET /api/org-catalog", role: "admin", principalId: "u-admin" });
      assert.equal((adminView.body.items as { id: string }[]).some(item => item.id === "item-odd"), false);
      assert.deepEqual((adminView.body.needsAttention as { id: string }[]).map(item => item.id), ["item-odd"]);
      assert.equal(JSON.stringify(adminView.body.needsAttention).includes("12345"), false, "named and explained, not shown");
      assert.equal((await callRoute(store, { route: "POST /api/org-catalog/toggle", role: "driver", principalId: "u-bob", body: { id: "item-odd" } })).status, 404);
      assert.equal((await callRoute(store, { route: "POST /api/org-catalog/review", role: "admin", principalId: "u-admin", body: { id: "item-odd", action: "approve_shared" } })).status, 409);
      const rejected = await callRoute(store, { route: "POST /api/org-catalog/review", role: "admin", principalId: "u-admin", body: { id: "item-odd", action: "reject" } });
      assert.deepEqual([rejected.status, rejected.body.id, "item" in rejected.body], [200, "item-odd", false], "rejecting it answers by id, without its contents");
      assert.equal(JSON.stringify(rejected.body).includes("12345"), false);

      writeFileSync(file, "{ not json");
      const unreadable = new OrgSharedCatalogStore(dir);
      assert.deepEqual(unreadable.listAll(), []);
      unreadable.submit({ kind: "skill", name: "New" }, { principalId: "u-alice", name: "Alice", admin: true });
      assert.ok(readdirSync(dir).some(name => name !== "org-shared-catalog.json" && name.startsWith("org-shared-catalog.json")), "the unreadable file was set aside, not overwritten");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

const OLD_CATALOG = {"allowDirectMemberShare": false, "items": [{"id": "item-linear", "kind": "mcp", "track": "shared", "status": "published", "name": "Old Linear", "description": "", "version": "1.0.0", "authorId": "u-alice", "authorName": "Alice", "endpointUrl": "https://alice:FAKEoldPw@mcp.example.com/sse?api_key=FAKEoldKey", "headers": {"X-A": "{{SECRET:X_A}}", "X-B": "Bearer FAKEoldBBBBBBBB"}, "env": {"CONN": "postgres://admin:FAKEoldDb@db/x"}, "secretSlots": ["X_A"], "hasSetupScript": false, "enabledBy": {}, "createdAt": "2026-12-10T00:00:00.000Z", "updatedAt": "2026-12-10T00:00:00.000Z"}, {"id": "item-skill", "kind": "skill", "track": "shared", "status": "published", "name": "Old Skill", "description": "", "version": "1.0.0", "authorId": "u-alice", "authorName": "Alice", "headers": {}, "env": {}, "body": "curl -H 'authorization: bearer FAKEoldCCCCCCCC' then glpat-FAKEoldDDDDDDDDDDDDDDDD", "secretSlots": [], "hasSetupScript": false, "enabledBy": {}, "createdAt": "2026-12-10T00:00:00.000Z", "updatedAt": "2026-12-10T00:00:00.000Z"}]};
