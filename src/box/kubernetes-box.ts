/**
 * An organisation installation's boxes as pods (INV-1692, docs/36 Scene 4).
 *
 * A server installation provisions boxes one at a time — today the personal boxes members take
 * within quota — through the `PersonalBoxDriver` seam that `PersonalDocker` also fills. This is the
 * Kubernetes filling, keyed per *box*: one box record, one pod, its own two volumes, its own
 * Secret with its own token, its own NetworkPolicy. It reuses the control plane's `KubeBoxes` for
 * everything a box is in a cluster; the only thing decided here is the key and the labels.
 *
 * Membership is not decided here either: the box entry the installation attaches carries
 * `members`, and the registry's membership is the authority (docs/22 inner door). A pod's labels
 * name its box and owner by hash, for an operator's kubectl, never for access.
 *
 * The orchestrator reaches a box at its Service DNS, so a server using this backend runs in the
 * cluster, in a pod labelled `agentbox/role=control` — the one label a box's policy admits.
 */

import { browserPublicKey } from "./browser-key.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { boxBackendFromEnvironment } from "../config.ts";
import { BoxStartError, KubeBoxes, type KubeBoxPlacement, type VolumeName } from "../control/kube-box.ts";
import { kubeApiFromEnvironment, KubernetesError, type KubeApi } from "../control/kube-client.ts";
import { DEFAULT_NAMESPACE } from "../control/kubernetes.ts";
import { type AllocationDecision, staticDecision } from "../control/policy.ts";
import { PersonalBoxStartError, type PersonalBoxDriver, type PersonalBoxRecord, type RecoveredBox } from "../host/personal-boxes.ts";
import { applyUpdate } from "./box-update.ts";
import { RecreateRefusedError } from "./docker-error.ts";
import { defaultBoxImage } from "./docker.ts";
import { PersonalDocker } from "./personal.ts";

const BOX_LABEL = "agentbox/box";
const OWNER_LABEL = "agentbox/owner";

/**
 * The agent's files and settings. No hostd: this server is the orchestrator, outside the box, and the
 * box's entrypoint writes the hostd path only when it runs one inside (INV-2349).
 */
export const BOX_VOLUMES: readonly VolumeName[] = ["work", "config"];

function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

export interface KubernetesBoxDriverOptions {
  approvalKey?: () => string;
  boxes: KubeBoxes;
  /** Pinned: the image a box is created with is the image it is recovered with. */
  image: string;
  decision: AllocationDecision;
  log?: (line: string) => void;
}

function startFailure(error: KubernetesError): PersonalBoxStartError {
  const detail = error.message.replace(/\s+/g, " ").trim().slice(0, 500);
  if (error instanceof BoxStartError) {
    return new PersonalBoxStartError(detail, error.reason, "Ask an administrator to check the pod's scheduling and container status, then retry.");
  }
  // A ResourceQuota refuses with 403 too, before RBAC could be the reason: "exceeded quota" when
  // the namespace is full, "failed quota: <name>: must specify limits.cpu" when the quota covers a
  // resource the box pod does not declare (INV-2081).
  if (/exceeded quota/i.test(detail)) {
    return new PersonalBoxStartError(detail, "ResourceQuota", "Ask an administrator to free or increase namespace capacity, then retry.");
  }
  if (/failed quota|must specify (limits|requests)/i.test(detail)) {
    return new PersonalBoxStartError(
      detail,
      "ResourceQuota",
      "The namespace's ResourceQuota needs a resource limit or request the box does not set. Ask an administrator to add a LimitRange default for it, then retry.",
    );
  }
  // A LimitRange refuses with 403: "maximum memory usage per Container is 8Gi, but limit is 65Gi".
  if (/(maximum|minimum) \S+ usage per (container|pod)|limit to request ratio/i.test(detail)) {
    return new PersonalBoxStartError(
      detail,
      "LimitRange",
      "The box's CPU or memory is outside the namespace's LimitRange. Ask an administrator to align the LimitRange and the box's resources, then retry.",
    );
  }
  if (/admission|webhook|violates podsecurity/i.test(detail) || error.status === 422) {
    return new PersonalBoxStartError(detail, "AdmissionDenied", "Ask an administrator to check the cluster admission policy, then retry.");
  }
  if (error.status === 401 || error.status === 403) {
    return new PersonalBoxStartError(detail, "RBAC", "Ask an administrator to check the server's ServiceAccount and namespace permissions, then retry.");
  }
  return new PersonalBoxStartError(detail, "KubernetesError", "Ask an administrator to check the Kubernetes API, then retry.");
}

