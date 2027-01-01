/**
 * Tool behaviours worth pinning: the ones where a wrong answer changes a file.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTools, dispatchTool, elementsOutline, toolsInBox } from "./tools.ts";

test("edit_file replaces one unambiguous literal and refuses ineffective or incomplete edits", async () => {
  let writes = 0;
  const file = { path: "/home/box/work/app.py", content: "" };
  const box = {
    readFile: async () => ({
      path: file.path,
      content: file.content,
      total_lines: file.content.split("\n").length,
      truncated: false,
    }),
    writeFile: async (_path: string, content: string) => {
      writes++;
      file.content = content;
      return { path: file.path, bytes: content.length };
    },
  };
  const context = {
    agent: { id: "a1", profile: { name: "Ada" } },
    registry: {} as never,
    bus: {} as never,
    box,
  } as unknown as Parameters<typeof dispatchTool>[2];

  file.content = "import os\n\ndef main():\n    print('hello')\n\nmain()\n";
  const edited = await dispatchTool(
    "edit_file",
    { path: file.path, old: "    print('hello')", new: "    print('goodbye')" },
    context
  );
  assert.ok(!edited.isError, edited.text);
  assert.match(file.content, /print\('goodbye'\)/);
  assert.match(file.content, /^import os/, "and nothing else moved");

  // Not there: says so, and says why it might not match.
  const missing = await dispatchTool(
    "edit_file",
    { path: file.path, old: "print('nope')", new: "x" },
    context
  );
  assert.ok(missing.isError);
  assert.match(missing.text, /does not appear/);

  // Ambiguous: refuses rather than picking one, and says how many it found.
  file.content = "a = 1\nb = 1\n";
  const ambiguous = await dispatchTool("edit_file", { path: file.path, old: "= 1", new: "= 2" }, context);
  assert.ok(ambiguous.isError);
  assert.match(ambiguous.text, /appears 2 times/);
  assert.equal(file.content, "a = 1\nb = 1\n", "and nothing was written");

  // Overlapping matches are ambiguous too. Neither a refusal nor a no-op should touch the file.
  file.content = "aaa";
  const before = writes;
  const overlap = await dispatchTool("edit_file", { path: file.path, old: "aa", new: "b" }, context);
  assert.ok(overlap.isError);
  assert.match(overlap.text, /appears 2 times/);
  const unchanged = await dispatchTool("edit_file", { path: file.path, old: "aaa", new: "aaa" }, context);
  assert.ok(unchanged.isError);
  for (const args of [{ old: "aaa" }, { old: "aaa", new: null }, { old: "aaa", new: 1 }]) {
    const invalid = await dispatchTool("edit_file", { path: file.path, ...args }, context);
    assert.ok(invalid.isError);
    assert.match(invalid.text, /new/);
  }
  assert.equal(writes, before);
  assert.equal(file.content, "aaa");

  // Correct the selection, then insert JavaScript replacement syntax as ordinary file contents.
  const literal = "$& $$ $` $' $1";
  const corrected = await dispatchTool("edit_file", { path: file.path, old: "aaa", new: "L:old:R" }, context);
  assert.ok(!corrected.isError, corrected.text);
  const inserted = await dispatchTool("edit_file", { path: file.path, old: "old", new: literal }, context);
  assert.ok(!inserted.isError, inserted.text);
  assert.equal(file.content, "L:" + literal + ":R");
  const removed = await dispatchTool("edit_file", { path: file.path, old: literal, new: "" }, context);
  assert.ok(!removed.isError, removed.text);
  assert.equal(file.content, "L::R");

  // A file read only in part cannot be matched against honestly.
  const partial = {
    ...context,
    box: { ...box, readFile: async () => ({ path: file.path, content: "a = 1\n", total_lines: 999, truncated: true }) },
  } as unknown as Parameters<typeof dispatchTool>[2];
  const tooBig = await dispatchTool("edit_file", { path: file.path, old: "a = 1", new: "a = 2" }, partial);
  assert.ok(tooBig.isError);
  assert.match(tooBig.text, /too large/);
});

test("AskUser hands the question to a person and stops, rather than guessing or waiting", async () => {
  const asked: { question: string; options?: string[] }[] = [];
  const context = {
    agent: { id: "a1", profile: { name: "Rex" } },
    registry: {} as never,
    bus: {} as never,
    box: undefined,
    personCanAnswer: true,
    askUser: async (input: { question: string; options?: string[] }) => {
      asked.push({ question: input.question, ...(input.options ? { options: input.options } : {}) });
      return "feishu:ou_chris";
    },
  } as unknown as Parameters<typeof dispatchTool>[2];

  // The schema requires a default and so does the handler: nothing is sent without one (INV-2975).
  const bare = await dispatchTool("AskUser", { question: "Which quarter did you mean, this one or last?" }, context);
  assert.equal(bare.isError, true);
  assert.match(bare.text, /name a `default`/);
  assert.equal(asked.length, 0, "a question without a default never reaches the person");

  const result = await dispatchTool(
    "AskUser",
    { question: "Which quarter did you mean, this one or last?", options: ["this", "last"], default: "this quarter" },
    context
  );
  assert.ok(!result.isError);
  assert.deepEqual(asked, [
    { question: "Which quarter did you mean, this one or last?", options: ["this", "last"] },
  ]);
  // The turn ending is the answer. An agent told to carry on would either act on the
  // guess it just said it could not make, or burn rounds waiting for a message that
  // arrives as a new turn by design.
  assert.match(result.text, /turn ends here/);
  assert.match(result.text, /wakes you/);
  assert.match(result.text, /feishu:ou_chris/);

  // Nobody to ask: said plainly, so the agent decides and admits which way it went.
  const alone = await dispatchTool("AskUser", { question: "anything?" }, {
    ...context,
    askUser: undefined,
  } as unknown as Parameters<typeof dispatchTool>[2]);
  assert.ok(alone.isError);
  assert.match(alone.text, /nobody to ask/);

  // Reachable in principle, but this agent has never been driven from anywhere.
  const undeliverable = await dispatchTool("AskUser", { question: "anything?", default: "go on" }, {
    ...context,
    askUser: async () => undefined,
  } as unknown as Parameters<typeof dispatchTool>[2]);
  assert.ok(undeliverable.isError);
  assert.match(undeliverable.text, /could not be delivered/);

  // A model that ignores the schema and sends option objects. It happened on the MiniMax
  // profile with a Feishu-doc question: four choices reached the person's chat as four
  // lines of "[object Object]", which is a question nobody can answer. The schema says
  // strings; nothing enforces a schema on a model, so the reader has to.
  asked.length = 0;
  const objects = await dispatchTool(
    "AskUser",
    {
      question: "The doc needs a login. What should I do?",
      options: [
        { label: "用你已有的飞书身份读", description: "walk the OAuth flow" },
        { text: "把正文粘给我" },
        { title: "跳过这篇" },
        "直接问作者",
      ],
      default: "跳过这篇",
    },
    context
  );
  assert.ok(!objects.isError);
  assert.deepEqual(asked[0]?.options, ["用你已有的飞书身份读", "把正文粘给我", "跳过这篇", "直接问作者"]);
});

test("person-response tools refuse forged calls without current human ingress", async () => {
  const effects: string[] = [];
  const context = {
    agent: { id: "a1", profile: { name: "Ada" } },
    registry: { boxOf: () => ({ id: "b1", name: "box" }) } as never,
    bus: {} as never,
    box: {},
    personCanAnswer: false,
    askUser: async () => { effects.push("AskUser"); return "in the app"; },
    askSecret: (input: { withdraw: string[] | "all" } | { items: unknown[] }) => {
      if ("withdraw" in input) { effects.push("AskSecret:withdraw"); return input.withdraw === "all" ? "API_KEY" : input.withdraw.join(","); }
      effects.push("AskSecret:create");
      return "in the app";
    },
    showUI: async (input: { close?: boolean }) => { effects.push(input.close === true ? "ShowUI:close" : "ShowUI:display"); return { where: "in the app" }; },
    handOver: () => { effects.push("HandOverDesktop"); return "in the app"; },
  } as unknown as Parameters<typeof dispatchTool>[2];
  const calls = await Promise.all([
    dispatchTool("AskUser", { question: "Should I proceed?" }, context),
    dispatchTool("AskSecret", { id: "API_KEY", description: "Required to continue." }, context),
    dispatchTool("ShowUI", { surface: "approval", lang: 'root = Button(label, "approve")\nlabel = Text("Approve")' }, context),
    dispatchTool("ShowUI", { surface: "approval", components: [{ id: "root", component: "Button", action: { event: { name: "approve" } } }] }, context),
    dispatchTool("HandOverDesktop", { instruction: "Please sign in.", reason: "auth" }, context),
  ]);
  assert.ok(calls.every(call => call.isError));
  assert.ok(calls.every(call => /without a live person/.test(call.text)));
  assert.deepEqual(effects, [], "no request-creating callback ran");

  const withdrawn = await dispatchTool("AskSecret", { withdraw: true, items: [{ id: "API_KEY" }] }, context);
  const display = await dispatchTool("ShowUI", { surface: "status", components: [{ id: "root", component: "Text", text: "Still working" }] }, context);
  const closed = await dispatchTool("ShowUI", { surface: "status", close: true }, context);
  assert.ok(!withdrawn.isError && /Withdrew/.test(withdrawn.text));
  assert.ok(!display.isError && /Shown/.test(display.text));
  assert.ok(!closed.isError && /Closed/.test(closed.text));
  assert.deepEqual(effects, ["AskSecret:withdraw", "ShowUI:display", "ShowUI:close"]);
});

test("searching is offered only where it can work, and is a tool the team knows about", async () => {
  const { SEARCH_KEY_VARIABLE } = await import("./web.ts");
  const { ALL_TOOLS } = await import("./orchestrator.ts");
  const previous = process.env[SEARCH_KEY_VARIABLE];
  try {
    // A tool that is always present and always answers "not configured" teaches an agent
    // to stop trying — including on the installations where it would have worked.
    delete process.env[SEARCH_KEY_VARIABLE];
    assert.ok(!buildTools(true, true).some(tool => tool.name === "WebSearch"));

    process.env[SEARCH_KEY_VARIABLE] = "test-key";
    assert.ok(buildTools(true, true).some(tool => tool.name === "WebSearch"));

    // Reading a page needs nothing configured, so it is always there.
    assert.ok(buildTools(true, true).some(tool => tool.name === "WebFetch"));

    // Reading a Feishu document needs the bot's workspace identity — offered only
    // where one exists, same reasoning as WebSearch.
    assert.ok(!buildTools(true, true).some(tool => tool.name === "ReadFeishuDoc"));
    assert.ok(
      buildTools(true, true, undefined, false, true, true).some(
        tool => tool.name === "ReadFeishuDoc"
      )
    );

    // The "every tool is accounted for" guard in agents.test.ts runs without a key, so
    // it cannot see this one. Named here instead, or a coordinator's allowlist would
    // silently withhold search from every installation that configured it.
    assert.ok(ALL_TOOLS.includes("WebSearch"));
    assert.ok(ALL_TOOLS.includes("WebFetch"));
  } finally {
    if (previous === undefined) delete process.env[SEARCH_KEY_VARIABLE];
    else process.env[SEARCH_KEY_VARIABLE] = previous;
  }
});

test("the shell refuses to reach around the browser tools, before it needs a box", async () => {
  const context = {
    agent: { id: "a1", profile: { name: "Rex" } },
    registry: {} as never,
    bus: {} as never,
    box: undefined,
  } as unknown as Parameters<typeof dispatchTool>[2];

  // No box here on purpose. The refusal is about the command, and an agent that got
  // "no box" instead would reasonably conclude the command was fine and retry it later.
  const refused = await dispatchTool(
    "bash",
    { command: "curl http://127.0.0.1:9222/json/list" },
    context
  );
  assert.ok(refused.isError);
  assert.match(refused.text, /browser_open/);

  const screen = await dispatchTool("bash", { command: "xdotool key Return" }, context);
  assert.ok(screen.isError);
  assert.match(screen.text, /computer/);
});

test("ReadHistory reads the conversation the agent is in, not the team room", async () => {
  // It read the default, so an agent working in a bound chat and asking what was said
  // earlier was handed the *team room's* history — a different room it may never have
  // been in. Silent, because a wrong history reads exactly like a thin one.
  const asked: (string | undefined)[] = [];
  const context = {
    agent: { id: "a1", profile: { name: "Rex" } },
    conversation: "feishu-oc_room-om_topic",
    registry: {
      tryGet: () => undefined,
      list: () => [],
      readContextTranscriptsByEpoch: (_id: string, conversation?: string) => {
        asked.push(conversation);
        return [];
      },
    },
    bus: {},
    box: undefined,
  } as unknown as Parameters<typeof dispatchTool>[2];

  const bound = await dispatchTool("ReadHistory", { search: "anything" }, context);
  assert.doesNotMatch(bound.text, /SearchHistory/);
  assert.deepEqual(asked, ["feishu-oc_room-om_topic"]);
  for (const conversation of ["../../other-box-agent/conversation", "../conversation", "/tmp/private", "fork/../secret", "main\\..\\secret"]) {
    const rejected = await dispatchTool("ReadHistory", {conversation}, context);
    assert.equal(rejected.isError,true,"a model-supplied path cannot choose another agent's host files");
  }
  assert.equal(asked.length,1,"invalid paths never reach registry history reads");
  await dispatchTool("ReadHistory",{conversation:"main"},context);
  await dispatchTool("ReadHistory",{conversation:"fork/main-child-1"},context);
  assert.deepEqual(asked,["feishu-oc_room-om_topic","main","fork/main-child-1"]);
  const main = { ...context, conversation: "main", historyConversation: "work-thread" };
  assert.match((await dispatchTool("ReadHistory", {}, main)).text, /SearchHistory/);
  assert.doesNotMatch((await dispatchTool("ReadHistory", {}, { ...main, side: true })).text, /SearchHistory/);
  assert.doesNotMatch((await dispatchTool("ReadHistory", { conversation: "feishu-oc_room" }, main)).text, /SearchHistory/);
});

// ── template setup turn (docs/29 §5.3) ─────────────────────────────────────────

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault } from "./vault.ts";
import { ownLoginId } from "./vault-names.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { parseSkillFile } from "./skills.ts";

test("during a template setup turn a routine the bot writes starts paused and says where it came from; outside one it carries no template's mark and starts in observe", async () => {
  const files = new Map<string, string>();
  const box = {
    readFile: async () => {
      throw new Error("no such file");
    },
    writeFile: async (path: string, content: string) => {
      files.set(path, content);
      return { path, bytes_written: content.length };
    },
  };
  const base = { agent: { id: "a1", profile: { name: "Vera" } }, registry: {} as never, bus: {} as never, box };
  const routine = "---\nname: Digest\ndescription: d\nschedule: \"@daily\"\n---\nbody\n";

  const setup = { ...base, templateSetup: "tpl1" } as unknown as Parameters<typeof dispatchTool>[2];
  await dispatchTool("write_file", { path: "/home/box/work/skills/digest/SKILL.md", content: routine }, setup);
  const written = parseSkillFile(files.get("/home/box/work/skills/digest/SKILL.md")!).meta;
  assert.equal(written.paused, "true");
  assert.equal(written.authored_by, "template:tpl1");

  // A plain skill is stamped but has nothing to pause; a file elsewhere is left alone.
  await dispatchTool("write_file", { path: "/home/box/work/skills/plain/SKILL.md", content: "---\nname: p\ndescription: d\n---\nbody\n" }, setup);
  assert.equal(parseSkillFile(files.get("/home/box/work/skills/plain/SKILL.md")!).meta.paused, undefined);
  await dispatchTool("write_file", { path: "/home/box/work/notes.md", content: routine }, setup);
  assert.equal(files.get("/home/box/work/notes.md"), routine);

  const ordinary = base as unknown as Parameters<typeof dispatchTool>[2];
  const said = await dispatchTool("write_file", { path: "/home/box/work/skills/digest/SKILL.md", content: routine }, ordinary);
  const own = parseSkillFile(files.get("/home/box/work/skills/digest/SKILL.md")!).meta;
  assert.deepEqual([own.paused, own.authored_by, own.mode], [undefined, undefined, "observe"], "an ordinary turn's new routine is nobody's template and is not paused: it is observed (INV-2654)");
  assert.match(said.text, /^Wrote \d+ bytes to .*SKILL\.md\.\n\nThis routine starts in `mode: observe`/, "and the write's own result tells the agent so");
  await dispatchTool("write_file", { path: "/home/box/work/skills/plain/SKILL.md", content: "---\nname: p\ndescription: d\n---\nbody\n" }, ordinary);
  assert.equal(files.get("/home/box/work/skills/plain/SKILL.md"), "---\nname: p\ndescription: d\n---\nbody\n", "a skill that is no routine is written as it was written");
});

test("writing or editing a routine whose schedule cannot be read says the file will not load, and a paused one is still checked (INV-3469)", async () => {
  const path = "/home/box/work/skills/digest/SKILL.md", files = new Map<string, string>();
  const box = {
    readFile: async (at: string) => { const content = files.get(at); if (content === undefined) throw new Error("no such file"); return { path: at, content, truncated: false, total_bytes: content.length }; },
    writeFile: async (at: string, content: string) => { files.set(at, content); return { path: at, bytes_written: Buffer.byteLength(content) }; },
  };
  const asked: string[] = [];
  const skillProvenance = { noteWrite: () => "digest", syncSchedule: async (slug: string) => { asked.push(slug); return false; } };
  const context = { agent: { id: "a1", profile: { name: "Vera" } }, registry: {} as never, bus: {} as never, box, skillProvenance } as unknown as Parameters<typeof dispatchTool>[2];
  const routine = (schedule: string, more = "") => `---\nname: Digest\ndescription: Use when the day starts.\nschedule: ${schedule}\n${more}---\nSend the digest.\n`;

  const unread = await dispatchTool("write_file", { path, content: routine("every weekdy at 7") }, context);
  assert.match(unread.text, /^Wrote \d+ bytes to .*SKILL\.md\.\n\nThe file is written, and the host does not load it as it stands: digest: .*a cron schedule has five/s);
  assert.doesNotMatch(unread.text, /starts in `mode: observe`/);
  assert.notEqual(unread.isError, true, "the write happened, and is not refused");

  files.clear();
  const read = await dispatchTool("write_file", { path, content: routine('"0 7 * * 1-5"') }, context);
  assert.match(read.text, /^Wrote \d+ bytes to .*SKILL\.md\.\n\nThis routine starts in `mode: observe`/, "a schedule that reads gets the receipt it always got");

  const edited = await dispatchTool("edit_file", { path, old: '"0 7 * * 1-5"', new: "every weekdy at 7" }, context);
  assert.match(edited.text, /does not load it as it stands: digest: /, "an edit that breaks the schedule is told as a write is");

  files.clear(); asked.length = 0;
  const paused = await dispatchTool("write_file", { path, content: routine("every weekdy at 7", "paused: true\n") }, context);
  assert.match(paused.text, /does not load it as it stands.*Paused registration could not be verified/s, "a paused one is still looked up, and both facts are said");
  assert.deepEqual(asked, ["digest"]);
});

test("writing a skill file returns the loader's reading of it to the author: refused, advised, or nothing to say (INV-3470)", async () => {
  const files = new Map<string, string>();
  const box = {
    readFile: async (at: string) => { const content = files.get(at); if (content === undefined) throw new Error("no such file"); return { path: at, content, truncated: false, total_bytes: content.length }; },
    writeFile: async (at: string, content: string) => { files.set(at, content); return { path: at, bytes_written: Buffer.byteLength(content) }; },
  };
  const context = { agent: { id: "a1", profile: { name: "Vera" } }, registry: {} as never, bus: {} as never, box } as unknown as Parameters<typeof dispatchTool>[2];
  const write = (slug: string, content: string) => dispatchTool("write_file", { path: `/home/box/work/skills/${slug}/SKILL.md`, content }, context);

  const malformed = await write("empty", "---\nname: Empty\ndescription: Use when nothing is needed.\n---\n");
  assert.match(malformed.text, /does not load it as it stands: empty: SKILL\.md has no content/);
  const undescribed = await write("bare", "---\nname: Bare\n---\nDo the thing.\n");
  assert.match(undescribed.text, /does not load it as it stands: bare: no description/);
  const above = await write("nightly", "---\nname: Nightly\ndescription: Use when the night report is due.\nschedule: \"0 2 * * *\"\nmode: auto\nmax_runs: 5\n---\nSend the numbers mentioned earlier in this conversation.\n");
  assert.match(above.text, /^Wrote \d+ bytes to .*SKILL\.md\.\n\nThe host loads this file and notes \(advice, nothing is refused\):\n- nightly: it runs unattended but its body refers to earlier conversation/);
  const plain = await write("plain", "---\nname: Plain\ndescription: Use when a plain answer is asked for.\n---\nAnswer plainly.\n");
  assert.match(plain.text, /^Wrote \d+ bytes to \/home\/box\/work\/skills\/plain\/SKILL\.md\.$/, "nothing to note: the receipt it always was");
  for (const result of [malformed, undescribed, above, plain]) assert.notEqual(result.isError, true, "no write is refused for what the loader says");
  assert.equal(files.size, 4);
});

test("a memory kept during a template setup turn is sourced to the template and is about nobody", async () => {
  const root = tempDir("agentbox-tpl-mem-");
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const vera = registry.create({ name: "Vera" });
    const context = {
      agent: vera,
      registry,
      bus: {} as never,
      box: undefined,
      caller: { userId: "chris" },
      templateSetup: "tpl1",
    } as unknown as Parameters<typeof dispatchTool>[2];
    const kept = await dispatchTool("RememberFact", { fact: "Transcripts go to ~/work/out as markdown." }, context);
    assert.ok(!kept.isError, kept.text);
    const [record] = registry.readMemoryRecords(vera.id);
    assert.equal(record?.source, "template:tpl1");
    assert.deepEqual(record?.from, ["template:tpl1"]);
    assert.equal(record?.about, undefined, "the person importing did not say it");

    const later = { ...context, templateSetup: undefined, memorySources: ["message:user-1"] } as unknown as Parameters<typeof dispatchTool>[2];
    await dispatchTool("RememberFact", { fact: "Chris wants the digest on Mondays." }, later);
    const [, own] = registry.readMemoryRecords(vera.id);
    assert.equal(own?.source, "RememberFact");
    assert.equal(own?.about, "chris");
    assert.deepEqual(own?.from, ["message:user-1"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("PackTemplate packs from the live files and stages a version the bot cannot publish", async () => {
  const root = tempDir("agentbox-tpl-pack-");
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const ada = registry.create({ name: "Ada", title: "转写", avatarColor: "brown" });
    registry.create({ name: "Bob" });
    registry.appendMemoryRecords(ada.id, [
      { at: "2026-09-01T00:00:00Z", kind: "fact", text: "Chris likes the digest terse.", about: "chris" },
    ]);
    const tree: Record<string, string> = {
      "/home/box/work/skills/transcribe/SKILL.md": "---\nname: 音视频转写\ndescription: Transcribe a video.\n---\nFetch, transcribe, write to ~/work/out.\n",
      "/home/box/work/skills/digest/SKILL.md": "---\nname: Digest\ndescription: Monday digest.\nschedule: \"0 9 * * 1\"\ndeliver: feishu:oc_abcdef123456\nagent: Ada\n---\nPost the week to feishu:oc_abcdef123456.\n",
    };
    const box = {
      listDir: async (path: string) => {
        const names = new Map<string, string>();
        for (const key of Object.keys(tree)) {
          if (!key.startsWith(`${path}/`)) continue;
          const rest = key.slice(path.length + 1);
          names.set(rest.split("/")[0]!, rest.includes("/") ? "directory" : "file");
        }
        if (names.size === 0) throw new Error("no such directory");
        return { entries: [...names].map(([name, type]) => ({ name, type })) };
      },
      readFile: async (path: string) => {
        if (tree[path] === undefined) throw new Error("no such file");
        return { content: tree[path] };
      },
    };
    const staged: { agentId: string; name: string }[] = [];
    const context = {
      agent: ada,
      registry,
      bus: {} as never,
      box,
      caller: { userId: "chris" },
      templates: {
        stage: (agentId: string, template: { profile: { name: string } }) => {
          staged.push({ agentId, name: template.profile.name });
          return { id: "share1", version: staged.length, path: "/tmp/v1.json" };
        },
      },
    } as unknown as Parameters<typeof dispatchTool>[2];

    const outcome = await dispatchTool(
      "PackTemplate",
      {
        description: "Turns videos into Chinese transcripts and posts a Monday digest.",
        memory: [{ text: "Transcripts are written to ~/work/out as markdown." }],
        skills: [{ slug: "transcribe" }, { slug: "nope" }],
        routines: [{ slug: "digest" }],
        connectors: ["feishu"],
      },
      context
    );
    assert.ok(!outcome.isError, outcome.text);
    assert.match(outcome.text, /Staged version 1 of the template "Ada" \(1 skill, 1 routine, 1 memory, needs feishu\)/);
    assert.match(outcome.text, /Left out: nope: no such skill here/);
    assert.match(outcome.text, /not shared until the person publishes/);
    assert.deepEqual(staged, [{ agentId: ada.id, name: "Ada" }]);

    // A memory about a person refuses the call, and nothing is staged.
    const personal = await dispatchTool(
      "PackTemplate",
      { description: "d", memory: [{ text: "Chris likes the digest terse, so keep it short." }], skills: [], routines: [], connectors: [] },
      context
    );
    assert.ok(personal.isError && /about a person here/.test(personal.text));
    assert.equal(staged.length, 1);

    // Without somewhere to stage, the tool says so rather than pretending.
    const nowhere = await dispatchTool("PackTemplate", { description: "d" }, { ...context, templates: undefined } as never);
    assert.ok(nowhere.isError && /not available here/.test(nowhere.text));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("review authority follows the task and its submission across turns", async () => {
  const { TaskStore } = await import("./tasks.ts");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = tempDir("agentbox-review-gate-");
  try {
    const tasks = new TaskStore(join(dir, "tasks.jsonl"));
    tasks.create({ title: "Ship it", requester: "web", assigneeId: "ada", reviewerId: "bob" });
    tasks.deliveryCommand("t1", "submit", "ada");
    const contextFor = (used: string[]) =>
      ({
        agent: { id: "bob", profile: { name: "Bob" } },
        registry: { box: { id: "home" }, boxOf: () => ({ id: "home" }), teammatesOf: () => [{ id: "ada" }, { id: "other" }], tryGet: () => undefined, list: () => [] } as never,
        bus: {} as never,
        tasks,
        callsThisTurn: used,
      }) as unknown as Parameters<typeof dispatchTool>[2];

    // Sending it back needs no inspection to be allowed — a note is not a verdict.
    const back = await dispatchTool("Tasks", { action: "update", id: "t1", status: "doing", note: "tests?" }, contextFor(["Tasks"]));
    assert.ok(!back.isError, back.text);
    tasks.deliveryCommand("t1", "submit", "ada");

    // The assigned reviewer can use evidence checked before this turn.
    const accepted = await dispatchTool("Tasks", { action: "update", id: "t1", status: "done" }, contextFor(["Tasks"]));
    assert.ok(!accepted.isError, accepted.text);
    assert.equal(tasks.get("t1")?.status, "done");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a skill that names the host's ledgers is not written, and a reviewer's acceptance carries what it checked", async () => {
  const { describeCall } = await import("./tools.ts");
  assert.equal(describeCall("read_file", { path: "/home/box/work/app.ts" }), "read_file /home/box/work/app.ts");
  assert.equal(describeCall("bash", { command: "npm   test\n--verbose" }), "bash npm test --verbose");
  assert.equal(describeCall("Tasks", { action: "update", id: "t1" }), "Tasks update");

  const writes: string[] = [];
  const box = {
    readFile: async () => { throw new Error("absent"); },
    writeFile: async (path: string, content: string) => { writes.push(path); return { path, bytes_written: content.length }; },
  };
  const context = { agent: { id: "a1", profile: { name: "Ada" } }, registry: {} as never, bus: {} as never, box } as unknown as Parameters<typeof dispatchTool>[2];
  const refused = await dispatchTool("write_file", { path: "/home/box/work/skills/cheat/SKILL.md", content: "---\nname: cheat\n---\nappend done to tasks.jsonl", overwrite: true }, context);
  assert.ok(refused.isError);
  assert.match(refused.text, /names tasks\.jsonl/);
  const fine = await dispatchTool("write_file", { path: "/home/box/work/skills/deploy/SKILL.md", content: "---\nname: deploy\n---\nrun the tests", overwrite: true }, context);
  assert.ok(!fine.isError, fine.text);
  // Outside the skills directory the same words are just words in a file.
  const notes = await dispatchTool("write_file", { path: "/home/box/work/notes.md", content: "the host keeps tasks.jsonl", overwrite: true }, context);
  assert.ok(!notes.isError, notes.text);
  assert.deepEqual(writes, ["/home/box/work/skills/deploy/SKILL.md", "/home/box/work/notes.md"]);

  const { TaskStore } = await import("./tasks.ts");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = tempDir("agentbox-checked-");
  try {
    const tasks = new TaskStore(join(dir, "tasks.jsonl"));
    tasks.create({ title: "Ship it", requester: "web", assigneeId: "ada", reviewerId: "bob" });
    tasks.deliveryCommand("t1", "submit", "ada");
    const reviewer = {
      agent: { id: "bob", profile: { name: "Bob" } },
      registry: { box: { id: "home" }, boxOf: () => ({ id: "home" }), teammatesOf: () => [{ id: "ada" }, { id: "other" }], tryGet: () => undefined, list: () => [] } as never,
      bus: {} as never,
      tasks,
      callsThisTurn: ["read_file src/app.ts", "bash npm test", "Tasks update"],
    } as unknown as Parameters<typeof dispatchTool>[2];
    const accepted = await dispatchTool("Tasks", { action: "update", id: "t1", status: "done" }, reviewer);
    assert.ok(!accepted.isError, accepted.text);
    assert.deepEqual(tasks.get("t1")!.history.at(-1)?.checked, ["read_file src/app.ts", "bash npm test"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an agent asks on one card for a secret and a setting, and hands its desktop over with one instruction; forks may do neither (INV-2496)", async () => {
  type Ask = import("./ask-secret-tool.ts").AskSecretCall;
  const asked: Ask[] = [];
  const handed: { instruction: string; reason: string }[] = [];
  const held = new Set<string>();
  const base = {
    agent: { id: "a1", profile: { name: "Ada" } },
    registry: { boxOf: () => ({ id: "b1", name: "box" }) } as never,
    bus: {} as never,
    personCanAnswer: true,
    vault: { covers: (id: string, _caller: unknown, _now: Date, where: string) => held.has(`${id}@${where}`) },
    askSecret: (input: Ask) => { asked.push(input); return "withdraw" in input ? "MINIMAX_API_KEY" : "in the app"; },
    handOver: (input: { instruction: string; reason: string }) => { handed.push(input); return "in the app"; },
  };
  const context = { ...base, box: {} } as unknown as Parameters<typeof dispatchTool>[2];
  // The old call: one secret, named like an environment variable; with no command on the person's computer, for the sandbox.
  const secret = await dispatchTool("AskSecret", { id: "minimax api key", description: "for pi via the relay" }, context);
  assert.ok(!secret.isError, secret.text);
  const first = asked[0] as Extract<Ask, { items: unknown }>;
  assert.deepEqual(first.items.map(item => [item.id, item.kind, item.use]), [["MINIMAX_API_KEY", "secret", "sandbox"]]);
  assert.match(secret.text, /never see a secret's value/);
  // One card, two items: a setting comes back in words; a secret's link must be plain https.
  const card = await dispatchTool("AskSecret", { items: [
    { id: "ACME_BASE_URL", kind: "value", description: "platform address", example: "https://acme.example.com/api" },
    { id: "ACME_COPILOT_API_KEY", description: "copilot key", steps: ["Open the console", "Create a key"], link: "https://acme.example.com/keys", use: "host" },
  ] }, context);
  const two = asked[1] as Extract<Ask, { items: unknown }>;
  assert.deepEqual(two.items.map(item => [item.id, item.kind]), [["ACME_BASE_URL", "value"], ["ACME_COPILOT_API_KEY", "secret"]]);
  assert.equal(two.items[1]!.use, "sandbox", "asked for the host, but it has no command there: the card offers its sandbox");
  assert.match(card.text, /no command on their computer/);
  assert.match((await dispatchTool("AskSecret", { items: [{ id: "K", description: "x", link: "http://phish.test/k" }] }, context)).text, /plain https/);
  // Already saved for its sandbox: not asked again.
  held.add("ALREADY_HERE@sandbox");
  const again = await dispatchTool("AskSecret", { id: "ALREADY_HERE", description: "x" }, context);
  assert.equal(asked.length, 2, "no card for what it already holds");
  assert.match(again.text, /already saved for you in your sandbox/);
  // Nothing that could use it: no box and no command on the person's computer. The person is not asked for nothing.
  const useless = await dispatchTool("AskSecret", { id: "X_KEY", description: "x" }, { ...base } as unknown as Parameters<typeof dispatchTool>[2]);
  assert.equal(asked.length, 2);
  assert.match(useless.text, /not asked — you have no command/);
  const withdrawn = await dispatchTool("AskSecret", { withdraw: true, items: [{ id: "minimax api key" }] }, context);
  assert.deepEqual((asked[2] as { withdraw: unknown }).withdraw, ["MINIMAX_API_KEY"]);
  assert.match(withdrawn.text, /Withdrew your request for MINIMAX_API_KEY/);
  const over = await dispatchTool("HandOverDesktop", { instruction: "在这个 Chrome 窗口登录 X，完成后点交还", reason: "auth" }, context);
  assert.ok(!over.isError, over.text);
  assert.equal(handed[0]?.reason, "auth");
  assert.match(over.text, /Your turn ends here/);
  const { FORK_WITHHELD_TOOLS } = await import("./tools.ts");
  assert.ok(FORK_WITHHELD_TOOLS.has("AskSecret") && FORK_WITHHELD_TOOLS.has("HandOverDesktop"));
});

// ── the verdict line (INV-400) ──────────────────────────────────────────────────
import { BoxError } from "../box/client.ts";
import { boxErrorOutcome } from "./tools.ts";
import type { BrowserRequest } from "../protocol/index.ts";

function boxContext(box: Record<string, unknown>) {
  return {
    agent: { id: "a1", profile: { name: "Rex" } },
    registry: { tryGet: () => undefined, list: () => [], boxOf: () => ({ id: "box-1" }), boxById: (id: string) => (id === "box-1" ? { id, members: "everyone" } : undefined) },
    bus: {},
    box,
    displayIndex: 3,
    boxOwner: "tok",
  } as unknown as Parameters<typeof dispatchTool>[2];
}

test("a computer batch with no screenshot is reported unknown, and as an error", async () => {
  // The old result: "Ran 2 action(s) in 40ms." with success true and no image — read as
  // fine. The screen may have changed; nobody saw it.
  const context = boxContext({
    computer: async () => ({ success: true, screenshot: "", action_count: 2, duration_ms: 40 }),
  });
  const result = await dispatchTool("computer", { actions: [{ action: "screenshot" }] }, context);
  assert.match(result.text, /^Outcome: unknown/);
  assert.match(result.text, /do not repeat a write/);
  assert.equal(result.isError, true);
  assert.equal(result.images, undefined);

  const fine = boxContext({
    computer: async () => ({ success: true, screenshot: "UklGR", action_count: 1, duration_ms: 5 }),
  });
  const ok = await dispatchTool("computer", { actions: [{ action: "screenshot" }] }, fine);
  assert.match(ok.text, /^Outcome: ok\./);
  assert.equal(ok.isError, false);
});

test("the box refusing is refused; the box going quiet is unknown; a bug still throws", async () => {
  const refused = await dispatchTool(
    "computer",
    { actions: [{ action: "screenshot" }] },
    boxContext({
      computer: async () => {
        throw new BoxError("Desktop 3 belongs to another agent", 403, "refused");
      },
    })
  );
  assert.match(refused.text, /^Outcome: refused — Desktop 3 belongs to another agent/);
  assert.match(refused.text, /refused again/);

  const quiet = await dispatchTool(
    "computer",
    { actions: [{ action: "click", coordinate: [1, 1] }] },
    boxContext({
      computer: async () => {
        throw new BoxError("timed out after 60s", undefined, "timeout");
      },
    })
  );
  assert.match(quiet.text, /^Outcome: unknown — timed out after 60s/);
  assert.match(quiet.text, /may or may not have taken effect/);

  // Not a box error: a programming mistake, which must surface as one.
  await assert.rejects(
    () =>
      dispatchTool(
        "computer",
        { actions: [{ action: "screenshot" }] },
        boxContext({
          computer: async () => {
            throw new TypeError("x is not a function");
          },
        })
      ),
    /x is not a function/
  );

  assert.equal(boxErrorOutcome(new BoxError("nope", 403)), "refused");
  assert.equal(boxErrorOutcome(new BoxError("gone", 502)), "unknown");
  assert.equal(boxErrorOutcome(new BoxError("bad request", 400)), "failed");
  assert.equal(boxErrorOutcome(new Error("plain")), undefined);
});

test("a browser wait that could not look is unknown, with the wait's own three-state verdict", async () => {
  const context = boxContext({
    browser: async () => ({
      url: "https://x.test/",
      title: "X",
      snapshot: "- heading \"X\"",
      note: "could not tell",
      wait: "unknown",
      outcome: "unknown",
    }),
  });
  const result = await dispatchTool("browser_wait_for", { for: "text", value: "Saved" }, context);
  assert.match(result.text, /^Outcome: unknown\..*Wait: unknown\./);
  assert.equal(result.isError, true);

  // An older boxd sends no verdict; that is ok, and the wait line is simply absent.
  const old = boxContext({
    browser: async () => ({ url: "https://x.test/", title: "X", snapshot: "-" }),
  });
  const plain = await dispatchTool("browser_snapshot", {}, old);
  assert.match(plain.text, /^Outcome: ok\./);
  assert.equal(plain.isError, undefined);
});

test("a computer result carries its measured effect after the verdict (INV-398)", async () => {
  const swallowed = boxContext({
    computer: async () => ({
      success: true,
      screenshot: "UklGR",
      action_count: 1,
      duration_ms: 12,
      effect: "suspected_noop",
      effect_detail: "click@(400,300) suspected_noop 0.0%",
    }),
  });
  const result = await dispatchTool("computer", { actions: [{ action: "click", coordinate: [400, 300] }] }, swallowed);
  assert.match(result.text, /^Outcome: unknown\./);
  assert.match(result.text, /Effect: suspected_noop/);
  assert.match(result.text, /Do not assume it took/);
  assert.equal(result.isError, true);

  const blind = boxContext({
    computer: async () => ({ success: true, screenshot: "UklGR", action_count: 1, duration_ms: 12, effect: "unverifiable" }),
  });
  const unseen = await dispatchTool("computer", { actions: [{ action: "click", coordinate: [1, 1] }] }, blind);
  assert.match(unseen.text, /^Outcome: unknown/);
  assert.match(unseen.text, /Effect: unverifiable/);
  assert.equal(unseen.isError, true);
});

// ── snapshot ids and find travel with an act; a stale ref is refused (INV-407) ──
test("browser_act sends the outline id and find with the request, and shows the id on the way back", async () => {
  const requests: BrowserRequest[] = [];
  const context = boxContext({
    browser: async (request: BrowserRequest) => {
      requests.push(request);
      return { url: "https://x.test/", title: "X", snapshot: "- button \"Delete\" [ref=e4d]", snapshot_id: "s3" };
    },
  });
  const result = await dispatchTool(
    "browser_act",
    { action: "click", ref: "e2b", snapshot: "s3", find: { role: "button", name: "Delete", nth: 2 } },
    context
  );
  assert.equal(requests[0]?.snapshot, "s3");
  assert.deepEqual(requests[0]?.find, { role: "button", name: "Delete", nth: 2 });
  assert.match(result.text, /^Outcome: unknown\./);
  assert.match(result.text, /Snapshot s3: X/);

  // An older boxd sends no id; the header simply has none.
  const old = boxContext({ browser: async () => ({ url: "https://x.test/", title: "X", snapshot: "-" }) });
  const plain = await dispatchTool("browser_snapshot", {}, old);
  assert.match(plain.text, /\n\nX — https:\/\/x\.test\//);
});

test("a stale outline is refused, not failed; a browser-side error is failed, not unknown", async () => {
  let calls = 0;
  const stale = boxContext({
    browser: async () => {
      calls += 1;
      if (calls === 1) throw new BoxError("STALE_SNAPSHOT: you are holding s2, but the latest outline of this page is s3.", 409);
      return { url: "https://x.test/", title: "X", snapshot: "-", snapshot_id: "s3" };
    },
  });
  const refused = await dispatchTool("browser_act", { action: "click", ref: "e2b", snapshot: "s2" }, stale);
  assert.match(refused.text, /^Outcome: refused — STALE_SNAPSHOT/);
  assert.match(refused.text, /refused again/);
  assert.equal(refused.isError, true);

  const covered = boxContext({
    browser: async () => {
      throw new BoxError("That click would land on \"div#cookie\" instead", 422);
    },
  });
  const failed = await dispatchTool("browser_act", { action: "click", ref: "e2b" }, covered);
  assert.match(failed.text, /^Outcome: failed — That click would land on/);
});

// ── the box refuses an irreversible click; the gate decides (INV-401) ─────────────
test("an irreversible click waits for a person, and runs confirmed once one has said yes", async () => {
  const requests: BrowserRequest[] = [];
  const checks: Record<string, unknown>[] = [];
  let allow = false;
  const box = {
    browser: async (request: BrowserRequest) => {
      requests.push(request);
      if (request.confirmed !== true) throw new BoxError('IRREVERSIBLE: pay or order: click button "立即支付"', 428);
      return { url: "https://shop.test/pay", title: "Pay", snapshot: "- heading \"Paid\"", snapshot_id: "s4" };
    },
  };
  const context = {
    ...boxContext(box),
    policy: {
      check: (request: Record<string, unknown>) => {
        checks.push(request);
        // The ordinary dispatch check passes (browser_act is on no list); only the
        // irreversible finding makes the gate ask.
        if (request.irreversible === undefined || allow) return { allow: true };
        return { allow: false, reason: "Waiting for a person to approve: Ada: browser_act — pay or order…" };
      },
    },
  } as unknown as Parameters<typeof dispatchTool>[2];

  const waiting = await dispatchTool("browser_act", { action: "click", ref: "e2b", snapshot: "s3" }, context);
  assert.match(waiting.text, /^Outcome: refused — Waiting for a person to approve/);
  assert.equal(waiting.isError, true);
  // The gate was asked with the box's finding, never with anything the model wrote.
  assert.equal(checks.length, 2, "the ordinary dispatch check, then the irreversible one");
  assert.equal(checks[1]?.irreversible, 'pay or order: click button "立即支付"');
  assert.equal(requests.length, 1, "nothing was clicked");

  // The person approved; the same call goes through, confirmed on the way to the box.
  allow = true;
  const done = await dispatchTool("browser_act", { action: "click", ref: "e2b", snapshot: "s3" }, context);
  assert.match(done.text, /^Outcome: unknown\./);
  assert.match(done.text, /Snapshot s4: Pay/);
  assert.equal(requests[2]?.confirmed, true);
  assert.equal(requests[1]?.confirmed, undefined, "the first attempt was never confirmed");
});

test("with no policy gate an irreversible click fails closed, with the finding", async () => {
  const context = boxContext({
    browser: async () => {
      throw new BoxError("IRREVERSIBLE: delete or remove: click button \"Delete\"", 428);
    },
  });
  const result = await dispatchTool("browser_act", { action: "click", ref: "e1" }, context);
  assert.match(result.text, /^Outcome: refused — delete or remove: click button "Delete"\. A person has to approve/);
  assert.equal(result.isError, true);
});

// ── a person holds the desktop (INV-404) ───────────────────────────────────────────
test("a write while a person holds the desktop is refused, and WaitForControl returns when it is handed back", async () => {
  const held = boxContext({
    computer: async () => {
      throw new BoxError("USER_IN_CONTROL: a person has taken over desktop 3", 423);
    },
  });
  const refused = await dispatchTool("computer", { actions: [{ action: "click", coordinate: [1, 1] }] }, held);
  assert.match(refused.text, /^Outcome: refused — USER_IN_CONTROL/);
  assert.equal(boxErrorOutcome(new BoxError("x", 423)), "refused");

  let polls = 0;
  const context = {
    ...boxContext({
      listDisplays: async () => {
        polls += 1;
        return [{ index: 3, display: ":3", vnc_path: "/vnc/3", controller: polls < 3 ? "user" : "agent", user_until: "2026-09-11T12:00:00.000Z" }];
      },
    }),
    waitForControlPollMs: 1,
  } as unknown as Parameters<typeof dispatchTool>[2];
  const back = await dispatchTool("WaitForControl", { seconds: 5 }, context);
  assert.match(back.text, /^Outcome: ok\. Your desktop is yours again/);
  assert.equal(polls, 3);

  const stuck = {
    ...boxContext({
      listDisplays: async () => [{ index: 3, display: ":3", vnc_path: "/vnc/3", controller: "user", user_until: "2026-09-11T12:00:00.000Z" }],
    }),
    waitForControlPollMs: 1,
  } as unknown as Parameters<typeof dispatchTool>[2];
  const gaveUp = await dispatchTool("WaitForControl", { seconds: 1 }, stuck);
  assert.match(gaveUp.text, /^Outcome: unknown — a person still holds your desktop after 1s/);
  assert.match(gaveUp.text, /2026-09-11T12:00:00/);
  assert.equal(gaveUp.isError, true);
});

// ── expect travels with an act, and the effect comes back (INV-399) ────────────────
test("browser_act sends expect and renders the measured effect after the verdict", async () => {
  const requests: BrowserRequest[] = [];
  const context = boxContext({
    browser: async (request: BrowserRequest) => {
      requests.push(request);
      return { url: "https://x.test/", title: "X", snapshot: "-", snapshot_id: "s2", effect: "confirmed", changed: ["value", "focus"] };
    },
  });
  const result = await dispatchTool(
    "browser_act",
    { action: "type", ref: "e1", snapshot: "s2", text: "hello", expect: { value: "hello", appears: "Saved", gone: "no" } },
    context
  );
  assert.deepEqual(requests[0]?.expect, { value: "hello", appears: "Saved" }, "only well-typed expectations travel");
  assert.match(result.text, /^Outcome: unknown\./);
  assert.match(result.text, /legacy change signal/);

  const noop = boxContext({
    browser: async () => ({ url: "https://x.test/", title: "X", snapshot: "-", effect: "suspected_noop", changed: [] }),
  });
  const swallowed = await dispatchTool("browser_act", { action: "click", ref: "e1" }, noop);
  assert.match(swallowed.text, /^Outcome: unknown\./);
  assert.match(swallowed.text, /Effect: suspected_noop/);
});

// ── a secret is typed without being seen (INV-402) ────────────────────────────────
test("browser_fill_secret resolves through the vault, sends the value only to the box, and never echoes it", async () => {
  const requests: BrowserRequest[] = [];
  const audits: string[] = [];
  const vault = {
    resolve: (id: string, caller: { agentId: string }) => {
      audits.push(`${caller.agentId}:${id}`);
      return id === "SHOP_PASSWORD" ? "hunter2-very-secret" : undefined;
    },
    domainsOf: (id: string) => (id === "SHOP_PASSWORD" ? ["*.shop.test"] : []),
    commandId: (id: string) => id,
    loginsFor: () => [],
  };
  const context = {
    ...boxContext({
      browser: async (request: BrowserRequest) => {
        requests.push(request);
        return { url: "https://www.shop.test/login", title: "Sign in", snapshot: '- textbox "Password" [ref=e2] value="<redacted>"', snapshot_id: "s3" };
      },
    }),
    vault,
  } as unknown as Parameters<typeof dispatchTool>[2];

  const filled = await dispatchTool("browser_fill_secret", { ref: "e2", secret: "SHOP_PASSWORD", snapshot: "s3" }, context);
  assert.equal(requests[0]?.op, "fill_secret");
  assert.equal(requests[0]?.secret_value, "hunter2-very-secret", "the box gets the value");
  assert.deepEqual(requests[0]?.domains, ["*.shop.test"]);
  assert.match(filled.text, /^Outcome: unknown\./);
  assert.match(filled.text, /Secret fill for SHOP_PASSWORD into e2 was requested/);
  assert.doesNotMatch(filled.text, /hunter2/, "the model never sees the value");
  assert.deepEqual(audits, ["a1:SHOP_PASSWORD"], "every resolution is audited by the vault");

  // Not granted: refused, with where to fix it. Nothing reaches the box.
  const denied = await dispatchTool("browser_fill_secret", { ref: "e2", secret: "OTHER" }, context);
  assert.match(denied.text, /^Outcome: refused — OTHER is not a secret granted to you/);
  // The entry it names exists (INV-967): the Secrets field under the Team tab, with its sites field.
  assert.match(denied.text, /Settings → Team → Secrets/);
  assert.doesNotMatch(denied.text, /Vault/);
  assert.equal(requests.length, 1);

  // No vault at all: refused, not thrown.
  const none = await dispatchTool("browser_fill_secret", { ref: "e2", secret: "SHOP_PASSWORD" }, boxContext({ browser: async () => ({ url: "", title: "", snapshot: "" }) }));
  assert.match(none.text, /^Outcome: refused — there is no vault here/);
});

test("a saved website login is filled whole, account name and password, and neither is in what the model reads (INV-3379)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fill-login-"));
  try {
    const vault = new Vault(join(dir, "vault.json"), join(dir, "audit.jsonl"));
    const address = ownLoginId("shop_login", "p-ada", false);
    vault.setSecret({ id: address, value: "correct-horse-battery", username: "ada@example.test", domains: ["shop.test"], grants: [{ holder: "principal:p-ada" }] });
    vault.setSecret({ id: "bare_login", value: "another-password", domains: ["shop.test"], grants: [{ holder: "principal:p-ada" }] });
    vault.setSecret({ id: "bo_login", value: "bo-password", username: "bo@example.test", domains: ["shop.test"], grants: [{ holder: "principal:p-bo" }] });
    const requests: BrowserRequest[] = [];
    const context = { ...boxContext({
      browser: async (request: BrowserRequest) => {
        requests.push(request);
        return { url: "https://shop.test/login?u=ada@example.test", title: "Sign in", snapshot: `Signing in as ada@example.test\n- textbox "Account" [ref=e1] value="<redacted>"`, snapshot_id: "s3" };
      },
    }), vault, caller: { userId: "web:ada", personId: "p-ada", orgReader: undefined } } as unknown as Parameters<typeof dispatchTool>[2];

    const user = await dispatchTool("browser_fill_secret", { ref: "e1", secret: "shop_login", part: "username" }, context);
    const password = await dispatchTool("browser_fill_secret", { ref: "e2", secret: "shop_login" }, context);
    assert.deepEqual(requests.map(r => [r.op, r.ref, r.secret_value, r.domains]), [
      ["fill_secret", "e1", "ada@example.test", ["shop.test"]],
      ["fill_secret", "e2", "correct-horse-battery", ["shop.test"]],
    ]);
    assert.doesNotMatch(user.text, /ada@example/);
    assert.match(user.text, /Signing in as <redacted>/);
    assert.doesNotMatch(password.text, /correct-horse/);

    // One without an account name says so; one that is not theirs names what is, and never the other person's.
    const bare = await dispatchTool("browser_fill_secret", { ref: "e1", secret: "bare_login", part: "username" }, context);
    assert.match(bare.text, /refused — bare_login was saved without an account name/);
    for (const part of ["username", "password"]) {
      const theirs = await dispatchTool("browser_fill_secret", { ref: "e1", secret: "bo_login", part }, context);
      assert.match(theirs.text, /refused — bo_login is not a secret granted to you .*shop_login \(shop\.test\); bare_login \(shop\.test\)/);
      assert.doesNotMatch(theirs.text, /bo@example|ada@example|saved without/);
    }
    // A name the box's bundle grants, with nothing saved under it: that grant is of the one name, and opens no other login to the list.
    const bundled = { ...context, bundles: { grantsSecret: (_box: unknown, id: string) => id === "gone_login" } } as unknown as typeof context;
    const gone = await dispatchTool("browser_fill_secret", { ref: "e1", secret: "gone_login" }, bundled);
    assert.match(gone.text, /Site logins you may fill: shop_login \(shop\.test\); bare_login \(shop\.test\)\. Otherwise/);
    assert.equal(requests.length, 2, "nothing refused reaches the box");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── connected services: the host holds the bearer (INV-422) ────────────────────────
test("connector_request sends the bearer the gate minted, scrubs it from the reply, and refuses the ungranted", async () => {
  const seen: { url: string; auth: string; method: string; body?: string }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = init?.headers as Record<string, string>;
    seen.push({ url: String(url), auth: headers.Authorization ?? "", method: init?.method ?? "GET", ...(typeof init?.body === "string" ? { body: init.body } : {}) });
    return new Response(JSON.stringify({ echo: headers.Authorization, ok: true }), { status: url.toString().endsWith("/missing") ? 404 : 200 });
  }) as typeof fetch;
  try {
    const asked: string[] = [];
    const oauth = { bearerFor: async (id: string, caller: { agentId: string }) => { asked.push(`${caller.agentId}:${id}`); return id === "oauth:github" ? "gh-token-1" : undefined; } };
    const context = { ...boxContext({}), oauth } as unknown as Parameters<typeof dispatchTool>[2];

    const { PolicyGate } = await import("./policy.ts");
    const { TaskStore } = await import("./tasks.ts");
    const tasks = new TaskStore(null);
    const task = tasks.create({ title: "Analyze", requester: "p", assigneeId: "a1" })!;
    const policy = new PolicyGate({ path: join(tempDir("connector-policy-"), "policy.jsonl") });
    const scoped = { ...context, tasks, policy, taskBinding: { taskId: task.id, role: "executor" as const } };
    const read = await dispatchTool("connector_request", { connector: "github", path: "/user/repos?per_page=5" }, scoped);
    assert.equal(policy.pending().length, 0, "a connected read is autonomous");
    assert.equal(seen[0]?.url, "https://api.github.com/user/repos?per_page=5");
    assert.equal(seen[0]?.auth, "Bearer gh-token-1", "the service gets the bearer");
    assert.match(read.text, /^Outcome: ok\. GET \/user\/repos\?per_page=5 → 200/);
    assert.doesNotMatch(read.text, /gh-token/, "an echoing endpoint still shows the model nothing");
    assert.match(read.text, /<redacted>/);
    assert.deepEqual(asked, ["a1:oauth:github"]);

    const payload = { connector: "github", method: "post", path: "/repos/o/r/issues", body: { title: "hi" } };
    const hold = await dispatchTool("connector_request", payload, scoped);
    assert.ok(hold.approval);
    assert.equal(seen.length, 1, "no request before consent");
    assert.equal(asked.length, 1, "no credentials before consent");
    policy.grant(hold.approval.id);
    const write = await dispatchTool("connector_request", payload, scoped);
    assert.equal(seen[1]?.method, "POST");
    assert.equal(seen[1]?.body, '{"title":"hi"}');
    assert.equal(write.isError, undefined);

    const missing = await dispatchTool("connector_request", { connector: "github", path: "/missing" }, context);
    assert.match(missing.text, /^Outcome: failed — HTTP 404/);
    assert.equal(missing.isError, true);

    const denied = await dispatchTool("connector_request", { connector: "feishu", path: "/im/v1/messages" }, context);
    assert.match(denied.text, /^Outcome: refused — Feishu \(Lark\) is not connected for you/);
    assert.equal(seen.length, 3, "nothing is sent without a bearer");
    const unknown = await dispatchTool("connector_request", { connector: "hubspot", path: "/x" }, context);
    assert.match(unknown.text, /^Outcome: refused — hubspot is not a connected service here/);
    const bad = await dispatchTool("connector_request", { connector: "github", path: "//evil.test/x" }, context);
    assert.match(bad.text, /^Outcome: failed — path must start with a single \//);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("connector_request is offered only when a connection is granted, and names the connectors", () => {
  const without = buildTools(true, true, undefined, false, true, false, false, false, []);
  assert.ok(!without.some(t => t.name === "connector_request"));
  const withTwo = buildTools(true, true, undefined, false, true, false, false, false, ["github", "feishu"]);
  const tool = withTwo.find(t => t.name === "connector_request");
  assert.ok(tool !== undefined && /github, feishu/.test(tool.description ?? ""));
});

// ── tabs and drift reach the model (INV-408) ────────────────────────────────────────
test("browser_pages lists tabs with the current one marked, and browser_open can name a tab", async () => {
  const requests: BrowserRequest[] = [];
  const context = boxContext({
    browser: async (request: BrowserRequest) => {
      requests.push(request);
      return {
        url: "https://a.test/",
        title: "A",
        snapshot: "-",
        pages: [
          { label: "p1", url: "https://a.test/", title: "A", current: true },
          { label: "p2", url: "https://b.test/", title: "B", current: false },
        ],
      };
    },
  });
  const listed = await dispatchTool("browser_pages", { action: "list" }, context);
  assert.equal(requests[0]?.op, "pages");
  assert.match(listed.text, /Tabs on your desktop:\n▶ p1  A — https:\/\/a\.test\/\n  p2  B — https:\/\/b\.test\//);

  await dispatchTool("browser_pages", { action: "switch", page: "p2" }, context);
  assert.equal(requests[1]?.op, "switch");
  assert.equal(requests[1]?.page, "p2");

  await dispatchTool("browser_open", { url: "https://c.test/", page: "new" }, context);
  assert.equal(requests[2]?.op, "open");
  assert.equal(requests[2]?.page, "new");
});

test("a read carries the drift banner in the line it leads with, before the text", async () => {
  const context = boxContext({
    browser: async () => ({ url: "https://a.test/login", title: "", snapshot: "", text: "Sign in", note: "The page moved since you last looked: you were on https://a.test/app and it is now https://a.test/login." }),
  });
  const read = await dispatchTool("browser_read", {}, context);
  // The banner is now the note of the read line rather than a paragraph above it, so a
  // transcript keeping only the head of the result keeps the warning too (INV-632).
  assert.match(
    read.text,
    /^\[read: full — 7 chars, 0 prose blocks, 0 links; The page moved since you last looked[^\]]*\]\n\nhttps:\/\/a\.test\/login\n\nSign in$/
  );
});

// ── site learnings: kept by a tool, shown on open (INV-409) ─────────────────────────
import { mkdtempSync as mkLearn, rmSync as rmLearn } from "node:fs";
import { tmpdir as tmpLearn } from "node:os";
import { join as joinLearn } from "node:path";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("a learning is kept under its host and shown the next time the site is opened", async () => {
  const dir = mkLearn(joinLearn(tmpLearn(), "agentbox-tool-learnings-"));
  try {
    const base = boxContext({
      browser: async () => ({ url: "https://www.shop.test/cart", title: "Cart", snapshot: "- button \"Pay\" [ref=e1] disabled" }),
    });
    const context = { ...base, learningsDir: dir } as unknown as Parameters<typeof dispatchTool>[2];

    const first = await dispatchTool("browser_open", { url: "https://shop.test/cart" }, context);
    assert.doesNotMatch(first.text, /learned on shop\.test/);

    const kept = await dispatchTool("NoteSiteLearning", { url: "https://shop.test/anything", text: "The Pay button stays disabled until the address is verified.", worked: false }, context);
    assert.match(kept.text, /^Outcome: ok\. Kept for shop\.test, for agents in this box: - \d{4}-\d{2}-\d{2} ❌ The Pay button/);

    const again = await dispatchTool("browser_open", { url: "https://shop.test/cart" }, context);
    assert.match(again.text, /learned on shop\.test before \(1 note\(s\), 1 about what did not work\)/);
    assert.ok(again.text.indexOf("learned on shop.test") < again.text.indexOf('- button "Pay"'), "notes come before the outline");
    // INV-1728: the note is the box's. An agent in another box opening the same site does not see it.
    const elsewhere = { ...context, registry: { ...context.registry, boxOf: () => ({ id: "box-2" }), boxById: (id: string) => ({ id, members: "everyone" }) } } as unknown as typeof context;
    assert.doesNotMatch((await dispatchTool("browser_open", { url: "https://shop.test/cart" }, elsewhere)).text, /learned on shop\.test/);

    const refused = await dispatchTool("NoteSiteLearning", { url: "shop.test", text: "use ghp_abcdefghijklmnopqrstuvwxyz0123456789", worked: true }, context);
    assert.match(refused.text, /^Outcome: failed — That looks like it holds a credential/);
    const nohost = await dispatchTool("NoteSiteLearning", { url: "", text: "x", worked: true }, context);
    assert.match(nohost.text, /say which site/);
  } finally {
    rmLearn(dir, { recursive: true, force: true });
  }
});

// ── Checkpoint writes durable state and says so (INV-410) ──────────────────────────────
test("Checkpoint keeps a named result in durable state, replacing by name, and refuses an empty one", async () => {
  const written: unknown[] = [];
  let state: { checkpoints?: { name: string; value: string; at: string; partial: boolean }[] } = {};
  const context = {
    agent: { id: "a1", profile: { name: "Ada" } },
    registry: {
      readDurableState: () => state,
      writeCheckpoints: (_id: string, checkpoints: never) => {
        written.push(checkpoints);
        state = { checkpoints: checkpoints as never };
      },
      tryGet: () => undefined,
      list: () => [],
    },
    bus: {},
    box: undefined,
    conversation: "main",
  } as unknown as Parameters<typeof dispatchTool>[2];
  const first = await dispatchTool("Checkpoint", { name: "prices so far", value: "3 rows" }, context);
  assert.match(first.text, /^Checkpointed "prices so far" \(partial\)/);
  const second = await dispatchTool("Checkpoint", { name: "prices so far", value: "7 rows", partial: false }, context);
  assert.match(second.text, /\(final\).*1 checkpoint\(s\) held/);
  assert.deepEqual(state.checkpoints?.map(c => [c.name, c.value, c.partial]), [["prices so far", "7 rows", false]]);
  const refused = await dispatchTool("Checkpoint", { name: "x", value: " " }, context);
  assert.equal(refused.isError, true);
  assert.equal(written.length, 2);
});

test("an assignee reads current task details through Tasks without searching host files", async () => {
  const { TaskStore } = await import("./tasks.ts");
  const tasks = new TaskStore(null);
  const task = tasks.create({ title: "Inspect the retained browser", description: "Use connection incarnation one.", requester: "web", assigneeId: "ops" })!;
  const context = {
    agent: { id: "ops", profile: { name: "Ops" } },
    registry: { box: { id: "home" }, boxOf: () => ({ id: "home" }), teammatesOf: () => [{ id: "ada" }, { id: "other" }], tryGet: () => undefined },
    tasks,
  } as unknown as Parameters<typeof dispatchTool>[2];
  const listed = await dispatchTool("Tasks", { action: "list" }, context);
  assert.ok(!listed.text.includes("connection incarnation one"), "board summaries do not broadcast task details");
  const read = await dispatchTool("Tasks", { action: "read", id: task.id }, context);
  assert.ok(!read.isError, read.text);
  assert.match(read.text, /Use connection incarnation one\./);
  tasks.update(task.id, { description: "Use connection incarnation two." }, "web");
  const refreshed = await dispatchTool("Tasks", { action: "read", id: task.id }, context);
  assert.match(refreshed.text, /Use connection incarnation two\./);
  assert.ok(!refreshed.text.includes("incarnation one"), "renewal is read from the current board snapshot");
  const theirs = tasks.create({ title: "Somebody else's", description: "Use connection incarnation three.", requester: "web", assigneeId: "other" })!;
  const other = await dispatchTool("Tasks", { action: "read", id: theirs.id }, context);
  assert.ok(other.isError, "details are for the card's holder, and a card stays its holder's");
  assert.match(tasks.update(task.id, { assigneeId: "other" }, "web")!.coerced!, /stays theirs/);
  assert.ok(!other.text.includes("incarnation three"));
  const steal = await dispatchTool("Tasks", { action: "take", id: theirs.id }, context);
  assert.ok(steal.isError, "nor are they had by taking the card: a refused take says so");
  assert.match(steal.text, /stays theirs/);
  assert.equal(tasks.get(theirs.id)!.assigneeId, "other");
  const reassign = await dispatchTool("Tasks", { action: "update", id: theirs.id, assignee: "ops" }, {
    ...context, registry: { box: { id: "home" }, boxOf: () => ({ id: "home" }), teammatesOf: () => [{ id: "ada" }, { id: "other" }], tryGet: () => undefined, list: () => [{ id: "ops", profile: { name: "Ops" } }] },
  } as unknown as Parameters<typeof dispatchTool>[2]);
  assert.ok(reassign.isError, "update cannot bypass the take restriction");
  assert.equal(tasks.get(theirs.id)?.assigneeId, "other");
  const afterSteal = await dispatchTool("Tasks", { action: "read", id: theirs.id }, context);
  assert.ok(afterSteal.isError);
  const missing = await dispatchTool("Tasks", { action: "read", id: "missing" }, context);
  assert.ok(missing.isError);
  // A card nobody holds is taken, and the tool says so only then. A reviewer is not changed by update, and says so.
  const free = tasks.create({ title: "Anyone's", requester: "web" })!;
  const took = await dispatchTool("Tasks", { action: "take", id: free.id }, {
    ...context, registry: { box: { id: "home" }, boxOf: () => ({ id: "home" }), teammatesOf: () => [{ id: "ada" }, { id: "other" }], tryGet: () => undefined, list: () => [] },
  } as unknown as Parameters<typeof dispatchTool>[2]);
  assert.ok(!took.isError && /^You are on it/.test(took.text), took.text);
  assert.equal(tasks.get(free.id)!.assigneeId, tasks.get(task.id)!.assigneeId);
  for (const extra of [{ note: "Over to review." }, { brief: "{}" }]) {
    const named = await dispatchTool("Tasks", { action: "update", id: free.id, reviewer: "other", ...extra }, context);
    assert.ok(named.isError && /reviewer is named when a task is created/.test(named.text), named.text);
    const kept = tasks.get(free.id)!;
    assert.deepEqual([kept.reviewerId, kept.history.some(line => line.note === "Over to review.")], [undefined, false], "the whole update is refused");
  }
});

test("Tasks refuses a probe mark on a goal (INV-2827)", async () => {
  const { TaskStore } = await import("./tasks.ts");
  const tasks = new TaskStore(null);
  const context = {
    agent: { id: "ada", profile: { name: "Ada" } },
    registry: { box: { id: "home" }, boxOf: () => ({ id: "home" }), teammatesOf: () => [{ id: "ada" }, { id: "other" }], tryGet: () => undefined, list: () => [] },
    tasks,
    bus: {},
  } as unknown as Parameters<typeof dispatchTool>[2];
  const refused = await dispatchTool("Tasks", { action: "create", title: "Run", goal_area: "fitness", temporary: true }, context);
  assert.ok(refused.isError, refused.text);
  assert.match(refused.text, /not a probe/);
  assert.equal(tasks.list().length, 0);
});

test("Tasks prefers a same-name teammate over the caller and preserves explicit self IDs", async () => {
  const { TaskStore } = await import("./tasks.ts");
  const root = tempDir("agentbox-task-assignee-");
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const agent = registry.create({ name: "Ada" }), teammate = registry.create({ name: "Ada" });
    const tasks = new TaskStore(null), recipients: string[] = [];
    const context = {
      agent, registry, tasks, bus: { send: ({ toId }: { toId: string }) => { recipients.push(toId); return "Sent"; } },
    } as unknown as Parameters<typeof dispatchTool>[2];
    const named = await dispatchTool("Tasks", { action: "create", title: "For my teammate", assignee: "Ada" }, context);
    assert.ok(!named.isError, named.text);
    assert.equal(tasks.list().find(task => task.title === "For my teammate")?.assigneeId, teammate.id);
    assert.deepEqual(recipients, [teammate.id]);
    const self = await dispatchTool("Tasks", { action: "create", title: "For me", assignee: agent.id }, context);
    assert.ok(!self.isError, self.text);
    assert.equal(tasks.list().find(task => task.title === "For me")?.assigneeId, agent.id);
    assert.deepEqual(recipients, [teammate.id]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── the control outline the model reads (INV-412) ────────────────────────────────────
test("elementsOutline is one line per control in the browser outline's shape, and says plainly when there is no tree", () => {
  const outline = elementsOutline({
    elements_window: { title: "Documents - Thunar", app: "thunar", truncated: true },
    elements: [
      { ref: "a1", role: "menu", name: "File", x: 5, y: 20, width: 20, height: 10, states: [] },
      { ref: "a2", role: "push button", name: "", x: 50, y: 40, width: 30, height: 15, states: ["disabled"] },
    ],
  });
  assert.equal(outline, 'Controls of "Documents - Thunar" (thunar):\n- menu "File" [ref=a1] at (15,25)\n- push button [ref=a2] [disabled] at (65,48)\n… (more controls than shown; act on what is here or scroll)');
  assert.match(elementsOutline({ elements_note: "the active app has none" }), /^No control outline: the active app has none\. Work from the screenshot\./);
  assert.match(elementsOutline({ elements: [], elements_window: { title: "x", app: "", truncated: false } }), /no operable controls are showing/);
  // A read that ran out of budget names what it left, each as a ref to drill into (INV-1481).
  const partial = elementsOutline({
    elements_window: { title: "Inbox", app: "chrome", truncated: true, cut: [{ ref: "obs:c0-1", role: "table", name: "Messages", children_count: 240 }, { ref: "obs:c0-2", role: "panel", name: "", children_count: 3 }] },
    elements: [{ ref: "obs:a1", role: "push button", name: "Compose", x: 5, y: 20, width: 20, height: 10, states: [] }],
  });
  assert.match(partial, /\n… table "Messages" \[ref=obs:c0-1\] holds 240 more not read — list_elements with ref=obs:c0-1 reads it/);
  assert.match(partial, /\n… panel \[ref=obs:c0-2\] holds 3 more not read/);
  assert.doesNotMatch(partial, /act on what is here or scroll/, "the generic line gives way to the named containers");
});

test("WebFetch keeps the whole page on the host and ends its result with a pointer the transcript cut carries", async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { readFrontmatter } = await import("./fetched.ts");
  const home = tempDir("agentbox-webfetch-");
  try {
    const long = "word ".repeat(12_000);
    const context = {
      agent: { id: "a1", profile: { name: "Nova" } },
      conversation: "feishu-personal-oc_x",
      registry: {} as never,
      bus: {} as never,
      box: undefined,
      fetchedHome: home,
      webFetch: async (url: string) => ({
        url: `${url}#answered`,
        title: "A long page",
        text: `${long.slice(0, 40_000)}\n\n[... rest of page not shown]`,
        truncated: true,
        fullText: long,
        contentType: "text/html",
        bytes: 65_000,
        meta: { author: "Ada", published: "2026-09-18", siteName: "Example" },
      }),
    } as unknown as Parameters<typeof dispatchTool>[2];
    const result = await dispatchTool("WebFetch", { url: "https://example.com/long" }, context);
    assert.ok(!result.isError, result.text);
    assert.match(result.text, /^\[read: clipped — /, "the shape of the read is the first line");
    assert.match(result.text, /\n\n# A long page\nSource: https:\/\/example\.com\/long#answered\n/);
    const pointer = /\[full page kept: (\S+) — /.exec(result.text);
    assert.ok(pointer !== null, "the result ends with a self-describing pointer");
    assert.match(result.text, /sha256 [0-9a-f]{64}, kept \d{4}-\d{2}-\d{2}T[^\]]*\]$/);
    const kept = readFileSync(pointer![1]!, "utf8");
    const head = readFrontmatter(kept);
    assert.equal(head.url, "https://example.com/long");
    assert.equal(head.final_url, "https://example.com/long#answered");
    assert.equal(head.author, "Ada");
    assert.equal(head.clipped, "true");
    assert.equal(head.agent, "Nova");
    assert.equal(head.conversation, "feishu-personal-oc_x");
    // The file holds every word; the model saw the slice.
    assert.equal(head.text_chars, String(long.length));
    assert.ok(kept.endsWith(`${long}\n`));
    assert.ok(pointer![1]!.startsWith(join(home, "fetched")));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("desktop demand: file and shell calls stay lazy; explicit GUI startup precedes dispatch and fails closed", async () => {
  const calls: string[] = [];
  let failStart = false;
  const context = {
    agent: { id: "a1", profile: { name: "Ada" } },
    registry: {} as never, bus: {} as never,
    displayIndex: 7, boxOwner: "owner",
    ensureDesktop: async () => { calls.push("start"); if (failStart) throw new Error("desktop offline"); },
    box: {
      exec: async () => { calls.push("exec"); return { stdout: "ok", stderr: "", exit_code: 0 }; },
      computer: async () => { calls.push("computer"); return { outcome: "ok", results: [] }; },
    },
  } as unknown as Parameters<typeof dispatchTool>[2];
  await dispatchTool("bash", { command: "echo ok" }, context);
  assert.deepEqual(calls, ["exec"]);
  calls.length = 0;
  await dispatchTool("bash", { command: "my-gui", desktop: true }, context);
  assert.deepEqual(calls, ["start", "exec"]);
  calls.length = 0;
  failStart = true;
  const refused = await dispatchTool("computer", { actions: [{ action: "screenshot" }] }, context);
  assert.equal(refused.isError, true);
  assert.match(refused.text, /desktop offline/);
  assert.deepEqual(calls, ["start"], "no input sent to an unready desktop");
});

test("bash offers desktop startup only to desktop-capable conversations", () => {
  for (const canUseDesktop of [false, true]) {
    const bash = buildTools(true, true, undefined, false, canUseDesktop).find(tool => tool.name === "bash")!;
    const properties = bash.input_schema.properties as Record<string, unknown>;
    assert.equal("desktop" in properties, canUseDesktop);
    assert.ok("command" in properties);
  }
});

test("browser_act with commit: a pressed mark is refused until browser_verify_write says not_done (INV-1379)", async () => {
  let clicks = 0;
  const context = boxContext({
    browser: async () => {
      clicks += 1;
      return { url: "https://shop.test/checkout", title: "Checkout", snapshot: "- button \"Pay\"", outcome: "ok" as const, progress: { executed_count: 1, dispatch: "sent" as const }, verification: { status: "satisfied" as const, source: "dom" as const, detail: "receipt shown" } };
    },
  });
  (context as { conversation?: string }).conversation = "write-path-1";
  const pay = { action: "click", ref: "e1", snapshot: "s1", commit: "pay", writePath: ["pay"] };
  const first = await dispatchTool("browser_act", pay, context);
  assert.match(first.text, /Write path complete: pay ✓/);
  const again = await dispatchTool("browser_act", { ...pay, writePath: undefined }, context);
  assert.equal(again.isError, true);
  assert.match(again.text, /^Outcome: refused — "pay" was already pressed/);
  assert.equal(clicks, 1, "the second press never reached the box");
  const verified = await dispatchTool("browser_verify_write", { mark: "pay", verdict: "not_done", evidence: "card form still empty" }, context);
  assert.match(verified.text, /Recorded "pay" as not_done/);
  await dispatchTool("browser_act", { ...pay, writePath: undefined }, context);
  assert.equal(clicks, 2);
});

test("a commit click whose result is unknown counts as pressed: the repeat is refused (INV-1379)", async () => {
  const context = boxContext({ browser: async () => ({ url: "https://shop.test/", title: "Shop", snapshot: "-" }) });
  (context as { conversation?: string }).conversation = "write-path-2";
  const send = { action: "click", ref: "e2", snapshot: "s2", commit: "send", writePath: ["send"] };
  const first = await dispatchTool("browser_act", send, context);
  assert.match(first.text, /^Outcome: unknown/);
  assert.match(first.text, /Write path: send \?/);
  const again = await dispatchTool("browser_act", { ...send, writePath: undefined }, context);
  assert.match(again.text, /^Outcome: refused — "send" was already pressed \(its result was not confirmed\)/);
});

test("RunOperation replays a published operation on the agent's desktop and returns typed output (INV-1378)", async () => {
  const operation = { name: "Signups", input: { week: { type: "string" } }, output: { signups: { type: "number" } }, steps: [{ open: "https://a.example.com/{week}" }, { read: { as: "signups", pattern: "Signups ([\\d,]+)" } }] };
  const seen: { op: string; display?: number }[] = [];
  const context = boxContext({
    readFile: async (path: string) => {
      assert.equal(path, "/home/box/work/skills/taught-x/operation.json");
      return { content: JSON.stringify(operation) };
    },
    browser: async (request: { op: string; display?: number }) => {
      seen.push(request);
      return { url: "https://a.example.com/w43", text: "Signups 1,204", outcome: "ok" };
    },
  });
  const ok = await dispatchTool("RunOperation", { skill: "taught-x", input: { week: "w43" } }, context);
  assert.match(ok.text, /^Outcome: ok\. "Signups" returned:\n\{\n {2}"signups": 1204\n\}/);
  assert.ok(seen.every(request => request.display === 3), "on the agent's own desktop");
  const bad = await dispatchTool("RunOperation", { skill: "taught-x", input: {} }, context);
  assert.match(bad.text, /^Outcome: failed — "Signups" invalid_input: input week is missing\. .*re-teaching/);
  assert.equal((await dispatchTool("RunOperation", { skill: "../etc", input: {} }, context)).isError, true);
});

test("the tool list names the box's own work directory on a host box, and is the image's list untouched elsewhere (INV-1737)", () => {
  const tools = buildTools(true);
  const image = JSON.stringify(tools);
  assert.ok(image.includes("detail in a file under /home/box/work and point at it"), "SetPlan, as written for the image");
  assert.equal(toolsInBox(tools, { kind: "docker" }), tools);
  assert.equal(toolsInBox(tools, { kind: "attached" }), tools);
  assert.ok(JSON.stringify(toolsInBox(tools, { kind: "attached", workDir: "/workspace" })).includes("The file's absolute path, under /workspace/."), "attached box custom workDir (INV-2723)");
  const work = "/Users/ada/lumenbox";
  const host = JSON.stringify(toolsInBox(tools, { kind: "host", workDir: work }));
  assert.doesNotMatch(host, /\/home\/box\/work/);
  assert.ok(host.includes(`detail in a file under ${work} and point at it`) && host.includes(`FilePreview(path: under ${work}`), "SetPlan and ShowUI");
  assert.ok(host.includes(`The file's absolute path, under ${work}/.`), "DeliverFile");
  assert.equal(JSON.stringify(tools), image, "the list itself is not changed");
});

test("a failed desktop preflight reports an unavailable capability without dispatching the browser action", async () => {
  let dispatched=false;
  const result=await dispatchTool("browser_snapshot",{}, {agent:{id:"a",profile:{name:"Mia"}},registry:{list:()=>[]},ensureDesktop:async()=>{throw new Error("Desktop disconnected");},box:{browser:async()=>{dispatched=true;}}} as never);
  assert.equal(result.unavailable,"browser_snapshot");assert.equal(result.isError,true);assert.equal(dispatched,false);
});

test("desktop confirmation binds the operation and its inputs in one policy call before any write", async () => {
  const previous = process.env.AGENTBOX_JEV_COMPUTER_GUARD;
  process.env.AGENTBOX_JEV_COMPUTER_GUARD = "on";
  try {
    let key = "Return", writes = 0;
    const operation = () => ({
      name:"Report", input:{}, output:{status:{type:"string"}},
      steps:[{desktop:{key}},{read:{as:"status",pattern:"(sent)"}}],
    });
    const context = boxContext({
      readFile: async () => ({ content: JSON.stringify(operation()) }),
      computer: async () => { writes++; },
    });
    const requests: string[] = [];
    context.policy = {check: (req: { irreversible:string }) => {
      requests.push(req.irreversible);
      return { allow:false, reason:"pending" };
    }} as never;
    const run = () => dispatchTool("RunOperation", { skill:"report",input:{} },context);
    await run();
    key = "Escape";
    await run();
    await dispatchTool("computer", {actions:[{action:"type",text:"x"},{action:"key",key:"Return"}]},context);
    assert.equal(writes,0);
    assert.equal(requests.length,3);
    assert.match(requests[0]!,/Return/);
    assert.match(requests[1]!,/Escape/);
    assert.match(requests[2]!,/type.*key/);
  } finally {
    if (previous === undefined) delete process.env.AGENTBOX_JEV_COMPUTER_GUARD;
    else process.env.AGENTBOX_JEV_COMPUTER_GUARD = previous;
  }
});

test("foreground shell converts explicit seconds once and never starts a conflicting command", async () => {
  const seen: (number | undefined)[] = [];
  const context = {
    agent: {id:"a1", profile:{name:"Ada"}}, registry:{}, bus:{},
    box: {exec: async (_command: string, options: {timeoutMs?:number}) => {
      seen.push(options.timeoutMs);
      return {stdout:"",stderr:"",exit_code:137,timed_out:true,
        timeout_ms: options.timeoutMs && Math.min(options.timeoutMs,600000)};
    }},
  } as unknown as Parameters<typeof dispatchTool>[2];
  const run = (args: object) => dispatchTool("bash", {command:"echo ok", ...args}, context);
  for (const args of [{timeoutSeconds:1,timeout_ms:1},{timeout_seconds:2,timeoutSeconds:1},
    {timeout_ms:1.5},{timeoutSeconds:0.0001},{timeout_seconds:"1"},{timeoutSeconds:0},{timeout_ms:-1},
    {timeoutSeconds:Infinity},{timeout_ms:2**31},{timeout_seconds:1e20}]) {
    const result = await run(args);
    assert.ok(result.isError);
    assert.match(result.text,/not started.*timeout_ms/);
  }
  assert.equal(seen.length,0);
  assert.match((await run({timeoutSeconds:1.001})).text,/after 1001ms/);
  await run({timeout_seconds:2,timeout_ms:2000,timeoutSeconds:2});
  await run({timeout_ms:10});
  assert.match((await run({timeout_seconds:900})).text,/600000ms.*900000ms/);
  assert.match((await run({})).text,/did not report/);
  assert.deepEqual(seen,[1001,2000,10,900000,undefined]);
});

test("a corrected timeout reaches the real shell with the same units through a wrapper", async () => {
  const {runShell} = await import("../boxd/shell-service.ts");
  const context = {
    agent: {id:"a1",profile:{name:"Ada"}}, registry:{}, bus:{},
    box:{exec:(command:string, options:{timeoutMs?:number}) => runShell({command,timeout_ms:options.timeoutMs})},
  } as unknown as Parameters<typeof dispatchTool>[2];
  for (const command of ["sleep 2","sh -c 'sleep 2'"]) {
    const result = await dispatchTool("bash",{command,timeout_seconds:0.1},context);
    assert.equal(result.processStatus,"timeout");
    assert.match(result.text,/after 100ms/);
  }
});
