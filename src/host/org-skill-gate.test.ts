/**
 * An organisation skill's check lines must look at something a rebuild keeps (INV-2747): refused at
 * publish and at an offer when they cannot; where an install puts things stays a warning.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setupSummary, unkeptCheck } from "./org-skill-gate.ts";
import { setupWarnings } from "./org-skill-setup.ts";
import { OrgSkills, publishRefusal } from "./org-skills.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const skill = (lines: string[], extra: Record<string, string> = {}) => ({ "SKILL.md": `---\nname: T\ndescription: Use when asked.\n${lines.join("\n")}\n---\n\nbody\n`, ...extra });

function helloSkill(): Record<string, string> {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "org-skill-hello");
  return Object.fromEntries(["SKILL.md", "scripts/install.sh", "scripts/hello", "vendor/hello"].map(path => [path, readFileSync(join(dir, path), "utf8")]));
}

test("a check line that looks at nothing a rebuild keeps is refused; one on the volume or in the skill's own folder is not", () => {
  // The contract itself: an install with no line that says whether it is there.
  assert.match(publishRefusal("t", skill(["install: sh scripts/install.sh"]))?.why ?? "", /install: .* and installed: .* go together/);

  // Looking where the image put it, asking the PATH, or climbing out of the skill's folder: true until the next image update, then wrong for good.
  for (const check of ["test -x /usr/local/bin/dws", "command -v dws", "test -s ~/.dws/token", "test -x ../../../../usr/local/bin/dws"]) {
    assert.deepEqual(publishRefusal("t", skill(["install: npm install -g dws", `installed: ${check}`])), { code: "unkept", why: `installed: ${check}` }, check);
  }
  assert.equal(unkeptCheck(skill(["install: sh scripts/i", 'installed: test -x "$LUMENBOX_TOOLS/bin/dws"', "sign_in: DWS", "sign_in_start: dws login", "signed_in: dws whoami"])), "signed_in: dws whoami", "the sign-in check is held to it too");

  // Kept: the volume by either spelling, ~/.config (a volume of its own), a script in the skill's folder however it is run, a file the skill carries.
  for (const check of ['test -x "$LUMENBOX_TOOLS/bin/dws"', "test -x ${LUMENBOX_TOOLS}/bin/dws", 'test -s "$LUMENBOX_WORK/.dws/token"', "sh scripts/check", "./check.sh", "scripts/dws whoami >/dev/null", "test -s ~/.config/dws/token", 'test -s "$HOME/.config/dws/token"']) {
    assert.equal(unkeptCheck(skill(["install: sh scripts/install.sh", `installed: ${check}`])), undefined, check);
  }
  assert.equal(unkeptCheck(skill(["install: sh i.sh", "installed: sh check.sh"], { "check.sh": "exit 0\n" })), undefined, "a file the skill carries, named bare");
  assert.equal(unkeptCheck(skill(["install: sh i.sh", "installed: curl -sf https://example.invalid/health"])), "installed: curl -sf https://example.invalid/health", "an address is not the skill's folder");

  // The example, and a skill with no set-up at all.
  assert.equal(publishRefusal("hello-tool", helloSkill()), undefined);
  assert.equal(publishRefusal("t", skill([])), undefined);
});

test("sudo in an install is a warning to the Admin and the member, never a refusal", () => {
  const files = skill(["install: sudo apt-get install -y t", 'installed: test -x "$LUMENBOX_TOOLS/bin/t"']);
  assert.equal(publishRefusal("t", files), undefined);
  assert.match(setupWarnings(files).join(" "), /uses sudo/);
});

test("on_boot and daemon stay on a box's own skill, and a line the next image would lose is refused", () => {
  assert.match(publishRefusal("t", skill(["daemon: sh scripts/listen.sh"]))?.why ?? "", /every box/);
  assert.match(publishRefusal("t", skill(["on_boot: sh scripts/on-boot.sh"]))?.why ?? "", /every box/);
  assert.match(publishRefusal("t", skill(["daemon: dws event listen"]))?.why ?? "", /reboot and an image update keep/);
  const daemon = skill(['daemon: sudo "$LUMENBOX_TOOLS/bin/dws" event listen']);
  assert.match(setupWarnings(daemon).join(" "), /daemon: uses sudo/);
});

test("an offer is held to it as a publish is: refused before anything reaches the server's disk", () => {
  const library = new OrgSkills(tempDir("agentbox-org-skill-gate-"), { mode: () => "organisation" });
  const offered = library.offer("t", skill(["install: npm install -g dws", "installed: command -v dws"]), "p_member", "box:b1/t");
  assert.deepEqual(offered, { ok: false, code: "unkept", why: "installed: command -v dws" });
  assert.deepEqual(library.offers(), []);
  assert.equal(library.publish("t", skill(["install: npm install -g dws", "installed: command -v dws"]), "p_admin", "upload").ok, false);
});

test("what the Admin reads of a set-up: what it installs, where its program and its state go, who signs in, how each check decides", () => {
  assert.deepEqual(setupSummary("hello-tool", helloSkill()), {
    install: { run: "sh scripts/install.sh", check: 'test -x "$LUMENBOX_TOOLS/bin/hello"' },
    signIn: { name: "Hello", start: "sh scripts/hello login", check: 'test -s "$LUMENBOX_TOOLS/state/hello-tool/session"' },
    programs: ["$LUMENBOX_TOOLS/bin/hello"],
    state: ["$LUMENBOX_TOOLS/state/hello-tool"],
    stateDir: "$LUMENBOX_TOOLS/state/hello-tool",
  });
  const config = setupSummary("t", skill(["install: sh scripts/i.sh", "installed: sh scripts/i.sh --check"], { "scripts/i.sh": 'cp t "${LUMENBOX_TOOLS}/bin/t"\nmkdir -p ~/.config/t/x\n' }));
  assert.deepEqual([config?.programs, config?.state], [["$LUMENBOX_TOOLS/bin/t"], ["~/.config/t"]], "read from the script the lines run, too");
  assert.equal(setupSummary("t", skill([])), undefined);
});