export class KubernetesBoxDriver implements PersonalBoxDriver {
  constructor(private readonly options: KubernetesBoxDriverOptions) {}

  relayEndpoint(record: PersonalBoxRecord): string { return this.options.boxes.boxdUrlFor(record.name); }

  async isolatedInstance(record: PersonalBoxRecord, endpoint: string): Promise<string | undefined> {
    if (!record.image || record.image !== this.image) return;
    return this.options.boxes.isolatedInstance(this.placement(record, ""), record.id, endpoint);
  }

  get image(): string { return this.options.image; }
  /** The memory each box is placed with: the allocator's decision, the one number an estimate multiplies (INV-2220). */
  get memoryRequest(): string { return this.options.decision.resources.memoryRequest; }

  /** One box record, one placement. The pod's name is the record's name — the container's under Docker. */
  placement(record: PersonalBoxRecord, token = readFileSync(record.tokenFile, "utf8").trim()): KubeBoxPlacement {
    return {
      name: record.name,
      owner: { [BOX_LABEL]: shortHash(record.id), [OWNER_LABEL]: shortHash(record.owner) },
      spec: { image: this.options.image },
      tokens: { box: token, browserApprovalKey: this.options.approvalKey?.() },
      decision: this.options.decision,
    };
  }

  /** The installation's private sites for the browser, at the cluster's network (KubeBoxes `applyBrowserSites`, INV-2368). */
  allowBrowserSites(sites: readonly string[]): Promise<void> {
    return this.options.boxes.applyBrowserSites(sites);
  }

  async upgrade(record: PersonalBoxRecord, hooks: import("../host/personal-boxes.ts").BoxUpgrade) {
    const { boxes } = this.options, placement = this.placement(record);
    const previous = record.image!, target = this.image;
    let attempted = false, expected = target;
    const result = await applyUpdate({
      state: async () => {
        const live = await boxes.locate(record.name);
        if (!attempted && (!live?.running || live.image !== previous)) throw new Error("Sandbox image changed. Refresh before updating.");
        return { expectedRef: target, runningRef: live?.image, runningId: live?.running ? live.image : undefined,
          available: previous !== target, needsPull: true };
      },
      busy: async () => [], // Checked at the last possible moment, just before removing the pod.
      recreate: async rollback => {
        expected = rollback ?? target;
        try {
          await boxes.replacePod({ ...placement, spec: { ...placement.spec, image: expected } }, rollback ? target : previous,
            rollback ? undefined : async () => { await hooks.beforeRemove(); attempted = true; });
        } catch (error) {
          if (!attempted) throw new RecreateRefusedError(error instanceof Error ? error.message : "Update refused.");
          throw error;
        }
        return { state: "running", containerName: record.name };
      },
      verify: async () => {
        const live = await boxes.locate(record.name);
        if (!live?.running || live.image !== expected) return "The selected image did not become ready.";
        return hooks.verify();
      },
      onOutput: () => {},
    });
    // A rejected deletion can leave the healthy original in place. Keep its
    // record usable and give the operator the same outcome as a rollback.
    if (attempted && result.outcome === "failed") {
      const live = await boxes.locate(record.name).catch(() => undefined);
      if (live?.running && live.image === previous && !await hooks.verify().catch(() => "unreachable"))
        return { outcome: "rolled_back" as const, detail: "The previous image is still running." };
    }
    return result;
  }

  async start(record: PersonalBoxRecord): Promise<string> {
    const placement = this.placement(record);
    try {
      return (await this.options.boxes.create(placement)).boxdUrl;
    } catch (error) {
      if (!(error instanceof KubernetesError)) throw error;
      const failure = startFailure(error);
      this.options.log?.(`personal box ${record.name}: start failed (${failure.reason}): ${failure.message}`);
      throw failure;
    }
  }

