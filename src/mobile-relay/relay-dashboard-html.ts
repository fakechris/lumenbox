/**
 * Zero-dependency Cacti-style HTML/SVG monitoring dashboard served by the relay admin port.
 * Uses plain inline SVG charts (green area fill + crisp blue stroke, Current/Average/Max/Total
 * legends) with no external CDN requests, scripts, or fonts.
 */

export const RELAY_DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>LumenBox Relay Dashboard</title>
<style>
  :root {
    --bg: #f3f5f8;
    --panel: #ffffff;
    --border: #d8dee6;
    --grid: #e6ebf1;
    --text: #161e29;
    --muted: #596779;
    --up: #16a34a;
    --up-fill: rgba(22, 163, 74, 0.28);
    --down: #2563eb;
    --sock: #64748b;
    --sock-fill: rgba(100, 116, 139, 0.16);
    --mem: #7c3aed;
    --mem-fill: rgba(124, 58, 237, 0.18);
    --err1: #d97706;
    --err2: #dc2626;
    --err3: #0891b2;
    --err4: #6b7280;
    --accent: #0f766e;
    --badge-host: #dcfce7;
    --badge-host-fg: #166534;
    --badge-sess: #dbeafe;
    --badge-sess-fg: #1e40af;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0f141b;
      --panel: #161d26;
      --border: #2a3442;
      --grid: #222b37;
      --text: #e6edf5;
      --muted: #93a1b4;
      --up: #22c55e;
      --up-fill: rgba(34, 197, 94, 0.25);
      --down: #60a5fa;
      --sock: #94a3b8;
      --sock-fill: rgba(148, 163, 184, 0.16);
      --mem: #a78bfa;
      --mem-fill: rgba(167, 139, 250, 0.18);
      --badge-host: rgba(34, 197, 94, 0.18);
      --badge-host-fg: #86efac;
      --badge-sess: rgba(96, 165, 250, 0.18);
      --badge-sess-fg: #93c5fd;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font-family: var(--sans);
    font-size: 13px;
    line-height: 1.45;
  }
  header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 18px;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
  }
  .brand { display: flex; align-items: baseline; gap: 10px; }
  .brand h1 { margin: 0; font-size: 15px; font-weight: 700; letter-spacing: 0.2px; }
  .brand span { color: var(--muted); font-family: var(--mono); font-size: 12px; }
  .controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .btn-group { display: inline-flex; border: 1px solid var(--border); border-radius: 6px; overflow: hidden; }
  .btn-group button {
    border: 0;
    background: var(--panel);
    color: var(--text);
    padding: 5px 10px;
    font: 600 12px var(--mono);
    cursor: pointer;
    border-right: 1px solid var(--border);
  }
  .btn-group button:last-child { border-right: 0; }
  .btn-group button.active { background: var(--accent); color: #fff; }
  select, a.link-btn {
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--panel);
    color: var(--text);
    padding: 5px 9px;
    font: 500 12px var(--mono);
    text-decoration: none;
  }
  main { max-width: 1280px; margin: 0 auto; padding: 14px 18px 28px; display: grid; gap: 14px; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
  .kpi {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 10px 12px;
  }
  .kpi .label { color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; }
  .kpi .val { font-family: var(--mono); font-size: 18px; font-weight: 700; margin-top: 2px; }
  .kpi .sub { color: var(--muted); font-family: var(--mono); font-size: 11px; margin-top: 2px; }
  .charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(460px, 1fr)); gap: 14px; }
  @media (max-width: 600px) { .charts { grid-template-columns: 1fr; } }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 6px;
    overflow: hidden;
  }
  .card-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
    font-weight: 600;
    font-size: 12px;
  }
  .card-head small { color: var(--muted); font-family: var(--mono); font-weight: 400; }
  .chart-wrap { padding: 8px 10px 2px; }
  svg.plot { width: 100%; height: 190px; display: block; }
  .legend {
    width: 100%;
    border-collapse: collapse;
    font-family: var(--mono);
    font-size: 11px;
    border-top: 1px solid var(--border);
  }
  .legend th, .legend td { padding: 4px 10px; text-align: right; border-bottom: 1px solid var(--grid); }
  .legend th:first-child, .legend td:first-child { text-align: left; }
  .legend tr:last-child td { border-bottom: 0; }
  .legend th { color: var(--muted); font-weight: 600; }
  .swatch { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; }
  table.conn { width: 100%; border-collapse: collapse; font-family: var(--mono); font-size: 12px; }
  table.conn th, table.conn td { padding: 6px 12px; text-align: left; border-bottom: 1px solid var(--grid); }
  table.conn th { color: var(--muted); font-size: 11px; font-weight: 600; }
  table.conn tr:last-child td { border-bottom: 0; }
  table.conn td.num, table.conn th.num { text-align: right; }
  .badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 11px; font-weight: 600; }
  .badge.host { background: var(--badge-host); color: var(--badge-host-fg); }
  .badge.session { background: var(--badge-sess); color: var(--badge-sess-fg); }
  .empty { color: var(--muted); padding: 14px 12px; text-align: center; }
  .error-banner {
    display: none;
    padding: 8px 12px;
    border-radius: 6px;
    background: rgba(220, 38, 38, 0.12);
    border: 1px solid rgba(220, 38, 38, 0.4);
    color: var(--err2);
    font-family: var(--mono);
    font-size: 12px;
  }
  .scroll-x { overflow-x: auto; }
