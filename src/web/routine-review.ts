import { outcomeFacts } from "../host/review-facts.ts";
import type { Orchestrator } from "../host/orchestrator.ts";
import { routineOutboundForHost, type RoutineOutboundBridge } from "../host/routine-outbound.ts";
import { approveRoutineRoute, routineContentHash, type RoutineGrantLedger } from "../host/routine-grants.ts";
import { processOf } from "../host/routine-process.ts";
import { parseSkillFile } from "../host/skills.ts";
import { failedRun, sameRevision } from "../host/routine-learning.ts";
import { compareRoutine, replayPair, type Sample } from "../host/routine-replay.ts";
import { redactText } from "../host/secret-redaction.ts";
import type { Scheduler } from "../host/schedule.ts";
import { apiError } from "./api-error.ts";

type ReviewDeps = {
  results?: (slug: string) => import("../host/routine-resolve.ts").RoutineResultRecord[];
  person: () => string | undefined;
  signedIn?: () => string | undefined;
  grants?: Pick<RoutineGrantLedger, "activeProof" | "approve" | "unverifiable">;
  owner: (agent: string) => string | undefined;
  allowed: (agent: string, box: string) => boolean;
  refresh?: (boxId: string, slug: string) => Promise<Pick<import("../host/skills.ts").Skill, "outbound"> | undefined>;
  resolve: RoutineOutboundBridge["resolve"];
  entries: (agent: string, conversation: string) => readonly unknown[];
  draft: (agent: string, text: string, by: string) => Promise<string>;
  revoke: (slug: string, agent: string, by: string) => void;
};
type Ticket = { by: string; version: string; fingerprint: string; ticket: string; text: string; evidence: string; samples: string[] };
const proposals = new WeakMap<Scheduler, Map<string, Ticket>>();

export function reviewDeps(host: Orchestrator, person: ReviewDeps["person"], owner: ReviewDeps["owner"], allowed: ReviewDeps["allowed"], signedIn: ReviewDeps["person"]): ReviewDeps {
  return {
    results: slug => host.routineResults.list({ slug }),
    person, owner, allowed, signedIn, grants: host.routineGrants, resolve: routineOutboundForHost(host, {}).resolve,
    refresh: async (boxId, slug) => (await host.skillsFor(boxId).refresh(true)).skills.find(skill => skill.slug === slug),
    entries: (agent, conversation) => host.registry.readAllContextTranscripts(agent, conversation),
    draft: (agent, text, by) => host.draftText(agent, text, { userId: by }),
    revoke: (slug, agent, by) => { host.routineGrants.revoke(slug, by, "Routine revision changed", agent); },
  };
}

