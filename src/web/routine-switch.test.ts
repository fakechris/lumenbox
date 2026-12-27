/**
 * Two boxes, each with a routine of the same slug (INV-2754): the page's Pause, Turn on and mode buttons and
 * `PATCH /api/v1/routines/{id}` write the file of the routine they were pressed on, in the box it lives in, and never the
 * other box's routine of that slug. A press that does not say which of two is refused rather than guessed. The scheduler
 * keeps them apart too (INV-2756): the host's pause, "Needs you"'s Turn on, Run now and the run list are each one box's.
 */

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { AgentRegistry } from "../agents/registry.ts";
import { Principals } from "../host/principals.ts";
import { AttachedBoxProvisioner } from "../box/provisioner.ts";
import { skillsDir } from "../host/box-paths.ts";
import { McpTokenStore } from "./mcp-tokens.ts";
import { BOXD_PROTOCOL } from "../protocol/index.ts";
import { SCOPE_NAMES } from "./client-api/schema.ts";
import { startWebServer } from "./server.ts";
import { sessionCookie, sessionKey } from "./session.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** A box daemon whose files are a map: enough for skills to be listed, read and written. */
async function fakeBox(): Promise<{ server: Server; url: string; files: Map<string, string> }> {
  const files = new Map<string, string>();
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) as Record<string, string> : {};
    const path = String(body.path ?? "");
    res.setHeader("content-type", "application/json");
    if (req.url === "/health") { res.end(JSON.stringify({ ok: true, protocol: BOXD_PROTOCOL })); return; }
    if (req.url === "/fs/read") { const content = files.get(path); if (content === undefined) res.statusCode = 404; res.end(JSON.stringify({ content })); return; }
    if (req.url === "/fs/write") files.set(path, body.content!);
    if (req.url === "/fs/list") {
      const entries = [...files.keys()].flatMap(file => dirname(file) === path ? [{ name: basename(file), type: "file" }]
        : dirname(dirname(file)) === path ? [{ name: basename(dirname(file)), type: "directory" }] : []);
      res.end(JSON.stringify({ entries }));
      return;
    }
    res.end(JSON.stringify({ stdout: "", stderr: "", exit_code: 0 }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, files };
}

