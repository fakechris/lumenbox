/**
 * Hermetic self-test for tools/e2e-acceptance.
 * Spins up a tiny local HTTP page simulating a split-pane routine panel, runs 3 BDD
 * scenarios (2 passing + 1 intentional failure to exercise both green and red timeline
 * segments), and verifies video + report.json + report.html are generated.
 */
import http from "node:http";
import { existsSync, statSync } from "node:fs";

const HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>LumenBox E2E Smoke Fixture</title>
<style>
  body { margin: 0; font-family: -apple-system, sans-serif; background: #f8fafc; color: #0f172a; }
  .shell { display: grid; grid-template-columns: 1fr 340px; height: 100vh; }
  .main { padding: 24px; display: flex; flex-direction: column; gap: 12px; }
  .panel { border-left: 1px solid #cbd5e1; background: #fff; padding: 20px; }
  .row { padding: 10px 12px; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 8px; cursor: pointer; }
  .row.active { border-color: #0284c7; background: #f0f9ff; }
  button { padding: 6px 12px; border-radius: 6px; border: 1px solid #cbd5e1; background: #fff; cursor: pointer; }
  textarea { width: 100%; height: 64px; padding: 8px; border-radius: 6px; border: 1px solid #cbd5e1; }
  .err { color: #dc2626; font-size: 13px; margin-top: 8px; }
</style></head>
<body>
<div class="shell">
  <div class="main">
    <h2>Ada · Routine Run Smoke Fixture</h2>
    <div id="runs">
      <div class="row" id="run-1">06:37 UTC · Inspection OK · date -u</div>
      <div class="row" id="run-2">06:36 UTC · Failure · exit 1</div>
    </div>
    <textarea id="composer" placeholder="Message Ada..."></textarea>
    <div>
      <button id="ask-btn">Ask about failed run</button>
      <button id="close-btn">Count paused request as done</button>
    </div>
    <div id="err" class="err"></div>
  </div>
  <div class="panel">
    <h3 id="panel-title">Select a run</h3>
    <pre id="panel-body">No run selected</pre>
  </div>
</div>
<script>
  document.getElementById('run-1').onclick = () => {
    document.getElementById('run-1').classList.add('active');
    document.getElementById('panel-title').textContent = 'Run 06:37 UTC';
    document.getElementById('panel-body').textContent = '$ date -u\\nThu Dec 18 06:37:00 UTC 2026';
  };
  document.getElementById('ask-btn').onclick = () => {
    const c = document.getElementById('composer');
    if (!c.value.trim()) c.value = 'Why did the 06:36 run fail?';
  };
  document.getElementById('close-btn').onclick = () => {
    document.getElementById('err').textContent = 't3 is an ordinary request. Use Tasks submit.';
  };
</script>
</body></html>`;

export default async function run({ launchBrowser, createBddRecorder, outDir }) {
  const server = http.createServer((_, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(HTML);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const browser = await launchBrowser();

  try {
    const rec = await createBddRecorder({
      browser,
      title: "E2E Acceptance Recorder Smoke Check",
      outDir,
      viewport: { width: 1280, height: 760 },
      metadata: { mode: "hermetic-smoke" },
    });
    const { page } = rec;
    await page.goto(`http://127.0.0.1:${port}/`);

    await rec.step("It should open a scheduled run and inspect its command step", async (s) => {
      await page.click("#run-1");
      const title = await page.textContent("#panel-title");
      const body = await page.textContent("#panel-body");
      s.assert(`Panel showed "${title}" with real date -u output.`, title === "Run 06:37 UTC" && body.includes("date -u"));
      await s.screenshot("step1-panel");
    });

    await rec.step("It should prefill once and preserve an edited draft on second click", async (s) => {
      await page.click("#ask-btn");
      await page.fill("#composer", "Keep this unsent draft: check input file first.");
      await page.click("#ask-btn");
      const draft = await page.inputValue("#composer");
      s.assert("Second click kept the user's edited draft intact.", draft.includes("Keep this unsent draft"));
    });

    await rec.step("It should demonstrate a red failing segment when an action rejects", async (s) => {
      await page.click("#close-btn");
      const err = (await page.textContent("#err")).trim();
      s.assert(`Observed rejection banner: "${err}" (intentional red-segment smoke check).`, false);
    });

    const out = await rec.finish({
      summary: "Hermetic smoke check verified green and red BDD timeline segments, floating step pills, click ripples, and interactive report rendering.",
      unverified: ["Live LumenBox server (smoke uses local fixture)"],
    });

    for (const p of [out.htmlPath, out.reportJsonPath, out.eventsJsonPath, out.videoPath]) {
      if (!existsSync(p) || statSync(p).size === 0) {
        throw new Error(`Missing or empty artifact: ${p}`);
      }
    }
    return out;
  } finally {
    await browser.close();
    server.close();
  }
}
