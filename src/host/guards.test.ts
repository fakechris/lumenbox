import { test } from "node:test";
import assert from "node:assert/strict";
import {
  crossTurnPromise,
  guardFor,
  guardsEnabled,
  nudgeFor,
  offersToCheck,
  readsAsChinese,
  trailingIntent,
  verdictWithoutCheck,
} from "./guards.ts";

test("the incident's own sentences trip the verdict guard; honest ignorance does not", () => {
  const bob =
    "我先说一个可能影响你选型的事：**Qwen 没有 27B**（Qwen3 的稠密档位是 14B / 32B，27B 是 Gemma 3 的规格），" +
    "**GLM 目前公开到 4.x（GLM-4.5-Air / GLM-4-Flash），没有 5.3-flash**。";
  assert.equal(verdictWithoutCheck(bob), true);
  assert.equal(verdictWithoutCheck("消费级没有 RTX 4090 48G 版本。如果作者用的是 48G 卡, 最可能是 RTX 6000 Ada"), true);
  assert.equal(verdictWithoutCheck("Thor T5000 不存在"), true);
  assert.equal(verdictWithoutCheck("GLM-5.2 这个型号有水分，官方旗舰一般是 4.5"), true);
  assert.equal(verdictWithoutCheck("The Zephyrus QX-880 does not exist; you probably mean the ROG Zephyrus."), true);
  assert.equal(verdictWithoutCheck("Qwen's latest public release is 2.5, so 3.8 is not yet released."), true);
  // Not verdicts: not knowing, asking, and a ruling about the person's own numbers.
  assert.equal(verdictWithoutCheck("我不确定这个型号，需要查一下。"), false);
  assert.equal(verdictWithoutCheck("I don't know this model; let me search."), false);
  assert.equal(verdictWithoutCheck("你的公式里 88.5 × 365 是全年，不是工作日。"), false);
});

test("offering to check is caught in both languages; actually checking is not", () => {
  for (const line of [
    "要不要我现在去核 WIRED 原文？如果要我就开干。",
    "需要的话我就去查一下官方页面。",
    "如果你想确认，我可以去核实一下。",
    "Want me to check the vendor page? I can verify if you like.",
    "Let me know if you want me to look it up.",
  ]) {
    assert.equal(offersToCheck(line), true, line);
  }
  for (const line of ["我查了官方页面：2026 年 8 月 14 日发布。", "Checked: released 2026-08-14.", "要不要我清掉它们？"]) {
    assert.equal(offersToCheck(line), false, line);
  }
});

test("a short reply that ends on 'I'll check now' is a trailing intent; a long one or a done one is not", () => {
  assert.equal(trailingIntent("你说得对，我先查一下。"), true);
  assert.equal(trailingIntent("Good point. Let me check the release page now."), true);
  assert.equal(trailingIntent("我查完了：两个都在 8 月 14 日发布。"), false);
  assert.equal(trailingIntent("我先查一下。".padEnd(500, "补充说明")), false, "long replies are answers, not acks");
  assert.equal(trailingIntent("Let me check that first — done, it exists, released in August."), false);
});

test("the structural condition gates the verdict and offer guards; trailing intent applies always", () => {
  const verdict = "GLM 目前公开到 4.x，没有 5.3。";
  assert.equal(guardFor(verdict, 0), "verdict-without-check");
  assert.equal(guardFor(verdict, 2), undefined, "a ruling after a tool ran is the model's to make");
  assert.equal(guardFor("要不要我去查？", 0), "offers-to-check");
  assert.equal(guardFor("要不要我去查？", 1), undefined);
  assert.equal(guardFor("我先查一下。", 3), "trailing-intent");
  assert.equal(guardFor("查完了，都在。", 0), undefined);
});

test("a completed-action claim with no matching call trips the claim guard, at any tool count (INV-779)", () => {
  assert.equal(guardFor("邮件已发送给王总。", 0, []), "claim-without-call");
  assert.equal(guardFor("邮件已发送给王总。", 2, ["read_file", "WebSearch"]), "claim-without-call", "reads do not send");
  assert.equal(guardFor("邮件已发送给王总。", 3, ["read_file", "google__send_email"]), undefined);
  assert.equal(guardFor("I've saved it to your notes.", 0, []), "claim-without-call");
  assert.equal(guardFor("I've saved it to your notes.", 1, ["RememberFact"]), undefined);
  assert.equal(guardFor("已安排在周二上午。", 1, ["WebFetch"]), "claim-without-call");
  assert.equal(guardFor("已安排在周二上午。", 1, ["google_calendar__create_event"]), undefined);
  assert.equal(guardFor("I checked the page; it exists.", 1, ["WebFetch"]), undefined);
  assert.equal(guardFor("I checked the page; it exists.", 1, ["SetPlan"]), "claim-without-call");
  // Future and conditional forms are not claims.
  assert.equal(guardFor("我会发给他。", 1, ["read_file"]), undefined);
  assert.equal(guardFor("I'll send it once you confirm.", 1, ["read_file"]), undefined);
  // The older guards keep precedence: a verdict with zero calls is still the verdict guard.
  assert.equal(guardFor("GLM 目前公开到 4.x，没有 5.3。已发送。", 0, []), "verdict-without-check");
  assert.match(nudgeFor("claim-without-call", true, "邮件已发送。"), /你说你已经发送/);
  assert.match(nudgeFor("claim-without-call", false, "I've saved it."), /saved or remembered/);
  assert.match(nudgeFor("claim-without-call", false, "I've saved it."), /state the real status/);
});