test("a routine is paused, turned on and switched in the box it lives in, never in another box's routine of the same slug", async () => {
  const home = tempDir("agentbox-routine-switch-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  const own = await fakeBox(), other = await fakeBox();
  let stop: (() => void) | undefined;
  try {
    new Principals().save([
      { id: "ada", name: "Ada", role: "driver", identities: ["web:ada"] },
      { id: "ops", name: "Ops", role: "admin", identities: ["web:ops"] },
      { id: "bob", name: "Bob", role: "driver", identities: ["web:bob"] },
    ]);
    const registry = new AgentRegistry(join(home, "agents"));
    writeFileSync(join(home, "b.token"), "token-b");
    // Box B is Ada's; Bob may not enter it. Both boxes have a `daily-report`, and only B has `b-only`.
    const b = registry.attachBox({ id: "box-b", name: "B", kind: "attached", endpoint: { baseUrl: other.url, tokenFile: join(home, "b.token") },
      members: ["ada"], displayFloor: 10, workDir: "/home/box/work", createdAt: new Date().toISOString() });
    // The host paused both: A's line is from before lines named a box, so it is the own box's; B's names its box. B's
    // `b-only` ran once, by an agent since deleted: a run no agent's reach hides, so only B's box keeps it from Bob.
    writeFileSync(join(home, "schedules.jsonl"), [
      { slug: "daily-report", at: "2026-08-20T08:00:00.000Z", event: "held", by: "host", code: "consecutive_failures", reason: "A failed" },
      { slug: "daily-report", box: "box-b", at: "2026-08-20T08:00:00.000Z", event: "held", by: "host", code: "consecutive_failures", reason: "B failed" },
      { slug: "b-only", box: "box-b", at: "2026-08-20T07:00:00.000Z", event: "started", agent: "payroll-clerk" },
      { slug: "b-only", box: "box-b", at: "2026-08-20T07:01:00.000Z", event: "finished", agent: "payroll-clerk", result: "failed", reason: "salaries.xlsx locked" },
    ].map(line => JSON.stringify(line)).join("\n") + "\n");
    const routine = (name: string) => `---\nname: ${name}\ndescription: Use when the day is reported.\nschedule: 0 9 * * *\n---\n\nReport the day.\n`;
    const fileIn = (box: typeof b) => `${skillsDir(box)}/daily-report/SKILL.md`;
    own.files.set(fileIn(registry.defaultBox()), routine("Daily report A"));
    other.files.set(fileIn(b), routine("Daily report B"));
    other.files.set(`${skillsDir(b)}/b-only/SKILL.md`, routine("B only").replace("schedule:", "trigger: webhook\nprocess: Payroll review\nprocess_owners: Bob, Ops\nschedule:"));
    const tokens = new McpTokenStore(join(home, "mcp-tokens.json"));
    const mint = (principalId: string) => tokens.mintClient({ kind: "personal", principalId, label: "phone", scopes: SCOPE_NAMES, expiresAt: new Date(Date.now() + 3_600_000), by: "test" }).token;
    const phone = mint("ada"), bobToken = mint("bob");

    let base = "";
    stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "t0k", boxProvisioner: new AttachedBoxProvisioner({ baseUrl: own.url, token: "daemon" }), onLog: () => {}, onReady: url => { base = url; } });
    const as = (who: string) => ({ cookie: sessionCookie(`web:${who}`, sessionKey("t0k")).split(";")[0]!, "content-type": "application/json" });
    const press = async (path: string, body: object, who = "ada") => {
      const answer = await fetch(base + path, { method: "POST", headers: as(who), body: JSON.stringify(body) });
      return { status: answer.status, body: await answer.json() as { code?: string; error?: string } };
    };
    const a = () => own.files.get(fileIn(registry.defaultBox()))!, bFile = () => other.files.get(fileIn(b))!;
    const listed = (await (await fetch(base + "/api/schedules", { headers: as("ada") })).json()) as { schedules: { slug: string; boxId?: string }[] };
    assert.deepEqual(listed.schedules.filter(entry => entry.slug === "daily-report").map(entry => entry.boxId).sort(), [registry.box.id, "box-b"].sort(), "the page lists both, each with its box");
    for (const outsider of ["bob", "ops"]) {
      const list = await (await fetch(base + "/api/schedules", { headers: as(outsider) })).text();
      assert.doesNotMatch(list, /Payroll review|B only/);
      assert.equal((await press("/api/schedules/run", { slug: "b-only", boxId: "box-b" }, outsider)).status, 403);
      const runs = await fetch(base + "/api/schedules/runs?slug=b-only&boxId=box-b", { headers: as(outsider) });
      assert.equal(runs.status, 403);
      assert.doesNotMatch(await runs.text(), /salaries/);
    }
    assert.match(JSON.stringify(listed), /Payroll review/);
    assert.match((await press("/api/schedules/run", { slug: "b-only", boxId: "box-b" })).body.error ?? "", /No agent to run B only/);
    const holdIn = async (boxId: string) => ((await (await fetch(base + "/api/schedules", { headers: as("ada") })).json()) as { schedules: { slug: string; boxId?: string; hold?: { reason: string } }[] })
      .schedules.find(entry => entry.slug === "daily-report" && entry.boxId === boxId)?.hold?.reason;
    assert.deepEqual([await holdIn(registry.box.id), await holdIn("box-b")], ["A failed", "B failed"], "each the host's pause of its own routine");
    // "Needs you" lists both, and each Turn on carries its routine's box.
    const attention = (await (await fetch(base + "/api/attention", { headers: as("ada") })).json()) as { mine: { kind: string; place?: { boxId?: string } }[]; unread: { kind: string; place?: { boxId?: string } }[] };
    const paused = [...attention.mine, ...attention.unread].filter(item => item.kind === "routine-paused");
    assert.deepEqual(paused.map(item => item.place?.boxId).sort(), [registry.box.id, "box-b"].sort());
    // On a phone each is its own item, naming its own routine by its v1 id (INV-2758): the own box's keeps the id it always had.
    const inbox = (await (await fetch(`${base}/api/v1/inbox`, { headers: { authorization: `Bearer ${phone}` } })).json()) as { items: { id: string; kind: string; routineId?: string }[] };
    assert.deepEqual(inbox.items.filter(item => item.kind === "routine-paused").map(item => [item.id, item.routineId]).sort(),
      [["routine-paused:daily-report", "daily-report"], ["routine-paused:daily-report@box-b", "daily-report@box-b"]]);

    // The chat editor cannot reveal or replace another person's same-named routine.
    const editor = "/api/schedules/editor", ref = { slug: "daily-report", boxId: b.id };
    assert.equal((await press(editor, ref, "bob")).status, 404);
    assert.equal((await press(editor, { ...ref, edit: true, instruction: "overwrite" }, "bob")).status, 404);
    assert.equal(bFile(), routine("Daily report B"));
    assert.equal(a(), routine("Daily report A"));

    // Paused on B's row: B's file says so, A's does not.
    assert.equal((await press("/api/schedules/pause", { slug: "daily-report", boxId: "box-b" })).status, 200);
    assert.match(bFile(), /^paused: true$/m);
    assert.doesNotMatch(a(), /paused/, "the default box's routine of the same slug is untouched");
    // Its mode, on A's row: A's file only.
    assert.equal((await press("/api/schedules/mode", { slug: "daily-report", boxId: registry.box.id, mode: "observe" })).status, 200);
    assert.match(a(), /^mode: observe$/m);
    assert.doesNotMatch(bFile(), /^mode:/m);
    // Turned on again on B's row — as "Needs you"'s Turn on presses it: B's host pause is lifted, A's stays.
    assert.equal((await press("/api/schedules/resume", { slug: "daily-report", boxId: "box-b" })).status, 200);
    assert.doesNotMatch(bFile(), /paused/);
    assert.deepEqual([await holdIn(registry.box.id), await holdIn("box-b")], ["A failed", undefined]);
    // The run list of each is its own: A's pause is on A's, none on B's.
    const runsOf = async (boxId: string) => ((await (await fetch(`${base}/api/schedules/runs?slug=daily-report&boxId=${boxId}`, { headers: as("ada") })).json()) as { hold: { reason: string } | null }).hold?.reason;
    assert.deepEqual([await runsOf(registry.box.id), await runsOf("box-b")], ["A failed", undefined]);
    // Run now: which of the two is said, and only that one is tried — A is held; B has nobody to run it here.
    assert.equal((await press("/api/schedules/run", { slug: "daily-report" })).body.code, "routine-ambiguous");
    assert.match((await press("/api/schedules/run", { slug: "daily-report", boxId: registry.box.id })).body.error ?? "", /Daily report A is paused \(A failed\)/);
    assert.match((await press("/api/schedules/run", { slug: "daily-report", boxId: "box-b" })).body.error ?? "", /No agent to run Daily report B/);

    // Which of the two, unsaid: refused, nothing written.
    const unsaid = await press("/api/schedules/pause", { slug: "daily-report" });
    assert.deepEqual([unsaid.status, unsaid.body.code], [409, "routine-ambiguous"]);
    assert.doesNotMatch(a() + bFile(), /paused/);
    // One of its slug: found in its own box, as an older page that sends no box would have it.
    assert.equal((await press("/api/schedules/pause", { slug: "b-only" })).status, 200);
    assert.match(other.files.get(`${skillsDir(b)}/b-only/SKILL.md`)!, /^paused: true$/m);
    // Bob may not enter B: its routines are none he can press, and for him `daily-report` is A's alone.
    const refused = await press("/api/schedules/pause", { slug: "daily-report", boxId: "box-b" }, "bob");
    assert.deepEqual([refused.status, refused.body.code], [404, "routine-unknown"]);
    assert.equal((await press("/api/schedules/pause", { slug: "daily-report" }, "bob")).status, 200);
    assert.match(a(), /^paused: true$/m);
    assert.doesNotMatch(bFile(), /paused/);

    // /api/v1 (INV-2758): a routine's id is the scheduler's key, whoever asks: the slug in the installation's own box, as
    // through 1.24, and `slug@box` in another — B's `b-only` too, though no other routine has its slug.
    const bearer = (token: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });
    const listV1 = async (token = phone) => ((await (await fetch(`${base}/api/v1/routines`, { headers: bearer(token) })).json()) as { items: { id: string; boxId: string; name: string }[] }).items;
    assert.deepEqual((await listV1()).map(item => [item.name, item.id, item.boxId]),
      [["B only", "b-only@box-b", "box-b"], ["Daily report A", "daily-report", registry.box.id], ["Daily report B", "daily-report@box-b", "box-b"]]);
    const v1 = (id: string, enabled: boolean, token = phone) => fetch(`${base}/api/v1/routines/${encodeURIComponent(id)}`, { method: "PATCH", headers: bearer(token), body: JSON.stringify({ enabled }) });
    const resumed = await v1("b-only@box-b", true);
    assert.equal(resumed.status, 200, await resumed.clone().text());
    assert.equal((await resumed.json() as { id: string }).id, "b-only@box-b");
    assert.doesNotMatch(other.files.get(`${skillsDir(b)}/b-only/SKILL.md`)!, /paused/);
    assert.equal((await v1("b-only", false)).status, 404, "a bare slug names the own box's routine alone");
    assert.doesNotMatch(other.files.get(`${skillsDir(b)}/b-only/SKILL.md`)!, /paused/);
    // A's was paused by Bob above. The bare slug is A's; B's is its own id; each press reaches one file.
    const pausedB = await v1("daily-report@box-b", false);
    assert.deepEqual([pausedB.status, (await pausedB.json() as { id: string }).id], [200, "daily-report@box-b"]);
    assert.match(bFile(), /^paused: true$/m);
    const resumedA = await v1("daily-report", true);
    assert.deepEqual([resumedA.status, (await resumedA.json() as { id: string }).id], [200, "daily-report"]);
    assert.doesNotMatch(a(), /paused/);
    assert.match(bFile(), /^paused: true$/m, "turning A's on leaves B's paused");
    const ownAlias = `daily-report@${registry.box.id}`;
    const aliased = await v1(ownAlias, false);
    assert.deepEqual([aliased.status, (await aliased.json() as { id: string }).id], [200, "daily-report"], "`slug@ownBox` names the own box's routine, listed by its slug");
    assert.match(a(), /^paused: true$/m);
    // And their runs, each its own box's: Turn on cleared A's host pause, B's was cleared above.
    const v1Runs = (id: string, token = phone) => fetch(`${base}/api/v1/routines/${encodeURIComponent(id)}/runs`, { headers: bearer(token) });
    const runsV1 = async (id: string) => (await (await v1Runs(id)).json()) as { routineId: string; routineName: string; hold?: { reason: string } };
    assert.deepEqual([await runsV1("daily-report"), await runsV1(ownAlias), await runsV1("daily-report@box-b")].map(page => [page.routineId, page.routineName, page.hold?.reason]),
      [["daily-report", "Daily report A", undefined], ["daily-report", "Daily report A", undefined], ["daily-report@box-b", "Daily report B", undefined]]);
    // A bare slug is the own box's routine alone, though only B has one of it and has runs (INV-2787).
    assert.equal((await v1Runs("b-only")).status, 404);
    const bOnly = await v1Runs("b-only@box-b");
    assert.equal(bOnly.status, 200);
    assert.deepEqual(((await bOnly.json()) as { items: { outcome: string; reason?: string }[] }).items.map(run => [run.outcome, run.reason]), [["failed", "salaries.xlsx locked"]]);
    // Bob sees A's alone, by the same id; B's — by any id — is none of his.
    assert.deepEqual((await listV1(bobToken)).map(item => item.id), ["daily-report"]);
    assert.equal((await v1Runs("daily-report", bobToken)).status, 200);
    assert.equal((await v1Runs("daily-report@box-b", bobToken)).status, 404);
    assert.equal((await v1("daily-report@box-b", false, bobToken)).status, 404);
    assert.equal((await v1Runs("b-only@box-b", bobToken)).status, 404);
    assert.equal((await v1Runs("b-only", bobToken)).status, 404, "nor by its bare slug, though its run names no agent he may not read");
    // The page's run list the same: B's runs are Ada's to read. Bob naming B is refused at the door; unsaid, B's routine is
    // none of his, and he is answered as for a slug no box has — nothing tells him it exists.
    const pageRuns = async (query: string, who: string) => { const answer = await fetch(`${base}/api/schedules/runs?${query}`, { headers: as(who) }); return { status: answer.status, body: await answer.json() as { runs?: unknown[]; code?: string } }; };
    assert.deepEqual([(await pageRuns("slug=b-only", "ada")).body.runs?.length, (await pageRuns("slug=b-only&boxId=box-b", "ada")).body.runs?.length], [1, 1]);
    assert.equal((await pageRuns("slug=b-only&boxId=box-b", "bob")).status, 403);
    const hidden = await pageRuns("slug=b-only", "bob"), absent = await pageRuns("slug=no-such-routine", "bob");
    assert.deepEqual([hidden.status, { ...hidden.body, slug: "" }], [absent.status, { ...absent.body, slug: "" }]);
    assert.deepEqual([hidden.status, hidden.body.runs], [200, []]);
  } finally {
    stop?.();
    own.server.close(); other.server.close();
    if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
  }
});

