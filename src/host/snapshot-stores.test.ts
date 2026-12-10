/**
 * The stores that keep one whole file each (INV-2848): a file they could not read is kept beside
 * the new one instead of being written over, and no save leaves a half file behind.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CustomConnectorStore } from "./custom-connectors.ts";
import { FileUserIdStore } from "./poppy/session.ts";
import { TokenStore } from "./poppy/token-store.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const keptOf = (dir: string, name: string) => readdirSync(dir).filter(file => file.startsWith(`${name}.unreadable-`));

for (const store of [
  { name: "custom-connectors.json", save: (home: string) => { new CustomConnectorStore(home).setAllowMemberCustomMcp(false); }, said: /^connectors: / },
  { name: "poppy-tokens.json", save: (home: string) => { new TokenStore(home).set("me|example.com", "https://issuer.example", { access_token: "a", token_type: "Bearer", expires_in: 60 } as never); }, said: /^poppy: / },
  { name: "ids.json", save: (home: string) => { new FileUserIdStore(join(home, "ids.json")).set("ada", "user-1"); }, said: /^poppy: / },
]) {
  test(`${store.name}: a file that cannot be read is kept aside by the first save, at mode 0600, with nothing half beside it`, t => {
    const home = tempDir("snapshot-stores-");
    try {
      const said: string[] = [];
      t.mock.method(console, "error", (line: unknown) => { said.push(String(line)); });
      const damaged = '{"items":[{"id":"mine","secret":"half';
      writeFileSync(join(home, store.name), damaged);
      store.save(home);
      const kept = keptOf(home, store.name);
      assert.equal(kept.length, 1, readdirSync(home).join(", "));
      assert.equal(readFileSync(join(home, kept[0]!), "utf8"), damaged);
      assert.doesNotThrow(() => JSON.parse(readFileSync(join(home, store.name), "utf8")));
      if (process.platform !== "win32") assert.equal(statSync(join(home, store.name)).mode & 0o777, 0o600);
      assert.equal(said.length, 1);
      assert.match(said[0]!, store.said);
      store.save(home);
      assert.equal(keptOf(home, store.name).length, 1, "a readable file is saved over as before");
      assert.deepEqual(readdirSync(home).filter(file => file.endsWith(".tmp")), []);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
}
