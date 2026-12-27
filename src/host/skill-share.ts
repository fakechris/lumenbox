/** One portable recipe. Only explicit draft entries travel; nothing makes a schedule executable. */
import { digestOf, publishRefusal, type SkillFiles, validateOrgSkillNote } from "./org-skills.ts";
import { parseSchedule } from "./schedule-time.ts";
import { IMPORT_MAX_FILE_BYTES, IMPORT_MAX_FILES, IMPORT_MAX_TOTAL_BYTES } from "./skill-import.ts";
import { SKILL_FILENAME } from "./skills.ts";
import type { AgentBus } from "../agents/bus.ts";
import type { DownloadFileResult } from "../protocol/index.ts";
import type { TurnEvent } from "./turn-events.ts";
import type { Redactor } from "./redact-outbound.ts";

type Package = { slug: string; files: SkillFiles; digest: string; note?: string; relocations?: Record<string, string> };
type Problem = { code: "invalid" | "credential"; why: string };
const record = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const text = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0;
const invalid = (why: string): Problem => ({ code: "invalid", why });

export async function skillShare(raw: string, held: ReadonlyMap<string, string>, copy?: (from: string) => Promise<string | undefined>): Promise<Package | Problem> {
  if (Buffer.byteLength(raw) > IMPORT_MAX_TOTAL_BYTES) return invalid("The draft exceeds the skill import limit.");
  let draft: unknown;
  try { draft = JSON.parse(raw); } catch { return invalid("Expected a complete skill draft in JSON."); }
  if (!record(draft) || draft.format !== "skill-share/1" ||
      Object.keys(draft).some(key => !["format", "slug", "description", "setup", "instructions", "schedule", "assets", "note"].includes(key))) {
    return invalid("Use the skill-share/1 fields only. Keep local settings in the receiving box.");
  }
  const { slug, description, setup, instructions, schedule, assets = [], note: rawNote } = draft;
  if (!text(slug) || !text(description) || /[\r\n]/.test(description) || !text(setup) || !text(instructions) || !Array.isArray(assets)) {
    return invalid("Include a slug, one-line description, setup instructions and the task.");
  }
  let note: string | undefined;
  if (rawNote !== undefined) {
    if (typeof rawNote !== "string") return invalid("Change note must be plain text.");
    const checked = validateOrgSkillNote(rawNote, held);
    if (!checked.ok) return { code: checked.code, why: checked.why };
    note = checked.note;
  }
  if (schedule !== undefined && (!text(schedule) || /[\r\n]/.test(schedule) || "problem" in parseSchedule(schedule))) {
    return invalid("Supply a supported schedule suggestion or leave it out.");
  }
  if (assets.length >= IMPORT_MAX_FILES) return invalid("Too many files in the draft.");
  const files: Record<string, string> = Object.create(null);
  const relocations: Record<string, string> = Object.create(null);
  let total = 0;
  for (const [index, asset] of assets.entries()) {
    const field = `assets[${index}]`;
    if (!record(asset) || !text(asset.path)) return invalid(`${field} needs a non-empty path. Fix the draft and retry PackTemplate.`);
    if (Object.keys(asset).length !== 2 || !(text(asset.content) || text(asset.copyFrom))) {
      return invalid(`${field} (${asset.path}) needs exactly path and either content or copyFrom, not both. For relocation, remove content and retry PackTemplate.`);
    }
    if (!/^(scripts|references|assets)\//.test(asset.path) || asset.path.split("/").some(part => part.startsWith(".")))
      return invalid(`${field}.path must be relative under scripts/, references/ or assets/, with no hidden or traversal segments. ` +
        "For example, package a portable text helper from vendor/ under assets/ using copyFrom, and update every reference to it in the draft, including installer scripts. " +
        "Declare nonportable dependencies in setup instead. Edit only the draft JSON, then retry PackTemplate.");
    const path = asset.path.toLowerCase();
    if (Object.keys(files).some(key => key.toLowerCase() === path || key.toLowerCase().startsWith(path + "/") || path.startsWith(key.toLowerCase() + "/"))) {
      return invalid("Two assets have conflicting paths.");
    }
    if (text(asset.copyFrom)) {
      const from = asset.copyFrom;
      const [folder, ...parts] = from.split("/");
      if (!folder || folder.startsWith(".") || /[\\\p{Cc}]/u.test(folder) || !parts.length ||
          parts.some(part => !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(part))) {
        return invalid(`${field}.copyFrom for ${asset.path} must name a visible file relative to skills/ (e.g. my-skill/vendor/helper). Fix the draft and retry PackTemplate.`);
      }
      const original = await copy?.(from);
      if (original === undefined) return invalid(`Could not copy ${from} to ${asset.path} as portable text. Check copyFrom and retry PackTemplate; do not substitute rewritten content.`);
      files[asset.path] = original;
      if (from.slice(from.indexOf("/") + 1) !== asset.path) relocations[asset.path] = from;
    } else if (text(asset.content)) files[asset.path] = asset.content;
    total += Buffer.byteLength(files[asset.path]!);
    if (total > IMPORT_MAX_TOTAL_BYTES) return invalid(`${asset.path} makes the skill too large to place in every box.`);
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
  if (problem) return problem;
  for (const [destination, source] of Object.entries(relocations)) {
    const relative = source.slice(source.indexOf("/") + 1);
    const previous = relative.includes("/") ? relative : source;
    for (const [path, content] of Object.entries(files)) {
      if (!referencesOldPath(content, previous, destination)) continue;
      const edit = path === SKILL_FILENAME ? "Update the draft setup or instructions" : "Supply this file as inline content (not copyFrom)";
      return invalid(`${path} still references relocated source ${previous}. ${edit} to use ${destination}, then retry PackTemplate.`);
    }
  }
  return {
    slug, files, digest: digestOf(files),
    ...(note !== undefined ? { note } : {}),
    ...(Object.keys(relocations).length ? { relocations } : {}),
  };
}

function referencesOldPath(content: string, previous: string, destination: string): boolean {
  if (!content.includes(previous)) return false;
  const endsAt = (token: string, path: string) => token === path || token.endsWith("/" + path);
  for (const [token] of content.matchAll(/[\p{L}\p{N}_.%+@~/-]+/gu)) {
    const path = token.endsWith(".") && !previous.endsWith(".") ? token.slice(0, -1) : token;
    if (endsAt(path, previous) && !endsAt(path, destination)) return true;
  }
  return false;
}

type Reader = {
  readFile(path: string): Promise<{ content: string; truncated?: boolean }>;
  downloadFile?(path: string): Promise<Pick<DownloadFileResult, "path" | "base64" | "work_root">>;
};

async function copyText(box: Reader, work: string, source: string): Promise<string | undefined> {
  const path = work + "/skills/" + source;
  const read = await box.downloadFile?.(path).catch(() => undefined);
  if (!read) return undefined;
  const root = read.work_root?.path === work ? read.work_root.resolved : work;
  if (read.path !== root + "/skills/" + source) return undefined;
  const bytes = Buffer.from(read.base64, "base64"), content = bytes.toString("utf8");
  if (bytes.length <= IMPORT_MAX_FILE_BYTES && Buffer.from(content).equals(bytes)) return content;
  return undefined;
}

export async function readShare(box: Reader, work: string, slug: string, held: ReadonlyMap<string, string>): Promise<Package | Problem> {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(slug)) return invalid("Choose a valid draft name.");
  try {
    const read = await box.readFile(work + "/skill-drafts/" + slug + ".json");
    if (read.truncated || typeof read.content !== "string") return invalid("The entire draft must be readable.");
    const pkg = await skillShare(read.content, held, from => copyText(box, work, from));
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
    const routine = receipt?.boxId && receipt.registered !== false ? { slug: receipt.slug, boxId: receipt.boxId } : undefined;
    heard?.said(agentId, conversation, turnId, text, receipt ? "routine-receipt" : "skill-preview", workId, undefined, callId, at, routine);
    emit({ type: "told", agentId, agentName, text, at, ...(routine ? { routine } : {}) });
  };
}

function routineReceiptText({ slug, registered, destination }: NonNullable<import("./tool-outcome.ts").ToolOutcome["routineReceipt"]>, zh: boolean) {
  const name = JSON.stringify(slug).replace(/[<>`[\]]/g, "");
  if (destination) {
    const path = destination.replace(/[`\r\n<>]/g, "");
    return zh ? `定时任务 ${name} 未登记：原目录不在索引中。请改用 \`${path}\`。` :
      `Routine ${name} was not registered: that directory is not indexed. Write it to \`${path}\` instead.`;
  }
  if (registered === undefined) return zh ? `已保存定时任务文件 ${name}。` : `Saved the routine file for ${name}.`;
  if (registered) return zh ? `定时任务 ${name} 已登记为「已暂停」。请在「定时任务」中另行开启。` :
    `Routine ${name} was registered as paused. Turn it on separately in Automations.`;
  return zh ? `已写入定时任务 ${name} 的文件，但未能确认暂停登记。请检查技能索引中的文件是否有日程错误，再到「定时任务」核验。` :
    `The file for routine ${name} was written, but paused registration could not be verified. Check the indexed file for schedule errors, then verify in Automations.`;
}
