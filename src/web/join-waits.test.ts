import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { type JoinDesk, type JoinStanding, JoinWaits, WAIT_TTL_MS } from "./join-waits.ts";

useTempDirCleanup();

/** An organisation where `standing` and the door's `source` are what the test says, and a clock it moves. */
function office(path?: string) {
  const world = { ms: 1_000, source: "app-1" as string | undefined, standing: new Map<string, JoinStanding>(), logs: [] as string[] };
  const desk: JoinDesk = { source: () => world.source, standing: (_door, subject) => world.standing.get(subject) ?? { state: "asked" } };
  return Object.assign(world, { desk, open: () => new JoinWaits(path, desk, line => world.logs.push(line), () => world.ms) });
}
const bob = { providerId: "ding", identity: "ding:bob" }, cy = { providerId: "ding", identity: "ding:cy" };
/** A phone that signed in just now, through the app the door has (`app-1` unless said). */
const ask = (waits: JoinWaits, who: typeof bob, source: string | undefined = "app-1") => waits.begin({ ...who, source });

test("a phone waits for an Admin through a restart, goes in once, and its token is never on disk", () => {
  const path = join(tempDir("join-waits-"), "join-waits.json"), world = office(path), waits = world.open();
  const token = ask(waits, bob)!;
  assert.match(token, /^lbxw_[0-9a-f]{64}$/);
  assert.equal(readFileSync(path, "utf8").includes(token.slice(5)), false);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(waits.check(token), { state: "asked" });
  const restarted = world.open();
  assert.deepEqual(restarted.check(token), { state: "asked" }, "asking spends nothing, and a restart ends no wait");
  world.standing.set("bob", { state: "admitted", principalId: "p-bob" });
  assert.deepEqual(restarted.check(token), { state: "admitted", principalId: "p-bob", ...bob });
  assert.deepEqual(restarted.check(token), { state: "unknown" }, "once");
  assert.deepEqual(world.open().check(token), { state: "unknown" }, "and after a restart too");
  assert.deepEqual(restarted.check("lbxw_guess"), { state: "unknown" });
});

test("a wait ends with the request, after seven days, with the door's app and with the person's access", () => {
  const world = office(), waits = world.open();
  const dismissed = ask(waits, bob)!;
  world.standing.set("bob", { state: "ended" });
  assert.deepEqual([waits.check(dismissed), waits.check(dismissed)], [{ state: "ended" }, { state: "unknown" }]);
  world.standing.set("bob", { state: "admitted", principalId: "p-bob" });
  const old = ask(waits, bob)!;
  world.ms += WAIT_TTL_MS;
  assert.deepEqual(waits.check(old), { state: "ended" }, "let in, but the sign-in is a week old");
  const before = ask(waits, bob)!;
  world.source = "app-2";
  assert.deepEqual(waits.check(before), { state: "ended" }, "the same subject under another app can be somebody else");
  assert.equal(ask(waits, bob), undefined, "nor is a wait made for a sign-in the door's app before this one answered");
  const taken = ask(waits, bob, "app-2")!, other = ask(waits, cy, "app-2")!;
  waits.dropFor(["ding:bob"]);
  assert.deepEqual([waits.check(taken), waits.check(other)], [{ state: "unknown" }, { state: "asked" }]);
  world.source = undefined;
  assert.equal(waits.begin({ ...bob, source: undefined }), undefined, "a door with no app behind it has nobody to wait for");
});

test("a request turned down ends its waits then and there: asking again or an approval later brings none back", () => {
  const path = join(tempDir("join-waits-"), "join-waits.json"), world = office(path), waits = world.open();
  const old = ask(waits, bob)!, quiet = ask(waits, bob)!, other = ask(waits, cy)!;
  waits.turnedDown("ding:bob"); // the phones are closed, and nobody asks
  const again = ask(waits, bob)!;
  assert.deepEqual(waits.check(old), { state: "declined" }, "the person's new request is not this phone's");
  world.standing.set("bob", { state: "admitted", principalId: "p-bob" });
  const restarted = world.open();
  assert.deepEqual(restarted.check(quiet), { state: "declined" }, "let in later, and after a restart");
  assert.equal(restarted.check(again).state, "admitted");
  assert.equal(restarted.check(other).state, "asked");
});