</style>
</head>
<body>
<header>
  <div class="brand">
    <h1>lumenbox-relay</h1>
    <span id="meta">loading…</span>
  </div>
  <div class="controls">
    <div class="btn-group" id="windows">
      <button type="button" data-w="1h" class="active">1h</button>
      <button type="button" data-w="24h">24h</button>
      <button type="button" data-w="7d">7d</button>
      <button type="button" data-w="30d">30d</button>
    </div>
    <select id="refresh" aria-label="Auto refresh">
      <option value="2000">2s</option>
      <option value="10000">10s</option>
      <option value="0">paused</option>
    </select>
    <a class="link-btn" href="/metrics">/metrics</a>
  </div>
</header>
<main>
  <div id="err" class="error-banner"></div>
  <section class="kpis" id="kpis"></section>
  <section class="charts">
    <div class="card">
      <div class="card-head"><span>Traffic (Upstream / Downstream)</span><small id="traffic-step"></small></div>
      <div class="chart-wrap"><svg class="plot" id="chart-traffic" viewBox="0 0 640 190"></svg></div>
      <table class="legend" id="legend-traffic"></table>
    </div>
    <div class="card">
      <div class="card-head"><span>Active Connections</span><small id="conn-step"></small></div>
      <div class="chart-wrap"><svg class="plot" id="chart-conn" viewBox="0 0 640 190"></svg></div>
      <table class="legend" id="legend-conn"></table>
    </div>
    <div class="card">
      <div class="card-head"><span>Errors &amp; Limits (per bucket)</span><small id="err-step"></small></div>
      <div class="chart-wrap"><svg class="plot" id="chart-err" viewBox="0 0 640 190"></svg></div>
      <table class="legend" id="legend-err"></table>
    </div>
    <div class="card">
      <div class="card-head"><span>Memory (RSS)</span><small id="mem-step"></small></div>
      <div class="chart-wrap"><svg class="plot" id="chart-mem" viewBox="0 0 640 190"></svg></div>
      <table class="legend" id="legend-mem"></table>
    </div>
  </section>
  <section class="card">
    <div class="card-head">
      <span>Active Connections (anonymized)</span>
      <small id="active-note">No route IDs, IPs, keys, or payloads are displayed.</small>
    </div>
    <div class="scroll-x" id="active-wrap"></div>
  </section>
