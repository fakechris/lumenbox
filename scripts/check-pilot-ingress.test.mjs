import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./check-pilot-ingress.mjs", import.meta.url));
const host = "trial.example", controller = "proxy", namespace = "test";
const app = "app.kubernetes.io/name", name = "agentbox-organisation";
const selector = { [app]: name };
const resource = (kind, id, spec) => ({ kind, metadata: { name: id, namespace }, spec });
function example() {
  const service = (id, port, targetPort) => resource("Service", id, { selector, ports: [{ port, targetPort }] });
  const ingress = resource("Ingress", "edge", {
    tls: [{ hosts: [host], secretName: "example" }],
    rules: [{ host, http: { paths: [{ path: "/", pathType: "Prefix", backend: { service: { name: "organisation-pilot", port: { number: 7780 } } } }] } }],
  });
  const policy = resource("NetworkPolicy", "isolate", { podSelector: { matchLabels: selector }, ingress: [
    { ports: [{ port: 7780 }], from: [{
      namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": controller } },
      podSelector: { matchLabels: { [app]: "ingress-nginx", "app.kubernetes.io/component": "controller" } },
    }] },
    { ports: [{ port: 7777 }], from: [{ podSelector: { matchExpressions: [{ key: "agentbox/box", operator: "Exists" }] } }] },
  ] });
  return [service(name, 7777, "web"), service("organisation-pilot", 7780, 7780), ingress, policy];
}
const run = items => spawnSync(process.execPath, [script, host, namespace, controller], {
  input: JSON.stringify({ kind: "List", items }), encoding: "utf8",
});

test("offline pilot check requires separate routing and accounts for additive policy grants", () => {
  const good = run(example());
  assert.equal(good.status, 0, good.stderr);
  for (const change of [
    items => { items[0].spec.type = "NodePort"; },
    items => { items[1].spec.ports[0].targetPort = 7777; },
    items => { items[2].spec.rules[0].http.paths[0].backend.service.name = name; },
    items => { items[2].spec.tls = []; },
    items => { items[2].spec.rules[0].host = "*.example"; },
    items => { items[3].spec.ingress[0].ports[0].port = 7777; },
    items => { items[3].spec.ingress[1].from[0].namespaceSelector = {}; },
    items => items.push(resource("NetworkPolicy", "another", { podSelector: {}, ingress: [{}] })),
    items => items.push(resource("Service", "legacy", { selector, ports: [{ port: 80, targetPort: 7777 }] })),
    items => items.pop(),
  ]) {
    const items = example();
    change(items);
    assert.equal(run(items).status, 1, String(change));
  }
});
