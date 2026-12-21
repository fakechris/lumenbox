/**
 * An organisation installation's boxes as pods (INV-1692), with the API server substituted: the
 * per-box key over the control plane's one `KubeBoxes`, driven through the same `PersonalBoxes`
 * the server uses. The real-cluster run is scripts/k8s-org-boxes.ts.
 */

import { quantityBytes } from "../control/policy.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BoxEntry } from "./boxes.ts";
import { BOX_VOLUMES, KubernetesBoxDriver, provisionedBoxDriver } from "./kubernetes-box.ts";
import { PersonalDocker } from "./personal.ts";
import { KubeBoxes, type VolumeName } from "../control/kube-box.ts";
import { HttpKubeApi, KubernetesError, parseMinimalYaml } from "../control/kube-client.ts";
import { staticDecision } from "../control/policy.ts";
import { fakeKubeApi } from "../control/testing/fake-kube.ts";
import { PersonalBoxes } from "../host/personal-boxes.ts";
import { BoxdTokens } from "../boxd/token-store.ts";
import { boxTokenRoute } from "../web/box-token-routes.ts";
import type { RotatableBox } from "./token-rotation.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function fixture(fake = fakeKubeApi(), image = "fakechris/lumenbox:0.3.28", log?: (line: string) => void) {
  const home = tempDir("kube-org-boxes-");
  const entries: BoxEntry[] = [];
  const kube = new KubeBoxes({ api: fake.api, namespace: "org", defaultImage: () => image, volumes: BOX_VOLUMES, pollIntervalMs: 1, startTimeoutMs: 50 });
  const driver = new KubernetesBoxDriver({ boxes: kube, image, decision: staticDecision({ memory: "2Gi", storage: "1Gi" }), log });
  const open = (with_ = driver) =>
    new PersonalBoxes({
      home, entries: () => entries, quota: () => undefined, authorize: () => true,
      attach: entry => { const at = entries.findIndex(e => e.id === entry.id); if (at >= 0) entries[at] = entry; else entries.push(entry); },
      detach: id => { entries.splice(entries.findIndex(e => e.id === id), 1); },
      residents: () => 0, driver: with_,
    });
  return { home, fake, entries, kube, driver, open, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

test("each box is its own pod, volumes, secret and policy, reached at its own Service DNS", async () => {
  const { fake, entries, open, cleanup } = fixture();
  try {
    const boxes = open();
    const a = await boxes.create("alice", "r1");
    const b = await boxes.create("bob", "r1");
    assert.equal(a.status, "ready");
    assert.equal(b.status, "ready");
    // One box, one pod: the pod is named by the box record, so two records never share objects.
    for (const record of [a, b]) {
      assert.ok(fake.pods.has(record.name));
      const container = (fake.pods.get(record.name)!.spec.containers as Record<string, unknown>[])[0]!;
      assert.deepEqual((container.readinessProbe as { httpGet: unknown }).httpGet, { path: "/health", port: 1337 });
      assert.ok(!(container.env as { name: string }[]).some(({ name }) => name === "AGENTBOX_INSECURE"));
      assert.ok(fake.policies.has(record.name));
      assert.ok(fake.secrets.has(`${record.name}-tokens`));
      // Two claims, two mounts: no hostd — this server is the orchestrator, outside the box (INV-2349).
      assert.deepEqual([...fake.pvcs.keys()].filter(key => key.startsWith(`${record.name}-`)).sort(), [`${record.name}-config`, `${record.name}-work`]);
      assert.deepEqual((container.volumeMounts as { name: string }[]).map(({ name }) => name), ["work", "config", "shm"]);
      assert.deepEqual((fake.pods.get(record.name)!.spec.volumes as { name: string }[]).map(({ name }) => name), ["work", "config", "shm"]);
      const entry = entries.find(e => e.id === record.id)!;
      assert.equal(entry.endpoint?.baseUrl, `http://${record.name}.org.svc:1337`);
      assert.deepEqual(entry.members, [record.owner], "membership is the box entry's, decided by the installation");
    }
    assert.equal(fake.pods.size, 2);
    // Each pod reads its own token from its own Secret; neither token is in any pod spec.
    const tokenOf = (name: string) => Buffer.from(fake.secrets.get(`${name}-tokens`)!.data.BOXD_TOKEN!, "base64").toString();
    assert.notEqual(tokenOf(a.name), tokenOf(b.name));
    const specs = JSON.stringify([...fake.pods.values()]);
    assert.ok(!specs.includes(tokenOf(a.name)) && !specs.includes(tokenOf(b.name)));
    // Owner labels are hashes for an operator's kubectl; no other box's pod is admitted to this one.
    const labels = fake.pods.get(a.name)!.metadata.labels!;
    assert.match(labels["agentbox/box"] ?? "", /^[0-9a-f]{12}$/);
    assert.notEqual(labels["agentbox/owner"], fake.pods.get(b.name)!.metadata.labels!["agentbox/owner"]);
    assert.deepEqual((fake.policies.get(a.name)!.spec.ingress as unknown[])[0], { from: [{ podSelector: { matchLabels: { "agentbox/role": "control" } } }] });
    // INV-2040: the documented organisation server matches the box policy's pod selector.
    const deployment = readFileSync(new URL("../../deploy/kubernetes/organisation.yaml", import.meta.url), "utf8")
      .split(/^---$/m).find(doc => /^kind: Deployment$/m.test(doc));
    assert.ok(deployment);
    const manifest = parseMinimalYaml(deployment) as { metadata: { namespace: string }; spec: { template: { metadata: { labels: Record<string, string> } } } };
    assert.equal(manifest.metadata.namespace, "agentbox");
    assert.equal(manifest.spec.template.metadata.labels["agentbox/role"], "control");
    const rendered = parseMinimalYaml(deployment.replaceAll("fakechris/lumenbox:REPLACE_WITH_RELEASE_TAG", "registry.example/lumenbox:review")) as {
      spec: { template: { spec: { containers: { image: string; env: { name: string; value?: string }[] }[] } } };
    };
    const web = rendered.spec.template.spec.containers[0]!;
    assert.equal(web.image, "registry.example/lumenbox:review");
    assert.equal(web.env.find(variable => variable.name === "AGENTBOX_IMAGE")?.value, web.image);
    // The order a reader can hold the code to, per box: nothing references what does not exist yet.
    const order = fake.calls.filter(c => c.verb === "apply" && c.name.startsWith(a.name)).map(c => c.kind);
    assert.deepEqual(order, ["secret", "pvc", "pvc", "service", "networkpolicy", "pod"]);
  } finally {
    cleanup();
  }
});

test("a box that cannot start says why, removes its secret and keeps its volumes", async () => {
  const { fake, open, cleanup } = fixture(fakeKubeApi({ waitingReason: "InvalidImageName" }));
  try {
    const record = await open().create("alice", "r1");
    assert.equal(record.status, "failed");
    assert.equal(record.stateReason, "InvalidImageName");
    assert.match(record.error ?? "", /InvalidImageName/);
    assert.match(record.stateMessage ?? "", /cannot start/);
    assert.equal(fake.pods.has(record.name), false);
    assert.equal(fake.secrets.has(`${record.name}-tokens`), false, "an orphaned secret is a credential nobody owns");
    assert.ok(fake.pvcs.has(`${record.name}-work`), "volumes are data and stay");
  } finally {
    cleanup();
  }
});

test("INV-2052: namespace quota, admission, RBAC, and Pending give the member and operator distinct diagnostics", async () => {
  const cases = [
    ["ResourceQuota", "exceeded quota: pods=3", "namespace capacity"],
    // INV-2081: Kubernetes's own 403 wording for a quota and a LimitRange, which are not RBAC.
    ["ResourceQuota", 'pods "x" is forbidden: failed quota: compute: must specify limits.cpu', "LimitRange default"],
    ["LimitRange", 'pods "x" is forbidden: maximum memory usage per Container is 8Gi, but limit is 65Gi', "LimitRange and the box's resources"],
    ["LimitRange", 'pods "x" is forbidden: minimum cpu usage per Container is 100m, but request is 50m', "LimitRange and the box's resources"],
    ["AdmissionDenied", "admission webhook denied the request", "admission policy"],
    ["RBAC", "serviceaccount cannot create resource pods", "ServiceAccount"],
    ["ContainerCreating", undefined, "scheduling and container status"],
  ] as const;
  for (const [reason, message, nextStep] of cases) {
    const fake = fakeKubeApi({ waitingReason: message === undefined ? "ContainerCreating" : undefined });
    if (message) fake.api.applyPod = async () => { throw new KubernetesError(message, 403); };
    const lines: string[] = [];
    const { open, cleanup } = fixture(fake, undefined, line => lines.push(line));
    try {
      const record = await open().create("alice", "r1");
      assert.equal(record.status, "failed");
      assert.equal(record.stateReason, reason);
      assert.ok(record.error?.includes(message ?? "phase: Pending"));
      assert.ok(record.error?.includes(nextStep));
      assert.equal(lines.length, 1);
      assert.ok(lines[0]?.includes(record.name));
      assert.ok(lines[0]?.includes(message ?? "phase: Pending"));
    } finally {
      cleanup();
    }
  }
});

test("after a server restart a lost pod is recreated on its volumes with its token; a gone box is marked, not hidden", async () => {
  const { fake, open, cleanup } = fixture();
  try {
    const first = open();
    const a = await first.create("alice", "r1");
    const b = await first.create("bob", "r1");
    const token = fake.secrets.get(`${a.name}-tokens`)!.data.BOXD_TOKEN;
    fake.pods.delete(a.name); // the node lost it while the server was down
    for (const suffix of ["work", "config"]) fake.pvcs.delete(`${b.name}-${suffix}`);
    fake.pods.delete(b.name);
    fake.services.delete(b.name); // and someone deleted b outright

    const lines: string[] = [];
    const restarted = open();
    await restarted.recover(line => lines.push(line));
    assert.ok(fake.pods.has(a.name), "the pod is back");
    assert.equal(fake.secrets.get(`${a.name}-tokens`)!.data.BOXD_TOKEN, token, "with the token the server holds");
    assert.ok(lines.some(line => line.includes(a.name) && line.includes("restarted")));
    const after = (owner: string) => restarted.list(owner)[0]!;
    assert.equal(after("alice").status, "ready");
    assert.equal(after("alice").image, "fakechris/lumenbox:0.3.28", "the record says the image the box was rebuilt with (INV-2903)");
    assert.equal(after("bob").status, "failed");
    assert.equal(after("bob").stateReason, "Gone");
  } finally {
    cleanup();
  }
});

test("an upgrade recovers the box on the new image and the record follows it, so the page does not keep saying the old one (INV-2903)", async () => {
  const { fake, kube, open, cleanup } = fixture(undefined, "fakechris/lumenbox:0.3.28");
  try {
    const oldImage = "fakechris/lumenbox:0.3.28", newImage = "fakechris/lumenbox:0.4.28";
    const before = await open().create("alice", "r1");
    assert.equal(before.image, oldImage);
    fake.pods.delete(before.name); // the upgrade took the pod with it
    const upgraded = new KubernetesBoxDriver({ boxes: kube, image: newImage, decision: staticDecision({ memory: "2Gi", storage: "1Gi" }) });
    const recovered = open(upgraded);
    await recovered.recover(() => {});
    const after = recovered.list("alice")[0]!;
    assert.equal(after.status, "ready");
    assert.equal(after.image, newImage, "the record follows the rebuild, not the image it was created with");
    const container = (fake.pods.get(before.name)!.spec.containers as Record<string, unknown>[])[0]!;
    assert.equal(container.image, newImage);
  } finally {
    cleanup();
  }
});

test("a rotated token reaches the box's Secret once the box accepts it: a restarted pod and a re-created one both open with the token the host holds, wherever a crash stops it", async () => {
  const { fake, open, entries, home, cleanup } = fixture();
  try {
    const boxes = open();
    const record = await boxes.create("alice", "r1");
    const decode = (value: string | undefined) => Buffer.from(value ?? "", "base64").toString();
    const secretToken = () => decode(fake.secrets.get(`${record.name}-tokens`)!.data.BOXD_TOKEN);
    const hostToken = () => readFileSync(record.tokenFile, "utf8").trim();
    // The pod's config volume, which outlives the pod; a start reads BOXD_TOKEN from the Secret.
    const stateFile = join(home, "config-volume", "boxd-token.json");
    const start = () => new BoxdTokens(secretToken(), stateFile);
    let daemon = start(), held = hostToken();
    const first = held;
    const box: RotatableBox = {
      async rotateToken(next) { assert.equal(daemon.answer("POST /token/rotate", held, { token: next }).status, 200); },
      useToken(next) { held = next; },
      async confirmToken(overlapSeconds) { return daemon.answer("POST /token/confirm", held, { overlap_seconds: overlapSeconds }).body as { overlapUntil?: string }; },
    };
    // Every write of the Secret happens when the box already takes the token it carries and the host holds it.
    let failSecret = false;
    const applySecret = fake.api.applySecret.bind(fake.api);
    fake.api.applySecret = async secret => {
      const carried = decode(secret.data.BOXD_TOKEN);
      assert.ok(daemon.accepts(carried) && hostToken() === carried, "the Secret is never ahead of the box or of the host");
      if (failSecret) throw new Error("the apiserver said no");
      await applySecret(secret);
    };
    const rotate = async () => (await boxTokenRoute("POST /api/boxes/rotate-token", {
      boxes: () => entries, ownBoxId: "own", clientFor: () => box, provisioner: { kind: "attached" }, home, readJson: async () => ({ box: record.name }),
      refusedAdmin: () => false, by: () => "ann", record: () => {}, log: () => {}, keeperOf: id => boxes.tokenKeeper(id),
    }))!;

    assert.equal((await rotate()).status, 200);
    assert.notEqual(hostToken(), first);
    assert.equal(secretToken(), hostToken(), "the Secret carries the token the host holds");
    const restarted = new BoxdTokens(secretToken(), `${stateFile}.copy`);
    assert.ok(restarted.accepts(hostToken()) && !restarted.accepts(first), "a pod restarted now opens with the new token only");

    // A second rotation, with no restart in between, whose Secret cannot be written: it still lands and says so,
    // and a pod restarted afterwards — booting with the Secret's token from the first rotation — opens with the host's.
    failSecret = true;
    const before = hostToken(), answer = await rotate();
    assert.equal(answer.status, 200);
    assert.match((answer.body as { note: string }).note, /was not updated \(the apiserver said no\)/);
    assert.equal(secretToken(), before, "the Secret still holds the first rotation's token");
    daemon = start();
    assert.ok(daemon.accepts(hostToken()), "a pod restarted now takes the newest token from its config volume");
    failSecret = false;
    fake.pods.delete(record.name);
    await open().recover(() => {});
    daemon = start();
    assert.ok(secretToken() === hostToken() && daemon.accepts(hostToken()), "and a re-created pod is given it again from the token file");
  } finally {
    cleanup();
  }
});

test("a pod launched from another configuration is reported as drifted, never rebuilt on its own", async () => {
  const fake = fakeKubeApi();
  const { home, open, cleanup } = fixture(fake, "fakechris/lumenbox:0.3.28");
  try {
    const record = await open().create("alice", "r1");
    const applies = fake.calls.filter(c => c.verb === "apply" && c.kind === "pod").length;
    const upgraded = fixture(fake, "fakechris/lumenbox:0.3.29");
    const lines: string[] = [];
    await new PersonalBoxes({ home, entries: () => [], quota: () => undefined, authorize: () => true, attach: () => {}, detach: () => {}, residents: () => 0, driver: upgraded.driver })
      .recover(line => lines.push(line));
    upgraded.cleanup();
    assert.ok(lines.some(line => line.includes(record.name) && line.includes("drifted")));
    assert.equal(fake.calls.filter(c => c.verb === "apply" && c.kind === "pod").length, applies, "rebuilding is a person's call");
  } finally {
    cleanup();
  }
});

test("a pod still terminating at recovery is waited out and re-created, not reported as drifted (INV-2895)", async () => {
  const fake = fakeKubeApi();
  const { home, open, cleanup } = fixture(fake, "fakechris/lumenbox:0.3.28");
  try {
    const record = await open().create("alice", "r1");
    // `delete pod --wait=false` just before the server restarted: still Ready, but on its way out.
    const pod = fake.pods.get(record.name)!;
    fake.pods.set(record.name, { ...pod, metadata: { ...pod.metadata, deletionTimestamp: new Date().toISOString() } });
    const lines: string[] = [];
    const upgraded = fixture(fake, "fakechris/lumenbox:0.3.29", line => lines.push(line));
    const going = await upgraded.kube.locate(record.name);
    assert.deepEqual([going?.running, going?.terminating, going?.digest], [false, true, undefined], "however Ready it looks, a deleted pod is not running");
    await new PersonalBoxes({ home, entries: () => [], quota: () => undefined, authorize: () => true, attach: () => {}, detach: () => {}, residents: () => 0, driver: upgraded.driver })
      .recover(line => lines.push(line));
    upgraded.cleanup();
    assert.ok(lines.some(line => line.includes(record.name) && line.includes("terminating, waiting")), lines.join("\n"));
    assert.ok(!lines.some(line => line.includes("drifted")), "a pod going away is not drift");
    assert.ok(lines.some(line => line.includes(`${record.name}: restarted`)));
    const now = fake.pods.get(record.name)!;
    assert.equal(now.metadata.deletionTimestamp, undefined);
    assert.equal((now.spec.containers as { image: string }[])[0]!.image, "fakechris/lumenbox:0.3.29", "re-created on this server's image, without a second restart");
  } finally {
    cleanup();
  }
});

test("the launch digest names the secret, not its value: a rotated token is not drift, a new image is", () => {
  const { kube, driver, home, cleanup } = fixture();
  try {
    const record = { id: "box_1", owner: "alice", request: "r", name: "personal-1", tokenFile: join(home, "t"), status: "ready" as const, createdAt: "" };
    const one = kube.digestOf(driver.placement(record, "token-one"));
    assert.equal(kube.digestOf(driver.placement(record, "token-two")), one);
    assert.notEqual(kube.digestOf({ ...driver.placement(record, "token-one"), spec: { image: "other:1" } }), one);
  } finally {
    cleanup();
  }
});

test("removing keeps or takes the data as asked", async () => {
  const { fake, open, cleanup } = fixture();
  try {
    const boxes = open();
    const record = await boxes.create("alice", "r1");
    await boxes.remove("alice", record.id, false);
    assert.equal(fake.pods.has(record.name), false);
    assert.ok(fake.pvcs.has(`${record.name}-work`) && fake.secrets.has(`${record.name}-tokens`), "kept: volumes and secret");
    await boxes.retry("alice", record.id);
    await boxes.remove("alice", record.id, true);
    assert.equal(fake.pvcs.size + fake.secrets.size + fake.policies.size + fake.services.size + fake.pods.size, 0, "deleted: nothing left");
  } finally {
    cleanup();
  }
});

test("kubernetes is a server's backend: the desktop app refuses it, and docker stays the default", async (t) => {
  const api = fakeKubeApi().api;
  // The pinned image, named, so choosing the driver reads no installation config under test.
  const previous = process.env.AGENTBOX_IMAGE;
  process.env.AGENTBOX_IMAGE = "fakechris/lumenbox:0.3.28";
  t.after(() => { if (previous === undefined) delete process.env.AGENTBOX_IMAGE; else process.env.AGENTBOX_IMAGE = previous; });
  assert.ok(provisionedBoxDriver(false, { api, env: {} }) instanceof PersonalDocker);
  assert.ok(provisionedBoxDriver(false, { api, env: { AGENTBOX_BOX_BACKEND: "kubernetes" } }) instanceof KubernetesBoxDriver);
  // What an activation's estimate multiplies (INV-2220): the memory the pod is placed with, as the operator set it.
  assert.deepEqual([provisionedBoxDriver(false, { api, env: { AGENTBOX_BOX_BACKEND: "kubernetes" } }).memoryRequest,
    provisionedBoxDriver(false, { api, env: { AGENTBOX_BOX_BACKEND: "kubernetes", AGENTBOX_K8S_MEMORY: "6Gi" } }).memoryRequest, provisionedBoxDriver(false, { api, env: {} }).memoryRequest], ["4Gi", "6Gi", undefined]);
  assert.deepEqual(["4Gi", "500Mi", "4096000000000m", "4g"].map(quantityBytes), [4 * 2 ** 30, 500 * 2 ** 20, 4096000000, undefined], "and in bytes, millibytes too; what is not a size is none");
  assert.throws(() => provisionedBoxDriver(true, { api, env: { AGENTBOX_BOX_BACKEND: "kubernetes" } }), /server installation/);
  assert.throws(() => provisionedBoxDriver(false, { api, env: { AGENTBOX_BOX_BACKEND: "nomad" } }), /docker or kubernetes/);
  // INV-2349: what the server's own driver asks a cluster for — two claims and two mounts, no hostd.
  const cluster = fakeKubeApi();
  const home = tempDir("kube-org-driver-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, "token"), "box-token");
  const record = { id: "box_1", owner: "alice", request: "r", name: "personal-1", tokenFile: join(home, "token"), status: "ready" as const, createdAt: "" };
  await provisionedBoxDriver(false, { api: cluster.api, approvalKey: () => "test-public", env: { AGENTBOX_BOX_BACKEND: "kubernetes" } }).start(record);
  assert.equal(Buffer.from(cluster.secrets.get("personal-1-tokens")!.data.BOXD_BROWSER_APPROVAL_KEY!, "base64").toString(), "test-public");
  assert.deepEqual([...cluster.pvcs.keys()].sort(), ["personal-1-config", "personal-1-work"]);
  const pod = cluster.pods.get("personal-1")!;
  assert.deepEqual((pod.spec.volumes as { name: string }[]).map(({ name }) => name), ["work", "config", "shm"]);
  const mounts = ((pod.spec.containers as Record<string, unknown>[])[0]!.volumeMounts as { name: string; mountPath: string }[]);
  assert.deepEqual(mounts.map(({ mountPath }) => mountPath), ["/home/box/work", "/home/box/.config", "/dev/shm"]);
});

test("INV-2349: an organisation box made with a hostd claim is recreated without it and no update is refused; its old claim is never touched until destroy takes it", async () => {
  // The apiserver the real client talks to, as far as this needs it: a pod's spec cannot be updated
  // (422 — INV-1995's class of error), a bound claim's spec cannot change, deletes and 404s are real.
  const live = new Map<string, Record<string, unknown>>();
  const writes: string[] = [];
  const api = new HttpKubeApi({ server: "https://kube.example", token: "test" }, "org");
  (api as unknown as { request: (method: string, path: string, body?: unknown) => Promise<unknown> }).request = async (method, path, body) => {
    const collection = path.replace(/\/[^/]+$/, "");
    const key = method === "POST" ? `${path}/${(body as { metadata: { name: string } }).metadata.name}` : path;
    if (method !== "GET") writes.push(`${method} ${key.split("/namespaces/org/")[1]}`);
    if (method === "GET") { if (!live.has(key)) throw new KubernetesError("not found", 404); return live.get(key); }
    if (method === "DELETE") { if (!live.delete(key)) throw new KubernetesError("not found", 404); return {}; }
    if (method === "POST") {
      if (live.has(key)) throw new KubernetesError("already exists", 409);
      const object = body as Record<string, unknown>;
      live.set(key, path.endsWith("/pods") ? { ...object, status: { phase: "Running", conditions: [{ type: "Ready", status: "True" }] } } : object);
      return object;
    }
    if (collection.endsWith("/pods")) throw new KubernetesError("Pod is invalid: spec: Forbidden: pod updates may not change fields other than ...", 422);
    if (collection.endsWith("/persistentvolumeclaims") && JSON.stringify((body as { spec: unknown }).spec) !== JSON.stringify(live.get(key)?.spec)) {
      throw new KubernetesError(`${key}: spec is immutable after creation`, 422);
    }
    live.set(key, body as Record<string, unknown>);
    return body;
  };
  const home = tempDir("kube-org-upgrade-");
  try {
    writeFileSync(join(home, "token"), "box-token");
    const record = { id: "box_1", owner: "alice", request: "r", name: "personal-1", tokenFile: join(home, "token"), status: "ready" as const, createdAt: "" };
    const driverWith = (volumes: readonly VolumeName[]) => new KubernetesBoxDriver({
      boxes: new KubeBoxes({ api, namespace: "org", defaultImage: () => "fakechris/lumenbox:0.4.13", volumes, pollIntervalMs: 1, startTimeoutMs: 50 }),
      image: "fakechris/lumenbox:0.4.13",
      decision: staticDecision({ memory: "2Gi", storage: "1Gi" }),
    });
    // The release before: three claims, three mounts.
    await driverWith(["work", "config", "hostd"]).start(record);
    const claims = () => [...live.keys()].filter(key => key.includes("/persistentvolumeclaims/")).map(key => key.split("/").pop()).sort();
    assert.deepEqual(claims(), ["personal-1-config", "personal-1-hostd", "personal-1-work"]);
    const before = live.get("/api/v1/namespaces/org/persistentvolumeclaims/personal-1-hostd");

    // This release, every way a running box's pod is made again: a retry (pod present) and a recovery (pod lost).
    const upgraded = driverWith(BOX_VOLUMES);
    writes.length = 0;
    await upgraded.start(record);
    live.delete("/api/v1/namespaces/org/pods/personal-1");
    assert.equal((await upgraded.recover(record)).state, "restarted");
    const pod = live.get("/api/v1/namespaces/org/pods/personal-1") as { spec: { volumes: { name: string }[] } };
    assert.deepEqual(pod.spec.volumes.map(({ name }) => name), ["work", "config", "shm"]);
    assert.ok(!writes.some(write => write.startsWith("PUT pods/")), `a pod is deleted and created, never updated: ${writes.join(", ")}`);
    assert.ok(!writes.some(write => write.includes("personal-1-hostd")), "the old claim is left exactly as it was");
    assert.equal(live.get("/api/v1/namespaces/org/persistentvolumeclaims/personal-1-hostd"), before);

    // Deleting the box's data takes the claim the earlier release made as well.
    await upgraded.remove(record, true);
    assert.deepEqual(claims(), []);
    assert.equal(live.size, 0, "nothing of the box is left");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the installation's private sites reach the cluster as one NetworkPolicy over every box, and an empty list removes it (INV-2368)", async () => {
  const fake = fakeKubeApi();
  const driver = new KubernetesBoxDriver({ boxes: new KubeBoxes({ api: fake.api, namespace: "org", defaultImage: () => "x", volumes: BOX_VOLUMES }), image: "x", decision: staticDecision({}) });
  await driver.allowBrowserSites(["intranet.example", "10.20.0.0/16", "0.0.0.0/0"]);
  const policy = fake.policies.get("agentbox-browser-sites");
  assert.deepEqual(policy?.spec, {
    // Every box pod (managed here, with an instance), never the control plane's own pods.
    podSelector: { matchLabels: { "app.kubernetes.io/managed-by": "agentbox" }, matchExpressions: [{ key: "app.kubernetes.io/instance", operator: "Exists" }, { key: "agentbox/role", operator: "DoesNotExist" }] },
    policyTypes: ["Egress"],
    // A name is not carried (a policy knows addresses); 0.0.0.0/0 still excepts metadata and loopback.
    egress: [{ to: [{ ipBlock: { cidr: "10.20.0.0/16" } }, { ipBlock: { cidr: "0.0.0.0/0", except: ["0.0.0.0/8", "127.0.0.0/8", "169.254.0.0/16", "224.0.0.0/3"] } }] }],
  });
  await driver.allowBrowserSites(["intranet.example"]);
  assert.equal(fake.policies.has("agentbox-browser-sites"), false, "a list with no address carries nothing to the network");
});

test("explicit personal image change uses the selected box only, preserves volumes and verifies rollback", async () => {
  const old = "registry.example/box:0.5.3", target = "registry.example/box:0.5.4";
  const { open, fake, kube, cleanup, entries } = fixture(fakeKubeApi(), old);
  try {
    const before = await open().create("alice", "first"), other = await open().create("bob", "second");
    const upgrade = new KubernetesBoxDriver({ boxes: kube, image: target, decision: staticDecision({ memory: "2Gi", storage: "1Gi" }) });
    const boxes = open(upgrade);
    await boxes.recover(() => {});
    assert.equal(boxes.list("alice")[0]!.updateImage, target);
    const volume = fake.pvcs.get(before.name + "-work")!;
    fake.pvcs.delete(volume.metadata.name);
    await assert.rejects(boxes.upgrade("alice", before.id, old, target, {
      beforeRemove: async () => assert.fail(), verify: async () => assert.fail(),
    }), /storage/);
    fake.pvcs.set(volume.metadata.name, volume);
    assert.equal((await kube.locate(before.name))?.image, old);
    const mark = fake.calls.length, originalBox = entries.find(box => box.id === before.id);
    let attempts = 0;
    const change = (verify: () => Promise<string | undefined>) => boxes.upgrade("alice", before.id, old, target, {
      beforeRemove: async () => { attempts++; }, verify,
    });
    await assert.rejects(boxes.upgrade("alice", before.id, old, target, {
      beforeRemove: async () => { throw new Error("busy"); }, verify: async () => assert.fail(),
    }), /busy/);
    assert.equal(fake.calls.slice(mark).filter(c => c.verb === "delete").length, 0);
    assert.equal(boxes.list("alice")[0]?.status, "ready");
    let probes = 0;
    assert.equal(await change(async () => ++probes === 1 ? "probe failed" : undefined), "rolled_back");
    assert.equal(probes, 2);
    assert.equal((await kube.locate(before.name))?.image, old);
    assert.equal(boxes.list("alice")[0]!.image, old);
    assert.equal(await change(async () => {
      assert.equal(boxes.list("alice")[0]!.status, "provisioning");
      await assert.rejects(open(upgrade).upgrade("alice", before.id, old, target, { beforeRemove: async () => assert.fail(), verify: async () => assert.fail() }));
      return undefined;
    }), "updated");
    assert.equal(attempts, 2);
    assert.equal((await kube.locate(before.name))?.image, target);
    assert.equal((await kube.locate(other.name))?.image, old);
    assert.equal(entries.find(box => box.id === before.id), originalBox);
    const stored = open(upgrade).list("alice")[0]!;
    assert.equal(stored.status, "ready");
    assert.equal(stored.image, target);
    assert.equal(stored.updateImage, undefined);
    assert.equal(open().list("alice")[0]!.updateImage, undefined, "an older server must not suggest a downgrade");
    await assert.rejects(change(async () => undefined));
    const writes = fake.calls.slice(mark).filter(c => c.verb !== "get");
    assert.deepEqual(writes.map(c => c.verb), ["delete", "apply", "delete", "apply", "delete", "apply"]);
    assert.ok(writes.every(c => c.kind === "pod" && c.name === before.name));
  } finally { cleanup(); }
});

test("current pod, route, dedicated claims and runtime agree before a personal instance is identified", async t => {
  const { fake, entries, open, cleanup } = fixture();
  t.after(cleanup);
  const boxes = open();
  const { name, id } = await boxes.create("alice", "instance");
  const original = fake.pods.get(name)!;
  const service = fake.services.get(name)!;
  const policy = fake.policies.get(name)!;
  const work = fake.pvcs.get(name + "-work")!, config = fake.pvcs.get(name + "-config")!;
  const query = () => boxes.isolatedInstance(entries[0]!, "alice");
  assert.equal(await query(), undefined, "a ready condition and membership alone do not prove isolation");
  for (const obj of [original, service, policy, work, config]) obj.metadata.uid = "uid-" + obj.metadata.name;
  const running = { name: "box", ready: true, restartCount: 0, containerID: "container-1" };
  original.status!.containerStatuses = [running];
  fake.api.getNetworkPolicy = async key => fake.policies.get(key);
  fake.api.getSecretKeys = async key => Object.keys(fake.secrets.get(key)!.data);
  for (const claim of [work, config]) claim.spec.volumeName = "pv-" + claim.metadata.name;
  assert.equal(await query(), undefined, "ReadWriteOnce alone is node scoped");
  work.spec.accessModes = ["ReadWriteOncePod"];
  config.metadata.annotations = { "agentbox/isolated-for": "different" };
  assert.equal(await query(), undefined);
  config.metadata.annotations["agentbox/isolated-for"] = id;
  const first = await query();
  assert.ok(first);
  running.restartCount++;
  const second = await query();
  assert.ok(second && first !== second);
  const { spec } = original;
  const box = (spec.containers as Record<string, unknown>[])[0]!;
  for (const drift of [
    { hostNetwork: true }, { hostPID: true }, { automountServiceAccountToken: true }, { shareProcessNamespace: true },
    { initContainers: [box] }, { containers: [box, box] }, { volumes: [...spec.volumes as unknown[], { hostPath: { path: "/host" } }] },
    { containers: [{ ...box, env: [{ name: "AGENTBOX_HOST_ENABLED", value: "1" }] }] },
    { containers: [{ ...box, securityContext: { privileged: true } }] },
    { containers: [{ ...box, volumeMounts: [] }] }, { containers: [{ ...box, image: "unexpected" }] },
  ]) {
    fake.pods.set(name, { ...original, spec: { ...spec, ...drift } });
    assert.equal(await query(), undefined);
  }
  fake.pods.set(name, original);
  const getPod = fake.api.getPod;
  let count = 0;
  fake.api.getPod = async () => ++count === 1 ? original : { ...original, metadata: { ...original.metadata, uid: "replaced" } };
  assert.equal(await query(), undefined);
  fake.api.getPod = getPod;
  fake.api.getSecretKeys = async () => ["BOXD_TOKEN", "AGENTBOX_HOST_ENABLED"];
  assert.equal(await query(), undefined);
  fake.api.getSecretKeys = async () => ["BOXD_TOKEN"];
  assert.equal(await query(), second);
  fake.services.set(name, { ...service, spec: { ...service.spec, selector: {} } });
  assert.equal(await query(), undefined);
  fake.services.set(name, service);
  fake.policies.delete(name);
  assert.equal(await query(), undefined);
  fake.policies.set(name, policy);
  work.metadata.deletionTimestamp = new Date().toISOString();
  assert.equal(await query(), undefined);
});
