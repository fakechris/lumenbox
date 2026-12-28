/**
 * Settings → 本机 on the rebuilt page (INV-2393), in its two situations. At the Mac, in the app: the switch, each
 * connected folder with its mode, Allow changes asked once in place, Disconnect, and Connect a folder… which hands the
 * app an agent and the picker's words — never a path. Anywhere else (a browser, a phone): the same list with nothing
 * to press, whether the computer is online and when it last was, and where connecting is possible. What the app and
 * the server do with each request is this-computer-app.test.ts's and this-computer-routes.test.ts's.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { PAGE_READ_JS } from "./page-read.ts";
import { NEXT_SET_THIS_COMPUTER_JS } from "./next-set-this-computer-ui.ts";
import { tr } from "../i18n/messages.ts";

class Node {
  children: Node[] = [];
  handlers = new Map<string, () => void>();
  attrs = new Map<string, string>();
  disabled = false;
  value = "";
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(name: string, run: () => void) { this.handlers.set(name, run); }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).join(" "); }
  buttons(words: string): Node[] { return this.all().filter(node => node.tag === "button" && node.textContent === words); }
  press(words: string, nth = 0) { const found = this.buttons(words); assert.ok(found[nth], `a button "${words}"`); found[nth]!.handlers.get("click")!(); }
}

const t = (key: string, args?: Record<string, unknown>) => tr(key, "en", args as Record<string, string>);
const GRANTS = [
  { id: "g1", agentId: "ada", agentName: "Ada", name: "projectA", display: "~/Projects/projectA", mode: "rw" },
  { id: "g2", agentId: "ada", agentName: "Ada", name: "contracts", display: "~/Documents/contracts", mode: "ro" },
  { id: "g3", agentId: "bob", agentName: "Bob", name: "assets", display: "~/Desktop/assets", mode: "ro" },
];
const VIEW = { available: true, enabled: true, computerName: "Chris's MacBook Pro", online: true, lastOnlineAt: "2026-11-30T10:00:00Z", daemon: { state: "running" }, grants: GRANTS, secretPatterns: [".env"] };

function page(input: { atTheMac: boolean; view?: Record<string, unknown> }) {
  const calls: unknown[][] = [];
  let answer: Record<string, unknown> = { ...VIEW };
  const shell = {
    setEnabled: (on: boolean) => { calls.push(["setEnabled", on]); return Promise.resolve(answer); },
    setMode: (id: string, mode: string) => { calls.push(["setMode", id, mode]); return Promise.resolve(answer); },
    disconnect: (id: string) => { calls.push(["disconnect", id]); return Promise.resolve(answer); },
    connect: (agentId: string, labels: Record<string, string>) => { calls.push(["connect", agentId, labels]); return Promise.resolve(answer); },
  };
  let view = new Node("main");
  const context = vm.createContext({
    window: { lumenboxShell: input.atTheMac ? { thisComputer: shell } : {} },
    document: { createTextNode: (text: string) => new Node("#text", "", text) },
    next: { view: "settings", agents: { ada: { name: "Ada" }, bob: { name: "Bob" } } }, settings: { pane: "machine" },
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t, agoText: (iso: string) => `since ${iso}`,
    selectOf: (rows: string[][], chosen: string) => { const select = new Node("select"); select.value = chosen; for (const row of rows) select.appendChild(new Node("option", "", row[1])); return select; },
    appShell: () => ({}), machineUseBlock: () => {},
    getJson: (path: string) => { calls.push(["get", path]); return Promise.resolve(structuredClone(input.view ?? VIEW)); },
    render: () => { view = new Node("main"); vm.runInContext("renderMachinePane(view)", Object.assign(context, { view })); },
  });
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_THIS_COMPUTER_JS, context);
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  return { calls, settle, view: () => view, draw: () => vm.runInContext("render()", context), answering(next: Record<string, unknown>) { answer = next; } };
}

test("at the Mac: the switch, every folder with its agent and mode, and the changes go to the app — allowing changes is asked once in place, and connecting names an agent, never a path", async () => {
  const at = page({ atTheMac: true });
  at.draw(); await at.settle();
  const shown = at.view();
  assert.match(shown.text(), /Let agents use this computer/);
  assert.match(shown.text(), /This computer's name: Chris's MacBook Pro\./);
  const flip = shown.all().find(node => node.attrs.get("role") === "switch")!;
  assert.equal(flip.attrs.get("aria-checked"), "true");
  for (const words of ["projectA", "~/Projects/projectA", "for Ada", "Can change", "contracts", "Read-only", "assets", "for Bob"]) assert.match(shown.text(), new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(shown.text(), /Each folder is for one agent/);
  assert.match(shown.text(), /Agents do not read \.env files, keys or certificates/);
  assert.match(shown.text(), /Routines never run commands on this computer/);
  assert.equal(shown.buttons(t("ui.tc.disconnect")).length, 3);

  shown.press(t("ui.tc.allow"));
  assert.equal(at.calls.filter(call => call[0] === "setMode").length, 0, "Allow changes asks first; nothing is sent yet");
  assert.match(at.view().text(), /Let Ada create and change files in "contracts"\? It still asks you every time before it overwrites or deletes a file\./);
  at.view().press(t("ui.tc.cancel"));
  assert.doesNotMatch(at.view().text(), /create and change files/);
  at.view().press(t("ui.tc.allow"));
  at.view().press(t("ui.tc.allow"), 1);
  await at.settle();
  assert.deepEqual(at.calls.at(-1), ["setMode", "g2", "rw"]);

  at.view().press(t("ui.tc.readOnly"));
  await at.settle();
  assert.deepEqual(at.calls.at(-1), ["setMode", "g1", "ro"], "back to read-only needs no question");

  at.view().press(t("ui.tc.disconnect"), 2);
  await at.settle();
  assert.deepEqual(at.calls.at(-1), ["disconnect", "g3"]);
  assert.match(at.view().text(), /Disconnected "assets"\. The folder and its files are still on your Mac\./);

  const pick = at.view().all().find(node => node.tag === "select")!;
  assert.equal(pick.value, "");
  assert.equal(at.view().buttons(t("ui.tc.connect"))[0]!.disabled, true);
  at.view().press(t("ui.tc.connect"));
  assert.equal(at.calls.some(call => call[0] === "connect"), false);
  pick.value = "ada";
  pick.handlers.get("change")!();
  assert.equal(at.view().buttons(t("ui.tc.connect"))[0]!.disabled, false);
  at.view().press(t("ui.tc.connect"));
  await at.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(at.calls.at(-1))), ["connect", "ada", { message: "Choose a folder Ada may read", button: "Connect" }], "an agent and the picker's words; the path is the picker's");

  at.answering({ error: "this-computer-home", message: "Your whole home folder cannot be connected. Choose a folder inside it." });
  at.view().press(t("ui.tc.connect"));
  await at.settle();
  assert.match(at.view().text(), /Not done: Your whole home folder cannot be connected/, "a refusal is said in the server's words");

  at.view().all().find(node => node.attrs.get("role") === "switch")!.handlers.get("click")!();
  await at.settle();
  assert.deepEqual(at.calls.at(-1), ["setEnabled", false]);
});

test("at the Mac, a daemon that will not start is said with its reason, not hidden", async () => {
  const at = page({ atTheMac: true, view: { ...VIEW, online: false, daemon: { state: "failed", reason: "it stopped 6 times in a row" } } });
  at.draw(); await at.settle();
  assert.match(at.view().text(), /It did not start: it stopped 6 times in a row\. Turning this switch off and on, or opening the app again, tries again\./);
});

test("anywhere else: the list with nothing to press, whether the computer is online and when it last was, and where connecting is possible", async () => {
  const online = page({ atTheMac: false });
  online.draw(); await online.settle();
  const shown = online.view();
  assert.equal(shown.all().filter(node => node.tag === "button").length, 0, "no switch, no Disconnect, no Connect: the list changes only at the Mac");
  assert.equal(shown.all().filter(node => node.attrs.get("role") === "switch").length, 0);
  assert.match(shown.text(), /Chris's MacBook Pro is online\./);
  assert.match(shown.text(), /Connecting folders, allowing changes and this switch are only in the LumenBox app on Chris's MacBook Pro\./);
  assert.match(shown.text(), /projectA/);

  const offline = page({ atTheMac: false, view: { ...VIEW, online: false } });
  offline.draw(); await offline.settle();
  assert.match(offline.view().text(), /Chris's MacBook Pro is not online\. Last online: since 2026-11-30T10:00:00Z\./);
  const off = page({ atTheMac: false, view: { ...VIEW, enabled: false, online: false } });
  off.draw(); await off.settle();
  assert.match(off.view().text(), /"Let agents use this computer" is off on Chris's MacBook Pro\./);
  const unnamed = page({ atTheMac: false, view: { ...VIEW, computerName: null, online: false, lastOnlineAt: null, grants: [] } });
  unnamed.draw(); await unnamed.settle();
  assert.match(unnamed.view().text(), /the Mac with the LumenBox app is not online\./);
  assert.match(unnamed.view().text(), /No folder is connected yet\./);
});
