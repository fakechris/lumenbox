/** Communications are evidence alongside a conversation, not interruptions inside its prose. */
export const WORK_ATTENTION_HTML = `<div id="currentwork" role="status" hidden></div>
<details id="communications" hidden><summary id="communications-summary"></summary><div id="communications-list"></div></details>`;
export const WORK_ATTENTION_STYLE = `
#currentwork, #communications { flex: 0 0 auto; min-width: 0; border-bottom: 1px solid var(--border); padding: var(--sp-2) var(--sp-4); font-size: var(--fs-sm); overflow-wrap: anywhere; }
#currentwork { color: var(--text-soft); }
#communications { color: var(--muted); }
#communications summary { cursor: pointer; }
#communications-list { max-height: min(240px, 28vh); overflow: auto; }
#communications-list article { padding: var(--sp-2) 0; border-top: 1px solid var(--border); }
#communications-list p { white-space: pre-wrap; margin: var(--sp-1) 0; color: var(--text-soft); }
#communications[hidden], #currentwork[hidden] { display: none; }
`;
export const WORK_ATTENTION_JS = `
var communicationRows = [], communicationTotal = 0, communicationPaint = false;
function renderCommunications() {
  var panel = $("communications");
  panel.hidden = !communicationTotal;
  $("communications-summary").textContent = "{{ui.work.communications}} · " + communicationTotal + " · {{ui.work.latest}} 50";
  if (!panel.open) return;
  var list = $("communications-list"); list.replaceChildren();
  communicationRows.forEach(function (row) {
    var item = document.createElement("article"), label = document.createElement("b"), text = document.createElement("p");
    label.textContent = row.label; text.textContent = row.text;
    item.appendChild(label); item.appendChild(text); list.appendChild(item);
  });
}
function recordCommunication(row) {
  communicationTotal++; communicationRows.push(row); communicationRows = communicationRows.slice(-50);
  if (!communicationPaint) { communicationPaint = true; queueMicrotask(function () { communicationPaint = false; renderCommunications(); }); }
}
function resetCommunications() {
  communicationRows = []; communicationTotal = 0;
  $("communications").open = false; $("communications").hidden = true; $("communications-list").replaceChildren();
  $("currentwork").hidden = true; $("currentwork").textContent = "";
}
$("communications").addEventListener("toggle", renderCommunications);
function showCurrentWork(attention) {
  var node = $("currentwork"); node.hidden = !attention || attention.status === "answered";
  if (node.hidden) { node.textContent = ""; return; }
  var label = attention.status === "cancelled" ? "{{ui.work.cancelled}}" : attention.status === "waiting" ? "{{ui.work.waiting}}" : "{{ui.work.running}}";
  var labels = {
    handoff: "{{ui.wr.blocker.handoff}}",
    scheduled: "{{ui.wr.blocker.scheduled}}",
    confirmation: "{{ui.work.confirmationPending}}",
    plan: "{{ui.work.planPending}}",
    dependency: "{{ui.work.collaborationPending}}",
    interrupted: "{{ui.work.interrupted}}",
    failed: "{{ui.work.failed}}",
    execution: "{{ui.work.incomplete}}",
    capability: "{{ui.work.toolMissing}}"
  };
  var reason = labels[attention.wait] || attention.reason;
  // What the host wrote about this interruption in particular follows the page's own words for one; it is the host's sentence, shown as text.
  if (attention.reading && typeof workReadingHtml === "function") {
    node.innerHTML = workReadingLink(attention.reading) + ' · ' + esc(workReadingPhase(attention.reading)) + workReadingHtml(attention.reading,false) +
      (attention.said ? '<p class="wr-meta">' + esc(attention.said) + '</p>' : '');
    return;
  }
  node.textContent = label + (reason ? " · " + reason : "") + (attention.said ? " · " + attention.said : "") + (attention.held ? " · {{ui.work.held}} " + attention.held : "");
}
`;
