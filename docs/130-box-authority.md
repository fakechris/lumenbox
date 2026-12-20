<!-- doc: 130-box-authority
     title: Box authority and agent autonomy
     family: spec
     status: current
     domain: box-authority
     updated: 2026-12-19
-->
# Box authority and agent autonomy

**This spec governs Box permissions in requirements, bug reports, implementation and review.**
It takes precedence on that subject over older requirements, roadmaps, decisions, examples,
prompts and test expectations. [Identity and grants](22-domain-model.md) define who holds
a grant. [System overview](113-system-overview.md) describes deployments.
[Autonomous recovery](129-autonomous-recovery.md) covers interruption and delivery evidence.

This is a design contract. It grants no runtime permissions. For an installed version check
the actual resource bindings, grants and implementation. Record any gap as a gap. A historical
refusal cannot establish that today's configuration requires the same refusal.

## Recovery belongs in the requirement

The host provides execution, trustworthy facts and a way to continue after failure.
Each restriction needs independent evidence, the narrowest possible scope and a tested
recovery path. State the limits of a guarantee explicitly. A blanket stop cannot supply
a missing guarantee. Keep user stops, consent and resource grants binding.

### Recovering context

The host should reduce the work it takes to resume a task and check what has already
happened. Reconstruct observable facts, their sources and evidence from execution
records. Leave business judgments to the Skill and agent.

Compaction cannot grant authority, create obligations or establish execution facts.
Describe gaps honestly and provide a verifiable path to the original when available.
Avoid making the agent spend extra actions maintaining the host's memory. Offering
a capability creates no obligation to use it.

Pair a missing-evidence trial with a control where the task already has sufficient
evidence. Compare unnecessary reads and repeated actions with the same task before
the change. Keep recovery optional and independent work runnable.

### What a routine carries forward

Experience can change how an agent delivers a result. Changing the promised result
requires a current instruction or an explicit delegation of that policy. A prior
decision stays tied to its item, date and grounds. Reuse it within its scope.
A similar item needs its own assessment under today's instructions.

The author of the routine defines what completes a run. A new finding creates no
obligation to resolve it in this run. Preserve the lead and its source for follow-up.
Continue independent work and explain any uncertainty. Hold the affected delivery
when the finding makes it incorrect or unsafe.

The host reports the observations it tracks. A continuation permits another turn.
Variation in calls, an edited plan or a declared outcome alone cannot establish
business progress. Keep the original request and the scope of past decisions intact
through summaries and continuations. Leave interpretation of work files to the agent.

### Review questions

Before proposing any restriction answer five questions.

1. Can removing the obstruction solve this without another rule?
2. Which independently observable fact or explicit completion contract decides it?
3. Which operation depends on it, and which independent work can continue?
4. Who can recover after failure? Pair a refusal with a working control and recovery
   under the same boundary, including restart.
5. Can an existing authority hold the evidence? Name the writer, terminal authority,
   recovery owner and dependencies of any new durable state.

The host records attempts and receipts. The Skill and agent interpret business progress.
An uncertain operation is ineligible for automatic replay. A separately authorized new
execution has its own identity. A receipt for one payload cannot establish the fate of
a rewritten message. An opaque CLI needs a cooperating protocol for stronger guarantees.

Measure outcomes independently. Count one unnecessary intervention per distinct decision
referred to a person when, at referral time, available trusted evidence and existing
authority already sufficed to resolve it. Exclude required consent, missing credentials
and irreducible ambiguity. Record indeterminate cases separately. Keep the task set,
denominator and evidence fixed across versions. Report completion, duplicate effects,
overruns, time to delivery and recovery cost alongside interventions.

## Decide at the resource

The goal is to finish the delegated work. A rebuildable Box with root access is one trust
domain. Give agents autonomy inside the domain they have been granted. Separate domains at
a boundary that the owner of the resource controls. Check three independent facts.

| Question | Required evidence |
|---|---|
| Where does this run? | The host's current binding to the environment, its isolation and who shares it. A personal label, one visible agent or a path under the home directory cannot establish exclusivity. |
| What can it use? | The current principal's grants for the actual resource and destination. Host mounts, other people's desktops, administrative secrets and external accounts have their own owners. |
| What does the task allow? | The active execution and explicit task, network, spend, approval, read-only and stop constraints. A child cannot add authority. A valid standing grant can cover repeated use within its scope. |

For a missing fact, withhold only the dependent capability. Keep independent work moving and
identify the missing evidence, who can supply it and how the request can resume. A user stop
still stops the request. Recheck current authority at dispatch, after waits and on recovery.
Only the host can grant what it controls. Command text, tool names, remembered instructions,
a previous result and a model's description cannot prove a resource binding or grant.