export async function routineReview(scheduler: Scheduler, body: Record<string, unknown>, deps: ReviewDeps) {
  const denied = { status: 403, body: apiError("routine-review-access") };
  const stale = { status: 409, body: apiError("routine-review-stale") };
  const { slug, boxId, action } = body;
  const by = deps.person();
  if (!by || typeof slug !== "string" || typeof boxId !== "string" || !boxId || !slug) return denied;
  const key = scheduler.keyOf({ slug, boxId });
  const row = (await scheduler.status({ includeListeners: true })).find(r => r.slug === slug && r.boxId === boxId);
  const routes = action === "routes" || action === "grantRoute" || action === "releaseRoutes";
  const previewOnly = !row?.process;
  if (!row || (routes ? !row.hostOutbound || deps.signedIn?.() !== by :
    previewOnly && action !== "inspect" && action !== "compare")) return denied;
  const runner = scheduler.runnerDecision({ slug, boxId, ...(row.agent ? { runAs: row.agent } : {}) });
  const agent = runner.agent;
  if (!agent || runner.reason) return denied;
  const allowed = () => deps.person() === by && deps.owner(agent) === by && deps.allowed(agent, boxId);
  if (!allowed()) return denied;
  // Replace any cached declaration before release. A failed refresh may still
  // return the previous catalog, so also compare it with the verified files.
  const cached = routes ? await deps.refresh?.(boxId, slug) : undefined;
  const live = await deps.resolve(slug, agent);
  if (!allowed()) return denied;
  // An explicit owner decision about the declared route. No command or message is
  // reconstructed, dispatched or replayed, even if a matching draft is waiting.
  if (routes) {
    if (deps.signedIn?.() !== by || !deps.grants) return denied;
    if (!live?.contentHash || live.unverified || live.slug !== slug || live.boxId !== boxId ||
        row.historyUnavailable || scheduler.revisions.unavailable) return stale;
    const file = live.files["SKILL.md"];
    if (!file || (deps.refresh && (!cached || !!cached.outbound?.length !== !!live.declared?.length))) return stale;
    const runAs = parseSkillFile(file).meta.agent?.trim() || undefined;
    const verified = scheduler.runnerDecision({ slug, boxId, runAs });
    if (verified.reason || verified.agent !== agent || !allowed()) return stale;
    const contentHash = live.contentHash;
    if (!live.declared?.length) {
      const binding = scheduler.routes.active(key);
      if (!binding) return stale;
      if (action === "routes") return { status: 200, body: { agent, contentHash, binding, routes: [] } };
      if (action !== "releaseRoutes" || body.binding !== binding || body.agent !== agent ||
          body.contentHash !== contentHash || scheduler.inFlight(key)) return stale;
      deps.revoke(slug, agent, by);
      return scheduler.routes.release(key, binding, by, agent, contentHash)
        ? { status: 200, body: { released: true } } : stale;
    }
    if (action === "releaseRoutes") return stale;
    if (action === "routes") return { status: 200, body: { agent, contentHash, routes: live.declared } };
    const selected = live.declared.find(d => d.action === body.operation && d.channel === body.channel && d.target === body.target);
    if (body.agent !== agent || body.contentHash !== contentHash || !selected || scheduler.inFlight(key)) return stale;
    if (deps.grants.unverifiable() !== undefined) return { status: 409, body: apiError("routine-grants-unverified") };
    approveRoutineRoute(deps.grants, agent, { slug, contentHash, declaration: selected }, "user:" + by);
    return { status: 200, body: { granted: true } };
  }
  const file = live?.files["SKILL.md"];
  const revision = row.process?.revision;
  if (!live?.contentHash || live.unverified || live.slug !== slug || live.boxId !== boxId || !file || processOf(parseSkillFile(file)).process?.revision !== revision) return stale;
  const base = routineContentHash(live.files);
  const scope = { key, agent, base }, revisions = scheduler.revisions;
  const version = revisions.head(scope), history = revisions.history(scope);
  const current = history.at(-1)?.text ?? "";
  const pending = proposals.get(scheduler) ?? new Map<string, Ticket>();
  proposals.set(scheduler, pending);
  const identity = JSON.stringify(scope);
  if (action === "approve" || action === "rollback") {
    if (scheduler.inFlight(key) || body.version !== version) return stale;
    const offer = pending.get(identity);
    if (action === "approve" && (!offer || offer.by !== by || offer.ticket !== body.ticket ||
      offer.fingerprint !== live.contentHash || offer.version !== version)) return stale;
    const previous = revisions.previous(scope);
    if (action === "rollback" && (!previous || body.restore !== previous)) return stale;
    // No await between the final authority/version checks and activation. Revoke first so a failed write stays conservative.
    deps.revoke(slug, agent, by);
    const decision = revisions.change(scope, version, by, action === "rollback" ? { restore: previous! } :
      { text: offer!.text, evidence: offer!.evidence, samples: offer!.samples });
    if (!decision) return stale;
    pending.delete(identity);
    return { status: 200, body: { version: decision.id } };
  }
  const runs = scheduler.reviewRuns(key).filter(r => sameRevision(r, scope, version));
  let failure: Sample | undefined, control: Sample | undefined;
  for (const conversation of new Set(runs.filter(failedRun).map(r => r.conversation))) {
    const entries = conversation ? deps.entries(agent, conversation) : [];
    const pair = replayPair(runs.filter(r => r.conversation === conversation), entries, current, redactText);
    if (!failure || (!failure.frozen && pair.failure?.frozen)) failure = pair.failure;
    if (pair.control) {
      ({ failure, control } = pair);
      break;
    }
  }
  // Retrospective context only. Never put actual outcomes into either frozen replay.
  if (failure || control) {
    let results: ReturnType<NonNullable<ReviewDeps["results"]>> | undefined;
    try { results = deps.results?.(slug); } catch { /* Keep the original replay available without optional evidence. */ }
    for (const sample of [failure, control]) {
      if (!sample) continue;
      const origin = runs.find(r => r.run === sample.observed.run && r.source?.messageId === sample.observed.message)?.source;
      if (origin && results) sample.observed.followup = outcomeFacts(origin, agent, slug, results, history, version);
    }
  }
  const view = { previewOnly, version, current, previous: revisions.previous(scope), inactive: revisions.inactive(scope), history: history.slice(-10), failed: failure?.observed.run, control: control?.observed.run,
    ...(failure ? { failure: failure.observed } : {}) };
  if (action === "inspect") return { status: 200, body: view };
  if (action !== "compare" || version !== body.version || !failure || !control || body.failed !== view.failed || body.control !== view.control) return stale;
  try {
    const report = await compareRoutine(async prompt => {
      if (!allowed() || revisions.head(scope) !== version) throw new Error("Review changed");
      return redactText(await deps.draft(agent, prompt, by));
    }, redactText(file), current, failure, control, live.dir + "/SKILL.md");
    if (!allowed() || revisions.head(scope) !== version) return stale;
    if (previewOnly) return { status: 200, body: { ...view, proposal: report.proposal, comparisons: report.comparisons } };
    pending.set(identity, { ticket: report.ticket, by, version, fingerprint: live.contentHash,
      text: report.proposal, evidence: report.evidence, samples: [view.failed!, view.control!] });
    return { status: 200, body: { ...view, ...report } };
  } catch { return { status: 409, body: apiError("routine-review-incomplete") }; }
}
