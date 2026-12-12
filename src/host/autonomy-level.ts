/**
 * How far the AI may take a task on its own (INV-1650): one number per task, from 1 to 5.
 *
 * Before this, "how far" was answered in four places that did not know each other: the policy
 * gate per tool, the mandate per task, the goal gate per claim, the project's autonomy level in
 * the work kernel. None of them said, for one task, where the agent should stop and hand back,
 * and the person could neither see nor change it. The levels:
 *
 *   L1  understand and tidy: extract what is asked, summarise the background; no action.
 *   L2  analyse and propose: a plan or recommendation, handed back; no action in the world.
 *   L3  do part of it: intermediate results a person finishes; nothing outside the box.
 *   L4  do most of it: every step that reaches outside — a send, a publish, a payment, a
 *       delete — stops for the person's confirmation, then goes on.
 *   L5  end to end: do it, verify it (the goal gate), deliver it.
 *
 * A level is inferred when the task is created, from what the words ask for and what the task
 * carries; every inference says why, and a person may set it by hand, which is recorded.
 */

import { posix } from "node:path";

export type Level = 1 | 2 | 3 | 4 | 5;

export const LEVEL_MEANING: Record<Level, string> = {
  1: "L1 — understand and tidy only: extract, summarise, organise; take no action",
  2: "L2 — analyse and propose: hand back a plan or recommendation; do not act on it",
  3: "L3 — do part of it: produce intermediate results inside the box for a person to finish; nothing reaches outside",
  4: "L4 — do most of it: any step that reaches outside the box (a send, a publish, a payment, a delete) waits for the person's confirmation, then continues; a message or a post to someone else is drafted with the Outbox tool and sent once approved",
  5: "L5 — end to end: do it, verify it, deliver it",
};

const OUTWARD = /\b(send|email|mail|publish|post|tweet|deploy|release|pay|purchase|buy|order|delete|remove|drop|merge|push|invite|cancel)\b|发送|发邮件|发布|推送|部署|上线|付款|支付|购买|下单|删除|删掉|合并|取消|邀请|群发/i;
const TIDY = /\b(summari[sz]e|summary|digest|collect|gather|list|catalog|transcribe|extract|organi[sz]e|tidy)\b|总结|摘要|整理|汇总|收集|归档|提取|列出/i;
const PLAN = /\b(analy[sz]e|analysis|assess|evaluate|compare|investigate|research|propose|proposal|plan|recommend|option|design|review|audit|diagnose|estimate)\b|分析|评估|对比|调研|研究|方案|建议|计划|设计|评审|审计|诊断|估算|选型/i;
/** Asking for the work itself (INV-2192: "analyze the logs … write /app/summary.csv" is a job, not a proposal). WORK's verbs are also nouns, so they count only where
 * an instruction puts a verb — opening a line or list item or clause, or after and / then / also / please: "… and build the parser" asks for it, "the build logs" and "how to implement" do not.
 * ARTIFACT — a verb that leaves something behind, or a file named as the output ("summarise notes.md" only reads it) — counts anywhere. Both guard L1 and L2.
 * "do not change them" is struck out first, so a refusal never reads as a request. */
