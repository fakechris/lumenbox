/**
 * Release-note fragments (INV-2375): what a fragment may say, the order the notes are assembled in,
 * what a pull request owes, and the accumulating file they replaced, which is folded in rather than
 * refused. The repository's own fragments are checked here, so `npm test` is the `--check` gate.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { lintDocs, renderIndex } from "./docs-lint.mjs";
import { assemble, check, FRAGMENT_DIR, isUserFacing, missing, parseFragment, PLACEHOLDER, prCheck, prDecision } from "./release-notes.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

test("the fragments in this repository are valid (the --check gate)", () => {
  assert.deepEqual(check(root, version).problems, []);
});

test("a fragment names a known section, carries text, and may carry an INV reference", () => {
  const good = parseFragment("unread-count.md", "section: Fixed\ninv: INV-2369\n\n- Looking at a conversation clears its unread count.\n");
  assert.deepEqual([good.section, good.inv, good.lines, good.problems], ["Fixed", "INV-2369", ["Looking at a conversation clears its unread count."], []]);
  assert.deepEqual(parseFragment("two.md", "section: Templates\nOne line.\n- Another.\n").lines, ["One line.", "Another."], "a dash is optional");
  const problems = (name, text) => parseFragment(name, text).problems.join("\n");
  assert.match(problems("x.md", "section: Fixes\n- a\n"), /section "Fixes" is not one of: Conversations, .*Upgrading, none/);
  assert.match(problems("x.md", "- a line with no section\n"), /first line names the section/);
  assert.match(problems("x.md", "section: Fixed\n"), /no text/);
  assert.match(problems("x.md", "section: Fixed\ninv: 2369\n- a\n"), /is not INV-<number>/);
  assert.match(problems("PR 951.md", "section: Fixed\n- a\n"), /short slug/);
  assert.match(problems("x.md", "section: none\n"), /needs a one-line reason/);
  assert.deepEqual(parseFragment("ci.md", "section: none\nOnly CI changed.\n").problems, []);
});

test("what a user runs is the product's code, the app shell, the image and the deployment, not their tests", () => {
  for (const path of ["src/host/turn.ts", "src/web/app-html.ts", "electron/main.cjs", "docker/box/Dockerfile", "deploy/k8s/x.yaml"]) assert.ok(isUserFacing(path), path);
  for (const path of ["src/host/turn.test.ts", "src/fixtures/home-0.4.9/x.json", "docker/box/engine-versions.json", "scripts/flaky.mjs", "docs/27-testing-and-release.md", ".github/workflows/ci.yml"]) {
    assert.ok(!isUserFacing(path), path);
  }
});

test("the notes are assembled in the fixed section order, with what a person writes at release marked", () => {
  const f = (name, text) => parseFragment(name, text);
  const notes = assemble("0.4.16", [
    f("a.md", "section: Security\n- A security line."),
    f("b.md", "section: Fixed\n- A fixed line."),
    f("c.md", "section: Conversations\n- A conversation line."),
    f("d.md", "section: none\nInternal only."),
    f("e.md", "section: Upgrading\nOn Kubernetes, update the image."),
    f("f.md", "section: Fixed\n- A second fixed line."),
  ]);
  const at = text => notes.indexOf(text);
  assert.ok(at("**Conversations**") < at("**Fixed**") && at("**Fixed**") < at("**Security**") && at("**Security**") < at("## Upgrading"), notes);
  assert.ok(at("- A fixed line.") < at("- A second fixed line.") && at("- A second fixed line.") < at("**Security**"), "fragments of one section stay together, by name");
  assert.ok(!notes.includes("Internal only") && !notes.includes("**Templates**"), "a none fragment and an empty section print nothing");
  assert.match(notes, /^# LumenBox 0\.4\.16: \[TO WRITE AT RELEASE: the headline/);
  assert.match(notes, /## Upgrading\n\n\[TO WRITE AT RELEASE: "Data from <previous> loads unchanged"[^\n]*\n\nOn Kubernetes, update the image\.\n/);
  assert.match(notes, /`LumenBox-0\.4\.16-arm64\.dmg`[\s\S]*## Box image\n\n`fakechris\/lumenbox:0\.4\.16`/);
  assert.match(notes, /- Intel: `LumenBox-0\.4\.16\.dmg` or `LumenBox-0\.4\.16-mac\.zip`/);
  const previousRelease = assemble("0.4.19", []);
  assert.match(previousRelease, /- Intel: `LumenBox-0\.4\.19\.dmg` or `LumenBox-0\.4\.19-mac\.zip`/);
  const currentRelease = assemble("0.4.20", []);
  assert.match(currentRelease, /Starting with 0\.4\.20, the Mac desktop app supports Apple Silicon only/);
  assert.match(currentRelease, /last Intel-capable \[0\.4\.19 release\]\(https:\/\/github\.com\/fakechris\/lumenbox\/releases\/tag\/v0\.4\.19\) remains available/);
  assert.match(currentRelease, /- Apple Silicon: `LumenBox-0\.4\.20-arm64\.dmg` or `LumenBox-0\.4\.20-arm64-mac\.zip`/);
  assert.doesNotMatch(currentRelease, /- Intel:|`LumenBox-0\.4\.20\.dmg`|`LumenBox-0\.4\.20-mac\.zip`/);
  assert.equal(notes.split(PLACEHOLDER).length - 1, 5, "the headline, the intro, the upgrade line, the downloads and the box image");
});

test("an accumulating notes file left over from before fragments is folded in, not lost (the transition)", () => {
  const legacy = [
    "# LumenBox 0.4.16: a headline somebody already wrote", "", "The intro paragraph.", "", "## What changed", "",
    "**People on the default page**", "- A people line.", "", "**Something new**", "- A line under a heading the list lacks.", "",
    "**Fixed**", "- A legacy fix.", "", "## Upgrading", "", "Data from 0.4.15 loads unchanged.", "", "## macOS downloads", "", "- old", "",
  ].join("\n");
  const notes = assemble("0.4.16", [parseFragment("z.md", "section: Fixed\n- A fragment fix.")], legacy);
  assert.match(notes, /^# LumenBox 0\.4\.16: a headline somebody already wrote\n\nThe intro paragraph\.\n/);
  assert.match(notes, /\*\*People\*\*\n- A people line\.\n\n\*\*Something new\*\*\n- A line under a heading the list lacks\.\n\n\*\*Fixed\*\*\n- A legacy fix\.\n- A fragment fix\.\n/);
  assert.ok(notes.includes("Data from 0.4.15 loads unchanged.") && !notes.includes("Data from <previous>"), "a written upgrade line replaces its marker");
  assert.ok(!notes.includes("- old"), "the downloads are regenerated, not doubled");
  assert.equal(assemble("0.4.16", [], notes), notes, "assembling again changes nothing");
  // --check on main tolerates the file until the next --assemble folds it in.
  const dir = mkdtempSync(join(tmpdir(), "release-notes-"));
  try {
    mkdirSync(join(dir, "docs/releases"), { recursive: true });
    writeFileSync(join(dir, "docs/releases/v0.4.16.md"), legacy);
    const result = check(dir, "0.4.15");
    assert.deepEqual(result.problems, []);
    assert.match(result.notices.join("\n"), /v0\.4\.16\.md is the accumulating notes file fragments replaced; it is tolerated/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pull request that changes what a user runs owes a fragment, or a none that says why", () => {
  const decide = (changes, fragments = [], packageVersion = "0.4.15") => prDecision({ changes, fragments, packageVersion });
  const code = { status: "M", path: "src/host/turn.ts" };
  const missingNote = decide([code]);
  assert.equal(missingNote.reason, "missing");
  assert.match(missingNote.message, /changes what a user runs \(src\/host\/turn\.ts\) and adds no release note\. Add docs\/releases\/next\/<short-slug>\.md/);
  assert.match(missingNote.message, /"section: none" and a one-line reason/);
  const fragment = parseFragment("turn.md", "section: Fixed\n- A line.");
  assert.equal(decide([code, { status: "A", path: `${FRAGMENT_DIR}/turn.md` }], [fragment]).ok, true);
  const none = decide([code], [parseFragment("turn.md", "section: none\nA refactor with no behaviour change.")]);
  assert.deepEqual([none.ok, none.reason, none.message], [true, "none", "no note, because: A refactor with no behaviour change."]);
  assert.equal(decide([code], [parseFragment("turn.md", "section: Fixd\n- A line.")]).reason, "invalid");
  assert.equal(decide([{ status: "M", path: "src/host/turn.test.ts" }, { status: "M", path: "docs/27-testing-and-release.md" }]).reason, "internal");
  const versionPr = [code, { status: "A", path: "docs/releases/v0.4.16.md" }, { status: "D", path: `${FRAGMENT_DIR}/turn.md` }];
  assert.equal(decide(versionPr, [], "0.4.16").reason, "notes", "the version pull request writes the notes and consumes the fragments");
});

test("a pull request still writing the accumulating file is told how to turn its line into a fragment", () => {
  const decision = prDecision({
    changes: [{ status: "M", path: "src/host/turn.ts" }, { status: "M", path: "docs/releases/v0.4.16.md" }],
    fragments: [],
    packageVersion: "0.4.15",
    legacyAdded: { "docs/releases/v0.4.16.md": ["- The working line says what the agent is doing."] },
  });
  assert.equal(decision.reason, "legacy");
  assert.match(decision.message, /edits docs\/releases\/v0\.4\.16\.md, which this branch adds:\n {4}- The working line says what the agent is doing\./);
  assert.match(decision.message, /Take each line you added out of it[\s\S]*Add docs\/releases\/next\/<short-slug>\.md[\s\S]*bold heading the line sat under/);
});

test("fragments are not documents: no header is asked of them and the index does not list them", () => {
  const dir = mkdtempSync(join(tmpdir(), "release-notes-docs-"));
  try {
    writeFileSync(join(dir, "01-one.md"), "<!-- doc: 01-one\n     title: One\n     family: decision\n     status: current\n-->\n# One\n");
    mkdirSync(join(dir, "releases/next"), { recursive: true });
    writeFileSync(join(dir, "releases/next/fix.md"), "section: Fixed\n- A line.\n");
    const { docs, problems } = lintDocs(dir);
    assert.deepEqual(problems, []);
    assert.doesNotMatch(renderIndex(docs), /next|fix/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--pr-check and --missing read what git says changed, with no network", () => {
  const dir = mkdtempSync(join(tmpdir(), "release-notes-git-"));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  const put = (path, text) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  try {
    git("init", "-q", "-b", "main");
    put("package.json", JSON.stringify({ version: "0.4.15" }));
    put("docs/releases/v0.4.15.md", "# LumenBox 0.4.15: x\n");
    git("add", "."), git("commit", "-qm", "release"), git("tag", "v0.4.15");
    put("src/a.ts", "1"), git("add", "."), git("commit", "-qm", "fix: a, with no note");
    put("src/b.ts", "1"), put(`${FRAGMENT_DIR}/b.md`, "section: Fixed\n- B.\n"), git("add", "."), git("commit", "-qm", "fix: b, with a note");
    put("src/c.test.ts", "1"), git("add", "."), git("commit", "-qm", "test: c");
    assert.deepEqual(missing(dir, "v0.4.15").map(s => s.replace(/^\w+ /, "")), ["fix: a, with no note"]);
    git("checkout", "-qb", "feature");
    put("src/d.ts", "1"), git("add", "."), git("commit", "-qm", "feat: d");
    assert.equal(prCheck(dir, "main").reason, "missing");
    put(`${FRAGMENT_DIR}/d.md`, "section: Conversations\n- D.\n"), git("add", "."), git("commit", "-qm", "note");
    assert.equal(prCheck(dir, "main").reason, "fragment", "the fragment of b, already on main, is not this branch's");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
