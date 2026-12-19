/**
 * What stands over one run of a timed task, on its page in the middle (INV-3302): when it ran and who started it, what
 * came of it, and what it produced. How it did it is the thread under this, drawn as any conversation is (next-session-ui.ts).
 *
 * A run used to open in a panel of its own, with its own list of steps and its own buttons. A run is a session: it is read
 * where a conversation is read, and what a person wants of it they say there. Running a timed task again and turning it off
 * are the task's, on its row (next-side-tabs-ui.ts, the timed tasks page), not a run's.
 */
export const NEXT_RUN_CSS = `
.run-head { max-width: var(--thread, 720px); margin: 0 auto 14px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--bg); }
.run-facts { overflow-wrap: anywhere; color: var(--muted); font-size: 12.5px; margin: 0 0 8px; }
.run-words { white-space: pre-wrap; overflow-wrap: anywhere; }
.run-body { margin: 6px 0 0; padding: 8px 10px; border-radius: 8px; background: var(--card, #fff); white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 13px; }
.run-brief { margin-top: 8px; }
.run-part { margin: 0 0 18px; }
.run-part > h2 { margin: 0 0 6px; }
.run-brief > summary { cursor: pointer; color: var(--muted); font-size: 12.5px; }
`;

export const NEXT_RUN_JS = `
/**
 * The head of a run's page. "about" is the session (its task, its run, what the read of its record said, and the read of
 * what the results ledger holds of it). What is not known yet is said as not known, never as nothing.
 */
function runHead(about) {
  var run = about.run, box = el("section", "run-head"), result = pageReadHas(about.delivered) ? about.delivered.value : null;
  var took = run.ms != null ? t("ui.next.auto.took", { s: Math.round(run.ms / 1000), tokens: (run.tokens || 0).toLocaleString() }) : "";
  box.appendChild(el("p", "run-facts", [run.at ? runWhen(run.at) : "", run.at ? runStartedBy(run) : "", took].filter(Boolean).join(" · ")));
  if (run.outcome) box.appendChild(el("div", "run-words", [runOutcome(run), run.outcome === "unreported" ? "" : run.reason, run.said].filter(Boolean).join(" · ")));
  if (run.check) box.appendChild(el("div", "why", t("ui.next.auto.check.run." + run.check, { said: run.checkSaid || "" })));

  // What it produced: what it sent through the host, with the receipt, and what the results ledger holds.
  var any = false;
  (run.receipts || []).forEach(function (item) {
    any = true;
    box.appendChild(el("div", "why", [t("ui.next.auto.receipt." + item.kind), item.destination, item.action, item.status, item.detail].filter(Boolean).join(" · ")));
  });
  if (result) {
    any = true;
    box.appendChild(el("div", "", runDeliveryWords(result)));
    if (result.text) { var body = el("pre", "run-body", result.text); if (body.dataset) body.dataset.runDelivered = "1"; box.appendChild(body); }
  }
  var unread = pageReadNote(about.delivered);
  if (unread) box.appendChild(unread); else if (!any && run.outcome && nextRunKind(run.outcome) !== "running") box.appendChild(el("div", "why", t("ui.next.run.noOutputs")));

  // What the record of how it did it does not hold, said over the thread that would show it.
  if (about.elsewhere) box.appendChild(el("div", "why", t("ui.next.run.elsewhere")));
  else if (about.coverage === "none") box.appendChild(el("div", "why", t("ui.next.run.none")));
  else if (about.coverage === "partial") box.appendChild(el("div", "why", t("ui.next.run.partial")));
  if (about.inferred) box.appendChild(el("div", "why", t("ui.next.run.inferred")));
  if (about.brief) {
    var brief = el("details", "run-brief");
    brief.appendChild(el("summary", "", t("ui.next.run.brief")));
    brief.appendChild(el("pre", "run-body", about.brief));
    brief.open = !!about.briefOpen;
    brief.addEventListener("toggle", function () { about.briefOpen = brief.open; });
    box.appendChild(brief);
  }
  return box;
}
`;
