/**
 * What this conversation has used, under the message box (INV-3555): one line, and its parts when pressed. The numbers
 * are the host's (conversation-usage.ts). What is not on record is said as unknown, never as zero.
 */
export const NEXT_USAGE_CSS = `
.usage { max-width: 780px; margin: 6px auto 0; padding: 0 9px; color: var(--muted); font-size: 12px; line-height: 1.5; font-variant-numeric: tabular-nums; }
.usage button { min-height: 24px; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.usage button::before { content: "▸"; display: inline-block; width: 1.2em; } .usage button[aria-expanded="true"]::before { content: "▾"; }
.usage button:hover { color: var(--text); } .usage button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.usage-parts { max-height: 40dvh; padding: 4px 0 0 1.2em; overflow-y: auto; }
.usage-parts dl { display: grid; grid-template-columns: max-content minmax(0,1fr); gap: 2px 16px; margin: 0; }
.usage-parts dd { margin: 0; color: var(--text); overflow-wrap: anywhere; } .usage-parts p { margin: 4px 0 0; }
`;

export const NEXT_USAGE_HTML = `<div class="usage" id="composer-usage" hidden>
      <button type="button" id="composer-usage-line" aria-expanded="false" aria-controls="composer-usage-parts"></button>
      <div id="composer-usage-parts" class="usage-parts" hidden></div>
    </div>`;

export const NEXT_USAGE_JS = `
function usageShort(n) {
  return n < 1000 ? String(n) : n < 999995 ? (n / 1000).toFixed(2) + "K" : n < 999995000 ? (n / 1e6).toFixed(2) + "M" : (n / 1e9).toFixed(2) + "B";
}
/** A cache hit rate, said the same way wherever it is shown; short of everything never reads as 100%. */
function cachePercent(share) {
  if (typeof share !== "number") return t("ui.next.usage.unknown");
  return (share < 1 ? Math.min(99.99, share * 100) : 100).toFixed(2) + "%";
}
/** Reads the open conversation's usage; an answer for a conversation since left, or an older one, is dropped. */
function readUsage() {
  var key = chatTarget(), asked = chat.usageAsked = (chat.usageAsked || 0) + 1;
  chat.usageAt = Date.now();
  if (!chat.agentId) return;
  getJson("/api/conversation-usage?" + new URLSearchParams({ agent: chat.agentId, conversation: chat.conversation })).then(function (got) {
    if (key !== chatTarget() || asked !== chat.usageAsked) return;
    chat.usage = { key: key, got: got }; renderUsage();
  }, function () {}); // beside the conversation: the last figures stay, and the next read tries again
}
/** During a long turn the figures follow its calls, at most one read every ten seconds. The thread's own read covers the turn's end. */
function usageEvent(event) {
  if (!event || event.type !== "usage" || chat.usageTimer || next.view !== "chat") return;
  if (event.agentId !== chat.agentId || (event.conversation || "main") !== chat.conversation) return;
  chat.usageTimer = setTimeout(function () { chat.usageTimer = 0; readUsage(); }, Math.max(1000, 10000 - (Date.now() - (chat.usageAt || 0))));
}
/** How much of the record the hit rate speaks for. */
function usageCovered(cache) {
  return t("ui.next.usage.coveredValue", { share: cachePercent(cache.covered), of: cache.of, calls: cache.calls });
}
function usageParts(got) {
  if (!got.calls) return [el("p", "", t("ui.next.usage.incomplete"))];
  var list = el("dl"), whole = function (n) { return typeof n === "number" ? n.toLocaleString("en-US") : t("ui.next.usage.unknown"); };
  function row(key, value) { list.appendChild(el("dt", "", t("ui.next.usage." + key))); list.appendChild(el("dd", "", value)); }
  row("total", whole(got.tokens)); row("hit", cachePercent(got.cache.share)); row("covered", usageCovered(got.cache)); row("fresh", whole(got.input));
  if (got.cache.unknownInput) row("unsplit", whole(got.cache.unknownInput));
  row("read", whole(got.cacheRead)); row("write", whole(got.cacheWrite)); row("output", whole(got.output));
  if (typeof got.money === "number") row("money", got.money.toFixed(2));
  if (got.turns.length > 1) row("turns", got.turns.map(function (turn) { return cachePercent(turn.share); }).join(" → "));
  var notes = [];
  if (got.incomplete) notes.push(t("ui.next.usage.incomplete"));
  if (got.uncounted) notes.push(t("ui.next.usage.uncounted", { n: got.uncounted }));
  if (got.since) notes.push(t("ui.next.usage.since", { at: new Date(got.since).toLocaleString() }));
  notes.push(t("ui.next.usage.scope"));
  return [list].concat(notes.map(function (note) { return el("p", "", note); }));
}
function usageLine(got) {
  if (!got.calls) return t("ui.next.usage.unavailable");
  var partly = got.cache.of > 0 && got.cache.covered < 0.995;
  return t(partly ? "ui.next.usage.linePartly" : "ui.next.usage.line", {
    covered: cachePercent(got.cache.covered), tokens: usageShort(got.tokens), hit: cachePercent(got.cache.share), output: usageShort(got.output),
  });
}
/** The same ledger and denominator as the middle, scoped to this layer even when a later read finishes first. */
function sidechatUsageRead(layer) {
  var request = layer.usageRead = (layer.usageRead || 0) + 1;
  getJson("/api/conversation-usage?" + new URLSearchParams({ agent: layer.agentId, conversation: layer.conversation })).then(function (got) {
    if (layer.usageRead !== request || !besideHolds(layer)) return;
    layer.usage = got;
    if (besideShown() === layer) renderScreen();
  }, function () {
    if (layer.usageRead !== request || !besideHolds(layer)) return;
    layer.usage = { incomplete: true };
    if (besideShown() === layer) renderScreen();
  });
}
function sidechatUsage(layer) {
  var got = layer.usage;
  if (!got || !(got.calls || got.incomplete)) return [];
  var box = el("div", "usage sidechat-usage"), line = el("button", "", usageLine(got));
  line.type = "button";
  line.setAttribute("aria-expanded", String(!!layer.usageOpen));
  line.onclick = function () { layer.usageOpen = !layer.usageOpen; renderScreen(); };
  box.appendChild(line);
  if (layer.usageOpen) {
    var parts = el("div", "usage-parts");
    parts.appendChild(el("p", "", t("ui.next.msg.sideUsage")));
    usageParts(got).forEach(function (part) { parts.appendChild(part); });
    box.appendChild(parts);
  }
  return [box];
}
function renderUsage() {
  var box = $("composer-usage"), line = $("composer-usage-line"), parts = $("composer-usage-parts");
  var got = chat.usage && chat.usage.key === chatTarget() ? chat.usage.got : null;
  box.hidden = !got || !(got.calls || got.incomplete);
  if (box.hidden) return;
  line.textContent = usageLine(got);
  line.setAttribute("aria-expanded", String(!!chat.usageOpen));
  line.onclick = function () { chat.usageOpen = !chat.usageOpen; renderUsage(); };
  parts.hidden = !chat.usageOpen;
  parts.replaceChildren.apply(parts, chat.usageOpen ? usageParts(got) : []);
}
`;
