/**
 * A routine that needs a connector says so, and an import says which routines wait (INV-2371): a template installs
 * without the connector, and nobody finds out from a brief that never came.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { notConnectedCue, routineNeeds, routinesWaiting } from "./template-needs.ts";

const routine = (name: string, needs: string) => ({
  slug: name.toLowerCase().replace(/\s+/g, "-"), name, description: "Runs.", fillIns: [],
  files: { "SKILL.md": `---\nname: ${name}\ndescription: Runs.\nschedule: "0 9 * * 1-5"\n${needs}paused: true\n---\n\nRun. connectors: mcp:not-this\n` },
});
const TEMPLATE = { routines: [routine("Morning sales brief", "connectors: mcp:crm\n"), routine("Weekly review", "connectors: mcp:crm, mcp:calendar\n"), routine("Tidy the notes", "")] };

test("a routine names what it needs in its frontmatter, and only there", () => {
  assert.deepEqual(routineNeeds(TEMPLATE.routines[0]!.files["SKILL.md"]), ["mcp:crm"]);
  assert.deepEqual(routineNeeds(TEMPLATE.routines[1]!.files["SKILL.md"]), ["mcp:crm", "mcp:calendar"]);
  assert.deepEqual(routineNeeds(TEMPLATE.routines[2]!.files["SKILL.md"]), [], "a line in the body is not a need");
  assert.deepEqual(routineNeeds("no frontmatter"), []);
});

test("an import names the routines that wait and what each waits for; a routine that needs nothing missing is not named", () => {
  assert.deepEqual(routinesWaiting(TEMPLATE, ["mcp:crm"]), [{ routine: "Morning sales brief", connectors: ["mcp:crm"] }, { routine: "Weekly review", connectors: ["mcp:crm"] }]);
  assert.deepEqual(routinesWaiting(TEMPLATE, ["mcp:calendar"]), [{ routine: "Weekly review", connectors: ["mcp:calendar"] }]);
  assert.deepEqual(routinesWaiting(TEMPLATE, []), []);

  const cue = notConnectedCue(TEMPLATE, ["mcp:crm"]);
  assert.match(cue, /these routines do not run until it is connected in Settings → Connectors: "Morning sales brief" \(needs mcp:crm\); "Weekly review" \(needs mcp:crm\)\. $/);
  assert.ok(!cue.includes("Tidy the notes"));
  assert.match(cue, /not yours to ask about/, "a connector is told, never asked about");
});

test("with nothing missing the first turn is told nothing; with a connector no routine needs, one clause at most", () => {
  assert.equal(notConnectedCue(TEMPLATE, []), "");
  assert.match(notConnectedCue(TEMPLATE, ["mcp:mail"]), /^Not connected here, and not yours to ask about: mcp:mail — mention it in one clause only if a routine depends on it\. $/);
});
