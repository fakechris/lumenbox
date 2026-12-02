/**
 * The release walk, step by step (INV-2388): {name, act, expect, needs, reload}. `act` does what a person would do on the
 * page; `expect` returns the sentences of what it did not see (empty: as it should be); `needs` is how many things wait on
 * the person afterwards, which "Needs you" must say; `reload` reloads the page after the step and checks it all again.
 * Every step is also held to the rules in walk-page.mjs `invariants`. The words are scripts/lib/walk-script.mjs's.
 */
import { until } from "./walk-page.mjs";
import { FILE, SETUP } from "./walk-script.mjs";
import { randomUUID } from "node:crypto";

/** Whether a text says these words, whatever spacing the page put between Latin and Chinese ("Ada 需要你同意"). */
const sq = text => String(text ?? "").replace(/\s+/g, "");
const inc = (text, words) => sq(text).includes(sq(words));
const has = (list, words) => list.some(line => inc(line, words));
const want = (ok, sentence) => (ok ? [] : [sentence]);
/** The order the agent's two streamed lines (A, B) and the person's message (P) stand in on the page; "-" for one not shown. */
const placed = (c, seen) => {
  const flat = sq(seen.visible), at = words => flat.indexOf(sq(words));
  const found = [["A", at(c.s.streamA)], ["B", at(c.s.streamB)], ["P", at(c.w.midway)]];
  return found.some(([, index]) => index < 0) ? found.map(([name, index]) => (index < 0 ? "-" : name)).join(" ") : found.sort((a, b) => a[1] - b[1]).map(([name]) => name).join(" ");
};

