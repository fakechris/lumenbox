/**
 * Reusable BDD E2E acceptance video recorder and interactive HTML report generator.
 *
 * Captures a Playwright browser session with:
 *   - Floating top-center BDD step pill ("It should ...")
 *   - Synthetic cursor dot + click ripple animation + key combo badge
 *   - Exact [startMs, endMs] timestamps per BDD scenario and per-assertion facts
 *   - Standalone interactive report.html (video + segmented pass/fail timeline + BDD panel)
 *   - Optional ffmpeg MP4 transcode and open-capture compatible event export
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const OVERLAY_INIT_SCRIPT = () => {
  const ensureOverlay = () => {
    if (document.getElementById("__bdd_pill__")) return;
    const style = document.createElement("style");
    style.textContent = `
      #__bdd_pill__ {
        position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
        z-index: 2147483647; pointer-events: none;
        background: rgba(15, 23, 42, 0.9); color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 999px;
        padding: 6px 14px; font: 500 13px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        box-shadow: 0 6px 20px rgba(0,0,0,0.38); backdrop-filter: blur(6px);
        display: none; align-items: center; gap: 8px; max-width: 84vw;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      #__bdd_pill__::before { content: "▶"; color: #60a5fa; font-size: 11px; }
      #__bdd_cursor__ {
        position: fixed; z-index: 2147483646; pointer-events: none;
        width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 999px;
        background: rgba(15, 23, 42, 0.85); border: 2px solid #ffffff;
        box-shadow: 0 2px 8px rgba(0,0,0,0.45); display: none;
        transition: transform 80ms ease-out;
      }
      #__bdd_key__ {
        position: fixed; bottom: 16px; right: 16px; z-index: 2147483647; pointer-events: none;
        background: rgba(15, 23, 42, 0.88); color: #e2e8f0;
        border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 8px;
        padding: 4px 10px; font: 600 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
        display: none; box-shadow: 0 4px 14px rgba(0,0,0,0.35);
      }
      .__bdd_ripple__ {
        position: fixed; z-index: 2147483645; pointer-events: none;
        width: 28px; height: 28px; margin: -14px 0 0 -14px; border-radius: 999px;
        border: 2.5px solid #38bdf8; background: rgba(56, 189, 248, 0.24);
        animation: __bdd_pop__ 480ms ease-out forwards;
      }
      @keyframes __bdd_pop__ {
        0% { transform: scale(0.4); opacity: 1; }
        100% { transform: scale(2.0); opacity: 0; }
      }
    `;
    (document.head || document.documentElement).appendChild(style);

    const pill = document.createElement("div");
    pill.id = "__bdd_pill__";
    const cursor = document.createElement("div");
    cursor.id = "__bdd_cursor__";
    const keyBadge = document.createElement("div");
    keyBadge.id = "__bdd_key__";
    const root = document.body || document.documentElement;
    root.appendChild(pill);
    root.appendChild(cursor);
    root.appendChild(keyBadge);

    let keyTimer = 0;
    window.addEventListener("pointermove", (e) => {
      cursor.style.display = "block";
      cursor.style.left = `${e.clientX}px`;
      cursor.style.top = `${e.clientY}px`;
    }, true);

    window.addEventListener("pointerdown", (e) => {
      cursor.style.display = "block";
      cursor.style.left = `${e.clientX}px`;
      cursor.style.top = `${e.clientY}px`;
      cursor.style.transform = "scale(0.75)";
      setTimeout(() => { cursor.style.transform = "scale(1)"; }, 120);
      const r = document.createElement("div");
      r.className = "__bdd_ripple__";
      r.style.left = `${e.clientX}px`;
      r.style.top = `${e.clientY}px`;
      document.documentElement.appendChild(r);
      setTimeout(() => r.remove(), 500);
      window.__bddRecordEvent__?.({ type: "click", x: Math.round(e.clientX), y: Math.round(e.clientY) });
    }, true);

    window.addEventListener("keydown", (e) => {
      const interesting = e.metaKey || e.ctrlKey || e.altKey || ["Enter", "Escape", "Tab"].includes(e.key);
      if (!interesting) return;
      const parts = [];
      if (e.ctrlKey) parts.push("Ctrl");
      if (e.metaKey) parts.push("Cmd");
      if (e.altKey) parts.push("Alt");
      if (e.shiftKey && parts.length) parts.push("Shift");
      if (!["Control", "Meta", "Alt", "Shift"].includes(e.key)) parts.push(e.key);
      if (!parts.length) return;
      keyBadge.textContent = parts.join("+");
      keyBadge.style.display = "block";
      clearTimeout(keyTimer);
      keyTimer = setTimeout(() => { keyBadge.style.display = "none"; }, 900);
    }, true);
  };

  window.__setBddStep__ = (label) => {
    ensureOverlay();
    const pill = document.getElementById("__bdd_pill__");
    if (!pill) return;
    if (!label) { pill.style.display = "none"; return; }
    pill.textContent = label;
    pill.style.display = "inline-flex";
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureOverlay, { once: true });
  } else {
    ensureOverlay();
  }
};

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function findFfmpeg() {
  try {
    return execFileSync("which", ["ffmpeg"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

export async function launchBrowser(opts = {}) {
  const { chromium } = await import("playwright-core");
  const executablePath = opts.executablePath || process.env.E2E_BROWSER || process.env.UI_LAYOUT_BROWSER;
  return chromium.launch({
    headless: opts.headless ?? true,
    ...(executablePath ? { executablePath } : {}),
  });
}

export function renderReportHtml(report, videoFilename = "recording.webm") {
  const dataJson = JSON.stringify(report).replace(/</g, "\\u003c");
  const metaPairs = Object.entries(report.metadata || {}).filter(([, v]) => v !== undefined && v !== null && v !== "");
  const metaHtml = metaPairs
    .map(([k, v]) => `<span class="meta-pill"><b>${escapeHtml(k)}</b> ${escapeHtml(v)}</span>`)
    .join("");
  const unverifiedHtml = Array.isArray(report.unverified) && report.unverified.length
    ? `<div class="unverified"><b>Not verified:</b> ${report.unverified.map(escapeHtml).join(" · ")}</div>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(report.title)}</title>
<style>
  :root {
    --bg: #0e1014; --panel: #151820; --panel-2: #1b202b; --border: #252b38;
    --text: #e5e7eb; --muted: #94a3b8; --pass: #22c55e; --fail: #ef4444; --accent: #38bdf8;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; height: 100vh; display: flex; flex-direction: column; }
  header { padding: 12px 20px; border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
  .title { font-size: 16px; font-weight: 600; letter-spacing: -0.01em; }
  .meta { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .meta-pill { font-size: 11.5px; color: var(--muted); background: var(--panel); border: 1px solid var(--border); border-radius: 999px; padding: 2px 9px; }
  .meta-pill b { color: var(--text); font-weight: 600; margin-right: 4px; }
  main { flex: 1; display: grid; grid-template-columns: minmax(0, 1.65fr) minmax(330px, 1fr); min-height: 0; }
  @media (max-width: 900px) { main { grid-template-columns: 1fr; height: auto; } body { height: auto; } }
  .stage { display: flex; flex-direction: column; padding: 16px 20px; gap: 12px; min-height: 0; }
  .video-wrap { flex: 1; background: #000; border-radius: 10px; overflow: hidden; display: flex; align-items: center; justify-content: center; border: 1px solid var(--border); min-height: 280px; }
  video { width: 100%; height: 100%; object-fit: contain; }
  .segments { display: flex; gap: 4px; height: 10px; cursor: pointer; align-items: center; }
  .seg { height: 7px; border-radius: 4px; opacity: 0.68; transition: opacity .15s, height .15s; }
  .seg:hover, .seg.active { opacity: 1; height: 10px; }
  .seg.pass { background: var(--pass); }
  .seg.fail { background: var(--fail); }
  .controls { display: flex; align-items: center; gap: 10px; font-size: 12.5px; color: var(--muted); flex-wrap: wrap; }
  .controls button, .controls a { background: var(--panel); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 4px 10px; cursor: pointer; font-size: 12px; text-decoration: none; }
  .controls button:hover, .controls a:hover { background: var(--panel-2); }
  .spacer { flex: 1; }
  .sidebar { border-left: 1px solid var(--border); background: var(--panel); padding: 18px; overflow-y: auto; display: flex; flex-direction: column; gap: 14px; }
  .tally { display: flex; gap: 16px; font-weight: 600; font-size: 13.5px; align-items: center; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 999px; margin-right: 6px; }
  .summary { color: var(--text); font-size: 13.5px; margin: 0; line-height: 1.55; }
  .unverified { font-size: 12px; color: #fbbf24; background: rgba(251, 191, 36, 0.08); border: 1px solid rgba(251, 191, 36, 0.25); border-radius: 8px; padding: 8px 10px; }
  .steps { display: flex; flex-direction: column; gap: 8px; }
  .step { border: 1px solid transparent; border-radius: 10px; padding: 11px 12px; cursor: pointer; transition: background .15s, border-color .15s; background: rgba(255,255,255,0.015); }
  .step:hover { background: rgba(255,255,255,0.04); }
  .step.active { background: rgba(56,189,248,0.09); border-color: rgba(56,189,248,0.4); }
  .step-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
  .step-title { font-weight: 600; font-size: 13.5px; }
  .step-sub { font-size: 12px; color: var(--muted); margin: 2px 0 8px; }
  .fact { display: flex; gap: 8px; font-size: 12.5px; color: #cbd5e1; margin-top: 6px; align-items: flex-start; }
  .badge { flex: none; width: 16px; height: 16px; border-radius: 999px; display: inline-flex; align-items: center; justify-content: center; font-size: 10px; font-weight: 700; margin-top: 2px; }
  .badge.pass { background: var(--pass); color: #052e16; }
  .badge.fail { background: var(--fail); color: #450a0a; }
  .shots { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
  .shots a { font-size: 11px; color: var(--accent); text-decoration: none; border: 1px solid rgba(56,189,248,0.3); border-radius: 6px; padding: 2px 7px; }
</style>
</head>
<body>
<header>
  <span class="title">${escapeHtml(report.title)}</span>
  <div class="meta">${metaHtml}<span class="meta-pill">${escapeHtml(report.createdAt.slice(0, 19).replace("T", " "))} UTC</span></div>
</header>
<main>
  <section class="stage">
    <div class="video-wrap"><video id="vid" src="${escapeHtml(videoFilename)}" controls playsinline></video></div>
    <div class="segments" id="segments" role="tablist" aria-label="BDD steps timeline"></div>
    <div class="controls">
      <button id="prevBtn" title="Previous step (←)">⏮</button>
      <button id="playBtn" title="Play / Pause (Space)">⏯</button>
      <button id="nextBtn" title="Next step (→)">⏭</button>
      <span id="timeLabel">0:00 / 0:00</span>
      <span id="activeTitle" style="color:var(--text);font-weight:500"></span>
      <span class="spacer"></span>
      <button id="speedBtn" title="Playback speed">1x</button>
      <a href="${escapeHtml(videoFilename)}" download>Download</a>
    </div>
  </section>
  <aside class="sidebar">
    <div class="tally">
      <span><i class="dot" style="background:var(--pass)"></i>${report.passed} passed</span>
      <span><i class="dot" style="background:var(--fail)"></i>${report.failed} failed</span>
    </div>
    <p class="summary">${escapeHtml(report.summary)}</p>
    ${unverifiedHtml}
    <div class="steps" id="steps"></div>
  </aside>
</main>
<script>
const REPORT = ${dataJson};
const vid = document.getElementById('vid');
const segEl = document.getElementById('segments');
const stepsEl = document.getElementById('steps');
const timeLabel = document.getElementById('timeLabel');
const activeTitle = document.getElementById('activeTitle');
const speedBtn = document.getElementById('speedBtn');
const totalMs = Math.max(1, REPORT.durationMs || 1);
const fmt = (s) => { const m = Math.floor(s / 60), r = Math.floor(s % 60); return m + ':' + String(r).padStart(2, '0'); };
const esc = (s) => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

const stepNodes = [], segNodes = [];
let activeIdx = 0;
const jumpTo = (idx) => {
  const st = REPORT.steps[idx];
  if (!st) return;
  activeIdx = idx;
  vid.currentTime = st.startMs / 1000;
  vid.play().catch(() => {});
};

REPORT.steps.forEach((st, idx) => {
  const ok = st.assertions.every(a => a.passed);
  const dur = Math.max(500, st.endMs - st.startMs);
  const seg = document.createElement('div');
  seg.className = 'seg ' + (ok ? 'pass' : 'fail');
  seg.style.flex = String(dur);
  seg.title = st.title + ' (' + fmt(st.startMs / 1000) + ')';
  seg.onclick = () => jumpTo(idx);
  segEl.appendChild(seg);
  segNodes.push(seg);

  const pCount = st.assertions.filter(a => a.passed).length;
  const card = document.createElement('div');
  card.className = 'step';
  card.onclick = () => jumpTo(idx);
  const shots = (st.screenshots || []).map(p => '<a href="' + esc(p) + '" target="_blank" onclick="event.stopPropagation()">Screenshot</a>').join('');
  card.innerHTML =
    '<div class="step-head"><span class="step-title">' + esc(st.title) + '</span><span style="font-size:11.5px;color:var(--muted)">' + fmt(st.startMs / 1000) + '</span></div>' +
    '<div class="step-sub">' + pCount + '/' + st.assertions.length + ' passed</div>' +
    st.assertions.map(a => '<div class="fact"><span class="badge ' + (a.passed ? 'pass' : 'fail') + '">' + (a.passed ? '✓' : '✕') + '</span><span>' + esc(a.fact) + '</span></div>').join('') +
    (shots ? '<div class="shots">' + shots + '</div>' : '');
  stepsEl.appendChild(card);
  stepNodes.push(card);
});

document.getElementById('playBtn').onclick = () => vid.paused ? vid.play() : vid.pause();
document.getElementById('prevBtn').onclick = () => jumpTo(Math.max(0, activeIdx - 1));
document.getElementById('nextBtn').onclick = () => jumpTo(Math.min(REPORT.steps.length - 1, activeIdx + 1));
const speeds = [1, 1.5, 2];
let sp = 0;
speedBtn.onclick = () => { sp = (sp + 1) % speeds.length; vid.playbackRate = speeds[sp]; speedBtn.textContent = speeds[sp] + 'x'; };

window.addEventListener('keydown', (e) => {
  if (e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
  if (e.code === 'Space') { e.preventDefault(); vid.paused ? vid.play() : vid.pause(); }
  if (e.key === 'ArrowLeft') { e.preventDefault(); jumpTo(Math.max(0, activeIdx - 1)); }
  if (e.key === 'ArrowRight') { e.preventDefault(); jumpTo(Math.min(REPORT.steps.length - 1, activeIdx + 1)); }
});

vid.ontimeupdate = () => {
  const ms = vid.currentTime * 1000;
  timeLabel.textContent = fmt(vid.currentTime) + ' / ' + fmt(Number.isFinite(vid.duration) ? vid.duration : totalMs / 1000);
  let active = -1;
  REPORT.steps.forEach((st, i) => { if (ms >= st.startMs && ms <= st.endMs) active = i; });
  if (active >= 0) activeIdx = active;
  stepNodes.forEach((n, i) => n.classList.toggle('active', i === active));
  segNodes.forEach((n, i) => n.classList.toggle('active', i === active));
  activeTitle.textContent = active >= 0 ? REPORT.steps[active].title : '';
};
</script>
</body>
</html>`;
}

export async function createBddRecorder({
  browser,
  title,
  outDir,
  viewport = { width: 1360, height: 860 },
  extraHTTPHeaders,
  metadata = {},
  transcodeMp4 = true,
}) {
  mkdirSync(outDir, { recursive: true });
  const shotsDir = join(outDir, "shots");
  const context = await browser.newContext({
    viewport,
    extraHTTPHeaders,
    recordVideo: { dir: outDir, size: viewport },
  });
  await context.addInitScript(OVERLAY_INIT_SCRIPT);

  const startedAt = Date.now();
  const events = [];
  const steps = [];
  let shotCounter = 0;

  const page = await context.newPage();
  await page.exposeFunction("__bddRecordEvent__", (ev) => {
    events.push({ ...ev, source_ms: Date.now() - startedAt });
  });

  const setBanner = async (label) => {
    try { await page.evaluate((t) => window.__setBddStep__?.(t), label); } catch { /* page navigating */ }
  };

  return {
    context,
    page,
    events,
    async step(stepTitle, fn) {
      const startMs = Date.now() - startedAt;
      events.push({ type: "step_start", title: stepTitle, source_ms: startMs });
      await setBanner(stepTitle);
      const assertions = [];
      const screenshots = [];
      const handle = {
        assert(fact, passed = true) {
          assertions.push({ fact: String(fact), passed: Boolean(passed) });
        },
        banner: setBanner,
        async screenshot(name) {
          mkdirSync(shotsDir, { recursive: true });
          const safe = String(name || `shot-${++shotCounter}`).replace(/[^a-zA-Z0-9._-]+/g, "-");
          const file = safe.endsWith(".png") ? safe : `${safe}.png`;
          await page.screenshot({ path: join(shotsDir, file) });
          screenshots.push(`shots/${file}`);
        },
      };
      try {
        await fn(handle);
      } catch (err) {
        assertions.push({ fact: `Step threw error: ${err?.message ?? String(err)}`, passed: false });
      }
      if (assertions.length === 0) {
        assertions.push({ fact: "Step completed without explicit assertion.", passed: true });
      }
      await page.waitForTimeout(800);
      const endMs = Date.now() - startedAt;
      events.push({ type: "step_end", title: stepTitle, source_ms: endMs });
      steps.push({ title: stepTitle, startMs, endMs, assertions, screenshots });
    },
    async finish({ summary = "", unverified = [] } = {}) {
      await setBanner("");
      const durationMs = Date.now() - startedAt;
      const video = page.video();
      await context.close();
      const rawVideoPath = video ? await video.path() : null;
      const webmPath = join(outDir, "recording.webm");
      if (rawVideoPath && rawVideoPath !== webmPath && existsSync(rawVideoPath)) {
        renameSync(rawVideoPath, webmPath);
      }

      let videoFile = "recording.webm";
      let videoPath = webmPath;
      const ffmpeg = transcodeMp4 ? findFfmpeg() : null;
      if (ffmpeg && existsSync(webmPath)) {
        const mp4Path = join(outDir, "recording.mp4");
        try {
          execFileSync(ffmpeg, [
            "-y", "-i", webmPath,
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-crf", "24",
            mp4Path,
          ], { stdio: "ignore", timeout: 60000 });
          videoFile = "recording.mp4";
          videoPath = mp4Path;
        } catch {
          // Keep recording.webm when libx264 is unavailable
        }
      }

      let passed = 0, failed = 0;
      for (const st of steps) {
        for (const a of st.assertions) {
          if (a.passed) passed++; else failed++;
        }
      }

      const report = {
        title,
        createdAt: new Date().toISOString(),
        durationMs,
        passed,
        failed,
        summary,
        unverified,
        metadata: { viewport: `${viewport.width}x${viewport.height}`, ...metadata },
        videoFile,
        steps,
      };

      const reportJsonPath = join(outDir, "report.json");
      const eventsJsonPath = join(outDir, "screenplay-events.json");
      const htmlPath = join(outDir, "report.html");
      writeFileSync(reportJsonPath, JSON.stringify(report, null, 2));
      writeFileSync(eventsJsonPath, JSON.stringify({
        recording: { path: basename(videoPath), dimensions: viewport, events },
      }, null, 2));
      writeFileSync(htmlPath, renderReportHtml(report, videoFile));

      return { report, outDir, reportJsonPath, eventsJsonPath, htmlPath, videoPath };
    },
  };
}
