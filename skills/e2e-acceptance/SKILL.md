---
name: e2e-acceptance
description: "Use when verifying user-facing changes, a release candidate, or a set of merged PRs end-to-end on the real LumenBox UI. Runs an isolated real instance, executes 3-5 BDD scenarios in Playwright while recording a video with live step annotations and click ripples, and produces an interactive HTML acceptance report with a segmented pass/fail timeline."
---

# Real-UI E2E Acceptance with BDD Video Report

Use this skill whenever automated unit tests and fixture screenshots are not enough and a person wants visual, end-to-end proof on the real running application before merging or releasing.

## Hard Rules

1. **Isolate the test installation.** Always start the app under a fresh temporary directory (`mktemp -d`), with dedicated `HOME`, `AGENTBOX_HOME`, `AGENTBOX_CONTAINER`, and loopback port. Never touch `~/.agentbox` or the user's live box.
2. **Test the real path.** Run the real web server and real model provider whenever credentials exist. Never replace the core behavior under test with a stub just to make a recording look green.
3. **Respect external safety boundaries.** Never post messages to real external channels (DingTalk, Feishu, Slack, email, GitHub comments) unless explicitly authorized. When credentials are missing, skip that channel and state honestly in the report summary that it was not tested.
4. **Never hide a failure.** Record the exact error message and UI state observed. A first-pass report with red segments is valuable evidence, not something to paper over.
5. **Re-record after fixes.** When fixing bugs found during acceptance, work in a fresh `git worktree` off `origin/main`, add automated regression tests, and **re-run and re-record** the real-UI acceptance until `0 failed`.
6. **Never merge without permission.** Open or update PRs when asked, attach the evidence, and leave merging to the user.

## Workflow

### Step 1: Check Toolchain

```bash
node tools/e2e-acceptance/cli.mjs doctor
```

Confirm `node >= 22`, `playwright-core`, and Chromium are ready (`ffmpeg` is optional for `.mp4` transcoding).

### Step 2: Translate the Request into 3 to 5 BDD Scenarios

Before writing code or starting a browser, convert the user's acceptance checklist into 3 to 5 observable scenarios:

- Phrase every scenario title as: `It should <observable user outcome>`
- Under each scenario, list 1 to 3 concrete assertions backed by on-screen facts (exact text, state transitions, wide and narrow viewport layout checks, console/API error checks).
- Target **45 to 90 seconds** total runtime so a reviewer can watch the whole clip in one sitting.

### Step 3: Write and Run the Scenario Script

Create a scenario script (for example under `/tmp/accept-<feature>.mjs`) that exports a default async function and uses `createBddRecorder`:

```js
export default async function run({ launchBrowser, createBddRecorder, outDir }) {
  const browser = await launchBrowser();
  const rec = await createBddRecorder({
    browser,
    title: "Routine Run Panel Acceptance",
    outDir,
    viewport: { width: 1360, height: 860 },
    metadata: { commit: "40d98378", model: "MiniMax-M3.1-Flash" },
  });

  try {
    const { page } = rec;
    await page.goto("http://127.0.0.1:7786/?lang=zh");

    await rec.step("It should show two real scheduled runs and their full process", async (s) => {
      // Perform real clicks/typing on the page...
      s.assert("Both runs show distinct UTC outputs and a real date -u step.", true);
    });

    return await rec.finish({
      summary: "All scoped checks passed on 40d98378 with real MiniMax.",
      unverified: ["DingTalk channel (no credentials; nothing posted)"],
    });
  } finally {
    await browser.close();
  }
}
```

Execute it through the CLI:

```bash
node tools/e2e-acceptance/cli.mjs run /tmp/accept-feature.mjs --out /tmp/accept-report
```

This produces inside `--out`:
- `recording.webm` (and `recording.mp4` when `ffmpeg` is available)
- `report.json` (structured BDD results + exact millisecond segments)
- `screenplay-events.json` (pointer & step timing for optional `open-capture` zoom/speedup editing)
- `report.html` (standalone offline interactive report: video player + segmented red/green seek bar + right-hand BDD panel)

### Step 4: Optional Video Polish (`open-capture`)

If a recording contains long idle waits (for example waiting 30s for a real model turn) or small UI details:
1. Convert `screenplay-events.json` into an `open-capture` `screenplay.json` (speed up idle spans with `speed: 4.0`, zoom `1.4-1.8` onto key clicks, redact any sensitive fields).
2. Render the edited `.mp4`, then re-bind the interactive HTML report:

```bash
node tools/e2e-acceptance/cli.mjs render /tmp/accept-report/report.json --video edited.mp4
```

### Step 5: Report Honestly to the User

Summarize the outcome in the exact structure a reviewer needs:
- **Tally**: `<N> passed, <M> failed` (plus commit SHA and model/environment used)
- **Defects found** (grouped by severity: release-blocking vs UX polish), quoting exact observed text
- **Unverified scope**: explicitly list anything not tested and why
- **Artifacts**: absolute paths to `report.html` and the video file
