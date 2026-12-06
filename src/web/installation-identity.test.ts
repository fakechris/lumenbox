/**
 * Which installation this is (INV-2751, docs/123 §3): the id a phone tells its pairings apart by is the relay host key's
 * fingerprint on a personal installation — the same after a restart and after pairing again, different on another
 * installation, and never the key itself — and the installation's own box id on an organisation's; a new name changes
 * the name, never the id.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fromBase64Url, installationIdOf, loadOrCreateHostIdentity, toBase64Url } from "../mobile-relay/index.ts";
import { INSTALLATION_NAME_FILE, installationIdentity } from "./installation-identity.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const personal = (home: string) => installationIdentity({ home, mode: () => "single-machine", ownBoxId: "box_personal", machineName: () => "Chris的MacBook Pro" });

test("a personal installation is named by its relay host key: the same after a restart and a second pairing, another on another installation", () => {
  const home = tempDir("installation-id-");
  // Phone access off and no key yet: reading the id makes the key, so turning phone access on later keeps the id.
  const first = personal(home).id();
  const kept = JSON.parse(readFileSync(join(home, "relay-host-key.json"), "utf8")) as { publicKey: string; privateKey: string };
  assert.equal(statSync(join(home, "relay-host-key.json")).mode & 0o777, 0o600, "the key is the owner's alone");
  // What the phone's QR code carries and the handshake proves is the public key; the id is its fingerprint, as the phone computes it.
  const relay = loadOrCreateHostIdentity(home);
  assert.equal(toBase64Url(relay.keypair.publicKey), kept.publicKey, "the relay uses the key the id was read from");
  assert.equal(first, installationIdOf(fromBase64Url(kept.publicKey)));
  assert.match(first, /^key_[A-Za-z0-9_-]{22}$/);
  assert.ok(!first.includes(kept.privateKey) && !first.includes(kept.publicKey), "neither key is the id");
  // A restart (a new process on the same home), and the relay loading the key for another pairing: the same id.
  assert.equal(personal(home).id(), first);
  loadOrCreateHostIdentity(home);
  assert.equal(personal(home).id(), first);
  // Another installation, another key, another id.
  assert.notEqual(personal(tempDir("installation-id-other-")).id(), first);
});

test("a new name changes the name and not the id; clearing it goes back to the computer's name", () => {
  const home = tempDir("installation-name-");
  const identity = personal(home), id = identity.id();
  assert.deepEqual([identity.name(), identity.named()], ["Chris的MacBook Pro", false]);
  assert.equal(identity.rename("  Studio\u0007 Mac \n"), "Studio Mac", "control characters and runs of spaces are not kept");
  assert.equal(identity.id(), id);
  assert.deepEqual([personal(home).name(), personal(home).named(), personal(home).id()], ["Studio Mac", true, id], "kept across a restart");
  assert.equal(identity.rename("x".repeat(200)).length, 60);
  assert.equal(identity.rename(null), "Chris的MacBook Pro");
  assert.equal(identity.rename("   "), "Chris的MacBook Pro", "blank is no name");
  assert.equal(personal(home).named(), false);
  assert.throws(() => readFileSync(join(home, INSTALLATION_NAME_FILE)), /ENOENT/);
});

test("an organisation is named by its own box id and, by default, its public address", () => {
  const home = tempDir("installation-org-");
  let address: string | undefined = "https://lumen.example.test/";
  const org = installationIdentity({ home, mode: () => "organisation", ownBoxId: "box_0b9f", publicUrl: () => address, machineName: () => "pod-7f8d9" });
  assert.deepEqual([org.id(), org.name()], ["box_0b9f", "lumen.example.test"]);
  assert.throws(() => statSync(join(home, "relay-host-key.json")), /ENOENT/, "an organisation makes no relay key");
  address = undefined;
  assert.equal(org.name(), "pod-7f8d9");
  org.rename("Acme");
  assert.deepEqual([org.id(), org.name()], ["box_0b9f", "Acme"]);
});