test("a personal web token can review as the sole admin, but it cannot name an organisation owner", async () => {
  const home = tempDir("routine-review-personal-"), previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  const own = await fakeBox();
  let stop: (() => void) | undefined;
  try {
    const admin = { id: "local:owner", name: "Owner", role: "admin", identities: [] };
    const roster = join(home, "principals.json");
    writeFileSync(roster, JSON.stringify({ principals: [admin], installation: { mode: "single-machine", ownerId: admin.id } }));
    const registry = new AgentRegistry(join(home, "agents"));
    registry.create({ name: "Mia" });
    own.files.set(skillsDir(registry.defaultBox()) + "/review-me/SKILL.md",
      "---\nname: Inventory\ndescription: Stock check\nagent: Mia\nprocess: Inventory\nschedule: 0 9 * * *\n---\nCheck stock.\n");
    let base = "";
    stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "local", boxProvisioner: new AttachedBoxProvisioner({ baseUrl: own.url, token: "daemon" }), onLog: () => {}, onReady: url => { base = url; } });
    const inspect = () => fetch(base + "/api/schedules/review", { method: "POST",
      headers: { authorization: "Bearer local", "content-type": "application/json" },
      body: JSON.stringify({ slug: "review-me", boxId: registry.box.id, action: "inspect" }) });
    const response = await inspect();
    assert.equal(response.status, 200, await response.text());
    writeFileSync(roster, JSON.stringify({ principals: [admin], installation: { mode: "organisation" } }));
    assert.equal((await inspect()).status, 403);
  } finally {
    stop?.();
    own.server.close();
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
  }
});
