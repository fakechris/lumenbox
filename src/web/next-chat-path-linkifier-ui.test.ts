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
  listeners = new Map<string, (event: { preventDefault(): void; key?: string; repeat?: boolean }) => void>();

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

  getAttribute(name: string): string | null { return this.attributes[name] ?? (name === "href" && this.href ? this.href : null); }
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
    if (name === "href") this.href = value;
    if (name === "class") this.className = value;
  }
  removeAttribute(name: string): void {
    delete this.attributes[name];
    if (name === "href") this.href = "";
    if (name === "class") this.className = "";
  }
  addEventListener(name: string, listener: (event: { preventDefault(): void; key?: string; repeat?: boolean }) => void): void { this.listeners.set(name, listener); }
  click(): boolean {
    let prevented = false;
    this.listeners.get("click")?.({ preventDefault: () => { prevented = true; } });
    return prevented;
  }
  keydown(key: string, repeat = false): boolean {
    let prevented = false;
    this.listeners.get("keydown")?.({ key, repeat, preventDefault: () => { prevented = true; } });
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

  const previewLink = element("a", text("Review draft"));
  previewLink.href = "/?view=settings&pane=mine&skillDraft=notes&lang=zh";
  const preview = element("div", previewLink);
  vm.runInContext("linkifyWorkspacePaths(preview, 'personal')", Object.assign(context, { preview }));
  assert.equal(previewLink.href, "/?view=settings&pane=mine&skillDraft=notes&lang=zh");
  assert.equal(previewLink.click(), false, "app navigation is never intercepted");
  assert.deepEqual(requests, []);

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
  const generatedArtifact = "/home/box/work/brief-personal-778d.md";
  const artifactAnchor = element("a", text("Generated brief"));
  artifactAnchor.setAttribute("href", generatedArtifact);
  const encodedArtifact = "/home/box/work/examples/demo/encoded brief.md";
  const encodedAnchor = element("a", text("Encoded artifact"));
  encodedAnchor.setAttribute("href", "/home/box/work/examples/demo/encoded%20brief.md");
  const traversalAnchor = element("a", text("Traversal"));
  traversalAnchor.setAttribute("href", "/home/box/work/examples/demo/%2e%2e/outside.md");
  const malformedAnchor = element("a", text("Malformed"));
  malformedAnchor.setAttribute("href", "/home/box/work/%E0%A4%A.md");
  const boundaryAnchor = element("a", text("Outside root"));
  boundaryAnchor.setAttribute("href", "/home/box/work-other/outside.md");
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
    artifactAnchor,
    encodedAnchor,
    traversalAnchor,
    malformedAnchor,
    boundaryAnchor,
    element("pre", element("code", text("/home/box/work/examples/demo/report.md"))),
  );
  vm.runInContext("linkifyWorkspacePaths(target, 'personal')", Object.assign(context, { target }));
  await settle();

  const chunk = element("div", element("p", text("/home/box/work/README")));
  const row = element("div");
  vm.runInContext("linkifyWorkspacePaths(chunk, 'personal', 'ada', row)", Object.assign(context, { chunk, row }));
  row.appendChild(chunk.childNodes[0]!);
  chunk.isConnected = false;
  await settle();
  assert.ok(descendants(row).some(node => node.className === "workspace-file-path"), "a streamed block stays clickable after being moved into its row");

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
    "Generated brief",
    "Encoded artifact",
  ]);
  assert.match(target.textContent, /summary\.md， not relative\/report\.md/);
  assert.ok(target.textContent.includes("```\n/home/box/work/examples/demo/report.md\n```"));
  assert.equal(descendants(target).find(node => node.tagName === "A" && node.href === "https://example.test/report")?.textContent, "https://example.test/report");
  assert.equal(artifactAnchor.href, "#", "a generated Markdown href must not navigate to the unknown app route");
  assert.equal(artifactAnchor.getAttribute("role"), "button");
  assert.equal(artifactAnchor.getAttribute("aria-label"), generatedArtifact);
  assert.equal(artifactAnchor.getAttribute("data-document"), "MD");
  for (const other of [external, traversalAnchor, malformedAnchor, boundaryAnchor]) assert.equal(other.getAttribute("data-document"), null);
  assert.equal(encodedAnchor.getAttribute("aria-label"), encodedArtifact, "a valid percent-encoded path is decoded before opening");
  assert.equal(traversalAnchor.href, "#");
  assert.equal(traversalAnchor.getAttribute("aria-disabled"), "true", "encoded traversal segments are rejected");
  assert.equal(malformedAnchor.href, "#");
  assert.equal(malformedAnchor.getAttribute("aria-disabled"), "true", "malformed path encoding is rejected");
  assert.equal(boundaryAnchor.href, "/home/box/work-other/outside.md", "a path sharing the root prefix is not treated as a workspace file");
  assert.equal(boundaryAnchor.getAttribute("class"), null);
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
  assert.equal(artifactAnchor.keydown(" "), true, "Space activates the generated button-style link instead of scrolling");
  assert.equal(encodedAnchor.click(), true);
  assert.deepEqual(opened, ["/home/box/work/examples/demo/report.md", "/home/box/work/README", "/home/box/work/LICENSE", spacedPath, ...commaTargets, generatedArtifact, encodedArtifact]);
});

