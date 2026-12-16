<!-- doc: 128-unattended-alert-loop
     title: The unattended alert loop: setting it up, and how its acceptance was tested
     family: guide
     status: current
     audience: user
     updated: 2026-12-16
-->
# The unattended alert loop: setting it up, and how its acceptance was tested

An organisation can give each of its agents one loop to run on its own: watch the alerts, judge
which are real, fix what it can in its own computer (writing a program when that is the way),
check the fix held, and say how each run ended. A person is told only when one is needed, and the
host does the telling. This page says how to set it up and what was tested before it was called
done (INV-3004). 中文版：[128-unattended-alert-loop.zh](128-unattended-alert-loop.zh.md).

## Setting it up: three things

1. **The organisation runs continuously.** On an organisation installation this is the default
   (docs/111): spend lines only alert, a long piece of work goes on while it makes progress, and a
   failing routine backs off instead of pausing. Leave it so for the agents that run the loop.
2. **The help webhook.** In Settings → Team, an Admin sets the organisation's help webhook
   (docs/127). Everything that needs a person — a run that needs a credential, a run that failed,
   one that ended without saying how it went — reaches it as one signed event per episode, and the
   same episode is one item under "Needs you" in the app.
3. **The template.** Create the agent from the Security operations template. It brings the skill
   "Alert loop" (the five steps) and the routine "Alert loop watch", which arrives paused. Fill in:
   - the timezone;
   - the command that prints the open alerts, one per line, the alert id first;
   - how far it may go: `read-only` (it recommends and changes nothing) or `act` (it may write and
     run programs in its own computer).
   Then, in Automations, press **Try the check** once and turn the routine on. It runs every 15
   minutes, and at once whenever something calls its URL (shown in Settings → Automations).

For host delivery declare `outbound: send_alert:dingtalk:<chat id>` and approve the
routine version using the Outbox or Automation settings. Until all declared routes are approved,
sandbox shell commands run offline. A command requiring the network (`network: true`) is refused
before launch and the run records the block. A skill with its own CLI can instead keep its
normal command policy without declaring a host route. Verify delivery with the sender’s receipt.

New installations include `delivery.py` in the Alert loop skill. An authorized CLI
sender can reserve each action, occurrence and destination before dispatch. The
wrapper commits a batch to one SQLite journal in the sandbox. Any pending or sent key
prevents launching that batch. Independent alerts may form a separate batch.
Only verified final rejection of the whole attempt allows another try. The wrapper
cannot authenticate evidence or cover sends outside that journal. Existing
installations are unchanged. See the skill's `SKILL.md` for usage.

Apply the template to every agent that should run the
loop: each agent has its own computer, so each has its own routine, cursor and run history.

The old "Critical alert watch" routine stays in the template: it only reads and recommends.

## What each run does

| Step | What happens | Where it is decided |
|---|---|---|
| Watch | Before a timed window the host runs the routine's `check.sh` in the agent's computer; nothing new starts no model turn. What it found stays owed until a run ends **done** or **noop**. | `src/host/routine-check.ts` |
| Judge | The model gives each new alert a verdict: noise, known, act, or person. | the routine and the skill |
| Act | With `act`, the model writes a program under `/home/box/work/alert-loop/scripts/` and runs it. A long run is not cut at a number of calls or rounds while it makes progress. | `src/host/continuous-work.ts`, `src/host/turn.ts` |
| Check | The model runs the source again; a fix that did not hold is not done. | the skill |
| Declare | `ReportRoutineOutcome`: done, noop, blocked (with `needsHuman` when a person must act) or failed. Ending without it is **unreported**, and the owner sees it. | `src/host/routine-outcome.ts` |

## Retrying an alert

For an incoming webhook, use a JSON string field `alertId` with a unique ID per occurrence. Reuse it only for a redelivery. Use the same ID in the first column of the check. The ID must be nonempty, contain no whitespace and fit in 269 UTF-8 bytes. An active or completed occurrence in that routine and sandbox is acknowledged without another webhook run. An ordinary webhook without this field keeps its previous behavior.

Open the run history in Automations to see the assigned IDs, child reports and notification event IDs. A notification ID links to the delivery log. It does not prove receipt. For host-managed chat sends, a retry with the same alert set, destination, action and exact message reuses a confirmed delivery. A changed message, including a recovery report, is sent separately. The host retries connection failures before dispatch. Without an owner, a signed-in administrator with access can verify uncertain deliveries. An explicit no-action result with no open help completes that occurrence. Use a new ID for any new decision. Closing help ends the occurrence without another run. If the recipient may have received a send, the agent owner should check the recipient's records before marking it delivered or not delivered. Confirmation alone does not send anything. Keep the ID stable across retries. External programs and connectors need their own idempotency keys or receipts.

