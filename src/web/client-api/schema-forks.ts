/**
 * Background runs (forks) in `/api/v1` (INV-2710): their resources and operations, part of the one schema source (schema.ts
 * spreads them into `SCHEMAS` and `OPERATIONS`; everything there says of the schema holds here).
 */

import type { Operation } from "./schema.ts";
import { flag, idParam, known, list, object, ref, request, text, time } from "./schema-types.ts";

/** How a background run stands (host/fork-events.ts `ForkStatus`), the words the page's chips use. */
export const FORK_STATUSES = ["running", "waiting", "done", "stuck", "fenced", "cancelled", "dropped"] as const;
/** One step of a background run's chain (host/fork-events.ts `ForkEventKind`, without its `fork.` prefix). */
export const FORK_STEP_EVENTS = ["spawned", "started", "waiting", "resumed", "steered", "cancelled", "fenced", "reported", "merged", "dropped"] as const;
/** How a background run was sent (host/worktree-isolation.ts `ForkMode`): to look, or to change things. */
export const FORK_MODES = ["explore", "execute"] as const;

const count = (description: string) => ({ type: "integer" as const, description });

export const FORK_SCHEMAS = {
  Fork: object([
    "A background run an agent sent out from a conversation (a fork): its own conversation does the work while the agent goes on. The page's",
    "chips and inspector read the same record. It is read-only: steered only by the turn that started it; stopped at `POST /forks/{id}/cancel`.",
  ].join(" "), {
    id: text("The run: what `/forks/{id}` names."),
    conversationId: text("Its own conversation, read-only: what it did, step by step, and its report, at `/conversations/{conversationId}/messages` and `/stream`."),
    parentConversationId: text("The conversation that sent it out, where its findings go: what `/conversations/{id}/forks` lists it under."),
    agentId: text("The agent it is a run of."),
    agentName: text("That agent's name."),
    title: text("What it is for, in a line."),
    brief: text("The brief it was sent with, in a line."),
    status: known([
      "`running`; `waiting` — paused on a person (`waitingFor`, and `waitingApprovalId` when it is an approval); `done` — it reported done;",
      "`stuck` — it reported anything else, or its stop could not be confirmed (`reason`); `fenced` — it reached for a tool it was not given (`reason`);",
      "`cancelled` — stopped (`reason`); `dropped` — a restart lost it before its findings reached the conversation.",
    ].join(" "), FORK_STATUSES),
    reason: text("Why it is stuck, fenced or cancelled, in the host's words."),
    waitingFor: text("What it waits on, while `waiting`."),
    waitingApprovalId: text("The approval it waits on, while `waiting` on one: the `InboxItem.approval.id` the parent's \"Needs you\" lists, answered at `POST /approvals/{id}`."),
    activity: text("What it is doing now, in the request's language, while a turn of it runs."),
    workId: text("The work it was sent out for, when it was and the caller may read that work."),
    handover: ref("ForkHandover"),
    mode: known("`explore`: sent to look. `execute`: sent to change things.", FORK_MODES),
    model: text("The model it runs on, when known."),
    worktreeBranch: text("The branch it works on, when it was given a worktree of its own."),
    worktreeStatus: text("What became of that worktree: what is in it and whether it was cleaned up or kept, and why."),
    tokens: count("Tokens it has cost so far."),
    modelCalls: count("Model calls it has made so far."),
    startedAt: time("When it was sent out."),
    updatedAt: time("Its latest step: `startedAt` to this is how long it has taken."),
    steps: list(ref("ForkStep"), "Its chain, oldest first: on `GET /forks/{id}` only."),
  }, ["id", "conversationId", "parentConversationId", "agentId", "title", "brief", "status", "startedAt", "updatedAt"]),
  ForkHandover: object("What the run was handed: the person's own words it carries, and the bounds it was given.", {
    forwardedRequest: text("The person's request, word for word, as it was forwarded."),
    scope: text("What it is to do."),
    doNotTouch: list(text("A thing it must leave alone."), "What it must not touch."),
    doneWhen: text("When it is done."),
  }, []),
  ForkStep: object("One step of a background run.", {
    event: known([
      "`spawned` — sent out; `started` — its first turn began; `waiting` — paused on a person; `resumed`; `steered` — the agent corrected it;",
      "`cancelled`; `fenced` — refused a tool it was not given; `reported` — its findings came back; `merged` — they are the conversation's now;",
      "`dropped` — a restart lost it.",
    ].join(" "), FORK_STEP_EVENTS),
    at: time("When."),
    status: text("On `reported`: the status it reported (`done`, `blocked`, …); on `merged` and `dropped`, how; on `waiting`, the approval's id."),
    detail: text("A line about it from the host: the report's reason, the tool refused, what it waits on, the steer, why it was cancelled."),
  }, ["event", "at"]),
  ForkList: object("Background runs, oldest first — the order they were sent — and how many stand where.", {
    items: list(ref("Fork"), "The runs."),
    total: count("How many there are."),
    done: count("How many reported done."),
    active: count("How many are running or waiting."),
  }, ["items", "total", "done", "active"]),
  ForkCancel: request("Stopping a background run.", {
    reason: text("What the agent is told it was stopped for; `stopped by user` when absent.", { maxLength: 1000 }),
  }, []),
  ForkCancelled: object("The run is stopped: its turn and its jobs ended, recorded `aborted`; its sibling runs go on. A repeat answers the same.", {
    id: text("The run."),
    status: known("Where it stands now: `cancelled`.", ["cancelled"]),
    stopped: flag("Whether this request stopped it: false when it had been stopped already."),
    at: time("When."),
  }, ["id", "status", "stopped", "at"]),
} as const;