const WORK = /(?:^[ \t]*(?:[-+*•]|\d+[.)])?[ \t]*|[.;:!?,，。；]\s*|\b(?:and|then|also|please)\s+)(?:do (?:it|this|that|the|them)|implement|build|write the code|fix|ship)\b|实现|修复|落地|开发|编写代码/im;
const ARTIFACT = /\b(create|generate|save|edit|modify|install|configure|convert)\b|\b(write|save|export|output)\b[^.\n]{0,40}\bfile\b|写入|保存|生成|创建|修改/i;
const OUTPUT_VERB = /(?:\b(?:write|writes|save|export|output|into|create|generate|produce)\b|写入|写到|保存到|输出到|生成)[^.\n。]{0,40}?/.source;
const FILE_NAME = /(?:\.{1,2}\/)?[\w~/-]*[\w~-]\.(?:md|csv|tsv|json|jsonl|txt|ya?ml|html?|py|ts|js|sh|sql|xlsx?|docx?|pptx?|pdf|png|svg|toml)\b/.source;
const OUTPUT_FILE = new RegExp(OUTPUT_VERB + FILE_NAME, "i");
// A file asked for without a name — "导出一个 CSV 文件", "produce a CSV file", "export them as CSV" — is as
// much the deliverable as one with a name (INV-2321). "into" stays out ("look into the CSV file" reads it), and
// 导出的 / 输出文件 are the file someone already has, not one to make.
const DELIVER_EN = /\b(?:write|writes|save|saves|export|exports|output|outputs|create|generate|produce|produces|deliver)\b/.source;
const DELIVER_ZH = /导出(?!的)|输出(?:一个|一份|成|为|到)|做成|导成|存成|存为|保存为|保存成|写成|生成/.source;
const DELIVER_VERB = `(?:${DELIVER_EN}|${DELIVER_ZH})[^.\n。；;]{0,40}?`;
const DELIVERABLE = /(?:\b(?:files?|csv|tsv|json|excel|spreadsheet|xlsx?|pdf|markdown)\b|文件|表格|报表)/.source;
const DELIVERABLE_FILE = new RegExp(`${DELIVER_VERB}(?:${FILE_NAME}|${DELIVERABLE})`, "i");
const HOW_TO = /\bhow to\s+\w+(?:\s*(?:,|\band\b|\bor\b)\s*(?!(?:then|also|please)\b)\w+)*/gi; // a verb in "how to …" is the subject, not an instruction
const NEGATED = /\b(?:do not|don't|never|without)\s+\w+(?:(?:\s*,\s*(?:(?:or|and|nor)\s+)?|\s+(?:or|and|nor)\s+)\w+)*|(?:不要|不用|无需|别|不)(?:修改|创建|生成|保存|写入|改动)/gi;

export interface LevelInput {
  title: string;
  description?: string;
  /** A written acceptance makes the goal gate's verification possible, and so end-to-end delivery. */
  hasContract?: boolean;
  /** A goal pursuit: the verifier and the gate are on it by construction. */
  isPursuit?: boolean;
  /** The agent asked for this itself (a sub-task of its own work): it may go as far as its parent did. */
  requesterIsAgent?: boolean;
  /** The assignee's tool allowance, when restricted; null or absent means every tool. */
  assigneeTools?: readonly string[] | null;
  /** Unattended eval run (AGENTBOX_EVAL=1): always L5 so tasks run end to end without host-UI confirmation. */
  evalMode?: boolean;
}

export interface Inferred {
  level: Level;
  reasons: string[];
}

/** The level a new task starts at, and why. Read from the top: the words first, then what the task carries. */
/** "Do my morning review now", "Run tonight's audit now", "现在跑一下": told to do it, whatever the thing is called (INV-2400). */
const DO_NOW_EN = /(?:^[ \t]*|[.;:!?,]\s*|\b(?:and|then|also|please)\s+)(?:do|run|start)\s+(?:my|your|our|the|this|that|today's|tonight's)\b[^.\n]{0,60}?\bnow\b/im;
const DO_NOW_ZH = /现在(?:就)?(?:做|跑|执行|开始)|(?:做|跑|执行)一下/;

/**
 * The person's own words, without what they pasted (INV-2400): a fenced block, quoted lines, and the rows of a
 * table (two or more lines in a row with the same number of commas, tabs or bars, six separators or more among
 * them). "Legal review" in a pipeline row is material to work on; it asks for nothing.
 */
export function withoutPasted(text: string): string {
  const lines = text.replace(/```[\s\S]*?```/g, " ").split("\n").map(line => /^[ \t]*>/.test(line) ? "" : line);
  const separators = lines.map(line => Math.max(line.split(",").length, line.split("\t").length, line.split("|").length) - 1);
  for (let start = 0; start < lines.length;) {
    let end = start + 1;
    while (end < lines.length && separators[end] === separators[start]) end += 1;
    if (separators[start]! >= 2 && end - start >= 2 && separators[start]! * (end - start) >= 6) for (let at = start; at < end; at += 1) lines[at] = "";
    start = end;
  }
  return lines.join("\n");
}

export function inferLevel(input: LevelInput): Inferred {
  if (input.evalMode === true) return { level: 5, reasons: ["eval mode: runs end to end without host-side confirmation"] };
  const written = `${input.title}\n${input.description ?? ""}`; const words = withoutPasted(written);
  const reasons: string[] = [];
  let level: Level; const affirmative = words.replace(NEGATED, " "); const instructions = affirmative.replace(HOW_TO, " "); const leavesArtifact = ARTIFACT.test(affirmative) || OUTPUT_FILE.test(affirmative)
    || DELIVERABLE_FILE.test(affirmative);
  const toldToDo = WORK.test(instructions) || DO_NOW_EN.test(instructions) || DO_NOW_ZH.test(instructions);
  if (TIDY.test(words) && !PLAN.test(words) && !OUTWARD.test(words) && !leavesArtifact && !toldToDo) {
    level = 1; reasons.push("asks to collect or summarise, not to act");
  } else if (PLAN.test(words) && !OUTWARD.test(words) && !leavesArtifact && !toldToDo) {
    level = 2; reasons.push("asks for analysis or a proposal, not for the work itself");
  } else if (input.isPursuit === true || input.hasContract === true) {
    level = 5; reasons.push(input.isPursuit === true ? "a goal with its own gate: verified before it is called done" : "has a written acceptance the gate can verify");
  } else {
    level = 4; reasons.push("ordinary work: done by the agent, outward steps confirmed");
  }
  if (OUTWARD.test(written)) { // everything written, pasted rows too: the cap errs toward asking
    if (level > 4) level = 4;
    reasons.push("names a step that reaches outside (a send, a publish, a payment, a delete): that step waits for confirmation");
  }
  if (input.assigneeTools !== undefined && input.assigneeTools !== null && level >= 3 && !input.assigneeTools.some(tool => tool === "bash" || tool === "write_file" || tool === "edit_file")) {
    level = level > 2 ? 2 : level; reasons.push("the assignee has no tool that changes anything, so it can only read and propose");
  }
  return { level, reasons };
}

/** What a level permits a tool call to do, by the call's side-effect tier (side-effects.ts). */
export function levelAllows(level: Level, tier: string): "allow" | "ask" | "deny" {
  const outward = tier === "reach" || tier === "spend" || tier === "credential" || tier === "irreversible";
  if (!outward) return level >= 3 ? "allow" : tier === "observe" ? "allow" : "deny";
  return level >= 5 ? "allow" : level >= 3 ? "ask" : "deny";
}

const HAND_IN = new Set(["update", "submit", "request_check", "handoff", "propose_close"]);

/**
 * A call that hands the result back: reading the board, moving the task this turn serves, showing the person a card or a line,
 * asking them a question. L1 and L2 end in exactly that, so the task's level does not refuse it; every other call is still asked.
 */
export function handsBack(tool: string, input: Record<string, unknown>, taskId: string | undefined): boolean {
  if (tool === "ReportRoutineOutcome" || tool === "ShowUI" || tool === "Tell" || tool === "AskUser") return true; // each speaks to the person and changes nothing
  if (tool !== "Tasks") return false;
  const action = String(input.action ?? "");
  if (action === "read" || action === "list") return true;
  return taskId !== undefined && input.id === taskId && HAND_IN.has(action);
}

/**
 * Keeping its own notes and report, and handing a file to the person who asked (INV-2407): a summary or a plan is
 * often a file. A write counts only when its path, with every `..` resolved, is inside the work folder, outside the
 * folders the agent's own skills, routines, memory and standing files live in, and in no hidden folder. A file
 * that runs later is judged by `runsLater` and never counts. Shell, browser and messages are still refused.
 */
export function keepsOwnWork(tool: string, input: Record<string, unknown>, place: { work: string; apart: readonly string[]; runsLater: (path: string) => boolean }): boolean {
  if (tool === "DeliverFile") return true;
  if (tool !== "write_file" && tool !== "edit_file") return false;
  if (typeof input.path !== "string" || !input.path.startsWith("/")) return false;
  const path = posix.normalize(input.path);
  const inside = (folder: string) => path.startsWith(`${folder.replace(/\/+$/, "")}/`);
  if (!inside(place.work) || place.apart.some(inside) || path.split("/").some(part => part.startsWith("."))) return false;
  return !place.runsLater(path);
}

export function parseLevel(raw: unknown): Level | undefined {
  const n = typeof raw === "string" ? Number(raw.replace(/^L/i, "")) : raw;
  return n === 1 || n === 2 || n === 3 || n === 4 || n === 5 ? n : undefined;
}

/** The task an agent is doing in this conversation: the policy gate's level (below) and the config version a turn records against (INV-1669), and the fork record (INV-1667). */
export function currentTaskOf<T extends { id?: string; status: string; conversation?: string }>(context: { agent: { id: string }; conversation?: string; taskBinding?: { taskId: string }; tasks?: { forAgent: (agentId: string) => readonly T[] } }): T | undefined {
  if (context.taskBinding) return context.tasks?.forAgent(context.agent.id).find(task => task.id === context.taskBinding!.taskId);
  return undefined; // Conversation activity is not task identity; admission supplies the binding.
}

/** The level of the task an agent is doing in this conversation, for the policy gate; none when it has no task in hand. */
export function levelOfCurrentTask(context: { agent: { id: string }; conversation?: string; taskBinding?: { taskId: string }; tasks?: { forAgent: (agentId: string) => readonly { id?: string; status: string; conversation?: string; level?: Level }[] } }): Level | undefined {
  return currentTaskOf(context)?.level;
}
