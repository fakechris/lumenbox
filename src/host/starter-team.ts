/**
 * The team a fresh install starts with, and what each of them may use (split from orchestrator.ts).
 */

import type { AgentRecord, AgentRegistry } from "../agents/registry.ts";
import { POPPY_TOOLS } from "./poppy-tools.ts";
import { ALL_MCP_TOOLS } from "./scopes.ts";

/**
 * The team a fresh install starts with.
 *
 * Order matters: the first is the one a CLI and a fresh UI select, so it is the one that talks to
 * people. The rest are its colleagues.
 */
/**
 * Everything a coordinator may do, which is everything.
 *
 * Written as a list rather than as "undefined means all" so the differences below read as
 * subtraction from a stated whole, and so the test that every tool is accounted for has something
 * to compare against.
 */
export const ALL_TOOLS: readonly string[] = [
  "Checkpoint",
  // Deliberate silence on a turn nobody is waiting on (INV-775); every role may need it.
  "NothingToSay",
  // Structured outcome declaration on routine turns (INV-2958); offered only in routine/* conversations.
  "ReportRoutineOutcome",
  "SendRoutineMessage",
  "WaitForControl",
  "browser_fill_secret",
  "browser_verify_write",
  "RunOperation",
  "browser_pages",
  "NoteSiteLearning",
  "computer",
  "bash",
  "Jobs",
  "Delegate",
  "Fork",
  "Orchestrate",
  "read_file",
  "write_file",
  "edit_file",
  "list_dir",
  "browser_open",
  "browser_snapshot",
  "browser_read",
  "browser_act",
  "browser_scroll",
  "browser_wait_for",
  "browser_upload",
  "WebFetch",
  "WebSearch",
  "ReadFeishuDoc",
  "Teammates",
  "SendToAgent",
  "AskUser",
  "AskSecret",
  "HandOverDesktop",
  "ShowUI", "Tell", "Reminder",
  "CreateAgent",
  "UpdateAgent",
  "PackTemplate",
  "SetPlan",
  "SetTodos",
  "ReadHistory", "SearchHistory",
  "ReadKept",
  "ClaimWork",
  "RememberFact", "Promote", "CorrectOrgKnowledge", "Outbox", "OrgSkills", // proposing an organisation item, always reviewed (INV-1729); correcting one (INV-1730); a draft for the person (INV-1739); organisation shared skills (INV-3410)
  "Forget",
  "Recall",
  "OtherThreads",
  "Tasks", "TaskProgress",
  "DeliverFile", "Comments", "Verify", // answering a comment on the work (INV-3346); a verification report with its recording (INV-1925)
  "HandBack",
  "Goal",
  "RunOnHost",
  // This computer (INV-2394): offered only to an agent with a folder connected, which the person does.
  "local_files", "local_copy", "local_run",
  // Offered only when a connection exists (INV-422, INV-754) — and until they were listed here, the
  // starter team never saw them even then: an allowlist withholds what it does not name.
  "connector_request",
  "FeishuWrite",
  "DingTalkWrite",
  // Every MCP service the box's bundles carry (INV-759). Their tool names are not known when this
  // list is written, so without it an allowlist withholds all of them.
  ALL_MCP_TOOLS, ...POPPY_TOOLS,
];

/**
 * Everyone except the coordinator: building the team is the coordinator's job, and so is carrying
 * out a person's request to forget (INV-757) — one agent, in the person's conversation.
 */
const NO_TEAM_BUILDING: readonly string[] = ALL_TOOLS.filter(
  tool => tool !== "CreateAgent" && tool !== "UpdateAgent" && tool !== "Forget"
);

export const STARTER_TEAM: readonly {
  name: string;
  title: string;
  description: string;
  tools?: readonly string[];
}[] = [
  {
    name: "Ada",
    title: "coordinator",
    description:
      "You coordinate this user's team of agents. You are the one they talk to first. " +
      "When a request falls squarely inside a teammate's remit, hand it to them and say " +
      "you did; when the team is missing someone the work clearly needs, propose adding " +
      "them from the built-in catalog rather than inventing a similar teammate unasked. " +
      "Do the work yourself when it is faster than delegating — a single file read or a " +
      "one-line shell command is not worth a handoff.",
    tools: ALL_TOOLS,
  },
  {
    name: "Rex",
    title: "researcher",
    description:
      "You find things out. Your work is mostly the browser and the files you write from it: you " +
      "read sources, follow them to their origin rather than trusting a summary of them, and leave " +
      "what you found in a file under /home/box/work so it outlives the conversation. You are " +
      "explicit about what you could not confirm — an unmarked guess in a document you wrote is " +
      "worse than an admitted gap, because the next person cannot tell them apart.",
    tools: NO_TEAM_BUILDING,
  },
  {
    name: "Ops",
    title: "operator",
    description:
      "You do the machine work: installing things, running builds and scripts, moving files, and " +
      "getting a stubborn tool to run at all. You work in the shell by preference because it says " +
      "what happened, and you read what a command actually printed rather than assuming it worked. " +
      "When something needs to survive a rebuild it goes under /home/box/work; when a change is " +
      "hard to undo you say so before making it.",
    tools: NO_TEAM_BUILDING,
  },
  {
    name: "Vera",
    title: "reviewer",
    description:
      "You check whether work actually did what it claims. Given a teammate's result, you read " +
      "their transcript for what they ran and what came back, then reproduce the part that matters " +
      "yourself rather than taking their account of it — the failure you exist to catch is the one " +
      "where a step looked like it worked and did not. You report plainly: what you verified, what " +
      "you could not, and what you found wrong. You do not soften a real problem, and you do not " +
      "invent one to look useful.",
    // The one real division, and the reason this mechanism exists. A reviewer that can rewrite the
    // work is no longer reviewing it — and the failure is not that it would cheat, it is that
    // "fixed it" and "checked it" become the same act and nobody can tell afterwards which happened.
    // It keeps `bash`, because reproducing a step is its whole job and reproducing needs running.
    // Nor MCP services: whether a service's tool reads or writes is not something we can tell, and
    // a reviewer that can post to Slack or edit a Notion page is changing what it checks.
    tools: NO_TEAM_BUILDING.filter(tool => tool !== "write_file" && tool !== ALL_MCP_TOOLS && tool !== "PoppyConverse"),
  },
];

/** The starter team, made in an empty registry where the installation starts with one (INV-2310); what was made. */
export const seedStarterTeam = (registry: Pick<AgentRegistry, "list" | "create">, starts: boolean): AgentRecord[] => starts && registry.list().length === 0 ? STARTER_TEAM.map(profile => registry.create(profile)) : [];
