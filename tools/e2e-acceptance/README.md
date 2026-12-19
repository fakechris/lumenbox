# LumenBox E2E Acceptance Recorder

Reusable Playwright-based BDD video recorder and interactive HTML acceptance report generator.
Designed to pair with `skills/e2e-acceptance/SKILL.md`.

## Quick Start

```bash
# 1. Verify Node, playwright-core, Chromium, and optional ffmpeg
node tools/e2e-acceptance/cli.mjs doctor

# 2. Run the hermetic smoke check (generates real video + report.html with green & red segments)
node tools/e2e-acceptance/cli.mjs smoke --out /tmp/e2e-smoke

# 3. Run a custom acceptance scenario script
node tools/e2e-acceptance/cli.mjs run /path/to/scenario.mjs --out /tmp/my-acceptance

# 4. Re-render report.html after post-processing video with open-capture or ffmpeg
node tools/e2e-acceptance/cli.mjs render /tmp/my-acceptance/report.json --video edited.mp4
```

## Outputs

Every run writes four files into `--out`:

- `recording.mp4` (or `recording.webm` if `ffmpeg` is not installed): screen recording with floating top-center BDD step pill, synthetic cursor, click ripples, and key-combo badges.
- `report.json`: structured pass/fail counts, scenario timestamps (`startMs`, `endMs`), assertions, and metadata.
- `screenplay-events.json`: pointer & step timing sidecar for optional `open-capture` zoom/speedup rendering.
- `report.html`: offline single-file viewer with segmented red/green clickable timeline bar, playback speed controls, keyboard shortcuts (`Space`, `←`, `→`), and right-hand BDD evidence panel.
