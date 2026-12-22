import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { startWebServer } from "./server.ts";
import { APP_PAGE } from "./page-locale.ts";
import { NEXT_BOXES_JS } from "./next-boxes-ui.ts";
import { drawFirstScreen, texts } from "./testing/first-screen-page.ts";
import { UsageLog } from "../host/usage.ts";
import { Principals } from "../host/principals.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { BOX_VOLUMES, KubernetesBoxDriver } from "../box/kubernetes-box.ts";
import { KubeBoxes } from "../control/kube-box.ts";
import { staticDecision } from "../control/policy.ts";
import { fakeKubeApi } from "../control/testing/fake-kube.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

// These requests carry identity the way the hosted gateway sends it, so this file runs as a box behind one (INV-1543).
process.env.AGENTBOX_TRUST_GATEWAY_IDENTITY = "1";

test("INV-2040/2041/2049: Kubernetes uses cluster status, never the shared Docker provisioner", async (t) => {
  const home = tempDir("kube-personal-http-");
  t.mock.method(console, "error", () => {});
  const env = { AGENTBOX_HOME: home, AGENTBOX_BOX_BACKEND: "kubernetes", AGENTBOX_K8S_NAMESPACE: "org-test" };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  let stop: (() => void) | undefined;
  t.after(() => {
    stop?.();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });
  new Principals().save([
    { id: "alice", name: "Alice", role: "driver", identities: ["web:alice"] },
    { id: "bob", name: "Bob", role: "driver", identities: ["web:bob"] },
    { id: "operator", name: "Operator", role: "admin", identities: ["web:operator"] },
  ]);
  const logs: string[] = [];
  let base = "", sharedDials = 0;
  const dial = async () => { sharedDials++; throw new Error("unexpected Docker lookup"); };
  stop = await startWebServer({
    port: 0, host: "127.0.0.1", token: "personal-test",
    onReady: url => { base = url; }, onLog: line => logs.push(line),
    boxProvisioner: { kind: "docker", boxName: "agentbox-box", label: "Docker", connect: dial, endpoint: dial },
    personalBoxDriver: {
      start: async () => "http://127.0.0.1:1", remove: async () => {}, podStatus: async () => "Running",
    },
  });
  async function request(path: string, identity: string, body?: unknown, role = "member") {
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: "Bearer personal-test", "x-agentbox-user": identity, "x-agentbox-role": role, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }
  for (const member of ["web:alice", "web:bob"]) {
    const start = await request("/api/box/up", member, {});
    assert.equal(start.status, 403);
    assert.equal(start.data.code, "role-needed");
    const state = await request("/api/state", member);
    assert.equal(state.data.box.starting, false);
    assert.equal(state.data.box.backend, "kubernetes");
    assert.equal(state.data.box.docker, undefined);
  }
  const adminStart = await request("/api/box/up", "web:operator", {}, "owner");
  assert.equal(adminStart.status, 409);
  assert.equal(adminStart.data.code, "shared-box-kubernetes");
  const personal = await request("/api/personal-boxes/create", "web:alice", { requestId: "first" });
  assert.equal(personal.status, 200);
  assert.equal(personal.data.boxes[0].podStatus, "Running");
  assert.equal(personal.data.boxes[0].status, "unreachable", "pod phase and server reachability are different");
  const computers = await request("/api/boxes?lang=en", "web:alice");
  assert.equal(computers.data.namespace, "org-test");
  const box = computers.data.boxes.find((box: { id: string }) => box.id === personal.data.boxId);
  assert.equal(box.kind, "kubernetes");
  assert.equal(box.connected, false);
  assert.ok(box.detail);
  assert.equal(personal.data.boxes[0].connectionError, box.detail);
  const recovery = await request("/api/personal-boxes/admin", "web:operator", { id: box.id, action: "recover" }, "owner");
  assert.equal(recovery.status, 409, "admin connection retry must not report success while the computer remains unreachable");
  assert.equal(recovery.data.error, box.detail);
  const state = await request("/api/state", "web:alice");
  // The installation's own box never runs on Kubernetes, so it is shown nowhere (INV-2310, docs/112 §3 rule 1).
  for (const [data, own] of [[state.data, state.data.box.own], [computers.data, computers.data.own]]) {
    assert.ok(!data.boxes.some((row: { id: string }) => row.id === own), "the box that cannot run is not listed");
  }

  const page = APP_PAGE("en"), bar = { innerHTML: "" };
  const external = { id: "external", kind: "attached", name: "Remote VM", displayFloor: 1, agents: 0 };
  const classic = page.slice(page.indexOf("function renderBoxBar()"), page.indexOf('$("boxbar").onclick'));
  runInNewContext(classic + "renderBoxBar();", {
    boxesSeen: [...computers.data.boxes, external], currentBox: personal.data.boxId, $: () => bar, esc: String,
  });
  assert.match(bar.innerHTML, /title="kubernetes"[^>]*>.*<span class="kind">kubernetes<\/span>/);
  assert.doesNotMatch(bar.innerHTML, /docker|the box on this machine/i);
  const footer = { textContent: "" };
  const footerSource = page.slice(page.indexOf("function renderClusterBoxStatus()"), page.indexOf("function refresh()"));
  runInNewContext(`${footerSource}; renderClusterBoxStatus();`, {
    $: () => footer, boxesSeen: computers.data.boxes, boxState: state.data.box, currentBox: personal.data.boxId, t: String, personalBoxError: () => "unreachable",
  });
  assert.equal(footer.textContent, "unreachable", "the footer speaks of the person's own box, never of the one that cannot run");

  const settings = { innerHTML: "" };
  const listStart = page.indexOf("function renderBoxes()");
  const listScript = page.slice(listStart, page.indexOf('\ndocument.addEventListener("click"', listStart));
  await runInNewContext(listScript + "renderBoxes();", {
    $: () => settings, esc: String, t: String, myRole: "admin", renderDesktopResources: () => "",
    fetch: async (path: string) => {
      assert.equal(path, "/api/boxes?lang=en");
      return { json: async () => ({ ...computers.data, boxes: [...computers.data.boxes, external] }) };
    },
  });
  assert.match(settings.innerHTML, /data-detach-box="Remote VM">/, "the first visible attached box can be detached");

  const subtitles: string[] = [];
  const buttons: string[] = [];
  const node = { appendChild() {}, dataset: {}, replaceChildren() {} };
  runInNewContext(NEXT_BOXES_JS + "\nObject.assign(boxes, input); renderBoxes(view);", {
    input: { list: computers.data.boxes, own: computers.data.own, state: state.data.box },
    view: node, initial: String, t: String, canOperateInstallation: () => false, canDriveAgents: () => true, chat: { box: computers.data.own },
    $: () => node, el: (tag: string, style: string, value: string) => {
      if (style === "why") subtitles.push(value);
      if (tag === "button") buttons.push(value);
      return { ...node, dataset: {}, value, addEventListener() {} };
    },
  });
  assert.match(subtitles[computers.data.boxes.findIndex((row: { id: string }) => row.id === personal.data.boxId)] ?? "", /^ui\.next\.boxset\.kind\.kubernetes · /);
  assert.ok(subtitles.every(value => !/docker|Kubernetes backend/i.test(value)));
  assert.ok(!buttons.includes("ui.next.box.start"));
  const otherComputers = await request("/api/boxes", "web:bob");
  assert.ok(!otherComputers.data.boxes.some((row: { id: string }) => row.id === personal.data.boxId));
  // The sidebar: their own sandbox, not answering, says so under its heading with the one button that tries again (INV-2311).
  const first = drawFirstScreen({ state: state.data, computers: computers.data, setup: (await request("/api/setup", "web:alice")).data, me: { role: "driver", identity: "web:alice" } });
  const own = first.side.findIndex(row => row.cls === "sandbox-line" && texts(row)[0] === "ui.first.yours ·");
  assert.ok(own >= 0, "their own sandbox is their heading");
  assert.deepEqual(texts(first.side[own]), ["ui.first.yours ·", "ui.first.state.failed", "ui.first.tryAgain"], "its one button on the heading line");
  assert.deepEqual(texts(first.side[own + 1]), ["ui.first.why.noAnswer"]);
  first.side[own]!.kids[1]!.press!();
  assert.deepEqual(first.pressed, [{ retry: personal.data.boxId }]);
  assert.ok(!first.why.some(line => /podUnreachable|Kubernetes|pod/.test(line)), "a driver reads no internal word in the sidebar");
  const retried = await request("/api/personal-boxes/retry", "web:alice", { id: personal.data.boxId });
  assert.equal(retried.status, 200, "the driver can retry the unreachable personal box without opening admin settings");
  assert.equal(retried.data.boxId, personal.data.boxId);

  const shelf = await request("/api/templates/shelf", "web:alice");
  const shelfPage = page.slice(page.indexOf("function openShelf("), page.indexOf('$("shelfopen").onclick'));
  const select = { innerHTML: "" };
  const panel = { innerHTML: "", style: {}, textContent: "" };
  runInNewContext(shelfPage + "openShelf(currentBox);", {
    currentBox: personal.data.boxId, esc: String, $: (id: string) => id === "shelfbox" ? select : panel,
    loadPersonalBoxes() {}, shelfCard: () => "", document: { getElementById: () => null },
    fetch: async (path: string) => {
      assert.equal(path, "/api/templates/shelf");
      return { json: async () => shelf.data };
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(!shelf.data.boxes.some((row: { id: string }) => row.id === state.data.box.own), "the box picker offers no box that cannot run (INV-2310)");
  assert.match(select.innerHTML, / selected>[^<]+<\/option>/, "the person's own box is the one chosen");
  assert.doesNotMatch(select.innerHTML, /docker/i);
  assert.equal(sharedDials, 0);
  assert.ok(!logs.some(line => /Docker lookup|docker inspect|box update:/.test(line)));
});

test("member provisioning uses canonical owner, rejects injected host options, enforces quota and hides other members' boxes", async () => {
  const home = tempDir("personal-http-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  let stop: (() => void) | undefined;
  let starts = 0;
  try {
    new Principals().save([
      { id: "alice", name: "Alice", role: "driver", identities: ["web:alice", "web:alice-alt"] },
      { id: "bob", name: "Bob", role: "driver", identities: ["web:bob"] },
    ]);
    let base = "";
    stop = await startWebServer({
      port: 0,
      host: "127.0.0.1",
      token: "personal-test",
      useBox: false,
      onLog: () => {},
      onReady: (url) => {
        base = url;
      },
      personalBoxDriver: {
        start: async () => {
          starts++;
          return "http://127.0.0.1:1";
        },
        remove: async () => {},
      },
    });
    const request = async (path: string, body?: unknown, identity: string | undefined = "web:alice") => {
      const response = await fetch(base + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: "Bearer personal-test",
          "content-type": "application/json",
          ...(identity ? { "x-agentbox-user": identity, "x-agentbox-role": "member" } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return {
        status: response.status,
        data: (await response.json()) as {
          boxes: Array<{ id: string; name: string; status: string }>;
          error?: string;
        },
      };
    };
    // Installation credentials administer quotas but cannot impersonate a personal owner.
    const admin = await fetch(base + "/api/quotas", {
      method: "POST",
      headers: { authorization: "Bearer personal-test", "content-type": "application/json" },
      body: JSON.stringify({ personalBoxQuota: 1 }),
    });
    assert.equal(admin.status, 200);
    assert.equal(
      (await request("/api/personal-boxes/create", { requestId: "first", owner: "bob" })).status,
      400,
    );
    assert.equal(
      (await request("/api/personal-boxes/create", { requestId: "first", withHost: true })).status,
      400,
    );
    assert.equal(
      (await request("/api/personal-boxes/create", { requestId: "first" }, "unknown")).status,
      403,
    );
    const created = await request("/api/personal-boxes/create", { requestId: "first" });
    assert.equal(created.status, 200);
    assert.equal(created.data.boxes[0]!.status, "ready");
    const box = created.data.boxes[0]!;
    assert.deepEqual(Object.keys(box).sort(), ["dataRetained", "id", "name", "status"]);
    assert.equal(
      (await request("/api/personal-boxes/create", { requestId: "first" }, "web:alice-alt")).data.boxes[0]!
        .id,
      box.id,
    );
    assert.equal(starts, 1);
    assert.equal((await request("/api/personal-boxes/create", { requestId: "second" })).status, 409);
    assert.deepEqual((await request("/api/personal-boxes", undefined, "web:bob")).data.boxes, []);
    assert.equal((await request("/api/personal-boxes/retry", { id: box.id }, "web:bob")).status, 409);
    assert.equal(
      (await request("/api/personal-boxes/remove", { id: box.id, deleteData: true }, "web:bob")).status,
      404, // not his: refused at the ownership check every removal now passes (INV-2099)
    );
    assert.equal(
      (await request("/api/boxes/update", { name: box.name, baseUrl: "http://example.invalid" })).status,
      409,
    );
    assert.equal((await request("/api/boxes/detach", { name: box.name })).status, 409);
    const bobState = await request("/api/state", undefined, "web:bob");
    assert.equal(bobState.status, 200);
    assert.ok(!JSON.stringify(bobState.data).includes(box.id));
    assert.equal((await request("/api/channels", undefined, "web:bob")).status, 403, "channel administration cannot expose another member or invitation credentials");
    assert.ok(
      !(await request("/api/templates/shelf", undefined, "web:bob")).data.boxes.some(
        (b: { id: string }) => b.id === box.id,
      ),
    );
    const desktop = await fetch(base + `/desktop/b/${box.id}/1/vnc.html`, {
      headers: {
        authorization: "Bearer personal-test",
        "x-agentbox-user": "web:bob",
        "x-agentbox-role": "member",
      },
    });
    assert.equal(desktop.status, 403);
    assert.equal((await request("/api/agents", { name: "Intruder", boxId: box.id }, "web:bob")).status, 403);
    const diskRegistry = new AgentRegistry(join(home, "agents"));
    const secretAgent = diskRegistry.create({ name: "Private Alice", boxId: box.id });
    assert.equal(
      (await request(`/api/transcript?agent=${secretAgent.id}`, undefined, "web:bob")).status,
      403,
    );
    assert.equal(
      (await request(`/api/transcript?agent=${secretAgent.id}&conversation=main&context=1`, undefined, "web:bob")).status,
      403,
    );
    assert.equal((await request(`/api/progress?agent=${secretAgent.id}`, undefined, "web:bob")).status, 403);
    assert.ok(
      !JSON.stringify((await request("/api/state", undefined, "web:bob")).data).includes(secretAgent.id),
    );
    const entry = new AgentRegistry(join(home, "agents")).boxById(box.id);
    assert.deepEqual(entry?.members, ["alice"]);
    assert.equal((await request("/api/reactions", { agent: secretAgent.id, index: 0, emoji: null }, "web:bob")).status, 403);
    const sharedAgent = diskRegistry.create({ name: "Shared stream fixture", boxId: diskRegistry.box.id });
    const streamAbort = new AbortController();
    const stream = await fetch(base + "/api/events", { headers: { authorization: "Bearer personal-test", "x-agentbox-user": "web:alice", "x-agentbox-role": "member" }, signal: streamAbort.signal });
    const reader = stream.body!.getReader();
    try {
      await reader.read(); // Initial connected comment.
      const react = () => fetch(base + "/api/reactions", { method: "POST", headers: { authorization: "Bearer personal-test", "content-type": "application/json" }, body: JSON.stringify({ agent: sharedAgent.id, index: 0, emoji: null }) });
      assert.equal((await react()).status, 200);
      assert.match(new TextDecoder().decode((await reader.read()).value), /reaction/);
      new Principals().save([]);
      assert.equal((await react()).status, 200);
      const received = reader.read().then(() => "event", () => "closed");
      assert.equal(await Promise.race([received, new Promise<string>(resolve => setTimeout(() => resolve("silent"), 250))]), "silent", "an already-open SSE stream stops receiving shared-box events after principal removal");
    } finally { streamAbort.abort(); await reader.cancel().catch(() => {}); }
    diskRegistry.remove(sharedAgent.id, { archive: false });
    new Principals().save([
      { id: "alice", name: "Alice", role: "driver", identities: ["web:alice", "web:alice-alt"] },
      { id: "bob", name: "Bob", role: "driver", identities: ["web:bob"] },
    ]);
    new UsageLog().record({
      agentId: secretAgent.id,
      agentName: "Private Alice",
      provider: "fixture",
      model: "fixture",
      round: 1,
      inputTokens: 17,
      outputTokens: 23,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      principal: "alice",
    });
    const usage = await request("/api/usage", undefined, "web:bob");
    assert.ok(!JSON.stringify(usage.data).includes(secretAgent.id));
    assert.equal((usage.data as unknown as { totals: { inputTokens: number } }).totals.inputTokens, 0);
    const ownUsage = await request("/api/usage");
    assert.ok(JSON.stringify(ownUsage.data).includes(secretAgent.id));
    assert.equal((await request("/api/personal-boxes/admin-cleanup", undefined, "web:bob")).status, 403);
    diskRegistry.remove(secretAgent.id, { archive: false });
    assert.equal(
      (await request("/api/personal-boxes/remove", { id: box.id })).status,
      400,
      "data retention must be explicit",
    );
    assert.equal(
      (await request("/api/personal-boxes/remove", { id: box.id, deleteData: false })).data.boxes[0]!.status,
      "detached",
    );
    assert.equal((await request("/api/personal-boxes/retry", { id: box.id })).data.boxes[0]!.status, "ready");
    new Principals().save([{ id: "alice", name: "Alice", role: "viewer", identities: ["web:alice"] }]);
    assert.deepEqual(
      (await request("/api/personal-boxes/remove", { id: box.id, deleteData: true })).data.boxes,
      [],
    );
    new Principals().save([{ id: "alice", name: "Alice", role: "driver", identities: ["web:alice"] }]);
    const orphan = (await request("/api/personal-boxes/create", { requestId: "orphan" })).data.boxes[0]!;
    new Principals().save([]);
    const cleanup = await fetch(base + "/api/personal-boxes/admin-cleanup", {
      method: "POST",
      headers: { authorization: "Bearer personal-test", "content-type": "application/json" },
      body: JSON.stringify({ id: orphan.id, deleteData: true }),
    });
    assert.equal(cleanup.status, 200);
    assert.deepEqual(((await cleanup.json()) as { boxes: unknown[] }).boxes, []);
    // Written through the request's own writer (INV-2313): who, at which role, from where, beside what was done.
    const line = JSON.parse(readFileSync(join(home, "administration.jsonl"), "utf8").trim().split("\n").pop()!) as Record<string, string>;
    assert.deepEqual([line.act, line.box, line.by, line.role, line.address], ["personal-box.cleanup", orphan.id, "operator", "admin", "127.0.0.1"]);
  } finally {
    stop?.();
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test("Computers inventories personal Kubernetes boxes and member removal keeps, transfers or deletes their resources explicitly", async () => {
  const home = tempDir("personal-lifecycle-http-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  let stop: (() => void) | undefined;
  try {
    const people = ["Admin", "Alice", "Bob", "Charlie", "Dana", "Constructor"].map(name => ({
      id: name.toLowerCase(), name, role: (name === "Admin" ? "admin" : "driver") as "admin" | "driver" | "viewer",
      identities: [`web:${name.toLowerCase()}`, ...(name === "Bob" ? ["extra:bob", "old:bob"] : [])],
    }));
    const principals = new Principals();
    principals.save(people);
    const fake = fakeKubeApi(), image = "lumenbox:test-version";
    const kube = new KubeBoxes({ api: fake.api, namespace: "org", defaultImage: () => image, volumes: BOX_VOLUMES, pollIntervalMs: 1, startTimeoutMs: 50 });
    const driver = new KubernetesBoxDriver({ boxes: kube, image, decision: staticDecision({}) });
    let base = "";
    stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "personal-lifecycle", useBox: false,
      onLog: () => {}, onReady: url => { base = url; }, personalBoxDriver: driver });
    const call = async (path: string, body?: unknown, member?: string) => {
      const response = await fetch(base + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: "Bearer personal-lifecycle", "content-type": "application/json",
          ...(member ? { "x-agentbox-user": `web:${member}`, "x-agentbox-role": member === "admin" ? "owner" : "member" } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, data: await response.json() };
    };
    assert.equal((await call("/api/quotas", { personalBoxQuota: 1, personBoxQuotas: { alice: 2, bob: 2, charlie: 2 } })).status, 200);
    const collection = "/api/personal-boxes";
    const removeMember = (principalId: string, disposition?: unknown, member?: string) =>
      call("/api/principals/remove", { principalId, disposition }, member);
    const create = async (person: string, name: string, requestId = "first") => {
      const result = await call(collection + "/create", { requestId, name }, person);
      assert.equal(result.status, 200, JSON.stringify(result.data));
      assert.equal(result.data.boxes.find((box: { id: string }) => box.id === result.data.boxId)?.status, "ready");
      return result.data.boxId as string;
    };
    const alice = await create("alice", "Alice’s computer");
    const bob = await create("bob", "Bob’s computer");
    const charlie = await create("charlie", "Charlie’s computer");
    const dana = await create("dana", "Dana’s computer");
    const bobSecond = await create("bob", "Bob’s second computer", "second");
    const resource = (id: string) => `personal-${id.slice(4)}`;
    const registry = new AgentRegistry(join(home, "agents"));
    const bea = registry.create({ name: "Bea", boxId: bob });
    const ben = registry.create({ name: "Ben", boxId: bobSecond });
    principals.save(people.map(person => person.id === "bob" ? { ...person, role: "viewer" } : person));
    assert.equal((await call(collection + "/remove", { id: bob, deleteData: true, deleteAgents: true }, "bob")).status, 403);
    assert.equal((await call(collection + "/admin", undefined, "bob")).status, 403, "a viewer is refused the team's computers (INV-2042)");
    assert.ok(registry.has(bea.id));
    assert.ok(fake.pods.has(resource(bob)));
    principals.save(people);
    for (const agent of registry.list()) if (agent.id !== bea.id && agent.id !== ben.id) registry.remove(agent.id, { archive: false });
    const deleteBobsBoxes = { action: "delete", boxIds: [bob, bobSecond], agentIds: [bea.id, ben.id] };
    assert.equal((await removeMember("bob", deleteBobsBoxes, "alice")).status, 403);
    const lastAgents = await removeMember("bob", deleteBobsBoxes, "admin");
    assert.equal(lastAgents.status, 409);
    assert.match(lastAgents.data.error, /Keep at least one agent/);
    assert.ok(registry.has(bea.id) && registry.has(ben.id));
    assert.ok(fake.pods.has(resource(bob)) && fake.pods.has(resource(bobSecond)));
    assert.equal((await call(collection, undefined, "bob")).status, 200);
    const dee = registry.create({ name: "Dee", boxId: dana });
    assert.equal((await call(collection + "/remove", { id: bobSecond, deleteData: true, deleteAgents: true, agentIds: [ben.id] }, "bob")).status, 200);
    const deleted = readFileSync(join(home, "administration.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line))
      .filter(e => e.agentId === ben.id && e.act === "agent.delete");
    assert.deepEqual(deleted.map(e => [e.by, e.box, e.phase]), ["requested", "completed"].map(phase => ["bob", bobSecond, phase]));
    const renamed = (await call(collection + "/rename", { id: alice, name: "Desk" }, "alice")).data.boxes[0];
    assert.equal(renamed.name, "Desk");
    assert.equal(renamed.podStatus, "Running", "pod lookup uses the Kubernetes name after rename");
    assert.equal((await call(collection + "/rename", { id: bob, name: "Unexpected" }, "alice")).status, 409);
    const own = (await call(collection + "/panel", undefined, "bob")).data;
    assert.equal(own.inventory, null);
    assert.equal(own.mine.held, 1);
    assert.equal(own.mine.boxes[0].podStatus, "Running");
    assert.deepEqual(own.mine.boxes[0].agents, ["Bea"]);
    assert.equal((await call(collection + "/admin", undefined, "bob")).status, 403);
    const admin = () => call(collection + "/admin", undefined, "admin");
    const inventory = await admin();
    assert.equal(inventory.data.boxes.length, 4);
    const row = (rows: { id: string }[], id: string) => rows.find(item => item.id === id);
    assert.deepEqual(row(inventory.data.boxes, bob), {
      id: bob, owner: "bob", ownerName: "Bob", name: "Bob’s computer", status: "ready", podStatus: "Running",
      image, createdAt: own.mine.boxes[0].createdAt, retained: false, orphaned: false, ownerCanSignIn: true, pendingRemoval: false, dataRetained: false,
      agents: ["Bea"], agentIds: [bea.id],
    });
    assert.equal((row(inventory.data.boxes, alice) as { ownerName?: string } | undefined)?.ownerName, "Alice", "a second owner's computer is on the same list");
    // What the page shows beside each person is what the quota settings count, for everyone (INV-2042).
    const counted = (people: { id: string; quota: number | null; held: number }[]) => people.map(({ id, quota, held }) => ({ id, quota, held }));
    assert.deepEqual(counted(inventory.data.people), counted((await call("/api/quotas")).data.people));

    const roster = people.filter(person => person.id !== "bob");
    const keepBob = { action: "keep", boxIds: [bob] };
    const bypass = await call("/api/principals", { principals: roster, personalBoxes: { bob: keepBob } });
    assert.equal(bypass.status, 409);
    assert.equal(bypass.data.code, "principals-use-remove");
    const invitation = (await call("/api/channels/invite", { principalId: "bob" })).data.code;
    assert.ok(invitation);
    const page = APP_PAGE("en");
    const renderPeople = page.slice(page.indexOf("function hasOtherSignIn("), page.indexOf("// A role changed in place"));
    const removeIdentity = /document\.getElementById\("setpeople"\)\.addEventListener\("click",[\s\S]*?\n}\);/.exec(page)?.[0];
    assert.ok(removeIdentity);
    const rows = people.flatMap(person => person.identities.map(identity => ({ ...person, identity })));
    const adminRow = { ...rows.find(row => row.id === "admin")!, usableSignIn: true };
    const classicRows = { innerHTML: "" };
    const classic = { people: [adminRow], window: {}, esc: String, $: () => classicRows };
    runInNewContext(renderPeople + "\nrenderPeople()", classic);
    assert.doesNotMatch(classicRows.innerHTML, /data-remove=/, "the only admin’s last sign-in still cannot be removed");
    const retiredRow = { ...adminRow, identity: "removed-feishu:ou_admin", usableSignIn: false, retiredSignIn: true };
    classic.people.push(retiredRow);
    runInNewContext(renderPeople + "\nrenderPeople()", classic);
    assert.deepEqual([...classicRows.innerHTML.matchAll(/data-remove="(\d+)"/g)].map(match => match[1]), ["1"],
      "the only admin can revoke the retired identity but not the remaining usable sign-in");
    classic.people[1] = { ...adminRow, identity: "web:extra-admin" };
    runInNewContext(renderPeople + "\nrenderPeople()", classic);
    assert.deepEqual([...classicRows.innerHTML.matchAll(/data-remove="(\d+)"/g)].map(match => match[1]), ["0", "1"],
      "the only admin can choose either sign-in to revoke without leaving the roster");
    const revokePath = "/api/principals/revoke-sign-in";
    classic.people = [retiredRow];
    runInNewContext(renderPeople + "\nrenderPeople()", classic);
    assert.match(classicRows.innerHTML, /data-remove="0"/, "a retired identity can be revoked with no fallback");
    const retiredRequests: [string, unknown][] = [];
    runInNewContext(renderPeople + "\n" + removeIdentity, {
      ...classic, window: { confirm: () => true }, t: String, renderChannels() {},
      fetch: async (path: string, init: { body: string }) => {
        retiredRequests.push([path, JSON.parse(init.body)]);
        return { ok: true, json: async () => ({}) };
      },
      document: { getElementById: () => ({ addEventListener: (_type: string, click: (event: object) => void) => {
        click({ target: { getAttribute: () => "0" }, preventDefault() {} });
      } }) },
    });
    assert.deepEqual(retiredRequests, [[revokePath, { principalId: "admin", identity: retiredRow.identity }]]);
    assert.equal((await call(revokePath, { principalId: "bob", identity: "old:bob" })).status, 200);
    const writes: ReturnType<typeof call>[] = [];
    runInNewContext(renderPeople + "\n" + removeIdentity, {
      people: rows, window: { confirm: () => true }, t: String, $: () => ({}), renderChannels() {},
      fetch: (path: string, init?: { body?: string }) => {
        assert.equal(path, revokePath);
        assert.deepEqual(JSON.parse(init!.body!), { principalId: "bob", identity: "extra:bob" });
        const result = call(path, JSON.parse(init!.body!));
        writes.push(result);
        return result.then(({ status, data }) => ({ ok: status === 200, json: async () => data }));
      },
      document: { getElementById: () => ({ addEventListener: (_type: string, click: (event: object) => void) => {
        click({ target: { getAttribute: () => rows.findIndex(row => row.identity === "extra:bob") }, preventDefault() {} });
      } }) },
    });
    const saved = await Promise.all(writes);
    assert.deepEqual(saved.map(result => result.status), [200]);
    assert.deepEqual(saved[0]!.data.principals.find((person: { id: string }) => person.id === "bob")?.identities, ["web:bob"],
      "a stale Classic People page does not restore old:bob while revoking extra:bob");
    assert.ok(fake.pods.has(resource(bob)), "revoking one identity did not stop the member’s computer");
    assert.equal((await removeMember("bob")).status, 409);
    assert.equal((await removeMember("bob", { ...keepBob, action: ["keep"] })).status, 409);
    assert.ok(fake.pods.has(resource(bob)), "removal without a disposition did not stop the pod");
    const extra = registry.create({ name: "New agent", boxId: bob });
    const staleAgents = { id: bob, deleteData: true, deleteAgents: true, agentIds: [bea.id] };
    assert.match((await call(collection + "/remove", staleAgents, "bob")).data.error, /agents on these computers changed/);
    assert.match((await call(collection + "/admin", { ...staleAgents, action: "delete" }, "admin")).data.error, /agents on these computers changed/);
    const staleBoxes = await removeMember("bob", { action: "delete", boxIds: [], agentIds: [] });
    assert.equal(staleBoxes.status, 409);
    assert.match(staleBoxes.data.error, /computers changed/);
    const staleRemoval = await removeMember("bob", { action: "delete", boxIds: [bob], agentIds: [bea.id] });
    assert.equal(staleRemoval.status, 409);
    assert.match(staleRemoval.data.error, /agents on these computers changed/);
    assert.ok(fake.pods.has(resource(bob)) && registry.has(bea.id) && registry.has(extra.id));
    assert.equal((await call(collection, undefined, "bob")).status, 200);
    const invited = async () => (await call("/api/people")).data.invites.some((invite: { code: string }) => invite.code === invitation);
    assert.equal(await invited(), true, "failed preflight leaves the member’s invitations intact");
    registry.remove(extra.id, { archive: false });
    const keptSpare = await create("bob", "Bob’s kept spare", "kept-spare");
    const removed = await removeMember("bob", { ...keepBob, boxIds: [bob, keptSpare] });
    assert.equal(removed.status, 200, JSON.stringify(removed.data));
    assert.equal(fake.pods.has(resource(bob)), false);
    assert.equal([...fake.pvcs].filter(([name]) => name.startsWith(resource(bob))).length, 2, "kept: work and config");
    assert.equal(registry.has(bea.id), true);
    assert.deepEqual((await call(collection, undefined, "bob")).status, 403);
    assert.equal(await invited(), false, "successful removal revokes the member’s invitations");
    const retained = (await admin()).data.boxes.find((box: { id: string }) => box.id === bob);
    assert.equal(retained.ownerName, "Bob");
    assert.equal(retained.orphaned, true);
    assert.equal(retained.status, "detached");
    // Back on the roster as a viewer, Bob cannot dispose of the computer the admin chose to keep (INV-2099).
    principals.reload(); principals.save([...principals.list(), { id: "bob", name: "Bob", role: "viewer", identities: ["web:bob"] }]);
    const sneak = await call(collection + "/remove", { id: bob, deleteData: true, deleteAgents: false }, "bob");
    assert.equal(sneak.status, 404, JSON.stringify(sneak.data));
    assert.equal([...fake.pvcs].filter(([name]) => name.startsWith(resource(bob))).length, 2, "the kept data is still there");
    principals.reload(); principals.save(principals.list().filter(person => person.id !== "bob"));
    const spareVolumes = () => [...fake.pvcs.keys()].filter(name => name.startsWith(resource(keptSpare)));
    assert.equal(spareVolumes().length, 2);
    const eraseRetained = await call(collection + "/admin", { id: keptSpare, action: "delete", deleteAgents: false, agentIds: [] }, "admin");
    assert.equal(eraseRetained.status, 200, JSON.stringify(eraseRetained.data));
    assert.equal(spareVolumes().length, 0, "an admin can delete the kept data");
    assert.equal((await call(collection + "/admin", { id: bob, action: "transfer", recipient: "admin" })).status, 200);
    assert.equal((await call(collection + "/admin", { id: bob, action: "recover" })).status, 200);
    assert.ok(fake.pods.has(resource(bob)));
    assert.equal((await call(collection, undefined, "admin")).data.boxes[0].agents[0], "Bea");

    const spare = await create("charlie", "Charlie’s spare", "spare");
    assert.equal((await call(collection + "/remove", { id: spare, deleteData: false }, "charlie")).status, 200);
    const transfer = { action: "transfer", recipient: "alice", boxIds: [charlie, spare] };
    assert.equal((await removeMember("charlie", transfer)).status, 200);
    assert.equal((await call(collection, undefined, "alice")).data.held, 2);
    assert.ok(fake.pods.has(resource(charlie)), "transfer retained the original pod and volumes");
    assert.equal((await admin()).data.boxes.find((box: { id: string }) => box.id === spare).owner, "alice");
    const erase = { action: "delete", boxIds: [dana], agentIds: [dee.id] };
    assert.equal((await removeMember("dana", erase)).status, 200);
    assert.equal(fake.pods.has(resource(dana)), false);
    assert.equal([...fake.pvcs.keys()].some(name => name.startsWith(resource(dana))), false);
    assert.equal(registry.has(dee.id), false);
    assert.equal(row((await admin()).data.boxes, dana), undefined);
    const removedComputerless = await removeMember("constructor");
    assert.equal(removedComputerless.status, 200, JSON.stringify(removedComputerless.data));
    assert.equal((await call(collection, undefined, "constructor")).status, 403);
  } finally {
    stop?.();
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
