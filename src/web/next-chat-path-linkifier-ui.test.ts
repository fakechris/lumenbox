import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { NEXT_CHAT_PATH_LINKIFIER_JS } from "./next-chat-path-linkifier-ui.ts";

class FakeNode {
  nodeType: number;
  tagName: string;
  nodeValue: string | null;
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  isConnected = true;
  className = "";
  href = "";
  attributes: Record<string, string> = {};
  listeners = new Map<string, (event: { preventDefault(): void }) => void>();

  constructor(tag: string, value = "") {
    this.nodeType = tag === "#text" ? 3 : tag === "#fragment" ? 11 : 1;
    this.tagName = tag === "#text" || tag === "#fragment" ? "" : tag.toUpperCase();
    this.nodeValue = this.nodeType === 3 ? value : null;
  }

  appendChild(child: FakeNode): FakeNode {
    if (child.nodeType === 11) {
      for (const nested of [...child.childNodes]) this.appendChild(nested);
      child.childNodes = [];
      return child;
    }
    child.parentNode = this; child.isConnected = this.isConnected;
    this.childNodes.push(child);
    return child;
  }

  replaceChild(replacement: FakeNode, old: FakeNode): FakeNode {
    const index = this.childNodes.indexOf(old);
    assert.notEqual(index, -1);
    old.parentNode = null; old.isConnected = false;
    const replacements = replacement.nodeType === 11 ? replacement.childNodes : [replacement];
    for (const child of replacements) { child.parentNode = this; child.isConnected = this.isConnected; }
    this.childNodes.splice(index, 1, ...replacements);
    if (replacement.nodeType === 11) replacement.childNodes = [];
    return old;
  }

  setAttribute(name: string, value: string): void { this.attributes[name] = value; }
  addEventListener(name: string, listener: (event: { preventDefault(): void }) => void): void { this.listeners.set(name, listener); }
  click(): boolean {
    let prevented = false;
    this.listeners.get("click")?.({ preventDefault: () => { prevented = true; } });
    return prevented;
  }
  get textContent(): string { return this.nodeType === 3 ? this.nodeValue ?? "" : this.childNodes.map(child => child.textContent).join(""); }
  set textContent(value: string) { this.childNodes = []; this.appendChild(new FakeNode("#text", value)); }
}

const text = (value: string): FakeNode => new FakeNode("#text", value);
const element = (tag: string, ...children: FakeNode[]): FakeNode => {
  const node = new FakeNode(tag);
  for (const child of children) node.appendChild(child);
  return node;
};
const descendants = (node: FakeNode): FakeNode[] => [node, ...node.childNodes.flatMap(descendants)];
const settle = () => new Promise(resolve => setImmediate(resolve));

