import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { AgentRegistry } from "../agents/registry.ts";
import { AttachedBoxProvisioner } from "../box/provisioner.ts";
import { BOXD_PROTOCOL } from "../protocol/index.ts";
import { Webhooks, webhooksPath } from "../host/webhooks.ts";
import { routineModel } from "../host/routine-model.ts";
import { resolveProviderPreset } from "../host/provider.ts";
import { startWebServer } from "./server.ts";
import { sessionCookie, sessionKey } from "./session.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("new routines stay paused until explicitly turned on, then reach preflight (INV-1969); a hook's secret is an Admin's, its mode a driver's (INV-2352)", async () => {
  const home = tempDir("agentbox-automations-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  const files = new Map<string, string>(), denied = new Set<string>();
  const daemon = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const path = String(body.path ?? "");
    res.setHeader("content-type", "application/json");
    if (req.url === "/health") { res.end(JSON.stringify({ ok: true, protocol: BOXD_PROTOCOL })); return; }
    if (denied.has(path)) { res.statusCode = 500; res.end(JSON.stringify({ error: `EACCES: permission denied, open '${path}'` })); return; }
    if (req.url === "/fs/read") {
      const content = files.get(path);
      if (content === undefined) res.statusCode = 500;
      res.end(JSON.stringify(content === undefined ? { error: `ENOENT: no such file or directory, open '${path}'` } : { content }));
      return;
    }
    if (req.url === "/fs/write") files.set(path, body.content);
    if (req.url === "/fs/list") {
      const entries = [...files.keys()].flatMap(file => {
        if (dirname(file) === path) return [{ name: basename(file), type: "file" }];
        if (dirname(dirname(file)) === path) return [{ name: basename(dirname(file)), type: "directory" }];
        return [];
      });
      res.end(JSON.stringify({ entries }));
      return;
    }
    res.end(JSON.stringify({ stdout: "", stderr: "", exit_code: 0 }));
  });
  let stop: (() => void) | undefined;
  try {
    await new Promise<void>(resolve => daemon.listen(0, "127.0.0.1", resolve));
    const address = daemon.address();
    assert.ok(address && typeof address !== "string");
    const provisioner = new AttachedBoxProvisioner({ baseUrl: `http://127.0.0.1:${address.port}`, token: "test-daemon" });
    new AgentRegistry().create({ name: "Nova" });
    writeFileSync(join(home, "principals.json"), JSON.stringify({ principals: [
      { id: "p-bo", name: "Bo", role: "driver", identities: ["web:bo"] }, { id: "p-vi", name: "Vi", role: "viewer", identities: ["web:vi"] },
    ] }));
    let base = "";
    const start = async () => { stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "test-ui", boxProvisioner: provisioner, onReady: url => { base = url; } }); };
    await start();
    const headers = { authorization: "Bearer test-ui" };
    const post = (path: string, data: object) => fetch(base + path, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(data) });
    const routines = async () => {
      const response = await fetch(base + "/api/schedules", { headers });
      assert.equal(response.status, 200);
      return (await response.json()).schedules as { slug: string; kind: string; paused: boolean }[];
    };
    await routines(); // Warm the cache before writing; the next read must already reflect the write.
    for (const [triggerType, options] of [["schedule", { schedule: "0 9 * * *" }], ["webhook", {}], ["message", { match: "report" }]] as const) {
      const name = `${triggerType} report`;
      const response = await post("/api/automations", { name, body: "Summarize the report.", triggerType, timezone: "America/New_York", ...options });
      assert.equal(response.status, 200);
      const { slug } = await response.json();
      const entry = (await routines()).find(row => row.slug === slug);
      assert.equal(entry?.kind, triggerType);
      assert.equal(entry?.paused, true);
      const path = [...files.keys()].find(file => file.endsWith(`/${slug}/SKILL.md`))!;
      assert.match(files.get(path)!, /^paused: true$/m);
      if (triggerType === "schedule") {
        const state = await (await fetch(base + "/api/schedules", { headers })).json();
        const row = state.schedules.find((item: { slug: string }) => item.slug === slug);
        const choice = state.modelChoices[row.runnerId][0];
        const selection = { slug, runnerId: row.runnerId, boxId: row.boxId ?? state.defaultBox, model: choice.id };
        const original = files.get(path);
        assert.equal((await post("/api/schedules/model", { ...selection, boxId: "elsewhere" })).status, 404);
        assert.equal((await post("/api/schedules/model", { ...selection, model: "unknown" })).status, 409);
        assert.equal((await post("/api/schedules/model", selection)).status, 200);
        const profile = () => resolveProviderPreset(JSON.parse(choice.id)[0])!;
        assert.equal(routineModel(slug, row.runnerId, profile), choice.id);
        const driver = { cookie: sessionCookie("web:bo", sessionKey("test-ui")).split(";")[0]!, "content-type": "application/json" };
        const another = await fetch(base + "/api/schedules/model", { method: "POST", headers: driver, body: JSON.stringify({ ...selection, model: "" }) });
        assert.equal(another.status, 403);
        const reloaded = execFileSync(process.execPath, ["--experimental-transform-types", "--input-type=module", "-e", [
          'import { routineModel } from "./src/host/routine-model.ts";',
          'import { resolveProviderPreset } from "./src/host/provider.ts";',
          'process.stdout.write(routineModel(process.argv[1], process.argv[2], () => resolveProviderPreset(process.argv[3])));',
        ].join("\n"), slug, row.runnerId, JSON.parse(choice.id)[0]], { encoding: "utf8" });
        assert.equal(reloaded, choice.id);
        assert.equal(routineModel(slug + "@another", row.runnerId, profile), undefined);
        assert.equal(routineModel(slug, "another", profile), undefined);
        assert.throws(() => routineModel(slug, row.runnerId, () => resolveProviderPreset("custom")!), /no longer available/);
        assert.equal((await post("/api/schedules/model", { ...selection, model: "" })).status, 200);
        assert.equal(routineModel(slug, row.runnerId, profile), undefined);
        assert.equal(files.get(path), original);
      }
      if (triggerType === "schedule") assert.match(files.get(path)!, /^timezone: "America\/New_York"$/m);
      else assert.doesNotMatch(files.get(path)!, /^timezone:/m);

      const hook = triggerType === "webhook"
        ? (await (await fetch(base + "/api/hooks", { headers })).json()).hooks.find((row: { slug: string }) => row.slug === slug)
        : undefined;
      const fire = () => hook
        ? fetch(base + new URL(hook.url).pathname, { method: "POST", headers: { authorization: `Bearer ${hook.secret}` }, body: "Test event" })
        : post("/api/schedules/run", { slug });
      if (triggerType !== "message") {
        const refused = await fire();
        assert.equal(refused.status, hook ? 409 : 400);
        assert.match((await refused.json()).error, hook ? /paused.*Automations.*Turn on.*resend the webhook/ : /paused.*Automations.*Turn on.*Run now again/);
      }

      if (triggerType !== "message") {
        files.set(path, files.get(path)!.replace("paused: true", "paused: true\nsecrets: missing-routine-test-secret"));
      }
      if (hook) {
        // The address and secret are an Admin's: a driver is refused all three routes, and /api/schedules, which any session reads, never has the secret.
        const bo = { cookie: sessionCookie("web:bo", sessionKey("test-ui")).split(";")[0]! };
        assert.equal((await fetch(base + "/api/hooks", { headers: bo })).status, 403);
        for (const route of ["/api/hooks/rotate", "/api/hooks/revoke-previous"]) {
          const refused = await fetch(base + route, { method: "POST", headers: { ...bo, "content-type": "application/json" }, body: JSON.stringify({ slug }) });
          assert.equal(refused.status, 403, `${route} is an Admin's`);
        }
        assert.ok(!JSON.stringify(await (await fetch(base + "/api/schedules", { headers: bo })).json()).includes(hook.secret));
        const rotated = await (await post("/api/hooks/rotate", { slug })).json();
        const listed = async () => (await (await fetch(base + "/api/hooks", { headers })).json()).hooks.find((row: { slug: string }) => row.slug === slug);
        assert.ok((await listed()).previousUntil, "the old secret's day of grace is on the list the page reads");
        assert.equal((await post("/api/hooks/revoke-previous", { slug })).status, 200);
        assert.equal((await listed()).previousUntil, null);
        hook.secret = rotated.secret;

        // The mode is anyone's who may drive: a viewer is refused, a driver switches it, and it is the file's line.
        const vi = { cookie: sessionCookie("web:vi", sessionKey("test-ui")).split(";")[0]!, "content-type": "application/json" };
        const asViewer = await fetch(base + "/api/schedules/mode", { method: "POST", headers: vi, body: JSON.stringify({ slug, mode: "observe" }) });
        assert.equal(asViewer.status, 403);
        const asDriver = await fetch(base + "/api/schedules/mode", { method: "POST", headers: { ...bo, "content-type": "application/json" }, body: JSON.stringify({ slug, mode: "observe" }) });
        assert.equal(asDriver.status, 200);
        assert.match(files.get(path)!, /^mode: observe$/m);
        assert.equal((await post("/api/schedules/mode", { slug, mode: "auto" })).status, 200);
      }
      const resumed = await post("/api/schedules/resume", { slug });
      assert.equal(resumed.status, 200);
      assert.equal((await routines()).find(row => row.slug === slug)?.paused, false);
      if (triggerType !== "message") {
        const preflight = await fire();
        assert.equal(preflight.status, hook ? 409 : 400);
        assert.match((await preflight.json()).error, /missing before it could start: .*missing-routine-test-secret/);
      }
      if (hook) {
        // The address was handed to somebody outside: not being able to read the routine takes nothing from it (INV-3578).
        const before = await (await post("/api/hooks/rotate", { slug })).json();
        new Webhooks(webhooksPath(home)).ensure("box-that-is-away", "their-hook");
        const kept = () => new Webhooks(webhooksPath(home)).list().map(({ id, secret, previousSecret, previousUntil }) => ({ id, secret, previousSecret, previousUntil }));
        const records = kept(), hooks = async () => (await (await fetch(base + "/api/hooks", { headers })).json()).hooks as { slug: string; url: string }[];
        const restart = async () => { stop?.(); await start(); };
        const troubles = async () => (await (await fetch(base + "/api/exceptions", { headers })).json()).groups
          .flatMap((group: { entries: { kind: string; subject: string; reason: string; resolvedAt?: string }[] }) => group.entries)
          .filter((entry: { subject: string; resolvedAt?: string }) => entry.subject.startsWith("Skills not read") && !entry.resolvedAt) as { reason: string }[];
        for (const [what, unreadable] of [["its file", path], ["the whole folder", dirname(dirname(path))]] as const) {
          denied.add(unreadable);
          await restart(); // the skill list is cached for seconds: a restart reads it afresh
          assert.deepEqual(await hooks(), [], `${what} cannot be read, so this list is without the routine`);
          assert.deepEqual(kept(), records, `${what} cannot be read: every address stays`);
          // Said where a person looks, though the file is on no list, and by itself on the exception list (INV-3579).
          const page = await (await fetch(base + "/api/schedules", { headers })).json(), one = unreadable === path;
          assert.deepEqual(page.unread.map((row: { slug?: string; path: string; routine?: boolean }) => [row.slug, row.path, row.routine]), [one ? [slug, path, true] : [undefined, unreadable, undefined]]);
          assert.deepEqual((await (await fetch(base + "/api/skills/health", { headers })).json()).unread.map((row: { path: string }) => row.path), [unreadable]);
          assert.match((await troubles())[0]!.reason, new RegExp(`${one ? slug : unreadable}$`));
          const asked = await post("/api/schedules/run", { slug });
          assert.deepEqual([asked.status, (await asked.json()).code], [409, "routine-unreadable"]);
          const text = files.get(path);
          denied.add(path); // the folder's refusal reaches the file under it
          const again = await post("/api/automations", { name, body: "Something else.", triggerType });
          denied.delete(path);
          assert.equal(again.status, 500, "a file that cannot be read is not a name that is free");
          assert.deepEqual([files.get(path), kept()], [text, records], "neither the routine nor its address is touched");
          denied.delete(unreadable);
        }
        await restart();
        assert.equal(new URL((await hooks())[0]!.url).pathname, new URL(hook.url).pathname, "readable again: the same address");
        assert.deepEqual([(await (await fetch(base + "/api/schedules", { headers })).json()).unread, await troubles()], [[], []], "readable again: nothing left to say, and nobody had to clear it");
        for (const secret of [before.secret, hook.secret]) { // the new secret, and the one in its day of grace
          hook.secret = secret;
          assert.match((await (await fire()).json()).error, /missing-routine-test-secret/, "the old address reaches the routine");
        }
        files.delete(path);
        await restart();
        assert.deepEqual(await hooks(), []);
        const gone = await fire();
        assert.equal(gone.status, 409);
        assert.doesNotMatch((await gone.json()).error, /missing-routine-test-secret/, "a deleted routine's address starts nothing");
        // Made again under the same name, it is another routine: the old address and both its secrets end there and then.
        assert.equal((await post("/api/automations", { name, body: "Something else.", triggerType })).status, 200);
        for (const secret of [hook.secret, before.secret]) {
          hook.secret = secret;
          assert.equal((await fire()).status, 401, "whoever held the old address was not given this routine");
        }
        const [made] = await hooks();
        assert.equal(made?.slug, slug);
        assert.ok(!records.some(record => made!.url.endsWith(record.id)), "a new address");
        assert.deepEqual(kept().filter(row => row.id !== made!.url.split("/").pop()), records.filter(record => !hook.url.endsWith(record.id)), "nobody else's changed");
      }
    }
  } finally {
    stop?.();
    await new Promise<void>(resolve => daemon.close(() => resolve()));
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
