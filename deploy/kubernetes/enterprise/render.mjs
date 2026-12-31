// Offline only. Render one stage to stdout. No cluster credentials or Secret values.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [stage, file] = process.argv.slice(2);
if (!["setup", "private", "pilot", "nginx"].includes(stage) || !file || process.argv.length !== 4)
  throw Error("Usage: node render.mjs setup|private|pilot|nginx site.json");
const site = JSON.parse(readFileSync(file, "utf8"));
const { release, host, proxyPeer, pilotUpstream, clients } = site;
const dns = s => typeof s === "string" && s.length <= 253 &&
  s.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part));
function address(s) {
  const [ip, bits, ...extra] = s.split("/");
  return !extra.length && isIPv4(ip) && (bits === undefined || /^([1-9]|[12][0-9]|3[0-2])$/.test(bits));
}
if (Object.keys(site).some(k => !["release", "host", "proxyPeer", "pilotUpstream", "clients"].includes(k)) ||
    typeof release !== "string" || !/^\d+\.\d+\.\d+$/.test(release) || !dns(host) || !host.includes(".") || isIPv4(host))
  throw Error("Expected a release tag, a DNS host and only the documented settings");
const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
if (stage === "pilot" || stage === "nginx") {
  if (!isIPv4(proxyPeer) || !(isIPv4(pilotUpstream) || dns(pilotUpstream)) ||
      typeof clients !== "string" || !(clients === "any" || clients.split(",").every(address)))
    throw Error("Check the direct proxy IPv4 address, upstream and allowed IPv4 clients");
}
if (stage === "nginx") {
  process.stdout.write(read("../pilot-nginx.conf.example").replaceAll("trial.example", host)
    .replaceAll("http://organisation-pilot:7780", "http://" + pilotUpstream + ":7780"));
} else {
  const dir = mkdtempSync(join(tmpdir(), "enterprise-"));
  try {
    const resources = [];
    function add(name, content) {
      writeFileSync(join(dir, name), content);
      resources.push(name);
    }
    for (const name of ["namespace.yaml", "rbac.yaml", "organisation.yaml"])
      add(name, read("../" + name).replaceAll("REPLACE_WITH_RELEASE_TAG", release).replaceAll("REPLACE_WITH_PUBLIC_HOST", host));
    const patches = [{ patch: read("storage.yaml") }];
    if (stage === "setup") {
      add("setup.yaml", read("setup.yaml").replaceAll("REPLACE_WITH_RELEASE_TAG", release));
    }
    if (stage === "pilot") {
      add("pilot.yaml", read("pilot.yaml").replace("PROXY_PEER", proxyPeer));
      const env = Object.entries({
        AGENTBOX_EXPOSURE: "public",
        AGENTBOX_TRUSTED_PROXIES: proxyPeer,
        AGENTBOX_PILOT_CLIENTS: clients,
        AGENTBOX_PILOT_DINGTALK_CHANNEL: "dingtalk"
      }).map(([name, value]) => ({ name, value }));
      patches.push({ patch: JSON.stringify({
        apiVersion: "apps/v1", kind: "Deployment",
        metadata: { name: "agentbox-organisation", namespace: "agentbox" },
        spec: { template: { spec: { containers: [{ name: "web", env }] } } }
      }) });
    }
    writeFileSync(join(dir, "kustomization.yaml"), JSON.stringify({
      apiVersion: "kustomize.config.k8s.io/v1beta1", kind: "Kustomization", resources, patches,
      replicas: [{ name: "agentbox-organisation", count: stage === "setup" ? 0 : 1 }]
    }));
    process.stdout.write(execFileSync("kubectl", ["kustomize", dir]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