test("links only the active box workspace in prose and inline code, leaving links, fences and other roots alone", async () => {
  const requests: string[] = [], opened: string[] = [];
  const roots: Record<string, string> = { personal: "/home/box/work", host: "/home/box/work/examples", short: "/work" };
  const context = vm.createContext({
    document: {
      createDocumentFragment: () => new FakeNode("#fragment"),
      createTextNode: (value: string) => text(value),
      createElement: (tag: string) => new FakeNode(tag),
    },
    getJson: (url: string) => { requests.push(url); const box = new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("boxId") ?? ""; return Promise.resolve({ root: roots[box] }); },
    next: { agents: { ada: { boxId: "personal" }, host: { boxId: "host" }, short: { boxId: "short" } } },
    chat: { agentId: "ada" },
    openSandboxFile: (path: string) => { opened.push(path); return true; },
  });
  vm.runInContext(NEXT_CHAT_PATH_LINKIFIER_JS, context);

  const ordinary = element("div", text("An ordinary reply with no workspace path."));
  vm.runInContext("linkifyWorkspacePaths(ordinary, 'personal')", Object.assign(context, { ordinary }));
  await settle();
  assert.deepEqual(requests, [], "ordinary chat text does not request a workspace root");

  const command = element("div", element("code", text("cat /work/a.md | head")));
  vm.runInContext("chat.agentId = 'short'; linkifyWorkspacePaths(command, 'short')", Object.assign(context, { command }));
  await settle();
  assert.equal(descendants(command).some(node => node.className === "workspace-file-path"), false);
  assert.equal(command.textContent, "cat /work/a.md | head");
  assert.deepEqual(requests, [], "command-prefixed code stays plain");

  const leadingSpace = element("div", element("code", text("/work/ report.md")));
  vm.runInContext("chat.agentId = 'short'; linkifyWorkspacePaths(leadingSpace, 'short')", Object.assign(context, { leadingSpace }));
  await settle();
  assert.deepEqual(descendants(leadingSpace).filter(node => node.className === "workspace-file-path").map(node => node.textContent), ["/work/ report.md"]);
  vm.runInContext("chat.agentId = 'ada'", context);

  const external = element("a", text("https://example.test/report"));
  external.href = "https://example.test/report";
  const spacedPath = "/home/box/work/examples/demo/annual.v2 report (draft 47).md";
  const literalPipe = "/home/box/work/Sales | Support.md";
  const literalAnd = "/home/box/work/Research && Design.md";
  const trailingSpaceDirectory = "/home/box/work/folder /report.md";
  const punctuationPath = "/home/box/work/[Sales, Support (draft.md";
  const differentRootText = "/home/box/work/a.md /outside/file";
  const sameRootPaths = "/home/box/work/README /home/box/work/LICENSE";
  const commaSeparatedWithSpace = ["/home/box/work/comma space first.md", "/home/box/work/comma space second.md"];
  const commaSeparatedWithoutSpace = ["/home/box/work/comma-tight-first.md", "/home/box/work/comma-tight-second.md"];
  const commaSpaceFilename = "/home/box/work/report, draft.md";
  const commaFilename = "/home/box/work/a,b.md";
  const commaTargets = [...commaSeparatedWithSpace, ...commaSeparatedWithoutSpace, commaSpaceFilename, commaFilename];
  const target = element("div",
    text("Read /home/box/work/examples/demo/report.md, then /home/box/work/examples/demo/summary.md， not relative/report.md."),
    text(" Inline `/home/box/work/examples/demo/report.md`, fenced:\n```\n/home/box/work/examples/demo/report.md\n```\n"),
    text(" Rejected: /home/box/work/../outside.md, /home/box/work//../outside.md, /home/box/work/examples/./demo/report.md, /home/box/work/examples//demo/report.md."),
    element("code", text("/home/box/work/examples/demo/report.md")),
    element("code", text(literalPipe)),
    element("code", text(literalAnd)),
    element("code", text(trailingSpaceDirectory)),
    element("code", text(punctuationPath)),
    element("code", text(differentRootText)),
    element("code", text("/home/box/work/../outside.md")),
    element("code", text(sameRootPaths)),
    element("code", text(spacedPath)),
    element("code", text(commaSeparatedWithSpace[0] + ", " + commaSeparatedWithSpace[1])),
    element("code", text(commaSeparatedWithoutSpace[0] + "," + commaSeparatedWithoutSpace[1])),
    element("code", text(commaSpaceFilename)),
    element("code", text(commaFilename)),
    external,
    element("pre", element("code", text("/home/box/work/examples/demo/report.md"))),
  );
  vm.runInContext("linkifyWorkspacePaths(target, 'personal')", Object.assign(context, { target }));
  await settle();

  const paths = descendants(target).filter(node => node.className === "workspace-file-path");
  assert.deepEqual(paths.map(node => node.textContent), [
    "/home/box/work/examples/demo/report.md",
    "/home/box/work/examples/demo/summary.md",
    "/home/box/work/examples/demo/report.md",
    "/home/box/work/examples/demo/report.md",
    literalPipe,
    literalAnd,
    trailingSpaceDirectory,
    punctuationPath,
    differentRootText,
    "/home/box/work/README",
    "/home/box/work/LICENSE",
    spacedPath,
    ...commaTargets,
  ]);
  assert.match(target.textContent, /summary\.md， not relative\/report\.md/);
  assert.ok(target.textContent.includes("```\n/home/box/work/examples/demo/report.md\n```"));
  assert.equal(descendants(target).find(node => node.tagName === "A" && node.href === "https://example.test/report")?.textContent, "https://example.test/report");
  assert.equal(descendants(target).filter(node => node.tagName === "PRE").flatMap(descendants).some(node => node.className === "workspace-file-path"), false);
  assert.deepEqual(requests.sort(), ["/api/files?boxId=personal", "/api/files?boxId=short"]);
  assert.equal(paths[0]!.click(), true);
  assert.ok(target.textContent.includes("/outside/file"));
  assert.equal(paths[9]!.click(), true);
  assert.equal(paths[10]!.click(), true);
  assert.equal(paths[11]!.click(), true);
  for (const path of commaTargets) {
    const link = paths.find(node => node.textContent === path);
    assert.ok(link, "comma path is a separate link: " + path);
    assert.equal(link.click(), true);
  }
  assert.deepEqual(opened, ["/home/box/work/examples/demo/report.md", "/home/box/work/README", "/home/box/work/LICENSE", spacedPath, ...commaTargets]);
});

test("keeps workspace roots separate by box and ignores a stale link after switching conversations", async () => {
  const requests: string[] = [], opened: string[] = [];
  const roots: Record<string, string> = { personal: "/home/box/work", host: "/home/box/work/examples" };
  const context = vm.createContext({
    document: {
      createDocumentFragment: () => new FakeNode("#fragment"),
      createTextNode: (value: string) => text(value),
      createElement: (tag: string) => new FakeNode(tag),
    },
    getJson: (url: string) => { requests.push(url); const box = new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("boxId") ?? ""; return Promise.resolve({ root: roots[box] }); },
    next: { agents: { ada: { boxId: "personal" }, native: { boxId: "host" } } },
    chat: { agentId: "ada" },
    openSandboxFile: (path: string) => { opened.push(path); return true; },
  });
  vm.runInContext(NEXT_CHAT_PATH_LINKIFIER_JS, context);
  const personal = element("div", text("/home/box/work/report.md"));
  const native = element("div", text("/home/box/work/examples/demo/report.md"));
  vm.runInContext("linkifyWorkspacePaths(personal, 'personal')", Object.assign(context, { personal }));
  await settle();
  vm.runInContext("chat.agentId = 'native'; linkifyWorkspacePaths(native, 'host')", Object.assign(context, { native }));
  await settle();

  const personalLink = descendants(personal).find(node => node.className === "workspace-file-path")!;
  const nativeLink = descendants(native).find(node => node.className === "workspace-file-path")!;
  assert.ok(personalLink);
  assert.ok(nativeLink);
  assert.equal(nativeLink.textContent, "/home/box/work/examples/demo/report.md");
  assert.deepEqual(requests.sort(), ["/api/files?boxId=host", "/api/files?boxId=personal"]);
  vm.runInContext("chat.agentId = 'ada'", context);
  assert.equal(nativeLink.click(), true);
  assert.deepEqual(opened, [], "a path retained from the prior conversation cannot open against the new box");
});