test("keeps workspace roots separate by box and ignores a stale link after switching conversations", async () => {
  const requests: string[] = [], opened: string[] = [];
  const roots: Record<string, string> = { personal: "/home/box/work", host: "/home/box/work/examples", pending: "/home/box/work" };
  let resolvePending: ((listing: { root: string }) => void) | undefined;
  const context = vm.createContext({
    document: {
      createDocumentFragment: () => new FakeNode("#fragment"),
      createTextNode: (value: string) => text(value),
      createElement: (tag: string) => new FakeNode(tag),
    },
    getJson: (url: string) => {
      requests.push(url);
      const box = new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("boxId") ?? "";
      if (box === "pending") return new Promise<{ root: string }>(resolve => { resolvePending = resolve; });
      return Promise.resolve({ root: roots[box] });
    },
    next: { agents: { ada: { boxId: "personal" }, native: { boxId: "host" }, waiting: { boxId: "pending" }, waitingMate: { boxId: "pending" } } },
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

  const pendingAnchor = element("a", text("Generated report"));
  pendingAnchor.setAttribute("href", "/home/box/work/generated.md");
  const pendingTarget = element("div", pendingAnchor);
  vm.runInContext("chat.agentId = 'waiting'; linkifyWorkspacePaths(pendingTarget, 'pending')", Object.assign(context, { pendingTarget }));
  assert.equal(pendingAnchor.href, "#", "the raw href is disabled while the Box root is being checked");
  assert.equal(pendingAnchor.getAttribute("aria-busy"), "true");
  assert.equal(pendingAnchor.click(), true, "a click while lookup is pending does not navigate");
  vm.runInContext("chat.agentId = 'waitingMate'", context);
  assert.ok(resolvePending);
  resolvePending({ root: roots.pending! });
  await settle();
  assert.equal(pendingAnchor.href, "#");
  assert.equal(pendingAnchor.getAttribute("aria-disabled"), "true", "a late root response cannot bind a stale anchor to another agent");
  assert.deepEqual(opened, []);
});

test("keeps a generated artifact link blocked and retryable when the Box root is not ready", async () => {
  let attempts = 0;
  const opened: string[] = [], failures: string[] = [];
  const context = vm.createContext({
    document: {},
    getJson: (url: string) => {
      const boxId = new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("boxId");
      if (boxId === "offline") {
        const error = Object.assign(new Error("box is not running"), { status: 503, data: { root: "/home/box/work" } });
        return Promise.reject(error);
      }
      attempts++;
      return attempts < 3 ? Promise.reject(new Error("workspace lookup unavailable")) : Promise.resolve({ root: "/home/box/work" });
    },
    next: { agents: { ada: { boxId: "personal" }, offline: { boxId: "offline" } } },
    chat: { agentId: "ada" },
    openSandboxFile: (path: string) => { opened.push(path); return true; },
    failed: (error: Error) => failures.push(error.message),
    t: (_key: string, values: { error?: string }) => values.error ?? "",
  });
  vm.runInContext(NEXT_CHAT_PATH_LINKIFIER_JS, context);

  const offlinePath = "/home/box/work/brief-offline-778d.md";
  const offlineAnchor = element("a", text("Generated brief"));
  offlineAnchor.setAttribute("href", offlinePath);
  const appAnchor = element("a", text("Settings"));
  appAnchor.setAttribute("href", "/settings");
  const offlineTarget = element("div", offlineAnchor, appAnchor);
  vm.runInContext("chat.agentId = 'offline'; linkifyWorkspacePaths(offlineTarget, 'offline')", Object.assign(context, { offlineTarget }));
  await settle();
  assert.equal(offlineAnchor.getAttribute("role"), "button", "the configured root in a Box-offline response still classifies workspace artifacts");
  assert.equal(appAnchor.href, "/settings", "an unrelated app route keeps its original href when the Box root request returns 503");
  assert.equal(appAnchor.click(), false, "an unrelated app route is not intercepted after root metadata is read");
  assert.equal(offlineAnchor.click(), true);
  assert.deepEqual(opened, [offlinePath]);

  vm.runInContext("chat.agentId = 'ada'", context);
  const path = "/home/box/work/brief-personal-778d.md";
  const anchor = element("a", text("Generated brief"));
  anchor.setAttribute("href", path);
  const target = element("div", anchor);
  vm.runInContext("linkifyWorkspacePaths(target, 'personal')", Object.assign(context, { target }));
  await settle();
  assert.equal(anchor.href, "#", "a root lookup failure must not restore the route-unknown href");
  assert.equal(anchor.getAttribute("title"), "workspace lookup unavailable");
  assert.equal(attempts, 1);

  assert.equal(anchor.click(), true, "retry also stays in the page");
  assert.equal(anchor.getAttribute("aria-busy"), "true");
  await settle();
  assert.equal(attempts, 2);
  assert.deepEqual(failures, ["workspace lookup unavailable"], "a failed retry is surfaced through the normal error toast");
  assert.equal(anchor.href, "#");

  assert.equal(anchor.click(), true);
  await settle();
  assert.equal(attempts, 3);
  assert.deepEqual(opened, [offlinePath, path], "Box-offline root metadata still routes the generated link, and a later retry opens the file in Files");
});
