/**
 * The release walk, step by step (INV-2388): {name, act, expect, needs, reload}. `act` does what a person would do on the
 * page; `expect` returns the sentences of what it did not see (empty: as it should be); `needs` is how many things wait on
 * the person afterwards, which "Needs you" must say; `reload` reloads the page after the step and checks it all again.
 * Every step is also held to the rules in walk-page.mjs `invariants`. The words are scripts/lib/walk-script.mjs's.
 */
import { needsCount, observeInboxAnswer, readQuestionLanding, until } from "./walk-page.mjs";
import { CARD, DRAWN, FILE, SETUP } from "./walk-script.mjs";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

/** Whether a text says these words, whatever spacing the page put between Latin and Chinese ("Ada 需要你同意"). */
const sq = text => String(text ?? "").replace(/\s+/g, "");
const inc = (text, words) => sq(text).includes(sq(words));
const has = (list, words) => list.some(line => inc(line, words));
const want = (ok, sentence) => (ok ? [] : [sentence]);
const simulatorBold = (page, bubble) => page.locator(`.thread ${bubble} p`).filter({ hasText: "还需要接入" }).evaluate(p => {
  const bold = p.querySelector("strong");
  return bold?.textContent.startsWith("Xcode") && bold.textContent.endsWith("和点击。") && bold.querySelector("code")?.textContent === "simctl"
    && bold.nextSibling?.textContent.startsWith("还需要接入") && !p.textContent.includes("**");
});
const checkApprovalStep = async (c, settled = false) => {
  const fold = c.page.locator(".thread details.fold").filter({ has: c.page.locator(".step-what", { hasText: "OpsOne" }) }).last();
  const text = await fold.count() ? await fold.textContent() : "";
  const original = c.page.locator(".thread details.consent-reply").filter({ hasText: "CreateAgent" });
  return [
    ...want(inc(text, c.t(settled ? "ui.next.consent.granted" : "ui.next.consent.requested")) && !/Do not try to work around/.test(text), "missing approval status or exposed model instructions"),
    ...want(!await fold.locator(".fold-bad, li.bad").count(), "the OpsOne approval is shown as a failed step"),
    ...want(!settled || await original.count() === 1 && !await original.evaluate(el => el.open), "the original wait was not archived"),
  ];
};
const stopPeerTopic = "walk-stop-peer";
/** The ledger refs of what the fixture made to read: the close proposal and the inactivity reminders (the host adds others). */
const ownToRead = c => [c.meta.closing.id, ...(c.meta.nudged ?? []).map(task => task.id)];
/** The order the agent's two streamed lines (A, B) and the person's message (P) stand in on the page; "-" for one not shown. */
const placed = (c, seen) => {
  const flat = sq(seen.visible), at = words => flat.indexOf(sq(words));
  const found = [["A", at(c.s.streamA)], ["B", at(c.s.streamB)], ["P", at(c.w.midway)]];
  return found.some(([, index]) => index < 0) ? found.map(([name, index]) => (index < 0 ? "-" : name)).join(" ") : found.sort((a, b) => a[1] - b[1]).map(([name]) => name).join(" ");
};

/**
 * What the page may ask the host for while a turn ends (INV-2853). An event used to be a hint to read six endpoints at
 * once; now each list is read only by the events that can change it, and work by the id an event names. So here: who is
 * working and what waits on the person at most twice each (once for the turn's last steps, once for its end, when they
 * come more than a moment apart), the work's rows by id at most twice, and never the whole list of work, the sandboxes,
 * the setup state or the personal sandboxes, which nothing in a turn changes. Nor the cards: nothing was put in front of
 * the person, and nothing polls for them — the window is longer than the five seconds the page used to poll at. `reads`
 * is every GET of the window.
 */
const turnEndReads = reads => {
  const count = test => reads.filter(test).length, path = url => url.replace(/[?].*$/, "");
  const never = ["/api/boxes", "/api/setup", "/api/personal-boxes/panel", "/api/cards", "/api/policy", "/api/secrets/requests", "/api/handover"].filter(name => count(url => path(url) === name) > 0);
  const wholeWork = count(url => path(url) === "/api/tasks/list" && !/[?&]ids=/.test(url));
  const often = [["/api/state", count(url => path(url) === "/api/state")], ["/api/attention", count(url => path(url) === "/api/attention")],
    ["/api/tasks/list?ids=", count(url => path(url) === "/api/tasks/list" && /[?&]ids=/.test(url))]].filter(([, times]) => times > 2);
  return [...want(never.length === 0, `a turn's end read what no turn changes: ${never.join(", ")}`),
    ...want(wholeWork === 0, `a turn's end read the whole list of work ${wholeWork} time(s), not the rows its events named`),
    ...want(often.length === 0, `a turn's end read a list more than twice: ${often.map(([name, times]) => `${name} × ${times}`).join(", ")}`)];
};

/** Every drawing in the thread: its source, and whether the browser drew it. */
const drawings = page => page.evaluate(() => [...document.querySelectorAll(".thread .diagram")].map(node => {
  const image = node.querySelector("img");
  return { source: node.querySelector("code")?.textContent ?? "", shown: !!image && image.complete && image.naturalWidth > 0 };
}));

export const STEPS = [
  {
    name: "side chat follows an earlier message, returns to it and reopens after reload",
    sidechatFixture: true,
    act: async c => {
      const page = c.page, main = page.locator("#composer-text"), input = page.locator("#screen-say textarea");
      await c.send("SC-ALPHA"); await c.idle();
      await c.send("SC-BETA"); await c.idle();
      const mainUsage = () => c.get("/api/conversation-usage?agent=" + c.meta.agent + "&conversation=main");
      const totals = async () => (await c.get("/api/usage-report?f.kind=turn&f.kind=brief")).totals;
      const before = await totals(), original = await mainUsage();
      // Both fixture sends can pulse. Begin a fresh composition after their throttle window.
      await page.waitForTimeout(2100);
      await main.focus();
      const pulse = page.waitForResponse(r => r.url().endsWith("/api/composing"), { timeout: 5000 });
      await main.dispatchEvent("compositionstart");
      await main.dispatchEvent("compositionend");
      await main.fill("SC-DRAFT");
      const activity = await pulse;
      if (!activity.ok() || Object.keys(activity.request().postDataJSON()).sort().join() !== "agent,conversation") throw new Error("composer activity must carry only its target");
      const source = page.locator("#view [data-side-point]").filter({ hasText: "SC-ALPHA" }).first();
      // A redraw can replace the hovered message before its actions become clickable.
      // Reacquire hover only before the click. Never repeat the action itself.
      async function branch(message, label) {
        const button = message.getByRole("button", { name: c.t("ui.next.msg.branch") });
        const end = Date.now() + 5000;
        do {
          await message.hover({ timeout: Math.max(1, end - Date.now()) });
          // Check that the same visible button survives the hover reflow.
          const stable = await button.evaluateAll(async nodes => {
            if (nodes.length !== 1) return false;
            const node = nodes[0], start = node.getBoundingClientRect();
            await new Promise(resolve => setTimeout(resolve, 250));
            const end = node.getBoundingClientRect();
            return node.isConnected && start.width > 0 && start.x === end.x && start.y === end.y && end.width === start.width;
          });
          if (!stable) continue;
          await button.click({ timeout: Math.max(1, end - Date.now()) });
          return;
        } while (Date.now() < end);
        throw new Error("Branch action did not appear on " + label);
      }
      await branch(source, "original message");
      for (const [question, answer] of [["SC-ASK", "SC-FIRST"], ["SC-ASK again", "SC-SECOND"]]) {
        // Simulate a second client submitting the identical admission while the first reply is outstanding.
        const duplicate = page.waitForRequest(r => r.url().endsWith("/api/prompt") && r.method() === "POST")
          .then(request => c.api("/api/prompt", request.postDataJSON()));
        await input.fill(question, {timeout:5000}); await input.press("Enter");
        await duplicate;
        await page.locator("#screen-body").getByText(answer,{exact:true}).first().waitFor({timeout:10000});
      }
      const side = new URL(page.url()).searchParams.get("session");
      const params = new URLSearchParams({agent:c.meta.agent,conversation:side});
      await page.locator(".sidechat-usage").filter({hasText:"66.67%"}).waitFor({timeout:5000});
      // Only the two replies (110 + 30) belong on the conversation. The report also bills two interpretations (20 each).
      const used = await c.get("/api/conversation-usage?" + params);
      if (used.calls !== 2 || used.tokens !== 140 || used.cache.of !== 2 || used.cache.unknownInput !== 0 || used.cache.share !== 80/120) throw new Error("side usage: " + JSON.stringify(used));
      const {entries} = await c.get("/api/transcript?sync=1&"+params);
      const replies = entries.filter(row=>row.role==="assistant");
      if (replies.length !== 2) throw new Error("historical replies copied to side trace");
      const callIds = async () => {
        const ids = [];
        for (const row of replies) {
          const {calls} = await c.get("/api/transcript?"+params+"&calls="+row.turnId);
          if (!calls.length || calls.some(call => !call.id || call.turnId !== row.turnId)) throw new Error("trace crossed turns");
          ids.push(...calls.map(call => call.id));
        }
        if (new Set(ids).size !== ids.length) throw new Error("duplicate call in side trace");
        return ids;
      };
      const trace = await callIds();
      const again = {agent:c.meta.agent,conversation:side,text:"SC-ASK",messageId:entries.find(row=>row.role==="user").causedBy[0]};
      // Even a receipt for an earlier admission cannot grant a viewer a write. Recheck before replay.
      const rejected = await c.api("/api/prompt",again,{"x-agentbox-role":"viewer"}).then(()=>"",error=>error.message);
      if (!rejected.includes("403")) throw new Error("viewer could submit to side chat");
      const forged = {...again, conversation:"sidechat-"+"0".repeat(32)+"-badpoint",messageId:"wrong-sidechat-source"};
      const invalid = await c.api("/api/prompt",forged).then(()=>"",error=>error.message);
      if (!invalid.includes("409")) throw new Error("invalid source was not refused");
      await c.api("/api/prompt",again);
      if (await main.inputValue() !== "SC-DRAFT") throw new Error("main draft changed");
      await page.locator("#screen-body [data-locate]").click();
      await source.locator(".sidechat-link").first().waitFor({timeout:5000});
      await main.fill("");
      await page.reload();
      await source.locator(".sidechat-link").first().click({timeout:10000});
      await page.locator("#screen-body").getByText("SC-SECOND",{exact:true}).first().waitFor({timeout:5000});
      await page.locator("#screen-body .beside-back").click();
      if (JSON.stringify(await callIds()) !== JSON.stringify(trace)) throw new Error("trace changed across reopen");
      const after = await totals(), kept = await mainUsage();
      if (after.tokens - before.tokens !== used.tokens + 40 || after.calls - before.calls !== used.calls + 2 || after.hit !== used.cache.share ||
        kept.tokens !== original.tokens || kept.calls !== original.calls) throw new Error("opening, retry or reload changed usage: " + JSON.stringify({before, after, original, kept}));
      // The all-kinds report includes independently metered memory work as well.
      const memory = (await c.get("/api/usage-report?f.kind=memory")).totals;
      const all = (await c.get("/api/usage-report")).totals;
      if (all.calls !== after.calls + memory.calls || all.tokens !== after.tokens + memory.tokens || all.hit !== used.cache.share)
        throw new Error("usage does not reconcile with the independent memory calls");
      const assistant = page.locator("#view .msg[data-side-point]").first();
      await branch(assistant, "answer");
      await input.fill("SC-ASK from answer");
      await input.press("Enter");
      await page.locator("#screen-body").getByText("SC-FIRST",{exact:true}).first().waitFor({timeout:8000});
      const second = new URL(page.url()).searchParams.get("session");
      if (second === side || !second || await page.locator("#screen-body").getByText("SC-SECOND",{exact:true}).count()) throw new Error("assistant branch shared the other thread");
      await page.locator("#screen-body .beside-back").click();
      await branch(source, "original message after return");
      await input.fill("SC-SLOW");
      await input.press("Enter");
      const stop = page.locator("#screen-say").getByRole("button",{name:c.t("ui.next.chat.stop"),exact:true});
      await stop.waitFor({timeout:8000});
      const stopped = page.waitForResponse(r=>r.url().endsWith("/api/stop") && r.request().method()==="POST");
      await stop.click();
      const response = await stopped;
      const target = response.request().postDataJSON().conversation;
      if (!response.ok() || !target || target === side || target === second || target !== new URL(page.url()).searchParams.get("session"))
        throw new Error("stop targeted a different conversation");
      await source.locator(".sidechat-link").nth(1).waitFor({timeout:8000});
      await page.setViewportSize({width:390,height:844});
      await page.locator("#screen-body .beside-back").click({timeout:5000});
      await main.waitFor({timeout:5000});
      await page.setViewportSize({width:1440,height:900});
      await c.send("SC-CONTINUE"); await c.idle();
    },
    expect: async (c, seen) => [...want(inc(seen.visible,"SC-CONTINUE") && !inc(seen.visible,"SC-SECOND"),"main chat was replaced or received a side reply")],
  },
  {
    name: "a member answers their own approval; Team shows only the operational wait to the admin",
    memberFixture: true,
    when: c => c.meta.memberWaits,
    act: async c => {
      const { base, agent, memberPrompt } = c.meta;
      const member = await c.page.context().newPage();
      await member.setExtraHTTPHeaders({ authorization: "Bearer walk", "x-agentbox-user": "web:other" });
      try {
        await c.addOtherPerson();
        const location = `${base}/?ui=next&lang=${c.lang}&agent=${agent}`;
        await member.goto(location);
        await member.locator(".agent .title").getByText("Ada", { exact: true }).first().click();
        await member.locator("#composer-text").fill(memberPrompt);
        await member.locator("#composer-text").press("Enter");
        c.said.push(memberPrompt);
        const approval = member.locator(".thread .card-inline-approval").first();
        await approval.waitFor({ timeout: 15000 });
        c.memberApproval = await approval.getByText("OpsOne", { exact: false }).count() > 0;
        await c.page.goto(location);
        await c.page.locator('[data-nav="settings"]').click();
        await c.page.locator('.settings-nav a[href="/admin#home"]').waitFor();
        await c.page.goto(base+"/admin?lang="+c.lang+"#access");
        const access = c.page.frameLocator("iframe");
        const facts = access.locator("#view section").filter({ has: access.getByRole("heading", { name: c.t("ui.next.waits.operational"), exact: true }) });
        await facts.getByText(c.t("ui.next.waits.approval"), { exact: true }).waitFor({ timeout: 15000 });
        c.memberWaitFactsOnly = !inc(await facts.innerText(), "OpsOne") && await facts.getByRole("button").count() === 0;
        await approval.getByRole("button", { name: c.t("ui.next.act.deny"), exact: true }).click();
        await approval.waitFor({ state: "hidden", timeout: 10000 });
        c.memberSettled = !((await c.get("/api/policy")).operationalWaits ?? []).some(row => row.kind === "approval");
      } finally {
        await member.close();
        await c.restorePersonalRoster();
        await c.open();
      }
    },
    expect: async c => [
      ...want(c.memberApproval, "the owner did not see the private approval details"),
      ...want(c.memberWaitFactsOnly, "the admin's operational facts exposed approval content or a mutation"),
      ...want(c.memberSettled, "the owner could not settle their approval from the page"),
    ],
  },
  {
    name: "a linked sign-in can discard its own failed reply from Needs you only when it can drive",
    replyFixture: true,
    when: c => !!c.meta.unsentReply,
    act: async c => {
      const { linkedSignIn, unsentReply } = c.meta;
      const read = path => c.page.evaluate(async path => {
        const response = await fetch(path);
        if (!response.ok) throw new Error(path + ": " + response.status);
        return response.json();
      }, path);
      const pending = async () => (await read("/api/attention")).mine.some(item => item.reply && inc(item.title, unsentReply.chatKey));
      const sidebarWait = async () => (await read("/api/state")).agents.find(agent => agent.id === c.meta.agent)?.facts?.awaiting?.kind;
      const pin = title => c.page.locator(".thread button.pin").filter({ has: c.page.getByText(title, { exact: true }) });
      const pinCopy = async title => (await pin(title).allTextContents()).join(" | ");
      await c.page.setExtraHTTPHeaders({ "x-agentbox-user": linkedSignIn, "x-agentbox-role": "viewer" });
      await c.open();
      c.viewerAskedToSettle = await pending();
      c.viewerSidebarWait = await sidebarWait();
      c.viewerNeedsBadge = await c.page.locator("#needs, #agents .chip-need").evaluateAll(nodes => nodes.some(node => node.getClientRects().length > 0));
      c.viewerFailurePin = await pinCopy(unsentReply.failedWork);
      c.viewerQuestionPin = await pinCopy(unsentReply.question.title);
      await c.page.locator("#to-read").click();
      const viewerQuestion = c.page.locator("#view .row[data-to-read]").filter({ hasText: "Approve the draft?" }).first();
      await viewerQuestion.waitFor({ state: "visible" });
      c.viewerQuestionControls = await viewerQuestion.locator("button:not(.open), input, textarea").count();
      c.viewerQuestionCopy = await viewerQuestion.innerText();
      await c.addOtherPerson();
      await c.page.setExtraHTTPHeaders({ "x-agentbox-user": "web:other" });
      await c.open();
      c.nonOwnerQuestionPin = await pinCopy(unsentReply.question.title);
      // Somebody else who can open the conversation writes on the request and tries to set it aside (INV-3422).
      const asOther = { "x-agentbox-user": "web:other" }, questionNow = async () => (await c.get("/api/tasks/item?task=" + unsentReply.question.id)).task;
      await c.api("/api/tasks/update", { id: unsentReply.question.id, note: "Looks fine to me." }, asOther).catch(() => undefined);
      await c.api("/api/tasks/update", { id: unsentReply.question.id, snoozeUntil: new Date(Date.now() + 3600_000).toISOString() }, asOther).catch(() => undefined);
      c.questionAfterOther = await questionNow();
      // A request in the conversation they are looking at that waits on somebody else: a pin to read, no card and no answers to press.
      c.theirsPin = await pinCopy(unsentReply.theirs.title);
      c.theirsButtons = await c.page.locator("button").filter({ hasText: /^(Plain|Photo)$/ }).count();
      c.theirsWhere = await c.page.evaluate(id => ({ conversation: chat.conversation, row: taskRows().filter(row => row.id === id).map(row => [row.conversation, row.mayAnswer])[0] }), unsentReply.theirs.id);
      c.otherMayAnswer = (await c.page.evaluate(async id => (await (await fetch("/api/tasks/item?task=" + id)).json()).task.mayAnswer, unsentReply.question.id));
      await c.page.setExtraHTTPHeaders({ "x-agentbox-user": linkedSignIn });
      await c.open();
      c.ownerPinAsks = await pin(unsentReply.question.title).getByText(c.t("ui.next.state.answer"), { exact: true }).isVisible();
      await c.page.locator("#needs").click();
      const ownerQuestion = c.page.locator("#view .row").filter({ hasText: "Approve the draft?" }).first();
      await ownerQuestion.waitFor({ state: "visible" });
      c.ownerAnswerButtons = await ownerQuestion.locator("button", { hasText: /^(Yes|No)$/ }).allTextContents();
      await c.open();
      c.ownerMayAnswer = await c.page.evaluate(async id => (await (await fetch("/api/tasks/list?ids=" + id)).json()).tasks[0], unsentReply.question.id);
      c.ownerFailurePin = await pinCopy(unsentReply.failedWork);
      await c.api("/api/tasks/update", { id: unsentReply.question.id, status: "dropped" });
      await c.open();
      c.driverSidebarWait = await sidebarWait();
      await c.page.locator("#needs").click();
      const row = c.page.locator("#view .row", { hasText: unsentReply.chatKey });
      await row.getByRole("button", { name: c.t("ui.next.reply.discard"), exact: true }).click();
      await row.waitFor({ state: "hidden" });
      await c.page.reload();
      c.replyStillOwed = await pending();
      await c.open();
      c.discardedWorkPin = await pinCopy(unsentReply.failedWork);
    },
    expect: async c => [
      ...want(!c.viewerAskedToSettle, "a read-only owner is asked to settle a reply"),
      ...want(!c.viewerSidebarWait && !c.viewerNeedsBadge, "a read-only owner received an actionable inbox or sidebar badge"),
      ...want(c.viewerQuestionControls === 0, "a question shown for information gives the read-only reader an answer control"),
      ...want(inc(c.viewerQuestionCopy, c.t("ui.next.ignored.work-waits")), "a read-only question does not explain the wait in neutral language"),
      ...want(c.viewerSidebarWait !== "undeliverable" && c.driverSidebarWait === "undeliverable",
        "the sidebar must count the pending reply only for the writable owner"),
      ...[["read-only question", c.viewerQuestionPin], ["non-owner question", c.nonOwnerQuestionPin]].flatMap(([label, text]) =>
        want(inc(text, c.t("ui.next.state.waiting")) && inc(text, c.t("ui.next.line.waiting-for-response")),
          `${label} pin must be readable but not ask the reader for an answer: "${text}"`)),
      ...[c.viewerFailurePin, c.ownerFailurePin].flatMap(text => want(text && !inc(text, c.t("ui.next.state.answer")),
        `a failed reply's task must not ask for an answer: "${text}"`)),
      ...want(c.ownerPinAsks, "the question waiting on the writable owner must ask them for an answer"),
      ...want(c.questionAfterOther.status === "blocked" && c.questionAfterOther.snoozeUntil === undefined && c.questionAfterOther.wait?.answer === undefined && c.questionAfterOther.receipt === undefined,
        `somebody else's line or put-off settled a request that waits on its person: ${JSON.stringify([c.questionAfterOther.status, c.questionAfterOther.snoozeUntil, c.questionAfterOther.wait])}`),
      ...want(String(c.ownerAnswerButtons) === "Yes,No", `after somebody else's line the page still draws the request and its answers for the person asked: ${c.ownerAnswerButtons}`),
      ...want(String(c.theirsWhere?.row) === "main,false" && c.theirsWhere?.conversation === "main" && inc(c.theirsPin, c.t("ui.next.line.waiting-for-response")) && c.theirsButtons === 0,
        `a request in the open conversation that waits on somebody else is a pin to read, with nothing to press: "${c.theirsPin}", ${c.theirsButtons} answer button(s), ${JSON.stringify(c.theirsWhere)}`),
      ...want(c.otherMayAnswer === false, "the page tells somebody else the request is theirs to answer"),
      ...want(c.ownerMayAnswer?.mayAnswer === true && String(c.ownerMayAnswer?.choice?.options) === "Yes,No" && c.ownerMayAnswer?.history?.[0]?.note === "Looks fine to me.",
        `after somebody else's line the person asked is still offered the answers: ${JSON.stringify([c.ownerMayAnswer?.mayAnswer, c.ownerMayAnswer?.choice, c.ownerMayAnswer?.history])}`),
      ...want(!c.replyStillOwed, "the discarded reply still waits after reloading"),
      ...want(inc(c.discardedWorkPin, c.t("ui.next.state.stuck")) && inc(c.discardedWorkPin, c.t("ui.next.line.blocker.failed")),
        `the discarded reply's work should explain the failure rather than wait on somebody: "${c.discardedWorkPin}"`),
    ],
    needs: 0,
  },
  {
    name: "duty review keeps the request readable and asks for one decision at a time (INV-3119)",
    act: async c => {
      const page = c.page, posts = [], size = page.viewportSize();
      const item = { ref: "desk-review", kind: "exception", title: "watch@box_internal — A serious risk needs review.", detail: "Review the routine in Automations.",
        with: "Ada", ignored: { code: "failure-stays" }, decision: true, place: { view: "auto", routine: "watch", boxId: "box_internal" },
        duty: { process: "watch", kind: "risk", version: 2, alertId: "long-alert-id-".repeat(5), runId: "original" } };
      let hidden = false, historyOnly = false;
      const repeat = [1,2].map(i => ({ ...item, agentId: "ada", ref: "input-" + i, dutyView: { hidden: false, snapshot: "visible-" + i },
        duty: { process: "watch", kind: "input", version: 0, at: "2026-12-01T00:00:00Z" } }));
      const expired = [1,2].map(i => ({ kind: "exception", ref: "expired-" + i, title: "Expired", detail: "Not sent",
        agentId: "ada", decision: false, resolution: { kind: "expired", subject: "watch", help: "no_grant" },
        expired: { unsent: true, target: "group", boxId: "one", at: "2026-12-01T00:00:00Z" } }));
      const seen = [];
      const routes = [
        ["**/api/attention*", r => r.fulfill({ json: { mine: historyOnly ? [] : hidden ? [item] : [item, ...repeat], unread: expired.filter(x => !seen.includes(x.ref)),
          history: [{ ...expired[0], ref: "past" }, ...(hidden ? repeat.map((x, i) => ({ ...x, dutyView: { hidden: true, snapshot: "hidden-" + (i+1) } })) : [])] } })],
        ["**/api/outbox/decide", r => {
          const b = r.request().postDataJSON();
          seen.push(b.decision === "acknowledge" ? b.id : "unexpected");
          return r.fulfill({ json: { ok: true } });
        }],
        [/\/api\/exceptions(?:\/.*)?$/, r => {
          if (r.request().method() === "POST") {
            const body = r.request().postDataJSON();
            posts.push(body);
            if (body.action === "archive" || body.action === "restore") hidden = body.action === "archive";
          }
          return r.fulfill({ json: { shifts: { "desk-review": [{ id: "lee", name: "Lee" }] } } });
        }],
        ["**/api/schedules/runs?*", r => r.fulfill({ json: { runs: [{ run: "later", said: "Other run" }] } })],
      ];
      for (const [pattern, serve] of routes) await page.route(pattern, serve);
      try {
        await c.open();
        await page.locator("#needs").click();
        const groups = page.locator("#view details.inbox-cluster");
        await groups.first().waitFor({ timeout: 5000 });
        c.dutyReview = want(await groups.count() === 2 && await groups.locator("summary:visible").count() === 2, "recurring requests not folded");
        const history = page.locator("#view details.inbox-history");
        c.dutyReview.push(...want(inc(await page.locator("#needs").innerText(), c.t("ui.next.side.needs", { n: 1 + repeat.length })) &&
          !await history.locator(".row").isVisible(), "the count must include each pending decision and exclude history and receipts"));
        await history.locator("summary").click();
        c.dutyReview.push(...want(await history.locator(".row").isVisible(), "past receipt not reachable"));
        const receipts = page.locator("#view details.inbox-cluster[data-to-read]");
        await receipts.locator("summary").click();
        await receipts.locator(":scope > button").click();
        await receipts.waitFor({ state: "detached", timeout: 5000 });
        c.dutyReview.push(...want(seen.join(",") === "expired-1,expired-2" && !posts.length, "group action touched a decision or missed a receipt"));
        const row = page.locator("#view .row[data-duty=risk]"), handle = row.locator(":scope > .acts button");
        await handle.click();
        await row.locator(".duty-ways").waitFor({ timeout: 4000 });
        for (const width of [size.width, 420]) {
          await page.setViewportSize({ width, height: size.height });
          const readable = await row.evaluate(node => {
            const rect = s => node.querySelector(s).getBoundingClientRect();
            return rect(".body").width > node.clientWidth / 2 && rect(".under").top >= rect(".open").bottom &&
              rect(".open").right <= rect(":scope > .acts").left + 1 || (rect(".body").width > node.clientWidth / 2 &&
              rect(":scope > .acts").top >= rect(".open").bottom && rect(".under").top >= rect(":scope > .acts").bottom);
          });
          c.dutyReview.push(...want(readable && await row.evaluate(n => n.scrollWidth <= n.clientWidth + 1), "duty controls overlap or overflow at " + width));
        }
        const initial = await row.innerText();
        c.dutyReview.push(...want(inc(initial, c.t("ui.next.duty.missing")) && !/box_internal|Other run|Review the routine/.test(initial)
          && !await row.locator("textarea").count(), "review must give a next step without a blank form or a different run"));
        await row.locator(".act-primary").click();
        c.dutyReview.push(...want(await row.locator("textarea").inputValue() === c.t("ui.next.duty.riskQuestion"), "question needs an editable preview"));
        await row.locator("textarea").fill("private question");
        await row.getByText(c.t("ui.next.duty.back"), { exact: true }).click();
        await row.locator('[data-duty-way="decline"]').click();
        c.dutyReview.push(...want(!await row.locator("textarea").inputValue(), "draft reused for another decision"));
        await handle.click();
        c.dutyReview.push(...want(!await row.locator(".under *").count() && posts.length === 0, "review or collapse took action"));
        await handle.click();
        await row.locator(".act-primary").click();
        const replied = page.waitForResponse(r => r.url().endsWith("/api/exceptions/duty"));
        await row.getByRole("button", { name: c.t("ui.next.duty.ask"), exact: true }).click();
        await replied;
        c.dutyReview.push(...want(posts.length === 1 && posts[0].id === item.ref && posts[0].version === 2 &&
          posts[0].text === "private question" && posts[0].action === "ask", "submission did not use the reviewed version and question"));
        const archive = page.locator("#view .duty-archive"), restore = history.locator(".duty-restore");
        page.once("dialog", dialog => dialog.dismiss());
        await archive.click();
        c.dutyReview.push(...want(posts.length === 1, "cancelled archive changed a request"));
        for (const [button, action, prefix, nextButton] of [[archive, "archive", "visible-", restore], [restore, "restore", "hidden-", archive]]) {
          page.once("dialog", dialog => dialog.accept());
          await button.click();
          await nextButton.waitFor({ state: "attached", timeout: 5000 });
          const pendingCount = hidden ? 1 : 1 + repeat.length;
          c.dutyReview.push(...want(inc(await page.locator("#needs").innerText(), c.t("ui.next.side.needs", { n: pendingCount })),
            "sidebar count did not follow " + action));
          const change = posts.at(-1);
          c.dutyReview.push(...want(change.action === action && change.items.length === 2 &&
            change.items.every((x,i) => x.id === "input-" + (i+1) && x.snapshot === prefix + (i+1)), "archive lost its reviewed scope or snapshot"));
          if (action === "archive" && !await restore.isVisible()) await history.locator(":scope > summary").click();
        }
        await page.setViewportSize(size);
        historyOnly = true;
        const changes = posts.length;
        await c.open();
        await page.locator('[data-nav="work"]').click();
        c.dutyReview.push(...want(!await page.locator("#needs-meta button").count() && !await page.locator("#inbox-link").isVisible(),
          "history alone left a reminder in the sidebar"));
        await page.locator("#work-notices").click({ timeout: 5000 });
        await history.locator(".row").waitFor({ timeout: 5000 });
        await history.locator(":scope > summary").click();
        c.dutyReview.push(...want(!await history.locator(".row").isVisible() && posts.length === changes && seen.length === 2,
          "opening or closing past notices changed a request or receipt"));
      } finally {
        for (const [pattern, serve] of routes) await page.unroute(pattern, serve);
        await page.setViewportSize(size);
        await c.open();
      }
    },
    expect: async c => c.dutyReview, needs: 0,
  },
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
    expect: async (c, seen) => {
      const order = await c.page.locator(".thread").evaluate((thread, title) => {
        const question = [...thread.querySelectorAll(".msg-me")].find(node => node.textContent.includes(title));
        const pin = [...thread.querySelectorAll("button.pin")].find(node => node.textContent.includes(title));
        const live = thread.querySelector(".livebar");
        return [question, pin, live].map(node => node?.getBoundingClientRect().top ?? null);
      }, c.w.report);
      return [
        ...want(seen.live.some(line => /python/.test(line)), `the working line does not name the step (python): ${JSON.stringify(seen.live)}`),
        ...want(order.every(y => y !== null) && order[0] < order[1] && order[1] < order[2], "request, task and progress out of order: " + JSON.stringify(order)),
      ];
    },
    needs: 0,
    reload: "mid-turn",
  },
  {
    name: "the turn ends with the agent's answer",
    act: async c => { c.turnEndFrom = c.asked().length; await c.idle(); await c.page.waitForTimeout(5500); c.turnEndReads = c.asked(c.turnEndFrom); },
    expect: async (c, seen) => [...want(inc(seen.visible, c.s.reportDone), `no "${c.s.reportDone}" in the thread`), ...turnEndReads(c.turnEndReads)],
    note: c => `${c.turnEndReads.length} reads as it ended`,
    needs: 0,
  },
  {
    name: "selected messages export the reviewed image only while still authorized",
    act: async c => {
      const page = c.page, panel = page.locator("dialog.message-image");
      const press = key => panel.getByRole("button", { name: c.t("ui.next.image." + key), exact: true }).click({ timeout: 5000 });
      const open = async () => { await page.click("#thread-more"); await page.click("#thread-image"); };
      const choose = async () => {
        await panel.locator("input").first().check({ timeout: 5000 });
        await panel.locator("input").last().check();
        await panel.locator(".image-main").click();
        const area = panel.locator("textarea").last();
        await area.selectText();
        await panel.locator(".image-editor").last().getByText(c.t("ui.next.image.mask"), { exact: true }).click();
        if (await area.inputValue() !== "•••") throw new Error("the selected text was not masked");
        await press("preview");
      };
      let downloads = 0;
      const count = () => { downloads++; };
      page.on("download", count);
      for (const [status, key] of [[401, "next.image.signedOut"], [404, "next.image.changed"], [503, "next.image.unavailable"]]) {
        // A second 401 after the global sign-in reload stays on the page.
        if (status === 401) await page.evaluate(() => sessionStorage.setItem("lumenbox.signInReload", String(Date.now())));
        await page.route("**/api/transcript?image=1&*", route => route.fulfill({ status, json: {} }), { times: 1 });
        await open();
        await panel.getByText(c.t("ui." + key)).waitFor({ timeout: 5000 });
        if (status === 401) await panel.locator('a[href="/login"]').waitFor({ timeout: 5000 });
        if (status === 401) await page.evaluate(() => sessionStorage.removeItem("lumenbox.signInReload"));
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
      }
      await open(); await choose(); await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      await open(); await choose();
      const deny = "**/api/transcript?image=1&*message=*";
      await page.route(deny, route => route.fulfill({ status: 403, json: {} }), { times: 1 });
      await press("save");
      await panel.getByText(c.t("ui.next.image.denied")).waitFor({ timeout: 5000 });
      await panel.getByText(c.t("ui.next.image.reapply")).waitFor({ timeout: 5000 });
      await panel.getByText(c.t("ui.next.system.retry"), { exact: true }).click();
      await choose();
      const wrapped = await page.evaluate(() => {
        const lines = [], prototype = CanvasRenderingContext2D.prototype, draw = prototype.fillText;
        const words = ["research", "interaction", "recovery", "export"];
        const text = words.map(word => "A".repeat(33) + " " + word).join("\n") + "\n" + "X".repeat(200);
        try {
          prototype.fillText = function (value, ...args) { if (args.length === 3) lines.push(value); draw.call(this, value, ...args); };
          messageCanvas([{ kind: "agent", label: "Agent", text }]);
        } finally { prototype.fillText = draw; }
        return words.every(word => lines.some(line => line.includes(word))) &&
          lines.join("") === text.replaceAll("\n", "") && lines.filter(line => line.includes("X")).length > 1;
      });
      if (!wrapped) throw new Error("ordinary words split or long text failed to wrap intact");
      const height = await page.evaluate(() => messageCanvas([{ kind: "agent", label: "Agent", text: "季度报告 Q4 👩‍💻\n".repeat(100) }]).height);
      if (height < 5800) throw new Error("the long bilingual message was clipped");
      const expected = await panel.locator("canvas").evaluate(node => node.toDataURL().split(",")[1]);
      const saved = page.waitForEvent("download", { timeout: 5000 });
      await press("save");
      const png = await saved;
      c.imageMatches = downloads === 1 && !!expected && readFileSync(await png.path()).toString("base64") === expected;
      page.off("download", count);
    },
    expect: async c => want(c.imageMatches, "the download differed from the preview or cancel/refusal downloaded a file"),
    needs: 0,
  },
  {
    // INV-3568. The request's state is served to the page as the host would answer it for a member's turn given up with
    // nobody told; what the host answers is covered where it is built (web/work-attention.test.ts). Here: the default page draws it.
    name: "an interrupted request with a reason on record: the thread says so in the page's words and shows the recorded reason",
    act: async c => {
      const pattern = "**/api/progress?*", said = "Bo did not finish what it was asked: it was not picked up again after a restart. Whoever asked could not be told (the note could not be kept).";
      const serve = route => route.fulfill({ json: { attention: { status: "waiting", wait: "interrupted", reason: said, said } } });
      const line = c.page.locator(".thread [data-interrupted]");
      c.interrupted = { said, own: "", detail: "", after: -1 };
      await c.page.route(pattern, serve);
      try {
        await c.page.evaluate(() => loadThread());
        await until(c.page, async () => (await line.count()) > 0, 8000);
        c.interrupted.own = await line.locator(".what-said").innerText().catch(() => "");
        c.interrupted.detail = await line.locator("pre").innerText().catch(() => "");
      } finally { await c.page.unroute(pattern, serve); await c.page.evaluate(() => loadThread()); }
      await until(c.page, async () => (await line.count()) === 0, 8000);
      c.interrupted.after = await line.count();
    },
    expect: async c => [
      ...want(inc(c.interrupted.own, c.t("ui.work.interrupted")), `the thread does not say "${c.t("ui.work.interrupted")}": "${c.interrupted.own}"`),
      ...want(inc(c.interrupted.detail, c.interrupted.said), `the recorded reason is not shown under it: "${c.interrupted.detail}"`),
      ...want(c.interrupted.after === 0, "the line stayed after the request was no longer interrupted"),
    ],
    needs: 0,
  },
  {
    name: "a historical unopened turn explains what to check without claiming the previous reply failed",
    act: async c => {
      const pattern = "**/api/progress?*", said = "the turn returned before it opened";
      const serve = route => route.fulfill({ json: { attention: { status: "waiting", wait: "interrupted", reason: said, said } } });
      await c.page.route(pattern, serve);
      try {
        await c.page.evaluate(() => loadThread());
        const line = c.page.locator(".thread [data-interrupted]");
        await line.waitFor({ state: "visible", timeout: 8000 });
        c.unopened = await line.innerText();
      } finally { await c.page.unroute(pattern, serve); await c.page.evaluate(() => loadThread()); }
    },
    expect: async c => want(c.unopened === c.t("ui.work.noStart"), "an unopened attempt leaked its internal reason or claimed interruption"),
    needs: 0,
  },
  {
    // INV-3603. A request left waiting on a fork's report that nothing is coming to read: the host's answer for it is built
    // and covered in web/work-attention.ts and the restart scenario; what each button does, in web/next-interrupted-ui.test.ts.
    // Here: the default page draws the line, the report it names and both things there are to do.
    name: "a request waiting on a fork's report nobody is coming to read: the thread says so, names the report, and offers to continue or to open the work and stop it",
    act: async c => {
      const pattern = "**/api/progress?*", said = "A fork's report (pw-walk-1) for this request is on record and has not been read. Say something here to have it read and go on, or stop the request.";
      const serve = route => route.fulfill({ json: { attention: { status: "waiting", wait: "interrupted", said, unread: ["pw-walk-1"], taskId: "t-walk-unread" } } });
      const line = c.page.locator(".thread [data-interrupted]");
      c.unreadReport = { said, own: "", detail: "", go: "", stop: "", after: -1 };
      await c.page.route(pattern, serve);
      try {
        await c.page.evaluate(() => loadThread());
        await until(c.page, async () => (await line.count()) > 0, 8000);
        c.unreadReport.own = await line.locator(".what-said").innerText().catch(() => "");
        c.unreadReport.detail = await line.locator("pre").innerText().catch(() => "");
        c.unreadReport.go = await line.locator("[data-unread-continue]").innerText().catch(() => "");
        c.unreadReport.stop = await line.locator("[data-unread-stop]").innerText().catch(() => "");
      } finally { await c.page.unroute(pattern, serve); await c.page.evaluate(() => loadThread()); }
      await until(c.page, async () => (await line.count()) === 0, 8000);
      c.unreadReport.after = await line.count();
    },
    expect: async c => [
      ...want(inc(c.unreadReport.own, c.t("ui.work.unreadReport")), `the thread does not say "${c.t("ui.work.unreadReport")}": "${c.unreadReport.own}"`),
      ...want(inc(c.unreadReport.detail, "pw-walk-1"), `the report is not named under it: "${c.unreadReport.detail}"`),
      ...want(c.unreadReport.go === c.t("ui.work.unreadReport.continue"), `no "${c.t("ui.work.unreadReport.continue")}" button: "${c.unreadReport.go}"`),
      ...want(c.unreadReport.stop === c.t("ui.work.unreadReport.stop"), `no "${c.t("ui.work.unreadReport.stop")}" button: "${c.unreadReport.stop}"`),
      ...want(c.unreadReport.after === 0, "the line stayed after the report was no longer unread"),
    ],
    needs: 0,
  },
  {
    name: "a reply's call details open the whole conversation's context, and a request in it opens its own card",
    act: async c => {
      const time = c.page.locator(".msg-time:has(> .call-records)").last();
      await time.evaluate(node => { node.open = true; });
      await time.locator("> button").click();
      const entry = time.locator("> .call-records > button").first();
      await entry.click();
      await c.page.waitForSelector(".ctx-col", { timeout: 10000 });
      const cols = c.page.locator(".ctx-col"), before = await c.page.evaluate(() => document.querySelector(".ctx").textContent);
      await cols.last().click();
      await c.page.waitForSelector(".ctx-open .call-card", { timeout: 10000 });
      const headline = await c.page.locator(".ctx-open .call-context > summary").first().textContent({ timeout: 5000 });
      c.context = { headline, before, notable: await c.page.locator(".ctx-notable").count(), count: await cols.count(), pressed: await c.page.locator('.ctx-col[aria-pressed="true"]').count() };
      await c.page.locator(".ctx-open > button").click();
      c.context.back = await c.page.evaluate(() => document.activeElement?.classList.contains("ctx-col") === true);
      await entry.click(); await time.locator("> button").click(); await time.evaluate(node => { node.open = false; });
    },
    expect: async c => [
      ...want(/^(上下文|Context) · /.test(c.context.headline), "missing per-call context figures or event"),
      ...want(c.context.count > 0, "no request is drawn"),
      ...want(!/undefined|NaN/.test(c.context.before), `a missing figure is shown raw: ${c.context.before}`),
      ...want(c.context.notable === 0, `an ordinary conversation is said to be worth a look: ${c.context.before}`),
      ...want(c.context.pressed === 1, "the opened request is not marked"),
      ...want(c.context.back, "closing the card does not go back to its column"),
    ],
    note: c => `${c.context.count} requests`,
    needs: 0,
  },
  {
    // INV-3592: the work a turn belongs to on one real time axis, read off the same records as the usage page's tree.
    name: "a reply's call details open its work on a time axis: a stretch can be chosen and cleared, a call opens, and the choice is still there when the details are opened again",
    act: async c => {
      const time = c.page.locator(".msg-time:has(> .call-records)").last(), rows = c.page.locator(".wtl-row:not(.axis)"), act = word => c.page.locator(".wtl-bar button", { hasText: word });
      await time.evaluate(node => { node.open = true; });
      await time.locator("> button").click();
      await time.locator("> .call-records > button[data-timeline]").click();
      await c.page.waitForSelector(".wtl-span", { timeout: 10000 });
      const all = await rows.count(), text = await c.page.locator(".wtl").innerText(), spans = await c.page.locator('.wtl-span[data-kind="model"]').count();
      // A stretch across most of the axis: whatever was active in it stays.
      const track = c.page.locator(".wtl-row:not(.axis) .wtl-track").first();
      await track.scrollIntoViewIfNeeded();
      // INV-3699: the sticky name and the scroll viewport can cover part of the track.
      // Wait for both endpoints to stay under the pointer across layout and hover.
      let drag;
      const visibleTrack = () => track.evaluate(node => {
        const rect = node.getBoundingClientRect(), y = Math.floor(rect.top + rect.height / 2);
        const hit = x => node.contains(document.elementFromPoint(x, y));
        let left = Math.ceil(Math.max(0, rect.left)), right = Math.floor(Math.min(innerWidth, rect.right)) - 1;
        while (left < right && !hit(left)) left += 4;
        while (right > left && !hit(right)) right -= 4;
        if (right - left < 32) return null;
        const start = Math.round(left + (right - left) * 0.55), end = Math.round(left + (right - left) * 0.95);
        return hit(start) && hit(end) ? { start, end, y } : null;
      });
      const ready = await until(c.page, async () => {
        const box = await visibleTrack();
        if (!box) { await track.scrollIntoViewIfNeeded(); return false; }
        await c.page.mouse.move(box.start, box.y);
        const held = await visibleTrack();
        if (!held || held.start !== box.start || held.end !== box.end || held.y !== box.y) return false;
        drag = box;
        return true;
      }, 5000);
      if (!ready) throw new Error("The timeline has no stable visible stretch to drag");
      await c.page.mouse.down();
      try { await c.page.mouse.move(drag.end, drag.y, { steps: 8 }); }
      finally { await c.page.mouse.up(); }
      await until(c.page, async () => act(c.t("ui.next.wtl.clear")).isVisible(), 5000);
      const chosen = await rows.count(), said = await c.page.locator(".wtl-bar .why").innerText();
      // Closed and opened again, the turn's details still hold the stretch.
      await time.locator("> button").click(); await time.locator("> button").click();
      await c.page.waitForSelector(".wtl-span", { timeout: 10000 });
      const kept = await act(c.t("ui.next.wtl.clear")).isVisible();
      if (!kept) { c.axis = { all, text, spans, chosen, said, kept }; return; }
      await act(c.t("ui.next.wtl.clear")).click();
      const cleared = await rows.count();
      // On a long axis two short calls share a pixel and the later one lies on top: press one that can be reached as drawn.
      const models = c.page.locator('.wtl-span[data-kind="model"]');
      await models.first().scrollIntoViewIfNeeded();
      const free = await models.evaluateAll(all => all.findIndex(one => { const box = one.getBoundingClientRect(); return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === one; }));
      if (free < 0) { c.axis = { all, text, spans, chosen, said, kept, cleared, pressed: 0, shut: 0 }; return; }
      await models.nth(free).click();
      await c.page.waitForSelector(".wtl-open .call-card", { timeout: 10000 });
      const pressed = await c.page.locator('.wtl-span[aria-pressed="true"]').count();
      await c.page.locator(".wtl-open > button").click();
      c.axis = { all, text, spans, chosen, said, kept, cleared, pressed, shut: await c.page.locator(".wtl-open .call-card").count() };
      await time.locator("> .call-records > button[data-timeline]").click();
      await time.locator("> button").click(); await time.evaluate(node => { node.open = false; });
    },
    expect: async c => [
      ...want(c.axis.all > 0 && c.axis.spans > 0, `no execution or no model call is drawn: ${JSON.stringify(c.axis)}`),
      ...want(!/undefined|NaN/.test(c.axis.text), `a missing figure is shown raw: ${c.axis.text}`),
      ...want(inc(c.axis.text, c.t("ui.next.wtl.elapsed")) && inc(c.axis.text, c.t("ui.next.wtl.longest")), `the facts above the axis are missing: ${c.axis.text}`),
      ...want(c.axis.chosen <= c.axis.all && /\d/.test(c.axis.said), `choosing a stretch showed ${c.axis.chosen} of ${c.axis.all}: "${c.axis.said}"`),
      ...want(c.axis.kept === true, "no stretch was chosen, or it was gone when the details were opened again"),
      ...want(c.axis.cleared === c.axis.all, `clearing showed ${c.axis.cleared} of ${c.axis.all}`),
      ...want(c.axis.pressed >= 1 && c.axis.shut === 0, "a call did not open from its span, or did not close"),
    ],
    note: c => `${c.axis.all} executions, ${c.axis.spans} model calls`,
    needs: 0,
  },
  {
    // The turns above were real ones: what they used is the record this page reads (INV-3563).
    name: "the usage page: every cut adds up to the total, and a piece of work opens to how it ran and to its calls, and back",
    act: async c => {
      const { page } = c, number = text => Number(text.replace(/[^\d]/g, "")), aside = page.locator(".usage-detail");
      await page.evaluate(() => { spend.data = null; navigateView("system"); });
      await page.getByRole("button", { name: c.t("ui.usage.open"), exact: true }).click();
      await page.waitForSelector(".usage-tiles", { timeout: 10000 });
      const total = number(await page.locator(".usage-tile b").first().getAttribute("title"));
      const cuts = {};
      for (const by of ["origin", "agent", "role", "kind", "model"]) {
        await page.locator("#usage-group").selectOption(by);
        await until(page, () => page.evaluate(want => spend.data?.group === want, by));
        cuts[by] = await page.evaluate(() => [spend.data.groups.reduce((all, one) => all + one.tokens, 0), spend.data.totals.tokens, document.querySelectorAll(".usage-main table")[0].rows.length - 1 === spend.data.groups.length]);
      }
      const row = page.locator(".usage-main section").last().locator("tbody tr").filter({ has: page.locator("button.usage-name") }).first();
      await row.locator("button.usage-name").click();
      if (await until(page, () => aside.locator("tbody button.usage-name").count(), 3000)) await aside.locator("tbody button.usage-name").first().click(); // a routine opens on its runs first
      await aside.locator(".usage-tree").waitFor({ timeout: 10000 });
      const facts = async () => number(await aside.locator(".usage-facts dd").first().innerText());
      const ran = await page.evaluate(() => { const got = spend.path[spend.path.length - 1].got; return { total: got.totals.tokens, tops: got.nodes.filter(one => !one.parent).reduce((all, one) => all + one.within.tokens, 0) }; });
      const treeTotal = await facts();
      await aside.locator(".usage-tree button.usage-name").first().click();
      await aside.locator("table").waitFor({ timeout: 10000 });
      const own = await facts(), listed = await page.evaluate(() => spend.path[spend.path.length - 1].got.calls.reduce((all, one) => all + one.tokens, 0));
      await page.evaluate(() => render()); // an event redraws the view: what is open stays open
      const kept = await aside.locator("table").count();
      await aside.getByRole("button", { name: c.t("ui.usage.toTree"), exact: true }).click();
      await aside.locator(".usage-tree").waitFor({ timeout: 10000 });
      const words = await page.locator(".usage-page").innerText();
      // The right to read it is taken away while its row is still drawn. Pressing that row is refused, and then its name
      // stands nowhere: not beside, not in the ranking behind it, not in a filter.
      await page.locator("#usage-close").click();
      const name = await row.locator("button.usage-name").innerText(), taken = await page.evaluate(() => {
        spend.filters.agent = spend.data.options.agent[0].value;
        return spend.data.ranking.find(one => usageLevelOf(one)).value;
      });
      await page.route("**/api/usage-report?*", async route => {
        const reply = await route.fetch(), body = await reply.json(), asked = new URL(route.request().url()).searchParams;
        await route.fulfill({ response: reply, json: asked.has("root") || asked.has("work") ? { gone: true, nodes: [], calls: [], runs: [] }
          : { ...body, ranking: body.ranking.filter(one => one.value !== taken), goneFilters: asked.has("f.agent") ? ["agent"] : [] } });
      });
      await row.locator("button.usage-name").click();
      await until(page, () => page.evaluate(() => spend.path[0]?.kind === "gone" && spend.data && !Object.keys(spend.filters).length));
      const revoked = { page: await page.locator(".usage-page").innerText(), name, said: c.t("ui.usage.gone"), filters: await page.evaluate(() => Object.keys(spend.filters)) };
      await page.unroute("**/api/usage-report?*");
      await page.locator("#usage-close").click();
      c.usage = { revoked, total, cuts, ran, treeTotal, own, listed, kept, closed: await aside.count(), words };
      await page.evaluate(() => { enterChat(); render(); });
    },
    expect: async c => [
      ...want(c.usage.total > 0, "the page shows no usage after real turns"),
      ...Object.entries(c.usage.cuts).flatMap(([by, [sum, all, drawn]]) => want(sum === all && drawn, `by ${by}: the rows add up to ${sum}, the total is ${all}, all drawn: ${drawn}`)),
      ...want(c.usage.ran.total === c.usage.treeTotal && c.usage.ran.tops === c.usage.ran.total, `the tree: ${JSON.stringify(c.usage.ran)}, shown ${c.usage.treeTotal}`),
      ...want(c.usage.own === c.usage.listed, `the calls add up to ${c.usage.listed}, the execution says ${c.usage.own}`),
      ...want(c.usage.kept === 1 && c.usage.closed === 0, "a redraw closed the open calls, or closing left them open"),
      ...want(c.usage.revoked.page.includes(c.usage.revoked.said) && !c.usage.revoked.page.includes(c.usage.revoked.name) && c.usage.revoked.filters.length === 0, `after the right was taken away: ${JSON.stringify(c.usage.revoked)}`),
      ...want(!/undefined|NaN|ui\.usage\./.test(c.usage.words), "a missing figure or word is shown raw"),
    ],
    note: c => `${c.usage.total} tokens`,
    needs: 0,
  },
  {
    // The turns above are the record it adds up (docs/136).
    name: "the health page: every turn is in the total once, in the chart and in its table, and nothing unknown reads as a figure",
    act: async c => {
      const { page } = c;
      await page.evaluate(() => navigateView("system"));
      await page.getByRole("button", { name: c.t("ui.health.open"), exact: true }).click();
      await page.waitForSelector(".health-page .usage-tiles", { timeout: 10000 });
      const seen = await page.evaluate(() => {
        const { turns, trend, calls } = next.health.data, sum = key => trend.points.reduce((all, one) => all + one[key], 0);
        return { total: turns.total - turns.running, parts: ["finished", "stopped", "failed", "unknown"].reduce((all, one) => all + sum(one), 0), calls: calls.calls,
          columns: document.querySelectorAll("#health-ends .usage-col").length, points: trend.points.length, line: document.querySelectorAll("#health-turn .typical, #health-turn .health-dot").length };
      });
      await page.locator("#health-ends").focus();
      seen.tip = await page.locator("#health-ends .usage-tip").count();
      await page.locator("#health-flip").click();
      seen.rows = await page.locator(".health-page table").first().locator("tbody tr").count();
      seen.words = await page.locator(".health-page").innerText();
      await page.locator("#health-flip").click();
      c.health = seen;
      await page.evaluate(() => { enterChat(); render(); });
    },
    expect: async c => [
      ...want(c.health.total > 0 && c.health.calls > 0, `nothing on record after real turns: ${JSON.stringify(c.health)}`),
      ...want(c.health.total <= c.health.parts, `the periods add up to ${c.health.parts}, the total is ${c.health.total}`),
      ...want(c.health.columns === c.health.points && c.health.rows === c.health.points, `${c.health.points} periods, ${c.health.columns} columns, ${c.health.rows} rows`),
      ...want(c.health.line > 0 && c.health.tip === 1, "no time is drawn, or a period cannot be read by keyboard"),
      ...want(!/undefined|NaN|ui\.(health|usage)\./.test(c.health.words), "a missing figure or word is shown raw"),
    ],
    note: c => `${c.health.total} turns`,
    needs: 0,
  },
  {
    name: "expired routine approval is an unread receipt and marking it read cannot send it",
    when: c => !!c.meta.expiredRoutine,
    act: async c => {
      await c.page.locator("#to-read").click({ timeout: 8000 });
      const row = c.page.locator("#view .row[data-to-read]", { hasText: "dingtalk:walk-brief" });
      c.missedText = await row.innerText({ timeout: 8000 });
      c.missedActions = await row.locator(".acts button").count();
      const done = c.page.waitForResponse(response => response.url().endsWith("/api/outbox/decide"));
      await row.getByText(c.t("ui.next.resolve.read"), { exact: true }).click({ timeout: 5000 });
      c.missedRead = (await done).ok();
      const failed = c.page.locator("#view .row[data-to-read]", { hasText: "feishu:walk-unconfirmed" });
      c.unconfirmed = await failed.innerText({ timeout: 8000 });
      await failed.getByText(c.t("ui.next.resolve.read"), { exact: true }).click({ timeout: 5000 });
      await failed.waitFor({ state: "detached", timeout: 5000 });
      await c.open();
    },
    expect: async c => [
      ...want(inc(c.unconfirmed, c.lang === "zh" ? "未确认送达" : "unconfirmed") && !inc(c.unconfirmed, "private draft"), "unconfirmed receipt missing"),
      ...want(c.missedRead && c.missedActions === 1 && !c.missedText.includes("private draft"), "the receipt exposed draft content or had another action"),
      ...want(inc(c.missedText, c.lang === "zh" ? "未发送" : "was not sent"), "delivery outcome missing"),
      ...want(!(await c.get("/api/attention")).unread.some(i => i.ref === c.meta.expiredRoutine), "read receipt returned"),
    ],
    needs: 0,
  },
  {
    // INV-2738 (docs/121 §3): what carries a safe default is to read, never counted; it says what happens by itself, and has its one button.
    name: "a close proposal is to read: Needs you does not count it, and the inbox lists it under For your information, saying when it closes, with Keep it open",
    when: c => c.meta.closing !== undefined,
    act: async c => {
      // The sidebar counts everything the ledger lists to read, and the host adds items of its own while the walk runs (a
      // box update, on a slow machine before this step), so its number is held to the ledger read just before and just
      // after it was shown, never to a count written here (INV-2882).
      const read = await c.get("/api/attention"), unread = read.unread ?? [];
      c.timerListed = [...unread, ...read.mine].some(item => ownToRead(c).includes(item.ref) && item.kind === "flagged");
      c.closeItem = unread.find(item => item.ref === c.meta.closing.id);
      c.closeCounted = (read.mine ?? []).some(item => item.ref === c.meta.closing.id);
      c.toReadBefore = unread.length;
      c.toReadOwn = ownToRead(c).filter(ref => unread.some(item => item.ref === ref)).length;
      await c.open();
      const toRead = c.page.locator("#to-read");
      c.closeSaid = await toRead.waitFor({ state: "visible", timeout: 10000 }).then(() => toRead.innerText(), () => "");
      c.toReadAfter = ((await c.get("/api/attention")).unread ?? []).length;
      if (c.closeSaid) await toRead.click();
      const row = c.page.locator("#view .row[data-to-read]", { hasText: c.meta.closing.title }).first();
      c.closeRow = await row.waitFor({ state: "visible", timeout: 10000 }).then(() => row.innerText(), () => "");
      c.closeHeading = await c.page.locator("#view h2[data-to-read]").count();
      c.closeKeep = c.closeRow ? await row.locator("button", { hasText: c.t("ui.next.act.keepOpen") }).count() : 0;
      await c.open();
    },
    expect: async c => {
      const [before, after] = c.t("ui.next.ignored.closes-at", { at: "|" }).split("|");
      const own = ownToRead(c), said = Number(/\d+/.exec(c.closeSaid)?.[0]);
      return [
        ...want(!c.timerListed, "a watchdog observation still occupies the sidebar alongside actionable items"),
        ...want(c.closeItem?.decision === false && c.closeItem?.ignored?.code === "closes-at" && !c.closeCounted, `the close proposal is not to read with its default: ${JSON.stringify(c.closeItem)}, counted: ${c.closeCounted}`),
        ...want(c.toReadOwn === own.length, `the ledger lists ${c.toReadOwn} of this scenario's ${own.length} items (the close proposal and the reminders) to read`),
        ...want(Number.isInteger(said) && inc(c.closeSaid, c.t("ui.next.side.toRead", { n: said })) && c.toReadBefore <= said && said <= c.toReadAfter,
          `the sidebar does not say how many the ledger lists to read (${c.toReadBefore} before it was shown, ${c.toReadAfter} after): "${c.closeSaid}"`),
        ...want(c.closeHeading === 1 && inc(c.closeRow, before) && inc(c.closeRow, after), `the inbox does not list it under "${c.t("ui.next.inbox.toRead")}" saying when it closes: "${c.closeRow}"`),
        ...want(c.closeKeep === 1, `its row has no "${c.t("ui.next.act.keepOpen")}"`),
      ];
    },
    needs: 0,
  },
  {
    name: "a second sign-in of the same member acts on the inactivity reminder as the first does",
    when: c => c.meta.nudged?.length === 2 && !!c.meta.linkedSignIn,
    act: async c => {
      // A task is its member's, by roster id (INV-3422): which of her sign-ins the session is changes nothing. This one is
      // from before tasks kept that id, so it is nobody's to act on as theirs; the member here is an Admin, who closes it as
      // the operator's page does. Nobody is told to switch accounts: no account is what the task belongs to.
      const [task] = c.meta.nudged, linked = await c.page.context().newPage();
      const operator = await c.page.context().browser().newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { authorization: "Bearer walk" } });
      const url = c.meta.base + "/?ui=next&lang=" + c.lang + "&agent=" + c.meta.agent;
      const markDone = where => where.getByRole("button", { name: c.t("ui.next.act.markDone"), exact: true });
      try {
        await linked.setExtraHTTPHeaders({ "x-agentbox-user": c.meta.linkedSignIn });
        await linked.goto(url);
        await linked.locator("#to-read").click({ timeout: 10000 });
        const row = linked.locator("#view .row[data-to-read]", { hasText: task.title });
        await row.waitFor({ timeout: 5000 });
        c.linkedRow = await markDone(row).isVisible() && await row.getByText(c.t("ui.next.inbox.requesterSignIn"), { exact: true }).count() === 0;
        const local = await operator.newPage();
        await local.goto(url);
        await local.locator("#to-read").click({ timeout: 10000 });
        const operatorRow = local.locator("#view .row[data-to-read]", { hasText: task.title });
        await operatorRow.waitFor({ timeout: 5000 });
        c.operatorCanMarkDone = await markDone(operatorRow).isVisible();
      } finally {
        await linked.close();
        await operator.close();
      }
    },
    expect: async c => [
      ...want(c.linkedRow, "the member's other sign-in must be offered the same reminder buttons, and not be told to switch accounts"),
      ...want(c.operatorCanMarkDone, "the installation operator must keep its existing completion control"),
    ],
    needs: 0,
  },
  {
    name: "an inactivity reminder can mark the task done or put it off, and neither reminder returns on reload",
    when: c => c.meta.nudged?.length === 2,
    act: async c => {
      const [done, later] = c.meta.nudged;
      await c.page.locator("#to-read").click();
      const row = task => c.page.locator("#view .row[data-to-read]", { hasText: task.title });
      const doneRow = row(done), laterRow = row(later);
      await doneRow.getByRole("button", { name: c.t("ui.next.act.markDone"), exact: true }).click({ timeout: 5000 });
      c.doneNudgeGone = await doneRow.waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
      await laterRow.getByRole("button", { name: c.t("ui.next.act.snooze"), exact: true }).click({ timeout: 5000 });
      await c.page.evaluate(() => render()); // drawn again between the two presses (INV-3549)
      await laterRow.getByRole("button", { name: c.t("ui.next.later.tomorrow"), exact: true }).click({ timeout: 5000 });
      c.laterNudgeGone = await laterRow.waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
      await c.open();
    },
    expect: async c => {
      const [done, later] = c.meta.nudged;
      const { tasks } = await c.get("/api/tasks"), { unread } = await c.get("/api/attention");
      const snoozed = tasks.find(task => task.id === later.id);
      return [
        ...want(c.doneNudgeGone && tasks.find(task => task.id === done.id)?.status === "done", "Mark as done did not close the task and remove its row"),
        ...want(c.laterNudgeGone && snoozed?.status === "open" && Date.parse(snoozed.snoozeUntil) > Date.now(), "Remind me later did not put the open task off"),
        ...want(!(unread ?? []).some(item => item.ref === done.id || item.ref === later.id), "a settled reminder was listed again"),
      ];
    },
    reload: "after settling both reminders",
    needs: 0,
  },
  {
    name: "send with navigator.onLine=false, keep a draft after failure, then retry",
    act: async c => {
      const pattern = "**/api/prompt", fail = route => route.abort("failed");
      const missing = "**/api/model-readiness?*", block = async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), configured: false } });
      };
      await c.page.route(missing, block);
      try {
        await c.page.fill("#composer-text", c.w.failedRequestDraft);
        await c.page.locator("#composer-send").click();
        await c.page.locator("#composer-send-status").filter({ hasText: c.t("ui.first.model.unsent") }).waitFor({timeout:5000});
        c.unconfiguredDraft = await c.page.locator("#composer-text").inputValue() === c.w.failedRequestDraft;
        await c.page.fill("#composer-text", "");
      } finally { await c.page.unroute(missing, block); }
      await c.page.evaluate(() => Object.defineProperty(navigator, "onLine", { configurable: true, value: false }));
      try {
        await c.send(c.w.offlineHintFalse);
        c.offlineSendAccepted = await until(c.page, async () => (await c.seen()).bubbles.some(b => b.text === c.w.offlineHintFalse), 10000, 50);
        await c.idle();
        const picker = c.page.locator("#chat-model");
        await picker.selectOption({ index: 1 });
        const chosen = await picker.locator("option:checked").innerText();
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
        c.modelKept = await until(c.page, async () => await c.page.locator(".msg-time[data-answered-by]").last().getAttribute("data-answered-by") === chosen, 5000, 50);
        await picker.selectOption("");
      } finally {
        await c.page.unroute(pattern, fail);
        await c.page.evaluate(() => { delete navigator.onLine; });
      }
    },
    expect: async c => [
      ...want(c.unconfiguredDraft, "missing model must explain the unsent draft and keep it"),
      ...want(c.modelKept, "the reply did not use the selected conversation model after retry"),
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
      const mark = c.page.locator(".thread .msg-me .msg-quote").last();
      c.quoteMark = await mark.innerText(); c.quoteBubble = await mark.evaluate(node => [...node.parentNode.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(""));
      c.quoteCleared = await c.page.locator("#composer-quote").isHidden() && await c.page.locator("#composer-text").inputValue() === "";
      await c.idle();
    },
    expect: async c => [
      ...want(c.quoteAgentAuthor === "Ada" && c.quoteAgentText === c.s.reportDone, `the assistant quote preview has the wrong source: ${JSON.stringify([c.quoteAgentAuthor, c.quoteAgentText])}`),
      ...want(c.quoteDraftAfterSelect === c.w.quoteDraft && c.quoteDraftAfterReplace === c.w.quoteDraft && c.quoteDraftAfterCancel === c.w.quoteDraft, "selecting, replacing, or canceling the quote changed the draft"),
      ...want(c.quoteMark === c.s.reportDone && c.quoteBubble === c.w.quoteReply, `the sent quote is not a mark over the person's own words: ${JSON.stringify([c.quoteMark, c.quoteBubble])}`),
      ...want(c.quotePersonAuthor === c.t("ui.next.chat.you"), `the replaced quote is not attributed to ${c.t("ui.next.chat.you")}: ${c.quotePersonAuthor}`),
      ...want(c.quoteCanceled && c.quoteCleared, "cancel or successful send left a quote preview behind"),
      ...want(c.quoteSent, `the sent message did not include the quote and reply: ${c.quoteSentText}`),
    ],
    needs: 0,
  },
  {
    name: "typing with the cursor nowhere lands in the box, words not sent are there after a reload, and Up brings back the last message",
    act: async c => {
      const box = c.page.locator("#composer-text"), words = "abc 42";
      await box.fill("");
      await c.page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
      await c.page.keyboard.type(words); // keys, not text put in: the first has to reach the box with the rest
      c.typedAnywhere = await box.inputValue();
      const back = async () => { await c.page.reload(); await c.idle(); await until(c.page, () => c.page.evaluate(() => !!chatComposer.restored && chat.loadedFor === chat.agentId), 15000, 50); };
      await back();
      c.draftAfterReload = await until(c.page, async () => await box.inputValue() === words, 5000, 50);
      await box.fill(""); await box.press("ArrowUp");
      c.broughtBack = await box.inputValue();
      await box.fill("");
      await back();
      c.emptiedStaysEmpty = await box.inputValue() === "";
    },
    expect: async c => [
      ...want(c.typedAnywhere === "abc 42", `typed with the cursor nowhere, the box holds "${c.typedAnywhere}"`),
      ...want(c.draftAfterReload, "a reload lost the words that were not sent"),
      ...want(c.broughtBack === c.said.at(-1), `Up brought back "${c.broughtBack}", not the last message "${c.said.at(-1)}"`),
      ...want(c.emptiedStaysEmpty, "a box that was emptied is filled again by a reload"),
    ],
    needs: 0,
  },
  {
    // A routine's run is in the routine's own conversation (INV-2641): the thread a person reads gains nothing from it, and the
    // run's line in its history says what it reported. (The one-line hint for a scheduled prompt, INV-2579, is still what a
    // run recorded in this thread before that looks like; next-page-ui.test.ts holds it.)
    name: "a scheduled task runs in a conversation of its own: the thread gains nothing and its run says what it reported",
    act: async c => {
      c.ordinary = "Synthetic ordinary note: the fictional queue has one sample.";
      await c.send(c.ordinary); await c.idle();
      const before = await c.page.locator(".thread .msg, .thread .msg-me").count();
      const created = await c.api("/api/automations", { name: `Synthetic ${c.lang} scheduled run ${randomUUID()}`, body: "Review the fictional queue and report its sample count.", triggerType: "schedule", schedule: "0 0 1 1 *", timezone: "UTC", agent: c.meta.agent });
      await c.api("/api/schedules/resume", { slug: created.slug });
      await c.api("/api/schedules/run", { slug: created.slug });
      const runs = `/api/schedules/runs?slug=${encodeURIComponent(created.slug)}`;
      await until(c.page, async () => { const run = (await c.get(runs)).runs?.[0]; return run !== undefined && run.outcome !== "running"; }, 30000, 150);
      c.run = (await c.get(runs)).runs?.[0];
      await c.page.waitForTimeout(600); await c.idle();
      await c.api("/api/schedules/pause", { slug: created.slug });
      c.threadGrew = (await c.page.locator(".thread .msg, .thread .msg-me").count()) - before;
      c.hints = await c.page.locator(".msg-scheduled-hint").count();
      c.keptVisible = inc((await c.seen()).visible, c.ordinary);
    },
    expect: async c => [
      ...want(c.run?.outcome === "done" && c.run?.own === true && String(c.run?.conversation).startsWith("routine/"), `the run is not a finished one in the routine's own conversation: ${JSON.stringify(c.run)}`),
      ...want(c.run?.said === (c.lang === "zh" ? "好的。" : "OK."), `the run's line does not say what it reported: ${JSON.stringify(c.run?.said)}`),
      ...want(c.threadGrew === 0 && c.hints === 0, `the run showed up in the person's thread: ${c.threadGrew} new message(s), ${c.hints} scheduled hint(s)`),
      ...want(c.keptVisible, "the ordinary user message disappeared"),
    ],
    needs: 0,
    note: c => `run ${c.run?.outcome}, reported ${JSON.stringify(c.run?.said)}, in ${c.run?.conversation}`,
  },
  {
    name: "while it works with the box empty the send button is Stop; with words typed it is Send",
    act: async c => {
      c.independentTopics.add(stopPeerTopic);
      await c.api("/api/prompt", { agent: c.meta.agent, conversation: stopPeerTopic, text: c.lang === "zh" ? "准备另一个话题" : "Set up the other topic" });
      await c.page.locator(`[data-topic="${stopPeerTopic}"]`).getByText(c.s.ok, { exact: true }).waitFor({ timeout: 10000 });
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
    name: "Stop pressed mid-stream: only the selected turn ends, also when reopening from a topic link",
    act: async c => {
      const topic = stopPeerTopic, agent = c.meta.agent;
      const read = conversation => c.get(`/api/transcript?sync=1&agent=${encodeURIComponent(agent)}&conversation=${conversation}`);
      const peerTopic = c.page.locator(`[data-topic="${topic}"]`);
      const working = async () => has(await peerTopic.locator(".topic-foot").allTextContents(), c.t("ui.next.chat.working", { name: "Ada" }));
      await c.api("/api/prompt", { agent, conversation: topic, text: c.w.stopPeer });
      if (!await until(c.page, working, 10000, 50)) throw new Error("the other topic never showed a running marker");
      const main = (await read("main")).live, peer = (await read(topic)).live;
      c.twoTurns = !!main?.executionId && !!peer?.executionId && main.executionId !== peer.executionId;
      const requested = c.page.waitForRequest(req => new URL(req.url()).pathname === "/api/stop");
      c.pressed = await c.page.evaluate(() => { const button = document.getElementById("composer-send"); button.click(); return button.innerText.trim(); });
      const stop = await requested;
      const payload = stop.postDataJSON();
      c.stopTarget = payload.agent === agent && payload.conversation === "main" && payload.turnId === main.turnId && payload.executionId === main.executionId;
      const at = Date.now(); c.ended = await until(c.page, async () => (await c.seen()).live.length === 0, 8000, 50); c.endedIn = Date.now() - at;
      c.peerStillRunning = (await read(topic)).live?.executionId === peer.executionId &&
        await working();
      c.stopIds = { main: [main.turnId, main.executionId], peer: [peer.turnId, peer.executionId] };

      await c.send(c.w.essay + (c.lang === "zh" ? "（再次）" : " (again)"));
      if (!await until(c.page, async () => (await read("main")).live?.executionId, 10000, 50)) throw new Error("replacement turn never started");
      const replacement = (await read("main")).live;
      c.stopIds.replacement = [replacement.turnId, replacement.executionId];
      const button = c.page.locator("#composer-send.stop"), stopPath = "**/api/stop";
      // Deliver the old target with a real click so the page has to unwind its press on refusal.
      await c.page.route(stopPath, async route => {
        await route.fulfill({ response: await route.fetch({ postData: payload }) });
      }, { times: 1 });
      const [stale] = await Promise.all([
        c.page.waitForResponse(response => new URL(response.url()).pathname === "/api/stop"),
        button.click(),
      ]);
      const refusal = await stale.json();
      c.staleRefused = stale.status() === 409 && refusal.code === "turn-stop-stale" && (await read("main")).live?.executionId === replacement.executionId;
      if (c.staleRefused) {
        c.stopRestored = await until(c.page, async () =>
          await button.isEnabled() && await c.page.locator("#toast").isVisible() &&
          inc(await c.page.locator("#toast").textContent(), refusal.error), 2000, 50);
        const reopened = await c.page.context().newPage();
        try {
          await reopened.goto(`${c.meta.base}/?lang=${c.lang}&agent=${encodeURIComponent(agent)}&conversation=${encodeURIComponent(topic)}`);
          const stop = reopened.locator("#composer-send.stop");
          await stop.waitFor({ state: "visible", timeout: 5000 });
          await reopened.locator(`[data-topic="${topic}"] .topic-foot button`).waitFor({ timeout: 5000 });
          const peerTarget = (await read(topic)).live?.executionId;
          const [response] = await Promise.all([
            reopened.waitForResponse(res => new URL(res.url()).pathname === "/api/stop"),
            stop.click({ timeout: 5000 }),
          ]);
          const body = response.request().postDataJSON();
          c.reopenedStop = peerTarget === peer.executionId && response.status() === 202 &&
            body.conversation === "main" && body.turnId === replacement.turnId && body.executionId === replacement.executionId;
        } finally { await reopened.close(); }
      }
      await c.idle();
      await c.releaseStopPeer();
      c.peerFinished = await until(c.page, async () => {
        const record = await read(topic);
        return !record.live && record.entries.some(entry => entry.role === "assistant" && inc(entry.text, c.s.stopPeerDone)) &&
          !await working() && await peerTopic.getByText(c.s.stopPeerDone, { exact: true }).isVisible();
      }, 10000, 50);
    },
    expect: async (c, seen) => [...want(c.pressed.startsWith(c.t("ui.next.chat.stopping").replace("…", "")), `right after the press the button says "${c.pressed}"`),
      ...want(c.ended && c.endedIn < 2500, `the turn ${c.ended ? `took ${c.endedIn} ms` : "did not end in 8 s"} after Stop`),
      ...want(c.twoTurns && c.stopTarget, "the browser did not address the running turn it showed while the other topic was also running"),
      ...want(c.staleRefused, "a stale Stop did not leave the replacement execution running"),
      ...want(c.stopRestored, "a stale Stop did not show the refusal and restore the Stop button"),
      ...want(c.reopenedStop, "Reopening a topic link did not restore the running main conversation’s exact Stop target"),
      ...want(c.peerStillRunning && c.peerFinished, "the other topic did not keep running and finish with its answer"),
      ...want(has(seen.receipts, c.t("ui.next.chat.ended.stopped")) && has(seen.receipts, c.t("ui.next.consent.you")), `no "${c.t("ui.next.chat.ended.stopped")} · ${c.t("ui.next.consent.you")}" line: ${JSON.stringify(seen.receipts)}`),
      ...want(!inc(seen.visible, c.s.essay), "the stopped answer was still written")],
    needs: 0,
    note: c => `ended ${c.endedIn} ms after the press; turn/execution IDs ${JSON.stringify(c.stopIds)}`,
  },
  {
    name: "a missing reply stays a localized host notice after reload",
    act: async c => { await c.send(c.w.modelEmpty); await c.idle(); },
    expect: async (c, seen) => [
      ...want(seen.receipts.filter(line => inc(line, c.t("ui.next.chat.ended.empty"))).length === 1, "one unanswered request must have exactly one localized retry notice"),
      ...want(!seen.bubbles.some(b => inc(b.text, c.t("ui.next.chat.ended.empty"))), "host notice appeared as an answer"),
    ],
    needs: 0,
    reload: "stays",
  },
  {
    name: "model authentication failure keeps recovery advice after reload",
    act: async c => { await c.send(c.w.modelAuth); await c.idle(); },
    expect: async (c, seen) => [
      ...want(has(seen.receipts, c.t("ui.next.chat.ended.auth")), "missing model authentication guidance"),
    ],
    needs: 0,
    reload: "stays",
  },
  {
    name: "a dropped model connection: the conversation says to send it again, with a mark, and the line stays",
    when: c => !String(c.t("ui.next.chat.ended.connection")).startsWith("«"),
    act: async c => { await c.send(c.w.modelConnect); await c.idle(); },
    expect: async (c, seen) => [
      ...want(has(seen.receipts, c.t("ui.next.chat.ended.connection")), `no connection line: ${JSON.stringify(seen.receipts)}`),
      ...want(seen.receipts.some(line => line.includes("⊘")), `no connection mark: ${JSON.stringify(seen.receipts)}`),
      ...want(!seen.bubbles.some(bubble => /This turn did not finish|The model connection failed/.test(bubble.text)), `the host note was drawn as the agent: ${JSON.stringify(seen.bubbles)}`),
      ...want(!inc(seen.visible, "The model connection failed and no reply was written"), "the stored English note is on the page as prose"),
    ],
    needs: 0,
    reload: "stays",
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
      const target = { questionId: c.questionId, conversation: c.questionTopic };
      await until(c.page, async () => (await c.page.evaluate(readQuestionLanding, target)).card, 10000, 50);
      await c.page.evaluate(() => render()); // The landed card must keep its position when replaced by a background redraw.
      const landing = await c.page.evaluate(readQuestionLanding, target);
      await c.shown(c.said.at(-1));
      c.questionCardLandingBox = landing;
      c.questionCardText = await c.page.locator(".thread .ask[data-question-id='" + c.questionId + "'] .ask-question").innerText();
      c.questionCardOnLanding = Boolean(landing.card && landing.view && landing.card.bottom > landing.view.top && landing.card.top < landing.view.bottom);
    },
    expect: async (c, seen) => [...want(has(seen.asks, c.s.region), `no question "${c.s.region}" in the thread: ${JSON.stringify(seen.asks)}`),
      ...want(c.questionCardText?.includes("sh scripts/install.sh\nsh scripts/verify.sh"), "the card does not show exact commands on separate lines"),
      ...want(Boolean(c.questionId), "Inbox navigation did not focus the original question by stable id"),
      ...want(c.questionCardOnLanding, `Inbox opened the topic but left its pending question outside the viewport: ${JSON.stringify(c.questionCardLandingBox)}`)],
    needs: 1,
  },
  {
    name: "another person's later message leaves the intended person's question visible",
    act: async c => {
      await c.api("/api/prompt", { agent: c.meta.agent, conversation: c.questionTopic, text: c.w.crossPerson }, { "x-agentbox-user": "web:other" });
      c.said.push(c.w.crossPerson); c.questionTopicMessages.push(c.w.crossPerson);
      await c.idle(); await c.shown(c.w.crossPerson);
      await c.restorePersonalRoster();
    },
    expect: async (c, seen) => [...want(Boolean(c.questionId), "the question id was lost before another person spoke"),
      ...want(await c.page.locator(`.ask[data-question-id="${c.questionId}"]`).count() === 1, "the original question card disappeared after another person spoke"),
      ...want(has(seen.asks, c.s.region), "the pending question is no longer in the thread")],
    needs: 1,
  },
  {
    name: "answered by typing: the question leaves Needs you within 1.5 seconds of Send",
    act: async c => {
      await c.page.locator("#needs").click({ timeout: 10000 });
      const row = c.page.locator(`#view .row[data-question-id=${JSON.stringify(c.questionId)}]`);
      await row.locator(".question-answer textarea").fill(c.w.askAnswer);
      await c.page.evaluate(observeInboxAnswer, c.questionId);
      const submitted = c.page.waitForResponse(response => new URL(response.url()).pathname === "/api/prompt"
        && response.request().method() === "POST" && response.request().postDataJSON()?.questionId === c.questionId,
      { timeout: 5000 }).catch(() => null);
      const send = row.locator(".question-answer button");
      await send.hover();
      await c.page.mouse.down();
      try {
        // A live Inbox refresh can land while the person's button is down.
        await c.page.evaluate(async () => { await sliceRead("attention"); render(); });
      } finally {
        await c.page.mouse.up();
      }
      c.said.push(c.w.askAnswer); c.questionTopicMessages.push(c.w.askAnswer);
      await until(c.page, () => c.page.evaluate(() => {
        const { formGone, needsGone } = window.__walkInboxAnswer;
        return formGone !== null && needsGone !== null;
      }), 5000, 50);
      c.answerTiming = await c.page.evaluate(() => window.__walkInboxAnswer);
      const response = await submitted, sent = response?.request().postDataJSON();
      c.answerSubmission = { status: response?.status(), topic: sent?.conversation };
      c.answerAccepted = response?.status() === 202 && sent.agent === c.meta.agent
        && sent.conversation === c.questionTopic && sent.text === c.w.askAnswer;
      await c.page.locator("#agents .agent", { hasText: "Ada" }).first().click(); await c.idle();
      const topic = c.page.locator(`[data-topic="${c.questionTopic}"]`);
      await until(c.page, async () => {
        const body = topic.locator(".topic-body");
        if (!(await body.count())) return false;
        c.questionTopicText = await body.innerText();
        return inc(c.questionTopicText, c.w.askAnswer) && inc(c.questionTopicText, c.s.regionDone);
      }, 15000, 50);
      const entriesFor = async conversation => {
        const transcript = await c.get(`/api/transcript?sync=1&agent=${encodeURIComponent(c.meta.agent)}&conversation=${encodeURIComponent(conversation)}`);
        return (transcript.entries ?? []).filter(entry => entry.role === "user" && entry.text === c.w.askAnswer).length;
      };
      c.answerCopies = { topic: await entriesFor(c.questionTopic), main: await entriesFor("main") };
      await topic.locator(".topic-foot button").click();
      await until(c.page, async () => (await topic.locator(".topic-body").count()) === 0, 5000, 50);
      c.said = c.said.filter(text => !c.questionTopicMessages.includes(text) || text === c.questionTopicFirstLine);
    },
    expect: async c => [
      ...want(c.answerAccepted, `the original question's answer was not admitted: ${JSON.stringify(c.answerSubmission)}`),
      ...want(c.answerCopies.topic === 1 && c.answerCopies.main === 0, `answer copies by conversation: ${JSON.stringify(c.answerCopies)}`),
      ...want(Object.values(c.answerTiming).every(ms => ms !== null && ms <= 1500), `form and Needs you badge removal after Send (ms): ${JSON.stringify(c.answerTiming)}`),
      ...want(inc(c.questionTopicText, c.s.regionDone), `the topic omitted the agent's reply after the answer: ${JSON.stringify(c.questionTopicText)}`)],
    needs: 0,
    note: c => `form cleared in ${Math.round(c.answerTiming.formGone)} ms, Needs you in ${Math.round(c.answerTiming.needsGone)} ms after Send; original topic has one answer`,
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
      // The page says on its own that this was looked at, and draws again: what is being written stays (INV-3536).
      const looked = c.page.waitForResponse(response => new URL(response.url()).pathname === "/api/agents/viewed", { timeout: 5000 });
      await c.page.evaluate(() => seeChat(true)); await looked; await c.page.waitForTimeout(100);
      await c.page.evaluate(() => render());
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
    // INV-3547: a question asked in a timed task's conversation is answered on the right, where the page is drawn again as often.
    name: "a question answered on the right: what is written stays while the page is drawn again, at 1440 and 800 wide, and is sent once to the conversation that asked",
    act: async c => {
      const size = c.page.viewportSize(), conversation = "routine/right-side-question", aside = c.page.locator("#screen-body"), field = aside.locator(".question-answer textarea"), send = aside.locator(".question-answer button");
      try {
        await c.api("/api/prompt", { agent: c.meta.agent, conversation, text: c.w.askTopic });
        await until(c.page, async () => (await c.seen()).needsText, 15000, 50);
        await c.page.evaluate(([agent, id]) => openSession(agent, id, {}), [c.meta.agent, conversation]);
        await field.waitFor({ state: "visible", timeout: 15000 });
        const redraw = async () => { await c.page.evaluate(async () => { await sliceRead("attention"); render(); renderScreen(); }); return field.inputValue(); };
        c.rightKept = []; c.rightPosts = [];
        for (const width of [1440, 800]) {
          await c.page.setViewportSize({ width, height: 900 }); await c.page.waitForTimeout(150);
          await field.fill(c.w.askTopicAnswer + width); c.rightKept.push(await redraw() === c.w.askTopicAnswer + width);
        }
        await c.page.route("**/api/prompt", route => { c.rightPosts.push(route.request().postDataJSON()); return c.rightPosts.length === 1 ? route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"walk refuses once"}' }) : route.continue(); });
                await field.fill(c.w.askTopicAnswer); await send.click();
        await until(c.page, async () => c.rightPosts.length === 1 && await field.isEnabled(), 5000, 50);
        c.rightKept.push(await redraw() === c.w.askTopicAnswer); // refused: still there to be sent again
        await send.hover(); await c.page.mouse.down();
        try { c.rightKept.push(await redraw() === c.w.askTopicAnswer); } finally { await c.page.mouse.up(); }
        await until(c.page, async () => c.rightPosts.length > 1, 5000, 50);
        c.rightCleared = await until(c.page, async () => !(await c.seen()).needsText && await field.count() === 0, 10000, 50);
        c.rightAnswered = await until(c.page, async () => { const text = await aside.innerText(); return inc(text, c.w.askTopicAnswer) && inc(text, c.s.topicRegionDone); }, 15000, 50);
      } finally {
        await c.page.unroute("**/api/prompt"); await c.page.setViewportSize(size);
        if (await c.page.locator("#screen-close").isVisible()) await c.page.locator("#screen-close").click();
        await c.open(); await c.idle();
      }
    },
    expect: async c => [
      ...want(c.rightKept?.length === 4 && c.rightKept.every(Boolean), `what was written on the right was lost when the page was drawn again (1440, 800, after a refusal, Send held down): ${JSON.stringify(c.rightKept)}`),
      ...want(c.rightPosts?.length === 2 && c.rightPosts.every(post => post.conversation === "routine/right-side-question" && post.text === c.w.askTopicAnswer && post.questionId), `the answer was not sent once more after the refusal, to the conversation that asked: ${JSON.stringify(c.rightPosts)}`),
      ...want(c.rightCleared === true && c.rightAnswered === true, `the question did not go, or the answer and the reply are not on the right: ${JSON.stringify([c.rightCleared, c.rightAnswered])}`),
    ],
    needs: 0,
  },
  {
    name: "a \"Please do\" request: composer pill opens the focused card",
    act: async c => { await c.send(c.w.park); await until(c.page, async () => !!(await c.seen()).needPill, 15000); await c.idle(); await c.openNeed(); c.parked = (await c.seen()).dock?.id; },
    expect: async (c, seen) => [...want(!!seen.dock && inc(seen.dock.text, c.s.parkNote.split("\n")[0].split(/[：:]\s*/)[1]), `the entry does not show the request: ${JSON.stringify(seen.dock?.text)}`),
      ...["ui.next.need.done", "ui.next.need.reply", "ui.next.act.snooze"].flatMap(key => want(!!seen.dock && inc(seen.dock.text, c.t(key)), `no "${c.t(key)}" button on the card`)),
      // No Skip (INV-2491): it sent a canned sentence as the person's message and started a turn.
      ...want(!!seen.dock && !/跳过|Skip/.test(seen.dock.text), `the card still offers Skip: ${JSON.stringify(seen.dock?.text)}`)],
    needs: 1,
  },
  {
    // INV-2739, docs/121 §4: an item is answered where it was asked. The pill lands on the agent's message that asked,
    // centred and marked, and the card opens from beside it; so it does when that message is older than the window the
    // conversation opened with — the read is centred on it instead of the newest part.
    name: "pressing \"1 needs you\" lands on the message that asked, centred and marked, also when it is older than the loaded window",
    act: async c => {
      if (await c.page.locator("#need-focus").isVisible()) await c.page.keyboard.press("Escape");
      const land = async () => {
        await c.page.locator("#need-pill .need-pill").click();
        const marked = await until(c.page, async () => (await c.page.locator(".thread .landed", { hasText: c.s.parkWait }).count()) === 1, 10000, 50);
        await c.page.waitForTimeout(400);
        return c.page.evaluate(marked => {
          const node = document.querySelector(".thread .landed"), view = document.getElementById("view"), a = node?.getBoundingClientRect(), b = view.getBoundingClientRect();
          return { marked, text: node ? node.innerText : "", off: a ? Math.round((a.top + a.bottom - b.top - b.bottom) / 2) : null, half: Math.round(b.height / 2),
            inView: !!a && a.top >= b.top - 1 && a.bottom <= b.bottom + 1, atEnd: view.scrollTop + view.clientHeight >= view.scrollHeight - 2, card: !document.getElementById("need-focus").hidden };
        }, marked);
      };
      c.landNear = await land();
      // Older than the window: 450 of Ada's lines after it, then the conversation opened again; now it has lines below it to be centred among.
      await fetch(`${c.meta.model}/walk/filler?n=450`, { method: "POST" });
      await c.open();
      c.outOfWindow = (await c.page.locator(".thread .msg", { hasText: c.s.parkWait }).count()) === 0;
      c.landFar = await land();
      await c.page.locator(".thread .land-open").first().click();
      c.cardFromBeside = await until(c.page, async () => !!(await c.seen()).dock?.open, 5000, 50);
      await c.page.keyboard.press("Escape");
      await fetch(`${c.meta.model}/walk/filler-remove`, { method: "POST" });
      await c.open();
    },
    expect: async c => [["in the window", c.landNear], ["older than the window", c.landFar]].flatMap(([where, got]) => [
      ...want(got?.marked === true && inc(got.text, c.s.parkWait), `${where}: the pill did not land on the asking message "${c.s.parkWait}": ${JSON.stringify(got)}`),
      // The newest message cannot be scrolled above the end; one with lines below it is in the middle.
      ...want(got?.inView === true && (Math.abs(got.off ?? Infinity) < got.half / 2 || (where === "in the window" && got.atEnd)), `${where}: the asking message is not in the middle of the view: ${JSON.stringify(got)}`),
      ...want(got?.card === false, `${where}: a card covers the message the pill landed on`),
    ]).concat(want(c.outOfWindow, "the asking message was still in the loaded window, so the case was not walked"),
      want(c.cardFromBeside, "the card did not open from beside the landed message")),
    needs: 1,
    note: c => `${c.landNear?.off}px and ${c.landFar?.off}px from the middle`,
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
    // INV-2871: a message taller than the window cannot be centred and keep both its ends. The pill brings the end into view: where
    // the agent asks, and the button that answers it, clear of the "latest messages" button that floats over the bottom left of the view
    // (a click that Playwright retries until it lands would not see it; the hit test does). Walked with lines after it, so the browser has
    // room to centre it, as it did.
    name: "pressing \"1 needs you\" on an asking message taller than the window, older than it, shows its end with the button that answers it",
    act: async c => {
      await c.send(c.w.parkLong); await until(c.page, async () => !!(await c.seen()).needPill, 15000); await c.idle();
      await fetch(`${c.meta.model}/walk/filler?n=450`, { method: "POST" });
      await c.open();
      c.tallOutOfWindow = (await c.page.locator(".thread .msg", { hasText: c.s.longEnd }).count()) === 0;
      await c.page.locator("#need-pill .need-pill").click();
      c.tallMarked = await until(c.page, async () => (await c.page.locator(".thread .landed", { hasText: c.s.longEnd }).count()) === 1, 10000, 50);
      await c.page.waitForTimeout(400);
      c.tall = await c.page.evaluate(() => {
        const node = document.querySelector(".thread .landed"), view = document.getElementById("view"), open = document.querySelector(".thread .land-open");
        const a = node?.getBoundingClientRect(), b = view.getBoundingClientRect(), k = open?.getBoundingClientRect();
        // What a press at the middle of the button would hit: the "latest messages" button floats over the bottom left of the view, where it is.
        const hit = k ? document.elementFromPoint((k.left + k.right) / 2, (k.top + k.bottom) / 2) : null;
        return { taller: !!a && a.height > b.height, end: !!a && a.bottom > b.top && a.bottom <= b.bottom + 1, button: !!k && k.top >= b.top - 1 && k.bottom <= b.bottom + 1, clear: !!hit && open.contains(hit), over: hit && !open.contains(hit) ? `${hit.className} ${(hit.textContent || "").trim().slice(0, 30)}` : "", card: !document.getElementById("need-focus").hidden };
      });
      await c.page.locator(".thread .land-open").first().click();
      c.tallCard = await until(c.page, async () => !!(await c.seen()).dock?.open, 5000, 50);
      await c.page.keyboard.press("Escape");
      await fetch(`${c.meta.model}/walk/filler-remove`, { method: "POST" });
      await c.open();
    },
    expect: async c => [
      ...want(c.tallOutOfWindow, "the asking message was still in the loaded window, so the case was not walked"),
      ...want(c.tallMarked, `the pill did not land on the asking message that ends "${c.s.longEnd}"`),
      ...want(c.tall?.taller === true, `the asking message is not taller than the window, so the case was not walked: ${JSON.stringify(c.tall)}`),
      ...want(c.tall?.end === true, `the end of the asking message, where it asks, is not in the window: ${JSON.stringify(c.tall)}`),
      ...want(c.tall?.button === true, `the button that answers is not in the window: ${JSON.stringify(c.tall)}`),
      ...want(c.tall?.clear === true, `something is over the button that answers, so a press there is not on it: ${JSON.stringify(c.tall)}`),
      ...want(c.tall?.card === false, `a card covers the message the pill landed on: ${JSON.stringify(c.tall)}`),
      ...want(c.tallCard, "the card did not open from beside the landed message"),
    ],
    needs: 1,
  },
  {
    name: "the long request is answered on its card: the reply is one bubble, and nothing waits",
    act: async c => {
      const times = async () => (await c.seen()).visible.split(c.s.parkDone).length;
      const before = await times();
      await c.dockButton(c.t("ui.next.need.reply")); await c.send(c.w.parkLongReply);
      await until(c.page, async () => (await times()) > before, 15000); await c.idle(); await c.page.waitForTimeout(800);
    },
    expect: async (c, seen) => [...want(!seen.needPill, `the answered request still waits: ${JSON.stringify(seen.needPill)}`),
      ...want(seen.bubbles.filter(b => inc(b.text, c.w.parkLongReply)).length === 1, `the reply is not one bubble: ${JSON.stringify(seen.bubbles.map(b => b.text))}`)],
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
      ...want(inc(seen.approvals[0]?.text ?? "", c.t("ui.next.card.allow.always")), "the consent card does not explain the standing option"),
      ...await checkApprovalStep(c),
      ...want(/CreateAgent/.test(c.exact), `the exact text is not there on expand: ${JSON.stringify(c.exact)}`),
      // INV-2871: Needs you counts the consent, so the pill does; it was not there at all when a consent was all that waited.
      ...want(seen.pillCount === 1, `a consent waits, and the pill says ${seen.pillCount} ("${seen.needPill}")`)],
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
      // Replay the delayed receipts after the work, including on reload. They belong
      // to the original fold, even though they reached the browser after delivery.
      const quiet = await c.page.evaluate(() => {
        const thread = document.createElement("div");
        document.body.appendChild(thread);
        try {
          const past = Array.from({length: 28}, (_, i) => ({
            kind: "consent", id: "expired-" + i, decision: "expired", detail: "walk-command-" + i, by: {door: "host"},
          }));
          drawEntries(thread, [{kind: "tools", tools: past.map(row => ({name: "bash", gate: {approvalId: row.id}}))},
            {kind: "text", role: "assistant", text: "walk-delivery"}, ...past]);
          const summary = thread.querySelector("details > summary");
          if (!summary || thread.querySelector(".consent, .act") || thread.innerText.includes("walk-command-")) return false;
          summary.click();
          if (!thread.innerText.includes("walk-command-27") || !thread.innerText.includes("walk-delivery")) return false;
          thread.replaceChildren();
          const pin = thread.appendChild(document.createElement("button"));
          drawEntries(thread, [...past, {kind: "text", role: "assistant", text: "latest reply"}]);
          const history = pin.nextElementSibling;
          if (!history?.matches("details:not([open])") || !thread.lastElementChild.innerText.includes("latest reply")) return false;
          history.querySelector("summary").click();
          return history.querySelectorAll(".consent").length === past.length && history.innerText.includes("walk-command-27");
        } finally { thread.remove(); }
      });
      if (!quiet) return ["expired approvals did not stay inside the work record"];
      return [...await checkApprovalStep(c, true), ...want(inc(line, c.t("ui.next.consent.allowed", { what: "" }).trim()) && inc(line, c.t("ui.next.consent.scope.once")) && inc(line, c.t("ui.next.consent.you")),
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
    name: "a question answered in a file and submitted asks nothing: no Confirm, nothing under Needs you",
    act: async c => { await c.send(c.w.answered); await until(c.page, async () => inc((await c.seen()).visible, c.s.answeredDone), 15000); await c.idle(); await c.page.waitForTimeout(800); },
    expect: async (c, seen) => want(!seen.needPill && !seen.dock, `an answered question waits to be accepted: ${JSON.stringify(seen.dock)}`),
    needs: 0,
  },
  {
    name: "independent report review waits even after the author submits it",
    act: async c => {
      await c.send(c.w.independent); await until(c.page, async () => !!(await c.seen()).needPill, 15000);
      await c.idle(); await c.openNeed();
    },
    expect: async (c, seen) => want(!!seen.dock && inc(seen.dock.text, c.t("ui.next.act.changes")), "the independent report has no send-back action"),
    needs: 1,
  },
  {
    name: "independent report review ends on acceptance",
    act: async c => { await c.dockButton(c.t("ui.next.act.accept")); await until(c.page, async () => !(await c.seen()).dock, 10000); await c.page.waitForTimeout(800); },
    expect: async (_c, seen) => want(!seen.needPill && !seen.dock, "the reviewed report is still pending"),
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
    // INV-2773: All work's "Waiting on you" is what waits on the person looking, as /api/v1's waitsOnMe says — a result to
    // confirm included — read off what needs them; work that needs somebody else is never in it.
    name: "All work: the result to confirm is under Waiting on you, and that section is exactly the work that waits on the person",
    act: async c => {
      const mine = (await c.get("/api/attention")).mine ?? [];
      c.owedWork = [...new Set(mine.flatMap(item => [item.ref, ...(item.tasks ?? [])]))];
      await c.open();
      await c.page.locator('[data-nav="work"]').click();
      await c.page.locator("#view [data-work]").first().waitFor({ state: "visible", timeout: 10000 });
      c.workSections = await c.page.evaluate(() => {
        const sections = {};
        let at = "";
        for (const node of document.querySelectorAll("#view .list > *")) {
          if (node.matches("h2.group")) { at = node.textContent || ""; sections[at] = []; } else if (node.dataset.work) sections[at].push(node.dataset.work);
        }
        return sections;
      });
      await c.open(); await c.openNeed();
    },
    expect: async c => {
      const you = c.workSections[c.t("ui.next.group.you")] ?? [], listed = Object.values(c.workSections).flat(), owed = c.owedWork.filter(id => listed.includes(id)).sort();
      return [
        ...want(you.includes(c.result), `the result to confirm is not under "${c.t("ui.next.group.you")}": ${JSON.stringify(c.workSections)}`),
        ...want(JSON.stringify([...you].sort()) === JSON.stringify(owed), `"${c.t("ui.next.group.you")}" is not the work that waits on the person (${JSON.stringify(owed)}): ${JSON.stringify(c.workSections)}`),
      ];
    },
    needs: 1,
  },
  {
    name: "sent back with a reason: the agent gets a turn and delivers again",
    act: async c => {
      await c.dockButton(c.t("ui.next.act.changes")); await c.page.fill("#need-focus textarea", c.w.sendBack);
      // Something else is sent meanwhile and the page is drawn again: the note is still being written (INV-3550).
      await c.page.evaluate(async () => { await postJson("/api/agents/viewed", { id: chat.agentId, conversation: "main" }); render(); });
      c.noteKept = await c.page.locator("#need-focus textarea").inputValue(); await c.dockButton(c.t("ui.next.act.send"));
      await until(c.page, async () => !!(await c.seen()).needPill, 20000); await c.idle(); await c.openNeed();
      await until(c.page, async () => inc(((await c.seen()).dock?.all ?? ""), c.s.notesV2), 20000); await c.idle();
    },
    expect: async (c, seen) => {
      const turns = c.turns().filter(([said]) => said.includes(c.w.sendBack)).length;
      return [...want(c.noteKept === c.w.sendBack, `what was being written was emptied when something else was sent: "${c.noteKept}"`), ...want(turns >= 1, "the agent was not woken by the send-back"), ...want(!!seen.dock && inc(seen.dock.all, c.s.notesV2), `the second result is not on the card: ${JSON.stringify(seen.dock?.all)}`),
        ...want(has(seen.bubbles.map(b => b.text), c.w.sendBack) || has(seen.receipts, c.w.sendBack), `the reason "${c.w.sendBack}" is nowhere in the thread`)];
    },
    said: c => c.w.sendBack,
    needs: 1,
  },
  {
    // INV-2740: a revision was a second entry with the same name, the panel's files only downloaded (nothing visible in the
    // desktop app), and the submission's evidence line was an absolute path drawn as a file that opened nothing.
    name: "the notes delivered twice are one file on the work's panel with two versions, opened in place, with no sandbox path",
    act: async c => {
      await c.openNeed(); await c.page.locator("#need-focus button.elsewhere").first().click({ timeout: 5000 });
      const entries = c.page.locator("#panel-inner .delivered");
      await entries.first().waitFor({ state: "visible", timeout: 10000 });
      c.notesEntries = await entries.count(); c.notesVersions = await c.page.locator("#panel-inner .delivered .version").count();
      c.panelText = await c.page.locator("#panel-inner").innerText();
      await c.page.locator("#panel-inner .delivered button.file").first().click();
      const shown = c.page.locator("#panel-inner .delivered .preview");
      await shown.first().waitFor({ state: "visible", timeout: 5000 });
      await c.page.evaluate(() => render()); // a chat redraw must leave the open work-panel preview where it was pressed
      const previewText = () => shown.evaluateAll(nodes => nodes[0]?.innerText ?? "");
      await until(c.page, async () => inc(await previewText(), c.s.notesV2), 10000);
      c.notesPreview = await previewText();
      c.notesDownloads = await entries.locator("a[download]:visible").count();
      const panel = c.page.locator("#panel-inner"), reader = c.page.locator(".delivery-reader");
      const pinnedDownload = node => {
        const link = node.querySelector(".delivery-bar a[download]");
        if (!link) return null;
        const r = link.getBoundingClientRect();
        return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === link ? link.href : null;
      };
      const article = shown.locator(".report");
      c.notesContinuous = await article.evaluate(node => node.clientHeight > innerHeight && node.scrollHeight <= node.clientHeight + 1);
      c.codeContinuous = await article.locator("pre").evaluate(node => node.clientHeight > 320 && node.scrollHeight <= node.clientHeight + 1);
      await article.locator("p").nth(32).scrollIntoViewIfNeeded();
      const scroll = node => node.scrollTop;
      const downloadHref = await shown.evaluate(pinnedDownload);
      const position = await panel.evaluate(scroll);
      await shown.getByRole("button", { name: c.t("ui.next.delivered.expand") }).click();
      const first = node => {
        const top = node.querySelector(".delivery-bar").getBoundingClientRect().bottom;
        return Array.from(node.querySelectorAll(".report p")).find(p => p.getBoundingClientRect().bottom > top)?.textContent;
      };
      const start = await reader.evaluate(scroll);
      c.notesExpanded = start > 0 && await reader.evaluate(first) === await shown.evaluate(first)
        && await reader.evaluate(node => node.clientHeight > innerHeight * .85 && node.clientWidth > innerWidth * .9);
      await c.page.keyboard.press("PageDown");
      await until(c.page, async () => await reader.evaluate(scroll) > start + 200, 3000);
      await c.page.waitForTimeout(250);
      const passage = await reader.evaluate(first);
      c.pinnedDownload = !!downloadHref && await reader.evaluate(pinnedDownload) === downloadHref;
      c.notesIsolated = await reader.evaluate(scroll) > start && await panel.evaluate(scroll) === position;
      await c.page.keyboard.press("Escape");
      await reader.waitFor({ state: "detached", timeout: 3000 });
      c.notesReturned = !!passage && await shown.evaluate(first) === passage && await panel.evaluate(scroll) > position;
      await shown.locator(".comment-toggle").click();
      c.notesComment = await shown.locator(".comment-lines").isVisible();
      await shown.locator(".comment-toggle").click();
      await c.page.locator("#panel-close").click();
      // Outside the panel, a plain text preview scrolls its own text node rather than Markdown blocks.
      c.textMapped = await c.page.evaluate(words => {
        const box = el("div", "preview"), text = el("pre", "", words);
        const save = el("a");
        save.setAttribute("download", "notes.txt");
        box.append(save, text);
        document.body.appendChild(box);
        try {
          text.scrollTop = text.scrollHeight / 4;
          const before = text.scrollTop;
          openDeliveryReader(text, box, "notes.txt");
          const dialog = document.querySelector(".delivery-reader");
          const start = dialog.scrollTop, dialogHeight = dialog.scrollHeight;
          dialog.scrollTop = dialog.scrollHeight / 2;
          dialog.querySelector("button").click();
          return before > 0 && Math.abs(start / dialogHeight - .25) < .03 && Math.abs(text.scrollTop / text.scrollHeight - .5) < .03;
        } finally { box.remove(); }
      }, c.notesPreview);
    },
    expect: async c => [...want(c.notesEntries === 1, `${c.notesEntries} entries on the panel for the notes delivered twice, not 1`),
      ...want(c.pinnedDownload, "the same download must stay within reach in both reading toolbars"),
      ...want(c.notesDownloads === 1, "the preview should keep one visible download for the latest file"),
      ...want(c.notesContinuous, "the panel still scrolls inside the document"),
      ...want(c.codeContinuous, "a fenced code block trapped vertical scrolling"),
      ...want(c.textMapped, "a plain text preview lost its scroll offset going into or out of the reader"),
      ...want(c.notesExpanded, "the reader did not expand at the current passage"),
      ...want(c.notesIsolated, "PageDown should scroll only the reader"),
      ...want(c.notesReturned && c.notesComment, "Escape must restore the passage and leave comments available"),
      ...want(c.notesVersions === 2, `${c.notesVersions} versions listed under the notes, not 2`),
      ...want(!c.panelText.includes("/home/box/work"), `the panel shows a sandbox path: "${c.panelText.slice(Math.max(0, c.panelText.indexOf("/home/box/work") - 40), c.panelText.indexOf("/home/box/work") + 60)}"`),
      ...want(inc(c.notesPreview, c.s.notesV2), `pressing the notes did not show the newest notes in place: ${JSON.stringify(c.notesPreview)}`)],
    needs: 1,
  },
  {
    // INV-3303: the folded line of work says how much work it was and opens on it; a delivered file is a line of its own that
    // opens that file. Walked where the notes were just delivered twice under one name: each line opens its own version.
    name: "a fold says how many steps, gathers a run of looking, stays open across a redraw, and keeps a call to remember as a step; the two delivered notes are two lines, each opening its own version",
    act: async c => {
      await c.open();
      await c.send(c.w.foldWalk); await c.idle();
      const thread = c.page.locator("#view .thread");
      const fold = thread.locator(":scope > details.fold").filter({ hasText: "walk fold fact" }).last();
      await fold.waitFor({ state: "attached", timeout: 10000 });
      c.foldLine = await fold.locator(":scope > summary").innerText();
      await fold.locator(":scope > summary").click();
      const group = fold.locator(".fold-group");
      if (!await group.count()) throw new Error("no run of looking was gathered: " + await c.page.evaluate(() => JSON.stringify((chat.entries || []).filter(entry => entry.kind === "tools").slice(-2).map(entry => (entry.tools || []).map(tool => [tool.name, !!tool.isError, String(tool.result || "").slice(0, 90)])))));
      c.foldGroup = await group.locator(":scope > summary").innerText();
      await group.locator(":scope > summary").click();
      c.foldGroupSteps = await group.locator(":scope > ul > li").count();
      c.foldNoteAsStep = await fold.locator(":scope > ul > li").filter({ hasText: "walk fold fact" }).count();
      c.foldNoteAsLine = await thread.locator(".made-row").filter({ hasText: "walk fold fact" }).count();
      await c.page.evaluate(() => render());
      c.foldKeptOpen = await fold.evaluate(node => node.open) && await group.evaluate(node => node.open);
      // INV-2821: reading inside the open fold when the page draws again — a read of the record, as an event's end makes — the
      // person stays on the step they were reading and is not made to follow the end. A short window, so the fold can be read
      // with more below it.
      const size = c.page.viewportSize();
      // Measure and scroll in the same compact composer layout (<= 500px).
      const shortHeight = 460;
      await c.page.setViewportSize({ width: size.width, height: shortHeight });
      try {
        const place = () => c.page.evaluate(key => {
          const view = document.getElementById("view"), node = [...view.querySelectorAll(".thread > details.fold")].find(one => one.dataset.foldKey === key);
          return node ? { top: Math.round(node.getBoundingClientRect().top - view.getBoundingClientRect().top), open: node.open, mode: chatScroll.mode, folds: view.querySelectorAll(".thread > details.fold[open]").length } : null;
        }, c.foldKey);
        c.foldKey = await fold.evaluate(node => node.dataset.foldKey);
        // As short as it takes for the view to stop 40 px into the fold with room below it to be reading, not at the end.
        const room = await c.page.evaluate(async key => {
          await document.fonts.ready;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const view = document.getElementById("view"), node = [...view.querySelectorAll(".thread > details.fold")].find(one => one.dataset.foldKey === key);
          const below = view.scrollHeight - (view.scrollTop + node.getBoundingClientRect().top - view.getBoundingClientRect().top);
          return below - 40 - 160 - view.clientHeight;
        }, c.foldKey);
        if (room < 0) await c.page.setViewportSize({ width: size.width, height: Math.max(320, Math.floor(shortHeight + room)) });
        await c.page.waitForTimeout(100);
        await c.page.evaluate(key => {
          const view = document.getElementById("view"), node = [...view.querySelectorAll(".thread > details.fold")].find(one => one.dataset.foldKey === key);
          view.scrollTop += node.getBoundingClientRect().top - view.getBoundingClientRect().top + 40; // its line just above the top edge
          view.dispatchEvent(new Event("scroll"));
        }, c.foldKey);
        await c.page.waitForTimeout(100);
        c.foldReadBefore = await place();
        await c.page.evaluate(() => { loadThread(); });
        await until(c.page, () => c.page.evaluate(() => !chat.loading), 10000, 50);
        await c.page.waitForTimeout(300);
        c.foldReadAfter = await place();
      } finally {
        await c.page.setViewportSize(size);
        await c.page.evaluate(() => scrollToEnd(document.getElementById("view"))); // the steps after read the end, as before
      }
      // The two deliveries of one file, each a line at its time.
      const made = thread.locator(".made-row[data-delivered]");
      c.madeLines = await made.count();
      const shown = c.page.locator("#screen-body .preview");
      await made.nth(0).click();
      await until(c.page, async () => (await shown.count()) === 1 && inc(await shown.first().innerText(), c.s.notesV1), 10000, 100); // its content is read after the line is pressed
      c.madeFirst = await shown.first().innerText();
      await made.nth(1).click();
      await until(c.page, async () => (await shown.count()) === 2 && inc((await shown.allInnerTexts()).join(" | "), c.s.notesV2), 10000, 100);
      c.madeBoth = (await shown.allInnerTexts()).join(" | ");
      await c.page.locator("#screen-close").click();
    },
    expect: async c => [
      ...want(inc(c.foldLine, c.t("ui.next.chat.steps", { n: 5 })), `the fold's line does not say its five steps: "${c.foldLine}"`),
      ...want(sq(c.foldGroup) === sq(c.t("ui.next.chat.looked", { n: 4 })) && c.foldGroupSteps === 4, `four steps that only look are not one line that opens on the four: "${c.foldGroup}" / ${c.foldGroupSteps}`),
      ...want(c.foldNoteAsStep === 1 && c.foldNoteAsLine === 0, `a call to remember is not a step in the fold, or is drawn as a line saying it was remembered: ${c.foldNoteAsStep} / ${c.foldNoteAsLine}`),
      ...want(c.foldKeptOpen === true, "what was opened in the fold closed when the page redrew"),
      ...want(c.foldReadBefore?.mode === "reading" && c.foldReadBefore.top < 0, `the walk could not read inside the open fold with more below it: ${JSON.stringify(c.foldReadBefore)}`),
      ...want(!!c.foldReadAfter && c.foldReadAfter.open && c.foldReadAfter.mode === "reading" && Math.abs(c.foldReadAfter.top - c.foldReadBefore?.top) <= 2
        && c.foldReadAfter.folds === c.foldReadBefore?.folds, `reading inside the open fold, a redraw moved the reader or made them follow the end: before ${JSON.stringify(c.foldReadBefore)}, after ${JSON.stringify(c.foldReadAfter)}`),
      ...want(c.madeLines === 2, `${c.madeLines} lines for the notes delivered twice, not 2`),
      ...want(inc(c.madeFirst, c.s.notesV1) && !inc(c.madeFirst, c.s.notesV2), `the first delivery's line did not open the first version: "${c.madeFirst}"`),
      ...want(inc(c.madeBoth, c.s.notesV1) && inc(c.madeBoth, c.s.notesV2), `the second delivery's line did not open the second version beside the first: "${c.madeBoth}"`),
    ],
    needs: 1, // the notes still wait to be looked at
  },
  {
    // INV-2742: the process was an open list of up to twelve raw calls ("write_file /home/box/work/notes.md", "Tasks update").
    name: "the work's process is one folded line; opened, it says what was done in words, not the calls",
    act: async c => {
      await c.openNeed(); await c.page.locator("#need-focus button.elsewhere").first().click({ timeout: 5000 });
      const fold = c.page.locator("#panel-inner details.process");
      await fold.waitFor({ state: "attached", timeout: 10000 });
      c.processSummary = await fold.locator("summary").innerText();
      c.processListShown = await fold.locator("ul.steps").isVisible();
      await fold.locator("summary").click();
      await fold.locator("ul.steps").waitFor({ state: "visible", timeout: 5000 });
      c.processLines = await fold.locator("ul.steps li .what").allInnerTexts();
      await c.page.locator("#panel-close").click();
    },
    expect: async c => {
      const wrote = c.lang === "zh" ? "写入文件 notes.md" : "writing notes.md", raw = c.processLines.filter(line => /write_file|DeliverFile|Tasks |\/home\/box/.test(line));
      return [...want(!c.processListShown, "the process list was open before the person opened it"),
        ...want(/\d/.test(c.processSummary) && inc(c.processSummary, c.t("ui.next.panel.processSteps", { n: "" }).trim()), `the folded process does not say how many steps: ${JSON.stringify(c.processSummary)}`),
        ...want(has(c.processLines, wrote), `opened, the process does not say "${wrote}": ${JSON.stringify(c.processLines)}`),
        ...want(raw.length === 0, `the process shows raw calls outside diagnostics: ${JSON.stringify(raw)}`)];
    },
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
      c.failedTranscriptReads = 0; c.failTranscriptReads = true; c.recoveryPromptPosts = 0;
      const failTranscript = async route => {
        const request = new URL(route.request().url());
        if (c.failTranscriptReads && c.failedTranscriptReads === 0 && request.pathname === "/api/transcript" && request.searchParams.get("agent") === c.meta.agent && request.searchParams.get("conversation") === "main" && request.searchParams.get("unread") === "1" && request.searchParams.get("sync") === "1") {
          c.failedTranscriptReads++;
          await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "synthetic transcript read failure" }) });
        } else await route.continue();
      };
      const notePrompt = request => { const url = new URL(request.url()); if (request.method() === "POST" && url.pathname === "/api/prompt") c.recoveryPromptPosts++; };
      await c.page.route("**/api/transcript**", failTranscript); c.page.on("request", notePrompt);
      try {
        await c.idle(); c.failTranscriptReads = false;
        await until(c.page, async () => (await c.seen()).unread === 0, 30000); await c.idle();
      } finally { c.failTranscriptReads = false; c.page.off("request", notePrompt); await c.page.unroute("**/api/transcript**", failTranscript); }
    },
    expect: async (c, seen) => [...want(seen.unread === 0, `${seen.unread} mark(s) left`), ...want(inc(seen.visible, c.s.queuedDone), `no "${c.s.queuedDone}"`),
      ...want(seen.bubbles.filter(b => b.text === c.w.queued1 || b.text === c.w.queued2).map(b => b.text).join("\n") === [c.w.queued1, c.w.queued2].join("\n"),
        "queued messages must remain two separate bubbles in order, each shown once"),
      ...want(c.failedTranscriptReads > 0, "the synthetic transcript read failure was not exercised"), ...want(c.recoveryPromptPosts === 0, `${c.recoveryPromptPosts} prompt(s) were resubmitted during transcript recovery`)],
    reload: "after both queued messages were taken in as separate bubbles",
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
        if (!await until(c.page, async () => (await actions.count()) === 2, 3000, 50)) throw new Error("the two queued messages did not both offer to send all now");
        c.sendNowMarksFit = await c.page.locator(".unread-mark").evaluateAll(marks => marks.length === 2 && marks.every(mark => {
          const { left, right } = mark.getBoundingClientRect();
          return left >= 0 && right <= document.documentElement.clientWidth;
        }));
        // Measured in the page in one go: the list is redrawn as the turn moves, and a handle resolved before a redraw measured nothing.
        c.sendNowTarget = await c.page.evaluate(() => [...document.querySelectorAll(".unread-mark .send-now")].at(-1)?.getBoundingClientRect().height ?? 0);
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
        // The step it waits on ends only now, after the press and its named wait were seen (the fixture holds it, INV-3384).
        await fetch(`${c.meta.model}/walk/release-annual-read`, { method: "POST" });
        await until(c.page, async () => (await c.seen()).unread === 0, 10000, 50);
        await c.idle();
      } finally {
        await fetch(`${c.meta.model}/walk/release-annual-read`, { method: "POST" }).catch(() => {});
        await c.page.setViewportSize(viewport);
      }
    },
    expect: async (c, seen) => {
      const bubbles = seen.bubbles.map(bubble => bubble.text);
      const first = bubbles.indexOf(c.w.sendNowFirst), second = bubbles.indexOf(c.w.sendNowSecond);
      return [
        ...want(!!c.sendNowWaiting, "the press did not immediately name the step it is waiting for"),
        ...want(c.sendNowDisabled, "the pending action looks enabled"),
        ...want(c.sendNowTarget >= 24, `the 320px Send now action is ${c.sendNowTarget}px high, under 24`),
        ...want(c.sendNowInset > 0, `the 320px waiting line has no inset (${c.sendNowInset})`),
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
      let transcriptReads = 0, transcriptReadsInFlight = 0;
      const pattern = "**/api/transcript?**", delayed = async route => {
        transcriptReadsInFlight++;
        try {
          const response = await route.fetch(); transcriptReads++;
          await c.page.waitForTimeout(250); await route.fulfill({ response });
        } finally { transcriptReadsInFlight--; }
      };
      await c.page.route(pattern, delayed);
      try {
        await c.send(c.w.streamed);
        await until(c.page, async () => inc((await c.seen()).visible, c.s.streamB), 20000, 50);
        const accepted = c.page.waitForResponse(response => new URL(response.url()).pathname === "/api/prompt" && response.request().method() === "POST");
        await c.send(c.w.midway); c.midwayAcceptedAt = (await (await accepted).json()).at;
        await until(c.page, async () => (await c.seen()).messageTimes.some(time => time.text.includes(c.w.midway)), 10000, 50);
        const summary = c.page.locator(".msg-me").filter({ hasText: c.w.midway }).last().locator("details.msg-time > summary");
        const opened = async () => {
          const time = (await c.seen()).messageTimes.find(item => item.text.includes(c.w.midway));
          return !!time?.open && time.exactVisible === time.exact;
        };
        const closed = async () => !(await c.seen()).messageTimes.find(item => item.text.includes(c.w.midway))?.open;
        await summary.focus(); await c.page.keyboard.press("Enter");
        c.exactTimeKeyboard = await until(c.page, opened, 5000, 50);
        await summary.press("Enter"); await until(c.page, closed, 5000, 50);
        await summary.click();
        c.exactTimePointer = await until(c.page, opened, 5000, 50);
        await until(c.page, async () => (await c.seen()).unread > 0, 5000, 50);
        await until(c.page, () => transcriptReadsInFlight === 0, 5000, 50);
        await c.page.waitForTimeout(300);
        const readsBeforeRetry = transcriptReads, focusedSummary = await summary.elementHandle();
        await summary.focus();
        await until(c.page, () => transcriptReads > readsBeforeRetry, 5000, 50);
        c.queuedSummaryReplaced = !!focusedSummary && await until(c.page, () => focusedSummary.evaluate(node => !node.isConnected), 5000, 50);
        // Read in one pass with the bubble found there and then: redraws come in bursts, and a node found in one call and
        // asked in the next may be the one a redraw just replaced, which never has focus (INV-2681).
        const refreshed = (await c.seen()).messageTimes.find(item => item.text.includes(c.w.midway));
        c.queuedFocusPreserved = !!refreshed?.focused; c.queuedDisclosureOpen = !!refreshed?.open;
        if (focusedSummary) await focusedSummary.dispose();
        const beforeTurnEnds = await c.seen(), timeFor = text => beforeTurnEnds.messageTimes.find(time => time.text.includes(text));
        c.midwayTime = timeFor(c.w.midway); c.streamATime = timeFor(c.s.streamA);
        c.orders = { sent: placed(c, beforeTurnEnds) };
        // Taken in, the message is drawn from the record and no longer from the queue: the same message, its time as the person left it (INV-2681).
        let takenIn;
        await until(c.page, async () => { takenIn = await c.seen(); return takenIn.unread === 0; }, 20000, 50); c.orders["taken in"] = placed(c, takenIn);
        const takenInTime = takenIn.messageTimes.find(item => item.text.includes(c.w.midway));
        c.takenInFocusPreserved = !!takenInTime?.focused; c.takenInDisclosureOpen = !!takenInTime?.open;
        await c.idle();
        const afterTurn = await c.seen();
        c.orders["turn ended"] = placed(c, afterTurn);
        c.midwayTimeAfterTurn = afterTurn.messageTimes.find(time => time.text.includes(c.w.midway));
        const viewport = c.page.viewportSize();
        const outgoingTime = c.page.locator(".thread .msg-me").filter({ hasText: c.w.midway }).last().locator("details.msg-time");
        const assistantTime = c.page.locator(".thread .msg").filter({ hasText: c.s.midwayDone }).last().locator("details.msg-time");
        const assistantSummary = assistantTime.locator("summary");
        await c.page.setViewportSize({ width: 320, height: viewport.height });
        try {
          c.consecutiveDisclosureLowerInitiallyOpen = await assistantTime.evaluate(node => node.open);
          if (c.consecutiveDisclosureLowerInitiallyOpen) {
            await assistantSummary.click();
            await until(c.page, () => assistantTime.evaluate(node => !node.open), 5000, 50);
          }
          const outgoingSummary = outgoingTime.locator("summary");
          await outgoingSummary.focus();
          c.consecutiveUpperFocused = await outgoingSummary.evaluate(node => document.activeElement === node);
          if (await outgoingTime.evaluate(node => node.open)) {
            await outgoingSummary.press("Enter");
            await until(c.page, () => outgoingTime.evaluate(node => !node.open), 5000, 50);
          }
          await outgoingSummary.press("Enter");
          c.consecutiveDisclosureUpperOpen = await until(c.page, () => outgoingTime.evaluate(node => node.open), 5000, 50);
          const reply = assistantTime.locator("..");
          await reply.focus();
          c.groupedTime = !await assistantSummary.isVisible();
          await reply.locator(".msg-clock").press("Enter");
          c.exactShown = await assistantTime.locator(".msg-time-exact").isVisible();
          await assistantSummary.scrollIntoViewIfNeeded();
          const target = await assistantSummary.evaluate(node => {
            const rect = node.getBoundingClientRect();
            const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2, hit = document.elementFromPoint(x, y);
            return { x, y, top: rect.top + window.scrollY, hit: hit ? hit.tagName.toLowerCase() + "." + String(hit.className) : "none" };
          });
          await c.page.mouse.click(target.x, target.y);
          c.consecutiveDisclosureLowerClosed = await until(c.page, () => assistantTime.evaluate(node => !node.open), 5000, 50);
          c.consecutiveDisclosureTargetHit = target.hit;
          c.consecutiveDisclosureActive = await c.page.evaluate(() => {
            const node = document.activeElement;
            return node ? node.tagName.toLowerCase() + "." + String(node.className) : "none";
          });
          await reply.locator(".msg-clock").press("Enter");
          const afterDisclosure = await assistantTime.evaluate(node => {
            const rect = node.querySelector("summary").getBoundingClientRect();
            return { open: node.open, top: rect.top + window.scrollY };
          });
          c.consecutiveDisclosureShift = afterDisclosure.top - target.top;
          c.consecutiveDisclosureStable = c.consecutiveDisclosureUpperOpen && c.consecutiveDisclosureLowerClosed && Math.abs(c.consecutiveDisclosureShift) < 1;
        } finally { await c.page.setViewportSize(viewport); }
      } finally { await c.page.unroute(pattern, delayed); }
    },
    expect: async (c, seen) => {
      const afterReload = text => seen.messageTimes.find(time => time.text.includes(text));
      const userTime = afterReload(c.w.midway), assistantTime = afterReload(c.s.streamA);
      return [
        ...Object.entries({ ...c.orders, now: placed(c, seen) }).flatMap(([when, order]) =>
          want(order === "A B P", `${when}: the agent's two lines and the person's message are "${order}", not "A B P" (A, B: what the agent said first; P: the person; -: not shown)`)),
        ...want(c.midwayAcceptedAt && c.midwayTime?.datetime === c.midwayAcceptedAt, "the queued user bubble does not use the host admission timestamp"),
        ...want(c.midwayTimeAfterTurn?.datetime === c.midwayAcceptedAt, "the queued user timestamp changed when its turn completed"),
        ...want(c.midwayTime?.label.includes(c.midwayTime?.exact || "") && !!c.midwayTime?.exact, "the user timestamp does not expose precise local time accessibly"),
        ...want(c.exactTimeKeyboard, "the exact local time could not be opened with the keyboard"),
        ...want(c.exactTimePointer, "the exact local time could not be opened by pointer"),
        ...want(c.queuedSummaryReplaced, "the queued-message transcript refresh did not redraw the focused timestamp disclosure"),
        ...want(c.queuedFocusPreserved, "the queued-message transcript refresh moved keyboard focus off its timestamp disclosure"),
        ...want(c.queuedDisclosureOpen, "the queued-message transcript refresh closed its focused timestamp disclosure"),
        ...want(c.takenInFocusPreserved, "keyboard focus left the message's timestamp disclosure when the turn took the message in"),
        ...want(c.takenInDisclosureOpen, "the message's opened timestamp disclosure closed when the turn took the message in"),
        ...want(c.groupedTime && c.exactShown, "reply must keep exact time behind its action"),
        ...want(c.consecutiveDisclosureStable, "opening the lower assistant timestamp moved its target when the outgoing timestamp lost focus (focused: " + c.consecutiveUpperFocused + ", upper: " + c.consecutiveDisclosureUpperOpen + ", lower: " + c.consecutiveDisclosureLowerClosed + ", initially open: " + c.consecutiveDisclosureLowerInitiallyOpen + ", shift: " + c.consecutiveDisclosureShift + "px, hit: " + c.consecutiveDisclosureTargetHit + ", active: " + c.consecutiveDisclosureActive + ")"),
        ...want(userTime?.datetime === c.midwayAcceptedAt, "the queued user timestamp changed after reload"),
        ...want(!!c.streamATime?.datetime && assistantTime?.datetime === c.streamATime.datetime, "the live assistant timestamp did not survive transcript reload"),
      ];
    },
    needs: 0,
    reload: "once the turn has ended",
  },
  {
    // INV-2821: the first words the agent streams while the person's message is still being sent — accepted and shown, but not
    // in the record the page has read — came in under that message, and swapped above it at the next whole redraw. Caught here
    // the way it happens: the read made right after the send was taken a moment before the host wrote the message down.
    name: "words streamed while a message is still being sent come above it, where the whole page puts them",
    act: async c => {
      let early = false; // while set, every read is one taken before the host wrote the message down
      const pattern = "**/api/transcript?**", early1 = async route => {
        if (!early) { await route.continue(); return; }
        const response = await route.fetch(), body = await response.json(), drop = sq(c.w.midwayLive);
        const strip = value => Array.isArray(value) ? value.filter(item => !(item && item.role === "user" && sq(item.text).includes(drop))).map(strip)
          : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, strip(item)])) : value;
        await route.fulfill({ response, json: strip(body) });
      };
      await c.page.route(pattern, early1);
      try {
        // Its words told once more (counted on the page: the walk's earlier Tell said them too), then words streamed before a step.
        const told = async () => sq((await c.seen()).visible).split(sq(c.s.streamB)).length - 1, before = await told();
        await c.send(c.w.streamedLive);
        await until(c.page, async () => (await told()) > before, 20000, 50);
        await c.page.waitForTimeout(1200); // into the round that streams: a message sent before it would be that round's to answer
        // Where the first words land, read in the frame they are put in: a whole redraw a moment later puts them right either way.
        await c.page.evaluate(words => {
          const text = node => (node.textContent || "").replace(/\s+/g, "");
          window.__walkFirstWords = null;
          const look = () => {
            const kids = [...document.querySelectorAll(".thread > *")], live = kids.findIndex(node => node.hasAttribute("data-live-bubble"));
            if (live >= 0) { window.__walkFirstWords = { live, sent: kids.findIndex(node => node.classList.contains("msg-me") && text(node).includes(words)), sending: (chat.unread || []).some(entry => entry.sending) }; return; }
            requestAnimationFrame(look);
          };
          look();
        }, sq(c.w.midwayLive));
        early = true;
        await c.send(c.w.midwayLive);
        await until(c.page, () => c.page.evaluate(() => !!window.__walkFirstWords), 20000, 30);
        c.sendingOrder = await c.page.evaluate(() => window.__walkFirstWords);
      } finally { early = false; await c.page.unroute(pattern, early1); await c.page.evaluate(() => loadThread()); }
      await c.idle();
    },
    expect: async c => [
      ...want(c.sendingOrder?.sending === true, "the message was no longer being sent when the words came: the walk did not catch the moment"),
      ...want(c.sendingOrder && c.sendingOrder.live >= 0 && c.sendingOrder.sent >= 0 && c.sendingOrder.live < c.sendingOrder.sent,
        `the first streamed words stand ${c.sendingOrder?.live < c.sendingOrder?.sent ? "above" : "below"} the message still being sent (${JSON.stringify(c.sendingOrder)}), not above it`),
    ],
    needs: 0,
  },
  {
    name: "Chinese bold with inline code ends at the sentence boundary while streaming and after reopening",
    act: async c => {
      await c.send(c.w.simulator);
      await c.page.locator(".thread [data-live-bubble]").filter({ hasText: "还需要接入" }).waitFor({ timeout: 10000 });
      c.liveBold = await simulatorBold(c.page, "[data-live-bubble]");
      await c.idle();
    },
    expect: async c => [
      ...want(c.liveBold, "the streamed sentence lost bold or exposed stars"),
      ...want(await simulatorBold(c.page, ".msg"), "the saved sentence lost bold or exposed stars"),
    ],
    needs: 0,
    reload: "after the simulator answer",
  },
  {
    // INV-2767: a turn's end took its words off the page before the record holding them was read again, so the redraw the
    // page's own refresh makes 400 ms on showed neither, and the answer vanished until the slow read came back.
    name: "on a slow server the agent's last words stay on the page from the turn's end until the record is read",
    act: async c => {
      const pattern = "**/api/transcript?**", slow = async route => { await c.page.waitForTimeout(700); await route.continue(); };
      await c.page.route(pattern, slow);
      try {
        // Every frame: whether the answer is in the thread, kept as the moments it came and went.
        await c.page.evaluate(words => {
          const seen = [];
          window.__walkAnswer = seen;
          let was = false;
          const look = () => {
            const now = (document.querySelector(".thread")?.innerText || "").replace(/\s+/g, "").includes(words);
            if (now !== was) { seen.push(now); was = now; }
            if (window.__walkAnswer === seen) requestAnimationFrame(look);
          };
          look();
        }, sq(c.s.slowDone));
        await c.send(c.w.slowRead); await c.idle();
        await until(c.page, async () => inc((await c.seen()).visible, c.s.slowDone), 5000, 50);
        await c.page.waitForTimeout(1000); // the refresh and the slow read have both landed
        c.answerSeen = await c.page.evaluate(() => { const seen = window.__walkAnswer; window.__walkAnswer = null; return seen; });
        c.answerCount = await c.page.evaluate(words => (document.querySelector(".thread")?.innerText || "").replace(/\s+/g, "").split(words).length - 1, sq(c.s.slowDone));
      } finally { await c.page.unroute(pattern, slow); }
    },
    expect: async c => [
      ...want(c.answerSeen?.[0] === true, `the answer "${c.s.slowDone}" was never drawn`),
      ...want(c.answerSeen?.length === 1, `the answer left the thread after it was drawn (drawn, gone: ${JSON.stringify(c.answerSeen)})`),
      ...want(c.answerCount === 1, `the answer "${c.s.slowDone}" is in the thread ${c.answerCount} times, not once`),
    ],
    needs: 0,
  },
  {
    // INV-2771: a turn with N narrated tool calls produces 0 intermediate assistant bubbles, 1 closing assistant message,
    // and preserves Tell as its own bubble; intermediate narration stays inside the expandable steps fold.
    name: "a turn with several narrated tool calls renders one closing assistant message plus Tell; intermediate narration stays in the steps fold",
    act: async c => {
      c.multiStepBefore = await c.page.locator(".thread .msg").count();
      await c.send(c.w.multiStep);
      await c.idle();
    },
    expect: async (c, seen) => {
      const readBubbles = await c.page.evaluate(after => {
        const nodes = [...document.querySelectorAll(".thread .msg")];
        const clean = node => {
          const copy = node.cloneNode(true);
          for (const n of copy.querySelectorAll(".msg-tools, .msg-time, .why")) n.remove();
          return (copy.textContent || "").replace(/\s+/g, " ").trim();
        };
        return nodes.slice(after).map(clean);
      }, c.multiStepBefore);
      const foldTexts = await c.page.evaluate(() => [...document.querySelectorAll(".thread details.fold")].map(node => (node.textContent || "").replace(/\s+/g, " ").trim()));
      const notes = [c.s.multiStepNote2, c.s.multiStepNote3];
      return [
        ...want(readBubbles.length === 3, `expected 3 assistant bubbles (opening + Tell + closing reply), saw ${readBubbles.length}: ${JSON.stringify(readBubbles)}`),
        ...want(has(readBubbles, c.s.multiStepNote1), `opening reply "${c.s.multiStepNote1}" missing: ${JSON.stringify(readBubbles)}`),
        ...want(has(readBubbles, c.s.multiStepTell), `Tell bubble "${c.s.multiStepTell}" missing: ${JSON.stringify(readBubbles)}`),
        ...want(has(readBubbles, c.s.multiStepDone), `closing reply "${c.s.multiStepDone}" missing: ${JSON.stringify(readBubbles)}`),
        ...notes.flatMap(note => want(!has(readBubbles, note) && !inc(seen.visible, note), `intermediate narration "${note}" leaked into a visible bubble`)),
        ...notes.flatMap(note => want(has(foldTexts, note), `intermediate narration "${note}" missing from the steps fold`)),
      ];
    },
    needs: 0,
    reload: "after the multi-step turn",
  },
  {
    // INV-4030: Copy showed only under the pointer, on every part of a reply, and took that part alone: the end of a
    // three-part reply copied its last line.
    name: "the end of a reply shows Copy without the pointer on it, and Copy there takes the whole reply",
    act: async c => {
      await c.page.mouse.move(2, 2); // nowhere near the thread: nothing is hovered
      await c.page.evaluate(() => { window.__walkCopied = []; navigator.clipboard.writeText = text => { window.__walkCopied.push(text); return Promise.resolve(); }; });
      c.replyTools = await c.page.evaluate(() => [...document.querySelectorAll(".thread .msg")].slice(-3).map(node => {
        const tools = node.querySelector(":scope > .msg-tools"), copy = tools?.querySelector("[data-copy]");
        return { end: node.dataset.replyEnd === "1", shown: !!tools && getComputedStyle(tools).visibility === "visible", label: copy?.textContent ?? "" };
      }));
      if (process.env.WALK_SHOTS) await c.page.screenshot({ path: `${process.env.WALK_SHOTS}/${c.lang}-reply-copy.png` });
      await c.page.locator(".thread .msg[data-reply-end] > .msg-tools [data-copy]").last().click();
      c.replyCopied = await c.page.evaluate(() => window.__walkCopied);
    },
    expect: async c => {
      const [first, middle, last] = c.replyTools, copied = c.replyCopied?.[0] ?? "";
      return [
        ...want(c.replyTools.length === 3 && last.end && last.shown, `the end of the reply does not show its actions without hover: ${JSON.stringify(c.replyTools)}`),
        ...want(last?.label === c.t("ui.next.msg.copy"), `the end of the reply offers "${last?.label}", not "${c.t("ui.next.msg.copy")}"`),
        ...[first, middle].flatMap(part => want(!!part && !part.end && !part.shown && part.label === c.t("ui.next.msg.copyPart"), `a part before the end shows its actions unhovered, or does not say it copies one part: ${JSON.stringify(part)}`)),
        ...want(c.replyCopied?.length === 1, `one press copied ${c.replyCopied?.length} times`),
        ...[c.s.multiStepNote1, c.s.multiStepTell, c.s.multiStepDone].flatMap(words => want(inc(copied, words), `the copied reply lacks "${words}": ${JSON.stringify(copied)}`)),
      ];
    },
    needs: 0,
  },
  {
    // INV-4031: a long paste (a whole reply, once Copy takes one) filled the box, and the person's own sentence was lost in it.
    name: "long texts pasted into the box are held as pieces beside the words, one is removed alone, and the rest is sent whole",
    act: async c => {
      const line = n => (c.lang === "zh" ? `第 ${n} 行：复制来的内容，原样保留。` : `Line ${n}: copied text, kept as it is.`);
      c.pastedLong = Array.from({ length: 30 }, (_, n) => line(n + 1)).join("\n");
      c.pastedWords = c.lang === "zh" ? "帮我压缩下面这段" : "Shorten the text below";
      await c.page.fill("#composer-text", c.pastedWords);
      c.pastedTaken = await c.page.evaluate(text => {
        const data = new DataTransfer(); data.setData("text/plain", text);
        return !document.getElementById("composer-text").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      }, c.pastedLong);
      const paste = text => c.page.evaluate(text => {
        const data = new DataTransfer(); data.setData("text/plain", text);
        return !document.getElementById("composer-text").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      }, text);
      // A second paste the person thinks better of: it is its own piece, and goes alone.
      c.pastedSecond = Array.from({ length: 22 }, (_, n) => line(n + 100)).join("\n");
      await paste(c.pastedSecond);
      const box = () => c.page.evaluate(() => {
        const held = document.getElementById("composer-pasted"), shown = [...held.querySelectorAll(".composer-pasted-piece")];
        return { words: document.getElementById("composer-text").value, shown: !held.hidden && held.getClientRects().length > 0, pieces: shown.map(piece => ({ says: piece.innerText, buttons: piece.querySelectorAll("button").length })) };
      });
      c.pastedTwo = await box();
      if (process.env.WALK_SHOTS) await c.page.screenshot({ path: `${process.env.WALK_SHOTS}/${c.lang}-pasted-piece.png` });
      await c.page.locator("#composer-pasted .composer-pasted-piece").nth(1).getByRole("button", { name: c.t("ui.next.pasted.remove") }).click();
      c.pastedBox = await box();
      const sent = c.page.waitForRequest(request => request.url().endsWith("/api/prompt") && request.method() === "POST");
      const key = await c.page.evaluate(() => chatComposer.key);
      await c.page.focus("#composer-text"); await c.page.keyboard.press("Enter");
      c.pastedSent = (await sent).postDataJSON().text;
      await until(c.page, () => c.page.evaluate(key => !chatComposer.pending.has(key), key), 15000, 25);
      await c.idle();
      c.pastedAfter = await c.page.evaluate(() => ({ words: document.getElementById("composer-text").value, hidden: document.getElementById("composer-pasted").hidden }));
    },
    said: c => c.pastedWords + "\n\n" + c.pastedLong,
    expect: async c => [
      ...want(c.pastedTaken, "the long paste was left to the browser: it would have filled the box"),
      ...want(c.pastedBox.words === c.pastedWords, `the box holds ${JSON.stringify(c.pastedBox.words)}, not the words typed`),
      ...want(c.pastedTwo.pieces.length === 2 && inc(c.pastedTwo.pieces[1].says, c.t("ui.next.pasted.size", { n: c.pastedSecond.length })), `two pastes are not two pieces: ${JSON.stringify(c.pastedTwo)}`),
      ...want(c.pastedBox.shown && c.pastedBox.pieces.length === 1 && c.pastedBox.pieces[0].buttons === 4 && inc(c.pastedBox.pieces[0].says, c.t("ui.next.pasted.size", { n: c.pastedLong.length })), `removing the second piece did not leave the first alone with its size and actions: ${JSON.stringify(c.pastedBox)}`),
      ...want(c.pastedSent === c.pastedWords + "\n\n" + c.pastedLong, `what was sent is not the words, a blank line and the piece to the letter: ${JSON.stringify(c.pastedSent)}`),
      ...want(c.pastedAfter.words === "" && c.pastedAfter.hidden, `after sending, the box still holds something: ${JSON.stringify(c.pastedAfter)}`),
    ],
    needs: 0,
  },
  {
    // Only the call that drew a card was read back, so a reload showed the card as first drawn, and a read after the turn emptied it.
    name: "a card the agent drew and then moved shows its latest step after a reload, with what the person typed on it",
    act: async c => {
      const { build } = await import("esbuild"), words = CARD[c.lang], pattern = "**/vendor/a2ui.js";
      // The cards' script is built, not committed, and a walk runs on a tree nobody built.
      const made = await build({ entryPoints: [new URL("../../src/web/a2ui-entry.ts", import.meta.url).pathname], bundle: true, format: "iife", platform: "browser", target: "es2022", write: false, logLevel: "warning" });
      const serve = route => route.fulfill({ contentType: "text/javascript", body: made.outputFiles[0].text });
      const card = c.page.locator(".thread .card-plain", { has: c.page.locator(".card-ui input") }).last(), field = card.locator("input").first();
      const seat = name => c.page.locator(".thread .card-ui").getByRole("button", { name, exact: true });
      const confirm = seat(words.aisle), size = c.page.viewportSize();
      const look = async () => ({
        entered: await field.inputValue({ timeout: 8000 }).catch(() => "(no field)"),
        confirm: await confirm.waitFor({ state: "visible", timeout: 8000 }).then(() => true, () => false),
        done: await card.locator(".lb-step-done").count(),
        text: await card.innerText().catch(() => ""),
      });
      await c.page.route(pattern, serve);
      try {
        await c.send(c.w.card); await c.idle();
        await field.fill(words.entered, { timeout: 8000 });
        // The answer has to be in and drawn before the look, or the look is at the card from before it.
        const read = c.page.waitForResponse(response => new URL(response.url()).pathname === "/api/transcript");
        await c.page.evaluate(() => loadThread());
        await (await read).finished();
        await c.page.waitForFunction(() => chat.loading === "", undefined, { timeout: 8000 });
        await c.page.waitForTimeout(100);
        c.cardRead = await look();
        await c.page.reload(); await c.idle();
        c.cardReloaded = await look();
        await c.page.setViewportSize({ width: 375, height: 812 });
        const choose = async (action, next) => {
          const name = words[action], button = seat(name);
          await button.waitFor({ state: "visible", timeout: 8000 });
          const bounds = await button.boundingBox();
          if (!bounds || bounds.x < 0 || bounds.x + bounds.width > 375) throw new Error("Clipped choice: " + name + " " + JSON.stringify(bounds));
          const sent = c.page.waitForResponse(r => new URL(r.url()).pathname === "/api/prompt", { timeout: 8000 });
          await button.click({ timeout: 8000 });
          const reply = await sent;
          if (!reply.ok()) throw new Error("Choice refused: " + reply.status() + " " + (await reply.text()).slice(0, 220));
          c.said.push(`[Action "${action}" on card walk-confirm]`);
          await seat(next).waitFor({ state: "visible", timeout: 10000 });
          await c.idle();
        };
        await choose("window", words.back);
        await choose("back", words.aisle);
        await choose("aisle", words.back);
        await c.page.reload(); await c.idle();
        const seats = c.page.locator(".thread .card-ui").filter({ has: c.page.getByRole("button", { name: words.back, exact: true }) });
        await seat(words.back).waitFor({ state: "visible", timeout: 8000 });
        c.seatRestored = await seats.count() === 1 && (await seats.innerText()).includes("✓ " + words.aisle);
        c.nameRestored = await field.inputValue({ timeout: 8000 });
        const download = async id => {
          await c.page.click("#thread-more");
          const saved = c.page.waitForEvent("download", { timeout: 8000 });
          await c.page.click(id);
          return readFileSync(await (await saved).path(), "utf8");
        };
        const latest = await download("#thread-export"), history = await download("#thread-history");
        const safe = doc => !doc.includes('[Action "') && !doc.includes(words.entered) && doc.includes(words.steps[0]) && doc.includes("✓ " + words.aisle);
        c.cardExport = safe(latest) && safe(history) && !latest.includes(words.window) && history.includes("✓ " + words.window);

      } finally {
        if (size) await c.page.setViewportSize(size);
        await c.page.unroute(pattern, serve);
      }
    },
    expect: async c => [
      ...want(c.cardExport, "Markdown lost the last seat, included drafts or protocol text, or did not distinguish history"),
      ...want(c.seatRestored, "the revised seat is missing or shown on more than one card"),
      ...want(c.nameRestored === CARD[c.lang].entered, "revising a seat lost the name on the other card"),
      ...[["after a read", c.cardRead], ["after a reload", c.cardReloaded]].flatMap(([when, seen]) => [
        ...want(seen.confirm, `${when} the shorthand confirmation button is missing`),
        ...want(seen.entered === CARD[c.lang].entered, `${when} the field holds "${seen.entered}", not what was typed`),
        ...want(seen.done === 1, `${when} ${seen.done} steps are done, not the one the agent finished: ${JSON.stringify(seen.text)}`),
      ]),
    ],
    needs: 0,
  },
  {
    name: "a private organisation skill draft has a clickable preview in the conversation",
    act: async c => {
      await c.send(c.w.skillPreview);
      await c.idle();
    },
    expect: async c => {
      const links = c.page.locator('.thread .msg a[href*="skillDraft=walk-notes"]');
      const href = await links.first().getAttribute("href", { timeout: 5000 }).catch(() => null);
      const query = new URLSearchParams(href?.split("?")[1]);
      const one = await links.count(), lang = (await c.page.locator("html").getAttribute("lang"))?.split("-")[0];
      const composer = c.page.locator("#composer-text");
      const draft = c.lang === "zh" ? "这条消息还没发。" : "This message is still unsent.";
      let loaded = false, restored = false, problem = "";
      if (href) {
        await c.addOtherPerson();
        try {
          await composer.fill(draft);
          await links.first().click({ timeout: 5000 });
          const preview = c.page.locator("[data-skill-link]");
          const submit = preview.getByRole("button", { name: c.t("ui.next.orgSkills.offer"), exact: true });
          await submit.waitFor({ timeout: 8000 });
          loaded = await submit.isEnabled() && await preview.getByText("SKILL.md", { exact: true }).isVisible();
          await c.page.getByRole("button", { name: c.t("ui.next.settings.backToChat"), exact: true }).click({ timeout: 5000 });
          restored = await composer.isVisible() && await composer.inputValue() === draft && !new URL(c.page.url()).searchParams.has("skillDraft");
        } catch (error) {
          problem = ": " + String(error.message ?? error).split("\n")[0];
        } finally {
          await c.restorePersonalRoster();
          if (c.page.url().includes("skillDraft=")) await c.page.goBack({ waitUntil: "domcontentloaded" });
          if (await composer.isVisible()) await composer.fill("");
        }
      }
      return [
        ...want(query.get("skillDraft") === "walk-notes" && query.has("source") && query.has("digest"), "the thread lacks the private digest-bound preview"),
        ...want(query.get("lang") === lang, "the preview does not carry the chat language"),
        ...want(one === 1, "the chat repeats the preview link"),
        ...want(loaded, "the preview did not open in the same tab with files and an enabled submission button" + problem),
        ...want(restored, "returning from the preview did not restore the unsent composer draft"),
      ];
    },
    needs: 0,
    reload: "after the private skill preview",
  },
  {
    name: "a locally written paused routine has a durable receipt in the conversation",
    act: async c => {
      await c.send(c.lang === "zh" ? "请给我登记这个每周检查身份的定时任务并保持暂停，不要配置自动投递：walk-paused-routine" : "Register walk-paused-routine, paused");
      await c.idle();
    },
    expect: async c => {
      const receipt = c.page.locator('.thread .routine-card[title*="walk-paused-routine"]');
      const card = receipt.filter({ hasText: c.t("ui.next.auto.paused") });
      await until(c.page, async () => await card.count() === 1, 4000);
      if (await card.count() === 1 && !c.editedRoutine) {
        const row = (await c.get("/api/schedules")).schedules.find(r => r.slug === "walk-paused-routine");
        const ref = { slug: row.slug, boxId: row.boxId };
        const original = await c.api("/api/schedules/editor", ref);
        await card.scrollIntoViewIfNeeded();
        await card.click();
        const dialog = c.page.locator(".routine-editor");
        await dialog.locator("textarea").waitFor({ timeout: 4000 });
        await dialog.locator("textarea").fill("Check the weekly notes.");
        const history = dialog.locator(":scope > details");
        await c.page.route("**/api/schedules/runs?*", route => route.abort(), { times: 1 });
        await history.locator("summary").click();
        await history.getByRole("button", { name: c.t("ui.next.system.retry") }).click({ timeout: 4000 });
        await history.getByText(c.t("ui.next.auto.noRuns")).waitFor({ timeout: 4000 });
        await dialog.locator("select").first().selectOption("once");
        const instant = dialog.locator('input[type="datetime-local"]');
        await instant.fill("2020-01-01T09:00");
        await dialog.locator(".rc-save").click();
        await dialog.getByText(c.t("ui.next.auto.future"), { exact: true }).waitFor({ timeout: 4000 });
        await instant.fill("2098-01-04T18:15");
        await dialog.locator(".rc-save").click();
        await dialog.waitFor({ state: "hidden", timeout: 4000 });
        await card.click();
        await instant.waitFor({ timeout: 4000 });
        c.onceLocal = (await instant.inputValue()).startsWith("2098-01-04T18:15");
        await dialog.locator("select").first().selectOption("0 9 * * 1-5");
        await dialog.locator(".rc-save").click();
        await dialog.waitFor({ state: "hidden", timeout: 4000 });
        const attempted = await c.api("/api/schedules/editor", { ...ref, ...original, edit: true }).then(() => "", e => e.message);
        c.refusedStale = attempted.includes("409");
        await receipt.click();
        await c.page.route("**/api/schedules/resume", route => route.abort(), { times: 1 });
        await dialog.locator(".rc-switch").click();
        await dialog.getByRole("alert").filter({ hasText: c.t("ui.rc.writeUnknown") }).waitFor({ timeout: 4000 });
        await c.page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden", timeout: 4000 });
        const toggle = async () => {
          await receipt.click();
          await dialog.locator(".rc-switch").click({ timeout: 4000 });
          await dialog.waitFor({ state: "hidden", timeout: 4000 });
        };
        await toggle();
        await receipt.filter({ hasText: c.t("ui.rc.auto") }).waitFor({ timeout: 4000 });
        await toggle();
        await card.waitFor({ timeout: 4000 });
        const edited = await c.api("/api/schedules/editor", ref);
        c.editedRoutine = edited.instruction === "Check the weekly notes." && edited.timezone === original.timezone;
      }
      const saved = (await c.get("/api/schedules")).schedules.find(r => r.slug === "walk-paused-routine");
      const failure = c.page.locator(".thread .msg").filter({
        hasText: c.lang === "zh" ? /walk-paused-routine.*未能确认暂停登记/ : /walk-paused-routine.*paused registration could not be verified/,
      });
      return [
        ...want(await failure.count() === 1, "the chat did not show the invalid routine's registration failure"),
        ...want(await card.count() === 1, "the chat did not show one verified paused-registration receipt after repair"),
        ...want(c.onceLocal, "once did not reopen with the saved local time"),
        ...want(c.refusedStale && c.editedRoutine, "the editor lost instructions or allowed stale settings to overwrite them"),
        ...want(saved?.paused && saved.schedule === "0 9 * * 1-5", "editing in chat did not update the paused schedule"),
      ];
    },
    reload: "after the paused routine receipt",
  },
  {
    name: "chat routine follow-up keeps the same task and records without running",
    act: async c => {
      const card = c.page.locator('.thread .routine-card[title*="walk-paused-routine"]').first();
      await card.click({ timeout: 5000 });
      const editor = c.page.locator(".routine-editor");
      await editor.locator("textarea").waitFor({ timeout: 5000 });
      await editor.locator("summary").first().click();
      await editor.locator("select").nth(1).selectOption("observe");
      await editor.locator(".rc-save").click();
      await editor.waitFor({ state: "hidden" });
      await card.click();
      await editor.locator(".rc-switch").click();
      await editor.waitFor({ state: "hidden" });
      await c.send(c.lang === "zh" ? "把刚才那项改成只记录每小时的触发。" : "For that same task, record hourly triggers only.");
      await c.idle();
    },
    expect: async c => {
      const cards = c.page.locator('.thread .routine-card[title*="walk-paused-routine"]')
        .filter({ hasText: c.t("ui.next.auto.mode.chip.observe") }).filter({ hasText: c.t("ui.next.auto.time.hourly") });
      const rows = (await c.get("/api/schedules")).schedules.filter(r => r.slug === "walk-paused-routine");
      const edited = await c.api("/api/schedules/editor", { slug: "walk-paused-routine", boxId: rows[0]?.boxId });
      return [
        ...want(edited.instruction === "Check the hourly notes.", "the second edit in the follow-up did not land"),
        ...want(await until(c.page, async () => await cards.count() === 2, 6000), "both receipts must show the current recording-only schedule"),
        ...want(rows.length === 1 && rows[0].mode === "observe" && !rows[0].running && !rows[0].paused, "follow-up lost the recording-only routine"),
      ];
    },
    reload: "after changing the routine in chat",
  },
  {
    name: "Remind me later on a request: nobody is woken and the card is gone until then",
    // CI walks the main conversation in two jobs, and the second starts here on a fresh server (walk-parts.mjs, INV-3539).
    partStart: true,
    act: async c => {
      await c.send(c.w.later); await until(c.page, async () => !!(await c.seen()).needPill, 15000); await c.idle(); await c.openNeed();
      const about = async () => (await c.fetchTurns()).filter(([said]) => said.includes(c.w.later)).reduce((n, [, k]) => n + k, 0);
      c.later = (await c.seen()).dock?.id; c.laterTurns = await about();
      // The page draws the card again between the two presses, as it does whenever something arrives: the times stay open (INV-3549).
      await c.dockButton(c.t("ui.next.act.snooze")); await c.page.evaluate(() => render());
      await c.page.locator("#need-focus .acts button", { hasText: c.t("ui.next.later.tomorrow") }).first().click({ timeout: 5000 });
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
      // INV-2871: the pill counts what Needs you counts, both consents, not one or none.
      ...want(seen.pillCount === 2, `two consents wait, and the pill says ${seen.pillCount} ("${seen.needPill}")`),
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
      c.pageOnly = await c.page.locator("#attach-note").innerText();
      await c.send(c.w.attach); await c.idle();
      c.chipsAfter = await c.page.locator("#attach-row .achip").count();
    },
    expect: async (c, seen) => {
      const bubble = seen.bubbles.find(one => one.text === c.w.attach);
      return [...want(inc(c.menu, c.t("ui.attach.upload")), `"+" does not offer "${c.t("ui.attach.upload")}": ${JSON.stringify(c.menu)}`),
        ...want(inc(c.pageOnly, c.t("ui.attach.pageOnly")), "the composer does not explain when a file must be picked again"),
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
    name: "a child result remains readable without the internal fork notice",
    reportFixture: true,
    needs: 0,
    act: async c => {
      const chip = c.page.locator(".thread .fork-chip").filter({ hasText: "Verify report figures" });
      await chip.waitFor();
      const preserved = async () => {
        const progress = await c.get(`/api/progress?agent=${c.meta.agent}&conversation=main`);
        return progress.attention?.wait === "confirmation" && await c.page.locator(".thread [data-interrupted]").count() === 0 &&
          !(await c.page.locator(".thread").innerText()).includes("Internal report reminder");
      };
      c.beforeReload = await preserved();
      await c.page.reload();
      await c.idle();
      await chip.waitFor();
      c.afterReload = await preserved();
      await chip.click();
      await c.page.locator("#screen-body .thread").getByText("All 120 items were counted.", { exact: true }).waitFor();
      await c.page.locator("#screen-close").click();
    },
    expect: async c => want(c.beforeReload && c.afterReload, "replay lost the approval wait, interrupted the request or exposed the internal reminder"),
  },
  {
    name: "a historical report link previews and downloads its own delivered version",
    reportFixture: true,
    needs: 0,
    act: async c => {
      const link = c.page.locator(".thread").getByRole("link", { name: "下载报告", exact: true });
      await link.click();
      const preview = c.page.locator("#panel-inner .preview").filter({ hasText: "Original report snapshot" });
      await preview.waitFor();
      // Browser downloads, unlike the walk's fetches, do not carry its extra headers.
      await c.page.context().addCookies([{ name: "agentbox_ui", value: "walk", url: c.meta.base, httpOnly: true }]);
      const [download] = await Promise.all([c.page.waitForEvent("download"), preview.locator("a[download]").click()]);
      const digest = bytes => createHash("sha256").update(bytes).digest("hex");
      c.historySaved = download.suggestedFilename() === "对比研究.md" &&
        digest(readFileSync(await download.path())) === digest("Original report snapshot");
    },
    expect: async c => want(c.historySaved,
      "the historical preview's download did not match the original snapshot"),
  },
  {
    // INV-2769: a file the agent sent, its copy kept as sent; once the store's limit lets the copy go, the thread says so under the file.
    // INV-2770: until then the card opens that copy, the bytes a phone opens; after, it opens nothing rather than the sandbox's file now.
    name: "a file told with words is a card opening the copy kept as sent; once that copy is let go for space, the page says why and links nowhere",
    when: c => c.meta.keptLimit,
    act: async c => {
      await c.send(c.w.sendCopy); await c.idle();
      const card = c.page.locator(".thread a.file", { hasText: "draft.txt" });
      c.cardBefore = await card.count();
      c.href = c.cardBefore > 0 ? await card.first().getAttribute("href") : null;
      // Opened as the page opens it, in its own session: the digest of the bytes, and the one the answer names.
      c.opened = c.href === null ? null : await c.page.evaluate(async href => {
        const answer = await fetch(href), bytes = await answer.arrayBuffer();
        const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(byte => byte.toString(16).padStart(2, "0")).join("");
        return { status: answer.status, header: answer.headers.get("x-content-sha256"), digest: hex };
      }, c.href);
      // What the Tell answered, to say on a failure: the thread shows only what it delivered. And the digest it recorded as sent.
      const record = await c.get(`/api/transcript?agent=${encodeURIComponent(c.meta.agent)}&conversation=main`), got = JSON.stringify(record);
      c.tellResult = [...got.matchAll(/"name":"Tell"[\s\S]*?"result":"((?:[^"\\]|\\.)*)"/g)].map(match => match[1]).pop();
      c.recorded = record.flatMap(entry => entry.files ?? []).filter(file => file.name === "draft.txt").map(file => file.sha256).pop();
      const letGo = await fetch(`${c.meta.model}/walk/kept-limit-zero`, { method: "POST" });
      if (!letGo.ok) throw new Error(`/walk/kept-limit-zero: ${letGo.status} ${(await letGo.text()).slice(0, 200)}`);
      c.released = (await letGo.json()).released;
      await c.page.reload(); await c.idle();
      await until(c.page, async () => (await c.page.locator(".thread .file", { hasText: "draft.txt" }).count()) > 0, 10000);
      c.linkAfter = await c.page.locator(".thread a.file", { hasText: "draft.txt" }).count();
    },
    expect: async (c, seen) => [
      ...want(c.cardBefore > 0, `the told file has no card under the agent's words (the Tell answered: ${JSON.stringify(c.tellResult)})`),
      ...want(/^\/api\/sent-file\?/.test(c.href ?? ""), `the card does not open the copy kept as sent: ${c.href}`),
      ...want(c.opened?.status === 200 && c.opened.digest === c.recorded && c.opened.header === c.recorded,
        `the card's bytes are not the ones recorded as sent (${c.recorded}): ${JSON.stringify(c.opened)}`),
      ...want(c.released >= 1, `nothing was let go by a zero limit: ${c.released}`),
      ...want(inc(seen.visible, c.s.sentCopy), `the told words "${c.s.sentCopy}" are not in the thread`),
      ...want(inc(seen.visible, c.t("ui.next.chat.copyGone.space-limit")), "the page does not say the file's copy was let go for space"),
      ...want(c.linkAfter === 0, "the card still links once its copy is gone: the sandbox's file now may not be what was sent"),
    ],
    needs: 0,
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
      const viewport = c.page.viewportSize();
      try {
        await c.page.setViewportSize({ width: 320, height: viewport.height });
        const warning = card.locator(".ask-means").filter({ hasText: c.t("ui.next.ask.means.sandbox") });
        c.grantWarningFits = await warning.evaluate(node => {
          const rect = node.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth && node.clientWidth > 0 &&
            node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1 &&
            rect.height > parseFloat(getComputedStyle(node).lineHeight);
        });
      } finally { await c.page.setViewportSize(viewport); }
      const fields = card.locator(".ask-items input");
      await fields.nth(0).fill(SETUP.url); await fields.nth(1).fill(SETUP.key);
      await card.locator("button", { hasText: c.t("ui.next.ask.save") }).click();
      await until(c.page, async () => (await c.page.locator("#need-focus .card-ask").count()) === 0, 10000);
      await c.page.waitForTimeout(600); await c.idle();
      await c.send(c.w.setupAgain); await c.idle(); await c.openNeed();
      const nextCard = c.page.locator("#need-focus .card-ask"); await nextCard.waitFor({ timeout: 10000 });
      c.reaskGeneration = await nextCard.getAttribute("data-held");
      c.reasked = await nextCard.innerText();
      const nextAddress = nextCard.locator('.ask-item[data-ask="ACME_BASE_URL"] input'); c.reaskEditable = await nextAddress.isEnabled(); c.reaskBlank = (await nextAddress.inputValue()) === "";
      await nextAddress.fill(SETUP.url);
      await nextCard.locator("button", { hasText: c.t("ui.next.ask.save") }).click();
      await until(c.page, async () => (await c.page.locator("#need-focus .card-ask").count()) === 0, 10000);
      await c.page.waitForTimeout(600); await c.idle();
      c.html = await c.page.content();
      c.vault = await c.get("/api/vault").catch(() => ({}));
    },
    expect: async (c, seen) => [
      ...want(inc(c.askCard, "ACME_BASE_URL") && inc(c.askCard, "ACME_COPILOT_API_KEY"), `one card does not ask for both: ${JSON.stringify(c.askCard)}`),
      ...want(c.scope === "sandbox", `the card does not preselect the sandbox the agent said it needs it for: ${c.scope}`),
      ...want(c.grantWarningFits, "the sandbox warning is clipped at 320 px"),
      ...want(inc(c.askCard, c.t("ui.next.ask.means.sandbox")), `the card does not say what the sandbox means: ${JSON.stringify(c.askCard)}`),
      ...want(inc(c.reasked, "ACME_BASE_URL") && c.reaskEditable && c.reaskBlank && c.reaskGeneration !== c.askGeneration, "the same-name request was not a blank, editable new generation"),
      ...want(inc(seen.visible, c.s.setupDone), `the sandbox command did not get the key, or its output showed it ("${c.s.setupDone}" not in the thread)`),
      ...want(!c.html.includes(SETUP.key), "the key is somewhere in the page"),
      ...want((c.vault.secrets ?? []).some(one => one.id === "ACME_COPILOT_API_KEY" && (one.grants ?? []).some(grant => grant.sandbox === true)), `the vault does not hold the key for its sandbox: ${JSON.stringify(c.vault).slice(0, 200)}`),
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
    name: "a same-name template import can be renamed without changing the file or source agent",
    when: c => c.meta.lab,
    act: async c => {
      await c.open();
      await until(c.page, async () => c.page.evaluate(() => chat.loadedFor === chat.agentId), 10000, 50);
      c.importSource = await c.page.evaluate(() => {
        const agent = next.agents[chat.agentId];
        return { id: chat.agentId, name: agent?.name ?? "", boxId: agent?.boxId ?? "" };
      });
      c.importSourceTemplate = JSON.stringify({
        format: "lumenbox-template/1",
        profile: { name: c.importSource.name, title: "walk copy", description: "A synthetic template for the import walk.", tools: "desk" },
        memory: [], skills: [], routines: [], connectors: [], meta: { createdBy: "walk" },
      });
      await c.page.click("#agent-new");
      await c.page.locator('[data-way="import"]').click();
      const target = c.page.locator(".member-target select");
      if (await target.count()) await target.selectOption(c.importSource.boxId);
      const previewResponse = c.page.waitForResponse(response => response.url().endsWith("/api/templates/preview") && response.request().method() === "POST");
      await c.page.locator("#template-file").setInputFiles({
        name: "same-name.lumenbox-template.json", mimeType: "application/json", buffer: Buffer.from(c.importSourceTemplate),
      });
      c.importPreviewDocument = (await (await previewResponse).json()).document;
      await c.page.locator("#template-import-name").waitFor({ state: "visible" });
      c.importNameLabel = await c.page.locator("#template-import-name").evaluate(input => input.parentElement?.innerText ?? "");
      c.importInitialName = await c.page.locator("#template-import-name").inputValue();

      const conflictResponse = c.page.waitForResponse(response => response.url().endsWith("/api/templates/import"));
      const conflictRequest = c.page.waitForRequest(request => request.url().endsWith("/api/templates/import"));
      await c.page.locator('button[data-creates="1"]').click();
      const [conflict, attempted] = await Promise.all([conflictResponse, conflictRequest]);
      c.importConflictStatus = conflict.status();
      c.importConflictError = String((await conflict.json()).error ?? "");
      c.importConflictBody = attempted.postDataJSON();
      await c.page.locator("#toast").waitFor({ state: "visible" });
      c.importConflictToast = await c.page.locator("#toast").innerText();
      await until(c.page, async () => c.page.locator('button[data-creates="1"]').isEnabled(), 5000, 50);
      c.importNameAfterConflict = await c.page.locator("#template-import-name").inputValue();

      c.importRenamedName = `${c.importSource.name} copy`;
      await c.page.locator("#template-import-name").fill(c.importRenamedName);
      const retryResponse = c.page.waitForResponse(response => response.url().endsWith("/api/templates/import"));
      const retryRequest = c.page.waitForRequest(request => request.url().endsWith("/api/templates/import"));
      await c.page.locator('button[data-creates="1"]').click();
      const [retry, retried] = await Promise.all([retryResponse, retryRequest]);
      c.importRetryStatus = retry.status();
      c.importRetryBody = retried.postDataJSON();
      await c.page.waitForFunction(name => next.agents[chat.agentId]?.name === name && chat.loadedFor === chat.agentId, c.importRenamedName);
      c.importAfter = await c.page.evaluate(({ id, name }) => {
        const source = next.agents[id];
        const imported = Object.values(next.agents).find(agent => agent.name === name);
        return {
          sourceName: source?.name ?? "", sourceBox: source?.boxId ?? "",
          importedName: imported?.name ?? "", importedBox: imported?.boxId ?? "",
        };
      }, { id: c.importSource.id, name: c.importRenamedName });
      await c.page.locator(".agent .title").getByText(c.importSource.name, { exact: true }).click();
      await until(c.page, async () => {
        const loaded = await c.page.evaluate(id => chat.agentId === id && chat.loadedFor === id && chat.loading !== id, c.importSource.id);
        const bubbles = (await c.seen()).bubbles.map(bubble => bubble.text);
        return loaded && c.said.every(words => bubbles.some(text => text === words.replace(/\s+/g, " ").trim()));
      }, 15000, 100);
    },
    expect: async c => {
      const first = c.importConflictBody ?? {}, retried = c.importRetryBody ?? {}, state = c.importAfter ?? {};
      return [
        ...want(c.importSource?.name !== "" && c.importSource?.boxId !== "", "the source agent and its sandbox were not found"),
        ...want(inc(c.importNameLabel, c.t("ui.page.name")) && c.importInitialName === c.importSource.name, "the editable name was not shown with the source name"),
        ...want(c.importConflictStatus === 409 && c.importConflictError.includes("already exists here"), `the original name did not conflict: ${c.importConflictStatus} ${c.importConflictError}`),
        ...want(c.importNameAfterConflict === c.importSource.name && inc(c.importConflictToast, "Nothing was changed") && inc(c.importConflictToast, "under a different name") && inc(c.importConflictToast, "create a copy") && inc(c.importConflictToast, "will not update the original agent"), "the conflict did not preserve the name and explain the copy retry"),
        ...want(first.name === c.importSource.name && first.boxId === c.importSource.boxId, "the first attempt did not target the source agent's sandbox"),
        ...want(c.importRetryStatus === 200 && retried.name === c.importRenamedName, `the renamed retry did not create the second agent: ${c.importRetryStatus}`),
        ...want(c.importPreviewDocument === c.importSourceTemplate && first.template === c.importSourceTemplate && retried.template === c.importSourceTemplate, "the reviewed file changed before import"),
        ...want(state.sourceName === c.importSource.name && state.sourceBox === c.importSource.boxId, "the original agent was not preserved"),
        ...want(state.importedName === c.importRenamedName && state.importedBox === c.importSource.boxId, "the second agent was not created in the source sandbox"),
      ];
    },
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
      c.missingPath = c.workspacePath.slice(0, c.workspacePath.lastIndexOf("/")) + "/SKILL.md";
      c.deletedFolderPath = `${root}/examples/deleted-folder-778d/file.md`;
      c.workBrowsingPath = `${root}/examples/legacy-47/notes.md`;
      c.traversePath = `${root}/traverse-only-47/readable.txt`;
      c.traversePdfPath = `${root}/traverse-only-47/readable-47.pdf`;
      c.deniedPdfPath = `${root}/traverse-only-47/denied-47.pdf`;
      c.largeFilePath = `${root}/examples/demo/large-47.md`;
      c.workspaceAgent = await c.page.evaluate(() => chat.agentId);
      const externalReference = "https://example.test/reference";
      await c.page.evaluate(({ path, missingPath, deletedFolderPath, externalReference }) => {
        const tick = String.fromCharCode(96);
        const message = "Report: [Generated brief](" + path + ")\n\nPath: " + path + "\nInline: " + tick + path + tick + "\nMissing: [Missing artifact](" + missingPath + ")\nDeleted folder: [Deleted-folder artifact](" + deletedFolderPath + ")\nExternal: [EXT-71832](" + externalReference + ")";
        chat.entries = chat.entries.concat([{ kind: "text", role: "assistant", text: message }]);
        render();
      }, { path: c.workspacePath, missingPath: c.missingPath, deletedFolderPath: c.deletedFolderPath, externalReference });
      const artifactLink = c.page.locator("a.workspace-file-path").filter({ hasText: "Generated brief" });
      await artifactLink.waitFor({ state: "visible", timeout: 5000 });
      c.artifactFormat = await artifactLink.getAttribute("data-document");
      c.artifactHref = await artifactLink.getAttribute("href");
      c.artifactPath = await artifactLink.getAttribute("aria-label");
      const externalLink = c.page.locator('a[href="https://example.test/reference"]');
      c.emptyReviewButtons = await c.page.locator(".entity-pill").filter({ hasText: "EXT-71832" }).count();
      c.externalHref = await externalLink.getAttribute("href");
      c.externalClass = await externalLink.getAttribute("class");
      c.pathLinkTexts = (await c.page.locator(".workspace-file-path").allTextContents()).filter(path => path === c.workspacePath);
      await artifactLink.press("Space");
      await until(c.page, async () => c.page.evaluate(({ boxId, path }) =>
        screen2.open && screen2.tab === "files" && screen2.box === boxId && screen2.preview === path && screen2.text !== null, { boxId, path: c.workspacePath }), 15000, 100);
      c.openedWorkspacePath = await c.page.evaluate(() => screen2.preview);
      c.previewHeading = await c.page.locator("#screen-body .report h1").textContent();
      c.previewBox = await c.page.evaluate(() => screen2.box);
      c.fileActions = await c.page.locator("#screen-body .files .acts a.act").evaluateAll(nodes => nodes.map(node => node.getAttribute("href")));
      await c.page.locator("#screen-body .files .acts button.act").click();
      c.rawPreview = await c.page.locator("#screen-body .files pre.raw").textContent();
      await c.page.locator("#screen-body .files .acts button.act").click();
      c.downloadedFile = await c.page.evaluate(async href => {
        const response = await fetch(href);
        return { ok: response.ok, text: await response.text() };
      }, c.fileActions[1]);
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

      await c.page.locator("#screen-close").click();
      const missingResponse = c.page.waitForResponse(response => {
        const request = new URL(response.url());
        return request.pathname === "/api/file" && request.searchParams.get("path") === c.missingPath;
      });
      await c.page.locator("a.workspace-file-path").filter({ hasText: "Missing artifact" }).click();
      const missingResult = await missingResponse;
      c.missingHttpStatus = missingResult.status();
      c.missingHttpBody = await missingResult.text();
      try { c.missingHttpCode = JSON.parse(c.missingHttpBody).code; } catch {}
      await until(c.page, async () => c.page.evaluate(({ boxId, path }) =>
        screen2.open && screen2.tab === "files" && screen2.box === boxId && screen2.preview === path && screen2.previewFailure === "file-not-found",
      { boxId, path: c.missingPath }), 15000, 100);
      c.missingError = await c.page.locator("#screen-body .files .why").last().textContent();
      c.missingFailure = await c.page.evaluate(() => screen2.previewFailure);
      c.missingActions = await c.page.locator("#screen-body .files .acts a, #screen-body .files .acts button").count();
      c.missingErrorWhiteSpace = await c.page.locator("#screen-body .files .why").last().evaluate(node => getComputedStyle(node).whiteSpace);
      c.missingBack = await c.page.locator("#screen-body .files button.file").textContent();
      await c.page.locator("#screen-body .files button.file").click();
      await until(c.page, async () => c.page.evaluate(() => screen2.preview === ""), 5000, 100);
      await c.page.locator("#screen-close").click();
      c.chatContextAfterMissing = await c.page.evaluate(() => ({
        agentId: chat.agentId,
        hasGeneratedMessage: chat.entries.some(entry => entry.role === "assistant" && entry.text.includes("Generated brief")),
        filesClosed: !screen2.open,
      }));

      const deletedParent = c.deletedFolderPath.slice(0, c.deletedFolderPath.lastIndexOf("/"));
      const rejectDeletedArtifact = async route => {
        const request = new URL(route.request().url());
        if (request.pathname === "/api/files" && request.searchParams.get("dir") === deletedParent) {
          c.deletedFolderListingIntercepted = true;
          await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ code: "file-not-found", error: "file not found", root }) });
        } else if (request.pathname === "/api/file" && request.searchParams.get("path") === c.deletedFolderPath) {
          c.deletedFolderFileIntercepted = true;
          await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ code: "file-not-found", error: "file not found" }) });
        } else await route.continue();
      };
      await c.page.route("**/api/**", rejectDeletedArtifact);
      try {
        await c.page.locator("a.workspace-file-path").filter({ hasText: "Deleted-folder artifact" }).click();
        await until(c.page, async () => c.page.evaluate(({ path, root }) => screen2.preview === path && screen2.dir === root && !screen2.loading, { path: c.deletedFolderPath, root }), 15000, 100);
        c.deletedFolderPreviewErrorVisible = await until(c.page, async () => c.page.evaluate(() => screen2.previewFailure === "file-not-found"), 15000, 100);
        c.deletedFolderState = await c.page.evaluate(() => ({
          root: screen2.root,
          dir: screen2.dir,
          listingError: screen2.error,
          previewError: screen2.previewError,
          previewFailure: screen2.previewFailure,
          backCount: document.querySelectorAll("#screen-body .files button.file").length,
          actionCount: document.querySelectorAll("#screen-body .files .acts a, #screen-body .files .acts button").length,
        }));
        await c.page.locator("#screen-body .files button.file").first().click();
        await until(c.page, async () => c.page.evaluate(root => screen2.preview === "" && screen2.dir === root && !screen2.loading && !screen2.error, root), 5000, 100);
        c.deletedFolderReturnedToRoot = await c.page.evaluate(root => screen2.dir === root && screen2.preview === "" && !screen2.error, root);
      } finally {
        await c.page.unroute("**/api/**", rejectDeletedArtifact);
      }

      c.unreadableFolderPath = `${root}/examples`;
      c.unreadableFolderListingIntercepted = false;
      const rejectUnreadableFolder = async route => {
        const request = new URL(route.request().url());
        if (request.pathname === "/api/files" && request.searchParams.get("dir") === c.unreadableFolderPath) {
          c.unreadableFolderListingIntercepted = true;
          await route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ code: "file-access-denied", error: "permission denied", root }) });
        } else await route.continue();
      };
      await c.page.route("**/api/**", rejectUnreadableFolder);
      try {
        const unreadableListing = c.page.waitForResponse(response => {
          const request = new URL(response.url());
          return request.pathname === "/api/files" && request.searchParams.get("dir") === c.unreadableFolderPath;
        });
        await c.page.locator("#screen-body .files button.file").filter({ hasText: "examples/" }).click();
        await unreadableListing;
        await until(c.page, async () => c.page.evaluate(() => !screen2.loading), 10000, 100);
        c.unreadableFolderState = await c.page.evaluate(() => ({
          root: screen2.root,
          dir: screen2.dir,
          error: screen2.error,
          errorCode: screen2.errorCode,
          errorText: Array.from(document.querySelectorAll("#screen-body .files .why"), node => node.textContent).join(" "),
          upCount: document.querySelectorAll("#screen-body .files button.file").length,
        }));
        if (c.unreadableFolderState.dir === c.unreadableFolderPath && c.unreadableFolderState.error) {
          await c.page.locator("#screen-body .files button.file").first().click();
          await until(c.page, async () => c.page.evaluate(root => screen2.dir === root && !screen2.loading && !screen2.error, root), 5000, 100);
          c.unreadableFolderReturnedToRoot = await c.page.evaluate(root => screen2.dir === root && !screen2.error, root);
        } else c.unreadableFolderReturnedToRoot = false;
      } finally {
        await c.page.unroute("**/api/**", rejectUnreadableFolder);
      }
      await c.page.locator("#screen-close").click();

      const rejectUnreadableFile = async route => {
        const request = new URL(route.request().url());
        if (request.pathname === "/api/file" && request.searchParams.get("path") === c.accessDeniedPath) {
          c.unreadableFileIntercepted = true;
          await route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ code: "file-access-denied", error: "permission denied" }) });
        } else await route.continue();
      };
      c.unreadableFileIntercepted = false;
      await c.page.route("**/api/**", rejectUnreadableFile);
      try {
        await c.page.evaluate(path => window.openSandboxFile(path), c.accessDeniedPath);
        await until(c.page, async () => c.page.evaluate(() => screen2.previewFailure === "file-access-denied"), 15000, 100);
        c.accessDeniedError = await c.page.locator("#screen-body .files .why").last().textContent();
        c.accessDeniedFailure = await c.page.evaluate(() => screen2.previewFailure);
        c.accessDeniedActions = await c.page.locator("#screen-body .files .acts a, #screen-body .files .acts button").count();
      } finally {
        await c.page.unroute("**/api/**", rejectUnreadableFile);
      }

      c.workBrowsingListingIntercepted = false;
      const rejectLegacyBrowse = async route => {
        const request = new URL(route.request().url());
        const parent = c.workBrowsingPath.slice(0, c.workBrowsingPath.lastIndexOf("/"));
        if (request.pathname === "/api/files" && request.searchParams.get("dir") === parent) {
          c.workBrowsingListingIntercepted = true;
          const error = c.lang === "zh" ? "请更新沙盒后再浏览工作目录的子文件夹。" : "Update the sandbox to browse subfolders in its work folder.";
          await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "work-browsing-needs-update", error, root }) });
        } else await route.continue();
      };
      await c.page.route("**/api/**", rejectLegacyBrowse);
      try {
        await c.page.evaluate(path => window.openSandboxFile(path), c.workBrowsingPath);
        await until(c.page, async () => c.page.evaluate(() => !screen2.loading && screen2.errorCode === "work-browsing-needs-update"), 15000, 100);
        c.workBrowsingCode = await c.page.evaluate(() => screen2.errorCode);
        c.workBrowsingError = await c.page.locator("#screen-body .files .why").last().textContent();
      } finally {
        await c.page.unroute("**/api/**", rejectLegacyBrowse);
      }

      c.traverseListingIntercepted = false;
      c.traverseFileIntercepted = false;
      c.traversePdfReadCount = 0;
      c.deniedPdfReadCount = 0;
      const allowTraverseOnlyRead = async route => {
        const request = new URL(route.request().url());
        const parent = c.traversePath.slice(0, c.traversePath.lastIndexOf("/"));
        if (request.pathname === "/api/files" && request.searchParams.get("dir") === parent) {
          c.traverseListingIntercepted = true;
          await route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ code: "file-access-denied", error: "permission denied", root }) });
        } else if (request.pathname === "/api/file" && request.searchParams.get("path") === c.traversePath) {
          c.traverseFileIntercepted = true;
          await route.fulfill({ status: 200, contentType: "text/plain", body: "Readable through execute-only parent" });
        } else if (request.pathname === "/api/file" && request.searchParams.get("path") === c.traversePdfPath) {
          c.traversePdfReadCount += 1;
          await route.fulfill({ status: 200, contentType: "application/pdf", body: "%PDF-1.4\\nreadable test artifact" });
        } else if (request.pathname === "/api/file" && request.searchParams.get("path") === c.deniedPdfPath) {
          c.deniedPdfReadCount += 1;
          if (c.deniedPdfReadCount === 1) await route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ code: "file-access-denied", error: "permission denied" }) });
          else await route.fulfill({ status: 200, contentType: "application/pdf", body: "%PDF-1.4\\nrestored test artifact" });
        } else await route.continue();
      };
      await c.page.route("**/api/**", allowTraverseOnlyRead);
      try {
        await c.page.evaluate(path => window.openSandboxFile(path), c.traversePath);
        await until(c.page, async () => c.page.evaluate(({ path }) => screen2.preview === path && screen2.text === "Readable through execute-only parent" && !screen2.loading, { path: c.traversePath }), 15000, 100);
        c.traversePreviewText = await c.page.evaluate(() => screen2.text);
        await c.page.locator("#screen-body .files button.file").first().click();
        await until(c.page, async () => c.page.evaluate(() => screen2.preview === "" && screen2.errorCode === "file-access-denied" && !screen2.loading), 5000, 100);
        c.traverseBackErrorCode = await c.page.evaluate(() => screen2.errorCode);
        c.traverseUpCount = await c.page.locator("#screen-body .files button.file").count();
        await c.page.locator("#screen-body .files button.file").first().click();
        await until(c.page, async () => c.page.evaluate(root => screen2.dir === root && !screen2.error && !screen2.loading, root), 10000, 100);
        c.traverseReturnedToRoot = await c.page.evaluate(root => screen2.dir === root && !screen2.error, root);

        await c.page.evaluate(path => window.openSandboxFile(path), c.traversePdfPath);
        await until(c.page, async () => c.page.evaluate(path => screen2.preview === path && screen2.previewReady && !screen2.previewLoading, c.traversePdfPath), 15000, 100);
        c.traversePdfActions = await c.page.locator("#screen-body .files .acts a").count();
        c.traversePdfOpenHref = await c.page.locator("#screen-body .files .acts a").nth(0).getAttribute("href");
        c.traversePdfDownloadHref = await c.page.locator("#screen-body .files .acts a").nth(1).getAttribute("href");
        c.traversePdfDownloadName = await c.page.locator("#screen-body .files .acts a").nth(1).getAttribute("download");
        await c.page.locator("#screen-body .files button.file").first().click();
        await until(c.page, async () => c.page.evaluate(() => screen2.preview === "" && screen2.errorCode === "file-access-denied" && !screen2.loading), 5000, 100);

        await c.page.evaluate(path => window.openSandboxFile(path), c.deniedPdfPath);
        await until(c.page, async () => c.page.evaluate(() => screen2.previewFailure === "file-access-denied" && !screen2.previewLoading), 15000, 100);
        c.deniedPdfFailure = await c.page.evaluate(() => screen2.previewFailure);
        c.deniedPdfError = await c.page.locator("#screen-body .files .why").last().textContent();
        c.deniedPdfActions = await c.page.locator("#screen-body .files .acts a, #screen-body .files .acts button").count();
        c.deniedPdfRetry = await c.page.locator("#screen-body .files button.act").count();
        await c.page.locator("#screen-body .files button.act").click();
        await until(c.page, async () => c.page.evaluate(path => screen2.preview === path && screen2.previewReady && !screen2.previewLoading, c.deniedPdfPath), 15000, 100);
        c.deniedPdfRecoveryActions = await c.page.locator("#screen-body .files .acts a").count();
        c.deniedPdfRecoveryHref = await c.page.locator("#screen-body .files .acts a").nth(0).getAttribute("href");
        c.deniedPdfRecoveryName = await c.page.locator("#screen-body .files .acts a").nth(1).getAttribute("download");
        await c.page.locator("#screen-body .files button.file").first().click();
        await until(c.page, async () => c.page.evaluate(() => screen2.preview === "" && screen2.errorCode === "file-access-denied" && !screen2.loading), 5000, 100);
        c.deniedPdfBackErrorCode = await c.page.evaluate(() => screen2.errorCode);
        c.deniedPdfUpCount = await c.page.locator("#screen-body .files button.file").count();
      } finally {
        await c.page.unroute("**/api/**", allowTraverseOnlyRead);
      }

      c.largeFileIntercepted = false;
      const refuseLargeFile = async route => {
        const request = new URL(route.request().url());
        if (request.pathname === "/api/file" && request.searchParams.get("path") === c.largeFilePath) {
          c.largeFileIntercepted = true;
          await route.fulfill({ status: 413, contentType: "application/json", body: JSON.stringify({ code: "file-too-large", error: "Archive or split this file before previewing it." }) });
        } else await route.continue();
      };
      await c.page.route("**/api/**", refuseLargeFile);
      try {
        await c.page.evaluate(path => window.openSandboxFile(path), c.largeFilePath);
        await until(c.page, async () => c.page.evaluate(() => screen2.previewFailure === "file-too-large"), 15000, 100);
        c.largeFileFailure = await c.page.evaluate(() => screen2.previewFailure);
        c.largeFileError = await c.page.locator("#screen-body .files .why").last().textContent();
        c.largeFileActions = await c.page.locator("#screen-body .files .acts a, #screen-body .files .acts button").count();
        c.largeFileBackCount = await c.page.locator("#screen-body .files button.file").count();
        await c.page.locator("#screen-body .files button.file").first().click();
        await until(c.page, async () => c.page.evaluate(() => screen2.preview === "" && !screen2.loading), 5000, 100);
        c.largeFileReturned = await c.page.evaluate(() => screen2.preview === "");
      } finally {
        await c.page.unroute("**/api/**", refuseLargeFile);
      }

      let unavailableAttempts = 0;
      const rejectUnavailablePreview = async route => {
        const request = new URL(route.request().url());
        if (request.pathname === "/api/file" && request.searchParams.get("path") === c.workspacePath) {
          unavailableAttempts += 1;
          await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "file-unavailable", error: "box unavailable" }) });
        } else await route.continue();
      };
      await c.page.route("**/api/**", rejectUnavailablePreview);
      try {
        await c.page.evaluate(path => window.openSandboxFile(path), c.workspacePath);
        await until(c.page, async () => c.page.evaluate(() => screen2.previewFailure === "file-unavailable"), 15000, 100);
        c.offlinePreviewError = await c.page.locator("#screen-body .files .why").last().textContent();
        c.offlinePreviewActions = await c.page.locator("#screen-body .files .acts a, #screen-body .files .acts button").count();
        await c.page.locator("#screen-body .files button.act").click();
        await until(c.page, async () => (await c.page.evaluate(() => screen2.previewFailure === "file-unavailable")) && unavailableAttempts >= 2, 15000, 100);
        c.offlinePreviewAttempts = unavailableAttempts;
      } finally {
        await c.page.unroute("**/api/**", rejectUnavailablePreview);
      }

      const slowPath = `${root}/annual.pdf`;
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
        c.staleBoxState = await c.page.evaluate(() => ({ box: screen2.box, preview: screen2.preview, text: screen2.text, error: screen2.error, previewObjectUrl: screen2.previewObjectUrl, previewReady: screen2.previewReady }));
      } finally {
        clearTimeout(slowStartTimeout);
        releaseSlow();
        await c.page.unroute(/\/api\/file\?/, holdSlowPreview);
      }
    },
    expect: async c => [
      ...want(c.openedWorkspacePath === c.workspacePath, `the Files navigation contract received ${JSON.stringify(c.openedWorkspacePath)} instead of ${JSON.stringify(c.workspacePath)}`),
      ...want(c.previewBox === c.workspaceBox && c.previewHeading === "Synthetic workspace report", "the current Box did not load its real file preview"),
      ...want(c.artifactFormat === "MD", "the generated Markdown link has no document badge"),
      ...want(c.artifactHref === "#" && c.artifactPath === c.workspacePath, "the generated Markdown href was not intercepted for its exact Box path"),
      ...want(c.emptyReviewButtons === 0, "an external reference with no matching local task offered an empty review pane"),
      ...want(c.externalHref === "https://example.test/reference" && !String(c.externalClass ?? "").includes("workspace-file-path"), "an external Markdown link was changed into a sandbox-file link"),
      ...want(c.seededNames.includes("report.md") && c.seededNames.includes("access-denied-47.txt") && c.commaFileNames.every(name => c.seededNames.includes(name)), "synthetic Files were not present in the current Box"),
      ...want(c.rawPreview === "# Synthetic workspace report\n\nFictional acceptance content.", "the raw view did not preserve the uploaded file"),
      ...want(c.fileActions.length === 2 && c.fileActions[1]?.endsWith("&download=1"), "the full-file download link is missing"),
      ...want(c.downloadedFile?.ok && c.downloadedFile.text === c.rawPreview, "the generated artifact download differs from the preview content"),
      ...want(c.missingHttpStatus === 404 && c.missingHttpCode === "file-not-found" && c.missingFailure === "file-not-found" && c.missingActions === 0 && c.missingErrorWhiteSpace === "normal" && !String(c.missingError).includes("/fs/download") && !String(c.missingError).includes("effect is unknown"), `a nonexistent file did not show a complete scoped error without invalid actions: ${JSON.stringify({ status: c.missingHttpStatus, code: c.missingHttpCode, failure: c.missingFailure, error: c.missingError, actions: c.missingActions, whiteSpace: c.missingErrorWhiteSpace })}`),
      ...want(inc(c.missingBack, "SKILL.md") && c.chatContextAfterMissing?.agentId === c.workspaceAgent && c.chatContextAfterMissing.hasGeneratedMessage && c.chatContextAfterMissing.filesClosed, "the missing-file preview had no usable return to the same conversation"),
      ...want(c.deletedFolderListingIntercepted && c.deletedFolderFileIntercepted && c.deletedFolderPreviewErrorVisible && c.deletedFolderState?.dir === c.deletedFolderState.root && !c.deletedFolderState?.listingError && c.deletedFolderState?.previewFailure === "file-not-found" && c.deletedFolderState?.backCount > 0 && c.deletedFolderState?.actionCount === 0 && c.deletedFolderReturnedToRoot, `a missing parent folder hid the artifact error or the usable return to the workspace root: ${JSON.stringify(c.deletedFolderState)}; returned=${c.deletedFolderReturnedToRoot}`),
      ...want(c.unreadableFolderListingIntercepted && c.unreadableFolderState?.dir === c.unreadableFolderPath && c.unreadableFolderState?.errorCode === "file-access-denied" && c.unreadableFolderState?.upCount > 0 && c.unreadableFolderReturnedToRoot, `an unreadable folder was redirected or had no usable error/recovery: ${JSON.stringify(c.unreadableFolderState)}; returned=${c.unreadableFolderReturnedToRoot}`),
      ...want(c.unreadableFileIntercepted && c.accessDeniedFailure === "file-access-denied" && c.accessDeniedActions === 0 && !String(c.accessDeniedError).includes("/fs/download"), "an unreadable file did not show a safe permission error without preview actions"),
      ...want(c.workBrowsingListingIntercepted && c.workBrowsingCode === "work-browsing-needs-update" && c.workBrowsingError === (c.lang === "zh" ? "请更新沙盒后再浏览工作目录的子文件夹。" : "Update the sandbox to browse subfolders in its work folder."), `a running old Box's version requirement was not preserved: ${JSON.stringify({ code: c.workBrowsingCode, error: c.workBrowsingError })}`),
      ...want(c.traverseListingIntercepted && c.traverseFileIntercepted && c.traversePreviewText === "Readable through execute-only parent" && c.traverseBackErrorCode === "file-access-denied" && c.traverseUpCount > 0 && c.traverseReturnedToRoot, `a readable artifact behind a traverse-only parent was blocked or lost its listing recovery: ${JSON.stringify({ listing: c.traverseListingIntercepted, read: c.traverseFileIntercepted, text: c.traversePreviewText, error: c.traverseBackErrorCode, up: c.traverseUpCount, returned: c.traverseReturnedToRoot })}`),
      ...want(c.traversePdfReadCount === 1 && c.traversePdfActions === 2 && String(c.traversePdfOpenHref).startsWith("blob:") && c.traversePdfDownloadHref === c.traversePdfOpenHref && c.traversePdfDownloadName === "readable-47.pdf", `a readable PDF did not reuse one read for its named actions: ${JSON.stringify({ reads: c.traversePdfReadCount, actions: c.traversePdfActions, open: c.traversePdfOpenHref, download: c.traversePdfDownloadHref, filename: c.traversePdfDownloadName })}`),
      ...want(c.deniedPdfReadCount === 2 && c.deniedPdfFailure === "file-access-denied" && c.deniedPdfError === c.t("ui.next.screen.fileAccessDenied") && c.deniedPdfActions === 0 && c.deniedPdfRetry === 1 && c.deniedPdfRecoveryActions === 2 && String(c.deniedPdfRecoveryHref).startsWith("blob:") && c.deniedPdfRecoveryName === "denied-47.pdf" && c.deniedPdfBackErrorCode === "file-access-denied" && c.deniedPdfUpCount > 0, `an unreadable PDF exposed actions or failed to recover after permissions changed: ${JSON.stringify({ reads: c.deniedPdfReadCount, failure: c.deniedPdfFailure, error: c.deniedPdfError, actions: c.deniedPdfActions, retry: c.deniedPdfRetry, recoveryActions: c.deniedPdfRecoveryActions, recoveryHref: c.deniedPdfRecoveryHref, recoveryName: c.deniedPdfRecoveryName, backError: c.deniedPdfBackErrorCode, up: c.deniedPdfUpCount })}`),
      ...want(c.largeFileIntercepted && c.largeFileFailure === "file-too-large" && c.largeFileError === c.t("ui.next.screen.fileTooLarge") && c.largeFileActions === 0 && c.largeFileBackCount > 0 && c.largeFileReturned, `an oversized artifact lost its actionable limit guidance or Back recovery: ${JSON.stringify({ intercepted: c.largeFileIntercepted, failure: c.largeFileFailure, error: c.largeFileError, actions: c.largeFileActions, back: c.largeFileBackCount, returned: c.largeFileReturned })}`),
      ...want(c.offlinePreviewAttempts >= 2 && c.offlinePreviewActions === 0 && !String(c.offlinePreviewError).includes("effect is unknown"), "an unavailable preview lacked a retry or still exposed invalid actions"),
      ...want(c.staleBoxState?.box === c.workspaceBox && c.staleBoxState.preview === "" && c.staleBoxState.text === null && c.staleBoxState.error === "" && c.staleBoxState.previewObjectUrl === "" && c.staleBoxState.previewReady === false, "a stale file response changed the current Box panel"),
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
      // The page is slow to read what was just sent, and the person scrolls up meanwhile with the wheel: the read coming back leaves them there (INV-3544).
      let held = 0, letGo; const released = new Promise(resolve => { letGo = resolve; }), hold = async route => { held++; await released; await route.continue(); };
      await c.page.route("**/api/transcript?*", hold);
      try {
        await c.send(followup, followup);
        await waitUntil("the read after sending held", async () => held > 0, 5000, 50);
        const reader = () => c.page.evaluate(() => {
          const view = document.getElementById("view"), top = view.getBoundingClientRect().top;
          const node = [...view.querySelectorAll(".thread [data-entry-key]")].find(one => one.getBoundingClientRect().bottom > top + 1);
          return { mode: chatScroll.mode, room: view.scrollHeight - view.clientHeight, at: `${node?.dataset.entryKey} ${node && Math.round((node.getBoundingClientRect().top - top) / 4)}` };
        });
        const over = await c.page.locator("#view").boundingBox();
        await c.page.mouse.move(over.x + over.width / 2, over.y + over.height / 2);
        await c.page.evaluate(() => { chat.jump = true; }); // still owed: a redraw since Send, for something else that arrived, pays it early
        await c.page.mouse.wheel(0, -400); await c.page.waitForTimeout(300);
        const scrolledTo = await reader();
        letGo(); await c.idle();
        c.readerHeld = [scrolledTo, await reader()];
      } finally { letGo(); await c.page.unroute("**/api/transcript?*", hold); }
      await c.page.evaluate(() => { const view = document.getElementById("view"); scrollToEnd(view); });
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
      // From the list of work sent out, a run is read on the right (INV-3532): the middle stays where it was, place and draft included.
      // The place is what is on screen, not a number of pixels: the run's card may grow a line meanwhile. At the end one stays at the end.
      const middle = () => c.page.evaluate(() => {
        const view = document.getElementById("view"), top = view.getBoundingClientRect().top;
        const held = { conversation: chat.conversation, agent: chat.agentId, draft: document.getElementById("composer-text").value };
        window.walkMiddle ??= view.scrollHeight - view.scrollTop - view.clientHeight < 80 ? "end" : [...view.querySelectorAll(".thread [data-entry-key]")].find(node => node.getBoundingClientRect().bottom > top + 1).dataset.entryKey;
        const node = [...view.querySelectorAll(".thread [data-entry-key]")].find(one => one.dataset.entryKey === window.walkMiddle);
        return { ...held, at: window.walkMiddle === "end" ? view.scrollHeight - view.scrollTop - view.clientHeight < 80 : node ? Math.round((node.getBoundingClientRect().top - top) / 4) : "gone", from: window.walkMiddle };
      });
      await c.page.fill("#composer-text", "half a sentence");
      await c.page.locator("#screen-toggle").evaluate(node => node.click()); await c.page.locator("#screen-tab-out").click();
      const listed = c.page.locator("#screen-body .side-tab .row", { hasText: c.workerTitle }).first();
      await waitFor("the run listed in the work sent out", listed, { state: "visible", timeout: 10000 });
      const before = await middle();
      await listed.locator(".open").click();
      const aside = c.page.locator("#screen-body .beside-session");
      await waitFor("the run's head on the right", aside.locator(".fork-pane"), { state: "visible", timeout: 10000 });
      await waitUntil("the run's steps on the right", async () => (await aside.locator(".thread .fold").count()) > 0, 20000, 100);
      c.besideBackWords = await aside.locator(".beside-back").innerText();
      c.besideMiddle = [before, await middle()].map(one => JSON.stringify(one));
      await aside.locator(".beside-back").click();
      c.besideReturned = await until(c.page, () => listed.isVisible(), 5000, 50);
      c.besideMiddle.push(JSON.stringify(await middle()));
      await c.page.fill("#composer-text", ""); await c.page.locator("#screen-close").click();
      // Its chip in the conversation opens the same thing in the same place (INV-3533): on the right, read only, the middle
      // where it was, and the chip marked for as long as it is open.
      const pane = c.page.locator("#screen-body .fork-pane"), steps = c.page.locator("#screen-body .thread .fold");
      // The middle gets narrower when the right side opens, so its lines wrap again: the place is what is on screen, not a number of pixels.
      // Resolve and measure in one browser task. A detached chip has top 0, so a
      // second protocol round trip can report minus the view offset as its position.
      const chipAt = () => chip.evaluateAll(nodes => {
        if (nodes.length !== 1 || !nodes[0].getClientRects().length) throw new Error("Expected one rendered worker chip");
        return Math.round(nodes[0].getBoundingClientRect().top - document.getElementById("view").getBoundingClientRect().top);
      });
      // Scrolled to and the page has heard of it: a redraw in the very frame of the scroll still follows the end.
      await waitUntil("the run's card in view, the end left", async () => {
        await chip.evaluate(node => node.scrollIntoView({ block: "center" })); await c.page.waitForTimeout(200);
        return await c.page.evaluate(() => chatScroll.mode === "reading") && await chipAt() >= 0;
      }, 5000, 100);
      const chipTop = await chipAt();
      // The card was seen to move here twice and never again under a trace (INV-3544): who moved the view is kept, for the message of the next time.
      await c.page.evaluate(() => {
        const view = document.getElementById("view"), own = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop"); window.walkMoves = [];
        const note = what => window.walkMoves.push(`${Math.round(performance.now())} ${what} ${chatScroll.mode} jump=${chat.jump} height=${view.scrollHeight}/${view.clientHeight}`);
        Object.defineProperty(view, "scrollTop", { configurable: true, get() { return own.get.call(this); }, set(value) {
          const was = own.get.call(this); own.set.call(this, value);
          note(`${Math.round(was)}->${Math.round(own.get.call(this))} by ${new Error().stack.split("\n").slice(2, 6).map(line => line.trim().split(" ")[1]).join("<")}`);
        } });
        window.walkScrolled = () => note(`scrolled to ${Math.round(view.scrollTop)}`);
        view.addEventListener("scroll", window.walkScrolled);
        note(`at ${Math.round(view.scrollTop)}`);
      });
      await chip.click();
      await waitFor("the run on the right after its chip", pane, { state: "visible", timeout: 5000 });
      await c.page.waitForTimeout(200);
      c.chipMoved = [chipTop, await chipAt(), await c.page.evaluate(() => chat.conversation)];
      c.chipMoves = await c.page.evaluate(() => { const view = document.getElementById("view"); delete view.scrollTop; view.removeEventListener("scroll", window.walkScrolled); return window.walkMoves; });
      // The conversation draws its cards again on its own, without the right side drawing: the new card is marked too.
      c.workerMarked = await c.page.evaluate(() => { const view = document.createElement("div"); renderThread(view); return view.querySelectorAll(".fork-chip .opened-mark").length; });
      c.workerSayHidden = !(await c.page.locator("#screen-say").isVisible());
      await waitUntil("worker tool fold available", async () => (await steps.count()) > 0, 20000, 100);
      const readDone = () => c.page.evaluate(() => (besideShown()?.entries || []).some(entry => entry.kind === "tools" && (entry.tools || []).some(tool =>
        tool.name === "read_file" && !tool.isError && typeof tool.result === "string" && tool.result.includes("Fictional acceptance content."))));
      await waitUntil("completed read_file result visible", readDone, 20000, 100);
      c.workerToolHistory = await readDone();
      await steps.locator("summary").first().click();
      const fileLink = c.page.locator("#screen-body .thread .fold .workspace-file-path").first();
      await waitFor("completed file path link visible", fileLink, { state: "visible", timeout: 10000 });
      c.workerFileLink = await fileLink.getAttribute("aria-label");
      await fileLink.click();
      await waitUntil("completed file path opens in Files", async () => c.page.evaluate(path =>
        screen2.open && screen2.tab === "files" && screen2.preview === path && screen2.text !== null, c.workerPath), 15000, 100);
      c.workerOpenedPath = await c.page.evaluate(() => screen2.preview);
      c.workerPreviewHeading = await c.page.locator("#screen-body .report h1").textContent();
      // Back from the file leads to the run it was opened in, as it was left.
      c.workerFileBack = await c.page.locator("#screen-body .files button.file").first().innerText();
      await c.page.locator("#screen-body .files button.file").first().click();
      await waitFor("the run again after its file", pane, { state: "visible", timeout: 5000 });
      c.workerFoldAfterRedraw = await steps.first().evaluate(node => node.open);

      const contract = pane.locator(".fork-contract");
      await waitFor("what was handed over, folded, over the run", contract.locator("summary"), { state: "visible", timeout: 5000 });
      c.workerContractFolded = !(await contract.evaluate(node => node.open));
      await pane.locator(`[data-fork-stop="${c.workerId}"]`).click();
      // The first press says what becomes of what the run found and of what it was sent for (INV-2741); the second stops it.
      const stopWords = pane.locator(`[data-fork-stop-words="${c.workerId}"]`);
      c.workerStopWords = await stopWords.waitFor({ state: "visible", timeout: 5000 }).then(() => stopWords.innerText(), () => "");
      // The cancellation event can reach the page before the POST response.
      const [cancelled] = await Promise.all([
        c.page.waitForResponse(res => new URL(res.url()).pathname === "/api/forks/cancel" &&
          res.request().method() === "POST" && res.request().postDataJSON()?.forkId === c.workerId, { timeout: 10000 }),
        pane.locator(`[data-fork-stop-confirm="${c.workerId}"]`).click(),
      ]);
      const status = () => c.page.evaluate(() => besideShown()?.about.fork?.status ?? "");
      await waitUntil("worker cancelled after Stop", async () => (await status()) === "cancelled", 10000, 50);
      c.workerCancelStatus = cancelled.status();
      c.workerStatus = await status();
      c.workerContractAfterStop = await contract.evaluate(node => node.open);
      c.workerFoldAfterStop = await steps.first().evaluate(node => node.open);
      const stoppedFileLink = c.page.locator("#screen-body .thread .fold .workspace-file-path").first();
      await waitFor("completed file path link visible after Stop", stoppedFileLink, { state: "visible", timeout: 10000 });
      c.workerFileLinkAfterStop = await stoppedFileLink.getAttribute("aria-label");
      await stoppedFileLink.click();
      await waitUntil("completed file path reopens in Files after Stop", async () => c.page.evaluate(path =>
        screen2.open && screen2.tab === "files" && screen2.preview === path, c.workerPath), 15000, 100);
      c.workerOpenedAfterStop = await c.page.evaluate(() => screen2.preview);
      await c.page.locator("#screen-body .files button.file").first().click();
      await c.page.locator("#view").evaluate(view => { view.scrollTop = 0; });
      await c.page.locator("#screen-body [data-locate]").click();
      c.workerLocated = await until(c.page, () => chip.evaluate(node => {
        const at = node.getBoundingClientRect(), view = document.getElementById("view").getBoundingClientRect();
        return at.top >= view.top && at.bottom <= view.bottom;
      }), 5000, 50) && await c.page.evaluate(() => chat.conversation === "main" && !!besideShown());
      await c.page.locator("#screen-body .beside-back").click();
      c.workerUnmarked = await chip.locator(".opened-mark").count();
      await c.page.locator("#screen-close").click();
      await c.idle();
    },
    expect: async c => [
      ...want(c.readerHeld.every(one => one.mode === "reading") && c.readerHeld[0].at === c.readerHeld[1].at,
        `scrolling up while the sent message was still being read did not keep the reader there: ${JSON.stringify(c.readerHeld)}`),
      ...want(c.workerAnchor?.afterSpawn, "the worker pill is not directly below the reply that spawned it"),
      ...want(c.workerAnchor?.beforeFollowup, "the worker pill moved below a later unrelated user message"),
      ...want(c.workerAnchor?.beforeFollowupReply, "the worker pill moved below a later unrelated assistant reply"),
      ...want(new Set(c.besideMiddle).size === 1 && c.besideMiddle[0].includes('"main"'), `reading a run on the right moved the middle: ${c.besideMiddle.join(" / ")}`),
      ...want(inc(c.besideBackWords, c.t("ui.next.screen.out")) && c.besideReturned === true, `the run on the right has no way back to the list it was opened from: "${c.besideBackWords}"`),
      ...want(c.chipMoved[2] === "main" && Math.abs(c.chipMoved[0] - c.chipMoved[1]) <= 4, `the run's chip did not stay where it was pressed: ${JSON.stringify(c.chipMoved)}; what moved the view: ${JSON.stringify(c.chipMoves)}`),
      ...want(c.workerSayHidden === true, "a background run offers a box to write to it"),
      ...want(c.workerMarked === 1 && c.workerUnmarked === 0, `the chip is not marked exactly while its run is open: ${c.workerMarked}, ${c.workerUnmarked}`),
      ...want(inc(c.workerFileBack, c.workerTitle), `back from a file opened in the run does not name the run: "${c.workerFileBack}"`),
      ...want(c.workerLocated === true, "Show in conversation did not bring the run's chip into view with the conversation and the run left as they were"),
      ...want(c.workerToolHistory === true, "the read_file call has no completed result in the worker transcript"),
      ...want(c.workerFileLink === c.workerPath, `the completed read_file path is not a clickable file reference: ${c.workerFileLink}`),
      ...want(c.workerOpenedPath === c.workerPath && c.workerPreviewHeading === "Synthetic workspace report", "the completed tool's file reference did not open the file in Files"),
      ...want(c.workerFoldAfterRedraw === true, "the open tool history collapsed when the page redrew"),
      ...want(inc(c.workerStopWords, c.t("ui.next.stopWork.fork.findings", { agent: "Ada" })) && inc(c.workerStopWords, c.t("ui.next.stopWork.fork.final")), `Stop did not first say what becomes of the run's findings and that it cannot be resumed: "${c.workerStopWords}"`),
      ...want(c.workerCancelStatus === 200 && c.workerStatus === "cancelled", `Stop was not acknowledged in the UI by /api/forks/cancel: ${c.workerCancelStatus}, ${c.workerStatus}`),
      ...want(c.workerContractFolded === true && c.workerContractAfterStop === false, "what was handed over was not folded, or opened by itself when Stop redrew the page"),
      ...want(c.workerFoldAfterStop === true, "the open tool history collapsed after Stop redrew the page"),
      ...want(c.workerFileLinkAfterStop === c.workerPath && c.workerOpenedAfterStop === c.workerPath, "the file link was incomplete or unusable after Stop redrew the page"),
    ],
    note: () => "Stop acknowledgement/UI state only; process exit is runtime acceptance evidence",
    needs: 0,
  },
  {
    // INV-3544: Send asks for the end when it is answered, and an answer may come after the reply was read; a read further back asked for it too.
    name: "what somebody went to while their message was being sent stays on screen, and so does what they read when older messages are read in",
    act: async c => {
      await c.open(); await until(c.page, () => c.page.evaluate(() => chat.loadedFor === chat.agentId), 10000, 50);
      const lines = n => Array.from({ length: 8 }, (_, i) => `Synthetic place ${n}, line ${i + 1}.`).join("\n");
      for (const n of [1, 2, 3]) { await c.send(lines(n)); await c.idle(); }
      // Hold the real messages fixed across a tool pause. Place the top edge
      // inside a message, where the old idle renderer made room under the last one.
      c.pauseOffsets = await c.page.evaluate(() => {
        const view = document.getElementById("view"), thread = view.querySelector(".thread");
        const live = chat.live, spacer = document.createElement("div");
        try {
          chat.live = { text: "Working" };
          scrollToEnd(view);
          const top = view.getBoundingClientRect().top;
          const row = [...thread.children].map(n => n.getBoundingClientRect()).find(r => r.bottom > top + 24 && r.height > 30);
          if (!row || !view.scrollTop) throw Error("No scrollable message for the tool pause");
          spacer.style.height = Math.round(row.bottom - top - 20) + "px";
          thread.append(spacer);
          const working = chat.live;
          return [working, null, working].map(phase => {
            chat.live = phase;
            scrollToEnd(view);
            return view.scrollTop;
          });
        } finally {
          spacer.remove(); chat.live = live; scrollToEnd(view);
        }
      });
      const at = key => c.page.evaluate(key => {
        const view = document.getElementById("view"), top = view.getBoundingClientRect().top, nodes = [...view.querySelectorAll(".thread [data-entry-key]")];
        const node = key ? nodes.find(one => one.dataset.entryKey === key) : nodes.find(one => one.getBoundingClientRect().bottom > top + 5 && one.getBoundingClientRect().top < top + view.clientHeight);
        return { key: node?.dataset.entryKey, top: node ? Math.round(node.getBoundingClientRect().top - top) : null, foot: node ? Math.round(node.getBoundingClientRect().bottom - top) : null, left: view.scrollHeight - view.scrollTop - view.clientHeight, entries: chat.entries.length };
      }, key);
      let taken = 0, letGo; const released = new Promise(resolve => { letGo = resolve; });
      const hold = async route => { const response = await route.fetch(); taken++; await released; await route.fulfill({ response }); };
      await c.page.route("**/api/prompt", hold);
      try {
        await c.page.fill("#composer-text", lines(4)); await c.page.keyboard.press("Enter"); c.said.push(lines(4));
        await until(c.page, async () => taken > 0, 10000, 25);
        await until(c.page, c.quiet, 15000, 50); await c.page.waitForTimeout(500); // not idle(): that waits for the answer held here
        // To an earlier request of theirs, by the list of what they asked.
        await c.page.evaluate(words => {
          const list = [...document.querySelectorAll(".thread details.fold")].find(one => one.querySelector(":scope > summary").textContent === words);
          list.open = true; [...list.querySelectorAll("button")].at(-1).click();
        }, await c.page.evaluate(() => t("ui.next.chat.yours", { n: chat.entries.filter(entry => entry.kind === "text" && entry.role === "user").length })));
        await c.page.waitForTimeout(200);
        const went = await at();
        c.jumpClear = await c.page.evaluate(() => {
          const jump = document.getElementById("chat-jump").getBoundingClientRect();
          return jump.height > 0 && jump.top >= document.getElementById("view").getBoundingClientRect().bottom - 1;
        });
        letGo();
        await until(c.page, () => c.page.evaluate(() => !chatComposer.pending.size), 10000, 25); await c.idle();
        c.wentTo = [went, await at(went.key)];
      } finally { letGo(); await c.page.unroute("**/api/prompt", hold); }
      // A conversation longer than what is read of it.
      await c.page.evaluate(() => { chat.tail = 5; loadThread(); });
      await until(c.page, () => c.page.evaluate(() => chat.entries[0]?.skipped > 0), 10000, 50);
      const earlier = c.page.locator(".thread > button.elsewhere", { hasText: await c.page.evaluate(() => t("ui.next.chat.earlier", { n: chat.entries[0].skipped })) });
      // Topics older than the first message read stand above the button: with it at the top of the view, what is on screen is what follows it.
      // Found and scrolled to in one go: a redraw in between leaves a button that is no longer in the page, and scrolling to that does nothing (INV-3896).
      await until(c.page, () => earlier.evaluateAll(([node]) => {
        const view = document.getElementById("view"); if (!node) return false;
        node.scrollIntoView({ block: "start" }); return view.scrollHeight - view.scrollTop - view.clientHeight > 80;
      }), 10000, 50);
      await c.page.waitForTimeout(200);
      const read = await at(); await earlier.click();
      await until(c.page, async () => (await at()).entries > read.entries, 10000, 50); await c.page.waitForTimeout(300);
      c.readBack = [read, await at(read.key)];
      c.readNew = await c.page.evaluate(() => chatJump.unseen > 0 || document.getElementById("chat-jump").dataset.fresh === "1");
      // The same from the very end, with the button on screen there (INV-3896), and a message after it is followed.
      // By the foot of the message: the first one read says whose it is above its words, and no longer does with others before it.
      c.readAtEnd = [];
      for (const tail of [1, 2, 3]) {
        await c.page.evaluate(tail => { chat.tail = tail; loadThread(); }, tail);
        await until(c.page, () => c.page.evaluate(tail => chat.entries[0]?.skipped > 0 && chat.entries.length === tail + 1, tail), 10000, 50); await c.page.waitForTimeout(300);
        await c.page.evaluate(() => scrollToEnd(document.getElementById("view"))); await c.page.waitForTimeout(150);
        const end = await at();
        await c.page.evaluate(() => { const words = t("ui.next.chat.earlier", { n: chat.entries[0].skipped }); [...document.querySelectorAll(".thread > button.elsewhere")].find(one => one.textContent === words).click(); });
        await until(c.page, async () => (await at()).entries > end.entries, 10000, 50); await c.page.waitForTimeout(300);
        c.readAtEnd.push([end, await at(end.key)]);
      }
      await c.send("Synthetic last word."); await c.idle(); c.endAfter = (await at()).left;
      await c.page.evaluate(() => { chat.tail = 0; loadThread(); scrollToEnd(document.getElementById("view")); }); await c.idle();
    },
    // The same message, found both times: a missing one has no place to compare.
    expect: async c => { const stayed = ([a, b]) => !!a.key && a.key === b.key && Number.isFinite(a.top) && Number.isFinite(b.top) && Math.abs(a.top - b.top) <= 4; return [
      ...want(Math.max(...c.pauseOffsets) - Math.min(...c.pauseOffsets) <= 1, "tool pause moved the conversation: " + c.pauseOffsets),
      ...want(c.wentTo[0].left > 200 && stayed(c.wentTo), `the answer to what was sent took the person from the message they had gone to: ${JSON.stringify(c.wentTo)}`),
      ...want(c.jumpClear, "Latest is missing or covers the message being read"),
      ...want(c.readNew === false, "the older messages read in are announced as new"),
      ...want(c.readBack[0].left > 80 && c.readBack[1].entries > c.readBack[0].entries && stayed(c.readBack), `reading older messages in moved what was being read: ${JSON.stringify(c.readBack)}`),
      ...want(c.readAtEnd.every(pair => pair[0].left <= 4 && pair[1].entries > pair[0].entries && !!pair[0].key && pair[0].key === pair[1].key && Math.abs(pair[0].foot - pair[1].foot) <= 4), `reading older messages in from the end moved what was on screen: ${JSON.stringify(c.readAtEnd)}`),
      ...want(c.endAfter <= 4, `what was said after older messages were read in from the end is not followed: ${c.endAfter} px short`),
    ]; },
    needs: 0,
  },
  {
    name: "a request that kept a sign-in from before tasks kept the roster id: on a one-person installation Needs you offers its answers, and it can be closed",
    when: c => c.meta.nobodysWait !== undefined,
    act: async c => {
      const waits = c.meta.nobodysWait, task = async () => (await c.get("/api/tasks/item?task=" + waits.id)).task;
      // Put off by the fixture until here, so the steps before count only their own. One person holds every name here, so
      // the record is theirs: the row offers the answers, not "this is not yours". With members it is nobody's — an Admin's
      // row says so and closes it, which goal-resume.test.ts and next-page-ui.test.ts hold (INV-3434, INV-3436); the walk
      // has no second member. The answer is not pressed here: it would be a bubble in a conversation later steps count.
      await c.api("/api/tasks/update", { id: waits.id, snoozeUntil: "" });
      await c.open();
      await until(c.page, async () => needsCount(await c.seen()) === 1, 10000, 250).catch(() => {});
      await c.page.locator("#needs").click();
      const row = c.page.locator(`#view .row[data-item="question:${waits.id}"]`);
      c.oldListed = await row.waitFor({ state: "visible", timeout: 10000 }).then(() => true, () => false);
      c.oldRow = c.oldListed ? await row.innerText() : "";
      c.oldVerdict = (await task())?.mayAnswer;
      c.oldOffers = c.oldListed ? await row.getByRole("button", { name: "By month", exact: true }).count() : 0;
      await c.api("/api/tasks/update", { id: waits.id, status: "dropped" });
      c.oldGone = await row.waitFor({ state: "detached", timeout: 10000 }).then(() => true, () => false);
      c.oldAfter = (await task())?.status;
      await c.open();
    },
    expect: async c => [
      ...want(c.oldListed && c.oldVerdict === true && c.oldOffers === 1, `Needs you does not offer its answers (listed ${c.oldListed}, mayAnswer ${c.oldVerdict}): "${c.oldRow}"`),
      ...want(!inc(c.oldRow, c.t("ui.next.need.nobodys")) && !inc(c.oldRow, c.t("ui.next.need.notYours")), `its row says it is not theirs: "${c.oldRow}"`),
      ...want(c.oldAfter === "dropped" && c.oldGone, `closing it did not take it off the list (status ${c.oldAfter}, gone ${c.oldGone})`),
    ],
    needs: 0,
  },
  {
    // INV-2676: on 2026-12-03 a record the host had opened itself held a conversation and every routine in it, and the
    // page had no place it could be opened from: such records were a count on the System page.
    name: "a record the host opened waits in a conversation: Needs you lists it, its agent's page names it and opens its panel, All work leaves it out, System work lists it",
    when: c => c.meta.hostWork !== undefined,
    act: async c => {
      const held = c.meta.hostWork, progress = () => c.get(`/api/progress?agent=${c.meta.agent}&conversation=${held.conversation}`);
      c.heldBefore = (await progress()).attention;
      // Put off by the fixture until here, so the steps before count only their own; looked at again now, it waits on somebody.
      await c.api("/api/tasks/update", { id: held.id, snoozeUntil: "" });
      const listed = async () => ((await c.get("/api/attention")).mine ?? []).find(item => item.holds !== undefined);
      await until(c.page, async () => (await listed()) !== undefined, 10000, 200);
      c.heldItem = await listed();
      await c.open();
      await until(c.page, async () => needsCount(await c.seen()) === 1, 10000, 250);
      await c.page.locator("#needs").click();
      await c.page.locator("#view .row", { hasText: held.title }).first().waitFor({ state: "visible", timeout: 10000 });
      c.heldRow = await c.page.locator("#view .row", { hasText: held.title }).first().innerText();
      // On its agent's page: one line naming it, and pressing it opens its panel.
      await c.open();
      const line = c.page.locator(`.thread .pin[data-holds="${held.id}"]`);
      c.heldLineShown = await line.waitFor({ state: "visible", timeout: 10000 }).then(() => true, () => false);
      c.heldLine = c.heldLineShown ? await line.innerText() : "";
      if (c.heldLineShown) { await line.click(); await c.page.locator("#panel-inner h3").waitFor({ state: "visible", timeout: 10000 }); c.heldLinePanel = await c.page.locator("#panel-inner h3").innerText(); await c.page.locator("#panel-close").click(); }
      await c.page.locator('[data-nav="work"]').click();
      await c.page.locator("#work-system").waitFor({ state: "visible", timeout: 5000 });
      c.heldInDefault = await c.page.locator("#view .row .title", { hasText: held.title }).count();
      await c.page.locator("#work-system").click();
      const row = c.page.locator("#view .row", { hasText: held.title });
      await row.waitFor({ state: "visible", timeout: 10000 });
      c.heldHint = await c.page.locator("#view-hint").innerText();
      await row.locator("button.open").click();
      await c.page.locator("#panel-inner h3").waitFor({ state: "visible", timeout: 10000 });
      c.heldPanel = await c.page.locator("#panel-inner h3").innerText();
      // Stop is in the work's "…" menu, not a red button at the foot (INV-2741).
      c.heldStop = await c.page.locator("#panel-inner .foot .split-act .split-menu button").first().textContent();
      c.heldRedStop = await c.page.locator("#panel-inner .foot button.act-danger").count();
      await c.open();
    },
    expect: async c => [
      ...want(c.heldBefore?.status === "waiting" && c.heldBefore?.taskId === c.meta.hostWork.id, `the record does not hold its conversation to begin with: ${JSON.stringify(c.heldBefore)}`),
      ...want(c.heldItem?.ref === c.meta.hostWork.id && inc(c.heldRow, c.t("ui.next.inbox.holds", { agent: "Ada" })), `Needs you does not list the record that holds a conversation, in the page's words: ${JSON.stringify(c.heldItem)} / "${c.heldRow}"`),
      ...want(c.heldLineShown && inc(c.heldLine, c.meta.hostWork.title) && inc(c.heldLine, c.t("ui.next.inbox.holds", { agent: "Ada" })), `its agent's page does not name it: "${c.heldLine}"`),
      ...want(c.heldLinePanel === c.meta.hostWork.title, `the line on its agent's page did not open the record's panel: "${c.heldLinePanel}"`),
      ...want(c.heldInDefault === 0, "All work lists the host's own record beside what people asked for"),
      ...want(inc(c.heldHint, c.t("ui.next.work.systemHint")), `the list does not say what System work is: "${c.heldHint}"`),
      ...want(c.heldPanel === c.meta.hostWork.title, `its row did not open its panel: "${c.heldPanel}"`),
      ...want(c.heldStop === c.t("ui.next.stopWork.item") && c.heldRedStop === 0, `the panel's "…" menu offers no "${c.t("ui.next.stopWork.item")}", or Stop is still a red button: "${c.heldStop}", ${c.heldRedStop}`),
    ],
    needs: 1,
  },
  {
    // INV-2741: Stop moved into the "…" menu and says what it cuts off; with nothing running or waiting it stops at once.
    name: "stopped from its panel's \"…\" menu: nothing was running or waiting, so it stops at once and says what ended; the record has ended, its conversation is no longer held, and it has left System work, Needs you and its agent's page",
    when: c => c.meta.hostWork !== undefined,
    act: async c => {
      const held = c.meta.hostWork, foot = c.page.locator("#panel-inner .foot");
      await c.page.locator('[data-nav="work"]').click();
      await c.page.locator("#work-system").click();
      await c.page.locator("#view .row", { hasText: held.title }).locator("button.open").click();
      await foot.locator(".split-act > button").click();
      await foot.locator(".split-menu button", { hasText: c.t("ui.next.stopWork.item") }).click();
      // Nothing of it runs or waits: no confirmation, and the page says what ended. A confirmation here would be a list of
      // what it cuts off, read as it stands, and pressed so the rest of the step still runs.
      const said = c.page.locator("#toast", { hasText: held.title });
      c.heldAsked = await foot.locator("[data-stop-work]").waitFor({ state: "visible", timeout: 1500 }).then(() => foot.locator("[data-stop-work]").innerText(), () => "");
      if (c.heldAsked) await foot.locator("[data-stop-work] button.act-danger").click();
      c.heldSaid = await said.waitFor({ state: "visible", timeout: 10000 }).then(() => said.innerText(), () => "");
      const ended = async () => ["dropped", "done"].includes((await c.get(`/api/tasks/item?task=${held.id}`)).task?.status);
      await until(c.page, ended, 15000, 200);
      c.heldEnded = (await c.get(`/api/tasks/item?task=${held.id}`)).task;
      c.heldAfter = (await c.get(`/api/progress?agent=${c.meta.agent}&conversation=${held.conversation}`)).attention;
      await c.page.locator("#panel-close").click();
      await until(c.page, async () => (await c.page.locator("#view .row", { hasText: held.title }).count()) === 0, 10000, 200);
      c.heldListed = await c.page.locator("#view .row", { hasText: held.title }).count();
      c.heldEmpty = await c.page.locator("#view").innerText();
      c.heldStillListed = ((await c.get("/api/attention")).mine ?? []).some(item => item.holds !== undefined);
      await c.open();
      c.heldLineLeft = await c.page.locator(".thread .pin[data-holds]").count();
    },
    expect: async c => [
      ...want(c.heldAsked === "" && inc(c.heldSaid, c.t("ui.next.stopWork.endedNothing", { title: c.meta.hostWork.title })), `with nothing running or waiting it did not stop at once and say what ended: asked "${c.heldAsked}", said "${c.heldSaid}"`),
      ...want(c.heldEnded?.status === "dropped", `the record did not end: ${JSON.stringify({ status: c.heldEnded?.status, work: c.heldEnded?.work })}`),
      ...want(c.heldAfter?.status !== "waiting", `its conversation is still held: ${JSON.stringify(c.heldAfter)}`),
      ...want(c.heldListed === 0 && inc(c.heldEmpty, c.t("ui.next.work.systemEmpty")), `System work still lists what was stopped: "${c.heldEmpty.slice(0, 200)}"`),
      ...want(c.heldStillListed === false && c.heldLineLeft === 0, `what was stopped is still under Needs you (${c.heldStillListed}) or named in its conversation (${c.heldLineLeft})`),
    ],
    needs: 0,
  },
  {
    // INV-2676: a background run was reachable only from the conversation that sent it; from the work it was sent out for,
    // nobody could see which runs it had.
    name: "an unfinished request without a wake explains how to continue on its own panel",
    when: c => c.meta.hostWork !== undefined,
    act: async c => {
      await c.open();
      await until(c.page, async () => c.page.evaluate(() => chat.loadedFor === chat.agentId), 10000, 50);
      const progress = async () => (await c.get(`/api/progress?agent=${c.meta.agent}&conversation=main`)).attention;
      await c.send(c.w.planOnly);
      await c.idle();
      c.planBefore = await progress();
      await c.page.locator('[data-nav="work"]').click();
      await c.page.fill("#work-find", c.w.planOnly);
      await c.page.locator("#view .row", { hasText: c.w.planOnly }).first().locator("button.open").click({ timeout: 10000 });
      const panel = c.page.locator("#panel-inner");
      await panel.getByText(c.t("ui.wr.blocker.handoff"), { exact: true }).first().waitFor({ timeout: 10000 });
      await panel.getByRole("button", { name: c.t("ui.next.act.openChat"), exact: true }).first().click({ timeout: 10000 });
      await c.send(c.w.resumePlan);
      await c.idle();
      c.planAfter = await progress();
    },
    expect: async c => [
      ...want(c.planBefore?.wait === "handoff", "a written promise created a wake or hid unfinished work"),
      ...want(c.planBefore?.taskId && c.planAfter?.taskId === c.planBefore.taskId && c.planAfter?.status === "answered",
        `continuing lost the original work: ${JSON.stringify([c.planBefore, c.planAfter])}`),
    ],
    needs: 0,
  },
  {
    name: "work that sent out two background runs lists both on its panel; one opens the inspector, which names the work and leads back to it",
    when: c => c.meta.hostWork !== undefined,
    act: async c => {
      await c.open();
      await until(c.page, async () => c.page.evaluate(() => chat.loadedFor === chat.agentId), 10000, 50);
      const boxId = await c.page.evaluate(() => next.agents[chat.agentId]?.boxId ?? "");
      const path = `${String((await c.get(`/api/files?boxId=${encodeURIComponent(boxId)}`)).root ?? "").replace(/\/+$/, "")}/examples/demo/pair.md`;
      await c.api("/api/file", { path, base64: Buffer.from("# Synthetic pair report\n").toString("base64") });
      await c.send(`${c.w.workerPair} ${path}`);
      await c.idle();
      // The work the runs were sent out for is the one this conversation was on: the request itself, or what it continued.
      const sent = () => c.page.evaluate(() => (chat.forks || []).filter(fork => / [AB]$/.test(fork.title)).map(fork => fork.taskId || ""));
      await until(c.page, async () => (await sent()).filter(Boolean).length === 2, 20000, 200);
      const pairTask = (await sent())[0]; // read here: opening a run's own page leaves this conversation's list of runs behind
      const missing = c.page.locator(".thread .fork-chip").filter({ has: c.page.locator(".fork-chip-title", { hasText: / B$/ }) }).first();
      await missing.locator(".fork-chip-badge", { hasText: c.t("ui.next.fork.returned") }).waitFor({ timeout: 15000 });
      c.missingReason = await missing.locator(".fork-chip-sub").innerText();
      await missing.click();
      const pane = c.page.locator(".fork-pane");
      await pane.getByText(c.t("ui.next.fork.returnedHint"), { exact: true }).waitFor({ timeout: 10000 });
      // What is said about it is said to the agent that sent it: the press goes to that conversation with the opening words drafted.
      await pane.getByRole("button", { name: c.t("ui.next.fork.followUp") }).click();
      c.closedMissing = await c.page.evaluate(() => chat.conversation === "main") && (await c.page.locator("#composer-text").inputValue()) !== "";
      await c.page.locator("#composer-text").fill("");
      c.pairWork = (await c.get(`/api/tasks/item?task=${pairTask}`)).task;
      // As a person finds it: All work, by its words.
      await c.page.locator('[data-nav="work"]').click();
      await c.page.fill("#work-find", c.pairWork?.title ?? "");
      const row = c.page.locator("#view .row", { hasText: c.pairWork?.title ?? "" });
      await row.first().waitFor({ state: "visible", timeout: 10000 });
      await row.first().locator("button.open").click();
      const chips = c.page.locator("#panel-inner .fork-chip");
      await chips.first().waitFor({ state: "visible", timeout: 10000 });
      c.pairChips = await chips.evaluateAll(nodes => nodes.filter(node => / [AB]$/.test(node.querySelector(".fork-chip-title")?.textContent ?? "")).map(node => ({ title: node.querySelector(".fork-chip-title")?.textContent ?? "", did: node.querySelector(".fork-chip-sub")?.textContent ?? "", state: node.querySelector(".fork-chip-badge")?.textContent ?? "" })));
      c.pairListed = await chips.count();
      c.pairHeading = await c.page.locator("#panel-inner h2", { hasText: c.t("ui.next.panel.forks", { n: c.pairListed }) }).count();
      await chips.filter({ has: c.page.locator(".fork-chip-title", { hasText: / A$/ }) }).first().click();
      await c.page.locator(".fork-pane h3").waitFor({ state: "visible", timeout: 10000 });
      c.pairInspector = await c.page.locator(".fork-pane h3").innerText();
      const back = c.page.locator(".fork-pane [data-fork-work]");
      c.pairBack = await back.innerText();
      await until(c.page, async () => (await c.page.locator("#screen-body .thread .fold").count()) > 0, 20000, 100);
      c.pairStream = await c.page.locator("#screen-body .thread .fold").count();
      await back.click();
      await c.page.locator("#panel-inner h3").waitFor({ state: "visible", timeout: 10000 });
      c.pairReturned = await c.page.locator("#panel-inner h3").innerText();
      await c.page.locator("#panel-close").click();
      await c.open();
    },
    expect: async c => [
      ...want(c.closedMissing && c.missingReason === c.t("ui.next.fork.returnedHint"), "a run that ended without a verdict must lead back to the conversation that sent it, with the follow-up drafted"),
      ...want(c.pairChips.some(chip => / B$/.test(chip.title) && chip.state === c.t("ui.next.fork.returned") && !chip.did.includes("unstated")), "a missing verdict is not a blocker"),
      ...want(c.pairChips?.length === 2 && c.pairHeading === 1, `the panel does not list the two runs under "${c.t("ui.next.panel.forks", { n: c.pairListed })}": ${JSON.stringify(c.pairChips)}`),
      ...want((c.pairChips ?? []).every(chip => chip.title && chip.did && chip.state), `a run's row lacks its state, its title or what it did last: ${JSON.stringify(c.pairChips)}`),
      ...want(c.pairInspector === c.pairChips?.[0]?.title, `the run did not open on its own page: "${c.pairInspector}"`),
      ...want(c.pairStream > 0, "the run's page opened from the panel did not read the run's steps"),
      ...want(inc(c.pairBack, c.t("ui.next.fork.ofWork", { work: c.pairWork?.title })), `the inspector does not say which work the run belongs to: "${c.pairBack}"`),
      ...want(c.pairReturned === c.pairWork?.title, `the way back did not open the work: "${c.pairReturned}"`),
    ],
    needs: 0,
  },
  {
    // INV-2695: what became of a question in a chat could be read only from a file on the server.
    name: "System → Events: a question taken to the background reads as still owed and opens its background work; one whose result was delivered reads as delivered",
    when: c => c.meta.events !== undefined,
    act: async c => {
      const { owed, delivered } = c.meta.events;
      await c.page.evaluate(() => navigateView("system"));
      const eventsTab = c.page.locator('[data-system-tab="events"]');
      await eventsTab.waitFor({ state: "visible", timeout: 10000 });
      await eventsTab.click();
      const row = id => c.page.locator(`#view .event-row[data-event="${id}"]`);
      c.eventsShown = await row(owed).waitFor({ state: "visible", timeout: 10000 }).then(() => true, () => false);
      c.eventOwed = c.eventsShown ? await row(owed).innerText() : "";
      c.eventDelivered = await row(delivered).innerText().catch(() => "");
      c.eventOpens = await row(owed).locator("button[data-fork]").count();
      if (c.eventOpens > 0) {
        // The press shows the agent's thread with the conversation the event was taken in asked for by name, and the inspector
        // on its run. That conversation is a door's chat, which the walk has none of (its words would be bubbles nobody typed
        // here), so the page asking for it is what is read; showing a topic that exists is the panel's walked path (openTaskFork).
        const asked = c.page.waitForRequest(request => request.url().includes("/api/conversations?") && request.url().includes("ids=feishu-oc_walk"), { timeout: 10000 }).then(() => "feishu-oc_walk", () => "");
        await row(owed).locator("button[data-fork]").click();
        c.eventForkWanted = [await c.page.evaluate(() => next.view), await asked, ...(await c.page.evaluate(() => [forkUi.wanted]))].join(" ");
      }
      await c.open();
    },
    expect: async c => [
      ...want(c.eventsShown, "the System page lists no Events"),
      ...want(inc(c.eventOwed, c.meta.events.words) && inc(c.eventOwed, c.t("ui.next.events.how.accepted")) && inc(c.eventOwed, c.t("ui.next.events.owed")), `the question still owed does not say so, with its words: "${c.eventOwed}"`),
      ...want(inc(c.eventOwed, c.t("ui.next.events.toChat", { chat: "feishu:oc_walk" })), `it does not say where its answer goes: "${c.eventOwed}"`),
      ...want(inc(c.eventDelivered, c.t("ui.next.events.how.delivered")) && !inc(c.eventDelivered, c.t("ui.next.events.owed")), `the delivered one does not read as delivered: "${c.eventDelivered}"`),
      ...want(c.eventOpens === 1 && c.eventForkWanted === "chat feishu-oc_walk pw-walk-1", `the owed one does not open its background work: ${c.eventOpens} / "${c.eventForkWanted}"`),
    ],
    needs: 0,
  },
  ...[false, true].map(previewOnly => ({
    name: "routine comparison identifies an unreproduced outcome and changed actions " + (previewOnly ? "in preview only" : "before approval"),
    act: async c => {
      const { page } = c, actions = [];
      const row = { slug: "book-return", name: "Book returns", kind: "schedule", mode: "auto", paused: false, observed: [], process: previewOnly ? undefined : { name: "Catalog" } };
      const actual = { run: "sample", at: "now", result: "blocked", sends: [], tools: [], gaps: [] };
      const before = { result: "done", answer: "Return", human: true, actions: ["ask"] };
      const after = { result: "done", answer: "Wait", human: false, actions: [] };
      const routes = [
        ["**/api/schedules", r => r.fulfill({ json: { defaultBox: "home", schedules: [row], runnerAgents: [] } })],
        ["**/api/schedules/runs?*", r => r.fulfill({ json: { runs: [{ at: "2026-10-01T00:00:00Z", manual: true, outcome: "blocked" }] } })],
        ["**/api/schedules/review", r => {
          const action = r.request().postDataJSON().action;
          actions.push(action);
          const view = { previewOnly, history: [], version: "v", failed: "a", control: "b" };
          return r.fulfill({ json: action === "inspect" ? view : { ...view, proposal: "Wait", comparisons: [
            { actual, before, after, changes: { baselineMismatch: true, human: true, actions: true } },
          ] } });
        }],
      ];
      for (const [pattern, serve] of routes) await page.route(pattern, serve);
      try {
        await c.open();
        await page.evaluate(() => navigateView("auto"));
        await page.locator("#view .row button.open").filter({ hasText: row.name }).click({ timeout: 5000 });
        const panel = page.locator("#view .runs details").filter({ hasText: c.t("ui.next.review.inspect") });
        const click = async key => {
          if (!await panel.evaluate(el => el.open)) await panel.locator("summary").first().click();
          await panel.getByRole("button", { name: c.t("ui.next.review." + key), exact: true }).click({ timeout: 5000 });
        };
        await click("inspect");
        await panel.getByText(c.t("ui.next.review.compare"), { exact: true }).waitFor({ state: "attached" });
        await click("compare");
        await panel.getByText(c.t("ui.next.review.proposal"), { exact: true }).waitFor({ state: "attached" });
        if (!await panel.evaluate(el => el.open)) await panel.locator("summary").first().click();
        const text = await panel.innerText();
        c.diffReview = want(["mismatch", "dropHelp", "actionsChanged"].every(k => text.includes(c.t("ui.next.review." + k))) &&
          text.includes(c.t("ui.next.review.approve")) === !previewOnly &&
          text.includes(c.t("ui.next.review.previewOnly")) === previewOnly && actions.join() === "inspect,compare", "review must show differences without approving");
      } finally {
        for (const [pattern, serve] of routes) await page.unroute(pattern, serve);
        await c.open();
      }
    },
    expect: async c => c.diffReview, needs: 0,
  })),
  {
    name: "routine result and delivery belongs to the selected run even when runs finish close together",
    act: async c => {
      const name = "WALK-ROUTINE-RESULT";
      const { slug } = await c.api("/api/automations", {
        name, body: "Report the synthetic result.", triggerType: "schedule", schedule: "0 0 1 1 *", timezone: "UTC",
      });
      await c.api("/api/schedules/resume", { slug });
      await c.page.evaluate(() => navigateView("auto"));
      const routine = c.page.locator("#view .row button.open").filter({ hasText: name });
      await routine.waitFor({ state: "visible" });
      const runs = () => c.get("/api/schedules/runs?slug=" + encodeURIComponent(slug));
      const page = await c.get("/api/schedules"), owner = page.schedules.find(row => row.slug === slug);
      const chosen = page.modelChoices[owner.runnerId][0];
      for (const n of [1, 2]) {
        await c.api("/api/schedules/model", { slug, boxId: owner.boxId || page.defaultBox, runnerId: owner.runnerId, model: n === 1 ? chosen.id : "" });
        await c.api("/api/schedules/run", { slug });
        if (!await until(c.page, async () => (await runs()).runs?.[0]?.said === `Result from run ${n}`, 30000, 100)) throw new Error(`routine run ${n} did not record its result`);
      }
      const [newer, older] = (await runs()).runs;
      if (!older.models?.includes(chosen.model) || !newer.models?.includes("walk")) {
        throw new Error("Expected the selected model and then the inherited one: " + JSON.stringify([older.models, newer.models]));
      }
      c.routineResultsClose = Date.parse(newer.at) - Date.parse(older.at) < 120000;
      const { schedules } = await c.get("/api/schedules");
      const fresh = schedules.find(row => row.slug === slug);
      const nextRun = fresh.nextRun;
      c.routineSnapshotStale = fresh.runnerId === c.meta.agent && !!fresh.lastResult && !await c.page.evaluate(slug =>
        settings.routines.find(row => row.slug === slug)?.lastResult, slug);
      const when = await c.page.evaluate(at => new Date(at).toLocaleString(document.documentElement.lang, { dateStyle: "medium", timeStyle: "short" }), nextRun);
      c.routineNextTime = await routine.innerText();
      c.routineExpectedTime = c.t("ui.next.auto.next", { when });
      await routine.click();
      const rows = c.page.locator("#view .runs .fact");
      c.routineResultTexts = [];
      // Each run opens on the right (INV-3533, INV-3264), its agent's main conversation in the middle: its own delivered text and what it was told over its own words.
      const whole = c.page.locator("#screen-body");
      for (const n of [2, 1]) {
        await rows.filter({ hasText: `Result from run ${n}` }).getByRole("button", { name: c.t("ui.next.run.open"), exact: true }).click();
        if (!await until(c.page, async () => (await whole.locator("[data-run-delivered]").allTextContents()).some(Boolean) && inc(await whole.locator(".thread").innerText().catch(() => ""), `Result from run ${n}`), 5000, 100)) throw new Error(`routine run ${n} did not show a result or its words`);
        c.routineResultTexts.unshift((await whole.locator("[data-run-delivered]").allTextContents())[0]);
        if (n === 2) {
          c.runOpenedText = await whole.innerText();
          c.runOpened = inc(c.runOpenedText, c.t("ui.next.run.brief")) && inc(await whole.locator(".beside-here").innerText(), name) && await c.page.evaluate(() => chat.conversation === "main");
        }
        await c.page.evaluate(() => navigateView("auto"));
        if (!await c.page.evaluate(() => auto.open)) await routine.click(); // still open: its runs are being read, and a press would close it
        await rows.first().waitFor();
      }
      await c.page.locator(".agent .title").getByText("Ada", { exact: true }).first().click();
      if (!await c.page.locator("#screen").isVisible()) await c.page.locator("#screen-toggle").click();
      // The agent's own timed tasks are a tab beside its conversation (INV-3301): a task opens on its runs, and a run opens
      // over them (INV-3533), holding that run's words and no other's, under a line that goes back.
      await c.page.locator('[data-screen="routines"]').click();
      if (await c.page.locator("#screen-body .beside-back").isVisible()) await c.page.locator("#screen-body .beside-back").click(); // the run opened last is still open here
      if (!await c.page.locator("#screen .side-tab .kid .open").first().isVisible()) await c.page.locator("#screen .side-tab .row").filter({ hasText: name }).locator(".open").click();
      await c.page.locator("#screen .side-tab .kid .open").first().click();
      const middle = c.page.locator("#screen-body .thread");
      c.defaultRoutineOpened = await until(c.page, async () => inc(await middle.innerText(), "Result from run 2"), 5000, 100)
        && !inc(await middle.innerText(), "Result from run 1") && inc(await c.page.locator("#screen-body .beside-here").innerText(), name);
      await c.page.locator("#screen-body .beside-back").click();
      c.backInMain = await c.page.locator("#screen .side-tab .kid .open").first().isVisible() && await c.page.evaluate(() => chat.conversation === "main");
      await c.page.locator("#screen-close").click();
      await c.api("/api/schedules/pause", { slug });
      await c.open();
    },
    expect: async c => [
      ...want(c.routineSnapshotStale, "the overview must follow a routine-page snapshot taken before the results existed"),
      ...want(!inc(c.runOpenedText, c.t("ui.next.run.inferred")), "the run was matched by time, not by the id its opening carries"),
      ...want(c.runOpened && !inc(c.runOpenedText, "Result from run 1"), `the opened run must show, under its task's name, what it was told and its own words and no other run's: ${c.runOpenedText}`),
      ...want(c.defaultRoutineOpened, "the agent's timed tasks tab did not open its routine's latest run on the right, alone and under its name"),
      ...want(c.backInMain, "back from the run did not lead to the task's runs, with the main conversation in the middle"),
      ...want(c.routineResultsClose && c.routineResultTexts.join("|") === "Result from run 1|Result from run 2",
        `each run must show its own result: ${JSON.stringify(c.routineResultTexts)}`),
      ...want(inc(c.routineNextTime, c.routineExpectedTime), `next run should use the page's language: ${c.routineNextTime}`),
    ],
    needs: 0,
  },
  {
    // INV-3533: the walk from left to right and back. Whatever is opened on the right, and however deep, the middle is the
    // agent's main conversation with the reader's place in it; and reading one run marks nothing else as read.
    name: "a sub-run's card, another one, a timed task's run and a file in it open on the right, and back leads out step by step, with the conversation in the middle where it was",
    act: async c => {
      const name = "WALK-ROUTINE-RESULT", aside = c.page.locator("#screen-body");
      await c.open();
      await until(c.page, async () => c.page.evaluate(() => chat.loadedFor === chat.agentId), 10000, 50);
      const chips = c.page.locator(".thread .fork-chip");
      await chips.nth(1).waitFor({ timeout: 10000 });
      await chips.first().evaluate(node => node.scrollIntoView({ block: "nearest" }));
      // Pressed in the page: a driver's click waits for the desktop's frame to load, and there is no desktop here.
      if (!await c.page.locator("#screen").isVisible()) await c.page.locator("#screen-toggle").evaluate(node => node.click()); // open first: the middle keeps one width through all of this
      await chips.first().evaluate(node => node.scrollIntoView({ block: "nearest" }));
      // The message at the top of the view, and how far into it: what the reader is looking at.
      const where = () => c.page.evaluate(() => {
        const view = document.getElementById("view").getBoundingClientRect(), key = window.chainAnchor ?? [...document.querySelectorAll("#view .thread [data-entry-key]")].find(node => node.getBoundingClientRect().bottom > view.top + 1)?.dataset.entryKey;
        window.chainAnchor = key;
        const node = [...document.querySelectorAll("#view .thread [data-entry-key]")].find(one => one.dataset.entryKey === key);
        return JSON.stringify([chat.agentId, chat.conversation, node ? Math.round((node.getBoundingClientRect().top - view.top) / 4) : "gone"]);
      });
      c.chainSeen = [];
      const note = async step => { c.chainSeen.push([step, await where(), (await aside.locator(".beside-here").count()) ? await aside.locator(".beside-here").innerText() : ""]); };
      await note("start");
      const title = n => chips.nth(n).locator(".fork-chip-title").innerText();
      c.chainTitles = [await title(0), await title(1)];
      const viewed = [], heard = request => { if (new URL(request.url()).pathname === "/api/agents/viewed") viewed.push(request.postDataJSON()?.conversation ?? "main"); };
      await chips.first().click(); await aside.locator(".fork-pane").waitFor(); await note("first");
      await chips.nth(1).evaluate(node => node.click()); await aside.locator(".fork-pane").waitFor(); await note("second");
      c.chainMarks = await c.page.locator(".thread .fork-chip .opened-mark").count();
      c.page.on("request", heard);
      await c.page.locator('[data-screen="routines"]').click();
      await aside.locator(".side-tab .row").filter({ hasText: name }).locator(".open").click();
      await aside.locator(".side-tab .kid .open").first().click();
      c.chainRun = await until(c.page, async () => inc(await aside.locator(".thread").innerText().catch(() => ""), "Result from run 2"), 5000, 100);
      await c.page.waitForTimeout(300);
      c.page.off("request", heard); 
      // The run's own, and the main conversation, which is on screen beside it and is looked at whenever it is read again.
      c.chainViewed = viewed.filter(one => !one.startsWith("routine/") && one !== "main");
      await note("run");
      // The run of this fixture names no file: the press is the one a path in its words makes.
      const listing = await c.get(`/api/files?boxId=${encodeURIComponent(await c.page.evaluate(() => next.agents[chat.agentId].boxId))}`);
      const path = `${String(listing.root).replace(/\/+$/, "")}/examples/demo/chain.md`;
      await c.api("/api/file", { path, base64: Buffer.from("# Synthetic chain file\n").toString("base64") });
      await c.page.evaluate(path => openSandboxFile(path, next.agents[chat.agentId].boxId, true), path);
      await until(c.page, async () => inc(await aside.innerText(), "Synthetic chain file"), 10000, 100); await note("file");
      const back = aside.locator(".files button.file").first();
      c.chainFileBack = await back.innerText();
      await back.click(); await aside.locator(".run-head").waitFor(); await note("run");
      await aside.locator(".beside-back").click(); c.chainList = await aside.locator(".side-tab .kid .open").first().isVisible(); await note("list");
      await c.page.locator("#screen-tab-out").click(); await note("second");
      await aside.locator(".beside-back").click(); await note("list");
      c.chainUnmarked = await c.page.locator(".opened-mark").count();
      await c.page.evaluate(() => { delete window.chainAnchor; });
      await c.page.locator("#screen-close").click();
    },
    expect: async c => [
      ...want(new Set(c.chainSeen.map(row => row[1])).size === 1 && c.chainSeen[0][1].includes('"main"'), `the middle moved while the right side was used: ${JSON.stringify(c.chainSeen)}`),
      ...want(c.chainSeen[1][2] === c.chainTitles[0] && c.chainSeen.filter(row => row[0] === "second").every(row => row[2] === c.chainTitles[1]), `a card did not open its own run, or it was not there on coming back to its tab: ${JSON.stringify([c.chainTitles, c.chainSeen])}`),
      ...want(c.chainMarks === 1 && c.chainUnmarked === 0, `not exactly the open run is marked: ${c.chainMarks}, then ${c.chainUnmarked}`),
      ...want(c.chainRun && c.chainSeen.filter(row => row[0] === "run").every(row => inc(row[2], "WALK-ROUTINE-RESULT")) && inc(c.chainFileBack, "WALK-ROUTINE-RESULT"), `the run did not open, or the file does not lead back to it: "${c.chainFileBack}" ${JSON.stringify(c.chainSeen)}`),
      ...want(c.chainList === true, "back from the run did not lead to the task's runs"),
      ...want(c.chainViewed.length === 0, `opening a run marked other conversations as read: ${JSON.stringify(c.chainViewed)}`),
    ],
    needs: 0,
  },
  {
    // INV-3534: the right side keeps its place. A tab left and come back to, a reload, and the browser's own back all lead to
    // where the person was, and none of them moves the middle.
    name: "a run opened on the right is there after another tab and after a reload, scrolled as it was; the browser's back takes one step out of it; the line over the box says what the tabs say",
    act: async c => {
      const name = "WALK-ROUTINE-RESULT", aside = c.page.locator("#screen-body"), ready = () => until(c.page, async () => c.page.evaluate(() => chat.loadedFor === chat.agentId), 15000, 50);
      await c.open(); await ready();
      c.chipsClosed = await c.page.locator("#side-chips").innerText();
      await c.page.locator('[data-chip="routines"]').click();
      const row = aside.locator(".side-tab .row").filter({ hasText: name }), runs = aside.locator(".side-tab .kid .open");
      await row.waitFor();
      await until(c.page, async () => /\d/.test(await c.page.locator("#screen-tab-out").innerText()), 10000, 50);
      c.chipWords = await c.page.locator('[data-chip] > span:first-child').allInnerTexts();
      c.tabWords = [await c.page.locator("#screen-tab-out").innerText(), await c.page.locator("#screen-tab-routines").innerText(), await c.page.locator('[data-screen="files"]').innerText()];
      await row.locator(".open").click(); await runs.first().click();
      await aside.locator(".run-head").waitFor();
      await until(c.page, async () => inc(await aside.innerText(), "Result from run"), 10000, 50);
      await aside.evaluate(body => { body.style.maxHeight = "160px"; body.scrollTop = 60; }); // the fixture's run is short: a low pane, so there is something to scroll
      const here = () => c.page.evaluate(() => JSON.stringify([screen2.tab, besideShown()?.conversation, besideShown()?.run, chat.agentId, chat.conversation]));
      c.placeAt = [await here()]; c.placeTop = [await aside.evaluate(body => body.scrollTop)];
      await c.page.locator('[data-screen="files"]').click();
      c.placeDots = await c.page.locator("[data-screen][data-holds]").evaluateAll(nodes => nodes.map(node => node.dataset.screen));
      await c.page.locator('[data-screen="routines"]').click();
      c.placeAt.push(await here()); c.placeTop.push(await aside.evaluate(body => body.scrollTop));
      c.placeDotsHere = await c.page.locator('[data-screen="routines"][data-holds]').count();
      await aside.evaluate(body => { body.style.maxHeight = ""; });
      await c.page.reload(); await ready();
      await aside.locator(".run-head").waitFor({ timeout: 15000 });
      c.placeAt.push(await here());
      c.placeAddress = await c.page.evaluate(() => location.search);
      await c.page.goBack();
      c.placeBack = await until(c.page, () => c.page.evaluate(() => screen2.open && screen2.tab === "routines" && !besideShown() && chat.conversation === "main" && next.view === "chat"), 5000, 50);
      await c.page.goForward();
      c.placeForward = await until(c.page, async () => (await here()) === c.placeAt[0], 5000, 50);
      await aside.locator(".beside-back").click();
      c.placeOut = await until(c.page, () => c.page.evaluate(() => !screen2.popping && !besideShown() && !/session=/.test(location.search)), 5000, 50);
      // One inside another: after a reload the one under it is still what back leads to.
      await row.waitFor(); if (!await runs.count()) await row.locator(".open").click(); // the list is folded after the reload
      await runs.first().click(); await aside.locator("[data-whole]").click();
      await until(c.page, () => c.page.evaluate(() => !!besideShown() && !besideShown().run), 5000, 50);
      await c.page.reload(); await ready(); await aside.locator(".beside-back").waitFor({ timeout: 15000 });
      c.deepAt = [await here()]; await aside.locator(".beside-back").click();
      await aside.locator(".run-head").waitFor({ timeout: 10000 }); c.deepAt.push(await here());
      // An address whose parts do not belong together: the box under the run is of the conversation the run was done in.
      const right = await c.page.evaluate(() => location.href), wrong = new URL(right); wrong.searchParams.set("session", "routine/another-task"); wrong.searchParams.set("asked", "not-this");
      await c.page.goto(wrong.href); await ready(); await aside.locator(".run-head").waitFor({ timeout: 15000 });
      await c.page.locator("#screen-say textarea").waitFor({ timeout: 5000 });
      c.wrongAt = [await here(), await c.page.evaluate(() => location.href) === right];
      // Nor is a timed task a teammate's work, whatever request the address names beside it.
      for (const key of ["run", "routine", "box"]) wrong.searchParams.delete(key);
      wrong.searchParams.set("session", new URL(right).searchParams.get("session")); await c.page.goto(wrong.href); await ready();
      await c.page.locator("#screen-say textarea").waitFor({ timeout: 5000 });
      await until(c.page, async () => inc(await aside.locator(".beside-here").innerText(), name), 10000, 50); // called by its name once the schedules are read
      c.wrongAsk = await c.page.evaluate(() => [/asked=/.test(location.search), !!document.querySelector("#screen-body [data-locate]"), document.querySelector("#screen-body .beside-here").textContent]);
      await aside.locator(".beside-back").click();
      await c.page.locator("#screen-close").click();
      await c.open();
    },
    expect: async c => [
      ...want(new Set(c.placeAt).size === 1 && inc(c.placeAt[0], "routine/"), `the run was not there after another tab or after a reload: ${JSON.stringify([c.placeAt, c.placeAddress])}`),
      ...want(inc(c.deepAt[0], "routine/") && !inc(c.deepAt[0], JSON.parse(c.placeAt[0])[2]) && c.deepAt[1] === c.placeAt[0], `the run was not under its whole conversation after a reload: ${JSON.stringify([c.deepAt, c.placeAt[0]])}`),
      ...want(c.wrongAt[0] === c.placeAt[0] && c.wrongAt[1], `a run opened with another task's conversation in the address was not put right: ${JSON.stringify([c.wrongAt, c.placeAt[0]])}`),
      ...want(c.wrongAsk[0] === false && c.wrongAsk[1] === false && inc(c.wrongAsk[2], "WALK-ROUTINE-RESULT"), `a timed task was shown as the work of a request the address named beside it: ${JSON.stringify(c.wrongAsk)}`),
      ...want(c.placeTop[0] > 0 && c.placeTop[0] === c.placeTop[1], `the run was not where it was scrolled to: ${JSON.stringify(c.placeTop)}`),
      ...want(c.placeDots.includes("routines") && c.placeDotsHere === 0, `the dot is not on the tab that holds the run, only while another is shown: ${JSON.stringify([c.placeDots, c.placeDotsHere])}`),
      ...want(c.placeBack === true && c.placeForward === true && c.placeOut === true, `the browser's back and forward are not the right side's steps: ${JSON.stringify([c.placeBack, c.placeForward, c.placeOut])}`),
      ...want(JSON.stringify(c.chipWords) === JSON.stringify(c.tabWords), `the line over the box and the tabs say different things: ${JSON.stringify([c.chipWords, c.tabWords])}`),
      ...want(["out", "routines", "files"].every(tab => inc(c.chipsClosed, c.t("ui.next.screen." + tab))), `the line over the box does not name the three: ${c.chipsClosed}`),
    ],
    needs: 0,
  },
  {
    // INV-3535: the three widths. Wide, both sides keep a width to read at and the right can take what the middle does not
    // need; narrow, the right lies over the conversation and back leads out to it, the same conversation at the same place.
    name: "at 1440, 1100 and 800 wide the page fits, the line over the conversation is one line and the box to write in is there; at 800 a run covers the conversation and back uncovers it as it was",
    act: async c => {
      const shot = async what => { if (process.env.WALK_SHOTS) await c.page.screenshot({ path: `${process.env.WALK_SHOTS}/${c.lang}-${what}.png` }); };
      const size = c.page.viewportSize(), aside = c.page.locator("#screen-body"), chip = c.page.locator(".thread .fork-chip").first();
      const ready = () => until(c.page, async () => c.page.evaluate(() => chat.loadedFor === chat.agentId), 15000, 50);
      const seen = () => c.page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect(), bar = box("main > header.bar"), title = box("#view-title"), say = box("#composer-text"), main = box("main"), right = box("#screen");
        const at = document.elementFromPoint(say.x + say.width / 2, say.y + say.height / 2);
        return { fits: document.documentElement.scrollWidth <= innerWidth, bar: Math.round(bar.height), title: Math.round(title.height), say: say.width > 200 && say.bottom <= innerHeight && at?.id === "composer-text", main: Math.round(main.width), right: Math.round(right.width),
          cut: [...document.querySelectorAll("#screen-body .thread .msg")].filter(node => node.scrollWidth > node.clientWidth + 1).length, over: document.body.dataset.sideOver === "1" };
      });
      try {
        await c.open(); await ready();
        // A long name and a long account of what it does, the pair that used to wrap and push the buttons out.
        const long = () => c.page.evaluate(() => { document.getElementById("view-title").textContent = "Ada the keeper of the sample ledgers"; document.getElementById("view-hint").textContent = "Reads, sorts and reports the fictional sample files of this walk ".repeat(4); });
        c.widths = {};
        for (const width of [1440, 1100, 800]) {
          await c.page.setViewportSize({ width, height: 900 }); await c.page.waitForTimeout(150);
          await long(); const closed = await seen(); await shot(`${width}-closed`);
          await chip.evaluate(node => node.scrollIntoView({ block: "nearest" }));
          const place = () => c.page.evaluate(() => JSON.stringify([chat.agentId, chat.conversation, document.getElementById("view").scrollTop, document.getElementById("composer-text").value])), write = c.page.locator("#composer-text");
          if (width === 800) await write.fill("walk draft kept under the cover");
          let before = ""; await until(c.page, async () => { const was = before; before = await place(); return was === before; }, 5000, 200); // once it has stopped moving
          await chip.evaluate(node => node.click()); // pressed in the page: a press by the browser tool may first scroll the card into view
          await aside.locator(".fork-pane").waitFor(); await c.page.waitForTimeout(150);
          await long(); const open = await seen(); await shot(`${width}-open`);
          c.widths[width] = { closed, open };
          if (width === 1440) {
            await c.page.locator("#screen-wide").click(); c.widths.wide = await seen(); await shot("1440-wide");
            await c.page.reload(); await ready(); await aside.locator(".fork-pane").waitFor();
            c.widths.wideKept = await seen();
            await c.page.locator("#screen-wide").click(); c.widths.back = await seen();
          }
          if (width === 800) {
            c.coverSteps = [await c.page.locator("#screen-back").isVisible()];
            c.coverHeld = await c.page.evaluate(() => { const box = document.getElementById("composer-text"); box.focus(); return document.querySelector("main").inert && document.activeElement !== box; });
            await aside.locator(".beside-back").click();
            c.coverSteps.push(await aside.locator(".side-tab").isVisible(), await c.page.locator("#screen-back").isVisible());
            await c.page.locator("#screen-back").click();
            c.coverSteps.push(await c.page.locator("#screen").isVisible());
            await until(c.page, async () => await place() === before, 2000, 100); c.coverPlace = [before, await place()];
            await write.press("End"); await write.pressSequentially("!"); c.coverWrites = await write.inputValue(); await write.fill("");
            await until(c.page, () => c.page.evaluate(() => !screen2.popping), 3000, 50);
            await chip.click(); c.coverAgain = await until(c.page, () => aside.locator(".fork-pane").isVisible(), 5000, 50);
            await c.page.goBack(); await until(c.page, () => aside.locator(".side-tab").isVisible(), 5000, 50); await c.page.goBack();
            c.coverBrowserBack = await until(c.page, async () => !await c.page.locator("#screen").isVisible(), 5000, 50) && await c.page.evaluate(() => chat.conversation === "main" && next.view === "chat");
          } else await c.page.locator("#screen-close").click();
        }
      } finally {
        await c.page.evaluate(() => localStorage.removeItem("lumen-side-wide"));
        await c.page.setViewportSize(size); await c.open();
      }
    },
    expect: async c => {
      const each = [1440, 1100, 800].flatMap(width => [["closed", width, c.widths[width].closed], ["open", width, c.widths[width].open]]), said = JSON.stringify(c.widths);
      return [
        ...want(each.every(([, , at]) => at.fits), `the page is wider than the window: ${said}`),
        ...want(each.every(([, , at]) => at.bar <= 60 && at.title <= 30), `the line over the conversation is not one line: ${said}`),
        ...want(each.every(([what, width, at]) => at.say || what === "open" && width === 800), `the box to write in is not there to use: ${said}`),
        ...want(!c.widths[1440].open.over && !c.widths[1100].open.over && c.widths[800].open.over, `the right side lies over the conversation at the wrong widths: ${said}`),
        ...want([c.widths[1440].open, c.widths[1100].open, c.widths.wide].every(at => at.main >= 420 && at.right >= 360 && at.cut === 0), `a side is narrower than it can be read at, or cuts its words: ${said}`),
        ...want(c.widths.wide.right > c.widths[1440].open.right + 80 && c.widths.wideKept.right === c.widths.wide.right && c.widths.back.right === c.widths[1440].open.right, `widening did not widen, was not kept over a reload, or did not go back: ${said}`),
        ...want(JSON.stringify(c.coverSteps) === "[false,true,true,false]", `back did not lead from the run to its list and then to the conversation: ${JSON.stringify(c.coverSteps)}`),
        ...want(c.coverPlace[0] === c.coverPlace[1], `the conversation under it was not as it was left: ${c.coverPlace.join(" / ")}`),
        ...want(c.coverHeld === true && c.coverWrites === "walk draft kept under the cover!", `the box under it took a key while covered, or none after: ${JSON.stringify([c.coverHeld, c.coverWrites])}`),
        ...want(c.coverAgain === true && c.coverBrowserBack === true, `the card did not open it again, or the browser's back did not lead to the conversation: ${JSON.stringify([c.coverAgain, c.coverBrowserBack])}`),
      ];
    },
    needs: 0,
  },
  {
    // INV-3302: a run is a session. Its page has no buttons of its own; what a person wants of it they say there, and what
    // they type there is that conversation's, not the main one's.
    name: "a failed run's page says what went wrong, offers no button of its own, and keeps what is typed there apart from the main conversation",
    act: async c => {
      const name = "WALK-ROUTINE-QUESTION";
      const { slug } = await c.api("/api/automations", {
        name, body: "Report the sample failure.", triggerType: "schedule", schedule: "0 0 1 1 *", timezone: "UTC",
      });
      await c.api("/api/schedules/resume", { slug });
      await c.api("/api/schedules/run", { slug });
      const runs = () => c.get("/api/schedules/runs?slug=" + encodeURIComponent(slug));
      if (!await until(c.page, async () => (await runs()).runs?.[0]?.outcome === "failed", 10000, 100)) throw new Error("the failed routine did not finish");
      await c.open();
      await c.page.evaluate(() => navigateView("auto"));
      await c.page.locator("#view .row button.open").filter({ hasText: name }).click();
      const open = c.page.locator("#view .runs").getByRole("button", { name: c.t("ui.next.run.open"), exact: true }).first();
      await open.click();
      const head = c.page.locator("#screen-body .run-head"), composer = c.page.locator("#screen-say textarea"), main = c.page.locator("#composer-text");
      await head.waitFor({ state: "visible" });
      c.failedRunHead = await head.innerText();
      c.failedRunButtons = await head.locator("button").count();
      c.failedRunCrumb = await c.page.locator("#screen-body .beside-here").innerText();
      const typed = "Was the sample saved?";
      await composer.fill(typed);
      c.mainDraft = await main.inputValue();
      await c.page.evaluate(() => navigateView("auto"));
      // The page may come back with the task still opened on its runs; it is opened only where it is not.
      if (!await until(c.page, () => open.isVisible(), 3000, 100)) await c.page.locator("#view .row button.open").filter({ hasText: name }).click();
      await open.click();
      await head.waitFor({ state: "visible" });
      c.runDraftKept = await composer.inputValue() === typed;
      // Sent from there, the words are the timed task's: its conversation is what is shown next, and the middle holds none of them.
      const said = c.page.waitForRequest(request => new URL(request.url()).pathname === "/api/prompt" && request.method() === "POST");
      await composer.press("Enter");
      c.runSaidTo = (await said).postDataJSON().conversation;
      c.runSaidShown = await until(c.page, async () => inc(await c.page.locator("#screen-body .thread").innerText().catch(() => ""), typed), 10000, 100);
      c.runSaidInMain = inc(await c.page.locator("#view .thread").innerText(), typed);
      c.runSaidMiddle = await c.page.evaluate(() => chat.conversation);
      await until(c.page, () => c.page.evaluate(() => !besideShown()?.live), 15000, 100);
      await c.page.locator("#screen-close").click();
      await c.api("/api/schedules/pause", { slug });
    },
    expect: async c => [
      ...want(inc(c.failedRunHead, c.t("ui.next.auto.outcome.failed")), `the run's page does not say it failed: ${c.failedRunHead}`),
      ...want(c.failedRunButtons === 0, "a run's page offers buttons of its own"),
      ...want(inc(c.failedRunCrumb, "WALK-ROUTINE-QUESTION"), `the line over the run does not name its timed task: ${c.failedRunCrumb}`),
      ...want(c.mainDraft === "", `what was typed on the run's page showed in the main conversation: ${c.mainDraft}`),
      ...want(c.runDraftKept, "what was typed on the run's page was not there on coming back to it"),
      ...want(c.runSaidTo.startsWith("routine/") && c.runSaidShown === true && c.runSaidInMain === false && c.runSaidMiddle === "main", `words sent under a timed task did not go to its conversation alone: ${JSON.stringify([c.runSaidTo, c.runSaidShown, c.runSaidInMain, c.runSaidMiddle])}`),
    ],
    needs: 0,
  },
  {
    // INV-3304: a teammate does what it was asked in a conversation of that work's own. The request opens that conversation
    // on the right, as a page that is read, with who asked left in the middle; and it is listed with the work sent out.
    name: "a request made of a teammate is listed in Sent out and opens the conversation the teammate did it in: read, not written to, with the way back",
    act: async c => {
      await c.open();
      await c.send(c.w.askMate); await c.idle();
      if (!await c.page.locator("#screen").isVisible()) await c.page.locator("#screen-toggle").click();
      await c.page.locator('[data-screen="out"]').click();
      const asked = c.page.locator("#screen .side-tab [data-delegation]").filter({ hasText: c.s.askMateWords });
      await asked.first().waitFor({ state: "visible", timeout: 10000 });
      c.mateListed = await asked.count();
      await asked.first().click();
      const thread = c.page.locator("#screen-body .thread"), crumb = c.page.locator("#screen-body .beside-back");
      c.mateOpened = await until(c.page, async () => (await c.page.evaluate(() => besideShown()?.conversation ?? "")).startsWith("peer-") && inc(await thread.innerText().catch(() => ""), c.s.askMateWords), 15000, 100);
      c.mateWhose = await c.page.evaluate(() => next.agents[besideShown()?.agentId]?.name ?? "");
      c.mateCrumb = await crumb.innerText().catch(() => "");
      c.mateWritable = await c.page.locator("#screen-say").isVisible();
      c.mateNote = await c.page.locator("#screen-body .session-note").innerText().catch(() => "");
      c.mateSeen = c.mateOpened ? "" : "what the page holds: " + await c.page.evaluate(() => JSON.stringify([besideShown()?.agentId, besideShown()?.conversation, (besideShown()?.entries || []).slice(-4).map(entry => [entry.kind, String(entry.text || "").slice(0, 60)])]));
      // After a reload it is still that request's: its card is marked, and is brought into view.
      await c.page.reload(); await until(c.page, () => c.page.evaluate(() => chat.loadedFor === chat.agentId), 15000, 50);
      c.mateKept = await until(c.page, async () => await c.page.locator('.thread [data-opens^="ask:"] .opened-mark').count() === 1 && (await c.page.evaluate(() => besideShown()?.conversation ?? "")).startsWith("peer-"), 10000, 50);
      c.mateNamed = await c.page.locator("#screen-body .beside-here").innerText().catch(() => "");
      await c.page.locator("#screen-body [data-locate]").click({ timeout: 5000 });
      c.mateLocated = await until(c.page, () => c.page.evaluate(() => {
        const at = document.querySelector('#view [data-opens^="ask:"][data-opened]')?.getBoundingClientRect(), view = document.getElementById("view").getBoundingClientRect();
        return !!at && at.top >= view.top && at.bottom <= view.bottom;
      }), 5000, 50);
      if (await crumb.isVisible()) await crumb.click();
      c.mateBack = await asked.first().isVisible() && await until(c.page, () => c.page.evaluate(() => chat.conversation === "main" && chat.loadedFor === chat.agentId && next.agents[chat.agentId]?.name === "Ada"), 10000, 100);
      c.mateBackSeen = c.mateBack ? "" : await c.page.evaluate(() => JSON.stringify([next.view, next.agents[chat.agentId]?.name, chat.conversation, chat.loadedFor === chat.agentId, chat.loading, chat.readFailed, location.search]));
      if (await c.page.locator("#screen-close").isVisible()) await c.page.locator("#screen-close").click();
      await c.idle();
    },
    expect: async c => [
      ...want(c.mateListed === 1, `the request is listed ${c.mateListed} times in Sent out, not once`),
      ...want(c.mateOpened === true && c.mateWhose === "Ada copy", `the request did not open the conversation the teammate did it in: "${c.mateWhose}" ${c.mateSeen}`),
      ...want(inc(c.mateCrumb, c.t("ui.next.screen.out")) && c.mateWritable === false && c.mateNote !== "", `the teammate's work is not a read page with the way back: "${c.mateCrumb}" / writable ${c.mateWritable} / "${c.mateNote}"`),
      ...want(c.mateKept === true && c.mateLocated === true && inc(c.s.askMateWords, c.mateNamed.replace(/…$/, "")), `after a reload it was no longer that request's: ${JSON.stringify([c.mateKept, c.mateLocated, c.mateNamed])}`),
      ...want(c.mateBack === true, `back from the teammate's work did not lead to the list, with who asked in the middle: ${c.mateBackSeen}`),
    ],
    needs: 0,
  },
  {
    // INV-2646: an agent paused under its routines left a line per skipped window in a ledger and nothing on the page.
    // Last, so no step after it moves in time.
    name: "the agent is paused under a routine that comes due: Needs you says 1, and its row says which routine and that resuming the agent ends it",
    act: async c => {
      await c.open();
      await c.api("/api/agents/pause", { id: c.meta.agent, reason: c.lang === "zh" ? "演练暂停" : "paused for the walk" });
      const made = await c.api("/api/automations", { name: `Synthetic ${c.lang} watch ${randomUUID()}`, body: "Review the fictional queue and report its sample count.", triggerType: "schedule", schedule: "* * * * *", timezone: "UTC", agent: c.meta.agent });
      await c.api("/api/schedules/resume", { slug: made.slug });
      c.stalled = made;
      c.stallNow = async () => ((await c.get("/api/attention")).mine ?? []).find(item => item.stall !== undefined);
      c.stallRowNow = async () => {
        await c.open(); // the list as the page reads it now
        await c.page.locator("#needs").click();
        await until(c.page, async () => (await c.page.locator(".row .why").count()) > 0, 5000, 100);
        const row = (await c.page.locator(".row .body").allInnerTexts()).join("\n");
        await c.open();
        return row;
      };
      await until(c.page, async () => (await c.stallNow()) !== undefined, 45000, 500); // the scheduler's next tick, half a minute at most
      c.stallItem = await c.stallNow();
      await until(c.page, async () => needsCount(await c.seen()) === 1, 10000, 250);
      c.stallRow = await c.stallRowNow();
    },
    expect: async c => {
      const [title] = c.t("ui.next.stall.title", { name: "|", n: "|", since: "|" }).split("|"), [, , way] = c.t("ui.next.stall.member_paused", { agent: "Ada", by: "|" }).split("|");
      return [
        ...want(c.stallItem?.stall?.code === "member_paused" && c.stallItem?.stall?.count >= 1 && c.stallItem?.decision === true, `the routine's skipped windows are not one decision that waits: ${JSON.stringify(c.stallItem)}`),
        ...want(inc(c.stallRow, title) && inc(c.stallRow, way), `the inbox row does not say "${title}…" and "…${way}": ${JSON.stringify(c.stallRow)}`),
        // What silence does, on every item that needs the person (INV-2738, docs/121 §4).
        ...want(inc(c.stallRow, c.t("ui.next.ignored.routine-skips")), `the inbox row does not say what happens if nobody acts: ${JSON.stringify(c.stallRow)}`),
      ];
    },
    needs: 1,
  },
  {
    // Resuming and running again is the scenario's (scenario.test.ts). Here the routine is switched off, which leaves
    // nothing due; the agent is resumed in the step after.
    name: "the routine switched off: nothing is due, and its entry leaves Needs you by itself",
    act: async c => {
      await c.api("/api/schedules/pause", { slug: c.stalled.slug });
      await until(c.page, async () => (await c.stallNow()) === undefined, 45000, 500); // seen at the scheduler's next tick
      c.stallClosed = ((await c.get("/api/exceptions")).groups ?? []).flatMap(group => group.entries).find(entry => entry.skip !== undefined);
      await c.open();
    },
    expect: async c => want(c.stallClosed?.resolution === "dismissed" && c.stallClosed?.resolvedBy === "host", `the entry was not closed by the host: ${JSON.stringify(c.stallClosed)}`),
    needs: 0,
  },
  {
    // INV-2677: the note the host writes the agent on a resume was drawn as the person's bubble, markup and all. Nobody
    // typed it: the agent takes it up and answers, and the page shows no bubble for it, live or after a reload.
    name: "the agent resumed: it takes up the host's note, which is nobody's bubble and shows no markup",
    act: async c => {
      const turns = (await c.fetchTurns()).length;
      await c.api("/api/agents/resume", { id: c.meta.agent });
      c.resumeTaken = await until(c.page, async () => (await c.fetchTurns()).length > turns, 20000, 250);
      // INV-3298: a release run once saw no turn here in 20 s, and nothing said what the server was doing meanwhile. The end of
      // its log goes with the failure, so the next one names its cause instead of being re-run.
      c.resumeSeen = c.resumeTaken ? "" : c.serverLog().split("\n").filter(Boolean).slice(-25).join("\n");
      await c.idle();
    },
    // The rules every step is held to say the rest: no bubble that nobody typed, none of the host's markup on the page.
    expect: async c => want(c.resumeTaken, `the agent did not start on the note it was resumed with; the end of the server's log:\n${c.resumeSeen}`),
    needs: 0,
    reload: "after the resume",
  },
  {
    // INV-2747: before every sandbox carries an organisation skill, the Admin reads in one block what its set-up does; and a
    // check with no known storage is visible for review. Publish under distinct names so neither case replaces the other.
    name: "Admin → Skills: an organisation skill says what it installs, where, where its state goes, who signs in and how each check decides; an opaque check warns without preventing publication",
    act: async c => {
      await c.page.goto(new URL("/?view=settings&pane=skills&lang="+c.lang,c.page.url()).href);
      await c.page.locator('[data-skills-tab="installed"]').waitFor();
      if(await c.page.locator('[data-skills-tab="offer"],[data-skills-tab="org"]').count())throw Error("Personal skill workspace showed organisation controls");
      await c.page.evaluate(()=>openSettingsPane("model"));
      await c.page.locator('[data-model-tab]').first().waitFor();
      await c.addOtherPerson();
      try {
        const files = Object.fromEntries(["SKILL.md", "scripts/install.sh", "scripts/hello", "vendor/hello"].map(path => [path, readFileSync(new URL(`../../src/host/fixtures/org-skill-hello/${path}`, import.meta.url), "utf8")]));
        await c.api("/api/org-skills/publish", { files });
        const unkept = { "SKILL.md": files["SKILL.md"].replace(/^name: .*$/m, "name: Opaque tool").replace(/^installed: .*$/m, "installed: command -v hello") };
        c.opaqueSkill = await c.api(`/api/org-skills/publish?lang=${c.lang}`, { files: unkept });
        await c.page.goto(new URL("/admin?lang="+c.lang+"#skills",c.page.url()).href);
        const editor=c.page.frameLocator("iframe");
        const row = editor.locator('[data-org-skill="hello-tool"]');
        await row.waitFor({ state: "visible", timeout: 15000 });
        await row.locator("summary").first().click();
        const block = row.locator("[data-org-skill-setup]");
        await block.waitFor({ state: "visible", timeout: 5000 });
        c.setupBlock = await block.innerText();
        const opaque = editor.locator('[data-org-skill="opaque-tool"]');
        await opaque.locator("summary").first().click();
        c.opaqueBlock = await opaque.locator("[data-org-skill-setup]").innerText();
        c.opaqueWarnings = await opaque.locator("[data-org-skill-warning]").allInnerTexts();
      } finally {
        await c.restorePersonalRoster();
        await c.open();
      }
    },
    expect: async c => {
      const sentences = [
        c.t("ui.next.orgSkills.setup.title"),
        c.t("ui.next.orgSkills.setup.install", { run: "sh scripts/install.sh" }),
        c.t("ui.next.orgSkills.setup.programs", { paths: "$LUMENBOX_TOOLS/bin/hello" }),
        c.t("ui.next.orgSkills.setup.state", { paths: "$LUMENBOX_TOOLS/state/hello-tool" }),
        c.t("ui.next.orgSkills.setup.signIn", { name: "Hello", start: "sh scripts/hello login" }),
        c.t("ui.next.orgSkills.setup.installed", { check: 'test -x "$LUMENBOX_TOOLS/bin/hello"' }),
        c.t("ui.next.orgSkills.setup.signedIn", { check: 'test -s "$LUMENBOX_TOOLS/state/hello-tool/session"' }),
      ];
      const check = c.t("ui.next.orgSkills.setup.installed", { check: "command -v hello" });
      return [
        ...sentences.flatMap(words => want(inc(c.setupBlock, words), `the set-up block does not say "${words}": ${JSON.stringify(c.setupBlock)}`)),
        ...want(inc(c.opaqueBlock, check) && inc(c.opaqueBlock, c.t("ui.next.orgSkills.setup.noPrograms")), "the new skill must show its check and disclose the missing program path"),
        ...want(c.opaqueSkill.published === "opaque-tool" && c.opaqueSkill.warnings?.length && c.opaqueSkill.warnings.every(w => c.opaqueWarnings.includes(w)), "the publisher and reviewer should both see the setup warning"),
      ];
    },
    needs: 0,
  },
  {
    // INV-2776: collapsible left sidebar, grouped two-column Settings workspace, and right-side Agent Inspector drawer.
    name: "collapsible sidebar, grouped two-column Settings workspace, and right-side agent drawer",
    act: async c => {
      await c.open();
      await c.page.locator("#side-toggle").click();
      c.sideCollapsed = await c.page.evaluate(() => document.body.dataset.sideCollapsed === "1");
      await c.page.locator("#side-toggle").click();
      c.sideExpanded = await c.page.evaluate(() => document.body.dataset.sideCollapsed !== "1");
      await c.page.locator('[data-nav="settings"]').click();
      await c.page.locator(".settings-shell .settings-nav").waitFor({ state: "visible", timeout: 10000 });
      const search = c.page.locator("[data-settings-filter]");
      // The page is drawn again, as when a read of it lands, once they are in the field and once they have begun to type (INV-3905).
      const redraw = () => c.page.evaluate(() => render());
      await search.click(); await redraw(); await c.page.keyboard.type("zzz-no-"); await redraw(); await c.page.keyboard.type("settings-match");
      c.filterTyped = await search.inputValue();
      // The model's forms keep their words in a draft; somebody typing in one stays in it all the same (INV-3920).
      await c.page.evaluate(() => { settings.filter = ""; openSettingsPane("model"); });
      await until(c.page, () => c.page.evaluate(() => !!model.config && !!document.querySelector("#set-user-agent")), 10000, 50); await c.idle();
      await c.page.evaluate(() => document.querySelectorAll("[data-own-state] details").forEach(fold => { fold.open = true; }));
      c.modelTyped = [];
      for (const type of ["text", "password", "number"]) {
        const fields = c.page.locator(`[data-own-state] input[type="${type}"]:visible, ${type === "text" ? "[data-own-state] input:not([type]):visible" : "x-none"}`);
        for (let i = 0; i < await fields.count(); i++) {
          const field = fields.nth(i); await field.fill(""); await field.click();
          await c.page.keyboard.type("12"); await redraw(); await c.page.keyboard.type("34");
          c.modelTyped.push([type, await field.inputValue()]);
        }
      }
      await c.page.evaluate(() => { model.draft = null; model.draftDirty = false; model.defaultsDraft = null; model.defaultsDirty = false; model.fallbackDraft = null; model.fallbackDirty = false; openSettingsPane("mine"); settings.filter = "zzz-no-settings-match"; render(); });
      await c.page.getByRole("button", { name: c.t("ui.next.settings.filterClear") }).click({ timeout: 5000 });
      c.filterCleared = await search.inputValue() === "";
      c.settingsGroups = await c.page.locator("[data-settings-group]").evaluateAll(nodes => nodes.map(n => n.dataset.settingsGroup));
      await c.page.keyboard.press("Escape");
      c.returnedToChat = await until(c.page, async () => await c.page.evaluate(() => document.body.dataset.view === "chat"), 5000, 50);
      await c.page.locator("#chat-agent-avatar").click();
      await c.page.locator("#member .drawer-tabs").waitFor({ state: "visible", timeout: 10000 });
      c.drawerTabs = await c.page.locator("#member [data-drawer-tab]").evaluateAll(nodes => nodes.map(n => n.dataset.drawerTab));
      const state = c.page.locator('.sandbox-head[aria-pressed="true"] .sandbox-state');
      c.drawerState = (await c.page.locator("#member .drawer-hero-meta").innerText()).includes(await state.innerText({ timeout: 5000 }));
      c.drawerCards = await c.page.locator("#member .drawer-card").count();
      await c.page.keyboard.press("Escape");
      c.drawerClosed = await until(c.page, async () => await c.page.locator("#member").isHidden(), 5000, 50);
      await c.page.locator("#chat-agent-avatar").click();
      await c.page.locator('[data-drawer-tab="config"]').click();
      await c.page.locator('[data-nav="settings"]').click();
      await c.page.locator(".settings-stage-head").waitFor({ state: "visible" });
      c.settingsReadable = await c.page.evaluate(() => document.querySelector(".settings-stage-head p")?.clientWidth >= 160);
      await c.open();
    },
    expect: async c => [
      ...want(c.sideCollapsed && c.sideExpanded, `sidebar toggle did not collapse and expand cleanly: ${JSON.stringify([c.sideCollapsed, c.sideExpanded])}`),
      ...want(c.filterTyped === "zzz-no-settings-match", `settings search lost what was typed when the page was drawn again: "${c.filterTyped}"`),
      ...want(["text", "password", "number"].every(type => c.modelTyped.some(one => one[0] === type)) && c.modelTyped.every(one => one[1] === "1234"), `a model form lost what was typed when the page was drawn again: ${JSON.stringify(c.modelTyped)}`),
      ...want(c.filterCleared, "settings search still shows the cleared filter"),
      ...want(c.settingsGroups.includes("general") && c.settingsGroups.includes("connectors") && c.settingsGroups.includes("security"), `grouped settings nav missing expected groups: ${JSON.stringify(c.settingsGroups)}`),
      ...want(c.returnedToChat, "pressing Escape in Settings did not return to chat"),
      ...want(JSON.stringify(c.drawerTabs) === JSON.stringify(["activity", "approvals", "identity", "config"]) && c.drawerCards === 2, `agent drawer did not render expected tabs/cards: ${JSON.stringify([c.drawerTabs, c.drawerCards])}`),
      ...want(c.drawerState, "agent drawer disagrees with the sidebar sandbox state"),
      ...want(c.settingsReadable, "the agent editor squeezes Settings into a column of letters"),
      ...want(c.drawerClosed, "pressing Escape did not close the agent drawer"),
    ],
    needs: 0,
  },
  {
    // INV-2777: Connect Apps (Apps & MCP) workspace + Add custom MCP dual-mode wizard (JSON) + disconnect.
    name: "Connect apps (Apps & MCP): add custom MCP via mcpServers JSON, see it Connected, and disconnect",
    act: async c => {
      await c.open();
      await c.page.evaluate(() => { appsUi.data = null; openSettingsPane("doors"); });
      await c.page.locator("[data-apps-workspace]").waitFor({ state: "visible", timeout: 10000 });
      await c.page.locator("[data-add-custom-mcp]").click();
      await c.page.locator('[data-mcp-mode="json"]').click();
      await c.page.locator(".mcp-wizard textarea").fill(JSON.stringify({
        mcpServers: { walkdemo: { command: "node", args: ["--version"] } },
      }));
      const wizard = c.page.locator(".mcp-wizard");
      const scope = wizard.getByRole("checkbox", { name: c.t("ui.next.apps.installationAccess") });
      c.mcpInstallationDefault = await scope.isChecked();
      await scope.check();
      await wizard.getByRole("checkbox", { name: c.t("ui.next.apps.riskConfirm") }).check();
      await wizard.getByRole("button", { name: c.t("ui.next.apps.test"), exact: true }).click();
      await c.page.waitForFunction(() => appsUi.probe?.ok && appsUi.probe.transport === "stdio");
      // A command starts on this computer: saving without saying so is refused, and the card never appears (INV-2806).
      await c.page.locator(".mcp-wizard .act-primary").click();
      c.mcpSavedUnconfirmed = await c.page.locator(".app-card", { hasText: "walkdemo" }).first().waitFor({ state: "visible", timeout: 2000 }).then(() => true, () => false);
      await c.page.locator("[data-host-stdio-ack]").check();
      await c.page.locator(".mcp-wizard .act-primary").click();
      const card = c.page.locator(".app-card", { hasText: "walkdemo" }).first();
      c.mcpCardVisible = await card.waitFor({ state: "visible", timeout: 10000 }).then(() => true, () => false);
      if (c.mcpCardVisible) {
        await card.locator(".act-danger").click();
        c.mcpCardRemoved = await card.waitFor({ state: "hidden", timeout: 10000 }).then(() => true, () => false);
      }
      await c.open();
    },
    expect: async c => [
      ...want(!c.mcpInstallationDefault, "the wizard granted installation scope by default"),
      ...want(!c.mcpSavedUnconfirmed, "a pasted command was saved before the Admin confirmed it starts on this computer"),
      ...want(c.mcpCardVisible, "newly added custom MCP card 'walkdemo' did not appear in Connected apps"),
      ...want(c.mcpCardRemoved, "clicking Disconnect did not remove the custom MCP card"),
    ],
    needs: 0,
  },
  {
    // INV-2778: Password & Secret Vault (add masked website credential & remove) + Permissions Ledger (mode switch & reset).
    name: "Secure Store & Permissions Ledger: save masked website login, remove it, and switch/reset approval policy",
    act: async c => {
      await c.open();
      await c.page.evaluate(() => { vaultUi.data = null; openSettingsPane("vault"); });
      await c.page.locator(".vault-banner").waitFor({ state: "visible", timeout: 10000 });
      await c.page.locator(".settings-stage .act-primary").first().click();
      await c.page.locator(".vault-form").waitFor({ state: "visible", timeout: 10000 });
      const inputs = c.page.locator(".vault-form input");
      await inputs.nth(0).fill("walk.example.com");
      await inputs.nth(1).fill("alice@example.com");
      await inputs.nth(2).fill("walk-secret-pass");
      await c.page.locator(".vault-form .act-primary").click();
      const card = c.page.locator(".vault-card", { hasText: "walk.example.com" }).first();
      c.vaultCardVisible = await card.waitFor({ state: "visible", timeout: 10000 }).then(() => true, () => false);
      c.vaultCardText = c.vaultCardVisible ? await card.innerText() : "";
      if (c.vaultCardVisible) {
        await card.locator(".act-danger").click();
        await card.locator(".act-danger").click();
        c.vaultCardRemoved = await card.waitFor({ state: "hidden", timeout: 10000 }).then(() => true, () => false);
      }
      await c.page.evaluate(() => { permUi.data = null; openSettingsPane("supervision"); });
      await c.page.locator('[data-perm-mode="always_ask"]').waitFor({ state: "visible", timeout: 10000 });
      await c.page.locator('[data-perm-mode="always_ask"]').click();
      c.permModeSwitched = await until(c.page, async () =>
        (await c.page.locator('[data-perm-mode="always_ask"]').getAttribute("aria-pressed")) === "true", 5000, 50);
      c.permDrillCount = await c.page.locator("[data-perm-drill]").count();
      await c.page.locator(".perm-reset-bar .act-danger").click();
      await c.page.locator(".perm-reset-bar .act-danger").click();
      c.permResetBack = await until(c.page, async () =>
        (await c.page.locator('[data-perm-mode="important_only"]').getAttribute("aria-pressed")) === "true", 5000, 50);
      await c.open();
    },
    expect: async c => [
      ...want(c.vaultCardVisible, "saved website credential did not appear in Secure Store"),
      ...want(inc(c.vaultCardText, "a***@e***.com") && !inc(c.vaultCardText, "walk-secret-pass"), `vault card did not mask account or leaked plaintext: ${JSON.stringify(c.vaultCardText)}`),
      ...want(c.vaultCardRemoved, "removing website credential did not remove card from Secure Store"),
      ...want(c.permModeSwitched && c.permResetBack, `permissions default mode switch/reset failed: ${JSON.stringify([c.permModeSwitched, c.permResetBack])}`),
      ...want(c.permDrillCount === 4, `expected 4 countable permission drill-downs, got ${c.permDrillCount}`),
    ],
    needs: 0,
  },
  {
    // INV-2779: Layered Sandboxes & Devices workspace + decoupled Connect Chat Tools minimal wizard.
    name: "Sandboxes & Devices layered cards and decoupled Connect Chat Tools tab",
    act: async c => {
      await c.open();
      await c.page.evaluate(() => { openSettingsPane("boxes"); });
      await c.page.locator('[data-devices-layer="sandboxes"]').waitFor({ state: "visible", timeout: 10000 });
      c.hasDevicesLayer = await c.page.locator('[data-devices-layer="devices"]').isVisible();
      c.deviceCardCount = await c.page.locator("[data-device-card]").count();

      await c.page.evaluate(() => { openSettingsPane("doors"); });
      await c.page.locator('[data-doors-tab="chat"]').waitFor({ state: "visible", timeout: 10000 });
      await c.page.locator('[data-doors-tab="chat"]').click();
      await c.page.locator("[data-chat-channels-workspace]").waitFor({ state: "visible", timeout: 10000 });
      c.chatAgentPickerVisible = await c.page.locator("[data-chat-default-agent]").isVisible();
      const feishuBtn = c.page.locator('[data-chat-brand="feishu"] button').first();
      if (await feishuBtn.count()) {
        await feishuBtn.click();
        c.chatWizardVisible = await c.page.locator('[data-chat-wizard="feishu"]').waitFor({ state: "visible", timeout: 5000 }).then(() => true, () => false);
      } else {
        c.chatWizardVisible = true;
      }
      await c.page.evaluate(() => { doorsTab = "apps"; });
      await c.open();
    },
    expect: async c => [
      ...want(c.hasDevicesLayer && c.deviceCardCount === 2, `expected devices layer with 2 cards (this-computer, phones), got ${JSON.stringify([c.hasDevicesLayer, c.deviceCardCount])}`),
      ...want(c.chatAgentPickerVisible, "default answering agent selector was not visible in Connect chat tools"),
      ...want(c.chatWizardVisible, "minimal Stream/QR wizard did not open for Feishu in Connect chat tools"),
    ],
    needs: 0,
  },
  {
    // INV-2780: Skills health cards workspace + composer '+' quick menu (Use a skill & Connect apps / MCP).
    name: "Skills health cards workspace and composer '+' quick menu",
    act: async c => {
      await c.open();
      await c.page.evaluate(() => { skillsUi.data = null; openSettingsPane("skills"); });
      await c.page.locator("[data-skills-workspace]").waitFor({ state: "visible", timeout: 10000 });
      c.hasSkillsSearch = await c.page.locator("[data-skills-search]").isVisible();
      c.hasCreateBtn = await c.page.locator("[data-skills-create]").isVisible();
      const composer = c.page.locator("#composer-text");
      await c.page.locator("[data-skills-create]").click();
      c.skillPrompt = await composer.inputValue();
      await composer.fill("Keep these terms");
      await c.page.evaluate(() => openSettingsPane("skills"));
      await c.page.locator("[data-skills-create]").click();
      await c.page.reload();
      await composer.waitFor({ state: "visible", timeout: 5000 });
      c.skillPreserved = await composer.inputValue();
      await composer.fill("");
      await c.open();
      await c.page.locator("#composer-plus").waitFor({ state: "visible", timeout: 10000 });
      await c.page.locator("#composer-plus").click();
      await c.page.locator('#plus-menu [data-plus-action="skill"]').waitFor({ state: "visible", timeout: 5000 });
      c.hasPlusApps = await c.page.locator('#plus-menu [data-plus-action="apps"]').isVisible();
      await c.page.locator('#plus-menu [data-plus-action="skill"]').click();
      c.composerSlash = await c.page.locator("#composer-text").inputValue();
      await c.page.locator("#composer-text").fill("draft");
      await c.page.locator("#composer-plus").click();
      await c.page.locator("#task-control").selectOption("offline");
      c.controlDraft = await c.page.locator("#composer-text").inputValue();
      await c.page.locator("#composer-text").fill("");
    },
    expect: async c => [
      ...want(c.hasSkillsSearch && c.hasCreateBtn, `skills workspace missing search or create button: ${JSON.stringify([c.hasSkillsSearch, c.hasCreateBtn])}`),
      ...want(c.hasPlusApps, "composer '+' menu did not offer Connect apps / MCP"),
      ...want(c.skillPrompt === c.t("ui.next.skills.createPrompt"), "create skill did not fill an empty chat"),
      ...want(c.skillPreserved === "Keep these terms", "skill prompt overwrote an existing draft"),
      ...want(c.controlDraft === "[offline]\ndraft", "a constraint must preserve the draft"),
      ...want(c.composerSlash === "/", `clicking Use a skill in '+' menu did not insert '/': ${JSON.stringify(c.composerSlash)}`),
    ],
    needs: 0,
  },
  {
    name: "Closing paused requests makes their AskUser questions moot and clears Needs you",
    closeWaitFixture: true,
    act: async c => {
      await c.open();
      c.closedWaits = [];
      c.said.push(...c.meta.closeWaits.map(fixture => fixture.title));
      for (const fixture of c.meta.closeWaits) {
        const inbox = (await c.get("/api/attention")).mine ?? [];
        const item = inbox.find(row => row.answer?.questionId === fixture.questionId);
        if (!item || fixture.held && !inbox.some(row => row.kind === "reauthorize" && row.ref === fixture.id))
          throw new Error("expected the request's AskUser question and its authorization hold in Needs you");
        await c.page.locator("#needs").click();
        await c.page.locator(`#view [data-question-id="${fixture.questionId}"] .open`).click();
        const card = c.page.locator(`.thread .ask[data-question-id="${fixture.questionId}"]`);
        await card.locator(".question-answer textarea").waitFor({ state: "visible" });
        if (fixture.held) {
          const hint = c.t("ui.next.line.reauthorize.automaticAfterAccess", { requester: "Chris" });
          const conversationHint = await c.page.locator(".thread .pin").filter({ hasText: fixture.title }).locator(".why").innerText();
          if (sq(conversationHint) !== sq(hint)) throw new Error("expected the original requester's recovery steps in the conversation");
        }
        await c.page.locator('[data-nav="work"]').click();
        await c.page.locator("#view [data-work]").filter({ hasText: fixture.title }).locator("button.open").click();
        const panel = c.page.locator("#panel");
        if (fixture.held) await panel.getByText(c.t("ui.next.panel.mandateStale.requester-cannot-drive")).waitFor({ state: "visible" });
        const localized = !fixture.held || !(await panel.innerText()).includes("mandate stale: requester-cannot-drive");
        await panel.getByRole("button", { name: c.t("ui.next.act.markDone"), exact: true }).click();
        const done = await until(c.page, async () => (await c.get(`/api/tasks/item?task=${fixture.id}`)).task?.status === "done", 5000, 100);
        if (!done) throw new Error("Mark done did not close " + fixture.title);
        const refusal = await c.api("/api/prompt", { agent: c.meta.agent, conversation: item.answer.conversation, questionId: fixture.questionId, text: "UTC" },
          { "accept-language": c.lang }).catch(error => String(error));
        await c.page.locator("#panel-close").click();
        await c.page.evaluate(({ agent, conversation }) => showConversation(agent, conversation), { agent: c.meta.agent, conversation: item.answer.conversation });
        await card.getByText(c.t("ui.next.chat.questionClosed"), { exact: true }).waitFor({ state: "visible" });
        const cleared = await until(c.page, async () => !(await c.get("/api/attention")).mine.some(row =>
          row.answer?.questionId === fixture.questionId || row.kind === "reauthorize" && row.ref === fixture.id), 5000, 100);
        c.closedWaits.push(done && localized && cleared && typeof refusal === "string" && refusal.includes(c.t("err.question-not-waiting")) &&
          await card.locator(".question-answer, button").count() === 0);
      }
      await until(c.page, async () => !(await c.seen()).needsText, 5000, 100);
    },
    expect: async c => [...want(c.closedWaits.length === 2 && c.closedWaits.every(Boolean), "a closed question remained answerable or its waiting entry did not clear")],
    needs: 0,
  },
  {
    name: "Goal continuation: the budget handoff finishes one request and shows why the other paused",
    budgetFixture: true,
    act: async c => {
      await c.open();
      const short = await fetch(`${c.meta.model}/walk/short-budget`, { method: "POST" });
      if (!short.ok) throw new Error("could not configure the fixture's tiny turn and total budgets");
      await c.send(c.meta.budgetPrompt);
      c.budgetAnswer = c.lang === "zh" ? "五份草稿已完成。" : "All five drafts are complete.";
      c.noRetry = c.lang === "zh" ? "不会自动重试" : "It will not retry on its own";
      c.partial = c.lang === "zh" ? "第一批草稿已保存，工作还没完成。" : "The first drafts are saved; the work is incomplete.";
      if (!await until(c.page, async () => inc((await c.seen()).visible, c.budgetAnswer), 20000, 100))
        throw new Error("the original request did not finish by itself");
      c.checkedBeforeSecond = inc((await c.seen()).visible, c.t("ui.next.chat.ended.budget-check"));
      await c.send(c.meta.stopPrompt);
      if (!await until(c.page, async () => inc((await c.seen()).visible, c.noRetry), 20000, 100))
        throw new Error("the original conversation did not say that the capped task would not retry");
      const shelf = c.page.locator(".thread .pin").filter({ hasText: c.meta.stopPrompt });
      await shelf.getByText(c.t("ui.tf.pause.continuations"), { exact: true }).waitFor({ state: "visible" });
      c.shelfShowsPaused = await shelf.getByText(c.t("ui.tf.pause.continuations"), { exact: true }).isVisible();
      await c.page.locator('[data-nav="work"]').click();
      const row = c.page.locator("#view [data-work]").filter({ hasText: c.meta.stopPrompt });
      await row.getByText(c.t("ui.tf.pause.continuations"), { exact: true }).waitFor({ state: "visible" });
      c.workShowsPaused = await row.getByText(c.t("ui.next.state.paused"), { exact: true }).isVisible();
      await row.locator("button.open").click();
      const resumeLabel = c.t("ui.next.act.resumeTask");
      c.capHasNoResume = await c.page.locator("#panel").getByRole("button", { name: resumeLabel, exact: true }).count() === 0;
      const cap = ((await c.get("/api/tasks")).tasks ?? []).find(task => task.title === c.meta.stopPrompt);
      const refusal = await c.api("/api/tasks/resume-answer", { taskId: cap.id }, { "accept-language": c.lang }).catch(error => String(error));
      c.capRefused = typeof refusal === "string" && refusal.includes(c.t("err.goal-resume-continuations"));
      await c.page.locator("#panel").getByRole("button", { name: c.t("ui.next.act.markDone"), exact: true }).click();
      c.capClosed = await until(c.page, async () => (await c.get("/api/tasks")).tasks?.find(task => task.id === cap.id)?.status === "done", 5000, 100);
      await c.page.locator("#panel-close").click();
      await c.open();
    },
    expect: async (c, seen) => [
      ...want(inc(seen.visible, c.budgetAnswer), "the original request did not finish by itself"),
      ...want(c.checkedBeforeSecond, "the first request did not visibly cross its turn limit before answering"),
      ...want(c.workShowsPaused && c.shelfShowsPaused, "Work or the conversation shelf did not show the task paused at its limit"),
      ...want(c.capHasNoResume && c.capRefused, "the hard continuation limit did not refuse a request to resume"),
      ...want(c.capClosed, "counting the capped request as done did not close it"),
      ...want(inc(seen.visible, c.lang === "zh" ? "续跑次数到了上限" : "the continuation limit") && inc(seen.visible, c.noRetry), "the original conversation did not say why the second request paused or that it won't retry"),
      ...want(sq(seen.visible).split(sq(c.partial)).length === 2, "the partial report did not appear exactly once"),
    ],
    reload: true,
  },
  {
    name: "Goal continuation: resume the same paused task and finish from saved drafts",
    budgetFixture: true,
    act: async c => {
      await c.open();
      const configured = await fetch(`${c.meta.model}/walk/resume-budget`, { method: "POST" });
      if (!configured.ok) throw new Error("could not configure the resumable fixture budget");
      await c.send(c.meta.resumePrompt);
      const readTask = async () => ((await c.get("/api/tasks")).tasks ?? []).filter(task => task.title === c.meta.resumePrompt);
      const pausedFromSpin = await until(c.page, async () => (await readTask())[0]?.pursuit?.pausedReason === "anti_spin", 20000, 150);
      if (!pausedFromSpin) throw new Error("the request did not reach the resumable anti-spin pause: " + JSON.stringify(await readTask()));
      const [paused] = await readTask();
      await c.page.locator('[data-nav="work"]').click();
      const row = c.page.locator("#view [data-work]").filter({ hasText: c.meta.resumePrompt });
      await row.locator("button.open").click();
      c.resumeResult = c.lang === "zh" ? "已用保存的草稿完成交付。" : "Delivery complete using the saved drafts.";
      const panel = c.page.locator("#panel");
      await panel.getByText(c.t("ui.next.panel.resumeTask"), { exact: true }).waitFor({ state: "visible" });
      await panel.getByRole("button", { name: c.t("ui.next.act.resumeTask"), exact: true }).click();
      await until(c.page, async () => inc((await c.seen()).visible, c.resumeResult) && (await readTask())[0]?.pursuit?.status === "complete", 15000, 100);
      const tasks = await readTask();
      c.sameWork = tasks.length === 1 && tasks[0].id === paused.id && tasks[0].pursuit.workId === paused.pursuit.workId
        && tasks[0].pursuit.spent.continuations === paused.pursuit.spent.continuations + 1;
      c.savedWrites = await (await fetch(`${c.meta.model}/walk/resume-writes`)).json();
    },
    expect: (c, seen) => [
      ...want(c.sameWork && c.savedWrites.drafts.length === 5 && c.savedWrites.drafts.every(count => count === 1), "resume did not keep the same task, work, budget, and five saved writes"),
      ...want(c.savedWrites.delivery === "Final delivery from the original draft", "resume did not produce a final artifact from the saved draft"),
      ...want(inc(seen.visible, c.resumeResult), "delivery from the saved draft was not visible in the original conversation"),
    ],
    reload: true,
  },
  {
    name: "in-app scheduled report appears once in main and survives reload",
    act: async c => {
      await c.page.evaluate(() => navigateView("auto"));
      const page = c.page.locator("#view");
      await page.getByRole("button", { name: c.t("ui.next.auto.new"), exact: true }).click();
      const form = page.locator("section.setting").filter({ has: c.page.locator("textarea") });
      await form.getByLabel(c.t("ui.next.auto.name"), { exact: true }).fill("WALK-MAIN-EDITION");
      await form.getByLabel(c.t("ui.next.auto.what"), { exact: true }).fill("Review orders.");
      const destination = form.getByLabel(c.t("ui.next.auto.delivery.target"));
      c.defaultDelivery = await destination.inputValue();
      await destination.selectOption("main");
      const save = c.page.waitForResponse(response => response.url().endsWith("/api/automations") && response.request().method() === "POST");
      await form.getByRole("button", { name: c.t("ui.next.member.create"), exact: true }).click();
      const created = await (await save).json();
      if (!created.slug) throw new Error(JSON.stringify(created));
      const slug = created.slug;
      await c.open();
      await c.api("/api/schedules/resume", { slug });
      await c.api("/api/schedules/run", { slug });
      await until(c.page, async () => {
        c.mainReport = (await c.get("/api/schedules")).schedules.find(item => item.slug === slug)?.lastResult;
        return c.mainReport?.delivery === "delivered";
      }, 15000, 150);
      await c.api("/api/schedules/pause", { slug });
      await until(c.page, async () => inc((await c.seen()).visible, "Edition 417"), 5000, 100);
    },
    expect: async (c, seen) => [
      ...want(c.defaultDelivery === "", "a new automation must keep the ledger-only default"),
      ...want(c.mainReport?.delivery === "delivered", "the schedule has no delivery receipt"),
      ...want((seen.visible.match(/Edition 417/g) || []).length === 1, "the report was lost or duplicated in main"),
    ],
    reload: true,
  },
  {
    name: "a prediction renders as display math with inline symbols",
    act: async c => { await c.send(c.w.formula); await c.idle(); },
    expect: async c => [
      ...want(await c.page.locator('.thread math[display="block"] munderover').isVisible(), "the sum and its limits are missing"),
      ...want(await c.page.locator(".thread li math").count() === 4, "the inline symbols did not render"),
    ],
    reload: "afterwards",
  },
  {
    // The first drawing's words run out of their box, so the host asks for that drawing again (docs/79 §14). The page has
    // streamed the first by then: it stands alone until the settled reply takes its place, and the two are never side by side.
    name: "a drawing in a reply is shown, and its correction takes its place",
    when: c => !c.t("ui.next.diagram.source").startsWith("«"),
    act: async c => {
      c.most = 0;
      const look = async () => { const found = await drawings(c.page); c.most = Math.max(c.most, found.length); return found; };
      await c.send(c.w.draw);
      c.firstShown = await until(c.page, async () => (await look()).some(one => one.shown && one.source.includes(DRAWN[c.lang].tooLong)), 15000, 50);
      c.corrected = await until(c.page, async () => (await look()).some(one => one.shown && one.source.includes(DRAWN[c.lang].fits + "<")), 15000, 50);
      await c.idle(); await look();
    },
    expect: async (c, seen) => {
      const found = await drawings(c.page);
      return [
        ...want(c.firstShown, "the drawing was not shown while the reply was being finished"),
        ...want(c.corrected && c.most === 1, `the corrected drawing did not take the first one's place (at most ${c.most} at once)`),
        ...want(found.length === 1 && found[0].shown && !found[0].source.includes(DRAWN[c.lang].tooLong), `the thread does not end with the one corrected drawing: ${JSON.stringify(found).slice(0, 300)}`),
        ...want(inc(seen.visible, DRAWN[c.lang].before), "the words around the drawing are gone"),
      ];
    },
    reload: "afterwards",
  },
  {
    name: "manually recorded work survives returning to All work without sending a chat",
    act: async c => {
      const title = c.lang === "zh" ? "整理本周读者意见" : "Organize reader feedback";
      await c.page.locator('[data-nav="work"]').click();
      await c.page.locator("#work-create").click();
      const form = c.page.locator("dialog.create-work");
      c.manualHint = await form.locator(".why").evaluate(node => node.scrollWidth <= node.clientWidth + 1)
        && !await form.locator(".setting-error").isVisible();
      await form.locator("input").fill(title);
      await form.locator("textarea").fill(title);
      await form.locator('button[type="submit"]').click();
      const row = c.page.locator("#view [data-work]").filter({ hasText: title });
      await row.waitFor({ state: "visible", timeout: 5000 });
      await c.open();
      await c.page.locator('[data-nav="work"]').click();
      await row.waitFor({ state: "visible", timeout: 5000 });
      c.manualRows = await row.count();
      await c.page.locator('[data-layout="board"]').click();
      const card = c.page.locator("#view .board .card").filter({ hasText: title });
      await card.click({ timeout: 5000 });
      await c.page.locator("#panel").waitFor({ state: "visible", timeout: 5000 });
      const panel = c.page.locator("#panel");
      await panel.getByRole("button", { name: c.t("ui.next.stopWork.more") }).click({ timeout: 5000 });
      await panel.getByRole("menuitem", { name: c.t("ui.next.stopWork.item") }).click({ timeout: 5000 });
      await panel.getByRole("button", { name: c.t("ui.next.archive.drop") }).waitFor({ timeout: 5000 });
      c.boardFits = await card.evaluate(node => {
        const view = document.querySelector("#view").getBoundingClientRect(), rect = node.getBoundingClientRect();
        return rect.left >= view.left && rect.right <= view.right + 1;
      });
      await c.page.locator('[data-layout="list"]').click();
      c.manualCloseOnly = !await panel.getByText(c.t("ui.wc.pauseSelected")).count();
      await panel.getByRole("button", { name: c.t("ui.wc.back"), exact: true }).click({ timeout: 5000 });
      await c.page.locator('[data-nav="auto"]').click({ timeout: 5000 });
      c.panelClosed = !await c.page.locator("#panel").isVisible();
      await c.page.locator('[data-nav="work"]').click();
      await row.waitFor({ state: "visible", timeout: 5000 });
      c.unassigned = await row.getByText(c.t("ui.next.state.unassigned"), { exact: true }).isVisible();
      await row.getByText(title, { exact: true }).first().click();
      await panel.getByText(c.t("ui.next.panel.technical"), { exact: true }).click();
      await panel.getByText(c.t("ui.next.diag.noSteps"), { exact: true }).waitFor({ timeout: 5000 });
      const second = c.lang === "zh" ? "联系下一期作者" : "Contact the next contributors";
      await c.page.locator("#work-create").click({ timeout: 5000 });
      await form.locator("input").fill(second);
      await form.locator("select").selectOption({ index: 1 });
      await form.locator('button[type="submit"]').click();
      await panel.getByText(second, { exact: true }).first().waitFor({ timeout: 5000 });
      const assigned = c.page.locator("#view [data-work]").filter({ hasText: second });
      await assigned.getByText(c.t("ui.next.state.assigned"), { exact: true }).waitFor({ timeout: 5000 });
      const id = await assigned.getAttribute("data-work");
      c.assignmentExplained = await assigned.getByText(c.t("ui.next.line.assigned", { id }), { exact: true }).isVisible()
        && !await assigned.getByText(c.t("ui.next.line.assignedBound", { id }), { exact: true }).count();
      c.newRecordSelected = !await panel.getByText(title, { exact: true }).count();
      await c.page.locator("#agent-new").click({ timeout: 5000 });
      await c.page.locator("#member").waitFor({ state: "visible", timeout: 5000 });
      c.oneDrawer = !await panel.isVisible();
      await c.page.keyboard.press("Escape");
      c.restoredWork = await panel.getByText(second, { exact: true }).first().isVisible();
      await c.open();
    },
    expect: async c => [
      ...want(c.oneDrawer && c.restoredWork, "the agent drawer competes with the work panel or loses it on Escape"),
      ...want(c.assignmentExplained, "assignment without a dispatch looks queued"),
      ...want(c.newRecordSelected, "the previous task is still actionable after creating another"),
      ...want(c.boardFits, "the selected column is outside the board beside the open panel"),
      ...want(c.manualCloseOnly, "closing a manual record offers to pause unrelated work"),
      ...want(c.manualRows === 1, "work was lost or duplicated after reload"),
      ...want(c.panelClosed, "work actions remain over an unrelated view"),
      ...want(c.manualHint, "access hint clipped or empty error visible"),
      ...want(c.unassigned, "unassigned work looks scheduled"),
    ],
  },
];
