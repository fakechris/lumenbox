/** One portable recipe. Only explicit draft contents travel. Nothing here reads a
 * source directory, resolves a binding or creates an executable schedule. */
import { digestOf, publishRefusal, type SkillFiles } from "./org-skills.ts";
import { parseSchedule } from "./schedule-time.ts";
import { IMPORT_MAX_TOTAL_BYTES } from "./skill-import.ts";
import { SKILL_FILENAME } from "./skills.ts";
import type { AgentBus } from "../agents/bus.ts";
import type { TurnEvent } from "./turn-events.ts";
import type { Redactor } from "./redact-outbound.ts";

type Package = { slug: string; files: SkillFiles; digest: string };
type Problem = { code: "invalid" | "credential"; why: string };
const record = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const text = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0;
const invalid = (why: string): Problem => ({ code: "invalid", why });

export function skillShare(raw: string, held: ReadonlyMap<string, string>): Package | Problem {
  if (Buffer.byteLength(raw) > IMPORT_MAX_TOTAL_BYTES) return invalid("The draft exceeds the skill import limit.");
  let draft: unknown;
  try { draft = JSON.parse(raw); } catch { return invalid("Expected a complete skill draft in JSON."); }
  if (!record(draft) || draft.format !== "skill-share/1" ||
      Object.keys(draft).some(key => !["format", "slug", "description", "setup", "instructions", "schedule", "assets"].includes(key))) {
    return invalid("Use the skill-share/1 fields only. Keep local settings in the receiving box.");
  }
  const { slug, description, setup, instructions, schedule, assets = [] } = draft;
  if (!text(slug) || !text(description) || /[\r\n]/.test(description) || !text(setup) || !text(instructions) || !Array.isArray(assets)) {
    return invalid("Include a slug, one-line description, setup instructions and the task.");
  }
  if (schedule !== undefined && (!text(schedule) || /[\r\n]/.test(schedule) || "problem" in parseSchedule(schedule))) {
    return invalid("Supply a supported schedule suggestion or leave it out.");
  }
  const files: Record<string, string> = Object.create(null);
  for (const [index, asset] of assets.entries()) {
    const field = `assets[${index}]`;
    if (!record(asset) || Object.keys(asset).length !== 2 || !text(asset.path) || !text(asset.content))
      return invalid(`${field} must contain exactly a non-empty path and text content. Fix the draft and retry PackTemplate.`);
    if (!/^(scripts|references|assets)\//.test(asset.path) || asset.path.split("/").some(part => part.startsWith(".")))
      return invalid(`${field}.path must be relative under scripts/, references/ or assets/, with no hidden or traversal segments. ` +
        "For example, package a portable text helper from vendor/ under assets/ and update every reference to it in the draft, including installer scripts. " +
        "Declare nonportable dependencies in setup instead. Edit only the draft JSON, then retry PackTemplate.");
    const path = asset.path.toLowerCase();
    if (Object.keys(files).some(key => key.toLowerCase() === path || key.toLowerCase().startsWith(path + "/") || path.startsWith(key.toLowerCase() + "/"))) {
      return invalid("Two assets have conflicting paths.");
    }
    files[asset.path] = asset.content;
  }
  const firstUse = [
    "Use the receiving box's account and persistent storage. Check dependencies and sign-in before use. Let the person sign in privately.",
    "Confirm the target by identity if names overlap. Keep independent local work available without a delivery target.",
    "Scheduling is off. Ask before enabling a local routine. Confirm unattended delivery separately. On updates keep existing choices, checkpoints and receipts.",
    ...(schedule === undefined ? [] : ["Optional schedule in the recipient's chosen timezone: " + schedule]),
    setup,
  ];
  files[SKILL_FILENAME] = ["---", "description: " + description, "---", "", "## First use", "", ...firstUse, "", "## Task", "", instructions, ""].join("\n");
  const problem = publishRefusal(slug, files, held);
  return problem ?? { slug, files, digest: digestOf(files) };
}

type Reader = { readFile(path: string): Promise<{ content: string; truncated?: boolean }> };

export async function readShare(box: Reader, work: string, slug: string, held: ReadonlyMap<string, string>): Promise<Package | Problem> {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(slug)) return invalid("Choose a valid draft name.");
  try {
    const read = await box.readFile(work + "/skill-drafts/" + slug + ".json");
    if (read.truncated || typeof read.content !== "string") return invalid("The entire draft must be readable.");
    const pkg = skillShare(read.content, held);
    if ("code" in pkg) return pkg;
    return pkg.slug === slug ? pkg : invalid("The draft slug must match its filename.");
  } catch {
    return invalid("Could not read the draft. Check the source box and try again.");
  }
}

export async function previewShare(box: Reader, work: string, source: string | undefined, slug: unknown, held: ReadonlyMap<string, string>) {
  if (!source || typeof slug !== "string") return { isError: true, text: "A source box and a draft slug are required." };
  const pkg = await readShare(box, work, slug, held);
  if ("code" in pkg) return { isError: true, text: pkg.why };
  const query = new URLSearchParams({ view: "settings", pane: "mine", skillDraft: slug, source, digest: pkg.digest });
  const skillPreview = "/?" + query;
  return { skillPreview, text: "Private organisation preview ready. The app already posted the preview link in chat; do not repeat it. Ask the author to review all files and submit for admin review. No publication or schedule yet." };
}

export function tellToolReceipt(outcome: Pick<import("./tool-outcome.ts").ToolOutcome, "skillPreview" | "routineReceipt">, callId: string, current: () => boolean, redact: Redactor, chinese: boolean,
  heard: AgentBus["heard"], emit: (event: TurnEvent) => void, where: {
    agentId: string; agentName: string; turnId: string; conversation: string; workId?: string | undefined;
  }): () => Promise<void> {
  return async () => {
    if (!current()) return;
    const receipt = outcome.routineReceipt;
    const label = chinese ? "查看提报内容" : "Review skill draft";
    const text = redact(receipt ? routineReceiptText(receipt, chinese) : `[${label}](${outcome.skillPreview})`);
    const at = new Date().toISOString();
    const { agentId, agentName, conversation, turnId, workId } = where;
    heard?.said(agentId, conversation, turnId, text, receipt ? "routine-receipt" : "skill-preview", workId, undefined, callId, at);
    emit({ type: "told", agentId, agentName, text, at });
  };
}

function routineReceiptText({ slug, registered }: NonNullable<import("./tool-outcome.ts").ToolOutcome["routineReceipt"]>, zh: boolean) {
  const name = JSON.stringify(slug).replace(/[<>`[\]]/g, "");
  if (registered) return zh ? `定时任务 ${name} 已登记为「已暂停」。请在「定时任务」中另行开启。` :
    `Routine ${name} was registered as paused. Turn it on separately in Automations.`;
  return zh ? `已写入定时任务 ${name} 的文件，但未能确认暂停登记。请先检查现有文件和「定时任务」，再重试。` :
    `The file for routine ${name} was written, but paused registration could not be verified. Check the existing file and Automations before retrying.`;
}