test("nudges are written in the person's language, and the switch turns everything off", () => {
  assert.match(nudgeFor("verdict-without-check", true), /先用工具/);
  assert.match(nudgeFor("verdict-without-check", false), /check it with a tool/);
  assert.match(nudgeFor("offers-to-check", true), /不需要征求许可/);
  assert.match(nudgeFor("trailing-intent", false), /Do it in this response/);
  assert.equal(readsAsChinese("GLM-5.3 和 Qwen3.8-27B 都是新发布的！"), true);
  assert.equal(readsAsChinese("Is GLM-5.3 real?"), false);
  assert.equal(guardsEnabled({}), true);
  assert.equal(guardsEnabled({ AGENTBOX_GUARDS: "0" }), false);
});

test("a promise of a later turn is read in both languages, by what would bring that turn about; a question, a done thing, a plan for the reader and waiting on the person's own reply are not promises (INV-2652)", () => {
  for (const line of ["周五我再看一下这个 PR。", "到时候告诉你。", "我明天再确认一下。", "下周一我会给你汇报进展。", "稍后我再跟进。", "I'll look again on Friday.", "Let me check again tomorrow.", "I will follow up next week.", "I'll check back in 2 hours."]) {
    assert.equal(crossTurnPromise(line)?.when, "time", line);
  }
  for (const line of ["构建完了告诉你。", "等对方回复了我告诉你。", "等构建跑完再通知你。", "有结果第一时间同步你。", "我会持续关注这个问题。", "I'll tell you when the build finishes.", "I'll let you know when they reply.", "Once the deploy lands, I'll report back.", "I'll keep an eye on it.", "I'll get back to you."]) {
    assert.equal(crossTurnPromise(line)?.when, "event", line);
  }
  for (const line of [
    "I'll send it once you confirm.", "等你确认后我再发。", // the person's next message is what wakes the agent
    "Want me to check again tomorrow?", "要不要我明天再看一下？", // an offer, the offer guard's
    "我查完了：两个都在 8 月 14 日发布。", "明天的会议我已经看过了。", "I checked the page; it exists.", // done
    "周五的会议看起来不错。", "The meeting is on Friday.", "You should look at it again on Friday.", // about a date, promising nothing
    "我先查一下。", "Let me check the release page now.", // this response, the trailing intent's
    "我会发给他。",
  ]) {
    assert.equal(crossTurnPromise(line), undefined, line);
  }
  assert.equal(crossTurnPromise(`I'll look again on Friday. ${"The rest of a long answer. ".repeat(40)}`), undefined, "only the end of a reply is read");
  assert.equal(crossTurnPromise("Here is the summary.\n\nI'll look again on Friday.")?.text, "I'll look again on Friday.");
});

test("the promise guard asks the host whether anything holds it, applies on a turn no person opened, and a held promise is not then read as a trailing intent (INV-2652)", () => {
  const held = { backs: () => true }, unheld = { backs: () => false };
  assert.equal(guardFor("I'll check again tomorrow.", 2, [], unheld), "promise-without-wake");
  assert.equal(guardFor("I'll check again tomorrow.", 2, [], held), undefined, "with a reminder behind it, it is done, not left undone");
  assert.equal(guardFor("I'll check again tomorrow.", 2), "trailing-intent", "with no host to ask, the older guard reads it as before");
  assert.equal(guardFor("周五我再看一下这个 PR。", 0, [], { ...unheld, personOpened: false }), "promise-without-wake", "a routine's or a listener's reply too");
  assert.equal(guardFor("GLM 目前公开到 4.x，没有 5.3。", 0, [], { ...unheld, personOpened: false }), undefined, "the other guards are about a person being answered");
  const zh = nudgeFor("promise-without-wake", true, "好的。周五我再看一下这个 PR。", "Reminder");
  assert.match(zh, /你说了“周五我再看一下这个 PR。”/);
  assert.match(zh, /调用 Reminder（action "set"/);
  assert.match(zh, /如果你并不打算自己回来，就改口说明/);
  const en = nudgeFor("promise-without-wake", false, "I'll tell you when the build finishes.", 'UseMcpTool (tool: "Reminder", arguments: {…})');
  assert.match(en, /You said "I'll tell you when the build finishes\.", and nothing registered will wake you for it/);
  assert.match(en, /call UseMcpTool \(tool: "Reminder"/, "names the tool where this turn can reach it");
  assert.match(en, /If you do not mean to come back on your own, say that instead/);
});