const forkParam = idParam("background run");

/** Under `API_PREFIX`, as every operation of `OPERATIONS`. */
export const FORK_OPERATIONS = [
  {
    operationId: "listConversationForks", method: "GET", path: "/conversations/{id}/forks", auth: "credential", scope: "chat:read", tier: "stable", response: "ForkList",
    pathParams: [{ name: "id", description: "The conversation's id.", schema: { type: "string", maxLength: 400 } }], errors: ["api-not-found"],
    summary: "The background runs a conversation sent out",
    description: [
      "Its newest runs (at most 24), oldest first, as the page's chips over the conversation show them: each with its status, what it waits on, what it",
      "is doing now, its handover and its cost. Read as the conversation is: one the caller may not read answers 404. Each run's steps are `fork` changes in `/changes`.",
    ].join(" "),
  },
  {
    operationId: "listWorkForks", method: "GET", path: "/work/{id}/forks", auth: "credential", scope: "chat:read", tier: "stable", response: "ForkList",
    pathParams: [idParam("work")], errors: ["api-not-found"],
    summary: "The background runs sent out for a piece of work",
    description: "As the work's panel lists them, oldest first, with how many are done and how many still go: the work's breakdown. Work the caller may not read answers 404.",
  },
  {
    operationId: "getFork", method: "GET", path: "/forks/{id}", auth: "credential", scope: "chat:read", tier: "stable", response: "Fork",
    pathParams: [forkParam], errors: ["api-not-found"],
    summary: "One background run, with its handover and its chain",
    description: [
      "What it was handed (the person's words, its scope, what not to touch, when it is done) and every step of it; what it did in its own words is its",
      "conversation's (`conversationId`). Read as the conversation that sent it out is: one the caller may not read answers 404, as one that does not exist.",
    ].join(" "),
  },
  {
    operationId: "cancelFork", method: "POST", path: "/forks/{id}/cancel", auth: "credential", scope: "chat:write", tier: "stable", response: "ForkCancelled", requestBody: "ForkCancel",
    pathParams: [forkParam], errors: ["api-not-found", "api-role-needed", "fork-cancel-failed"],
    summary: "Stop a background run",
    description: [
      "As the page's stop does: its turn and its jobs end, it is recorded `aborted` and the agent is told; its siblings go on. One stopped already answers",
      "`stopped` false. One that finished, or whose stop cannot be confirmed (its sandbox is not reachable), is refused with `fork-cancel-failed`.",
    ].join(" "),
  },
] as const satisfies readonly Operation[];