## The acceptance: seven things, and the test for each

Each item is an assertion in a test that drives the host's real loop — the scheduler and its run
ledger, the routine's own `check.sh` run with a real shell, the turns and their tools, the policy
gate, the exception list, the help webhook with its outbox and signature, and the notices — with a
scripted model and a file for an alert source.

| Item | What is shown | Test |
|---|---|---|
| 持续监控 Continuous monitoring | Windows back to back; nothing new is one quiet line, not a turn; the cursor moves only on done or noop; the windows a stopped host missed are said once and the next window catches up on everything that arrived | `src/host/alert-loop-acceptance.test.ts` |
| 复杂判断 Judgment | A window with a real alert and a noise alert: only the real one is acted on and the run is done; a window of noise only is noop | `src/host/alert-loop-acceptance.test.ts` |
| 编程处理 Programming | The agent writes a program in its computer and runs it on the alert; a run of 450 program calls goes past the 60-call budget and the 400-round turn into a fresh turn and ends done | `src/host/alert-loop-acceptance.test.ts`, `src/host/alert-loop-long-run.test.ts` |
| 结果复核 Review | The agent checks the source after the fix; a fix that did not hold ends blocked, not done, and the next window runs for that alert again | `src/host/alert-loop-acceptance.test.ts` |
| 异常求助 Asking for help | A missing credential is exactly one signed webhook event with a stable id and one item and reminder in the app, from the same episode; nothing goes to a business chat; once acknowledged it is not told again; the next done resolves it | `src/host/alert-loop-recovery.test.ts` |
| 失败恢复 Failure recovery | Failures in a row never pause the routine; it backs off; one alert for the whole failure window on the webhook and in the app; the next success is one recovery notice on both | `src/host/alert-loop-recovery.test.ts` |
| 下一轮自动运行 The next round | After the recovery the routine is on its normal cadence, and the alerts that arrived during the failures are handled in the recovery run | `src/host/alert-loop-recovery.test.ts` |

The 2026-12-11 incident's shapes, in `src/host/alert-loop-incident.test.ts`: a run that ends in
prose without declaring is unreported and reaches the owner; a shell send the host refuses blocks
the run, and a `done` declared after it does not change that; tool calls whose arguments arrive
empty fail the run as a protocol error. The template's own files are checked in
`src/host/alert-loop-template.test.ts`, including `check.sh` run against a fake source.

Two gaps were found and fixed while writing these tests:

- A blocked or unreported run used to clear what the check had found, so the alert it had not
  handled was never looked at again by the loop. Now only done and noop clear it.
- At a turn's 400th round the host withholds tools so the model says where it is. A model that
  obeyed ended the turn there, and a routine's long run ended unreported. For a continuous agent's
  own work the last round now keeps its tools and the turn goes on in a fresh one while it makes
  progress; a Goal and a personal agent are as before.

One consequence to know: a routine blocked on something only a person can give (a credential) now
runs again at each window until that is given. The webhook and the app hear it once per episode;
the runs cost a turn each.

## What these tests do not verify

- **No real model.** The model is a script. Whether a real model judges alerts well, writes a
  working program, checks its fix honestly and declares the right outcome is not tested here.
- **No real alert source.** The source is a file; the real platform's command, its sign-in, its
  rate limits and its output format are not exercised.
- **No real webhook receiver.** The receiver is a server on the test machine; a real one's
  TLS, network path, slowness and answers are not.
- **No real chat.** The business chat and the people's in-app reminders are recorded, not
  delivered; a chat channel's own failures are not part of this.
- **No real sandbox.** The agent's program is recorded and its effect on the source simulated; only
  the routine's `check.sh` and `source.sh` run in a real shell.

## Checks a person should make in a real organisation

1. Set the help webhook and press **Send a test event**; check the receiver verifies the signature
   (docs/127) and dedupes on the event id.
2. Apply the template to one agent with `read-only`, fill in the real alert command, press
   **Try the check**, and turn the routine on. Watch an hour of windows in Automations: quiet
   windows are one "unchanged" line each.
3. Raise a harmless test alert in the platform. Check the next run's verdict, the recommendation in
   the run history, and that its outcome is done or noop.
4. Remove the platform's credential from the agent's sandbox for one window. Check exactly one webhook event
   and one item under "Needs you", and no message in any business chat; restore it and check the
   resolution event.
5. Switch the model to a wrong endpoint for two windows. Check the routine is not paused, the
   webhook gets one `run.failed`, and the first good run sends one `run.failed.resolved` and one
   recovery line.
6. Switch to `act` only after these checks. Before approval, verify a command with
   `network: true` is refused before launch. Then approve the first declared message in the Outbox.
7. After a day, read the run history: every run has an outcome, and no run is unreported.
