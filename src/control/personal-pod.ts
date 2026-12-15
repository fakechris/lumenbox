import { isDeepStrictEqual as same } from "node:util";
import type { KubeApi, KubeObjectMeta, KubePod, KubePvc } from "./kube-client.ts";
import type { KubeBoxes } from "./kube-box.ts";
import { BOXD_PORT } from "../protocol/index.ts";

/** ReadWriteOnce can be mounted by several pods on one node. For that layout the storage
 * administrator must explicitly attest dedicated use on each PVC. The allocator never sets it. */
function dedicated(claim: KubePvc, boxId: string) {
  const modes = claim.spec.accessModes;
  return !!claim.spec.volumeName && (same(modes, ["ReadWriteOncePod"]) ||
    (same(modes, ["ReadWriteOnce"]) && claim.metadata.annotations?.["agentbox/isolated-for"] === boxId));
}

function running(pod: KubePod, template: KubePod) {
  const { spec, status } = pod;
  const box = Array.isArray(spec.containers) && spec.containers.length === 1 ? spec.containers[0] : undefined;
  const desired = Array.isArray(template.spec.containers) ? template.spec.containers[0] : undefined;
  const current = status?.containerStatuses?.[0];
  return status?.phase === "Running" && status.conditions?.some(c => c.type === "Ready" && c.status === "True") &&
    status.containerStatuses?.length === 1 && current?.name === "box" && current.ready && current.containerID &&
    Number.isSafeInteger(current.restartCount) && !spec.hostIPC && !spec.hostPID && !spec.hostNetwork &&
    !spec.shareProcessNamespace && !spec.initContainers && !spec.ephemeralContainers &&
    spec.automountServiceAccountToken === false && spec.enableServiceLinks === false &&
    same(spec.volumes, template.spec.volumes) && box?.name === "box" && box.image === desired.image &&
    !box.command && !box.args && !box.lifecycle && !box.volumeDevices &&
    !box.securityContext?.privileged && !box.securityContext?.capabilities?.add?.length &&
    !box.ports?.some((port: { hostPort?: number }) => port.hostPort) &&
    same(box.envFrom, desired.envFrom) && same(box.env ?? [], desired.env ?? []) &&
    !box.env?.some((item: { name: string }) => item.name === "AGENTBOX_HOST_ENABLED") &&
    same(box.volumeMounts, desired.volumeMounts);
}

/** Only named reads under the allocator's existing RBAC. As for normal routing, the cluster
 * administrator controls label assignment, service routing, policy enforcement and backing storage. */
export async function personalPodInstance(api: KubeApi, boxId: string, expected: ReturnType<KubeBoxes["manifests"]>): Promise<string | undefined> {
  const { name, labels } = expected.pod.metadata;
  const matches = (meta: KubeObjectMeta, target = name) => meta.name === target && meta.uid && !meta.deletionTimestamp &&
    Object.entries(labels!).every(([label, value]) => meta.labels?.[label] === value);
  if (!api.getNetworkPolicy || !api.getSecretKeys) return;
  const pod = await api.getPod(name);
  if (!pod || !matches(pod.metadata) || !running(pod, expected.pod)) return;
  const [work, config, service, policy, keys] = await Promise.all([
    api.getPvc(name + "-work"), api.getPvc(name + "-config"), api.getService(name), api.getNetworkPolicy(name), api.getSecretKeys(name + "-tokens"),
  ]);
  if (!work || !config || !service || !policy || !keys?.includes("BOXD_TOKEN") ||
      keys.some(key => key !== "BOXD_TOKEN" && key !== "BOXD_BROWSER_APPROVAL_KEY")) return;
  if (!matches(work.metadata, name + "-work") || !matches(config.metadata, name + "-config") ||
      !dedicated(work, boxId) || !dedicated(config, boxId) || work.spec.volumeName === config.spec.volumeName) return;
  if (!matches(service.metadata) || service.spec.type !== "ClusterIP" || !same(service.spec.selector, expected.service.spec.selector)) return;
  const ports = service.spec.ports;
  if (!Array.isArray(ports) || ports.filter(p => p.port === BOXD_PORT && (p.protocol ?? "TCP") === "TCP").length !== 1 ||
      !ports.some(p => p.port === BOXD_PORT && (p.protocol ?? "TCP") === "TCP" && p.targetPort === BOXD_PORT)) return;
  if (!matches(policy.metadata) || !same(policy.spec, expected.networkPolicy.spec)) return;
  const latest = await api.getPod(name);
  if (!latest || latest.metadata.uid !== pod.metadata.uid || !matches(latest.metadata) || !running(latest, expected.pod)) return;
  const current = latest.status!.containerStatuses![0]!;
  const prior = pod.status!.containerStatuses![0]!;
  if (current.containerID !== prior.containerID || current.restartCount !== prior.restartCount) return;
  return JSON.stringify(["kube", pod.metadata.uid, current.containerID, current.restartCount, service.metadata.uid, work.metadata.uid, config.metadata.uid]);
}
