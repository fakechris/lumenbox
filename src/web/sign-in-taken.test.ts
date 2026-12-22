/**
 * A side-door token minted from a sign-in ends when a roster save takes that sign-in from its holder (INV-3398): moved to
 * another person, it must not go on acting as whoever holds the sign-in now. A token minted for a roster id stands.
 * Invented ids only.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Principals } from "../host/principals.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { McpTokenStore } from "./mcp-tokens.ts";
import { endWhatSignInsMade } from "./sign-in-taken.ts";

useTempDirCleanup();

function installation() {
  const dir = tempDir("sign-in-taken-");
  const principals = new Principals(join(dir, "principals.json"));
  const ledger: { event: string; for: string; reason?: string; by?: string }[] = [];
  const tokens = new McpTokenStore(join(dir, "mcp-tokens.json"), () => {}, record => ledger.push(record as never), () => {});
  const ended: string[] = [];
  endWhatSignInsMade(principals, { tokens, devices: (ids, by) => ended.push(...ids.map(id => `${id} by ${by}`)) });
  principals.save([
    { id: "ada", name: "Ada", role: "driver", identities: ["web:ada", "feishu:ou_ada"], anchors: [] },
    { id: "bo", name: "Bo", role: "driver", identities: ["web:bo"], anchors: [] },
    { id: "admin", name: "Admin", role: "admin", identities: ["web:admin"], anchors: [] },
  ]);
  return { dir, principals, tokens, ledger, ended };
}

/** Moves web:ada from Ada to Bo, as an Admin would. */
const moveToBo = (principals: Principals) => principals.save(principals.list().map(person =>
  person.id === "ada" ? { ...person, identities: person.identities.filter(identity => identity !== "web:ada") }
    : person.id === "bo" ? { ...person, identities: [...person.identities, "web:ada"] } : person), undefined, "admin");

test("a token minted from a sign-in keeps working while the sign-in stays with its holder", () => {
  const { principals, tokens, ledger } = installation();
  const fromSignIn = tokens.mint("web:ada", "laptop").token;
  // A save that leaves Ada's sign-ins with her: a name change, another person's door.
  principals.save(principals.list().map(person => person.id === "ada" ? { ...person, name: "Ada L." } : person.id === "bo" ? { ...person, identities: [...person.identities, "feishu:ou_bo"] } : person));
  assert.equal(tokens.personFor(fromSignIn, principals), "ada");
  assert.deepEqual(ledger.filter(record => record.event === "revoked"), []);
});

test("a sign-in moved to another person ends the tokens minted from it: never Bo's, recorded in the ledger; a roster-id token stands", () => {
  const { principals, tokens, ledger, ended } = installation();
  const fromSignIn = tokens.mint("web:ada", "laptop").token;
  const forAda = tokens.mint("ada", "given by an Admin", new Date(), "person").token;
  const bosOwn = tokens.mint("web:bo", "Bo's").token;

  principals.save(principals.list().map(person =>
    person.id === "ada" ? { ...person, identities: person.identities.filter(identity => identity !== "web:ada") }
      : person.id === "bo" ? { ...person, identities: [...person.identities, "web:ada"] } : person), undefined, "admin");
  assert.equal(principals.resolve("web:ada").id, "bo", "the sign-in is Bo's now");

  assert.equal(tokens.personFor(fromSignIn, principals), undefined, "Ada's old token is refused, and never resolves to Bo");
  assert.equal(tokens.personFor(forAda, principals), "ada", "a token minted for her roster id stands");
  assert.equal(tokens.personFor(bosOwn, principals), "bo", "Bo's own token stands");
  assert.deepEqual(ledger.filter(record => record.event === "revoked").map(record => ({ for: record.for, reason: record.reason, by: record.by })),
    [{ for: "web:ada", reason: "access-ended", by: "admin" }], "recorded, with who moved it");
  assert.deepEqual(ended, ["web:ada by admin"], "its devices end with it");

  // Revoking a sign-in outright goes through the same place.
  const fromChat = tokens.mint("feishu:ou_ada", "phone").token;
  principals.save(principals.list().map(person => person.id === "ada" ? { ...person, identities: [] } : person));
  assert.equal(tokens.personFor(fromChat, principals), undefined);
  assert.equal(tokens.personFor(forAda, principals), "ada");
});

test("when the tokens cannot be ended, the move is refused and the roster is the old one, on disk too", () => {
  const { dir, principals, tokens } = installation();
  const fromSignIn = tokens.mint("web:ada", "laptop").token;
  mkdirSync(join(dir, "mcp-tokens.json.partial")); // the token ledger cannot be written
  assert.throws(() => moveToBo(principals), /roster was not changed: what web:ada made could not be ended/);
  assert.equal(principals.resolve("web:ada").id, "ada");
  assert.equal(new Principals(join(dir, "principals.json")).resolve("web:ada").id, "ada", "nothing new was written");
  assert.equal(tokens.personFor(fromSignIn, principals), "ada", "still Ada's, as the roster still says");
});

test("a crash between ending the tokens and writing the roster leaves the old roster and no live old token", () => {
  const { dir, principals, tokens } = installation();
  const fromSignIn = tokens.mint("web:ada", "laptop").token;
  // The tokens end, then the roster write fails: what a process that dies in between leaves on disk.
  mkdirSync(join(dir, `principals.json.${process.pid}.tmp`));
  assert.throws(() => moveToBo(principals));
  // Started again from disk.
  const reloaded = new Principals(join(dir, "principals.json"));
  const reread = new McpTokenStore(join(dir, "mcp-tokens.json"), () => {}, () => {}, () => {});
  assert.equal(reloaded.resolve("web:ada").id, "ada", "the old roster");
  assert.equal(reread.personFor(fromSignIn, reloaded), undefined, "the old token is dead: it never comes back as anyone");
});
