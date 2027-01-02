/**
 * Rules about where things may live, checked against the sources rather than remembered.
 *
 * Each rule below was once a comment somebody was expected to have read. A guard that
 * scans the tree turns "we agreed" into "the build says" (TurnkeyAI's architecture-guard
 * test is the pattern; the rules are ours).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");

function sources(): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name === "catalog-data" || name === "node_modules") continue;
        walk(full);
      } else if (name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".sweep.ts")) {
        out.push({ path: relative(ROOT, full), text: readFileSync(full, "utf8") });
      }
    }
  };
  walk(ROOT);
  return out;
}

test("ledgers append through jsonl.ts, which syncs; raw appends stay where they were", () => {
  // These two predate the rule and keep their own reasons (vault audit with mode 0600,
  // the activity feed as a best-effort log). Anything new appends through appendLine.
  const allowed = new Set(["host/jsonl.ts", "host/vault.ts", "web/activity.ts"]);
  const offenders = sources()
    .filter(file => /\bappendFileSync\(/.test(file.text) && !allowed.has(file.path))
    .map(file => file.path);
  assert.deepEqual(offenders, [], "a new raw appendFileSync: use appendLine from jsonl.ts");
});

test("a reader that cuts what it read says so through read-outcome.ts, not in its own prose", () => {
  // Six readers used to each describe a cut in their own words, at the end of the result —
  // where the transcript's 2,000-character cut throws it away first (docs/69). The wording
  // now lives in one place and goes first. A seventh phrasing is a regression, so the
  // build refuses it.
  const phrases = /rest of (?:the )?(?:page|post|document) not shown|showing part of|已截断|the \d+ most recent are above/;
  const offenders = sources()
    .filter(file => file.path.startsWith("host/") || file.path.startsWith("channels/"))
    .filter(file => phrases.test(file.text))
    .filter(file => !/read-outcome|withReadOutcome|readOutcome/.test(file.text))
    .map(file => file.path);
  assert.deepEqual(
    offenders,
    [],
    "a truncation notice written by hand: build it with readOutcome() from read-outcome.ts and put it first"
  );
});

test("the policy gate is asked from the few places that act, and answered from one, and nowhere else", () => {
  // The orchestrator also makes the tool-free teaching proposal call: it must ask
  // the same stop/budget gate even though no ordinary tool-enabled turn is started.
  // delegated-consent.ts is the one place a delegated engine's permission question (the MCP
  // face's `permission` tool, an ACP session's `session/request_permission`) asks the gate.
  // web/mcp-tools.ts holds the side door's run_on_box check, moved out of server.ts unchanged (INV-1358).
  // host/operation-tool.ts asks once for a write operation's whole commit path (INV-1378).
  // host/computer-vision.ts asks for a desktop click the screen reading took for send/pay/delete (INV-1420).
  // host/org-correction-tool.ts asks before an agent retracts or supersedes the organisation's knowledge (INV-1730).
  // host/routine-check.ts asks before the host runs a routine's own check in its box, as that agent's `bash` (INV-2653):
  // a script the host starts with no turn around it must pass the gate the agent's own shell would.
  // Goal continuation admission moved from the orchestrator to its loop (INV-2857); it still checks the person's Stop.
  // host/routine-outbound.ts asks the policy gate before executing SendRoutineMessage (INV-2960).
  // The tool-free delegation and artifact reader checks the model-call budget before each request.
  const allowed = new Set(["host/work-brief.ts", "host/goal-loop.ts", "host/routine-check.ts", "host/routine-outbound.ts", "cli.ts", "host/delegated-consent.ts", "host/mcp-face.ts", "host/tools.ts", "host/turn.ts", "host/orchestrator.ts", "web/server.ts", "web/mcp-tools.ts", "host/operation-tool.ts", "host/computer-vision.ts", "host/org-correction-tool.ts"]);
  const offenders = sources()
    .filter(file => /\.check\(\{\s*kind:/.test(file.text) && !allowed.has(file.path))
    .map(file => file.path);
  assert.deepEqual(offenders, [], "a new caller of policy.check: add it here on purpose, with the reason");
  // And within the web server, an approval is settled in approval-answer.ts only: the page, /api/v1 and a chat answer
  // through answerApproval, which names the person and tells the agent. A chat that granted on its own recorded
  // "channel" and left the agent waiting (INV-2342). An Outbox draft's consent is settled with the draft (outbox-answer.ts).
  const settles = new Set(["web/approval-answer.ts", "web/outbox-answer.ts"]);
  const settlers = sources()
    .filter(file => file.path.startsWith("web/") && /\bpolicy\.(grant|deny)\(/.test(file.text) && !settles.has(file.path))
    .map(file => file.path);
  assert.deepEqual(settlers, [], "an approval settled outside approval-answer.ts: answer it through answerApproval");
});

test("an approval's ending is told from one place, and the page hears it from one place (INV-2849)", () => {
  // The gate hands every ending to `settlements.settle`, once; a second caller would be a second exit, with its own idea
  // of who needs telling. Expiry, a wait giving up and a cancelled work used to end approvals and tell nobody.
  const exits = sources().filter(file => /\bsettlements\.settle\(/.test(file.text)).map(file => file.path);
  assert.deepEqual(exits, ["host/policy.ts"], "an approval ends through PolicyGate (grant, deny, end), which settles it");
  // And `approval_settled` is built from the gate's settlement alone: a door that sent its own was the reason an ending
  // through any other door sent nothing.
  const senders = sources().filter(file => /type:\s*"approval_settled"/.test(file.text)).map(file => file.path);
  assert.deepEqual(senders, ["web/approval-broadcast.ts"], "approval_settled is sent by approval-broadcast.ts, from the gate's settlement");
  // The outcome is a value, never the old two words: a consumer typed "allowed" | "refused" has nowhere to put an expiry
  // but under "refused", which is how an hour of nobody looking was told as a person's no.
  const twoWords = sources().filter(file => /how:\s*"allowed"\s*\|\s*"refused"\s*[,;)]/.test(file.text)).map(file => file.path);
  assert.deepEqual(twoWords, [], "take an ApprovalEnding (host/approval-ending.ts) and decide each ending in a switch");
});

test("every Anthropic client says how many times the SDK may retry, so the host stays the only retry layer (INV-811)", () => {
  // The SDK's default is two hidden retries per call, multiplied by the host's own attempts. Each
  // constructor call must carry maxRetries; finding one without it means a client that retries
  // where nobody can see it.
  const offenders: string[] = [];
  for (const file of sources()) {
    for (const match of file.text.matchAll(/new Anthropic\(/g)) {
      const call = file.text.slice(match.index, match.index + 600);
      const end = call.indexOf("});");
      if (!(end >= 0 ? call.slice(0, end) : call).includes("maxRetries")) offenders.push(`${file.path}:${file.text.slice(0, match.index).split("\n").length}`);
    }
  }
  assert.deepEqual(offenders, [], "a new Anthropic client without an explicit maxRetries");
});

test("an engine skips permissions only where presets.ts decides so", () => {
  const offenders = sources()
    .filter(file => file.text.includes("--dangerously-skip-permissions") && file.path !== "host/presets.ts")
    .map(file => file.path);
  assert.deepEqual(offenders, []);
});

test("policy limits are never read at module load", () => {
  // The bug of 2026-09-07: a constant built from process.env at import time, before the
  // config's env block landed. Only defaultLimits() may read those variables.
  const offenders = sources()
    .filter(file => file.path !== "host/policy.ts" && /AGENTBOX_APPROVAL_(TOOLS|COMMANDS)/.test(file.text))
    .filter(file => !/absences\.ts|config\.ts/.test(file.path))
    .map(file => file.path);
  assert.deepEqual(offenders, []);
});

test("an agent is created into a named box, or beside its creator — never by default", () => {
  // The bug of 2026-09-08: an agent on the attached VM created teammates that landed in
  // the Docker box because the call named no box. The registry resolves `beside` to the
  // creator's box; a call that passes neither is an install-time site and is listed here.
  const allowed = new Set([
    "cli.ts:STARTER_TEAM", "cli.ts:golden", "host/starter-team.ts:STARTER_TEAM",
  ]);
  const offenders: string[] = [];
  for (const file of sources()) {
    if (file.path === "agents/registry.ts") continue;
    let from = 0;
    for (;;) {
      const at = file.text.indexOf("registry.create(", from);
      if (at < 0) break;
      // The whole argument list, parentheses balanced, so a call spanning lines and nested
      // calls is read to its real end rather than to the first ')'.
      let depth = 0, end = at + "registry.create".length;
      for (; end < file.text.length; end += 1) {
        const ch = file.text[end];
        if (ch === "(") depth += 1;
        else if (ch === ")") { depth -= 1; if (depth === 0) break; }
      }
      const args = file.text.slice(at, end + 1);
      from = end + 1;
      const before = file.text.slice(Math.max(0, at - 80), at);
      if (/boxId|beside/.test(args)) continue;
      if (/STARTER_TEAM/.test(before + args) && allowed.has(`${file.path}:STARTER_TEAM`)) continue;
      if (/"Gold"|"Silver"/.test(args) && allowed.has(`${file.path}:golden`)) continue;
      offenders.push(`${file.path}: ${args.replace(/\s+/g, " ").slice(0, 70)}`);
    }
  }
  assert.deepEqual(offenders, [], "a registry.create with no box: pass boxId, or beside: <creator id>");
});

test("only the two places that cut a tool result may know how long a stored one may be", () => {
  // The defect of 2026-09-22 (INV-633): the trim to DURABLE_RESULT_CHARS happens in one
  // place, `storableResult`, and that is now also the place that keeps what it trims
  // (results.ts). A third file importing the constant would either be trimming a result
  // without keeping it — the same silent loss again, one tool at a time — or building a
  // second, divergent idea of how much survives.
  //
  // By import rather than by mention: a comment explaining the limit is how the reasoning
  // travels, and forbidding the words would only teach people to paraphrase them.
  const allowed = new Set([
    "protocol/index.ts", // declares it
    "host/turn.ts", // storableResult: cuts, and keeps what it cut
    "boxd/shell-service.ts", // the box spills at the same threshold, before the host sees it
  ]);
  const offenders = sources()
    .filter(file => !allowed.has(file.path))
    .filter(file => /^\s*import[^;]*\bDURABLE_RESULT_CHARS\b/m.test(file.text))
    .map(file => file.path);
  assert.deepEqual(
    offenders,
    [],
    "cut a tool result in storableResult, which keeps the whole of it, or do not cut it"
  );
});

test("a ledger that compacts says what kind of thing it is, and a record archives", () => {
  // The defect of 2026-09 (INV-634): eight files compacted and none of them said which of
  // four things it was, so each `compact()` was written by copying whichever neighbour was
  // open. Two that described themselves in prose as records of what happened — every
  // arrival at a door and its fate, the life of every turn — were compacted as queues, and
  // lost everything settled. Both losses were silent and both were total.
  //
  // So the kind is declared where the file is written, and `record` binds compaction to
  // archive rather than drop.
  const ledgers = sources().filter(file => /\n\s*private compact\(/.test(file.text));
  assert.ok(ledgers.length >= 9, `expected to find the ledgers, found ${ledgers.length}`);
  // The client API's change ledger (INV-2213) is a feed: a phone past its window is told to reset, and owed nothing older.
  assert.match(ledgers.find(file => file.path === "web/client-api/change-ledger.ts")?.text ?? "", /export const LEDGER_KIND: LedgerKind = "feed"/, "changes.jsonl is declared, as a feed");

  const undeclared = ledgers
    .filter(file => !/export const LEDGER_KIND: LedgerKind = "(record|queue|state|feed)"/.test(file.text))
    .map(file => file.path);
  assert.deepEqual(
    undeclared,
    [],
    'a file with compact() must declare export const LEDGER_KIND: LedgerKind = "record" | "queue" | "state" | "feed" (jsonl.ts)'
  );

  // A record's compact() must hand its settled lines to the archive. Checked on the body
  // of the method rather than on the file, so calling archiveSettled somewhere else does
  // not satisfy it.
  const droppers: string[] = [];
  for (const file of ledgers) {
    if (!/LEDGER_KIND: LedgerKind = "record"/.test(file.text)) continue;
    const at = file.text.search(/\n\s*private compact\(/);
    let depth = 0;
    let end = file.text.indexOf("{", at);
    const start = end;
    for (; end < file.text.length; end += 1) {
      const ch = file.text[end];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (!file.text.slice(start, end).includes("archiveSettled(")) droppers.push(file.path);
  }
  assert.deepEqual(droppers, [], "a record's compact() must call archiveSettled — a record may move a line, never lose one");
});

test("a message's id is minted at the door, or inherited — never invented downstream", () => {
  // The defect INV-613 fixed, kept fixed. The channel manager mints the id the moment a
  // message is admitted and writes it to messages.jsonl; the bus takes that id and only
  // mints one when there was no door (the web, a routine, a teammate). A third minting
  // site means two ids for one message, which is how the chain from what a person said to
  // the turn it caused came apart the first time.
  //
  // Scoped to the two layers a message travels through. Elsewhere a uuid is a box id, a
  // job id, a session token — none of them a message.
  const allowed = new Set([
    "channels/manager.ts", // at admission, beside the messages.jsonl line
    "agents/bus.ts", // sendFromUser's fallback, for messages that came through no door
    "agents/registry.ts", // agent ids, which are not messages
  ]);
  const offenders = sources()
    .filter(file => file.path.startsWith("channels/") || file.path.startsWith("agents/"))
    .filter(file => !allowed.has(file.path))
    .filter(file => /\brandomUUID\b/.test(file.text))
    .map(file => file.path);
  assert.deepEqual(offenders, [], "carry the id the door minted; do not mint a second one for the same message");
});

test("who a request still waits for is derived from its delegation records, and written nowhere else (INV-3482)", () => {
  // `awaiting` was a list of names any method could push to or filter: a debt with no identity, cleared by whichever receipt
  // named the member. It is now what the records say (delegations.ts); a second writer would be a second account of the debt.
  const writes = /\.awaiting\s*(?:=(?!=)|\.(?:push|splice|pop|shift|unshift)\()|\.(?:delegations|holds)\s*(?:=(?!=)|\.(?:push|splice|pop|shift|unshift)\()/;
  const offenders = sources()
    .filter(file => file.path !== "agents/delegations.ts" && file.text.includes("work-attention.ts")) // whoever can hold a request's record
    .filter(file => writes.test(file.text))
    .map(file => file.path);
  assert.deepEqual(offenders, [], "settle or record a delegation through src/agents/delegations.ts; never edit the list");
});

test("what a tool does to the world is declared in side-effects.ts and nowhere else (INV-691)", () => {
  // The table this replaced sat in tools.ts, was read by nothing, and named a tool that did not
  // exist. A second declaration would drift from the first the same way.
  const tier = /\btier:\s*"(?:observe|self|reach|spend|credential)"/;
  const elsewhere = sources()
    .filter(file => file.path !== "host/side-effects.ts" && tier.test(file.text))
    .map(file => file.path);
  assert.deepEqual(elsewhere, [], "declare a tool's effect in src/host/side-effects.ts");
});

test("Claude Code's tool names map to ours in engine-tools.ts only (INV-691)", () => {
  // mcp-face.ts had its own four-line mapping; skills.ts grew a second. One table now.
  const table = /\bmultiedit\b["']?\s*:|\bMultiEdit\b["']?\s*:/;
  const elsewhere = sources()
    .filter(file => file.path !== "host/engine-tools.ts" && table.test(file.text))
    .map(file => file.path);
  assert.deepEqual(elsewhere, [], "map an engine tool name in src/host/engine-tools.ts");
});

test("a login's next is checked by safeNext in web/auth.ts and nowhere else (INV-724)", () => {
  // The box and the control-plane gateway each had their own check, and each missed a different
  // way a browser leaves the origin (`/\`, then tab). A third hand-rolled `startsWith("//")`
  // check would be the same bug again.
  const handRolled = /\.startsWith\(\s*["']\/\/["']\s*\)/;
  // The pattern has to catch what it is for, or the empty list below proves nothing.
  assert.ok(handRolled.test(`const next = raw.startsWith("/") && !raw.startsWith("//") ? raw : "/";`));
  // tools.ts checks a connector_request path, which is appended to a fixed API base after its
  // host — a leading "/" already ends the authority, so it is not a redirect and cannot leave it.
  const allowed = new Set(["web/auth.ts", "host/tools.ts"]);
  const elsewhere = sources()
    .filter(file => !allowed.has(file.path) && handRolled.test(file.text))
    .map(file => file.path);
  assert.deepEqual(elsewhere, [], "check a redirect target with safeNext from src/web/auth.ts");
});

test("a SKILL.md key is parsed in skills.ts and explained in docs/93, and the two lists are one (INV-1658)", async () => {
  // The contract used to live only in skills.ts comments, and docs/25, 29 and 44 each told a
  // part of it. One page owns it now; a key added to the parser and not to the page, or the
  // other way round, is the drift that made the page necessary.
  const { SKILL_FRONTMATTER_KEYS } = await import("./skills.ts");
  const page = readFileSync(join(ROOT, "..", "docs", "93-skills.md"), "utf8");
  const documented = [...page.matchAll(/^\| `([a-z_-]+)` \|/gm)].map(match => match[1]!);
  assert.ok(documented.length > 0, "docs/93 §2 has a table of keys, one `key` per row");
  assert.deepEqual([...documented].sort(), [...SKILL_FRONTMATTER_KEYS].sort(), "document the key in docs/93 §2, or stop parsing it");
});

test("a chat command, a Settings pane and a rule-file key each have one home, and the guard finds a second (INV-1660)", async () => {
  // @ts-expect-error -- a script, not a typed module
  const guard = await import("../../scripts/registry-guard.mjs");
  const { registeredSlashWords } = await import("../channels/commands.ts");
  const { SETTINGS_PANES } = await import("../web/settings-registry.ts");
  assert.deepEqual(await guard.registryProblems(), [], "the tree as it is holds");

  const manager = { path: "channels/manager.ts", text: 'if (text === "/stop") return x;\nif (text.trim() === "/frobnicate") return "x"; // a planted command' };
  assert.deepEqual(guard.commandProblems([manager], registeredSlashWords()).length, 1, "an unregistered command in the manager is found");
  assert.match(guard.commandProblems([{ path: "channels/verbs.ts", text: 'return ["退出", "/quit"].includes(t);' }], registeredSlashWords()).join("\n"), /\/quit[\s\S]*word list/);

  const pane = { path: "web/x-ui.ts", text: 'var f = el("div", { "data-settab": "billing" });\ntabs.appendChild(el("a", { href: "#", "data-settab": "billing" }, "Billing"));' };
  const table = { path: "web/next-settings-ui.ts", text: "var NATIVE_PANES = { model: renderModelPane, extra: renderExtraPane };" };
  const settings = guard.settingsProblems([pane, table], SETTINGS_PANES);
  assert.ok(settings.includes("Unregistered settings renderer: extra"));
  assert.ok(settings.includes("Missing settings renderer: boxes"));
  assert.ok(!settings.includes("Missing settings renderer: model"));
  assert.equal(settings.filter((line: string) => /billing/.test(line)).length, 1, "an unlisted pane key");
  assert.equal(settings.filter((line: string) => /by hand/.test(line)).length, 1, "a tab anchor with its own title");

  assert.equal(guard.rulesProblems([{ path: "host/rules.ts", text: "const tier = meta.tier;" }]).length, 1, "a rule key read by hand");
});

test("an activity is never work: nothing new creates a card marked internal (docs/99 §2)", () => {
  // host/work-root-store.ts gives a root that arrived without a card one to be stored on, and recovers a legacy root the same way.
  // host/tools.ts is the Tasks tool: an agent's proposal, a routine's discovery, and a card with no person's work above it.
  // Both leave when requests leave the board (docs/99 §7, stage 4). A result check, an audit, a probe is recorded on the work it belongs to.
  const allowed = new Set(["host/work-root-store.ts", "host/tools.ts"]);
  const offenders = sources()
    .filter(file => /origin:\s*\{[^}]*"internal"/.test(file.text) && !allowed.has(file.path))
    .map(file => file.path);
  assert.deepEqual(offenders, [], "record an activity on the work it belongs to instead of creating a card for it");
});

test("an item that waits on a person is built in attention.ts and nowhere else (INV-2350)", () => {
  // An agent's row — and with it the desktop's "needs you" — once counted approvals, questions and spend pauses per agent, while
  // the page's "waiting on you", /api/v1/inbox and the phone's push read attentionFor per person: the dock stayed silent on a
  // draft the phone rang for, and a question put to one person showed as waiting on everybody. Every item is built in
  // host/attention.ts — attentionFor, or listedItem for the few the page adds — and everything else reads the list.
  const attention = sources().find(file => file.path === "host/attention.ts");
  const union = /kind:\s*((?:"[a-z-]+"\s*\|\s*)+"[a-z-]+");/.exec(attention?.text ?? "")?.[1] ?? "";
  const kinds = [...union.matchAll(/"([a-z-]+)"/g)].map(match => match[1]!);
  assert.ok(kinds.includes("outbox") && kinds.includes("routine-paused"), "the kinds are read from AttentionItem in host/attention.ts");
  const built = new RegExp(`\\bkind:\\s*"(?:${kinds.join("|")})",\\s*ref:`);
  // The pattern has to catch what it is for, or the empty list below proves nothing.
  assert.ok(built.test(`answer.mine.unshift({ kind: "spend-limit", ref: agentId, title: "paused", detail: "at its line" });`));
  assert.ok(built.test(`items.push({\n      kind: "verification",\n      ref: report.id,`));
  const elsewhere = sources().filter(file => file.path !== "host/attention.ts" && built.test(file.text)).map(file => file.path);
  assert.deepEqual(elsewhere, [], "an item that waits on a person, built outside src/host/attention.ts: build it there (attentionFor, or listedItem) and read the list");
});

test("whether something is this machine is decided in egress/loopback.ts and nowhere else (INV-2361)", () => {
  // Seven copies once answered it with seven rules: a set of three spellings, any `127.` prefix (which took `127.evil.com`
  // for this machine), `*.localhost` here and not there, the IPv4-mapped form stripped in one place and missed in the next.
  // An exposure rule is as strong as its weakest copy. So outside the module nothing compares against a loopback spelling.
  // Comparisons only: a bind address, a default URL or a listen() names loopback and decides nothing.
  const spelling = String.raw`(?:127\.[0-9.]*|::1|\[::1\]|localhost|\.localhost|::ffff:127\.[0-9.]*|::ffff:7f00:1)`;
  const quoted = String.raw`["'\x60]${spelling}["'\x60]`;
  const compared = new RegExp([
    String.raw`(?:===|!==|==|!=)\s*${quoted}`, // peer !== "127.0.0.1"
    String.raw`${quoted}\s*(?:===|!==|==|!=)`,
    String.raw`\bcase\s+${quoted}\s*:`,
    String.raw`\.(?:startsWith|endsWith|includes|has|indexOf|test|match)\(\s*${quoted}`, // bare.endsWith(".localhost")
    String.raw`\[[^\]]*${quoted}[^\]]*\]\s*\)?\s*\.(?:includes|has|indexOf|some)\(`, // ["localhost", "127.0.0.1"].includes(h)
    String.raw`new Set\(\s*\[[^\]]*${quoted}`, // a set of loopback spellings exists to be asked
    // An anchored regex decides what a value is (/^127\./.test(bare)); an unanchored one searches prose, as a journey's scorer does.
    String.raw`(?:^|[=(,:!&|?]|return)\s*\/\^(?:\\.|[^/\n\\])*(?:127\\\.|localhost|::1)(?:\\.|[^/\n\\])*\/[dgimsuy]*`,
  ].join("|"));
  const offences = (text: string) => text.split("\n").filter(line => !/^\s*(?:\/\/|\/?\*)/.test(line) && compared.test(line));
  // The pattern has to catch what it is for, or the empty list below proves nothing.
  for (const line of [`if (peer !== "127.0.0.1" && peer !== "::1") return false;`, `const loopback = url.hostname === "localhost";`,
    `return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname);`, `const LOOPBACK = new Set(["127.0.0.1", "::1"]);`,
    String.raw`return /^127\./.test(bare);`, `return bare.endsWith(".localhost");`, String.raw`const selfContained = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(boxd);`]) {
    assert.equal(offences(line).length, 1, line);
  }
  // And has to leave alone what decides nothing.
  for (const line of ['server.listen(0, "127.0.0.1", resolve);', 'const host = options.host ?? "127.0.0.1";', "const url = `http://127.0.0.1:${port}/`;",
    '(options.host === "0.0.0.0" ? "127.0.0.1" : options.host)', 'return { host: "127.0.0.1", port };', '// a peer !== "127.0.0.1" in prose',
    String.raw`r => refused(r, /127\.0\.0\.1|private|loopback/i)`]) {
    assert.deepEqual(offences(line), [], line);
  }
  const elsewhere = sources().filter(file => file.path !== "egress/loopback.ts").flatMap(file => offences(file.text).map(line => `${file.path}: ${line.trim()}`));
  assert.deepEqual(elsewhere, [], "ask isLoopbackPeer (a socket's address) or isLoopbackHost (a hostname) from src/egress/loopback.ts instead");
});

test("the client API builds documented resources: client-api/ imports no internal route, page or server, and only schema.ts declares a resource (docs/106 §7, INV-2213)", () => {
  // A handler that imported a route's body type, or the server's, would be returning an internal object under a
  // v1 name, and the inside could no longer change without breaking a phone. What it reads comes through
  // ClientApiDeps (frame.ts), wired in mount.ts; what it answers is declared once, in schema.ts — or in a part of it that
  // schema.ts spreads into its tables (schema-push.ts) and the helpers they share (schema-types.ts): schema.ts is at the size limit.
  const apiFiles = sources().filter(file => file.path.startsWith("web/client-api/"));
  assert.ok(apiFiles.length > 0, "the client API is where this rule says");
  const internal = /from\s+"\.\.\/(?:[^"]*\/)?(?:[\w-]+-routes|[\w-]+-ui|server|app-html|[\w-]+-html)\.ts"/;
  assert.deepEqual(apiFiles.filter(file => internal.test(file.text)).map(file => file.path), [], "client-api/ imports an internal route, page or the server: read it through ClientApiDeps instead");
  const declares = /\btype:\s*"object"/;
  const schemaParts = /^web\/client-api\/schema(-[a-z]+)?\.ts$/;
  assert.deepEqual(apiFiles.filter(file => !schemaParts.test(file.path) && declares.test(file.text)).map(file => file.path), [], "a resource declared outside schema.ts: declare it there once");
  assert.deepEqual(sources().filter(file => !file.path.startsWith("web/client-api/") && /x-extensible-enum/.test(file.text)).map(file => file.path), [], "a second schema of the client API outside client-api/");
});

/**
 * Every Admin route that changes state says what it leaves behind (docs/111 §3, §7; INV-2313).
 *
 * The routes are found, not listed by hand: an inline route in server.ts whose block asks `refusedRole("admin")`,
 * and every route a module serves when the module takes an Admin check (`refusedAdmin`, `refused("admin")`), writes
 * the administration ledger, or is handed `refusedRole("admin")` by the server under any other name (INV-2366: the
 * work-management and held-reply modules took it as `refused` and were never scanned). Each must be in ADMIN_ROUTES, and the table says which of four things it is:
 * - `acts`: written to administration.jsonl before it takes effect; the handler (its server.ts block, its module, or
 *   the module named by `via`) names each act, and a server.ts block writes through the request's `adminAct`.
 *   That it is written first and refused on a failed write is proved by the route's own test (people-routes.test.ts,
 *   personal-box-routes.test.ts), not here.
 * - `ledger`: an audit act recorded in its own ledger, which the audit export carries; `writer` is the module that
 *   appends it, and must name the file and append durably.
 * - `not`: not an audit act — it changes nobody's authority and reaches into nobody's box — and why.
 * A new Admin route fails here until somebody decides which it is.
 */
