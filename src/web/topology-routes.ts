/**
 * Web routes for Organisation 3-Pivot Topology Console (INV-2782):
 *   Members <-> Sandboxes (personal + team shared) <-> Compute Machines
 *
 * Privacy boundary (INV-2782):
 *   - Admin (`admin`): sees full organisation topology, member quotas, team sandboxes, machine watermarks,
 *     and maintenance impact previews.
 *   - Regular member (`driver`): sees a redacted "Organisation Collaboration Map" — colleagues' names/teams,
 *     team shared sandboxes, their own sandboxes, and health of machines hosting sandboxes they may access.
 *     NEVER exposes other members' private personal sandboxes, private file paths, private skills, or local devices.
 */

import { teamGrant } from "../box/membership.ts";
import { apiError } from "./api-error.ts";

export interface TopologyMemberInput {
  id: string;
  name: string;
  role: string;
  active: boolean;
  teams: readonly string[];
}

export interface TopologySandboxInput {
  id: string;
  name: string;
  kind: "personal" | "team";
  state: "ready" | "starting" | "handing_over" | "stopped";
  machineId: string;
  machineLabel: string;
  backend: string;
  everyone?: boolean;
  ownerId?: string;
  ownerName?: string;
  memberIds: readonly string[];
  memberNames: readonly string[];
  agentNames: readonly string[];
  canAccess: boolean;
  needsHandover?: boolean;
}

export interface TopologyMachineInput {
  id: string;
  label: string;
  backend: string;
  status: "online" | "degraded" | "maintenance" | "offline";
  imageVersion?: string;
}

export interface TopologyRouteDeps {
  isOrganisation(): boolean;
  members(): readonly TopologyMemberInput[];
  sandboxes(caller: { admin: boolean; principalId?: string }): readonly TopologySandboxInput[];
  machines(): readonly TopologyMachineInput[];
}

export interface TopologyRouteContext {
  route: string;
  role: "admin" | "driver" | "viewer" | "none";
  principalId?: string;
  body(): Promise<Record<string, unknown>>;
  send(status: number, body: unknown): void;
  refusedAdmin(): boolean;
}

export function buildTopologyPayload(
  deps: TopologyRouteDeps,
  caller: { admin: boolean; principalId?: string },
) {
  const allMembers = deps.members();
  const allSandboxes = deps.sandboxes(caller);
  const allMachines = deps.machines();

  const visibleSandboxes = caller.admin
    ? allSandboxes
    // A member sees the boxes they may read and no other: a box shared by two others is theirs, whatever its kind (INV-2818).
    : allSandboxes.filter(sb => sb.canAccess);

  const visibleMachineIds = new Set(visibleSandboxes.map(sb => sb.machineId));
  const visibleMachines = caller.admin
    ? allMachines
    : allMachines.filter(m => visibleMachineIds.has(m.id));

  const membersOut = allMembers.map(member => {
    const mySandboxes = visibleSandboxes.filter(sb => sb.ownerId === member.id || sb.memberIds.includes(member.id));
    const personalSandboxes = caller.admin || member.id === caller.principalId
      ? mySandboxes.filter(sb => sb.kind === "personal").map(sb => ({ id: sb.id, name: sb.name, state: sb.state, machineLabel: sb.machineLabel, needsHandover: Boolean(sb.needsHandover) }))
      : [];
    const teamSandboxes = mySandboxes
      .filter(sb => sb.kind === "team")
      .map(sb => ({ id: sb.id, name: sb.name, state: sb.state, machineLabel: sb.machineLabel }));
    return {
      id: member.id,
      name: member.name,
      role: member.role,
      active: member.active,
      teams: [...member.teams],
      personalSandboxes,
      teamSandboxes,
    };
  });

  const sandboxesOut = visibleSandboxes.map(sb => ({
    id: sb.id,
    name: sb.name,
    kind: sb.kind, everyone: sb.everyone,
    state: sb.state,
    machineId: sb.machineId,
    machineLabel: sb.machineLabel,
    backend: sb.backend,
    ownerName: sb.kind === "team" || caller.admin || sb.ownerId === caller.principalId ? (sb.ownerName ?? "") : "",
    memberNames: sb.kind === "team" || caller.admin ? [...sb.memberNames] : [],
    agentNames: [...sb.agentNames],
    isMine: sb.ownerId === caller.principalId || sb.canAccess,
    needsHandover: caller.admin ? Boolean(sb.needsHandover) : false,
  }));

  const machinesOut = visibleMachines.map(machine => {
    const hosted = visibleSandboxes.filter(sb => sb.machineId === machine.id);
    const affectedMembers = [...new Set(hosted.flatMap(sb => (sb.ownerName ? [sb.ownerName] : sb.memberNames)).filter(Boolean))];
    return {
      id: machine.id,
      label: machine.label,
      backend: machine.backend,
      status: machine.status,
      imageVersion: machine.imageVersion ?? "",
      sandboxCount: hosted.length,
      affectedSandboxes: hosted.map(sb => ({ id: sb.id, name: sb.name, kind: sb.kind, state: sb.state })),
      affectedMembers: caller.admin ? affectedMembers : [],
    };
  });

  return {
    viewMode: caller.admin ? "admin" : "collaboration_map",
    isOrganisation: deps.isOrganisation(),
    summary: {
      memberCount: membersOut.length,
      sandboxCount: sandboxesOut.length,
      readySandboxes: sandboxesOut.filter(s => s.state === "ready").length,
      handingOverSandboxes: sandboxesOut.filter(s => s.state === "handing_over" || s.needsHandover).length,
      stoppedSandboxes: sandboxesOut.filter(s => s.state === "stopped").length,
      teamSandboxes: sandboxesOut.filter(s => s.kind === "team").length,
      machineCount: machinesOut.length,
    },
    members: membersOut,
    sandboxes: sandboxesOut,
    machines: machinesOut,
  };
}