  /**
   * The box's Secret, re-written from its token file after a rotation saved a new one there, so a pod
   * re-created later starts with the token the host holds. Called only once the box accepts the new
   * token and the host holds it (src/box/token-rotation.ts), which is the order that keeps the box
   * and the host agreeing through a crash at any step: a pod that restarts before this still accepts
   * the new token from its config volume (src/boxd/token-store.ts); one that starts after it boots with it.
   */
  async keepToken(record: PersonalBoxRecord): Promise<void> {
    await this.options.boxes.applySecret(this.placement(record));
  }

  podStatus(name: string) {
    return this.options.boxes.podStatus(name);
  }

  /** Keep the data: pod and Service go, volumes and Secret stay. Delete it: everything goes. */
  async remove(record: PersonalBoxRecord, deleteData: boolean): Promise<void> {
    if (deleteData) await this.options.boxes.destroy(record.name);
    else await this.options.boxes.stop(record.name);
  }

  /**
   * After a server restart: a ready box whose pod is missing (node lost, evicted, deleted while
   * the server was down) is recreated from its stored token onto its surviving volumes, and so is one
   * still terminating once it has gone. A running pod launched from another configuration is
   * reported as drifted, never rebuilt on its own — that is a person's decision (INV-712).
   */
  async recover(record: PersonalBoxRecord): Promise<RecoveredBox> {
    const placement = this.placement(record);
    const found = await this.options.boxes.locate(record.name);
    if (found === undefined) return { state: "gone", drifted: false, reason: "Gone" };
    const drifted = found.digest !== undefined && found.digest !== this.options.boxes.digestOf(placement);
    if (found.running) return { state: "running", drifted, endpoint: found.boxdUrl, ...(found.image ? { image: found.image } : {}) };
    // Deleted just before this server started: not a running box on another configuration but one
    // still going away. restart waits (bounded) for the name to free, then re-creates it (INV-2895).
    if (found.terminating) this.options.log?.(`personal box ${record.name}: terminating, waiting for it to go before re-creating it`);
    try {
      await this.options.boxes.restart(placement);
    } catch (error) {
      return { state: "failed", drifted, reason: error instanceof BoxStartError ? error.reason : "RestartFailed" };
    }
    // The record the page reads must say which image the box is actually on: a rebuild that leaves
    // the old image there made an upgraded installation look un-upgraded until a second restart
    // (INV-2903), and reported the upgrade itself as drift on the next recovery.
    return { state: "restarted", drifted: false, endpoint: found.boxdUrl, image: placement.spec.image };
  }
}

/**
 * The driver a server's provisioned boxes use. The desktop installation is the owner's own
 * machine and its boxes are its own Docker's — never a cluster (route B, INV-1687).
 */
export function provisionedBoxDriver(desktop: boolean, inject: { approvalKey?: () => string; api?: KubeApi; env?: NodeJS.ProcessEnv; log?: (line: string) => void } = {}): PersonalBoxDriver {
  const settings = boxBackendFromEnvironment(inject.env);
  if (settings.backend === "docker") return new PersonalDocker();
  if (desktop) throw new Error("AGENTBOX_BOX_BACKEND=kubernetes is for a server installation; the desktop app's boxes run on this machine's Docker.");
  const namespace = settings.namespace ?? DEFAULT_NAMESPACE;
  const image = defaultBoxImage();
  const boxes = new KubeBoxes({
    api: inject.api ?? kubeApiFromEnvironment(namespace),
    namespace,
    defaultImage: () => image,
    volumes: BOX_VOLUMES,
    ...(settings.storageClassName !== undefined ? { storageClassName: settings.storageClassName } : {}),
    ...(settings.imagePullPolicy !== undefined ? { imagePullPolicy: settings.imagePullPolicy } : {}),
    // What PersonalDocker gives the same box: a desktop of this size, boxd only — the orchestrator
    // is this server, outside the box.
    fixedEnv: { DISPLAY_WIDTH: "1280", DISPLAY_HEIGHT: "800" },
  });
  return new KubernetesBoxDriver({
    boxes,
    image,
    log: inject.log, approvalKey: inject.approvalKey ?? browserPublicKey,
    decision: staticDecision({ ...(settings.memory ? { memory: settings.memory } : {}), ...(settings.storage ? { storage: settings.storage } : {}) }),
  });
}