type AdminRouteRecord = { acts: string[]; via?: string } | { ledger: string; writer: string } | { not: string };

const ADMIN_ROUTES: Record<string, AdminRouteRecord> = {
  // People (part 1)
  "POST /api/admin/delegations": { acts: ["people.delegate", "people.undelegate"], via: "web/org-admin.ts" },
  "POST /api/admin/budgets": { acts: ["spend.organisation"] },
  "POST /api/admin/stop": { acts: ["work.stop"] },
  "POST /api/admin/role": { acts: ["people.role"], via: "web/people-routes.ts" },
  "POST /api/principals": { acts: ["people.add", "people.role", "people.sign-in-link", "people.sign-in-revoke"], via: "web/people-routes.ts" },
  "POST /api/principals/remove": { acts: ["people.remove"] },
  "POST /api/people/invite-policy": { acts: ["people.invite-policy"] },
  "POST /api/principals/logout": { acts: ["people.sign-out"] },
  "POST /api/principals/revoke-sign-in": { acts: ["people.sign-in-revoke"] },
  "POST /api/channels/approve": { acts: ["people.add"] },
  "POST /api/channels/dismiss": { not: "puts a knock away; nobody is let in" },
  "POST /api/installation/merge": { acts: ["installation.merge", "installation.merge-declined"] },
  "POST /api/installation/name": { acts: ["installation.rename"] },
  // Credentials: their mint's line in tokens.jsonl, first (token-ledger.ts `appendTokenRecord`)
  "POST /api/channels/invite": { ledger: "tokens.jsonl", writer: "web/token-ledger.ts" },
  "POST /api/boxes/connect-codes": { ledger: "tokens.jsonl", writer: "web/token-ledger.ts" },
  "POST /api/boxes/rotate-token": { ledger: "tokens.jsonl", writer: "web/token-ledger.ts" },
  "POST /api/hooks/rotate": { ledger: "tokens.jsonl", writer: "web/token-ledger.ts" },
  "POST /api/hooks/revoke-previous": { ledger: "tokens.jsonl", writer: "web/token-ledger.ts" },
  "POST /api/nodes/enrol": { ledger: "tokens.jsonl", writer: "web/token-ledger.ts" },
  "POST /api/nodes/revoke": { ledger: "tokens.jsonl", writer: "web/token-ledger.ts" },
  "POST /api/nodes": { not: "the prefix node-routes.ts matches on; its routes are listed one by one" },
  // This computer's connected folders (INV-2393): only the app at that computer changes them, and each change is an act
  "POST /api/this-computer": { not: "the prefix this-computer-routes.ts matches on; its routes are listed one by one" },
  "POST /api/this-computer/connect": { acts: ["this-computer.connect"] },
  "POST /api/this-computer/mode": { acts: ["this-computer.mode"] },
  "POST /api/this-computer/disconnect": { acts: ["this-computer.disconnect"] },
  "POST /api/this-computer/enabled": { acts: ["this-computer.enabled"] },
  "POST /api/this-computer/run-without-asking": { acts: ["this-computer.run-without-asking"] },
  "POST /api/this-computer/hosts": { acts: ["this-computer.hosts"] },
  "POST /api/this-computer/asks/answer": { not: "puts an agent's request for a folder aside: held in memory, reaches nothing; only the picker connects a folder" },
  "POST /api/this-computer/daemon": { not: "the app's report about its own daemon; registering it reaches nobody's folders — the connections do" },
  // Admission and the organisation's library: their own record ledgers, written first and exported
  "POST /api/activations/person": { ledger: "activations.jsonl", writer: "host/activations.ts" },
  "POST /api/activations/department": { ledger: "activations.jsonl", writer: "host/activations.ts" },
  "POST /api/activations/dismiss": { ledger: "activations.jsonl", writer: "host/activations.ts" },
  "POST /api/activations/held/confirm": { ledger: "activations.jsonl", writer: "host/activations.ts" },
  "POST /api/activations/held/dismiss": { ledger: "activations.jsonl", writer: "host/activations.ts" },
  "POST /api/activations/tell": { ledger: "activations.jsonl", writer: "host/activations.ts" },
  "POST /api/activations/retry-boxes": { not: "asks again for the computers an activation already wrote down" },
  "POST /api/directories/sync": { ledger: "activations.jsonl", writer: "host/activations.ts" },
  "POST /api/org-skills/publish": { ledger: "org-skills.jsonl", writer: "host/org-skills.ts" },
  "POST /api/org-skills/rollback": { acts: ["org-skill.rollback"], via: "web/org-skill-routes.ts" },
  "POST /api/org-skills/require": { ledger: "org-skills.jsonl", writer: "host/org-skills.ts" },
  "POST /api/org-skills/withdraw": { ledger: "org-skills.jsonl", writer: "host/org-skills.ts" },
  "POST /api/org-skills/offers/decide": { ledger: "org-skills.jsonl", writer: "host/org-skills.ts" },
  "POST /api/org-skills/sync": { not: "puts every box right to what is already published" },
  "POST /api/org-skills/consent": { not: "a member's own yes or no for their box (org-skill-setup.jsonl)" },
  "POST /api/org-skills/preview": { not: "reads and validates a member's local skill files without submitting or publishing them" },
  "POST /api/org-skills/offer": { not: "a member offering a skill; deciding it is the Admin's act" },
  "POST /api/org-skills/install": { not: "a member installing a shared skill into their own sandbox" },
  "POST /api/org-skills/update": { not: "a member updating a shared skill in their own sandbox" },
  "POST /api/org-skills/revert": { not: "a member undoing a local skill update in their own sandbox" },
  "POST /api/org-knowledge/": { ledger: "org-knowledge.jsonl", writer: "host/org-knowledge.ts" },
  "POST /api/org-knowledge/promote": { ledger: "org-knowledge.jsonl", writer: "host/org-knowledge.ts" },
  "POST /api/org-knowledge/review/decide": { ledger: "org-knowledge.jsonl", writer: "host/org-knowledge.ts" },
  // Computers
  "POST /api/personal-boxes/upgrade": { acts: ["personal-box.upgrade"] },
  "POST /api/personal-boxes/admin": { acts: ["personal-box."] },
  "POST /api/personal-boxes/admin-cleanup": { acts: ["personal-box.cleanup"] },
  "POST /api/personal-boxes/": { not: "a member's own computers: create, remove, answer a hand-over (the answer is written as personal-box.transfer)" },
  "POST /api/boxes/attach": { acts: ["box.attach"] },
  "POST /api/boxes/detach": { acts: ["box.detach"] },
  "POST /api/boxes/update": { acts: ["box.update"] },
  "POST /api/boxes/revoke": { acts: ["box.revoke"] },
  "POST /api/boxes/stranded/delete": { acts: ["agent.delete"] },
  "POST /api/box/image/update": { acts: ["box.image-update"] },
  "POST /api/box/limits": { acts: ["box.limits"] },
  "POST /api/browser-sites": { acts: ["box.browser-sites", "box.browser-private"] },
  "POST /api/box/reset": { acts: ["box.reset"] },
  "POST /api/box/up": { not: "starts the installation's own box; changes nobody's authority" },
  "POST /api/box/image/check": { not: "asks whether a newer image exists; changes nothing" },
  // Doors
  "POST /api/channels/records": { acts: ["channel.save", "channel.credentials"] },
  "POST /api/channels/records/remove": { acts: ["channel.remove"] },
  "POST /api/channels/public-url": { acts: ["channel.public-url"] },
  "POST /api/connectors/begin": { not: "starts an authorization; the connection is connector.connect's act" },
  "POST /api/connectors/connect": { acts: ["connector.connect"] },
  // Models, quotas and spend
  "POST /api/admin/selection": { acts: ["model.settings"] },
  "POST /api/config": { acts: ["model.settings"] },
  "POST /api/jev": { acts: ["model.decision-settings"] },
  "POST /api/agents/config-versions/restore": { acts: ["agent.update"] },
  "POST /api/schedules/default-runner": { acts: ["routine.default"], via: "web/routine-model.ts" },
  "POST /api/schedules/editor": { acts: ["routine.edit"], via: "web/routine-switch.ts" },
  "POST /api/schedules/model": { acts: ["model.routine"], via: "web/routine-model.ts" },
  // Not an Admin's alone: a person who directs both agents sets who a routine runs as, and the record keeps who did (INV-3421).
  "POST /api/schedules/runner": { ledger: "routine-runners.jsonl", writer: "host/routine-binding.ts" },
  "POST /api/provider/fallbacks": { acts: ["model.fallbacks"] },
  "POST /api/supervision/key": { acts: ["supervision.key"] },
  "POST /api/supervision/settings": { acts: ["supervision.settings"] },
  "POST /api/quotas": { acts: ["quota.default", "quota.person", "quota.department"], via: "web/admin-act.ts" },
  "POST /api/admin/runtime-alerts": { acts: ["runtime.notice"] },
  "POST /api/me/alerts": { acts: ["alerts.level"], via: "web/own-alerts-routes.ts" },
  "POST /api/agents/spend-limits": { acts: ["spend.limits", "spend.operating", "spend.ceiling"] },
  "POST /api/agents/push-budget": { acts: ["spend.push-budget"] },
  "POST /api/long-work": { acts: ["spend.long-work"] },
  "POST /api/agents/pause": { acts: ["agent.pause"] },
  "POST /api/help-webhook": { acts: ["notify.webhook-set"] },
  "POST /api/help-webhook/rotate": { acts: ["notify.webhook-rotate"] },
  "POST /api/help-webhook/remove": { acts: ["notify.webhook-remove"] },
  "POST /api/help-webhook/test": { not: "sends one test event to an address already set; changes nothing" },
  "POST /api/agents/resume": { acts: ["agent.resume"] },
  // Policy, the vault, what agents are told
  "POST /api/scopes": { acts: ["policy.scope-save", "policy.scope-remove"], via: "web/admin-act.ts" },
  "POST /api/bundles/attach": { acts: ["policy.bundle-attach"] },
  "POST /api/rules/reload": { acts: ["policy.rules-reload"] },
  "POST /api/vault": { acts: ["vault.save"] },
  "POST /api/vault/remove": { acts: ["vault.remove"] },
  "POST /api/secrets/requests/answer": { acts: ["vault.answer"] },
  "POST /api/secrets/requests/dismiss": { not: "puts an agent's request for a secret away; nothing is stored" },
  "POST /api/prompt-parts": { acts: ["prompt.part"] },
  "POST /api/teaching-drafts/approve": { acts: ["teaching.approve"] },
  "POST /api/teaching-drafts/rollback": { acts: ["teaching.rollback"] },
  "POST /api/teaching-drafts/reject": { not: "sets a draft aside; what the agent is told does not change" },
  "POST /api/teaching-drafts/clarify": { not: "a question about a draft; changes nothing" },
  "POST /api/teaching-drafts/dryrun": { not: "a trial of a draft; changes nothing" },
  "POST /api/memory/team-review/decide": { acts: ["memory.team-review"] },
  "POST /api/memory/team-review/setting": { acts: ["memory.team-review-setting"] },
  "POST /api/memory/team-review": { not: "the prefix team-memory-review-routes.ts matches on" },
  "POST /api/diagnostics/heap-snapshot": { acts: ["diagnostics.heap-snapshot"] },
  "POST /api/browser-sessions/import": { acts: ["box.browser-session.import"] },
  "POST /api/browser-sessions/revoke": { acts: ["box.browser-session.revoke"] },
  // Work (INV-2366): disposing of other people's work in bulk, and deciding whether a held reply is sent
  "POST /api/work-management/apply": { acts: ["work.dispose", "work.dispose-result"] },
  "POST /api/work-management/preview": { not: "shows what a disposal would do and holds that for ten minutes; nothing is barred or stopped" },
  "POST /api/deliveries/recovery": { acts: ["delivery.send", "delivery.discard"] },
  "POST /api/audit/export": { acts: ["audit.export"] }, // reading the whole organisation's audit is itself on the record (INV-2314)
  // Guests (docs/97): who an agent answers in a group chat and what it may tell them
  "POST /api/guests/answers": { acts: ["guest.answers"] },
  "POST /api/guests/cap": { acts: ["guest.cap"] },
  "POST /api/guests/window": { acts: ["guest.window"] },
  "POST /api/guests/collections": { acts: ["guest.collection-add"] },
  "POST /api/guests/collections/rename": { acts: ["guest.collection-rename"] },
  "POST /api/guests/collections/remove": { acts: ["guest.collection-remove"] },
  "POST /api/guests/ticks": { acts: ["guest.ticks"] },
  "POST /api/guests/knowledge": { acts: ["guest.knowledge-add"] },
  "POST /api/guests/knowledge/remove": { acts: ["guest.knowledge-remove"] },
  "POST /api/guests/hold": { acts: ["guest.hold"] },
  "POST /api/guests/audit/approve": { acts: ["guest.answer-approve"] },
  "POST /api/guests/audit/discard": { acts: ["guest.answer-discard"] },
  "POST /api/guests": { not: "the prefix guest-routes.ts matches on" },
  // Neither authority nor anybody's box
  "POST /api/config/models/minimax": { not: "reads the preset model directory without changing settings or grants" },
  "POST /api/config/test": { not: "tries a connection with what was typed; saves nothing" },
  "POST /api/provider/rests/retry": { not: "tries a rested provider again now" },
  "POST /api/calibration/label": { not: "labels a judge's sample" },
  "POST /api/tasks/archive": { not: "files finished work away" },
  "POST /api/teams/rename": { acts: ["agent.update"], via: "web/agent-audit.ts" },
  "POST /api/restart": { not: "restarts the server; changes nobody's authority" },
  "POST /api/supervision/test": { not: "tries the supervisor's connection" },
  "POST /api/supervision/runs": { not: "starts a supervision run" },
  "POST /api/supervision/onboarding": { not: "the supervisor's first-run questions" },
  // Apps & MCP connectors (INV-2777)
  "POST /api/apps/policy": { acts: ["apps.policy"] },
  "POST /api/apps/mcp/test": { not: "probes an MCP endpoint without changing state" },
  "POST /api/apps/mcp/save": { acts: ["apps.mcp-save"] },
  "POST /api/apps/custom": { acts: ["apps.custom"] },
  "POST /api/apps/toggle": { acts: ["apps.toggle"] },
  "POST /api/apps/remove": { acts: ["apps.remove"] },
  "POST /api/mcp/reload": { acts: ["mcp.reload"] },
  // Secure Store & Permissions Ledger (INV-2778)
  "POST /api/secure-store/save": { acts: ["secure-store.save"] },
  "POST /api/secure-store/remove": { acts: ["secure-store.remove"] },
  "POST /api/permissions/default": { acts: ["permissions.default"] },
  "POST /api/permissions/reset": { acts: ["permissions.reset"] },
  "POST /api/permissions/clear-browser": { acts: ["permissions.clear-browser"] },
  "POST /api/permissions/everyone/reset": { acts: ["permissions.reset-others"], via: "web/everyones-approvals.ts" },
  "POST /api/permissions/everyone/clear-browser": { acts: ["permissions.clear-others"], via: "web/everyones-approvals.ts" },
  // Organisation unified connectors (INV-2781)
  "POST /api/org-connectors/save": { acts: ["org-connector.save"] },
  "POST /api/org-connectors/remove": { acts: ["org-connector.remove"] },
  "POST /api/org-connectors/secret": { acts: ["org-connector.secret"] },
  "POST /api/org-connectors/bind": { not: "refused: nothing is bound until an organisation connection reaches an agent (INV-2810)" },
  "POST /api/org-connectors/unbind": { not: "a member removes their own personal key saved on an org connector" },
  // Organisation 3-pivot topology (INV-2782)
  "POST /api/org-topology/machine-impact": { not: "previews affected sandboxes and members before a machine maintenance or upgrade" },
  // Organisation dual-track shared catalog (INV-2783)
  "POST /api/org-catalog/review": { acts: ["org-catalog.review"] },
  "POST /api/org-catalog/policy": { acts: ["org-catalog.policy"] },
  "POST /api/org-catalog/remove": { acts: ["org-catalog.remove"] },
  "POST /api/org-catalog/preview": { not: "dry-run secret sanitization and persistence check without changing state" },
  "POST /api/org-catalog/submit": { not: "a member submits a sanitized MCP or skill to the organisation shared catalog" },
  "POST /api/org-catalog/toggle": { not: "a member enables or disables a shared catalog item for their own sandbox" },
};

