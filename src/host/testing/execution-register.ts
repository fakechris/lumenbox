/** Reviewed execution stores. Multiple writers may share one state.
 * Other production writes have their own exact inventory in other-writers.ts.
 * Revisit ownership when a store is split even if the write primitive stays the same.
 * Writer scope, methods, state, terminal authority, recovery owner, dependency, continuation.
 */
export const register = [
  ["agents/heard-record.ts#HeardRecord", "appendLine appendLine", "heard", "HeardRecord", "agent turn", "conversation", "restore unanswered input"],
  ["agents/inbox.ts#Inbox", "appendLine renameSync writeFileSync", "inbox", "Inbox", "admission", "work ownership", "verify queued principal before admission"],
  ["agents/pause.ts#module", "writeFileSync", "pause", "owner", "owner", "agent identity", "explicit resume"],
  ["agents/work-attention.ts#WorkAttention", "renameSync renameSync writeFileSync", "attention", "WorkAttention", "request owner", "work generation", "recheck current custody"],
  ["channels/ingress.ts#Ingress", "appendLine appendLine archiveSettled renameSync writeFileSync", "ingress", "Ingress", "channel receiver", "arrival id", "replay outstanding arrivals"],
  ["evals/ops-shadow.ts#module", "writeFileSync", "shadow observation slot", "evaluation owner", "local observer", "approved plan and frozen input", "read the saved pair or report an incomplete claim without retrying"],
  ["host/claims.ts#Claims", "appendLine renameSync writeFileSync", "claims", "Claims", "lease holder", "expiry", "reclaim expired lease"],
  ["host/comments.ts#CommentLedger", "appendLine", "comments", "CommentLedger", "sender", "thread and task owner", "send queued threads once the task has an owner"],
  ["host/delegate-sessions.ts#DelegateSessions", "renameSync writeFileSync", "delegate", "DelegateSessions", "delegate owner", "session capsule", "reload continuation identity"],
  ["host/deliveries.ts#Deliveries", "appendLine appendLine renameSync writeFileSync", "delivery", "Deliveries", "sender", "delivery id", "check open delivery"],
  ["host/delivery-recovery.ts#DeliveryRecovery", "appendLineDurably", "disposition", "DeliveryRecovery", "delivery reviewer", "delivery evidence", "reconcile before resending"],
  ["host/event-intake.ts#EventIntake", "appendLine renameSync writeFileSync", "events", "EventIntake", "event intake", "source and receipt", "restore unconsumed events"],
  ["host/exceptions.ts#ExceptionLedger", "appendLine renameSync writeFileSync", "exceptions", "ExceptionLedger", "handler", "exception episode", "project current unresolved items"],
  ["host/execution-archives.ts#ExecutionArchives", "renameSync writeFileSync", "archives", "ExecutionArchives", "archive owner", "retained sources", "restore source inventory"],
  ["host/follow-up-budget.ts#FollowUpBudget", "appendLine", "followups", "FollowUpBudget", "budget owner", "work key", "recompute allowance"],
  ["host/fork-events.ts#ForkEvents", "appendLine renameSync writeFileSync", "forks", "ForkEvents", "fork recovery", "parent and fork", "check parent before resuming child"],
  ["host/model-retries.ts#ModelRetries", "appendLineDurably", "retries", "ModelRetries", "model retry loop", "turn and due time", "check remaining retry"],
  ["host/orchestrate.ts#Orchestrations", "appendLineDurably", "plans", "Orchestrations", "orchestration owner", "plan and steps", "resume unfinished plan"],
  ["host/outbox-drafts.ts#OutboxDrafts", "appendLineDurably", "drafts", "OutboxDrafts", "approver", "grant and expiry", "restore awaiting decision"],
  ["host/org-managed-postgres.ts#module", "writeFileSync writeFileSync", "managed PostgreSQL deployment", "organisation operator", "operator", "private Compose project and URI", "inspect retained project before retrying setup"],
  ["host/outbox.ts#Outbox", "appendLineDurably renameSync writeFileSync", "receipts", "Outbox", "transport", "dispatch identity", "reconcile unknown delivery"],
  ["host/pending-work.ts#PendingWork", "appendLine appendLineDurably appendLineDurably renameSync writeFileSync", "pending", "PendingWork", "work owner", "admission", "recheck pending handoff"],
  ["host/personal-labs.ts#PersonalLabs", "renameSync writeFileSync", "personal history opt-in", "signed-in person", "preference store", "installation, roster person and current pin", "missing choice is off; re-enabling applies to new roots only"],
  ["host/person-waits.ts#PersonWaits", "appendLine", "waits", "PersonWaits", "wait owner", "wait identity", "restore outstanding requests"],
  ["host/push-budget.ts#PushBudget", "appendLine", "push-budget", "PushBudget", "push scheduler", "day and channel", "restore allowance and digest"],
  ["host/question-expiry.ts#QuestionWatch", "appendLine", "questions", "QuestionWatch", "question watcher", "question deadline", "deliver expiry if still owed"],
  ["host/quiet-delivery.ts#QuietQueue", "appendLine", "quiet", "QuietQueue", "quiet delivery", "target and quiet hours", "flush eligible messages"],
  ["host/resume.ts#TurnLedger", "appendLine archiveSettled renameSync writeFileSync", "turns", "TurnLedger", "turn recovery", "work identity", "check interruption and execution owner"],
  ["host/resume.ts#StepLedger", "appendLine appendLineDurably renameSync writeFileSync", "steps", "StepLedger", "turn recovery", "turn and call", "rebuild results and retain unknowns"],
  ["host/review-evidence.ts#module", "appendLineDurably writeFileSync", "offline review journal", "reviewStep", "snapshot owner", "scope and evidence versions", "resume from complete steps after preserving a torn tail"],
  ["host/routine-binding.ts#RoutineRunners", "appendLineDurably", "routine runner", "RoutineRunners", "the agent that made the routine or a person who directs the runner", "sandbox, slug and resident ID", "read the last record; a runner that no longer resolves refuses the run until a person sets one"],
  ["host/routine-default.ts#module", "renameSync writeFileSync", "sandbox routine default", "host registry", "installation owner", "sandbox and resident ID", "restore the bound resident or explicitly repair the binding"],
  ["host/routine-ledger.ts#RunLedger", "appendLine appendLineDurably appendLineDurably", "runs", "RoutineExecutions", "scheduler", "run and boot", "interrupt foreign runs and recover queued triggers"],
  ["host/routine-resolve.ts#RoutineResultLedger", "appendLine", "results", "RoutineResultLedger", "routine result reader", "run", "restore result history"],
  ["host/task-archive.ts#module", "archiveSettled", "tasks", "TaskStore", "task board", "settled tasks", "read archived tasks"],
  ["host/task-progress-storage.ts#module", "archiveSettled fsyncSync fsyncSync renameSync writeFileSync", "progress", "task progress", "task board", "task id", "read retained progress"],
  ["host/tasks.ts#TaskStore", "appendLine appendLineDurably", "tasks", "TaskStore", "task board", "task ownership", "restore active tasks"],
  ["host/work-governance.ts#GovernanceLedger", "appendLineDurably", "governance", "GovernanceLedger", "work governance", "work generation", "restore current decisions"],
] as const;

// Routine admission baseline. These are reviewed recovery responsibilities,
// separate from structural counts of decision sites and conditional branches.
// Each row names a condition, who releases it and whether it ends the current run.
export const recovery = [
  ["explicit pause", "person", false],
  ["consecutive_failures", "person", true],
  ["missing required credential", "person", false],
  ["idle owner", "activity", false],
  ["overlapping execution", "scheduler", false],
  ["manual rerun with unverified receipt", "person", true],
  ["interrupted execution without outstanding effects", "scheduler", true],
  ["transient busy admission", "scheduler", false],
] as const;
