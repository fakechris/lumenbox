/** Limit prose, not the whole message: tables, diagrams and code can use the full thread. */
export const NEXT_READING_CSS = `
.thread > .msg, .thread > .msg-me { font-size: 1rem; line-height: 1.6875;
  font-family: system-ui, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; text-autospace: normal; }
.msg, .msg-me { max-width: 100%; overflow-wrap: anywhere; align-self: flex-start; }
.thread > .msg-me { max-width: min(648px, 92%); line-height: 1.5625; }
.thread > .msg-me + .msg { margin-top: 12px; }
.thread > :not(.msg-me) + .msg-me:not(.has-quote) { margin-top: 24px; }
.thread > .msg { --reading-measure: 44.25rem; }
.msg a { text-decoration: underline; text-underline-offset: .15em; }
.msg strong { font-weight: 600; }
@media (hover: hover) and (pointer: fine) and (min-width: 721px) {
  .thread > :is(.msg-me,.fold) + .msg[data-grouped] { position: relative; margin-top: 12px; }
  .thread > :is(.msg-me,.fold) + .msg[data-grouped] > .msg-tools {
    position: absolute; bottom: 100%; left: 0; width: max-content; max-width: 100%; background: var(--bg); border-radius: 6px;
  }
  /* Kept in view at the end of a reply, the actions sit under it: above, they would cover what the person said. */
  .thread > :is(.msg-me,.fold) + .msg[data-grouped][data-reply-end] > .msg-tools { position: static; width: auto; background: none; }
}
.msg[data-grouped] > .msg-time:not([open]), .msg[data-live-bubble] > .msg-time { display: none; }
.msg:not([data-grouped]) .msg-tools .msg-clock { display: none; }
.msg-time-summary { list-style: none; }
.msg-time-summary::-webkit-details-marker { display: none; }
.thread .msg-time { font-size: 13px; line-height: 20px; max-width: 100%; white-space: normal; }
.thread :is(summary,button,a):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
/* Center against the same width as the form, including the transcript scrollbar. */
body[data-view="chat"] main { container-type: inline-size; }
body[data-view="chat"] .view > .thread { margin-inline-start: max(0px, 50cqw - 390px - 24px); }
@media (max-width: 720px) { body[data-view="chat"] :is(.view,.composer,.side-chips) { padding-inline: 16px; } }
.msg > :is(p,ol,ul,blockquote) { max-inline-size: var(--reading-measure); }
.msg :is(p,li) { text-wrap: pretty; }
.msg > .msg-time { text-align: left; }
.msg :is(h1,h2,h3,h4,h5,h6) { text-wrap: balance; line-height: 1.35; margin: 24px 0 8px; font-weight: 600; }
.msg > :is(h1,h2,h3,h4,h5,h6) { max-inline-size: 40rem; }
.msg :is(h1,h2,h3,h4,h5,h6):first-child { margin-top: 0; }
.msg h1 { font-size: 1.35em; } .msg h2 { font-size: 1.1875em; line-height: 1.474; } .msg h3 { font-size: 1.08em; }
.msg :is(h4,h5,h6) { font-size: 1em; }
.msg :is(ol,ul) { padding-inline-start: 1.55em; margin-block: .75em; }
.msg :is(h1,h2,h3,h4,h5,h6) + :is(ol,ul) { margin-block-start: 0; }
.msg li + li { margin-top: 5px; }
.msg :not(pre) > code {
  display: inline-block; max-width: 100%; font-size: .875rem; line-height: 1.45;
  background: var(--rail); padding: .12em .32em; border-radius: 4px;
}
.msg p { margin: 0 0 .75em; } .msg p:not(:has(~ :not(.msg-time,.msg-tools))) { margin-bottom: 0; }
.msg pre { background: var(--rail); padding: 14px 16px; border-radius: 8px; overflow: auto; font-size: .875rem; line-height: 1.55; }
.msg code { font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: inherit; text-autospace: no-autospace; }
.msg table { font-variant-numeric: tabular-nums; display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; font-size: 14px; }
.msg td, .msg th { border-bottom: 1px solid var(--border); padding: 7px 12px; vertical-align: top; }
.msg th { background: var(--rail); text-align: start; font-weight: 600; }
`;

export const NEXT_TIME_JS = `
function messageTime(at, entry) {
  if (typeof at !== "string" || !at || !Number.isFinite(Date.parse(at))) return null;
  var date = new Date(at), age = nextAgo(date.toISOString(), Date.now());
  var relative = t("ui.next.time." + age.key, { n: age.n });
  var exact = new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short"
  }).format(date);
  var detail = el("details", "msg-time"), summary = el("summary", "msg-time-summary");
  // A person's message is drawn from the page's own copy while it is sent, from the queue while it waits unread and from
  // the record once a turn took it in. It is one message throughout, so its fold is named by its id and the time shown,
  // which those three share: named by what only one of them carries, an opened time closed and lost focus at each change (INV-2681).
  var own = entry !== undefined && entry.role === "user" && entry.causedBy && entry.causedBy.length > 0;
  if (entry !== undefined) detail.dataset.foldKey = "message-time:" + JSON.stringify(own ? ["user", entry.causedBy, date.toISOString()] : [
    entry.role || "", entry.causedBy || [], entry.messageId || entry.id || "", entry.turnId || "",
    entry.executionId || "", entry.textThrough === undefined ? "" : entry.textThrough,
    entry.messageAt !== undefined ? entry.messageAt : entry.at || ""
  ]);
  var node = el("time", "msg-time-relative", relative);
  node.setAttribute("datetime", date.toISOString());
  node.setAttribute("title", exact);
  summary.setAttribute("aria-label", relative + ", " + exact);
  summary.appendChild(node);
  detail.appendChild(summary);
  if (entry && entry.role === "assistant" && entry.answeredBy) {
    exact += " · " + (entry.fallbackFrom ? t("ui.next.session.switched", { name: entry.answeredBy, from: entry.fallbackFrom }) : entry.answeredBy);
    detail.dataset.answeredBy = entry.answeredBy;
  }
  detail.appendChild(el("span", "msg-time-exact", exact));
  if (entry && entry.turnId) {
    var calls = el("button", "quiet", t("ui.next.calls.open")), records = el("div", "call-records");
    calls.type = "button"; records.hidden = true;
    calls.onclick = function () { showModelCalls(calls, entry, entry.agentId); };
    detail.appendChild(calls); detail.appendChild(records);
  }
  return detail;
}

function refreshMessageTimes(now) {
  if (typeof document === "undefined" || next.view !== "chat") return;
  document.querySelectorAll("time.msg-time-relative").forEach(function (node) {
    var at = node.getAttribute("datetime"), parsed = Date.parse(at || "");
    if (!Number.isFinite(parsed)) return;
    var age = nextAgo(new Date(parsed).toISOString(), now), relative = t("ui.next.time." + age.key, { n: age.n });
    node.textContent = relative;
    if (node.parentElement) node.parentElement.setAttribute("aria-label", relative + ", " + node.title);
  });
}

function refreshVisibleMessageTimes() {
  if (typeof document !== "undefined" && !document.hidden) refreshMessageTimes(Date.now());
}

if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("visibilitychange", refreshVisibleMessageTimes);
}

if (typeof window !== "undefined" && typeof window.setInterval === "function") {
  window.setInterval(function () { refreshMessageTimes(Date.now()); }, 60000);
}
`;