/** The text of the parenthesised arguments that open at `at`, counting parentheses outside strings and comments. */
function argumentsAt(text: string, at: number): string {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === "`") { for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++; }
    else if (c === "/" && text[i + 1] === "/") i = text.indexOf("\n", i) < 0 ? text.length : text.indexOf("\n", i);
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return text.slice(at, i + 1);
  }
  return text.slice(at);
}

/** The text with its comments taken out; a string, quoted or templated, is kept whole. */
function withoutComments(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === "`") {
      const start = i;
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++;
      out += text.slice(start, i + 1);
    } else if (c === "/" && text[i + 1] === "/") i = text.indexOf("\n", i) < 0 ? text.length : text.indexOf("\n", i) - 1;
    else if (c === "/" && text[i + 1] === "*") i = text.indexOf("*/", i) < 0 ? text.length : text.indexOf("*/", i) + 1;
    else out += c;
  }
  return out;
}

/** The Admin routes that change state, each with the text that handles it. */
function adminRoutes(files: readonly { path: string; text: string }[]): Map<string, { path: string; text: string }> {
  const MUTATING = /"((?:POST|DELETE|PUT|PATCH) \/api\/[^"]*)"/g;
  const found = new Map<string, { path: string; text: string }>();
  // The handler's block, counting braces outside strings and comments: a quoted "}" does not end it.
  const blockAt = (text: string, at: number): string => {
    let depth = 0;
    for (let i = text.indexOf("{", at); i >= 0 && i < text.length; i++) {
      const c = text[i]!;
      if (c === '"' || c === "'" || c === "`") { for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++; }
      else if (c === "/" && text[i + 1] === "/") i = text.indexOf("\n", i) < 0 ? text.length : text.indexOf("\n", i);
      else if (c === "/" && text[i + 1] === "*") i = text.indexOf("*/", i) < 0 ? text.length : text.indexOf("*/", i) + 1;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) return text.slice(at, i + 1);
    }
    return text.slice(at);
  };
  // A module the server hands an Admin check under any name (`refused: () => refusedRole("admin")`) is an Admin module:
  // the call is found by its argument, the module by the import that names the function (INV-2366).
  const handed = new Set<string>();
  const server = files.find(file => file.path === "web/server.ts")?.text ?? "";
  for (const call of server.matchAll(/\b(\w+)\(route\b/g)) {
    if (!/refusedRole\("admin"/.test(argumentsAt(server, call.index + call[1]!.length))) continue;
    const from = new RegExp(`import\\s*\\{[^}]*\\b${call[1]}\\b[^}]*\\}\\s*from\\s*"\\./([^"]+)"`).exec(server);
    if (from !== null) handed.add(`web/${from[1]}`);
  }
  for (const file of files) {
    if (file.path === "web/server.ts") {
      for (const head of file.text.matchAll(/if \((route === "[A-Z]+ \/[^"]*"(?: \|\| route === "[A-Z]+ \/[^"]*")*)\) \{/g)) {
        const block = blockAt(file.text, head.index);
        if (!/refusedRole\("admin"/.test(block)) continue;
        for (const route of head[1]!.matchAll(MUTATING)) found.set(route[1]!, { path: file.path, text: block });
      }
    } else if (file.path.startsWith("web/") && !file.path.startsWith("web/client-api/") && (handed.has(file.path) || /refusedAdmin|refused\("admin"\)|admin-ledger\.ts/.test(file.text))) {
      for (const route of file.text.matchAll(MUTATING)) if (!found.has(route[1]!)) found.set(route[1]!, file);
    }
  }
  return found;
}

function adminRouteProblems(files: readonly { path: string; text: string }[], table: Record<string, AdminRouteRecord>): string[] {
  const problems: string[] = [];
  for (const [route, handler] of adminRoutes(files)) {
    const entry = table[route];
    if (entry === undefined) { problems.push(`${route} (${handler.path}): an Admin route that changes state and says nothing about its record`); continue; }
    if ("ledger" in entry) {
      const writer = files.find(file => file.path === entry.writer)?.text ?? "";
      if (!writer.includes(entry.ledger) || !/appendLineDurably|appendTokenRecord/.test(writer)) problems.push(`${route}: ${entry.writer} does not append ${entry.ledger} durably`);
    }
    if (!("acts" in entry)) continue;
    // Code, not prose: an act a comment names is not an act the handler writes.
    const text = withoutComments(handler.text + (entry.via === undefined ? "" : files.find(file => file.path === entry.via)?.text ?? ""));
    // An act is a whole literal; one ending in "." is a family written from a template (`personal-box.${action}`).
    const literal = (act: string) => new RegExp(`["'\`]${act.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${act.endsWith(".") ? "" : "[\"'\`]"}`);
    for (const act of entry.acts) if (!literal(act).test(text)) problems.push(`${route} (${handler.path}): never writes ${act}`);
    if (handler.path === "web/server.ts" && !/\badminAct(?:Refused)?\b/.test(handler.text)) problems.push(`${route} (${handler.path}): does not write through the request's adminAct`);
  }
  return problems;
}

test("every Admin route that changes state writes the administration ledger first, or says which ledger or why not (docs/111 §3, INV-2313)", () => {
  const files = sources();
  assert.deepEqual(adminRouteProblems(files, ADMIN_ROUTES), [], "record the act (src/host/admin-ledger.ts) before it takes effect, then add the route to ADMIN_ROUTES");
  const found = adminRoutes(files);
  assert.deepEqual(Object.keys(ADMIN_ROUTES).filter(route => !found.has(route)), [], "a route in ADMIN_ROUTES that no longer exists: take it out");

  // The guard itself: a new Admin route that changes state without the writer fails, and so does one that stops writing.
  const server = (body: string) => [{ path: "web/server.ts", text: `if (route === "POST /api/new-thing") {\n  if (refusedRole("admin")) return;\n  ${body}\n}` }];
  assert.deepEqual(adminRouteProblems(server("thing.change();"), {}), ["POST /api/new-thing (web/server.ts): an Admin route that changes state and says nothing about its record"]);
  assert.deepEqual(adminRouteProblems(server("thing.change();"), { "POST /api/new-thing": { acts: ["thing.change"] } }), [
    "POST /api/new-thing (web/server.ts): never writes thing.change", "POST /api/new-thing (web/server.ts): does not write through the request's adminAct",
  ]);
  assert.deepEqual(adminRouteProblems(server(`if (!recorded(adminAct, { act: "thing.change" })) return; thing.change();`), { "POST /api/new-thing": { acts: ["thing.change"] } }), []);
  assert.deepEqual(adminRouteProblems(server(`if (!recorded(adminAct, { act: "thing.changed" })) return;`), { "POST /api/new-thing": { acts: ["thing.change"] } }), [
    "POST /api/new-thing (web/server.ts): never writes thing.change",
  ], "another act's name is not this one");
  // A module handed the Admin check under another name is an Admin module; the work-management apply stops writing, and fails.
  const handed = [{ path: "web/server.ts", text: `import { thingRoute } from "./thing-routes.ts";\nconst reply = await thingRoute(route, { refused: () => refusedRole("admin") });` },
    { path: "web/thing-routes.ts", text: `if (route === "POST /api/thing") thing.change();` }];
  assert.deepEqual(adminRouteProblems(handed, {}), ["POST /api/thing (web/thing-routes.ts): an Admin route that changes state and says nothing about its record"]);
  const unwritten = files.map(file => (file.path === "web/work-governance-routes.ts" ? { ...file, text: file.text.replaceAll('"work.dispose"', '"work.other"') } : file));
  assert.deepEqual(adminRouteProblems(unwritten, ADMIN_ROUTES), ["POST /api/work-management/apply (web/work-governance-routes.ts): never writes work.dispose"]);
  const quoted = [{ path: "web/server.ts", text: `if (route === "POST /api/new-thing") {\n  const marker = "}"; // }\n  if (refusedRole("admin")) return;\n  thing.change();\n}` }];
  assert.equal(adminRouteProblems(quoted, {}).length, 1, "a brace in a string or a comment does not end the handler");
});

test("a number, a list or a must in a tool's description is the one the code holds (INV-2656)", async () => {
  // The model acts on the description; the host on the code. Seven of these had drifted apart: an
  // action the dispatcher took that the enum never offered, "always give a default" beside a schema
  // that did not ask for one, "two days" beside a configurable window, "wait with Jobs" beside a host
  // that sends the result. Each fact below is read from the code and looked for in the words.
  const { buildTools } = await import("./tools.ts");
  const { FORK_ACTIONS, runForkTool } = await import("./fork-tool.ts");
  const { ASYNC_CONTRACT } = await import("./async-contract.ts");
  const { CLOSE_PROPOSAL_MS, TASK_NUDGES_BEFORE_ARCHIVE } = await import("./tasks.ts");
  const { MAX_VERIFY_REJECTIONS } = await import("./goal-mode.ts");
  type Schema = { properties: Record<string, { enum?: string[]; description?: string; items?: { anyOf?: { required?: string[] }[] } }>; required?: string[] };
  const tool = (name: string) => {
    const found = buildTools(true, true).find(candidate => candidate.name === name);
    assert.ok(found, `${name} is offered`);
    return { description: found.description ?? "", schema: found.input_schema as unknown as Schema };
  };

  const shell = tool("bash");
  for (const fact of [/pipes, redirection and globs/i, /virtualenv persist/, /nonzero may be expected/i, /edit in place.*write_file/i])
    assert.match(shell.description, fact);
  assert.doesNotMatch(shell.description, /independent recomputation/);
  assert.match(shell.schema.properties.check!.description!, /independent recomputation from inputs/);

  // Fork: every action offered is taken, and one not offered is refused by name.
  const fork = tool("Fork");
  assert.deepEqual(fork.schema.properties.action!.enum, [...FORK_ACTIONS]);
  const context = { conversation: "main", agent: { id: "a" } } as never;
  for (const action of FORK_ACTIONS) assert.doesNotMatch((await runForkTool({ action }, context)).text, /Unknown Fork action/, `${action} is offered, so it is taken`);
  assert.match((await runForkTool({ action: "resume" }, context)).text, /Unknown Fork action "resume"\. Use "spawn", "steer", "cancel"\./, "a paused fork is resumed by steer; a second name for it is a second home");
  assert.deepEqual(fork.schema.properties.briefs!.items!.anyOf![1]!.required, ["scope", "done_when"], "a structured brief says what done is; a string brief is unaffected");

  // Work that outlives the call: both tools carry the one sentence, and neither tells the model to wait for a result that is sent.
  for (const name of ["Fork", "Delegate"]) assert.ok(tool(name).description.includes(ASYNC_CONTRACT), `${name} says how its result comes back`);
  assert.doesNotMatch(tool("Delegate").description, /to\s+wait for it/, "the host sends a delegated job's result; Jobs is for looking in");

  // AskUser: the words ask for a default every time, so the schema requires it.
  assert.deepEqual(tool("AskUser").schema.required, ["question", "default"]);

  // Tasks and Goal: the counts and the window are the constants, and what is exempt is named.
  const tasks = tool("Tasks").schema.properties;
  assert.match(tasks.due!.description!, new RegExp(`after ${TASK_NUDGES_BEFORE_ARCHIVE} nudges with no movement an open or doing task is archived`));
  for (const kept of ["blocked", "review", "waiting_on", "goal"]) assert.match(tasks.due!.description!, new RegExp(`${kept}[^.]* stays open`), `${kept} is never archived by the sweep, and the description says so`);
  assert.match(tasks.reason!.description!, new RegExp(`${CLOSE_PROPOSAL_MS / 3_600_000} hours to object`));
  assert.match(tasks.reason!.description!, /except a goal/, "silence does not close a goal");
  assert.match(tool("Goal").description, new RegExp(`${MAX_VERIFY_REJECTIONS} rejections in a row`));
});
test("the image work directory (/home/box/work) is defined in box-paths.ts and never hardcoded in host runtime logic (INV-2723)", () => {
  // Custom AGENTBOX_WORK_DIR broke DeliverFile and host path helpers whenever runtime code
  // hardcoded "/home/box/work" instead of reading DOCKER_WORK or workDir(box) from box-paths.ts.
  // Prompt/template prose rewritten by inBox() and test/eval fixtures are explicitly listed below.
  const literal = /\/home\/box\/work\b/;
  assert.ok(literal.test('const p = "/home/box/work/report.md";'), "the pattern catches a hardcoded work dir");
  const allowed = new Set([
    "host/box-paths.ts", // canonical DOCKER_WORK definition and inBox() rewriter
    // Prompt and standing-order templates rewritten at render time by inBox()
    "host/prompt.ts",
    "host/prompt-computer.ts",
    "host/memory.ts",
    "host/standing.ts",
    "host/starter-team.ts",
    // Eval harnesses, fixtures, and scenarios
    "host/testing/crash-sweep-kit.ts",
    "host/golden.ts",
    "host/journeys.ts",
    "host/memory-fixtures.ts",
    "host/scenario.ts",
    "host/starter-skills.ts",
    "host/teach-evals.ts",
    "host/testing/six-identities.ts",
  ]);
  const offenders = sources()
    .filter(file => file.path.startsWith("host/") && !allowed.has(file.path))
    .filter(file => literal.test(withoutComments(file.text)))
    .map(file => file.path);
  assert.deepEqual(offenders, [], "use DOCKER_WORK or workDir(box) from src/host/box-paths.ts instead of hardcoding /home/box/work");
});

test("listeners are told through a Notifier, not a loop written beside the save (INV-2848)", () => {
  // A hand-written loop over a listener array lets one listener's throw hide the change from the listeners after it
  // and fail the writer, and hands an older value after a newer one when a listener writes from inside its call.
  // notifier.ts is that loop written once, and every loop that predated it has moved there. A file listed here would
  // be one that still has such a loop, with how many and why; there is none, and the list is not for adding to.
  const bare = /for\s*\(\s*const\s+listener\s+of\s+this\./g;
  assert.equal("for (const listener of this.listeners) listener(next);".match(bare)?.length, 1, "the pattern catches a bare loop");
  assert.equal("for(const listener of this.workListeners){try{listener(task);}catch{}}".match(bare)?.length, 1, "and one that has its own try");
  assert.equal("this.changed.notify(next);".match(bare), null);
  const held = new Map<string, number>();
  const scanned = ["host/", "agents/", "channels/", "web/client-api/"];
  const found = new Map(sources()
    .filter(file => scanned.some(dir => file.path.startsWith(dir)))
    .map(file => [file.path, withoutComments(file.text).match(bare)?.length ?? 0] as const)
    .filter(([, count]) => count > 0));
  assert.deepEqual([...found].sort(), [...held].sort(), "tell listeners with a Notifier (src/host/notifier.ts)");
});

test("a file kept as one whole snapshot is replaced through writeSnapshot, never written over in place (INV-2848)", () => {
  // Written over in place, a save cut short leaves the file empty or half, and the next start reads defaults where
  // there were settings. The rule is by file, not by name: each store below keeps exactly one snapshot and has no other
  // reason to write a file, so a writeFileSync in it is a snapshot written the old way. A store that starts keeping a
  // whole-file snapshot is added here when it is made.
  const stores = ["config.ts", "host/conversation-state.ts", "host/custom-connectors.ts", "host/poppy/session.ts", "host/poppy/token-store.ts", "host/task-wakes.ts"];
  const direct = /\bwriteFileSync\b/;
  assert.ok(direct.test('writeFileSync(path, JSON.stringify(raw), { mode: 0o600 });'), "the pattern catches a direct write");
  const files = new Map(sources().map(file => [file.path, file.text] as const));
  for (const store of stores) assert.ok(files.get(store)?.includes("writeSnapshot("), `${store} is listed as a snapshot store and no longer calls writeSnapshot`);
  const offenders = stores.filter(store => direct.test(withoutComments(files.get(store) ?? "")));
  assert.deepEqual(offenders, [], "replace the file with writeSnapshot (src/snapshot-file.ts)");
});

test("a web route never takes the sign-in identity for a roster id: it compares and records a person by personOf/yoursOf (INV-2819)", () => {
  // `caller.userId` is how the request signed in (`web:…`, a door's identity); boxes, grants, owners and the catalog keep the
  // roster's id (`principals.resolve(identity).id`, the request's `personOf()`). One person is many sign-ins and one roster id,
  // so comparing or storing the sign-in where a roster id belongs picks the wrong box, hides a member's own things and writes
  // a ledger nobody can match (the skills page, topology, connections, the catalog, the permission reset).
  const login = String.raw`(?<![\w.?])caller\.userId\b`;
  const patterns = [
    new RegExp(String.raw`[!=]==\s*\(?${login}`), // x === caller.userId
    new RegExp(String.raw`${login}\s*[!=]==(?!\s*undefined\b)`), // caller.userId === x; "is anyone signed in" is fine
    new RegExp(String.raw`\b(?:principalId|ownerPrincipalId|personId|principal|member|owner|ownerUserId)\s*:\s*${login}(?!\s*[!=]==)`),
    new RegExp(String.raw`principal:\$\{${login}`), // a vault grant holder is `principal:<roster id>`
    new RegExp(String.raw`\bbyId\(${login}`), // byId takes a roster id; a sign-in is resolved
    /members\[0\]\s*[!=]==\s*[\w.?]*userId\b/,
  ];
  const offends = (line: string) => patterns.some(pattern => pattern.test(line));
  // The old writings fail; asking whether anyone is signed in, resolving, and a turn's own caller do not.
  for (const old of ["box.members[0] === caller.userId", "principalId: caller.userId,", "ownerPrincipalId: caller.userId }", "g.holder === `principal:${caller.userId}`",
    "principals.byId(caller.userId)?.name", "item.ownerPrincipalId === caller.userId"]) assert.equal(offends(old), true, old);
  for (const fine of ["caller.userId === undefined ? a : b", "principals.resolve(caller.userId).id", "principalId: personOf(),", "{ principalId: context.caller.userId }",
    "principalId: caller.userId === undefined ? null : principal?.id"]) assert.equal(offends(fine), false, fine);
  // Where the sign-in itself is meant, each with why. An entry that no longer matches anything is removed.
  const allowed = [
    // An MCP token is held by the sign-in that minted it, and judged by it (McpTokenStore.personFor).
    "entry.principalId === caller.userId || isAdmin", "callerRole === \"admin\" || entry.principalId === caller.userId", "mine: entry.principalId === (caller.userId ??",
    // A queued message carries the sign-in it came from; the bus compares those (send-now).
    "messageId: String(body.messageId ?? \"\"), principalId: caller.userId,",
    // A model-call capture is armed and read by one sign-in.
    "mayInspect(id) ? { principal: caller.userId }",
    // A template shared to the control plane is owned by the gateway's own user id, which has no roster here.
    "{ ownerUserId: caller.userId, ownerName: caller.userId }",
  ];
  const hits = sources().filter(file => file.path.startsWith("web/"))
    .flatMap(file => file.text.split("\n").filter(offends).map(line => ({ path: file.path, line: line.trim() })));
  assert.deepEqual(hits.filter(hit => !allowed.some(snippet => hit.line.includes(snippet))).map(hit => `${hit.path}: ${hit.line.slice(0, 160)}`), [],
    "the sign-in identity used as a roster id: use personOf() / principals.resolve(identity).id, or yoursOf for boxes");
  assert.deepEqual(allowed.filter(snippet => !hits.some(hit => hit.line.includes(snippet))), [], "an allowed use that is gone: remove it from the list");
});

test("a turn reads its person's things by roster id: the Vault gets vaultPrincipal(caller), memory personOf(caller), never the sign-in (INV-3375, INV-3378)", () => {
  // `caller.userId` in a turn is the sign-in (`web:ada`); a `principal:` grant, a member's own key and permission prefs are
  // kept under the roster's id, which the turn resolves when it starts (turn-principal.ts). Handing the sign-in to the Vault
  // made a web-signed-in member's own key not theirs in their own turn; handing it to memory admission (box membership is
  // kept by roster id) hid a web-signed-in member's own box memory, and wrote owners and "about" nobody's roster matched.
  const login = String.raw`(?<![\w.?])(?:context|deps|options)\.caller\??\.userId\b`;
  const patterns = [
    new RegExp(String.raw`\b(?:principalId|principal|ownerUserId|ownerPrincipalId|personId|owner|about|createdBy|caller)\s*:\s*${login}`),
    new RegExp(String.raw`principal:\$\{${login}`),
    new RegExp(String.raw`\b(?:commandId|covers|resolve|bearerFor|usernameOf)\??\.?\(.*${login}`),
    // Memory admission and the person record take the reader positionally (INV-3378).
    new RegExp(String.raw`\b(?:readSharedMemory|recalledFor|section|forRecall|cite|person)\??\.?\([^)]*${login}`),
  ];
  const offends = (line: string) => patterns.some(pattern => pattern.test(line));
  for (const old of ["...(context.caller?.userId !== undefined ? { principalId: context.caller.userId } : {}),", "principalId: deps.caller?.userId,",
    "{ ownerUserId: options.caller.userId }", "vault.commandId(name, context.caller?.userId)",
    "registry.readSharedMemory(agent.id, deps.caller?.userId)", "deps.orgKnowledge?.section(agent.id, deps.caller?.userId, memoryQuery)", "deps.person?.(deps.caller?.userId)",
    "{ about: context.caller.userId }", "{ caller: context.caller.userId }"]) assert.equal(offends(old), true, old);
  for (const fine of ["...vaultPrincipal(context.caller),", "turnCaller(principalId, inbound[0]?.orgReader, inbound[0]?.personId)", "...askedBy(context.caller),", "const principal = context.caller?.userId;"])
    assert.equal(offends(fine), false, fine);
  // Where the sign-in is meant, or not yet moved, with how many and why. A count that no longer matches fails either way.
  // A wait, a card, a policy request made in a turn keeps both through `askedBy(caller)`: the name for where it is answered,
  // the roster person for whose it is (INV-3420). The consent a policy request is matched against is still keyed by the name.
  const policy = "not yet moved: the audit row of a desktop action names the sign-in";
  const allowed: { path: string; snippet: string; count: number; why: string }[] = [
    { path: "host/child-scope.ts", snippet: "{ principalId: context.caller.userId, ...(context.caller.personId !== undefined ? { personId: context.caller.personId } : {}) }", count: 1, why: "a child's admission carries the sign-in and, beside it, the parent turn's person (INV-3378)" },
    { path: "host/derived-execution.ts", snippet: "{ principalId: context.caller.userId, ...(context.caller.personId !== undefined ? { personId: context.caller.personId } : {}) }", count: 1, why: "a child's admission carries the sign-in and, beside it, the parent turn's person (INV-3378)" },
    { path: "host/tools.ts", snippet: "principal: context.caller?.userId ?? \"\"", count: 1, why: policy },
    { path: "host/turn.ts", snippet: "{ principalId: deps.caller.userId, ...(deps.caller.personId !== undefined", count: 1, why: "the turn's record: an interrupted turn resumes as that sign-in, for the person it was admitted for (INV-3378)" },
  ];
  const hits = sources().filter(file => file.path.startsWith("host/") || file.path.startsWith("agents/"))
    .flatMap(file => file.text.split("\n").filter(offends).map(line => ({ path: file.path, line: line.trim() })));
  const allowedHit = (hit: { path: string; line: string }) => allowed.find(entry => entry.path === hit.path && hit.line.includes(entry.snippet));
  assert.deepEqual(hits.filter(hit => !allowedHit(hit)).map(hit => `${hit.path}: ${hit.line.slice(0, 160)}`), [],
    "the sign-in handed on as the turn's person: use vaultPrincipal(caller) / personOf(caller) (turn-principal.ts)");
  // Each entry counts the lines it alone explains (the more specific snippet wins).
  const counted = new Map<(typeof allowed)[number], number>();
  for (const hit of hits) {
    const entry = allowed.filter(e => e.path === hit.path && hit.line.includes(e.snippet)).sort((a, b) => b.snippet.length - a.snippet.length)[0];
    if (entry) counted.set(entry, (counted.get(entry) ?? 0) + 1);
  }
  assert.deepEqual(allowed.filter(entry => counted.get(entry) !== entry.count).map(entry => `${entry.path}: ${entry.snippet} (${counted.get(entry) ?? 0}, listed ${entry.count})`), [],
    "an allowed use that changed: update its count, or remove it when it is gone");
});

test("no lookup takes a name as either a roster id or a sign-in: a door asks signedIn/resolve, a record is read with byId (INV-3420)", () => {
  // `Principals.personOf(id)` tried the name as a roster id and then as a sign-in. A member whose id was once her sign-in
  // was then named by whoever signed in under it later, and their turn read her keys; a record that kept a sign-in was
  // read as whoever held it today. Which kind a name is, is known where it is read; the lookup says so.
  const roster = sources().find(file => file.path === "host/principals.ts")!.text;
  assert.doesNotMatch(roster, /^  personOf\(/m, "the either-kind lookup is back on the roster");
  const both = (line: string) => /\bbyId\(([\w.]+)\)[^;,]*\?\?[^;,]*\b(?:signedIn|resolve)\(\1\)/.test(line) || /\b(?:signedIn|resolve)\(([\w.]+)\)[^;,]*\?\?[^;,]*\bbyId\(\1\)/.test(line)
    || /\bbyId\(([\w.]+)\)[^;,]*\?\?[^;,]*\bisKnown\(\1\)/.test(line);
  assert.equal(both("const person = principals.byId(id) ?? (principals.isKnown(id) ? principals.resolve(id) : undefined);"), true);
  assert.equal(both("return principals.signedIn(identity)?.id ?? principals.byId(identity)?.id;"), true);
  assert.equal(both("const person = who === \"user\" ? people.byId(id) : people.signedIn(id);"), false, "choosing by what the record says it is");
  const hits = sources().flatMap(file => file.text.split("\n").filter(both).map(line => ({ path: file.path, line: line.trim() })));
  assert.deepEqual(hits.map(hit => `${hit.path}: ${hit.line.slice(0, 200)}`), []);
});

test("whose a message is, is read through messagePerson: principalId alone is a sign-in on one door and a roster id on another (INV-3420)", () => {
  // The page's door stamps the session's sign-in and the chat door the roster id, both as `principalId`; the roster person is
  // `personId`. A typed answer compared `principalId` with the roster id a request waits on, so on the page nothing a member
  // with an id of her own typed answered anything. The files listed keep it as the name a message came in under — a key, a
  // provenance line — and compare it with no record.
  const reads = /\b(?:message|first|row\.message|inbound|m)\.principalId\b/;
  assert.ok(reads.test('by = message.principalId ?? "web"') && !reads.test("messagePerson(message)") && !reads.test("principalId: first.personId"));
  const keeps = ["agents/bus.ts", "agents/execution-ref.ts", "agents/heard-record.ts", "agents/recovery-identity.ts", "host/model-capture.ts", "host/work-root-store.ts"];
  const elsewhere = sources().filter(file => !keeps.includes(file.path) && file.text.split("\n").some(line => reads.test(line) && !line.includes("personId"))).map(file => file.path);
  assert.deepEqual(elsewhere, [], "a message's principalId read by itself: ask messagePerson (src/agents/admitted-message.ts)");
});

test("which agent a routine runs as is read from its record, never from who wrote into its folder (INV-3421)", () => {
  // The runner used to be the last agent the host saw write anything in the folder through a tool: one agent's edit of a
  // README stopped another's routine, the same edit through a shell did not, and a page asking with a copy of a heartbeat's
  // row got a different answer from the scheduler. The write ledger is an observation; legacyWriters reads it for the upgrade only.
  const authority = /\bwriterOf\b|\bbindHeartbeat\b|\bheartbeats = new WeakMap/;
  assert.ok(authority.test("deps.writerOf?.(skill.slug)") && authority.test("const heartbeats = new WeakMap<object, x>()"));
  const runner = sources().filter(file => /^host\/(routine-runner|routine-binding|routine-binding-upgrade|skill-provenance|schedule-deps)\.ts$/.test(file.path));
  assert.equal(runner.length, 5);
  assert.deepEqual(runner.filter(file => authority.test(file.text)).map(file => file.path), []);
  assert.deepEqual(sources().filter(file => /\bwriterOf\b/.test(file.text)).map(file => file.path), [], "no reader of a folder's last writer is left");
  assert.deepEqual(sources().filter(file => /\blegacyWriters\(/.test(file.text) && !file.path.endsWith("skill-provenance.ts")).map(file => file.path), ["host/routine-binding-upgrade.ts"]);
  // A page asks the scheduler about a routine that exists, by its slug: the empty slug was how "nobody wrote this" used to be asked.
  assert.deepEqual(sources().filter(file => /runnerDecision\(\{\s*slug:\s*""/.test(file.text)).map(file => file.path), []);
});

test("a task's mandate does not depend on the operator's rule set (INV-3431)", () => {
  // The mandate kept the rule set's hash and lapsed when it changed: an unrelated rule stopped work it never named, and only
  // work whose door happened to record the hash. The gate applies the rules as they are to each action; that is the one place.
  const named = /\brulesHash\b|rules-changed/;
  assert.ok(named.test("mandate: { rulesHash }") && named.test('reasons.push("rules-changed")'));
  const code = (text: string) => text.split("\n").filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
  assert.deepEqual(sources().filter(file => named.test(code(file.text))).map(file => file.path), []);
});

test("whether a mandate is stale is read in mandate.ts and nowhere else (INV-3426)", () => {
  // Five readers each read `mandate.stale` with their own idea of what else had to hold — withdrawn or not, answered or not —
  // and the page took its explanation from how the newest note began. mandate.ts answers the two questions there are:
  // `mandateState` (does anything stand in the way) and `mandateHeld` (must a person be asked).
  const reads = /\bmandate[?!]?\.stale\b/;
  // The pattern has to catch what it is for, or the empty list below proves nothing.
  assert.ok(reads.test("if (task.mandate?.withdrawn || task.mandate?.stale || root.state.unresolved) return false;"));
  assert.ok(reads.test("var stale = task.mandate && !task.mandate.withdrawn && task.mandate.stale;"));
  assert.ok(reads.test("staleReasons: [...mandate.stale!.reasons]") && reads.test("mandate!.stale"));
  assert.ok(!reads.test("mandate: { ...mandate, stale: { at, reasons } }") && !reads.test("mandateState(task.mandate).state === \"stale\""));
  const elsewhere = sources().filter(file => file.path !== "host/mandate.ts" && reads.test(file.text)).map(file => file.path);
  assert.deepEqual(elsewhere, [], "mandate.stale read outside src/host/mandate.ts: ask mandateState or mandateHeld there");
});

test("who asked for an execution is read off the usage record in usage-report.ts and nowhere else (INV-3591)", () => {
  // The usage page built its tree from each row's recorded parent, and the list under a turn's calls worked the same
  // question out again from tasks, receipts and bindings, one level deep. Two answers to "who started whom" can disagree.
  // usage-report.ts `chainOf` is the one reading; the tree and `belowTurn` both stand on it.
  const reads = /\bsource[?!]?\.parent\b|\blinks[?!]?\.(parent|fork|task)\b/;
  assert.ok(reads.test("const from = source?.parent ?? fallback;") && reads.test("const binding = row.links?.parent;") && reads.test("receipts.has(row.links.fork)"));
  assert.ok(!reads.test("links: { fork, parent: { conversation, workId, turnId, forkId: fork } }") && !reads.test("row.links?.receipts"));
  const elsewhere = sources().filter(file => file.path !== "host/usage-report.ts" && reads.test(file.text)).map(file => file.path);
  assert.deepEqual(elsewhere, [], "a row's parent read outside src/host/usage-report.ts: ask chainOf's readers (treeOf, belowTurn) there");
  const report = sources().find(file => file.path === "host/usage-report.ts")!.text;
  assert.equal(report.match(/\bup\.set\(/g)?.length, 1, "one place links an execution to its parent");
});


test("business ledgers cannot choose between a legacy file and a selected database", () => {
  const adapters = new Set(["host/org-db.ts","host/ledger-store.ts","host/audit-package.ts"]);
  const violations = sources().filter(file => !adapters.has(file.path) &&
    /\b(?:appendOrg|orgStream|controlText|auditLines)\s*\(/.test(file.text));
  assert.deepEqual(violations.map(file=>file.path),[], "route shared ledger access through ledger-store.ts");
});