export async function topologyRoute(deps: TopologyRouteDeps, ctx: TopologyRouteContext): Promise<boolean> {
  if (ctx.route !== "GET /api/org-topology" && ctx.route !== "POST /api/org-topology/machine-impact") return false;
  if (ctx.role === "none" || ctx.role === "viewer") {
    ctx.send(403, apiError("topology-denied"));
    return true;
  }
  const admin = ctx.role === "admin";

  if (ctx.route === "GET /api/org-topology") {
    ctx.send(200, buildTopologyPayload(deps, { admin, principalId: ctx.principalId }));
    return true;
  }

  // POST /api/org-topology/machine-impact (read-only blast-radius preview for Admin)
  if (ctx.refusedAdmin()) return true;
  const body = await ctx.body();
  const machineId = String(body.machineId ?? "").trim();
  const payload = buildTopologyPayload(deps, { admin: true, principalId: ctx.principalId });
  const machine = payload.machines.find(m => m.id === machineId);
  if (!machine) {
    ctx.send(404, apiError("topology-machine-not-found"));
    return true;
  }
  ctx.send(200, {
    machineId: machine.id,
    label: machine.label,
    affectedSandboxes: machine.affectedSandboxes,
    affectedMembers: machine.affectedMembers,
  });
  return true;
}

export function buildServerTopologyDeps(
  principals: { installation(): { mode: string }; list(): readonly { id: string; name?: string; role: string; active?: boolean }[] },
  registry: { listBoxes(): readonly { id: string; name: string; kind?: string; members: "everyone" | readonly string[] }[]; list(): readonly { id: string; profile: { name: string } }[]; boxOf(id: string): { id: string } },
  mayReadBox: (id: string) => boolean,
  kubernetes: boolean,
  statuses: () => readonly { id: string; connected: boolean }[],
): TopologyRouteDeps {
  const backend = () => (kubernetes ? "kubernetes" : "docker");
  return {
    isOrganisation: () => principals.installation().mode === "organisation",
    members: () => principals.list().map(p => ({ id: p.id, name: p.name || p.id, role: p.role, active: p.active !== false, teams: [] })),
    sandboxes: () => {
      const online = new Set(statuses().filter(s => s.connected).map(s => s.id));
      const pMap = new Map(principals.list().map(p => [p.id, p]));
      const allAgents = registry.list().map(a => ({ id: a.id, name: a.profile.name, boxId: registry.boxOf(a.id).id }));
      const be = backend();
      return registry.listBoxes().map(b => {
        const isTeam = teamGrant(b);
        const memberIds = b.members === "everyone" ? [...pMap.keys()] : [...b.members];
        const ownerId = !isTeam && memberIds.length === 1 ? memberIds[0] : undefined;
        const owner = ownerId ? pMap.get(ownerId) : undefined;
        const machineId = b.kind === "attached" ? `host:${b.id}` : `pool:${be}`;
        return {
          id: b.id, name: b.name, kind: isTeam ? "team" : "personal", everyone: b.members === "everyone",
          state: online.has(b.id) ? "ready" : "stopped",
          machineId, machineLabel: b.kind === "attached" ? b.name : be, backend: be,
          ownerId, ownerName: owner?.name || ownerId, memberIds,
          memberNames: memberIds.map(id => pMap.get(id)?.name || id),
          agentNames: allAgents.filter(a => a.boxId === b.id).map(a => a.name),
          canAccess: mayReadBox(b.id), needsHandover: Boolean(owner && owner.active === false),
        };
      });
    },
    machines: () => {
      const be = backend();
      const map = new Map<string, TopologyMachineInput>();
      map.set(`pool:${be}`, { id: `pool:${be}`, label: be, backend: be, status: "online" });
      for (const b of registry.listBoxes()) {
        if (b.kind === "attached") map.set(`host:${b.id}`, { id: `host:${b.id}`, label: b.name, backend: "attached", status: "online" });
      }
      return [...map.values()];
    },
  };
}
