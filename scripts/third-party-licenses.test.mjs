/** The third-party list (docs/106 §5 R10, INV-2217): the closure as Node resolves it, the licence forms packages use, and the refusals. */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { thirdPartyComponents, writeThirdPartyLicenses } from "./third-party-licenses.mjs";

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "inv2217-licenses-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
  }
  return root;
}

test("the list is the production closure as Node resolves it, Electron without its installer's dependencies, and the same bytes twice", t => {
  const root = tree({
    "package.json": { name: "app", version: "1.2.3", license: "GPL-3.0-only", build: { productName: "App" }, dependencies: { a: "^1", "@s/b": "^2" }, devDependencies: { electron: "1", typescript: "5" } },
    "node_modules/a/package.json": { name: "a", version: "1.0.0", license: "MIT", dependencies: { c: "^1" }, repository: { url: "git+https://example.test/a.git" } },
    "node_modules/a/LICENSE": "MIT text of a\r\n",
    // a's own c, nested, wins over the hoisted one, which nothing in the closure asks for.
    "node_modules/a/node_modules/c/package.json": { name: "c", version: "1.5.0", licenses: [{ type: "BSD-2-Clause" }] },
    "node_modules/c/package.json": { name: "c", version: "2.0.0", license: "MIT" },
    "node_modules/@s/b/package.json": { name: "@s/b", version: "2.1.0", license: { type: "Apache-2.0" }, dependencies: { c: "^2" }, optionalDependencies: { "not-installed": "1" } },
    "node_modules/@s/b/NOTICE": "notice of b",
    "node_modules/electron/package.json": { name: "electron", version: "40.0.0", license: "MIT", dependencies: { "@electron/get": "^2" } },
    "node_modules/electron/LICENSE": "electron licence",
    "node_modules/typescript/package.json": { name: "typescript", version: "5.0.0", license: "Apache-2.0" },
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const components = thirdPartyComponents(root);
  assert.deepEqual(components.map(c => `${c.name}@${c.version} ${c.license}`), [
    "@s/b@2.1.0 Apache-2.0",
    "a@1.0.0 MIT",
    "c@1.5.0 BSD-2-Clause",
    "c@2.0.0 MIT",
    "electron@40.0.0 MIT",
  ], "a development dependency that is not shipped is not listed; a missing optional one is not an error");
  assert.equal(components.find(c => c.name === "a").home, "git+https://example.test/a.git");
  assert.deepEqual(components.find(c => c.name === "@s/b").files, [{ name: "NOTICE", text: "notice of b" }]);

  const first = writeThirdPartyLicenses(root);
  const text = readFileSync(first.text, "utf8");
  assert.match(text, /^Third-party components shipped with App 1\.2\.3\n/);
  assert.match(text, /a 1\.0\.0\nLicense: MIT\nSource: git\+https:\/\/example\.test\/a\.git\n\n--- LICENSE\nMIT text of a\n/, "the licence text as the author published it, line endings normalised");
  writeThirdPartyLicenses(root);
  assert.equal(readFileSync(first.text, "utf8"), text, "deterministic");
  assert.deepEqual(JSON.parse(readFileSync(first.json, "utf8")).components.map(c => c.name), ["@s/b", "a", "c", "c", "electron"]);
});

test("a dependency that is not installed, or one with no licence at all, stops the list", t => {
  const missing = tree({ "package.json": { name: "app", version: "1.0.0", dependencies: { gone: "1" } } });
  const unknown = tree({ "package.json": { name: "app", version: "1.0.0", dependencies: { mystery: "1" } }, "node_modules/mystery/package.json": { name: "mystery", version: "0.1.0" } });
  t.after(() => { rmSync(missing, { recursive: true, force: true }); rmSync(unknown, { recursive: true, force: true }); });
  assert.throws(() => thirdPartyComponents(missing), /gone is a production dependency of the app but is not installed/);
  assert.throws(() => thirdPartyComponents(unknown), /no licence declared and no licence file for: mystery@0\.1\.0/);
});
