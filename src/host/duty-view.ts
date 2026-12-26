import type { BoxClient } from "../box/client.ts";
import { type BoxPlace, toolsDir } from "./box-paths.ts";
import { residenceActor, type ResidenceSkill } from "./skill-residence.ts";

type Reader = Pick<BoxClient, "jobs" | "readFile">;
type Sample = { source: number; processed: number; observedAt: number };
export interface DutyView {
  slug: string;
  restart: "always" | "no" | "disabled";
  process: "listed" | "not_listed" | "unknown";
  progress: "caught_up_at_sample" | "behind" | "unknown";
  reportedBySkill?: Sample;
  delivery: "unverified";
}

// A Box can report its own offsets, never a host receipt. No raw file fields reach the model.
async function sample(box: Reader, path: string, slug: string, start: number): Promise<Sample | undefined> {
  try {
    const { content } = await box.readFile(path, { startLine: 1, endLine: 1 });
    if (content.length > 1024) return;
    const { service, source, processed, observedAt } = JSON.parse(content);
    if (service !== slug || !Number.isFinite(start) || !Number.isSafeInteger(observedAt)
      || observedAt < start || observedAt > Date.now()) return;
    if (!Number.isSafeInteger(source) || !Number.isSafeInteger(processed) || processed < 0 || processed > source) return;
    return { source, processed, observedAt };
  } catch { return; }
}

// Both callers supply an already scoped client and catalogue. Never launch, wait or settle here.
export async function dutyViews(skills: readonly ResidenceSkill[], box: Reader | undefined, place: BoxPlace, canRead: boolean): Promise<DutyView[]> {
  if (!place || place.kind === "host") return [];
  const services = skills.filter(s => s.origin !== "organisation" && s.residence?.daemon && /^[a-z0-9][a-z0-9._-]*$/.test(s.slug));
  if (!services.length) return [];
  const jobs = await box?.jobs().then(r => r.jobs, () => undefined);
  const byOwner = new Map<string, string[]>();
  for (const job of jobs ?? []) {
    if (!job.running || !job.owner) continue;
    const starts = byOwner.get(job.owner) ?? [];
    starts.push(job.started_at);
    byOwner.set(job.owner, starts);
  }
  return Promise.all(services.map(async (s): Promise<DutyView> => {
    const running = byOwner.get(residenceActor(s.slug)) ?? [];
    const start = running.length === 1 ? running[0] : undefined;
    const report = canRead && box && start && s.residence?.reportsProgress
      ? await sample(box, `${toolsDir(place)}/state/${s.slug}/progress.json`, s.slug, Date.parse(start))
      : undefined;
    return {
      slug: s.slug,
      restart: s.paused || s.mode === "off" || s.mode === "observe" ? "disabled" : s.residence?.restart ?? "disabled",
      process: jobs === undefined ? "unknown" : running.length ? "listed" : "not_listed",
      progress: !report ? "unknown" : report.processed < report.source ? "behind" : "caught_up_at_sample",
      ...(report ? { reportedBySkill: report } : {}),
      delivery: "unverified",
    };
  }));
}
