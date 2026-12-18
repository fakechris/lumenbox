/**
 * What the release walk reads off the page (INV-2388), and the rules every step is held to. It reads text and structure —
 * which bubbles are the person's, what the entry above the composer says, where it sits — never pixels.
 */

/** Waits for a condition, polling; false when the time runs out (the step's own check then says what was not seen). */
export async function until(page, check, ms = 15000, every = 100) {
  const end = Date.now() + ms;
  for (;;) {
    try { if (await check()) return true; } catch { /* the page was mid-redraw */ }
    if (Date.now() > end) return false;
    await page.waitForTimeout(every);
  }
}

/** Time the page from the actual Send click, not from Playwright opening and filling the Inbox. */
export function observeInboxAnswer(questionId) {
  const form = '#view .row[data-question-id="' + CSS.escape(questionId) + '"] .question-answer';
  const timing = { formGone: null, needsGone: null };
  window.__walkInboxAnswer = timing;
  document.addEventListener("click", function pressed(event) {
    if (!event.target.closest(form + " button")) return;
    document.removeEventListener("click", pressed, true);
    const sentAt = performance.now();
    const observer = new MutationObserver(() => {
      const elapsed = performance.now() - sentAt;
      if (!document.querySelector(form)) timing.formGone ??= elapsed;
      const badge = document.getElementById("needs");
      if (!badge || badge.hidden || !badge.getClientRects().length) timing.needsGone ??= elapsed;
      if (timing.formGone !== null && timing.needsGone !== null) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
  }, true);
}

/** Read both boxes synchronously; a redraw can detach a locator's handle before boundingBox runs. */
export function readQuestionLanding({ questionId, conversation }) {
  const view = document.getElementById("view");
  const topic = view.querySelector(`[data-topic="${CSS.escape(conversation)}"]`);
  const card = topic?.querySelector(`.ask.landed[data-question-id="${CSS.escape(questionId)}"]`);
  const bounds = node => {
    if (!node?.getClientRects().length) return null;
    const { top, bottom } = node.getBoundingClientRect();
    return { top, bottom };
  };
  return { card: bounds(card), view: bounds(view) };
}

/**
 * The page has caught up with the conversation it has open: no working line, no message of the person's still being sent, and
 * no re-read of the thread in flight. Run in the page (`page.evaluate`); the names are the page's own (next-chat-ui.ts,
 * next-chat-sync.ts).
 */
export function pageCaughtUp() {
  if (document.querySelector(".livebar")) return false;
  if (typeof chatComposer === "object" && chatComposer.pending.size > 0) return false;
  return !(typeof chatSync === "object" && chatSync.phase === "reading");
}

/**
 * Waits until nothing more is coming in the open conversation (INV-2765); false when the time runs out. `quiet()` is the
 * server's word that no turn runs there and nothing the person sent waits to be read; then the page must have caught up.
 * The working line alone was the old wait, and it is also missing *before* a turn: while the page checks the model and
 * posts the message, and while the re-read that follows a send holds the turn's first events until its answer lands
 * (INV-2550). A slow runner sat in that gap when it read the thread, 1 s into a turn that takes longer than that, and
 * the reply was not there yet. The server is asked first: once it is quiet, a page still behind is reading or working.
 */
export async function settle(page, quiet, ms = 45000, every = 150) {
  return until(page, async () => (await quiet()) && (await page.evaluate(pageCaughtUp)), ms, every);
}

/** Everything a step's checks look at, read in one pass. */
export function read(page) {
  return page.evaluate(() => {
    const shown = node => !!node && !node.hidden && node.getClientRects().length > 0;
    const textOf = node => (node ? node.innerText || "" : "").replace(/\s+/g, " ").trim();
    const rect = id => { const node = document.getElementById(id); if (!shown(node)) return null; const b = node.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, height: b.height }; };
    // A person's bubble, as its own words: without the work it quotes and without the "not read yet" mark beside it.
    // A reply that quotes is drawn as a mark over the bubble; what was sent is the quoted lines, then the words.
    const quoted = n => document.createTextNode(n.title.split("\n").map(line => "> " + line).join("\n") + "\n\n");
    const own = node => { const copy = node.cloneNode(true); for (const n of copy.querySelectorAll(".msg-quote")) n.replaceWith(quoted(n)); for (const n of copy.querySelectorAll(".quote, .unread-mark, .why, .msg-tools, .msg-time, button, .handed")) n.remove(); return (copy.textContent || "").replace(/\s+/g, " ").trim(); };
    const thread = document.querySelector(".thread");
    const bubbles = [...(thread ? thread.querySelectorAll(".msg-me") : [])].map(node => ({
      topic: node.closest("[data-topic]")?.dataset.topic,
      text: own(node), quote: textOf(node.querySelector(".quote")), unread: node.classList.contains("unread"), files: [...node.querySelectorAll(".handed a")].map(textOf), // what it carried (INV-2492)
    }));
    const needs = document.getElementById("needs");
    const dock = document.querySelector("#dock .needdock");
    const focus = document.getElementById("need-focus"), focusOpen = shown(focus);
    const pill = document.querySelector("#need-pill .need-pill");
    // The visible words with what is shown as code taken out: the exact text of a consent is JSON on purpose.
    const code = [...document.querySelectorAll("code, pre")].map(node => node.innerText).filter(Boolean);
    let visible = document.body.innerText || "";
    for (const piece of code) visible = visible.split(piece).join(" ");
    const lines = selector => [...document.querySelectorAll(selector)].map(textOf);
    return {
      bubbles, visible, needsText: shown(needs) ? textOf(needs) : "",
      messageTimes: [...document.querySelectorAll(".thread details.msg-time")].map(node => {
        const time = node.querySelector("time.msg-time-relative"), summary = node.querySelector("summary"), exact = node.querySelector(".msg-time-exact");
        return {
          text: own(node.closest(".msg, .msg-me, .aside, .msg-scheduled-hint")), relative: textOf(time),
          datetime: time?.getAttribute("datetime") || "", exact: time?.getAttribute("title") || "",
          label: summary?.getAttribute("aria-label") || "", open: node.open === true, focused: !!summary && document.activeElement === summary,
          exactVisible: shown(exact) ? textOf(exact) : "",
        };
      }),
      needPill: shown(pill) ? textOf(pill) : "",
      // What the pill counts, and what the list "Needs you" holds for this agent in this conversation: one list, read twice (INV-2871).
      pillCount: shown(pill) ? Number(textOf(pill.querySelector(".pill-count")).replace(/\D+/g, "") || 0) : 0,
      listedHere: typeof next === "object" && typeof chat === "object" && typeof itemAgent === "function" && next.view === "chat" && !!chat.agentId && Array.isArray(next.mine)
        ? next.mine.filter(item => itemAgent(item) === chat.agentId && itemConversation(item) === chat.conversation).length : 0,
      // Every item the ledger holds, as the page words its title (INV-2883) and, for one the host composed, the English it gave: the title the
      // sidebar, the pill and the inbox draw is the first, and the second is what none of them may show on the Chinese page.
      itemTitles: typeof next === "object" && Array.isArray(next.mine) && typeof itemTitle === "function"
        ? next.mine.concat(next.unread || []).map(item => ({ said: String(itemTitle(item) || ""), english: item.titleParts || item.stall ? String(item.title || "") : "" })) : [],
      dock: focusOpen ? { id: focus.dataset.focus || "", text: textOf(focus), all: (focus.textContent || "").replace(/\s+/g, " "), height: focus.getBoundingClientRect().height, open: true }
        : (dock ? { id: dock.dataset.dock, text: textOf(dock), all: (dock.textContent || "").replace(/\s+/g, " "), height: dock.getBoundingClientRect().height, open: dock.hasAttribute("data-open") } : null),
      view: rect("view"), dockBar: rect("dock"), composer: rect("composer-text"), height: innerHeight,
      live: lines(".livebar"), receipts: lines(".thread .receipt"), consents: lines(".thread .consent"), asks: lines(".thread .ask"),
      approvals: [...document.querySelectorAll(".thread .card-inline-approval")].map(node => ({ id: node.dataset.held || "", text: textOf(node), all: (node.textContent || "").replace(/\s+/g, " ") })),
      replyTo: shown(document.getElementById("reply-to")) ? textOf(document.getElementById("reply-to")) : "",
      send: textOf(document.getElementById("composer-send")), unread: document.querySelectorAll(".unread-mark").length,
      sidebar: textOf(document.getElementById("agents")),
      // The words this walk's cards and lines put in front of the person, for the language check.
      produced: [...document.querySelectorAll("#dock .needdock, #need-pill, #need-focus, .thread .card-inline-approval, .thread .receipt, .thread .consent, .thread .ask, .livebar, #reply-to, #needs")].map(node => {
        const copy = node.cloneNode(true); for (const n of copy.querySelectorAll("code, pre, .quote")) n.remove(); return (copy.innerText || copy.textContent || "").trim();
      }).filter(Boolean),
    };
  });
}

/** "Needs you · 2" as the number it says; 0 when the pager is not shown. */
export function needsCount(seen) {
  if (!seen.needsText) return 0;
  const digits = seen.needsText.match(/\d+/);
  return digits ? Number(digits[0]) : 1;
}

const RAW = [
  [/\[object [A-Za-z]+\]/, "[object …]"], [/\bundefined\b/, "undefined"], [/\bNaN\b/, "NaN"], [/\{\{|\}\}/, "an unfilled {{placeholder}}"],
  [/\b(?:ui|err|cli|server)\.[a-z][\w-]*\.[\w.-]+/, "a raw message key"], [/\{"[\w-]+":/, "raw JSON"],
  [/<\/?(?:host_notification|system_reminder)\b/, "the host's markup for the model"],
];
/** Four English words in a row: in the Chinese page, a sentence that was not translated. Names and commands are fewer. */
const ENGLISH = /\b[A-Za-z][a-z']+(?:[ ,]+[A-Za-z][a-z']+){3,}\b/;

/**
 * What every step must leave true, as sentences naming what was wrong. `said` is everything the person typed, in order:
 * each is exactly one of their bubbles, in that order, and no bubble is anything else.
 */
export function invariants(seen, { said, lang, needs, allowEnglish = [] }) {
  const problems = [];
  for (const [pattern, what] of RAW) {
    const hit = pattern.exec(seen.visible);
    if (hit) problems.push(`the page shows ${what}: "…${seen.visible.slice(Math.max(0, hit.index - 40), hit.index + 40).replace(/\s+/g, " ")}…"`);
  }
  // A bubble is the words, exactly: "Generate the report again" is not a second "Generate the report".
  const same = (text, words) => text === words.replace(/\s+/g, " ").trim();
  const bubbles = seen.bubbles.map(bubble => bubble.text);
  const missing = said.filter(words => !bubbles.some(text => same(text, words)));
  if (missing.length) problems.push(`a message the person typed is not their bubble: ${missing.map(w => JSON.stringify(w)).join(", ")} (bubbles: ${JSON.stringify(bubbles)})`);
  for (const words of said) {
    const count = bubbles.filter(text => same(text, words)).length;
    if (count > 1) problems.push(`the person's message ${JSON.stringify(words)} is shown ${count} times`);
  }
  const order = bubbles.map(text => said.findIndex(words => same(text, words)));
  if (order.some(index => index < 0)) problems.push(`a bubble is the person's but nothing they typed: ${JSON.stringify(bubbles.filter((_, i) => order[i] < 0))}`);
  else if (order.some((index, i) => i > 0 && index < order[i - 1])) problems.push(`the person's bubbles are out of order: ${JSON.stringify(bubbles)}`);
  if (lang === "zh") {
    for (const text of seen.produced) {
      let rest = text;
      for (const allowed of allowEnglish) rest = rest.split(allowed).join(" ");
      const hit = ENGLISH.exec(rest);
      if (hit) problems.push(`an English sentence on the Chinese page: "${hit[0]}" in "${text.slice(0, 120)}"`);
    }
  }
  // A title the host composed is the page's words in its language (INV-2883): the host's English went to the Chinese sidebar, pill and inbox as it
  // was. A title that is somebody's own words (a task's, an agent's question) has no English the host gave, and may start with anything. What
  // tells the page's wording from the host's English is the Chinese in it, not how it starts: a title may open with an agent's name or a task
  // id ("Ada ↔ Grok：来回 3 轮后暂停", "L4：没有人回答"), which are Latin letters in a Chinese sentence.
  if (lang === "zh") {
    for (const { said, english } of seen.itemTitles ?? []) {
      if (english === "") continue;
      if (!/[\u3400-\u9fff]/.test(said) || said === english) problems.push(`an item's title is not worded in Chinese: "${said.slice(0, 80)}"`);
      if (seen.visible.includes(english)) problems.push(`the Chinese page shows the host's English title: "${english.slice(0, 80)}"`);
    }
  }
  if (seen.dockBar && seen.view && seen.composer) {
    if (seen.view.bottom > seen.dockBar.top + 1) problems.push("the conversation runs under the waiting entry");
    if (seen.dockBar.bottom > seen.composer.top + 1) problems.push("the waiting entry is not above the box you type in");
    if (seen.dock && !seen.dock.open && seen.dock.height > Math.min(200, Math.max(seen.height / 4, 160)) + 1) problems.push(`the folded waiting entry is ${Math.round(seen.dock.height)}px, over its cap`);
    if (seen.view.height < seen.height / 2 - 1) problems.push(`the conversation keeps ${Math.round(seen.view.height)}px, under half the window`);
  }
  if (needs !== undefined && needsCount(seen) !== needs) problems.push(`"Needs you" says ${needsCount(seen)} ("${seen.needsText}"), and ${needs} thing(s) wait`);
  // The pill is the list "Needs you" holds for this agent in this conversation (INV-2871): it said 1 under a sidebar that said 2, and was
  // missing altogether when only a consent waited. It may say more (work that waits and the list does not hold); never fewer.
  if (seen.pillCount < seen.listedHere) problems.push(`the pill says ${seen.pillCount} ("${seen.needPill}"), and "Needs you" lists ${seen.listedHere} for this conversation`);
  return problems;
}