export const STEPS = [
  {
    name: "the sidebar heads a personal desktop install's sandbox as yours",
    act: async () => {},
    expect: async (c, seen) => want(inc(seen.sidebar, c.t("ui.first.yours") + " · "), `the sidebar does not start "${c.t("ui.first.yours")} · …": "${seen.sidebar.slice(0, 80)}"`),
    needs: 0,
  },
  {
    name: "a message sent: the agent works and the working line says what it is doing",
    // Read while it works: the first step starts within a second, and the line must name it, whatever it says.
    act: async c => { await c.send(c.w.report); await until(c.page, async () => (await c.seen()).live.length > 0, 10000); await c.page.waitForTimeout(900); },
    expect: async (_c, seen) => want(seen.live.some(line => /python/.test(line)), `the working line does not name the step (python): ${JSON.stringify(seen.live)}`),
    needs: 0,
    reload: "mid-turn",
  },
  {
    name: "the turn ends with the agent's answer",
    act: async c => { await c.idle(); },
    expect: async (c, seen) => want(inc(seen.visible, c.s.reportDone), `no "${c.s.reportDone}" in the thread`),
    needs: 0,
  },
  {
    name: "send with navigator.onLine=false, keep a draft after failure, then retry",
    act: async c => {
      const pattern = "**/api/prompt", fail = route => route.abort("failed");
      await c.page.evaluate(() => Object.defineProperty(navigator, "onLine", { configurable: true, value: false }));
      try {
        await c.send(c.w.offlineHintFalse);
        c.offlineSendAccepted = await until(c.page, async () => (await c.seen()).bubbles.some(b => b.text === c.w.offlineHintFalse), 10000, 50);
        await c.idle();
        await c.page.route(pattern, fail);
        await c.page.fill("#composer-text", c.w.failedRequestDraft);
        await c.page.keyboard.press("Enter");
        c.failureDraftRetained = await until(c.page, async () => {
          const draft = await c.page.locator("#composer-text").inputValue(), status = await c.page.locator("#composer-send-status").innerText();
          if (draft !== c.w.failedRequestDraft || !status || await c.page.locator("#composer-send").isDisabled()) return false;
          c.failureNotice = status;
          return true;
        }, 10000, 50);
        await c.page.unroute(pattern, fail);
        await c.send(c.w.failedRequestDraft);
        c.retryAccepted = await until(c.page, async () => (await c.seen()).bubbles.some(b => b.text === c.w.failedRequestDraft), 10000, 50);
        c.retryClearedDraft = await c.page.locator("#composer-text").inputValue() === "";
        await c.idle();
      } finally {
        await c.page.unroute(pattern, fail);
        await c.page.evaluate(() => { delete navigator.onLine; });
      }
    },
    expect: async c => [
      ...want(c.offlineSendAccepted, "navigator.onLine=false prevented the reachable backend from accepting a message"),
      ...want(c.failureDraftRetained && !!c.failureNotice, "the failed request did not leave a recoverable draft and notice"),
      ...want(c.retryAccepted && c.retryClearedDraft, "retry did not send the retained draft and clear it after acceptance"),
    ],
    needs: 0,
  },
  {
    name: "quoting a message shows its author and excerpt, can be replaced or canceled without losing the draft, and is sent",
    act: async c => {
      const assistant = c.page.locator(".thread .msg").filter({ hasText: c.s.reportDone }).first();
      await c.page.fill("#composer-text", c.w.quoteDraft);
      await assistant.hover();
      await assistant.getByRole("button", { name: c.t("ui.next.msg.quote"), exact: true }).click();
      c.quoteAgentAuthor = await c.page.locator("#composer-quote-author").innerText();
      c.quoteAgentText = await c.page.locator("#composer-quote-text").innerText();
      c.quoteDraftAfterSelect = await c.page.locator("#composer-text").inputValue();
      const person = c.page.locator(".thread .msg-me").filter({ hasText: c.w.report }).first();
      await person.hover();
      await person.getByRole("button", { name: c.t("ui.next.msg.quote"), exact: true }).click();
      c.quotePersonAuthor = await c.page.locator("#composer-quote-author").innerText();
      c.quoteDraftAfterReplace = await c.page.locator("#composer-text").inputValue();
      await c.page.keyboard.press("Escape");
      c.quoteCanceled = await c.page.locator("#composer-quote").isHidden();
      c.quoteDraftAfterCancel = await c.page.locator("#composer-text").inputValue();
      await assistant.hover();
      await assistant.getByRole("button", { name: c.t("ui.next.msg.quote"), exact: true }).click();
      c.quoteSentText = `> ${c.s.reportDone}\n\n${c.w.quoteReply}`;
      await c.send(c.w.quoteReply, c.quoteSentText);
      c.quoteSent = await until(c.page, async () => (await c.seen()).bubbles.some(b => b.text === c.quoteSentText.replace(/\s+/g, " ").trim()), 5000, 50);
      c.quoteCleared = await c.page.locator("#composer-quote").isHidden() && await c.page.locator("#composer-text").inputValue() === "";
      await c.idle();
    },
    expect: async c => [
      ...want(c.quoteAgentAuthor === "Ada" && c.quoteAgentText === c.s.reportDone, `the assistant quote preview has the wrong source: ${JSON.stringify([c.quoteAgentAuthor, c.quoteAgentText])}`),
      ...want(c.quoteDraftAfterSelect === c.w.quoteDraft && c.quoteDraftAfterReplace === c.w.quoteDraft && c.quoteDraftAfterCancel === c.w.quoteDraft, "selecting, replacing, or canceling the quote changed the draft"),
      ...want(c.quotePersonAuthor === c.t("ui.next.chat.you"), `the replaced quote is not attributed to ${c.t("ui.next.chat.you")}: ${c.quotePersonAuthor}`),
      ...want(c.quoteCanceled && c.quoteCleared, "cancel or successful send left a quote preview behind"),
      ...want(c.quoteSent, `the sent message did not include the quote and reply: ${c.quoteSentText}`),
    ],
    needs: 0,
  },
  {
    name: "a scheduled task is a quiet one-line hint that opens, closes and leaves the conversation intact",
    act: async c => {
      c.ordinary = "Synthetic ordinary note: the fictional queue has one sample.";
      await c.send(c.ordinary); await c.idle();
      const resultBefore = await c.page.locator(".thread .msg").count();
      const created = await c.api("/api/automations", { name: `Synthetic ${c.lang} scheduled hint ${randomUUID()}`, body: "Review the fictional queue and report its sample count.", triggerType: "schedule", schedule: "0 0 1 1 *", timezone: "UTC", agent: c.meta.agent });
      await c.api("/api/schedules/resume", { slug: created.slug });
      await c.api("/api/schedules/run", { slug: created.slug });
      await until(c.page, async () => (await c.page.locator(".msg-scheduled-hint").count()) === 1, 30000, 100);
      const hint = c.page.locator(".msg-scheduled-hint").last();
      await c.page.setViewportSize({ width: 320, height: 900 });
      c.hint = await hint.evaluate(node => {
        const rect = node.getBoundingClientRect(), button = node.querySelector(".msg-more"), body = node.querySelector(".msg-body");
        return { width: Math.round(rect.width), height: Math.round(rect.height), viewport: { width: window.innerWidth, height: window.innerHeight },
          label: node.querySelector(".msg-routine-summary")?.textContent?.trim() ?? "", expanded: button?.getAttribute("aria-expanded"),
          detailsHidden: body?.hidden ?? false, userBubble: node.classList.contains("msg-me"), text: body?.textContent ?? "" };
      });
      await hint.locator(".msg-more").click();
      c.opened = await hint.evaluate(node => ({ expanded: node.querySelector(".msg-more")?.getAttribute("aria-expanded"), detailsHidden: node.querySelector(".msg-body")?.hidden, detailsHeight: node.querySelector(".msg-body")?.getBoundingClientRect().height ?? 0, text: node.querySelector(".msg-body")?.textContent ?? "" }));
      await hint.locator(".msg-more").click();
      c.closed = await hint.evaluate(node => ({ expanded: node.querySelector(".msg-more")?.getAttribute("aria-expanded"), detailsHidden: node.querySelector(".msg-body")?.hidden, labelVisible: !!node.querySelector(".msg-routine-summary") && !node.querySelector(".msg-routine-summary").hidden }));
      await c.page.setViewportSize({ width: 1440, height: 900 });
      await c.idle();
      await c.api("/api/schedules/pause", { slug: created.slug });
      const seen = await c.seen();
      c.resultText = c.lang === "zh" ? "好的。" : "OK.";
      c.keptVisible = inc(seen.visible, c.ordinary) && inc(seen.visible, c.resultText);
      c.resultBefore = resultBefore; c.resultAfter = await c.page.locator(".thread .msg").count();
    },
    expect: async (c, seen) => [
      ...want(c.hint?.label === c.t("ui.next.chat.scheduledInstructions"), `the hint label is ${JSON.stringify(c.hint?.label)}`),
      ...want(c.hint?.height <= 30 && c.hint?.width <= c.hint?.viewport.width, `the collapsed hint measures ${JSON.stringify(c.hint)} at mobile width`),
      ...want(c.hint?.expanded === "false" && c.hint?.detailsHidden && !c.hint?.userBubble, `the collapsed hint is not quiet and closed: ${JSON.stringify(c.hint)}`),
      ...want(c.opened?.expanded === "true" && c.opened?.detailsHidden === false && c.opened?.detailsHeight > 24 && c.opened?.text.startsWith("[scheduled]"), `the full scheduled prompt did not open: ${JSON.stringify(c.opened)}`),
      ...want(c.closed?.expanded === "false" && c.closed?.detailsHidden && c.closed?.labelVisible, `the scheduled hint did not collapse again: ${JSON.stringify(c.closed)}`),
      ...want(c.keptVisible && c.resultAfter >= c.resultBefore, "the ordinary user message or assistant result disappeared"),
    ],
    needs: 0,
    note: c => `collapsed hint ${c.hint?.width}×${c.hint?.height}px in ${c.hint?.viewport.width}×${c.hint?.viewport.height}px viewport`,
  },
  {
    name: "while it works with the box empty the send button is Stop; with words typed it is Send",
    act: async c => {
      await c.send(c.w.essay); await until(c.page, async () => (await c.seen()).live.length > 0, 10000);
      c.stopLabel = (await c.seen()).send;
      await c.page.fill("#composer-text", "x"); await c.page.waitForTimeout(150); c.typedLabel = (await c.seen()).send;
      await c.page.fill("#composer-text", ""); await c.page.waitForTimeout(150);
    },
    expect: async c => [...want(c.stopLabel === c.t("ui.next.chat.stop"), `the button says "${c.stopLabel}", not "${c.t("ui.next.chat.stop")}"`),
      ...want(c.typedLabel === c.t("ui.next.act.send"), `with words typed the button says "${c.typedLabel}", not "${c.t("ui.next.act.send")}"`)],
    needs: 0,
  },
  {
    name: "Stop pressed mid-stream: \"Stopping…\" at once, the turn ends within a second or two, a stopped line stays",
    act: async c => {
      c.pressed = await c.page.evaluate(() => { const button = document.getElementById("composer-send"); button.click(); return button.innerText.trim(); });
      const at = Date.now(); c.ended = await until(c.page, async () => (await c.seen()).live.length === 0, 8000, 50); c.endedIn = Date.now() - at;
      await c.page.waitForTimeout(600);
    },
    expect: async (c, seen) => [...want(c.pressed.startsWith(c.t("ui.next.chat.stopping").replace("…", "")), `right after the press the button says "${c.pressed}"`),
      ...want(c.ended && c.endedIn < 2500, `the turn ${c.ended ? `took ${c.endedIn} ms` : "did not end in 8 s"} after Stop`),
      ...want(has(seen.receipts, c.t("ui.next.chat.ended.stopped")) && has(seen.receipts, c.t("ui.next.consent.you")), `no "${c.t("ui.next.chat.ended.stopped")} · ${c.t("ui.next.consent.you")}" line: ${JSON.stringify(seen.receipts)}`),
      ...want(!inc(seen.visible, c.s.essay), "the stopped answer was still written")],
    needs: 0,
    note: c => `ended ${c.endedIn} ms after the press`,
  },
  {
    name: "the agent asks with AskUser: the question is in the thread and Needs you says 1",
    act: async c => {
      c.questionTopic = "inbox-long-topic";
      c.questionTopicMessages = [];
      for (let index = 0; index < 12; index++) {
        const text = c.lang === "zh" ? `之前的对话 ${index + 1}` : `Earlier exchange ${index + 1}`;
        if (index === 0) c.questionTopicFirstLine = text;
        await c.api("/api/prompt", { agent: c.meta.agent, conversation: c.questionTopic, text }); c.said.push(text); c.questionTopicMessages.push(text); await c.idle();
      }
      await c.addOtherPerson();
      await c.api("/api/prompt", { agent: c.meta.agent, conversation: c.questionTopic, text: c.w.ask }); c.said.push(c.w.ask); c.questionTopicMessages.push(c.w.ask);
      await until(c.page, async () => (await c.seen()).needsText, 15000, 50); await c.idle();
      for (let index = 0; index < 10; index++) {
        const text = c.lang === "zh" ? `其他人后来的消息 ${index + 1}` : `Other's later message ${index + 1}`;
        await c.api("/api/prompt", { agent: c.meta.agent, conversation: c.questionTopic, text }, { "x-agentbox-user": "web:other" }); c.said.push(text); c.questionTopicMessages.push(text); await c.idle();
      }
      const needs = c.page.locator("#needs"); await needs.waitFor({ state: "visible", timeout: 15000 }); await needs.click();
      const row = c.page.locator("#view .row", { hasText: c.s.region }).first(); await row.waitFor({ state: "visible", timeout: 10000 });
      c.questionId = await row.getAttribute("data-question-id");
      if (!c.questionId) throw new Error("Inbox question did not expose its stable questionId");
      await row.locator(".open").click();
      const card = c.page.locator(`.ask[data-question-id="${c.questionId}"]`);
      await card.waitFor({ state: "visible", timeout: 10000 });
      await c.page.waitForTimeout(300);
      const cardBox = await card.boundingBox(), viewBox = await c.page.locator("#view").boundingBox();
      c.questionCardLandingBox = { card: cardBox, view: viewBox };
      c.questionCardOnLanding = Boolean(cardBox && viewBox && cardBox.y + cardBox.height > viewBox.y && cardBox.y < viewBox.y + viewBox.height);
    },
    expect: async (c, seen) => [...want(has(seen.asks, c.s.region), `no question "${c.s.region}" in the thread: ${JSON.stringify(seen.asks)}`),
      ...want(Boolean(c.questionId), "Inbox navigation did not focus the original question by stable id"),
      ...want(c.questionCardOnLanding, `Inbox opened the topic but left its pending question outside the viewport: ${JSON.stringify(c.questionCardLandingBox)}`)],
    needs: 1,
  },
  {
    name: "another person's later message leaves the intended person's question visible",
    act: async c => {
      await c.api("/api/prompt", { agent: c.meta.agent, conversation: c.questionTopic, text: c.w.crossPerson }, { "x-agentbox-user": "web:other" });
      c.said.push(c.w.crossPerson); c.questionTopicMessages.push(c.w.crossPerson);
      await c.idle();
      await c.restorePersonalRoster();
    },
    expect: async (c, seen) => [...want(Boolean(c.questionId), "the question id was lost before another person spoke"),
      ...want(await c.page.locator(`.ask[data-question-id="${c.questionId}"]`).count() === 1, "the original question card disappeared after another person spoke"),
      ...want(has(seen.asks, c.s.region), "the pending question is no longer in the thread")],
    needs: 1,
  },
  {
    name: "answered by typing: the question leaves Needs you within a second",
    act: async c => {
      const at = Date.now(); const needs = c.page.locator("#needs"); await needs.waitFor({ state: "visible", timeout: 10000 }); await needs.click();
      const row = c.page.locator("#view .row", { hasText: c.s.region }).first(); await row.waitFor({ state: "visible", timeout: 10000 });
      await row.locator(".question-answer textarea").fill(c.w.askAnswer);
      await row.locator(".question-answer button").click();
      c.said.push(c.w.askAnswer); c.questionTopicMessages.push(c.w.askAnswer);
      c.cleared = await until(c.page, async () => !(await c.seen()).needsText, 5000, 50); c.clearedIn = Date.now() - at;
      await c.page.locator("#agents .agent", { hasText: "Ada" }).first().click(); await c.idle();
      const topic = c.page.locator(`[data-topic="${c.questionTopic}"]`);
      await until(c.page, async () => {
        const body = topic.locator(".topic-body");
        if (!(await body.count())) return false;
        c.questionTopicText = await body.innerText();
        return inc(c.questionTopicText, c.w.askAnswer) && inc(c.questionTopicText, c.s.regionDone);
      }, 15000, 50);
      await topic.locator(".topic-foot button").click();
      await until(c.page, async () => (await topic.locator(".topic-body").count()) === 0, 5000, 50);
      c.said = c.said.filter(text => !c.questionTopicMessages.includes(text) || text === c.questionTopicFirstLine);
    },
    expect: async (c, seen) => [...want(c.cleared && c.clearedIn <= 1500, `Needs you ${c.cleared ? `cleared after ${c.clearedIn} ms` : "was still shown after 5 s"}`),
      ...want(inc(c.questionTopicText, c.s.regionDone), `the topic omitted the agent's reply after the answer: ${JSON.stringify(c.questionTopicText)}`)],
    needs: 0,
    note: c => `cleared ${c.clearedIn} ms after sending`,
  },
  {
    name: "an Inbox answer refreshes its already-open non-main topic and it stays collapsed",
    act: async c => {
      c.questionTopic = "inbox-isolation-topic";
      await c.api("/api/prompt", { agent: c.meta.agent, conversation: c.questionTopic, text: c.w.askInboxTopic }); c.said.push(c.w.askInboxTopic);
      await until(c.page, async () => (await c.seen()).needsText, 15000, 50);
      await until(c.page, async () => await c.page.locator(`[data-topic="${c.questionTopic}"]`).count() > 0, 15000, 50);
      const topic = c.page.locator(`[data-topic="${c.questionTopic}"]`);
      await topic.locator(".topic-foot button").click();
      const card = topic.locator(".ask[data-question-id]"); await card.waitFor({ state: "visible", timeout: 15000 });
      c.topicQuestionId = await card.getAttribute("data-question-id");
      await c.page.locator("#needs").click();
      const row = c.page.locator("#view .row", { hasText: c.s.region }).first(); await row.waitFor({ state: "visible", timeout: 10000 });
      c.inboxQuestionId = await row.getAttribute("data-question-id");
      if (c.topicQuestionId !== c.inboxQuestionId) throw new Error("the inline and Inbox rows do not target the same question");
      await row.locator(".question-answer textarea").fill(c.w.askAnswer);
      await row.locator(".question-answer button").click();
      c.topicQuestionCleared = await until(c.page, async () => !(await c.seen()).needsText, 5000, 50);
      await c.page.locator("#agents .agent", { hasText: "Ada" }).first().click(); await c.idle();
      await until(c.page, async () => {
        const body = topic.locator(".topic-body");
        if (!(await body.count())) return false;
        const text = await body.innerText(); return inc(text, c.w.askAnswer) && inc(text, c.s.regionDone);
      }, 15000, 50);
      c.topicAnswerText = await topic.locator(".topic-body").innerText();
      await topic.locator(".topic-foot button").click(); await c.page.waitForTimeout(500);
      c.topicCollapsed = (await topic.locator(".topic-body").count()) === 0;
    },
    expect: async c => [
      ...want(Boolean(c.topicQuestionId) && c.topicQuestionId === c.inboxQuestionId, "the Inbox answer did not target the question shown in the open topic"),
      ...want(c.topicQuestionCleared, "Needs you still includes the answered non-main question"),
      ...want(inc(c.topicAnswerText, c.w.askAnswer) && inc(c.topicAnswerText, c.s.regionDone), `the refreshed topic omits the answer or Ada reply: ${JSON.stringify(c.topicAnswerText)}`),
      ...want(c.topicCollapsed, "the answered topic reopened immediately after being collapsed"),
    ],
    needs: 0,
  },
  {
    name: "an inline non-main AskUser answer uses the rendered conversation",
    act: async c => {
      c.inlineQuestionTopic = "inbox-inline-topic";
      await c.api("/api/prompt", { agent: c.meta.agent, conversation: c.inlineQuestionTopic, text: c.w.askTopic }); c.said.push(c.w.askTopic);
      await until(c.page, async () => (await c.seen()).needsText, 15000, 50);
      await until(c.page, async () => await c.page.locator(`[data-topic="${c.inlineQuestionTopic}"]`).count() > 0, 15000, 50);
      const topic = c.page.locator(`[data-topic="${c.inlineQuestionTopic}"]`);
      if (!(await topic.locator(".topic-body").count())) await topic.locator(".topic-foot button").click();
      const card = topic.locator(".ask[data-question-id]").last(); await card.waitFor({ state: "visible", timeout: 15000 });
      c.inlineTopicQuestionId = await card.getAttribute("data-question-id");
      c.inlineAskCount = await topic.locator(".ask[data-question-id]").count();
      await card.locator(".question-answer textarea").fill(c.w.askTopicAnswer);
      await card.locator(".question-answer button").click();
      c.inlineQuestionCleared = await until(c.page, async () => !(await c.seen()).needsText, 5000, 50);
      await until(c.page, async () => {
        const text = await topic.locator(".topic-body").innerText(); return inc(text, c.w.askTopicAnswer) && inc(text, c.s.topicRegionDone);
      }, 15000, 50);
      const topicBody = topic.locator(".topic-body");
      c.inlineTopicAnswerText = await topicBody.innerText();
      const local = await topicBody.evaluate((body, { question, answer, reply }) => {
        const own = node => {
          const copy = node.cloneNode(true);
          for (const part of copy.querySelectorAll(".quote, .unread-mark, .why, .msg-tools, button, .handed")) part.remove();
          return (copy.textContent || "").replace(/\s+/g, " ").trim();
        };
        const entries = [...body.querySelectorAll(".msg-me, .msg")].map(node => ({
          person: node.classList.contains("msg-me"), text: own(node),
        }));
        const questionAt = entries.findIndex(entry => entry.person && entry.text.includes(question));
        const answerAt = entries.findIndex(entry => entry.person && entry.text.includes(answer));
        const answerBubbles = entries.filter(entry => entry.person && entry.text.includes(answer)).length;
        const replyAt = entries.findIndex(entry => !entry.person && entry.text.includes(reply));
        return { answerBubbles, ordered: questionAt >= 0 && answerAt > questionAt && replyAt > answerAt };
      }, { question: c.w.askTopic, answer: c.w.askTopicAnswer, reply: c.s.topicRegionDone });
      c.inlineTopicAnswerBubbles = local.answerBubbles;
      c.inlineTopicAnswerOrdered = local.ordered;
      await topic.locator(".topic-foot button").click();
      await until(c.page, async () => !(await topic.locator(".topic-body").count()), 5000, 50);
    },
    expect: async c => [
      ...want(Boolean(c.inlineTopicQuestionId), "the inline topic did not expose its stable question id"),
      ...want(c.inlineAskCount === 1, `the inline scripted turn repeated AskUser (${c.inlineAskCount} cards)`),
      ...want(c.inlineQuestionCleared, "the inline non-main answer was not accepted for its own question"),
      ...want(c.inlineTopicAnswerBubbles === 1, `the expanded topic shows ${c.inlineTopicAnswerBubbles} answer bubbles, not one`),
      ...want(c.inlineTopicAnswerOrdered, "the expanded topic's prompt, answer and reply are out of order"),
      ...want(inc(c.inlineTopicAnswerText, c.w.askTopicAnswer) && inc(c.inlineTopicAnswerText, c.s.topicRegionDone), `the inline topic omits its answer or Ada reply: ${JSON.stringify(c.inlineTopicAnswerText)}`),
    ],
    needs: 0,
  },
  {
    name: "a \"Please do\" request: top floating pill opens the focused card",
    act: async c => { await c.send(c.w.park); await until(c.page, async () => !!(await c.seen()).needPill, 15000); await c.idle(); await c.openNeed(); c.parked = (await c.seen()).dock?.id; },
    expect: async (c, seen) => [...want(!!seen.dock && inc(seen.dock.text, c.s.parkNote.split("\n")[0].split(/[：:]\s*/)[1]), `the entry does not show the request: ${JSON.stringify(seen.dock?.text)}`),
      ...["ui.next.need.done", "ui.next.need.reply", "ui.next.act.snooze"].flatMap(key => want(!!seen.dock && inc(seen.dock.text, c.t(key)), `no "${c.t(key)}" button on the card`)),
      // No Skip (INV-2491): it sent a canned sentence as the person's message and started a turn.
      ...want(!!seen.dock && !/跳过|Skip/.test(seen.dock.text), `the card still offers Skip: ${JSON.stringify(seen.dock?.text)}`)],
    needs: 1,
  },
  {
    name: "the person's next message answers it, no button pressed: one bubble, an Answered line, exactly one turn",
    act: async c => {
      await c.send(c.w.aside);
      // The line stands until the agent moves the work on: read it while it is there.
      c.asideAnswered = await until(c.page, async () => has((await c.seen()).receipts, c.t("ui.next.receipt.answeredSaid", { text: c.w.aside })), 5000, 50);
      c.asideLines = (await c.seen()).receipts;
      await until(c.page, async () => inc((await c.seen()).visible, c.s.aside), 15000); await c.idle(); await c.page.waitForTimeout(800);
    },
    expect: async (c, seen) => {
      // A turn the message opened starts with it; the host's own background requests may quote the task's history, which holds it now.
      const bubbles = seen.bubbles.filter(b => inc(b.text, c.w.aside)).length, turns = c.turns().filter(([said]) => said.trim().startsWith(c.w.aside)).reduce((n, [, k]) => n + k, 0);
      return [...want(inc(seen.visible, c.s.aside), `the agent did not answer the message (${c.s.aside})`),
        ...want(c.asideAnswered, `no "${c.t("ui.next.receipt.answeredSaid", { text: c.w.aside })}" line: ${JSON.stringify(c.asideLines)}`),
        ...want(bubbles === 1, `${bubbles} bubble(s) of the message, not 1`), ...want(turns === 1, `the agent got ${turns} turn(s) from the message`),
        ...want(!seen.dock, `the request still waits after the person answered it: ${JSON.stringify(seen.dock?.text)}`)];
    },
    needs: 0,
  },
  {
    name: "parked again; Reply on the card: the bubble quotes the request and the agent gets exactly one turn",
    act: async c => {
      c.parkReplyTurnsBefore = c.turns().filter(([said]) => said.includes(c.w.parkReply)).reduce((n, [, count]) => n + count, 0);
      await c.send(c.w.parkAgain); await until(c.page, async () => !!(await c.seen()).needPill, 15000); await c.idle();
      await c.dockButton(c.t("ui.next.need.reply")); c.replying = (await c.seen()).replyTo;
      await c.send(c.w.parkReply); await until(c.page, async () => inc((await c.seen()).visible, c.s.parkDone), 15000); await c.idle(); await c.page.waitForTimeout(1500);
    },
    expect: async (c, seen) => {
      const bubble = seen.bubbles.find(b => inc(b.text, c.w.parkReply)), matchingTurns = c.turns().filter(([said]) => said.includes(c.w.parkReply));
      const totalTurns = matchingTurns.reduce((n, [, count]) => n + count, 0), turns = totalTurns - c.parkReplyTurnsBefore;
      return [...want(!!c.replying, "Reply did not mark the box as a reply"), ...want(!!bubble?.quote, `the reply bubble quotes nothing: ${JSON.stringify(bubble)}`),
        ...want(turns === 1, `the reply started ${turns} new turn(s) (counted ${totalTurns}, previously ${c.parkReplyTurnsBefore})`), ...want(!seen.needPill, "the answered card still waits")];
    },
    needs: 0,
  },
  {
    name: "a \"Please tell me\" request waits, answered by replying below",
    act: async c => { await c.send(c.w.tell); await until(c.page, async () => !!(await c.seen()).needPill, 15000); await c.idle(); await c.openNeed(); },
    expect: async (c, seen) => want(!!seen.dock && inc(seen.dock.text, c.t("ui.next.need.replyBelow")), `the card does not offer "${c.t("ui.next.need.replyBelow")}": ${JSON.stringify(seen.dock?.text)}`),
    needs: 1,
  },
  {
    name: "the next message settles it: one bubble and an Answered line",
    act: async c => {
      await c.send(c.w.tellAnswer);
      // The line stands until the agent moves the work on (it then says the work ended): read it while it is there.
      c.answered = await until(c.page, async () => has((await c.seen()).receipts, c.t("ui.next.receipt.answeredSaid", { text: c.w.tellAnswer })), 5000, 50);
      c.answeredLines = (await c.seen()).receipts; await c.idle();
    },
    expect: async (c, seen) => [...want(c.answered, `no "${c.t("ui.next.receipt.answeredSaid", { text: c.w.tellAnswer })}" line: ${JSON.stringify(c.answeredLines)}`),
      ...want(!seen.needPill, "the request still waits after the answer")],
    needs: 0,
  },
  {
    name: "a consent card: one plain sentence, the exact text one press away",
    act: async c => {
      await c.send(c.w.consentOne); await until(c.page, async () => (await c.seen()).approvals.length > 0, 15000); await c.idle();
      await c.page.locator(".thread .card-inline-approval details.exact summary").first().click(); await c.page.waitForTimeout(200);
      c.exact = await c.page.locator(".thread .card-inline-approval details.exact code").first().innerText().catch(() => "");
    },
    expect: async (c, seen) => [...want(seen.approvals.length > 0 && inc(seen.approvals[0].text, c.t("ui.next.card.consent", { name: "Ada" })), `no "${c.t("ui.next.card.consent", { name: "Ada" })}" card`),
      ...want(/CreateAgent/.test(c.exact), `the exact text is not there on expand: ${JSON.stringify(c.exact)}`)],
    needs: 1,
  },
  {
    name: "a consent card still waits after the person types: what grants a permission is answered on its card",
    act: async c => { c.consentId = (await c.seen()).approvals[0]?.id; await c.send(c.w.asideConsent); await until(c.page, async () => inc((await c.seen()).visible, c.s.asideConsent), 15000); await c.idle(); },
    expect: async (c, seen) => want(seen.approvals.some(a => a.id === c.consentId), `the consent card left after typing: ${JSON.stringify(seen.approvals)}`),
    needs: 1,
  },
  {
    name: "allowed once: one line with what, for how long, who and when, still there after a reload",
    act: async c => { await c.page.locator(".thread .card-inline-approval .acts button", { hasText: c.t("ui.next.card.allow.once") }).first().click(); await until(c.page, async () => (await c.seen()).consents.length > 0, 10000); await c.idle(); },
    expect: async (c, seen) => {
      const line = seen.consents.find(text => inc(text, "OpsOne")) ?? "";
      return [...want(inc(line, c.t("ui.next.consent.allowed", { what: "" }).trim()) && inc(line, c.t("ui.next.consent.scope.once")) && inc(line, c.t("ui.next.consent.you")),
        `the consent line does not say allowed · ${c.t("ui.next.consent.scope.once")} · ${c.t("ui.next.consent.you")}: ${JSON.stringify(seen.consents)}`), ...want(seen.approvals.length === 0, "the consent still waits")];
    },
    needs: 0,
    reload: "after a consent",
  },
  {
    name: "another consent refused with a reason (as the phone and the API send it): the line says the reason",
    act: async c => {
      await c.send(c.w.consentTwo); await until(c.page, async () => (await c.seen()).approvals.length > 0, 15000); await c.idle();
      const pending = (await c.get("/api/policy")).pending ?? [];
      for (const one of pending) await c.api("/api/deny", { id: one.id, reason: c.w.refuseWhy });
      await until(c.page, async () => (await c.seen()).consents.some(text => inc(text, c.w.refuseWhy)), 10000); await c.idle();
    },
    expect: async (c, seen) => want(has(seen.consents, c.t("ui.next.consent.reason", { reason: c.w.refuseWhy })), `no "${c.t("ui.next.consent.reason", { reason: c.w.refuseWhy })}" line: ${JSON.stringify(seen.consents)}`),
    needs: 0,
  },
  {
    name: "the agent delivers a result to look at",
    act: async c => { await c.send(c.w.deliver); await until(c.page, async () => !!(await c.seen()).needPill, 15000); await c.idle(); await c.openNeed(); c.result = (await c.seen()).dock?.id; },
    expect: async (c, seen) => [...want(!!seen.dock && inc(seen.dock.all, c.s.notesV1), `the result card does not carry the result: ${JSON.stringify(seen.dock?.all)}`),
      ...want(!!seen.dock && inc(seen.dock.text, c.t("ui.next.act.changes")), `no "${c.t("ui.next.act.changes")}" on the result`)],
    needs: 1,
  },
  {
    name: "a result waiting to be accepted still waits after the person types: accepting is a press",
    act: async c => { await c.send(c.w.asideResult); await until(c.page, async () => inc((await c.seen()).visible, c.s.asideResult), 15000); await c.idle(); await c.openNeed(); },
    expect: async (c, seen) => want(!!seen.dock && seen.dock.id === c.result, `the result left the entry after typing: ${JSON.stringify(seen.dock)}`),
    needs: 1,
  },
  {
    name: "sent back with a reason: the agent gets a turn and delivers again",
    act: async c => {
      await c.dockButton(c.t("ui.next.act.changes")); await c.page.fill("#need-focus textarea", c.w.sendBack); await c.dockButton(c.t("ui.next.act.send"));
      await until(c.page, async () => !!(await c.seen()).needPill, 20000); await c.idle(); await c.openNeed();
      await until(c.page, async () => inc(((await c.seen()).dock?.all ?? ""), c.s.notesV2), 20000); await c.idle();
    },
    expect: async (c, seen) => {
      const turns = c.turns().filter(([said]) => said.includes(c.w.sendBack)).length;
      return [...want(turns >= 1, "the agent was not woken by the send-back"), ...want(!!seen.dock && inc(seen.dock.all, c.s.notesV2), `the second result is not on the card: ${JSON.stringify(seen.dock?.all)}`),
        ...want(has(seen.bubbles.map(b => b.text), c.w.sendBack) || has(seen.receipts, c.w.sendBack), `the reason "${c.w.sendBack}" is nowhere in the thread`)];
    },
    said: c => c.w.sendBack,
    needs: 1,
  },
  {
    name: "accepted: the result card closes into a line",
    act: async c => { await c.dockButton(c.t("ui.next.act.accept")); await until(c.page, async () => !(await c.seen()).dock, 10000); await c.page.waitForTimeout(800); },
    expect: async (c, seen) => want(has(seen.receipts, c.t("ui.next.receipt.accepted", { title: "" }).trim()), `no "${c.t("ui.next.receipt.accepted", { title: "" }).trim()}" line: ${JSON.stringify(seen.receipts)}`),
    needs: 0,
  },
  {
    name: "two messages sent while the agent is busy are each marked not read yet",
    act: async c => {
      await c.send(c.w.busy); await until(c.page, async () => (await c.seen()).live.length > 0, 10000); await c.page.waitForTimeout(300);
      await c.send(c.w.queued1); await c.page.waitForTimeout(200); await c.send(c.w.queued2);
      await until(c.page, async () => (await c.seen()).unread >= 2, 5000, 50);
    },
    expect: async (_c, seen) => want(seen.unread === 2, `${seen.unread} "not read yet" mark(s), not 2`),
    needs: 0,
    reload: "with two messages not read yet",
  },
  {
    name: "taken in: the marks go, the agent answers",
    act: async c => {
      await until(c.page, async () => (await c.seen()).unread === 0, 30000); await c.idle();
      // Known defect (reported with INV-2388): the two messages are recorded as one entry once taken in, and drawn as one
      // bubble. Seen, it is said as known and the walk goes on with the bubble as the page has it; fixed, this passes plainly.
      const joined = `${c.w.queued1} ${c.w.queued2}`;
      c.merged = (await c.seen()).bubbles.some(bubble => bubble.text === joined);
      if (c.merged) c.said.splice(c.said.indexOf(c.w.queued1), 2, joined);
    },
    expect: async (c, seen) => [...want(seen.unread === 0, `${seen.unread} mark(s) left`), ...want(inc(seen.visible, c.s.queuedDone), `no "${c.s.queuedDone}"`)],
    known: c => (c.merged ? "the two messages became one bubble once taken in (one transcript entry \"A\\n\\nB\")" : undefined),
    needs: 0,
  },
  {
    name: "Send now waits for the named step, then clears both marks in place",
    act: async c => {
      const viewport = c.page.viewportSize();
      await c.page.setViewportSize({ width: 320, height: viewport.height });
      try {
        await c.send(c.w.sendNowBusy);
        await until(c.page, async () => (await c.seen()).live.some(line => inc(line, "annual.txt")), 10000, 50);
        await c.send(c.w.sendNowFirst); await c.send(c.w.sendNowSecond);
        const actions = c.page.locator(".unread-mark .send-now", { hasText: c.t("ui.next.chat.sendAllNow") });
        await until(c.page, async () => (await actions.count()) === 2, 3000, 50);
        c.sendNowMarksFit = await c.page.locator(".unread-mark").evaluateAll(marks => marks.length === 2 && marks.every(mark => {
          const { left, right } = mark.getBoundingClientRect();
          return left >= 0 && right <= document.documentElement.clientWidth;
        }));
        c.sendNowTarget = (await actions.last().boundingBox())?.height ?? 0;
        await actions.last().click();
        const [before, after] = c.t("ui.next.chat.interruptingStep", { name: "Ada", step: "|" }).split("|");
        await until(c.page, async () => {
          const pending = await c.page.evaluate(() => {
            const bar = document.querySelector(".livebar");
            const buttons = [...document.querySelectorAll(".unread-mark .send-now")];
            return {
              line: bar?.innerText ?? "",
              inset: bar ? parseFloat(getComputedStyle(bar).paddingInlineStart) : 0,
              disabled: buttons.length === 2 && buttons.every(button => button.disabled && getComputedStyle(button).textDecorationLine === "none"),
            };
          });
          if (!inc(pending.line, before.trim()) || !inc(pending.line, "annual.txt" + after)) return false;
          c.sendNowWaiting = pending.line;
          c.sendNowInset = pending.inset;
          c.sendNowDisabled = pending.disabled;
          return pending.disabled;
        }, 1500, 50);
        await until(c.page, async () => (await c.seen()).unread === 0, 10000, 50);
        await c.idle();
      } finally {
        await c.page.setViewportSize(viewport);
      }
    },
    expect: async (c, seen) => {
      const bubbles = seen.bubbles.map(bubble => bubble.text);
      const first = bubbles.indexOf(c.w.sendNowFirst), second = bubbles.indexOf(c.w.sendNowSecond);
      return [
        ...want(!!c.sendNowWaiting, "the press did not immediately name the step it is waiting for"),
        ...want(c.sendNowDisabled, "the pending action looks enabled"),
        ...want(c.sendNowTarget >= 24 && c.sendNowInset > 0, "the 320px action or waiting line lacks room"),
        ...want(c.sendNowMarksFit, "an unread mark extends outside the 320px viewport"),
        ...want(seen.unread === 0 && !(await c.page.locator(".send-now").count()), "the actions or unread marks stayed after delivery"),
        ...want(first >= 0 && second === first + 1, "the queued messages did not stay together in their original order"),
      ];
    },
    needs: 0,
  },
  {
    // INV-2495: the agent's words were on screen above the person's message when it was sent; once the turn took it in, the
    // message stood above them. Read at each moment it could move: sent, taken in, the turn ended, and after a reload.
    name: "a message sent while the agent's words are on screen stays below them: sent, taken in, turn ended",
    act: async c => {
      // Delay the captured HTTP snapshot while SSE continues on its separate connection (INV-2550).
      const pattern = "**/api/transcript?**", delayed = async route => {
        const response = await route.fetch(); await c.page.waitForTimeout(250); await route.fulfill({ response });
      };
      await c.page.route(pattern, delayed);
      try {
        await c.send(c.w.streamed);
        await until(c.page, async () => inc((await c.seen()).visible, c.s.streamB), 20000, 50);
        await c.send(c.w.midway); c.orders = { sent: placed(c, await c.seen()) };
        await until(c.page, async () => (await c.seen()).unread === 0, 20000, 50); c.orders["taken in"] = placed(c, await c.seen());
        await c.idle(); c.orders["turn ended"] = placed(c, await c.seen());
      } finally { await c.page.unroute(pattern, delayed); }
    },
    expect: async (c, seen) => Object.entries({ ...c.orders, now: placed(c, seen) }).flatMap(([when, order]) =>
      want(order === "A B P", `${when}: the agent's two lines and the person's message are "${order}", not "A B P" (A, B: what the agent said first; P: the person; -: not shown)`)),
    needs: 0,
    reload: "once the turn has ended",
  },
  {
    name: "Remind me later on a request: nobody is woken and the card is gone until then",
    act: async c => {
      await c.send(c.w.later); await until(c.page, async () => !!(await c.seen()).needPill, 15000); await c.idle(); await c.openNeed();
      const about = async () => (await c.fetchTurns()).filter(([said]) => said.includes(c.w.later)).reduce((n, [, k]) => n + k, 0);
      c.later = (await c.seen()).dock?.id; c.laterTurns = await about();
      await c.dockButton(c.t("ui.next.act.snooze")); await c.page.locator("#need-focus .acts button", { hasText: c.t("ui.next.later.tomorrow") }).first().click();
      await until(c.page, async () => !(await c.seen()).needPill, 8000);
      c.woke = false; for (let n = 0; n < 20; n++) { if ((await c.seen()).live.length) c.woke = true; await c.page.waitForTimeout(150); }
      c.woke = c.woke || (await about()) !== c.laterTurns;
    },
    expect: async (c, seen) => [...want(!seen.needPill && !seen.dock, "the card is still waiting"), ...want(!c.woke, "putting it off woke the agent")],
    needs: 0,
  },
  {
    name: "when the time comes (moved to a few seconds from now) the card returns",
    act: async c => { await c.api("/api/tasks/update", { id: c.later, snoozeUntil: new Date(Date.now() + 5000).toISOString() }); await until(c.page, async () => !!(await c.seen()).needPill, 40000, 250); await c.openNeed(); },
    expect: async (c, seen) => want(seen.dock?.id === c.later, `the card for ${c.later} did not come back within 40 s`),
    needs: 1,
  },
  {
    // What was typed answers the request that came back (INV-2491), so what waits is the two consents it asked for inline (INV-2545).
    name: "two things wait: two inline approval cards appear and Needs you says 2; typing answered the request that came back",
    act: async c => { await c.send(c.w.two); await until(c.page, async () => (await c.seen()).approvals.length >= 2 && (await c.seen()).needsText.includes("2"), 15000); await c.idle(); },
    expect: async (c, seen) => [
      ...want(seen.approvals.length === 2, `expected 2 inline approvals, saw ${seen.approvals.length}`),
      ...want(has(seen.receipts, c.t("ui.next.receipt.answeredSaid", { text: c.w.two })), `the request that came back was not answered by what was typed: ${JSON.stringify(seen.receipts)}`),
    ],
    needs: 2,
  },
  {
    name: "what waits is answered: the two consents refused on the card",
    act: async c => {
      for (let n = 0; n < 5; n++) {
        if (!(await until(c.page, async () => (await c.seen()).approvals.length > 0, 6000))) break;
        const seen = await c.seen(), id = seen.approvals[0].id;
        await c.page.locator(".thread .card-inline-approval .acts button", { hasText: c.t("ui.next.act.deny") }).first().click();
        await until(c.page, async () => !(await c.seen()).approvals.some(a => a.id === id), 6000);
      }
      await c.idle(); await until(c.page, async () => (await c.seen()).approvals.length === 0, 10000);
    },
    expect: async (_c, seen) => want(seen.approvals.length === 0 && !seen.dock, `something still waits: ${JSON.stringify({ approvals: seen.approvals, dock: seen.dock?.text })}`),
    needs: 0,
  },
  {
    name: "a command on this computer: the card shows the command and offers two kinds of always",
    when: c => c.meta.folder,
    act: async c => {
      await c.api("/api/this-computer/daemon", { state: "running", computerName: "walk-mac" }, { "x-lumenbox-shell": "walk-shell" });
      await c.send(c.w.local); await until(c.page, async () => (await c.seen()).approvals.length > 0, 15000); await c.idle();
      await c.page.locator(".thread .card-inline-approval .split-caret").first().click(); await c.page.waitForTimeout(300); c.localDock = (await c.seen()).approvals[0];
      await c.page.locator(".thread .card-inline-approval .acts button", { hasText: c.t("ui.next.act.deny") }).first().click(); await until(c.page, async () => (await c.seen()).approvals.length === 0, 10000); await c.idle();
    },
    expect: async c => [...want(!!c.localDock && inc(c.localDock.all, "npm test"), `the card does not show the command: ${JSON.stringify(c.localDock?.all)}`),
      ...want(!!c.localDock && inc(c.localDock.all, c.t("ui.local.card.alwaysExact")) && inc(c.localDock.all, c.t("ui.local.card.alwaysPrefix", { words: "npm test" })),
        `the two kinds of always are not offered: ${JSON.stringify(c.localDock?.all)}`)],
    needs: 0,
  },
  {
    // INV-2492: the agent asked for "the file as an attachment" and there was nowhere to give it one.
    name: "a file given from \"+\": a chip until sent, then in the person's bubble, and the agent reads it",
    when: c => c.meta.attach,
    act: async c => {
      await c.page.click("#composer-plus"); await c.page.waitForTimeout(150);
      c.menu = await c.page.locator("#plus-menu").innerText();
      const [chooser] = await Promise.all([c.page.waitForEvent("filechooser"), c.page.locator("#plus-menu button").first().click()]);
      await chooser.setFiles({ name: FILE.name, mimeType: "text/plain", buffer: Buffer.from(FILE.text) });
      // Up once its chip shows its size rather than its progress.
      await until(c.page, async () => /\d+ B/.test(await c.page.locator("#attach-row").innerText()), 10000);
      c.chip = await c.page.locator("#attach-row").innerText();
      await c.send(c.w.attach); await c.idle();
      c.chipsAfter = await c.page.locator("#attach-row .achip").count();
    },
    expect: async (c, seen) => {
      const bubble = seen.bubbles.find(one => one.text === c.w.attach);
      return [...want(inc(c.menu, c.t("ui.attach.upload")), `"+" does not offer "${c.t("ui.attach.upload")}": ${JSON.stringify(c.menu)}`),
        ...want(inc(c.chip, FILE.name), `no chip for the chosen file above the box: ${JSON.stringify(c.chip)}`),
        ...want(c.chipsAfter === 0, "the chip stayed after the message was sent"),
        ...want(!!bubble && bubble.files.some(file => inc(file, FILE.name)), `the person's bubble does not carry the file: ${JSON.stringify(bubble)}`),
        ...want(inc(seen.visible, c.s.fileRead), `the agent did not read the file ("${c.s.fileRead}" is not in the thread)`),
        ...want(!inc(seen.visible, "随这条消息收到的文件"), "the note the agent reads is shown to the person")];
    },
    needs: 0,
    reload: "after the file",
  },
  {
    // INV-2496, INV-2591: the agent asks for the same setting name again in a new generation.
    name: "one card asks for an address and a key: a same-name re-ask is a fresh editable generation, and the key is nowhere on the page",
    when: c => c.meta.ask,
    act: async c => {
      await c.send(c.w.setup); await c.idle();
      await c.openNeed();
      const card = c.page.locator("#need-focus .card-ask");
      await card.waitFor({ timeout: 10000 });
      c.askGeneration = await card.getAttribute("data-held");
      c.askCard = await card.innerText();
      c.scope = await card.locator("select").inputValue();
      const fields = card.locator(".ask-items input");
      await fields.nth(0).fill(SETUP.url); await fields.nth(1).fill(SETUP.key);
      await card.locator("button", { hasText: c.t("ui.next.ask.save") }).click();
      await until(c.page, async () => (await c.page.locator("#need-focus .card-ask").count()) === 0, 10000);
      await c.page.waitForTimeout(600); await c.idle();
      await c.send(c.w.setupAgain); await c.idle(); await c.openNeed();
      const nextCard = c.page.locator("#need-focus .card-ask"); await nextCard.waitFor({ timeout: 10000 });
      c.reaskGeneration = await nextCard.getAttribute("data-held");
      c.reasked = await nextCard.innerText();
      const nextAddress = nextCard.locator('.ask-item[data-ask="AIMDR_BASE_URL"] input'); c.reaskEditable = await nextAddress.isEnabled(); c.reaskBlank = (await nextAddress.inputValue()) === "";
      await nextAddress.fill(SETUP.url);
      await nextCard.locator("button", { hasText: c.t("ui.next.ask.save") }).click();
      await until(c.page, async () => (await c.page.locator("#need-focus .card-ask").count()) === 0, 10000);
      await c.page.waitForTimeout(600); await c.idle();
      c.html = await c.page.content();
      c.vault = await c.get("/api/vault").catch(() => ({}));
    },
    expect: async (c, seen) => [
      ...want(inc(c.askCard, "AIMDR_BASE_URL") && inc(c.askCard, "AIMDR_COPILOT_API_KEY"), `one card does not ask for both: ${JSON.stringify(c.askCard)}`),
      ...want(c.scope === "sandbox", `the card does not preselect the sandbox the agent said it needs it for: ${c.scope}`),
      ...want(inc(c.askCard, c.t("ui.next.ask.means.sandbox")), `the card does not say what the sandbox means: ${JSON.stringify(c.askCard)}`),
      ...want(inc(c.reasked, "AIMDR_BASE_URL") && c.reaskEditable && c.reaskBlank && c.reaskGeneration !== c.askGeneration, "the same-name request was not a blank, editable new generation"),
      ...want(inc(seen.visible, c.s.setupDone), `the sandbox command did not get the key, or its output showed it ("${c.s.setupDone}" not in the thread)`),
      ...want(!c.html.includes(SETUP.key), "the key is somewhere in the page"),
      ...want((c.vault.secrets ?? []).some(one => one.id === "AIMDR_COPILOT_API_KEY" && (one.grants ?? []).some(grant => grant.sandbox === true)), `the vault does not hold the key for its sandbox: ${JSON.stringify(c.vault).slice(0, 200)}`),
    ],
    needs: 0,
    reload: "after the card",
  },
  {
    name: "the new-agent panel, opened beside another sandbox's agent, says it is made in your sandbox",
    when: c => c.meta.lab,
    act: async c => {
      await c.page.locator(".agent", { hasText: c.meta.lab }).first().click(); await c.page.waitForTimeout(800);
      await c.page.click("#agent-new"); await c.page.waitForTimeout(800);
      c.panel = await c.page.evaluate(() => (document.getElementById("member") || document.querySelector(".member") || document.body).innerText.replace(/\s+/g, " "));
      await c.page.keyboard.press("Escape"); await c.open();
    },
    expect: async c => want(inc(c.panel, c.t("ui.next.new.inYours")), `the panel does not say "${c.t("ui.next.new.inYours")}": ${JSON.stringify(c.panel.slice(0, 200))}`),
    needs: 0,
  },
  {
    name: "conversation workspace paths load the current Box in Files",
    act: async c => {
      await until(c.page, async () => c.page.evaluate(() => chat.loadedFor === chat.agentId), 10000, 50);
      const boxId = await c.page.evaluate(() => next.agents[chat.agentId]?.boxId ?? "");
      const listing = await c.get(`/api/files?boxId=${encodeURIComponent(boxId)}`);
      const root = String(listing.root ?? "").replace(/\/+$/, "");
      c.workspaceBox = boxId;
      c.workspacePath = `${root}/examples/demo/report.md`;
      c.accessDeniedPath = `${root}/examples/demo/access-denied-47.txt`;
      const report = "# Synthetic workspace report\n\nFictional acceptance content.";
      await c.api("/api/file", { path: c.workspacePath, base64: Buffer.from(report).toString("base64") });
      await c.api("/api/file", { path: c.accessDeniedPath, base64: Buffer.from("Fictional restricted content.").toString("base64") });
      const commaParent = c.workspacePath.slice(0, c.workspacePath.lastIndexOf("/"));
      c.commaSpacedPaths = [commaParent + "/comma space first.md", commaParent + "/comma space second.md"];
      c.commaTightPaths = [commaParent + "/comma-tight-first.md", commaParent + "/comma-tight-second.md"];
      c.commaFilenamePaths = [commaParent + "/report, draft.md", commaParent + "/a,b.md"];
      c.commaExpectedPaths = [...c.commaSpacedPaths, ...c.commaTightPaths, ...c.commaFilenamePaths];
      c.commaFileNames = c.commaExpectedPaths.map(path => path.slice(commaParent.length + 1));
      for (const [index, path] of c.commaExpectedPaths.entries()) {
        await c.api("/api/file", { path, base64: Buffer.from("Synthetic comma path " + index + ".").toString("base64") });
      }
      const parent = `${root}/examples/demo`;
      const seeded = await c.get(`/api/files?boxId=${encodeURIComponent(boxId)}&dir=${encodeURIComponent(parent)}`);
      c.seededNames = (seeded.entries ?? []).map(entry => entry.name);
      await c.page.evaluate(path => {
        const tick = String.fromCharCode(96);
        chat.entries = chat.entries.concat([{ kind: "text", role: "assistant", text: `Report: ${path} and ${tick}${path}${tick}。` }]);
        render();
      }, c.workspacePath);
      const link = c.page.locator(".workspace-file-path").last();
      await link.waitFor({ state: "visible", timeout: 5000 });
      c.pathLinkTexts = (await c.page.locator(".workspace-file-path").allTextContents()).filter(path => path === c.workspacePath);
      await link.click();
      await until(c.page, async () => c.page.evaluate(({ boxId, path }) =>
        screen2.open && screen2.tab === "files" && screen2.box === boxId && screen2.preview === path && screen2.text !== null, { boxId, path: c.workspacePath }), 15000, 100);
      c.openedWorkspacePath = await c.page.evaluate(() => screen2.preview);
      c.previewHeading = await c.page.locator("#screen-body .report h1").textContent();
      c.previewBox = await c.page.evaluate(() => screen2.box);
      c.fileActions = await c.page.locator("#screen-body .files .acts a.act").evaluateAll(nodes => nodes.map(node => node.getAttribute("href")));
      await c.page.locator("#screen-body .files .acts button.act").click();
      c.rawPreview = await c.page.locator("#screen-body .files pre.raw").textContent();
      await c.page.locator("#screen-body .files .acts button.act").click();
      const tick = String.fromCharCode(96);
      const commaMessage = [
        tick + c.commaSpacedPaths[0] + ", " + c.commaSpacedPaths[1] + tick + "。",
        tick + c.commaTightPaths[0] + "," + c.commaTightPaths[1] + tick + "。",
        tick + c.commaFilenamePaths[0] + tick + " and " + tick + c.commaFilenamePaths[1] + tick + "。",
      ].join("\n");
      await c.page.evaluate(text => {
        chat.entries = chat.entries.concat([{ kind: "text", role: "assistant", text }]);
        render();
      }, commaMessage);
      await until(c.page, async () => {
        const links = await c.page.locator(".workspace-file-path").allTextContents();
        return c.commaExpectedPaths.every(path => links.includes(path));
      }, 5000, 50);
      c.commaPathLinkTexts = (await c.page.locator(".workspace-file-path").allTextContents()).filter(path => c.commaExpectedPaths.includes(path));
      c.commaOpenedPaths = [];
      for (const path of c.commaExpectedPaths) {
        await c.page.locator(".workspace-file-path[aria-label='" + path + "']").click();
        await until(c.page, async () => c.page.evaluate(({ boxId, path }) =>
          screen2.open && screen2.tab === "files" && screen2.box === boxId && screen2.preview === path && screen2.text !== null, { boxId, path }), 15000, 100);
        c.commaOpenedPaths.push(await c.page.evaluate(() => screen2.preview));
      }

      c.missingPath = `${parent}/SKILL.md`;
      await c.page.evaluate(path => window.openSandboxFile(path), c.missingPath);
      await until(c.page, async () => c.page.evaluate(() => screen2.previewError.includes("file not found")), 15000, 100);
      c.missingError = await c.page.locator("#screen-body .files .why").last().textContent();

      await c.page.evaluate(path => window.openSandboxFile(path), c.accessDeniedPath);
      await until(c.page, async () => c.page.evaluate(() => screen2.previewError.includes("permission denied")), 15000, 100);
      c.accessDeniedError = await c.page.locator("#screen-body .files .why").last().textContent();

      const slowPath = `${root}/annual.txt`;
      let beginSlow, releaseSlow;
      const slowStarted = new Promise(resolve => { beginSlow = resolve; });
      const slowPending = new Promise(resolve => { releaseSlow = resolve; });
      const holdSlowPreview = async route => {
        if (new URL(route.request().url()).searchParams.get("path") === slowPath) {
          beginSlow();
          await slowPending;
        }
        await route.continue();
      };
      await c.page.route(/\/api\/file\?/, holdSlowPreview);
      let slowStartTimeout;
      try {
        await c.page.evaluate(path => window.openSandboxFile(path), slowPath);
        await Promise.race([
          slowStarted,
          new Promise((_, reject) => { slowStartTimeout = setTimeout(() => reject(new Error("the slow preview request did not start")), 10000); }),
        ]);
        const slowResponse = c.page.waitForResponse(response => new URL(response.url()).searchParams.get("path") === slowPath);
        await c.page.evaluate(box => {
          const agent = next.agents[chat.agentId];
          agent.boxId = "synthetic-stale-box";
          renderScreen();
          agent.boxId = box;
          renderScreen();
        }, boxId);
        await until(c.page, async () => c.page.evaluate(box => screen2.box === box && !screen2.loading && !screen2.error, boxId), 10000, 100);
        releaseSlow();
        await slowResponse;
        await c.page.waitForTimeout(100);
        c.staleBoxState = await c.page.evaluate(() => ({ box: screen2.box, preview: screen2.preview, text: screen2.text, error: screen2.error }));
      } finally {
        clearTimeout(slowStartTimeout);
        releaseSlow();
        await c.page.unroute(/\/api\/file\?/, holdSlowPreview);
      }
    },
    expect: async c => [
      ...want(c.openedWorkspacePath === c.workspacePath, `the Files navigation contract received ${JSON.stringify(c.openedWorkspacePath)} instead of ${JSON.stringify(c.workspacePath)}`),
      ...want(c.previewBox === c.workspaceBox && c.previewHeading === "Synthetic workspace report", "the current Box did not load its real file preview"),
      ...want(c.seededNames.includes("report.md") && c.seededNames.includes("access-denied-47.txt") && c.commaFileNames.every(name => c.seededNames.includes(name)), "synthetic Files were not present in the current Box"),
      ...want(c.rawPreview === "# Synthetic workspace report\n\nFictional acceptance content.", "the raw view did not preserve the uploaded file"),
      ...want(c.fileActions.length === 2 && c.fileActions[1]?.endsWith("&download=1"), "the full-file download link is missing"),
      ...want(inc(c.missingError, "file not found"), "a nonexistent file did not show a scoped error"),
      ...want(inc(c.accessDeniedError, "permission denied"), "an unreadable file did not show a scoped error"),
      ...want(c.staleBoxState?.box === c.workspaceBox && c.staleBoxState.preview === "" && c.staleBoxState.text === null && c.staleBoxState.error === "", "a stale file response changed the current Box panel"),
      ...want(c.commaPathLinkTexts.length === c.commaExpectedPaths.length && c.commaExpectedPaths.every((path, index) => c.commaPathLinkTexts[index] === path), "the comma-separated paths or comma filenames were not preserved: " + JSON.stringify(c.commaPathLinkTexts)),
      ...want(JSON.stringify(c.commaOpenedPaths) === JSON.stringify(c.commaExpectedPaths), "the comma paths did not open separately in Files: " + JSON.stringify(c.commaOpenedPaths)),
      ...want(c.pathLinkTexts.length === 2 && c.pathLinkTexts.every(path => path === c.workspacePath), `the conversation did not link both prose and inline-code paths: ${JSON.stringify(c.pathLinkTexts)}`),
    ],
    needs: 0,
  },
  {
    name: "a worker pill stays with its spawning reply and the inspector keeps clickable completed file history and a collapsed contract after Stop",
    act: async c => {
      const stageWait = async (label, run) => {
        console.log(`  worker wait: ${label}`);
        try { return await run(); } catch (error) {
          const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
          throw new Error(`${label}: ${detail}`);
        }
      };
      const waitFor = (label, locator, options) => stageWait(label, () => locator.waitFor(options));
      const waitUntil = (label, check, timeout, interval) => stageWait(label, () => until(c.page, check, timeout, interval));
      await c.open();
      await waitUntil("chat loaded", async () => c.page.evaluate(() => chat.loadedFor === chat.agentId), 10000, 50);
      const boxId = await c.page.evaluate(() => next.agents[chat.agentId]?.boxId ?? "");
      const listing = await c.get(`/api/files?boxId=${encodeURIComponent(boxId)}`);
      const root = String(listing.root ?? "").replace(/\/+$/, "");
      c.workerPath = `${root}/examples/demo/worker report with spaces.md`;
      c.workerTitle = c.lang === "zh" ? "文件检查" : "File check";
      await c.api("/api/file", { path: c.workerPath, base64: Buffer.from("# Synthetic workspace report\n\nFictional acceptance content.").toString("base64") });

      await c.send(`${c.w.workerStart} ${c.workerPath}`);
      await c.idle();
      await waitUntil("worker fork running", async () => c.page.evaluate(title =>
        (chat.forks || []).some(fork => fork.title === title && fork.status === "running"), c.workerTitle), 20000, 100);
      c.workerId = await c.page.evaluate(title => (chat.forks || []).find(fork => fork.title === title)?.id ?? "", c.workerTitle);

      const followupContext = c.lang === "zh"
        ? [
          "工作区中的周报和合同都是虚构测试文件。",
          "收据和演示材料也不代表真实记录。",
          "这些背景与并行的文件检查子任务无关。",
          "请让该任务按原计划继续运行。",
        ]
        : [
          "The reports and contracts in the workspace are fictional test files.",
          "The receipts and demo notes are not real records either.",
          "This background is unrelated to the parallel file-check worker.",
          "Let that worker continue its existing plan.",
        ];
      const followup = `${c.w.workerFollowup}\n\n${Array.from({ length: 4 }, () => followupContext).flat().join("\n")}`;
      await c.send(followup, followup);
      await c.idle();
      await waitUntil("follow-up reply visible", async () => c.page.evaluate(followup => {
        const messages = Array.from(document.querySelectorAll(".thread .msg, .thread .msg-me"));
        const user = messages.find(node => node.classList.contains("msg-me") && node.innerText.includes(followup));
        return !!user && messages.slice(messages.indexOf(user) + 1).some(node => !node.classList.contains("msg-me"));
      }, c.w.workerFollowup), 15000, 100);
      c.workerAnchor = await c.page.evaluate(({ forkId, started, followup }) => {
        const thread = document.querySelector(".thread");
        if (!thread) return null;
        const chip = thread.querySelector(`.fork-chip[data-fork-id="${forkId}"]`);
        const strip = chip?.closest(".fork-strip");
        const bubbles = Array.from(thread.querySelectorAll(".msg, .msg-me"));
        const spawn = bubbles.find(node => node.innerText.includes(started));
        const userFollowup = bubbles.find(node => node.classList.contains("msg-me") && node.innerText.includes(followup));
        const followupIndex = bubbles.indexOf(userFollowup);
        const laterReply = followupIndex >= 0 ? bubbles.slice(followupIndex + 1).find(node => !node.classList.contains("msg-me")) : null;
        const follows = (first, second) => !!(first && second && (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING));
        return {
          afterSpawn: !!spawn && !!strip && spawn.nextElementSibling === strip,
          beforeFollowup: follows(strip, userFollowup),
          beforeFollowupReply: follows(strip, laterReply),
        };
      }, { forkId: c.workerId, started: c.s.workerStarted, followup: c.w.workerFollowup });
      await stageWait("expand follow-up context", () => c.page.locator(".msg-me").last().locator(".msg-more").click());

      const chip = c.page.locator(`.fork-chip[data-fork-id="${c.workerId}"]`);
      if (await c.page.locator("#screen").isVisible()) await c.page.locator("#screen-close").click();
      const viewport = c.page.viewportSize();
      await c.page.setViewportSize({ width: 640, height: viewport.height });
      await c.page.locator("#view").evaluate(node => node.scrollTo({ top: 0 }));
      const jump = c.page.locator("#chat-jump");
      const jumpState = await c.page.evaluate(() => {
        const view = document.querySelector("#view");
        return {
          scrollTop: view.scrollTop,
          scrollHeight: view.scrollHeight,
          clientHeight: view.clientHeight,
          gap: view.scrollHeight - view.scrollTop - view.clientHeight,
          barHidden: document.querySelector("#jump-bar").hidden,
          chatView: next.view === "chat",
          loaded: chat.loadedFor === chat.agentId,
          findOpen: !!chat.find,
        };
      });
      console.log(`  worker 640px scroll geometry: ${JSON.stringify(jumpState)}`);
      await waitFor("Latest visible before drawer", jump, { state: "visible", timeout: 5000 });
      c.workerJumpBeforeDrawer = await jump.isVisible();
      await chip.click();
      await waitFor("worker drawer visible after chip click", c.page.locator(".fork-pane"), { state: "visible", timeout: 5000 });
      c.workerJumpCoveredByDrawer = await jump.evaluate(node => {
        const rect = node.getBoundingClientRect();
        const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return !!top && !!top.closest("#screen");
      });
      await c.page.locator("#screen-close").click();
      await waitUntil("drawer screen hidden after close", async () => c.page.locator("#screen").evaluate(node => node.hidden), 5000, 50);
      await waitFor("Latest visible after drawer close", jump, { state: "visible", timeout: 5000 });
      c.workerJumpAfterClose = await jump.isVisible();
      await jump.click();
      await waitUntil("chat scrolled to latest", async () => c.page.locator("#view").evaluate(node =>
        node.scrollHeight - node.scrollTop - node.clientHeight < 80), 5000, 50);
      c.workerJumpWorksAfterClose = await c.page.locator("#view").evaluate(node =>
        node.scrollHeight - node.scrollTop - node.clientHeight < 80);
      await c.page.setViewportSize(viewport);
      await chip.click();
      await waitUntil("worker tool fold available", async () => (await c.page.locator(".fork-pane .fork-stream .fold").count()) > 0, 20000, 100);
      await waitUntil("completed read_file result visible", async () => c.page.evaluate(() =>
        (forkUi.entries || []).some(entry => entry.kind === "tools" && (entry.tools || []).some(tool =>
          tool.name === "read_file" && !tool.isError && typeof tool.result === "string" && tool.result.includes("Fictional acceptance content.")))), 20000, 100);
      c.workerToolHistory = await c.page.evaluate(() => (forkUi.entries || []).some(entry =>
        entry.kind === "tools" && (entry.tools || []).some(tool =>
          tool.name === "read_file" && !tool.isError && typeof tool.result === "string" && tool.result.includes("Fictional acceptance content."))));
      await c.page.locator(".fork-pane .fork-stream .fold > summary").first().click();
      const fileLink = c.page.locator(".fork-pane .fork-stream .workspace-file-path").first();
      await waitFor("completed file path link visible", fileLink, { state: "visible", timeout: 10000 });
      c.workerFileLink = await fileLink.getAttribute("aria-label");
      await fileLink.click();
      await waitUntil("completed file path opens in Files", async () => c.page.evaluate(path =>
        screen2.open && screen2.tab === "files" && screen2.preview === path && screen2.text !== null, c.workerPath), 15000, 100);
      c.workerOpenedPath = await c.page.evaluate(() => screen2.preview);
      c.workerPreviewHeading = await c.page.locator("#screen-body .report h1").textContent();

      await chip.click();
      await waitFor("contract summary visible after drawer reopen", c.page.locator(".fork-pane .fork-contract summary"), { state: "visible", timeout: 5000 });
      const reopenedFold = c.page.locator(".fork-pane .fork-stream .fold").first();
      c.workerFoldAfterRedraw = await reopenedFold.evaluate(node => node.open);
      const contract = c.page.locator(".fork-pane .fork-contract");
      if (await contract.evaluate(node => node.open)) await contract.locator("summary").click();
      await waitUntil("contract collapsed before Stop", async () => !(await contract.evaluate(node => node.open)), 5000, 50);
      let cancelStatus = 0;
      const onResponse = response => {
        if (new URL(response.url()).pathname === "/api/forks/cancel") cancelStatus = response.status();
      };
      c.page.on("response", onResponse);
      await c.page.locator(`.fork-pane [data-fork-stop="${c.workerId}"]`).click();
      await waitUntil("worker cancelled after Stop", async () => c.page.evaluate(id =>
        (chat.forks || []).some(fork => fork.id === id && fork.status === "cancelled"), c.workerId), 10000, 50);
      c.page.off("response", onResponse);
      c.workerCancelStatus = cancelStatus;
      c.workerStatus = await c.page.evaluate(id => (chat.forks || []).find(fork => fork.id === id)?.status ?? "", c.workerId);
      c.workerContractAfterStop = await c.page.locator(".fork-pane .fork-contract").evaluate(node => node.open);
      const stoppedFold = c.page.locator(".fork-pane .fork-stream .fold").first();
      c.workerFoldAfterStop = await stoppedFold.evaluate(node => node.open);
      const stoppedFileLink = c.page.locator(".fork-pane .fork-stream .workspace-file-path").first();
      await waitFor("completed file path link visible after Stop", stoppedFileLink, { state: "visible", timeout: 10000 });
      c.workerFileLinkAfterStop = await stoppedFileLink.getAttribute("aria-label");
      await stoppedFileLink.click();
      await waitUntil("completed file path reopens in Files after Stop", async () => c.page.evaluate(path =>
        screen2.open && screen2.tab === "files" && screen2.preview === path, c.workerPath), 15000, 100);
      c.workerOpenedAfterStop = await c.page.evaluate(() => screen2.preview);
    },
    expect: async c => [
      ...want(c.workerAnchor?.afterSpawn, "the worker pill is not directly below the reply that spawned it"),
      ...want(c.workerAnchor?.beforeFollowup, "the worker pill moved below a later unrelated user message"),
      ...want(c.workerAnchor?.beforeFollowupReply, "the worker pill moved below a later unrelated assistant reply"),
      ...want(c.workerJumpBeforeDrawer === true, "Latest did not appear when the 640px chat was scrolled up"),
      ...want(c.workerJumpCoveredByDrawer === true, "Latest remained above the full-screen worker drawer"),
      ...want(c.workerJumpAfterClose === true && c.workerJumpWorksAfterClose === true, "Latest was not usable after closing the worker drawer"),
      ...want(c.workerToolHistory === true, "the read_file call has no completed result in the worker transcript"),
      ...want(c.workerFileLink === c.workerPath, `the completed read_file path is not a clickable file reference: ${c.workerFileLink}`),
      ...want(c.workerOpenedPath === c.workerPath && c.workerPreviewHeading === "Synthetic workspace report", "the completed tool's file reference did not open the file in Files"),
      ...want(c.workerFoldAfterRedraw === true, "the open tool history collapsed when the inspector redrew"),
      ...want(c.workerCancelStatus === 200 && c.workerStatus === "cancelled", `Stop was not acknowledged in the UI by /api/forks/cancel: ${c.workerCancelStatus}, ${c.workerStatus}`),
      ...want(c.workerContractAfterStop === false, "the collapsed Contract reopened after Stop rerendered the inspector"),
      ...want(c.workerFoldAfterStop === true, "the open tool history collapsed after Stop rerendered the inspector"),
      ...want(c.workerFileLinkAfterStop === c.workerPath && c.workerOpenedAfterStop === c.workerPath, "the file link was incomplete or unusable after Stop rerendered the inspector"),
    ],
    note: () => "Stop acknowledgement/UI state only; process exit is runtime acceptance evidence",
    needs: 0,
  },
];
