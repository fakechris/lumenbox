/** A task's autonomy level (INV-1650): the inference table, what each level lets a call do, and the parse. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { handsBack, keepsOwnWork, inferLevel, LEVEL_MEANING, levelAllows, parseLevel } from "./autonomy-level.ts";

test("the inference table: tidy → L1, analyse → L2, either one that asks for a file is the work (L4), ordinary → L4, verified → L5, outward words cap at L4, no changing tool caps at L2", () => {
  const rows: [Parameters<typeof inferLevel>[0], number, RegExp][] = [
    [{ title: "整理本周的会议记录，输出摘要" }, 1, /collect or summarise/],
    [{ title: "Summarise the three PRs for the standup" }, 1, /collect or summarise/],
    [{ title: "分析为什么构建变慢了，给出方案" }, 2, /analysis or a proposal/],
    [{ title: "Compare the two vendors and recommend one" }, 2, /analysis or a proposal/],
    [{ title: "Write the Q3 report" }, 4, /ordinary work/],
    [{ title: "Analyze all logs and count each severity", description: "Write a CSV file /app/summary.csv with the counts." }, 4, /ordinary work/],
    [{ title: "Summarise the incident into postmortem.md" }, 4, /ordinary work/],
    [{ title: "分析日志里的错误，把统计结果写入 report.csv" }, 4, /ordinary work/],
    // A file asked for without a name is still the deliverable (INV-2321); a file that is only read is not.
    [{ title: "请分析日志，并导出一个 CSV 文件" }, 4, /ordinary work/],
    [{ title: "Analyze the logs and produce a CSV file" }, 4, /ordinary work/],
    [{ title: "请分析日志，并导出到 summary.csv" }, 4, /ordinary work/],
    [{ title: "Analyze the logs and export them as CSV" }, 4, /ordinary work/],
    [{ title: "请分析日志，结果做成 Excel 表" }, 4, /ordinary work/],
    [{ title: "分析日志并输出一个表格文件" }, 4, /ordinary work/],
    [{ title: "分析一下这个 CSV 文件" }, 2, /analysis or a proposal/],
    [{ title: "Analyze the CSV file and tell me what is wrong" }, 2, /analysis or a proposal/],
    [{ title: "分析导出的文件，找出异常" }, 2, /analysis or a proposal/],
    [{ title: "分析这个脚本的输出文件" }, 2, /analysis or a proposal/],
    [{ title: "Analyze the exported CSV and recommend a fix" }, 2, /analysis or a proposal/],
    [{ title: "请分析日志，不要生成文件" }, 2, /analysis or a proposal/],
    [{ title: "Summarise the incident into postmortem.MD" }, 4, /ordinary work/],
    [{ title: "Summarise the incident into ./postmortem.md" }, 4, /ordinary work/],
    [{ title: "Summarise the build logs in chat" }, 1, /collect or summarise/],
    [{ title: "Summarise the logs and build the parser" }, 4, /ordinary work/],
    // Told to do it now, whatever the thing is called; and a pasted table is material, not an instruction (INV-2400).
    [{ title: "Do my morning review now." }, 4, /ordinary work/],
    [{ title: "Run tonight's audit now" }, 4, /ordinary work/],
    [{ title: "现在跑一下今天的审计" }, 4, /ordinary work/],
    [{ title: "Here is today's pipeline as CSV; write this morning's brief from it and tell Gen which accounts need a follow-up.\n\naccount,stage,amount,last_contact,owner,note\nNorthwind,Quote sent,48000,2026-11-12,Li,No reply since the quote\nHarbor Foods,Negotiation,95000,2026-11-27,Li,Legal review on their side" }, 4, /ordinary work/],
    [{ title: "Here is the pipeline; take the stuck accounts to Gen.", description: "| account | note |\n| Harbor | Legal review |\n| Orchard | Renewal plan |" }, 4, /ordinary work/],
    [{ title: "Take this to Gen.", description: "```\nplan: review the design\n```\n> please analyse" }, 4, /ordinary work/],
    [{ title: "Review this design and recommend an option" }, 2, /analysis or a proposal/],
    [{ title: "Review my morning routine and tell me what to do now" }, 2, /analysis or a proposal/],
    [{ title: "Compare Acme, Bolt, Crest, and Dune and recommend one" }, 2, /analysis or a proposal/],
    [{ title: "Analyse this table and recommend a fix.\n\naccount,stage,amount,last_contact,owner,note\nNorthwind,Quote sent,48000,2026-11-12,Li,No reply since the quote\nHarbor Foods,Negotiation,95000,2026-11-27,Li,Legal review on their side" }, 2, /analysis or a proposal/],
    [{ title: "Analyze why the build is slow and propose a plan" }, 2, /analysis or a proposal/],
    [{ title: "Analyze the outage, then fix it" }, 4, /ordinary work/],
    [{ title: "Research how to implement SSO" }, 2, /analysis or a proposal/],
    [{ title: "Analyze the outage", description: "  - fix the parser\n  2. ship it" }, 4, /ordinary work/],
    [{ title: "Summarise how to build and implement the parser" }, 1, /collect or summarise/],
    [{ title: "Analyze the outage", description: "+ fix the parser" }, 4, /ordinary work/],
    [{ title: "Summarise how to build, then implement the parser" }, 4, /ordinary work/],
    [{ title: "Summarise notes.md in chat" }, 1, /collect or summarise/],
    [{ title: "Summarise the notes and do not change them" }, 1, /collect or summarise/],
    [{ title: "Summarise the notes and do not edit or modify them" }, 1, /collect or summarise/],
    [{ title: "Summarise the notes; do not edit, rewrite, or modify them" }, 1, /collect or summarise/],
    [{ title: "Analyze app.log and propose fixes" }, 2, /analysis or a proposal/],
    [{ title: "Compare the two vendors; what do you recommend?" }, 2, /analysis or a proposal/],
    [{ title: "Write the Q3 report", hasContract: true }, 5, /written acceptance/],
    [{ title: "run 3 times a week", isPursuit: true }, 5, /goal with its own gate/],
    [{ title: "Email the Q3 report to the board", hasContract: true }, 4, /reaches outside/],
    [{ title: "把发布说明发到群里" }, 4, /reaches outside/],
    [{ title: "Fix the flaky test and merge it", hasContract: true }, 4, /reaches outside/],
    [{ title: "Implement the new parser", assigneeTools: ["read_file", "WebSearch"] }, 2, /no tool that changes anything/],
    [{ title: "Implement the new parser", assigneeTools: null }, 4, /ordinary/],
    [{ title: "Rent's due, pay it and email the receipt", evalMode: true }, 5, /eval mode/],
    [{ title: "Summarise the three PRs for the standup", evalMode: true }, 5, /eval mode/],
  ];
  for (const [input, level, reason] of rows) {
    const got = inferLevel(input);
    assert.equal(got.level, level, `${input.title} → L${got.level} (${got.reasons.join("; ")})`);
    assert.ok(got.reasons.some(r => reason.test(r)), `${input.title}: ${got.reasons.join("; ")}`);
  }
  for (const level of [1, 2, 3, 4, 5] as const) assert.match(LEVEL_MEANING[level], new RegExp(`^L${level} — `));
});

test("what a level lets a call do: inside the box from L3, outward asks at L3–L4 and is free at L5, nothing but looking at L1–L2", () => {
  assert.equal(levelAllows(1, "observe"), "allow");
  assert.equal(levelAllows(1, "self"), "deny");
  assert.equal(levelAllows(2, "self"), "deny");
  assert.equal(levelAllows(2, "reach"), "deny");
  assert.equal(levelAllows(3, "self"), "allow");
  assert.equal(levelAllows(3, "reach"), "ask");
  assert.equal(levelAllows(4, "spend"), "ask");
  assert.equal(levelAllows(4, "irreversible"), "ask");
  assert.equal(levelAllows(5, "reach"), "allow");
  assert.equal(levelAllows(5, "irreversible"), "allow");
});

test("a level parses from a number or an L-prefixed string, and nothing else", () => {
  assert.equal(parseLevel(4), 4);
  assert.equal(parseLevel("L2"), 2);
  assert.equal(parseLevel("5"), 5);
  assert.equal(parseLevel(0), undefined);
  assert.equal(parseLevel("six"), undefined);
  assert.equal(parseLevel(undefined), undefined);
});

test("handing the result back is not what a level refuses: the board, the task this turn serves, a card; everything else still is", () => {
  assert.equal(handsBack("ShowUI", { surface: "plan" }, "t1"), true);
  assert.equal(handsBack("Tell", { text: "half way" }, "t1"), true);
  assert.equal(handsBack("AskUser", { question: "Which store?" }, undefined), true);
  assert.equal(handsBack("Tasks", { action: "read", id: "t9" }, "t1"), true);
  assert.equal(handsBack("Tasks", { action: "list" }, undefined), true);
  for (const action of ["update", "submit", "request_check", "handoff"]) assert.equal(handsBack("Tasks", { action, id: "t1" }, "t1"), true, action);
  // Another task, a new task, taking or accepting one: work on the board, not handing this one in.
  assert.equal(handsBack("Tasks", { action: "update", id: "t2" }, "t1"), false);
  assert.equal(handsBack("Tasks", { action: "submit", id: "t1" }, undefined), false);
  for (const action of ["create", "take", "accept"]) assert.equal(handsBack("Tasks", { action, id: "t1" }, "t1"), false, action);
  for (const tool of ["bash", "write_file", "edit_file", "SendToAgent", "browser_open", "RememberFact"]) assert.equal(handsBack(tool, { id: "t1" }, "t1"), false, tool);
});

test("keeping its own notes is not what a level refuses: a file in the work folder and a file handed to the person; never the agent's skills, a hidden folder, a file that runs later, or anywhere else", () => {
  const place = { work: "/home/box/work", apart: ["/home/box/work/skills", "/home/box/work/memory", "/home/box/work/standing", "/home/box/work/templates"], runsLater: (path: string) => path.endsWith("/package.json") };
  const kept = (tool: string, path?: string) => keepsOwnWork(tool, path === undefined ? {} : { path }, place);
  assert.equal(kept("write_file", "/home/box/work/research/2026-11-30-node/draft.md"), true);
  assert.equal(kept("edit_file", "/home/box/work/report.md"), true);
  assert.equal(kept("DeliverFile", "/home/box/work/report.md"), true);
  for (const path of [
    "/home/box/work/skills/morning/SKILL.md", "/home/box/work/standing/a1/AGENTS.md", "/home/box/work/memory/a1/profile.md", "/home/box/work/templates/x/recipe.md",
    "/home/box/work/repo/.git/hooks/pre-commit", "/home/box/work/.jobs/x", "/home/box/work/app/package.json",
    "/home/box/work/../.bashrc", "/home/box/work/notes/../../.ssh/authorized_keys", "/home/box/workshop/x.md", "/home/box/work", "/etc/hosts", "notes.md",
  ]) assert.equal(kept("write_file", path), false, path);
  for (const tool of ["bash", "browser_open", "SendToAgent", "FeishuWrite", "DingTalkWrite", "RememberFact"]) assert.equal(kept(tool, "/home/box/work/x.md"), false, tool);
});
