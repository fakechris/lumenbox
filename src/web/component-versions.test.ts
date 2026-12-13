import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { COMPONENT_VERSIONS_JS } from "./component-versions.ts";

test("an old page keeps its own identity across server upgrades, and unknown daemons never look current", () => {
  type Node = { text: string; kids: Node[]; appendChild(node: Node): void };
  const el = (_tag: string, _class: string, text = ""): Node => ({ text, kids: [], appendChild(node) { this.kids.push(node); } });
  const scope = vm.createContext({ el, t: (key: string) => key, fact: (key: string, value: string) => el("div", "", key + ":" + value) });
  vm.runInContext(COMPONENT_VERSIONS_JS, scope);
  scope.pageBuild = { version: "0.4.19", commit: "12345678" };
  const page = scope.pageBuild;
  const render = (build: object, machines: unknown[] = []) => scope.componentVersions({ build, protocols: { box: scope.pageBoxProtocol } }, machines, { api: "1.10" }).kids.map((node: Node) => node.text).join("\n");
  assert.match(render(page), /ui.versions.same/);
  assert.match(render({ version: "0.4.20", commit: "abcdef01" }), /ui.versions.reload/);
  const upgraded = scope.componentVersions({ build: page, protocols: { box: 2 } }, [{ name: "box", connected: true, identity: { protocol: 2, build: page } }], { api: "2.0" });
  assert.ok(!upgraded.kids.some((node: Node) => node.text.includes("ui.versions.incompatible")), "box compatibility follows the current host, not the old page");
  assert.equal(scope.pageBuild, page, "reading a newer server never relabels the old page");
  assert.match(render(page, [{ name: "legacy", connected: true, identity: { protocol: scope.pageBoxProtocol } }]), /ui.versions.unknown/);
  assert.match(render(page, [{ name: "remote", connected: true, identity: { protocol: scope.pageBoxProtocol, build: { version: "0.4.18", commit: "abcdef01" } } }]), /ui.versions.compatible/);
  assert.match(render(page, [{ name: "remote", identity: { protocol: 3, selectedProtocol: 1, build: page } }]), /ui.versions.protocol 1/);
  assert.match(render(page, [{ name: "remote", identity: { protocol: 1, capabilities: ["exec"], build: page } }]), /ui.versions.incompatible/);
  const newer = { version: "0.6.0", commit: "abcdef01" };
  assert.match(render(page, [{ name: "remote", connected: true, identity: { protocol: 999, build: newer } }]), /ui.versions.compatible/);
  assert.match(render(page, [{ name: "remote", connected: true, identity: { protocol: 2, protocolMin: 2, build: newer } }]), /ui.versions.upgradeApp/);
  assert.match(render(page, [{ name: "remote", connected: false, identity: { protocol: 0, build: page } }]), /ui.versions.incompatible/);
});