test("a page's wait shows what became of the request and signs nobody in, and is no phone's", () => {
  const path = join(tempDir("join-waits-"), "join-waits.json"), world = office(path), waits = world.open();
  const page = (who: typeof bob, has?: string) => waits.beginOnPage({ ...who, source: "app-1" }, has)!;
  const token = page(bob), phone = ask(waits, bob)!;
  assert.deepEqual(waits.look(token), { state: "asked", ...bob });
  assert.equal(page(bob, token), token, "scanning again keeps the wait this browser has");
  assert.notEqual(page(cy, token), token, "but not for somebody else");
  assert.deepEqual([waits.look(phone), waits.look("lbxw_guess"), waits.check(token)], [undefined, undefined, { state: "unknown" }], "neither token does the other's");
  for (let n = 0; n < 6; n++) page(bob);
  assert.equal(waits.check(phone).state, "asked", "pages opened push out no phone");

  const shown = page(bob);
  world.standing.set("bob", { state: "admitted", principalId: "p-bob" });
  assert.deepEqual([waits.look(shown)!.state, world.open().look(shown)!.state], ["admitted", "admitted"], "looking spends nothing");
  waits.turnedDown("ding:cy");
  const declined = page(cy);
  assert.equal(waits.look(declined)!.state, "asked", "asked again since");
  waits.turnedDown("ding:cy");
  assert.equal(waits.look(declined)!.state, "declined");
  assert.notEqual(page(cy, declined), declined, "an answered wait is not waited with again");
  world.ms += WAIT_TTL_MS;
  assert.equal(waits.look(shown)!.state, "ended");
});

test("an ended wait that cannot be written down takes the file with it, so a restart brings none back", () => {
  const path = join(tempDir("join-waits-"), "join-waits.json"), world = office(path), waits = world.open();
  const declined = ask(waits, bob)!, other = ask(waits, cy)!;
  mkdirSync(`${path}.partial`);
  waits.turnedDown("ding:bob");
  world.standing.set("bob", { state: "admitted", principalId: "p-bob" });
  assert.equal(world.open().check(declined).state, "unknown");
  assert.match(world.logs.at(-1)!, /file was removed/);
  rmSync(`${path}.partial`, { recursive: true });
  ask(waits, cy);
  assert.equal(world.open().check(other).state, "asked", "the next save writes the others again");
});

test("one person keeps five waits, and a file that cannot be used costs only the convenience", () => {
  const world = office(), waits = world.open();
  const kept = ask(waits, cy)!, six = Array.from({ length: 6 }, () => ask(waits, bob)!);
  assert.deepEqual(six.map(token => waits.check(token).state), ["unknown", ...Array<string>(5).fill("asked")]);
  assert.equal(waits.check(kept).state, "asked", "nobody else's goes");

  const dir = tempDir("join-waits-bad-"), broken = join(dir, "broken.json");
  writeFileSync(broken, "{ not json");
  const reading = office(broken);
  assert.equal(reading.open().check("lbxw_x").state, "unknown");
  assert.match(reading.logs[0]!, /unreadable/);
  const unwritable = join(dir, "no-such-folder", "join-waits.json"), writing = office(unwritable);
  assert.equal(ask(writing.open(), bob), undefined, "no token is given for a wait that was not kept");
  assert.match(writing.logs[0]!, /not kept/);
  assert.equal(existsSync(unwritable), false);

  // A wait that cannot be written down as spent lets nobody in, and can be tried again.
  const folder = join(dir, "folder"), path = join(folder, "join-waits.json"), stuck = office(path);
  mkdirSync(folder);
  const spending = stuck.open(), token = ask(spending, bob)!;
  stuck.standing.set("bob", { state: "admitted", principalId: "p-bob" });
  mkdirSync(`${path}.partial`);
  assert.throws(() => spending.check(token));
  rmSync(`${path}.partial`, { recursive: true });
  assert.equal(spending.check(token).state, "admitted");
});