</main>
<script>
(() => {
  let win = "1h";
  let timer = null;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));

  function fmtBytes(n) {
    if (!Number.isFinite(n) || n <= 0) return "0 B";
    const u = ["B", "KB", "MB", "GB", "TB"];
    let i = 0, v = n;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
    return (v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)) + " " + u[i];
  }
  function fmtBps(n) { return fmtBytes(n) + "/s"; }
  function fmtNum(n) {
    if (!Number.isFinite(n)) return "0";
    return Number.isInteger(n) ? String(n) : n.toFixed(1);
  }
  function fmtDur(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (d > 0) return d + "d " + h + "h";
    if (h > 0) return h + "h " + m + "m";
    if (m > 0) return m + "m " + s + "s";
    return s + "s";
  }
  function fmtTickTime(ts, windowKey) {
    const dt = new Date(ts);
    const hh = String(dt.getHours()).padStart(2, "0");
    const mm = String(dt.getMinutes()).padStart(2, "0");
    if (windowKey === "7d" || windowKey === "30d") {
      return (dt.getMonth() + 1) + "/" + dt.getDate() + " " + hh + ":" + mm;
    }
    return hh + ":" + mm;
  }

  function renderChart(svgId, points, series, fmtY, windowKey) {
    const svg = $(svgId);
    const W = 640, H = 190, L = 58, R = 12, T = 12, B = 24;
    const pw = W - L - R, ph = H - T - B;
    if (!points.length) {
      svg.innerHTML = '<text x="' + (W / 2) + '" y="' + (H / 2) + '" text-anchor="middle" '
        + 'fill="var(--muted)" font-size="12" font-family="var(--mono)">waiting for samples…</text>';
      return;
    }
    const minT = points[0].ts;
    const maxT = points.length > 1 ? points[points.length - 1].ts : minT + 1000;
    const spanT = Math.max(1, maxT - minT);
    let maxY = 0;
    for (const s of series) {
      for (const p of points) {
        const v = Number(p[s.key] || 0);
        if (v > maxY) maxY = v;
      }
    }
    maxY = maxY > 0 ? maxY * 1.15 : 1;

    const xOf = (ts) => L + ((ts - minT) / spanT) * pw;
    const yOf = (v) => T + ph - (Math.max(0, v) / maxY) * ph;

    let out = "";
    for (let i = 0; i <= 4; i += 1) {
      const y = T + (ph * i) / 4;
      const val = maxY * (1 - i / 4);
      out += '<line x1="' + L + '" y1="' + y.toFixed(1) + '" x2="' + (W - R)
        + '" y2="' + y.toFixed(1) + '" stroke="var(--grid)" stroke-width="1"/>';
      out += '<text x="' + (L - 6) + '" y="' + (y + 3.5).toFixed(1)
        + '" text-anchor="end" fill="var(--muted)" font-size="10" font-family="var(--mono)">'
        + esc(fmtY(val)) + "</text>";
    }
    const xTicks = Math.min(5, Math.max(2, points.length));
    for (let i = 0; i < xTicks; i += 1) {
      const frac = xTicks === 1 ? 0 : i / (xTicks - 1);
      const x = L + pw * frac;
      const ts = minT + spanT * frac;
      out += '<text x="' + x.toFixed(1) + '" y="' + (H - 6)
        + '" text-anchor="' + (i === 0 ? "start" : i === xTicks - 1 ? "end" : "middle")
        + '" fill="var(--muted)" font-size="10" font-family="var(--mono)">'
        + esc(fmtTickTime(ts, windowKey)) + "</text>";
    }
    for (const s of series) {
      const coords = points.map((p) => [xOf(p.ts), yOf(Number(p[s.key] || 0))]);
      const line = coords.map((c, i) => (i === 0 ? "M" : "L") + c[0].toFixed(1) + "," + c[1].toFixed(1)).join(" ");
      if (s.fill) {
        const area = line + " L" + coords[coords.length - 1][0].toFixed(1) + "," + (T + ph).toFixed(1)
          + " L" + coords[0][0].toFixed(1) + "," + (T + ph).toFixed(1) + " Z";
        out += '<path d="' + area + '" fill="' + s.fill + '"/>';
      }
      out += '<path d="' + line + '" fill="none" stroke="' + s.color + '" stroke-width="'
        + (s.width || 1.75) + '" stroke-linejoin="round"/>';
    }
    out += '<rect x="' + L + '" y="' + T + '" width="' + pw + '" height="' + ph
      + '" fill="none" stroke="var(--border)" stroke-width="1"/>';
    svg.innerHTML = out;
  }

  function renderLegend(tableId, rows, hasTotal) {
    let html = "<thead><tr><th>Series</th><th>Current</th><th>Average</th><th>Maximum</th>"
      + (hasTotal ? "<th>Total</th>" : "") + "</tr></thead><tbody>";
    for (const r of rows) {
      html += '<tr><td><span class="swatch" style="background:' + r.color + '"></span>' + esc(r.label) + "</td>"
        + "<td>" + esc(r.fmt(r.stat.current)) + "</td>"
        + "<td>" + esc(r.fmt(r.stat.average)) + "</td>"
        + "<td>" + esc(r.fmt(r.stat.maximum)) + "</td>"
        + (hasTotal ? "<td>" + esc(r.fmtTotal ? r.fmtTotal(r.stat.total || 0) : fmtNum(r.stat.total || 0)) + "</td>" : "")
        + "</tr>";
    }
    html += "</tbody>";
    $(tableId).innerHTML = html;
  }

  function render(data) {
    $("err").style.display = "none";
    $("meta").textContent = "v" + data.version + " · up " + fmtDur(data.uptimeSec) + " · " + data.window;
    const stepLabel = "step " + (data.stepMs >= 60000 ? (data.stepMs / 60000) + "m" : (data.stepMs / 1000) + "s")
      + " · " + data.points.length + " pts";
    $("traffic-step").textContent = stepLabel;
    $("conn-step").textContent = stepLabel;
    $("err-step").textContent = stepLabel;
    $("mem-step").textContent = stepLabel;

    const c = data.current;
    const t = data.totals;
    $("kpis").innerHTML = [
      ["Active Hosts", c.hosts, t.hostConnects + " total connects"],
      ["Active Sessions", c.sessions, t.clientConnects + " total connects"],
      ["Total Sockets", c.sockets, "all open ws"],
      ["Upstream (in)", fmtBps(c.upBps), fmtBytes(t.upstreamBytes) + " · " + c.upFps.toFixed(1) + " fps"],
      ["Downstream (out)", fmtBps(c.downBps), fmtBytes(t.downstreamBytes) + " · " + c.downFps.toFixed(1) + " fps"],
      ["Memory (RSS)", fmtBytes(c.rssBytes), "process resident"],
    ].map(([k, v, sub]) => '<div class="kpi"><div class="label">' + esc(k) + '</div><div class="val">'
      + esc(v) + '</div><div class="sub">' + esc(sub) + "</div></div>").join("");

    renderChart("chart-traffic", data.points, [
      { key: "upBps", color: "var(--up)", fill: "var(--up-fill)", width: 1.5 },
      { key: "downBps", color: "var(--down)", width: 1.8 },
    ], fmtBps, data.window);
    renderLegend("legend-traffic", [
      { label: "Upstream (client→host)", color: "var(--up)", stat: data.summary.upBps, fmt: fmtBps, fmtTotal: fmtBytes },
      { label: "Downstream (host→client)", color: "var(--down)", stat: data.summary.downBps, fmt: fmtBps, fmtTotal: fmtBytes },
    ], true);

    renderChart("chart-conn", data.points, [
      { key: "sockets", color: "var(--sock)", fill: "var(--sock-fill)", width: 1.4 },
      { key: "sessions", color: "var(--down)", width: 1.7 },
      { key: "hosts", color: "var(--up)", width: 1.7 },
    ], fmtNum, data.window);
    renderLegend("legend-conn", [
      { label: "Hosts", color: "var(--up)", stat: data.summary.hosts, fmt: fmtNum },
      { label: "Sessions", color: "var(--down)", stat: data.summary.sessions, fmt: fmtNum },
      { label: "Total Sockets", color: "var(--sock)", stat: data.summary.sockets, fmt: fmtNum },
    ], false);

    renderChart("chart-err", data.points, [
      { key: "errors429", color: "var(--err1)", width: 1.6 },
      { key: "errors503", color: "var(--err2)", width: 1.6 },
      { key: "errorsProtocol", color: "var(--err3)", width: 1.5 },
      { key: "errorsOffline", color: "var(--err4)", width: 1.5 },
    ], fmtNum, data.window);
    renderLegend("legend-err", [
      { label: "429 Rate Limited", color: "var(--err1)", stat: data.summary.errors429, fmt: fmtNum },
      { label: "503 Load Shed", color: "var(--err2)", stat: data.summary.errors503, fmt: fmtNum },
      { label: "4001/4003 Protocol", color: "var(--err3)", stat: data.summary.errorsProtocol, fmt: fmtNum },
      { label: "4004 Host Offline", color: "var(--err4)", stat: data.summary.errorsOffline, fmt: fmtNum },
    ], true);

    renderChart("chart-mem", data.points, [
      { key: "rssBytes", color: "var(--mem)", fill: "var(--mem-fill)", width: 1.6 },
    ], fmtBytes, data.window);
    renderLegend("legend-mem", [
      { label: "RSS Bytes", color: "var(--mem)", stat: data.summary.rssBytes, fmt: fmtBytes },
    ], false);

    if (!data.active.length) {
      $("active-wrap").innerHTML = '<div class="empty">No active hosts or sessions.</div>';
    } else {
      const hasIp = Boolean(data.showIp);
      let rows = '<table class="conn"><thead><tr>'
        + '<th>ID</th><th>Role</th>'
        + (hasIp ? '<th>IP</th>' : '')
        + '<th class="num">Sessions</th><th class="num">Uptime</th>'
        + '<th class="num">Up Rate</th><th class="num">Up Total</th>'
        + '<th class="num">Down Rate</th><th class="num">Down Total</th>'
        + "</tr></thead><tbody>";
      for (const a of data.active) {
        rows += "<tr>"
          + "<td>" + esc(a.id) + "</td>"
          + '<td><span class="badge ' + esc(a.role) + '">' + esc(a.role) + "</span></td>"
          + (hasIp ? "<td>" + esc(a.ip || "—") + "</td>" : "")
          + '<td class="num">' + (a.role === "host" ? esc(a.sessionCount ?? 0) : "—") + "</td>"
          + '<td class="num">' + esc(fmtDur(a.uptimeSec)) + "</td>"
          + '<td class="num">' + esc(fmtBps(a.upBps)) + "</td>"
          + '<td class="num">' + esc(fmtBytes(a.upBytes)) + "</td>"
          + '<td class="num">' + esc(fmtBps(a.downBps)) + "</td>"
          + '<td class="num">' + esc(fmtBytes(a.downBytes)) + "</td>"
          + "</tr>";
      }
      rows += "</tbody></table>";
      $("active-wrap").innerHTML = rows;
    }
    const privacyNote = data.showIp
      ? "IPs shown in memory only; no route IDs, keys, or payloads are stored or displayed."
      : "No route IDs, IPs, keys, or payloads are displayed.";
    $("active-note").textContent = data.activeTruncated
      ? "Showing top " + data.active.length + " connections. " + privacyNote
      : privacyNote;
  }

  async function load() {
    try {
      const res = await fetch("/api/stats?window=" + encodeURIComponent(win), { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      render(await res.json());
    } catch (err) {
      const el = $("err");
      el.style.display = "block";
      el.textContent = "Failed to load /api/stats: " + (err && err.message ? err.message : String(err));
    }
  }

  function schedule() {
    if (timer) clearInterval(timer);
    const ms = Number($("refresh").value);
    if (ms > 0) timer = setInterval(load, ms);
  }

  $("windows").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-w]");
    if (!btn) return;
    win = btn.dataset.w;
    for (const b of $("windows").querySelectorAll("button")) {
      b.classList.toggle("active", b === btn);
    }
    load();
  });
  $("refresh").addEventListener("change", schedule);

  load();
  schedule();
})();
</script>
</body>
</html>
`;
