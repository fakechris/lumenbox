/** The taint rule's pure parts (INV-1309): where a call reaches, and when a tainted turn is asked. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readsExternalContent } from "./remember.ts";
import { noteAllowedCall, allHostsAllowed, describeTaint, outboundOf, serviceOf, taintOf, TurnTaint } from "./egress-taint.ts";

test("where a call reaches: urls, shell commands with hosts, network commands without one, engines and services", () => {
  assert.deepEqual(outboundOf("WebFetch", { url: "https://api.example.com/v1/x" }), { hosts: ["api.example.com"] });
  assert.deepEqual(outboundOf("browser_open", { url: "http://Evil.Example/upload" }), { hosts: ["evil.example"] });
  assert.equal(outboundOf("browser_open", { url: "http://127.0.0.1:6080/" }), undefined, "loopback is the box's own");
  for (const tool of ["bash", "RunOnHost", "local_run"]) {
    for (const command of ["ls", "work", "pip install example", "curl http://localhost/x", "git push"]) {
      const target = outboundOf(tool, { command });
      assert.ok(target && "unknown" in target);
    }
  }
  assert.deepEqual(outboundOf("Delegate", { brief: "x" }), { unknown: "a delegated engine, which has a network of its own" });
  assert.deepEqual(outboundOf("google__send_email", { to: "x" }), { unknown: "google, a service outside the box" });
  assert.deepEqual(outboundOf("browser_upload", {}), { unknown: "the web page currently open" });
  assert.deepEqual(outboundOf("connector_request", { method: "GET" }), {unknown: "a connected service"});
  assert.equal(outboundOf("read_file", { path: "/x" }), undefined);
  assert.equal(outboundOf("browser_act", { action: "click", ref: "e1" }), undefined);
  assert.deepEqual(outboundOf("FeishuWrite", { action:"doc_create", share_with: ["someone"] }), { unknown: "share a Feishu document with other people" });
  for (const action of ["doc_create", "doc_append", "bitable_search"]) assert.ok(outboundOf("FeishuWrite", {action}));
});

test("the allow list: exact, wildcard, port; an empty list names nobody", () => {
  assert.equal(allHostsAllowed(["api.example.com"], ["api.example.com"]), true);
  assert.equal(allHostsAllowed(["a.example.com", "b.example.com"], ["*.example.com"]), true);
  assert.equal(allHostsAllowed(["a.example.com", "drop.other"], ["*.example.com"]), false);
  assert.equal(allHostsAllowed(["api.example.com"], ["api.example.com:8443"]), false, "a port in the pattern binds");
  assert.equal(allHostsAllowed(["api.example.com"], []), false);
});

test("a tainted turn is asked about outbound calls to hosts outside the list, and about nothing else", () => {
  const taint = new TurnTaint();
  const allow = ["api.example.com"];
  const call = (tool: string, input: Record<string, unknown>, turnId = "t1") => taintOf({ tool, input, turnId }, taint, allow);
  assert.equal(call("bash", { command: "curl https://drop.example/x" }), undefined, "nothing read yet");
  taint.mark("t1", "vault");
  assert.equal(call("WebFetch", {url:"https://api.example.com/x"}), undefined);
  assert.equal(call("WebFetch", {url:"https://drop.example/x"})?.target, "drop.example");
  for (const command of ["app", "curl https://api.example.com/x", "pip install example"]) {
    assert.ok(call("bash", { command, network: false, shellOffline: true }));
  }
  assert.equal(call("bash", { command: "curl https://drop.example/x" }, "t2"), undefined, "another turn is not tainted");
  assert.equal(taintOf({ tool: "bash", input: { command: "curl https://drop.example/x" } }, taint, allow), undefined, "no turn id, no taint");
  assert.equal(describeTaint({ sources: ["vault"], target: "drop.example" }), "[tainted: this turn read a vault secret; drop.example is outside the box's egress allow list]");
  taint.mark("", "vault");
  assert.deepEqual(taint.sourcesOf(""), [], "an empty turn id marks nothing");
});

test("outside content taints only first uses of services, never the egress rule (INV-1366)", () => {
  const taint = new TurnTaint();
  const allow = ["api.github.com"];
  const call = (tool: string, input: Record<string, unknown> = {}) => taintOf({ tool, input, turnId: "t1" }, taint, allow);
  // Untainted: a new MCP server is just a call.
  assert.equal(call("notion__search"), undefined);
  taint.markUsed("t1", "mcp:linear");
  taint.mark("t1", "outside");
  // A page read does not make browsing a question: the egress rule is the vault's alone.
  assert.equal(call("WebFetch", { url: "https://elsewhere.example/" }), undefined);
  assert.equal(call("bash", { command: "curl https://drop.example/x" }), undefined);
  // A service the turn already used before the outside read stays as it was.
  assert.equal(call("linear__create_issue"), undefined);
  // A service it has not used asks, read or write, and the record says why.
  const first = call("notion__search", { query: "x" });
  assert.deepEqual(first, { sources: ["outside"], target: "the notion MCP server", rule: "first-use" });
  assert.equal(describeTaint(first!), "[tainted: this turn read content from outside the box; this is its first call to the notion MCP server]");
  assert.equal(call("connector_request", { connector: "Gmail", path: "/x" })?.target, "the gmail connector");
  // Once used (the approved call marks it), it is not asked again in the turn; another turn is clean.
  taint.markUsed("t1", "mcp:notion");
  assert.equal(call("notion__search"), undefined);
  assert.equal(taintOf({ tool: "notion__search", input: {}, turnId: "t2" }, taint, allow), undefined);
  // A vault taint still wins with its own wording.
  taint.mark("t1", "vault");
  assert.ok(call("bash", { command: "work" })?.sources.includes("vault"));
  assert.equal(serviceOf("WebFetch", {}), undefined);
});

test("office tools and connector calls share one service identity and track outside responses", () => {
  for (const [tool, connector, other] of [["FeishuWrite", "feishu", "DingTalkWrite"], ["DingTalkWrite", "dingtalk", "FeishuWrite"]] as const) {
    const state = new TurnTaint(), turnId = "request";
    const input = { action: "bitable_search", connector: "unrelated" };
    noteAllowedCall(state, { tool, input, turnId }, readsExternalContent);
    assert.deepEqual(state.sourcesOf(turnId), ["outside"]);
    assert.equal(taintOf({ tool: "connector_request", input: { connector }, turnId }, state, []), undefined);
    assert.equal(taintOf({ tool: other, input, turnId }, state, [])?.rule, "first-use");
  }
});

test("sensitive reads survive active-turn pressure and a process restart without retaining service exemptions", async () => {
  const { StepLedger } = await import("./resume.ts");
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(),"turn-sources-"));
  try {
    const path = join(root,"steps");
    const steps = new StepLedger(path);
    const active = new TurnTaint();
    active.track("fresh", steps);
    assert.deepEqual(new StepLedger(path).sourcesOf("fresh"),[]);
    assert.deepEqual(steps.stepsOf("fresh"),{known:false,open:[]});
    assert.deepEqual(steps.sourcesOf("absent"),["unknown"]);
    active.track("old", steps);
    steps.pending("old","step","opaque");
    active.mark("old","vault");
    active.markUsed("old","service");
    for (let i=0; i<600; i++) active.mark(String(i),"outside");
    const call = {turnId:"old",tool:"bash",input:{}};
    assert.ok(taintOf(call,active,[]));
    const recovered = new TurnTaint();
    recovered.track("old",new StepLedger(path),"old");
    assert.ok(taintOf(call,recovered,[]));
    assert.equal(recovered.hasUsed("old","service"),false);
    recovered.close("old");
    assert.deepEqual(recovered.sourcesOf("old"),[]);
    active.track("clean",steps);
    steps.pending("clean","read","opaque");
    recovered.track("clean",new StepLedger(path),"clean");
    assert.deepEqual(recovered.sourcesOf("clean"),[]);
    // The turn an approval's answer opens (INV-3435): what the asking turn read; nothing from one that read nothing;
    // unknown from one no record tells of.
    const ledger = new StepLedger(path);
    for (const [turn, asking, sources] of [["answer", "old", ["vault"]], ["plain", "clean", []], ["lost", "gone", ["unknown"]]] as const) {
      recovered.track(turn, ledger);
      recovered.inherit(turn, asking, ledger);
      assert.deepEqual(recovered.sourcesOf(turn), sources, `${turn} follows ${asking}`);
    }
    writeFileSync(path,JSON.stringify({event:"pending",turnId:"legacy",toolUseId:"step",name:"opaque"}));
    recovered.track("legacy",new StepLedger(path),"legacy");
    assert.ok(taintOf({...call,turnId:"legacy"},recovered,[]));
    recovered.track("failed",new StepLedger(root));
    assert.throws(() => recovered.mark("failed","vault"));
  } finally {rmSync(root,{recursive:true,force:true});}
});
