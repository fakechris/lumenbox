/**
 * What a person does with a whole conversation on the rebuilt page (INV-1825): find something said in
 * it, take it away as Markdown, hand somebody a link to it. One quiet control in the header; nothing
 * of it is on the thread until asked for.
 */
export const NEXT_THREAD_JS = `
/** The conversation as Markdown: what was said, by whom, in order. Steps and asides stay behind. */
function threadMarkdown(entries, agentName, you) {
  var out = [];
  entries.forEach(function (entry) {
    if (entry.kind !== "text" || entry.aside || !entry.text || entry.text.trim().startsWith('[Action "')) return;
    out.push("## " + (entry.role === "user" ? you : agentName) + (entry.at ? " · " + String(entry.at).slice(0, 16).replace("T", " ") : ""));
    out.push(entry.text.trim());
  });
  return out.join("\\n\\n") + "\\n";
}

/** Whether an entry is something said that holds what is being looked for. */
function threadFinds(entry, wanted) {
  return entry.kind === "text" && !entry.aside && String(entry.text || "").toLowerCase().indexOf(wanted) >= 0;
}

function closeFind() { chat.find = ""; $("find").hidden = true; $("find-text").value = ""; render(); }

function closeThreadMenu() {
  $("thread-menu").hidden = true;
  $("thread-more").setAttribute("aria-expanded", "false");
}

function threadStart() {
  var menu = $("thread-menu"), more = $("thread-more");
  more.addEventListener("click", function () {
    menu.hidden = !menu.hidden;
    more.setAttribute("aria-expanded", String(!menu.hidden));
  });
  document.addEventListener("click", function (event) {
    if (!more.contains(event.target)) closeThreadMenu();
  }, true);
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && !menu.hidden) { closeThreadMenu(); more.focus(); }
  });
  // Its model, team and files: the same panel the name in the title opens, which nobody could guess (INV-2066).
  $("thread-agent").addEventListener("click", function () { if (chat.agentId) openMember(chat.agentId); });
  $("thread-find").addEventListener("click", function () { $("find").hidden = false; $("find-text").focus(); });
  $("find-text").addEventListener("input", function () { chat.find = $("find-text").value.trim().toLowerCase(); render(); });
  $("find-text").addEventListener("keydown", function (event) { if (event.key === "Escape") closeFind(); });
  $("find-close").addEventListener("click", closeFind);
  $("thread-image").addEventListener("click", openMessageImage);
  function downloadMarkdown(mode) {
    var agent = next.agents[chat.agentId], name = agent ? agent.name : "", target = chatTarget(), ids = new Set([chat.conversation]);
    // Preserve the same topic scope as search. Read complete snapshots for the open threads, including any paged-out draws.
    if (sessionIsMain()) chat.conversations.concat(chat.topicExtra).forEach(function (row) {
      if (chat.topics[row.id] && chat.topics[row.id].entries) ids.add(row.id);
    });
    var topics = new Map();
    Promise.all(Array.from(ids, function (id) {
      var params = new URLSearchParams({ markdown: mode, lang: "{{@locale}}", agent: chat.agentId, conversation: id });
      return getJson("/api/transcript?" + params).then(function (data) {
        if (!Array.isArray(data.entries)) throw new Error(t("ui.next.thread.exportFailed"));
        topics.set(id, data.entries);
      });
    })).then(function () {
      if (chatTarget() !== target) return;
      var doc = threadMarkdown(conversationEntries(topics), name, t("ui.next.thread.you"));
      var link = el("a"), url = URL.createObjectURL(new Blob([doc], { type: "text/markdown;charset=utf-8" }));
      link.href = url; link.download = (name || "conversation") + "-" + new Date().toISOString().slice(0, 10) + (mode === "history" ? "-history.md" : ".md");
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }).catch(failed);
  }
  $("thread-export").addEventListener("click", function () { downloadMarkdown("latest"); });
  $("thread-history").addEventListener("click", function () { downloadMarkdown("history"); });
  $("thread-link").addEventListener("click", function () {
    navigator.clipboard.writeText(sessionLink()).then(function () { toast(t("ui.next.thread.linkCopied")); }, failed);
  });
}

/** The header control belongs to a conversation; the count says how much of it matched. */
function renderThreadTools(found) {
  var shown = next.view === "chat" && !!next.agents[chat.agentId];
  $("thread-more").hidden = !shown;
  if (!shown) { $("find").hidden = true; closeThreadMenu(); }
  $("find-count").textContent = chat.find ? t("ui.next.thread.found", { n: found }) : "";
}
`;
