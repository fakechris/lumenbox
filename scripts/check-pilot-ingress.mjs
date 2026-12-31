/** Offline check for the reference, single-organisation namespace. Reads a Kubernetes List on stdin.
 * Never calls the cluster or prints resource contents. Unknown layouts need manual review. */
import { readFileSync } from "node:fs";

const [host, namespace, controller] = process.argv.slice(2);
const app = "app.kubernetes.io/name";
const pilot = "organisation-pilot", internal = "agentbox-organisation";
const check = (ok, message) => {
  if (!ok) throw new Error(message);
};
const labels = { [app]: internal, "agentbox/role": "control" };
const matches = selector => Object.entries(selector ?? {}).every(([key, value]) => labels[key] === value);

function verify(items) {
  check(Array.isArray(items) && items.length, "Expected a nonempty Kubernetes List.");
  const services = new Set();
  const names = new Set();
  for (const item of items) {
    const name = item.metadata.name;
    check(name && item.metadata.namespace === namespace, "Use one namespace with explicit resource names.");
    const key = item.kind + "/" + name;
    check(!names.has(key), "Duplicate resource in input.");
    names.add(key);
    check(["Ingress", "Service", "NetworkPolicy"].includes(item.kind), "Supply only Services, Ingresses and NetworkPolicies.");
    if (item.kind !== "Service") continue;
    const { selector, type, externalIPs, ports } = item.spec;
    if (![pilot, internal].includes(name) && selector && !matches(selector)) continue;
    check(selector?.[app] === internal && matches(selector), "Unknown or ambiguous Service selector.");
    check(name === pilot || name === internal, "Additional Service selects the organisation.");
    check((type ?? "ClusterIP") === "ClusterIP" && !externalIPs?.length, "Organisation Services must stay private ClusterIP.");
    const port = ports?.[0], number = name === pilot ? 7780 : 7777;
    check(ports?.length === 1 && port.port === number && (port.protocol ?? "TCP") === "TCP" && !port.nodePort
      && ((port.targetPort ?? port.port) === number || (name === internal && port.targetPort === "web")), "Unexpected organisation Service port or target.");
    services.add(name);
  }
  check(services.has(pilot) && services.has(internal), "Both pilot and internal Services are required.");
  let routes = 0, proxyAllowed = false, boxesAllowed = false;
  for (const { kind, spec } of items) {
    if (kind === "Ingress") {
      check(!spec.defaultBackend && spec.rules?.length, "Default or missing Ingress backend requires review.");
      for (const rule of spec.rules) {
        check(rule.host && !rule.host.includes("*") && rule.http?.paths?.length, "Use explicit Ingress hosts and paths.");
        for (const path of rule.http.paths) {
          const service = path.backend?.service;
          check(service?.name && service.name !== internal, "Internal Service or unsupported Ingress backend.");
          if (rule.host !== host && service.name !== pilot) continue;
          check(rule.host === host && service.name === pilot && service.port?.number === 7780
            && path.path === "/" && path.pathType === "Prefix", "Require one root Prefix on the pilot host to port 7780.");
          check(spec.tls?.some(t => t.hosts?.includes(host) && t.secretName), "Missing explicit TLS configuration for pilot host.");
          routes++;
        }
      }
    }
    if (kind !== "NetworkPolicy" || !matches(spec.podSelector?.matchLabels)) continue;
    if (spec.policyTypes && !spec.policyTypes.includes("Ingress")) continue;
    check(spec.podSelector && !spec.podSelector.matchExpressions?.length, "Review unsupported policy selector.");
    for (const rule of spec.ingress ?? []) {
      check(rule.from?.length && rule.ports?.length, "Unrestricted ingress peer or port.");
      for (const port of rule.ports) for (const peer of rule.from) {
        check(!peer.ipBlock && !port.endPort && (port.protocol ?? "TCP") === "TCP", "Unexpected ingress range or protocol.");
        if (port.port === 7780) {
          check(peer.namespaceSelector?.matchLabels?.["kubernetes.io/metadata.name"] === controller
            && peer.podSelector?.matchLabels?.[app] === "ingress-nginx"
            && peer.podSelector.matchLabels["app.kubernetes.io/component"] === "controller",
          "Only the named ingress controller may reach the pilot port.");
          proxyAllowed = true;
        } else {
          check(port.port === 7777 && !peer.namespaceSelector
            && peer.podSelector?.matchExpressions?.some(e => e.key === "agentbox/box" && e.operator === "Exists"),
          "Only same-namespace box pods may reach the internal port.");
          boxesAllowed = true;
        }
      }
    }
  }
  check(routes === 1, "Expected one TLS route for the pilot.");
  check(proxyAllowed && boxesAllowed, "Require separate controller and box NetworkPolicy rules.");
}

try {
  check(host && namespace && controller && host === new URL("https://" + host).hostname && host.includes("."),
    "Usage: node scripts/check-pilot-ingress.mjs <hostname> <namespace> <controller-namespace> < resources.json");
  const list = JSON.parse(readFileSync(0, "utf8"));
  check(list.kind === "List", "Expected a Kubernetes List.");
  verify(list.items);
  console.log("Pilot manifest checks passed. Runtime network enforcement and proxy headers still require verification.");
} catch (error) {
  console.error(error.constructor === Error ? error.message : "Invalid or unsupported Kubernetes input.");
  process.exitCode = 1;
}