### Full access

An agent's owner or an administrator may give one agent **full access**: a standing consent, given
in advance, to everything that agent's executions would otherwise stop and ask a person about — in
its conversations, routines, background and delegated work. It is the consent half of the third
question above, answered once for that agent; it adds no resource grant. The host records each call
it allowed this way with what would have asked. It still holds: an operator's `deny` (an
organisation that needs a hard boundary writes `deny`, not `ask`), a task a person scoped to L1/L2,
a user stop, the folders connected for that agent on a host computer, and a folder connection,
which only the person's picker can make. Full access can cover a later WebFetch to an unlisted
host after a credential resolution. It does not clear the recorded source, override the person's
always-ask setting or approve RunOnHost. The agent is told to resolve what it can and to ask a
person only for a credential it cannot obtain. Turning it on or off is a configuration version.

## Capabilities that must survive a change

- **Business credentials.** Preserve explicit sandbox grants for named credentials, including
  repeated use by a Skill's own CLI, scripts and background jobs where supported. A host-only
  grant stays on the host. Keep infrastructure and other principals' credentials separate.
  Audit resolution without logging values. Revocation prevents new use at controlled boundaries.
  Once plaintext enters a root-capable domain, do not promise to recall copies.
  If a sandbox program receives a raw credential and can reach the network, the host
  cannot guarantee that the program will not send the credential elsewhere. State this
  before granting access. The grant alone neither changes the Box network nor requires
  approval for unrelated later calls. Enforce offline work at launch. A command's text or
  declared destination cannot prove isolation. Preserve separate action approvals and
  existing sensitive sources on the turn. See [credential use and later requests](04-design.md)
  for host commands, browser fills and recovery.
- **Desktop.** In an exclusive authorized Box, allow the agent to choose its automation tools
  for its own desktop. Preserve human takeover, shared desktop restrictions and separate
  authorization for external effects. A display number inside one root domain cannot isolate
  mutually untrusted people. Where an action requires mediation, keep that resource outside
  the agent's unrestricted reach. Do not promise visibility into every click.
  Known limit on shared and non-personal Boxes: the shell command filter does not isolate a
  reachable browser debug endpoint. A mediated desktop needs a separate trust domain.
- **Files and processes.** Allow installation, project scripts, Git hooks, startup files and
  background services within an authorized private Box. Keep host mounts, host configuration
  and activation by another principal under their owner's control. Check the actual target
  at the write or activation boundary. A command pattern cannot establish where a write lands.
  Waiting for a tracked routine job keeps its owning run active until completion or interruption.
  An explicit named service in a verified personal Box has a different lifetime. The agent
  owns the Box job. Its launch receipt releases the routine, with no callback into the
  originating execution. Use Jobs to check or stop it. Reusing the name does not replace
  a running command. A persistent listener that must restart on boot belongs in a Skill
  daemon declaration. A launch receipt proves neither readiness nor external delivery.
  A process group and inherited pipe only confirm the observed group is empty and the pipe
  closed. A daemon can leave both. This is weaker evidence than Linux subreaper accounting.
  Neither receipt establishes external delivery or revocation of a copied credential.
- **Delivery.** A credential alone does not approve an external action. Let the Skill choose
  its sender under the actual grants. Preserve evidence of attempts across restarts. Verify
  an unknown result before repeating the action. A successful process exit alone cannot
  establish remote delivery.
- **Fresh work after an uncertain action.** A scheduled window or new event gets a new
  execution under current grants. Keep the old attempt visible and do not automatically
  replay it. Manual reruns still require verification. The host cannot tell whether a
  fresh CLI invocation repeats an earlier business action. For consequential effects,
  persist the intended operation before dispatch and reconcile by stable identity.
  Use provider idempotency or independent evidence of final acceptance or rejection.
  A missing search result can be a delayed commit. Keep ambiguous attempts unresolved.
  A Skill's own readback does not by itself settle the host audit record.

## How to change the contract

Before drafting an Involute item, compare the original request with this spec on the current
main branch. Cite the revision, identify the working path, affected resource, explicit
restriction and recovery path. If a prior commitment conflicts, record the conflict and seek
an amendment from the owner. Keep historical reasoning available with a direct scope notice.
Change this spec and affected references in the same review as a deliberate policy change.

For each change, show a legal task completing and a boundary still holding. Keep the grant
fixed and change the CLI or wrapper, then keep the command fixed and change the grant or
resource. Exercise interrupted work, old state, a revoked grant and independent work after
a refusal. Use a scripted model and disposable resources. State separately what was verified
with a real integration. Structural checks can verify links and ownership. Reviewers must
still verify that the design and observed behavior match the current contract.
