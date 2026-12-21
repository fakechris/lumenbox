/**
 * Operator rules: parsed from files, matched by their stated matchers, strictest wins,
 * rendered for the reviewer.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RuleStore, decidingRule, parseRuleFile, ruleMatches, renderRulesForReview } from "./rules.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const file = (meta: string, body = "Because we said so.") => `---\n${meta}\n---\n${body}\n`;

test("a rule file needs frontmatter, a known effect and a body", () => {
  assert.match(parseRuleFile("x", "no frontmatter").problem ?? "", /no frontmatter/);
  assert.match(parseRuleFile("x", file("effect: maybe")).problem ?? "", /effect must be allow, ask or deny/);
  assert.match(parseRuleFile("x", file("effect: allow", "")).problem ?? "", /body is empty/);
  const rule = parseRuleFile("jira", file("name: Jira comments\neffect: allow\ntool: bash, RunOnHost\ncommand: jira comment, jira issue view  # commands\nhost: *.Atlassian.net")).rule!;
  assert.equal(rule.name, "Jira comments");
  assert.deepEqual(rule.tools, ["bash", "RunOnHost"]);
  assert.deepEqual(rule.commands, ["jira comment", "jira issue view"]);
  assert.deepEqual(rule.hosts, ["*.atlassian.net"]);
  assert.equal(rule.text, "Because we said so.");
  // No name: the file name is the name.
  assert.equal(parseRuleFile("nameless", file("effect: deny")).rule?.name, "nameless");
});

test("every matcher a rule states must hold; a rule with none matches nothing structurally", () => {
  const rule = parseRuleFile("r", file("effect: allow\ntool: bash\ncommand: jira comment --issue X-1 ok")).rule!;
  assert.equal(ruleMatches(rule, "bash", { command: "jira comment --issue X-1 ok" }), true);
  assert.equal(ruleMatches(rule, "bash", { command: "jira comment --issue X-1 'ok'" }), false);
  assert.equal(ruleMatches(rule, "bash", { command: "jira issue delete X-1" }), false);
  assert.equal(ruleMatches(rule, "RunOnHost", { command: "jira comment" }), false, "tool must match");
  const any = parseRuleFile("r", file("effect: deny\ntool: *\ncommand: rm -rf")).rule!;
  assert.equal(ruleMatches(any, "RunOnHost", { command: "rm -rf /" }), true);
  const host = parseRuleFile("r", file("effect: allow\nhost: *.example.com")).rule!;
  assert.equal(ruleMatches(host, "browser_open", { url: "https://api.example.com/x" }), true);
  assert.equal(ruleMatches(host, "browser_open", { url: "https://evilexample.com/x" }), false);
  assert.equal(ruleMatches(host, "browser_act", { ref: "e1" }), false, "no URL, no host match");
  const textOnly = parseRuleFile("r", file("effect: deny")).rule!;
  assert.equal(ruleMatches(textOnly, "bash", { command: "anything" }), false);
});

test("the strictest matching rule decides: deny over ask over allow", () => {
  const rules = [
    parseRuleFile("allow-git", file("effect: allow\ntool: bash\ncommand: git status, git push origin main, git push --force origin main")).rule!,
    parseRuleFile("ask-push", file("effect: ask\ntool: bash\ncommand: git push")).rule!,
    parseRuleFile("deny-force", file("effect: deny\ntool: bash\ncommand: git push --force")).rule!,
  ];
  assert.equal(decidingRule(rules, "bash", { command: "git status" })?.id, "allow-git");
  assert.equal(decidingRule(rules, "bash", { command: "git push origin main" })?.id, "ask-push");
  assert.equal(decidingRule(rules, "bash", { command: "git push --force origin main" })?.id, "deny-force");
  assert.equal(decidingRule(rules, "bash", { command: "ls" }), undefined);
  assert.deepEqual(renderRulesForReview(rules.slice(0, 1)), ["[allow-git] (allow) Because we said so."]);
});

test("the store reads a directory, reports what it ignored, and tells its listener when the set changed", () => {
  const dir = tempDir("agentbox-rules-");
  try {
    const changes: { hash: string; ids: string[] }[] = [];
    writeFileSync(join(dir, "a.md"), file("effect: allow\ntool: bash\ncommand: ls"));
    writeFileSync(join(dir, "broken.md"), "not a rule");
    writeFileSync(join(dir, "notes.txt"), "ignored by extension");
    const store = new RuleStore(dir, change => changes.push({ hash: change.hash, ids: change.ids }));
    assert.deepEqual(store.list().map(r => r.id), ["a"]);
    assert.deepEqual(store.ignored().map(p => p.id), ["broken"]);
    assert.equal(changes.length, 1);
    store.reload();
    assert.equal(changes.length, 1, "an unchanged set is not announced again");
    writeFileSync(join(dir, "b.md"), file("effect: deny\ntool: *\ncommand: rm -rf"));
    store.reload();
    assert.equal(changes.length, 2);
    assert.deepEqual(changes[1]?.ids, ["a", "b"]);
    assert.equal(store.decide("bash", { command: "rm -rf /tmp/x" })?.effect, "deny");
    const empty = new RuleStore(join(dir, "nope"));
    assert.deepEqual(empty.list(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a rule can be written about one person, and an unattributed turn never inherits it (INV-156)", () => {
  // The scene: Chris pre-authorises his own routine push. Mia's identical command still
  // asks, and the nightly routine — which nobody drove — asks too, because a standing
  // allowance a person gave is not the machine's to pick up when it acts on its own.
  const { rule: mine } = parseRuleFile("chris-push", [
    "---",
    "name: chris pushes his own branches",
    "effect: allow",
    "tool: bash",
    "command: git push origin HEAD",
    "principal: Chris",
    "---",
    "Chris pushes feature branches all day; asking each time teaches him to click yes without reading.",
  ].join("\n"));
  assert.ok(mine);
  assert.deepEqual(mine.principals, ["Chris"]);

  const input = { command: "git push origin HEAD" };
  assert.equal(ruleMatches(mine, "bash", input, { name: "Chris" }), false);
  assert.equal(ruleMatches(mine, "bash", input, { id: "p-chris", name: "chris" }), false, "a caller cannot supply the binding");
  assert.equal(ruleMatches(mine, "bash", input, { name: "Mia" }), false, "somebody else's identical command still asks");
  assert.equal(ruleMatches(mine, "bash", input, undefined), false, "a schedule, a webhook or a restart inherits nothing");
  assert.equal(ruleMatches(mine, "bash", { command: "git tag v1" }, { name: "Chris" }), false, "and it is still about the command");

  // Matching by id, for a rule written where names are not stable.
  const { rule: byId } = parseRuleFile("by-id", ["---", "effect: allow", "tool: bash", "principal: p-chris", "---", "The same, keyed by id."].join("\n"));
  assert.ok(byId);
  assert.equal(ruleMatches(byId, "bash", input, { id: "p-chris" }), true);
  assert.equal(ruleMatches(byId, "bash", input, { id: "p-mia", name: "Mia" }), false);

  // A rule with nobody named is everyone's, as every rule written before this was.
  const { rule: everyones } = parseRuleFile("everyone", ["---", "effect: allow", "tool: bash", "command: git push origin HEAD", "---", "Anyone here may push."].join("\n"));
  assert.ok(everyones);
  assert.deepEqual(everyones.principals, []);
  assert.equal(ruleMatches(everyones, "bash", input, undefined), true);
  assert.equal(ruleMatches(everyones, "bash", input, { name: "Mia" }), true);

  // Severity still decides between two matching rules, and the reviewer's line says whose.
  const { rule: refuse } = parseRuleFile("never-force", ["---", "effect: deny", "tool: bash", "command: git push --force", "---", "Never force-push here."].join("\n"));
  assert.ok(refuse);
  const chosen = decidingRule([mine, refuse], "bash", { command: "git push --force origin main" }, { name: "Chris" });
  assert.equal(chosen?.id, "never-force", "a deny outranks a person's own allowance");
  assert.deepEqual(renderRulesForReview([mine, everyones]), [
    "[chris-push] (allow for Chris) Chris pushes feature branches all day; asking each time teaches him to click yes without reading.",
    "[everyone] (allow) Anyone here may push.",
  ]);
});

test("a rule can be written about one agent's calls, and a call nobody named never matches it (INV-1664)", () => {
  // The scene: the operator wants Nova — the one that writes to customers — to ask before any
  // shell command, and nobody else. Rex's identical command runs as before.
  const { rule } = parseRuleFile("nova-shell", ["---", "effect: ask", "tool: bash", "agent: Nova", "---", "Nova's shell commands are reviewed."].join("\n"));
  assert.ok(rule);
  assert.deepEqual(rule.agents, ["Nova"]);
  const input = { command: "ls" };
  assert.equal(ruleMatches(rule, "bash", input, { agentId: "a-1", agentName: "nova" }), true, "by name, whatever its case");
  assert.equal(ruleMatches(rule, "bash", input, { agentId: "a-2", agentName: "Rex" }), false, "another agent's call is not Nova's");
  assert.equal(ruleMatches(rule, "bash", input, { name: "Chris" }), false, "a call no agent is named on matches nothing");
  assert.equal(ruleMatches(rule, "read_file", input, { agentName: "Nova" }), false, "and it is still about the tool");
  const { rule: byId } = parseRuleFile("by-id", ["---", "effect: deny", "agent: a-1", "---", "Nothing for this one."].join("\n"));
  assert.ok(byId);
  assert.equal(ruleMatches(byId, "anything", {}, { agentId: "a-1" }), true, "an agent matcher alone is a matcher");
  assert.match(renderRulesForReview([rule])[0]!, /\(ask on Nova's calls\)/);
  // The store decides an agent's own setting with the operator's rules, strictest first.
  const agentAsk = { ...rule, id: "agent:Nova/bash", source: "agent" as const, agents: ["a-1"] };
  const operatorAllow = parseRuleFile("shell-ok", ["---", "effect: allow", "tool: bash", "---", "Shell is routine."].join("\n")).rule!;
  assert.equal(decidingRule([operatorAllow, agentAsk], "bash", input, { agentId: "a-1" })?.id, "agent:Nova/bash", "the agent's ask tightens an operator's allow");
});

test("the grammar's example parses, and every key the grammar lists reaches the rule it fills (INV-1660)", async () => {
  const { RULE_EXAMPLE, RULE_FIELDS } = await import("./rules-grammar.ts");
  const { rule, problem } = parseRuleFile("example", RULE_EXAMPLE);
  assert.equal(problem, undefined);
  for (const field of RULE_FIELDS) {
    const value = rule![field.target];
    assert.ok(Array.isArray(value) ? value.length > 0 : value !== undefined && value !== "example", `${field.key}: is written in the example and read by the parser`);
    for (const alias of field.aliases) {
      const spelled = parseRuleFile("alias", `---\neffect: deny\n${alias}: ${field.example}\n---\nAn alias.`).rule!;
      if (field.list) assert.deepEqual(spelled[field.target], rule![field.target], `${alias} is ${field.key}`);
    }
  }
});

test("a unique operator name binds once to its registered id, surviving renames and restart", () => {
  const dir = tempDir("rule-subjects-");
  writeFileSync(join(dir,"named.md"),file("effect: allow\nagent: mia\nprincipal: chris"));
  const roster = {agents: [{id: "a1",name: "Mia"}], principals: [{id:"p1",name:"Chris"}]};
  const load = () => new RuleStore(dir, undefined, undefined, () => roster);
  const call = (store:RuleStore, agentId:string, id:string) => store.decide("bash", {}, {agentId, id, name:"Chris", agentName:"Mia"});
  assert.equal(call(load(),"a1","p1")?.effect, "allow");
  roster.agents = [{id:"a2",name:"Mia"}];
  roster.principals = [{id:"p2",name:"Chris"}];
  const restarted = load();
  assert.equal(call(restarted,"a1","p1")?.effect,"allow");
  assert.equal(call(restarted,"a2","p1"),undefined);
  assert.equal(call(restarted,"a1","p2"),undefined);
  assert.equal(call(restarted,"A1","p1"),undefined);
});

test("ambiguous aliases never become authority after a rename. Explicit ids remain usable", () => {
  const dir = tempDir("rule-collision-");
  const path = join(dir,"named.md");
  writeFileSync(path,file("effect: allow\nagent: Nova"));
  const agents = [{id:"a1",name:"Nova"},{id:"a2",name:"NOVA"}];
  const store = new RuleStore(dir, undefined, undefined, () => ({agents,principals:[]}));
  assert.equal(store.ignored().length,1);
  agents.pop();
  store.reload();
  assert.equal(store.decide("bash", {}, {agentId:"a1"}),undefined);
  writeFileSync(path,file("effect: allow\nagent: a1"));
  store.reload();
  assert.equal(store.decide("bash", {}, {agentId:"a1"})?.effect,"allow");
  assert.equal(store.decide("bash", {}, {agentId:"a2", agentName:"a1"}),undefined);
});

test("operator resource allowances require a consumed resource field", () => {
  const url = parseRuleFile("site", file("effect: allow\nhost: example.com")).rule!;
  const path = parseRuleFile("file", file("effect: allow\npath: /data")).rule!;
  const input = {url:"https://example.com", path:"/data/file"};
  assert.equal(ruleMatches(url,"WebFetch",input),true);
  assert.equal(ruleMatches(path,"write_file",input),true);
  for (const rule of [url,path]) {
    for (const tool of ["bash","connector_request","future"]) assert.equal(ruleMatches(rule,tool,input),false);
    for (const tool of ["WebFetch","write_file"]) assert.equal(ruleMatches(rule,tool,input,{ external:true }),false);
  }
  assert.equal(ruleMatches(path,"write_file",{path:"relative/file"}),false);
  assert.equal(ruleMatches(path,"write_file",{path:"/data/../secret"}),false);
});

test("container home rules use the execution home and never treat a literal tilde as permission", () => {
  const rule = parseRuleFile("files", file("effect: deny\npath: ~/.ssh")).rule!;
  const input = {path:"/home/box/.ssh/key"};
  assert.equal(ruleMatches(rule,"read_file",input,{onHostBox:false}),true);
  assert.equal(ruleMatches({...rule,effect:"allow"},"read_file",{path:"~/.ssh/key"},{onHostBox:false}),false);
});

test("operator allowances cover complete literal commands, compound restrictions remain in force", () => {
  const rule = (effect: string, command = "npm test") => parseRuleFile("test", file("effect: " + effect + "\ntool: bash\ncommand: " + command)).rule!;
  for (const command of ["npm test", "npm test -- --watch=false", "git status", "new-tool check item"]) {
    const grant = rule("allow", command);
    assert.ok(ruleMatches(grant, "bash", { command }));
    assert.equal(ruleMatches(grant, "bash", { command }, { external: true }), false);
    assert.equal(ruleMatches({ ...grant, tools: [] }, "Tell", { command }), false);
    assert.equal(ruleMatches(grant, "bash", { command: command + " more" }), false);
  }
  for (const [configured, command] of [
    ["find .", "find . -delete"], ["git log", "git log --output=out"],
    ["env", "env helper"], ["xargs", "xargs helper"], ["sh", "sh script"],
    ["npm test", "npm test -- --reporter=./x"],
  ] as const) assert.equal(ruleMatches(rule("allow", configured), "bash", { command }), false);
  for (const tail of ["ing", " && other", ";other", " | other", " $(other)", " `other`", " > out", "\nother", " *"]) {
    const command = "npm test" + tail;
    assert.equal(ruleMatches(rule("allow"), "bash", { command }), false, tail);
    for (const effect of ["ask", "deny"]) assert.ok(ruleMatches(rule(effect), "bash", { command }));
  }
  for (const invalid of ["npm test && other", "npm test, npm test | other", "", ","]) {
    assert.ok(parseRuleFile("bad", file("effect: allow\ntool: bash\ncommand: " + invalid)).problem);
  }
});

test("an absent agent ID cannot grant a rule to an agent wearing the ID as a label", () => {
  const dir = tempDir("rule-id-");
  const deleted = "12345678-1234-1234-1234-123456789abc";
  writeFileSync(join(dir, "named.md"), file("effect: allow\nagent: " + deleted));
  const store = new RuleStore(dir, undefined, undefined, () => ({ agents: [{ id: "other", name: deleted }], principals: [] }));
  assert.equal(store.ignored().length, 1);
  assert.equal(store.decide("bash", {}, { agentId: "other", agentName: deleted }), undefined);
});
