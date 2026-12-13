// INV-3032. Measure compressed blob bodies on a cold client and one retaining
// only the original image. Neither manifest estimates nor Docker progress strings
// are byte counters. Verify each body while streaming it, without a second disk copy.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { checkDelta } from "./image-delta.mjs";

export async function measureTransfer(baseline, layers, arch, download, log = console.log) {
  const expected = checkDelta(baseline, layers, arch, log);
  let bytes = 0;
  const added = [];
  for (const [digest, size] of layers) {
    if (baseline.has(digest)) continue;
    const hash = createHash("sha256");
    let received = 0;
    for await (const chunk of await download(digest)) {
      hash.update(chunk);
      received += chunk.byteLength;
    }
    assert.equal(received, size, digest);
    assert.equal("sha256:" + hash.digest("hex"), digest);
    added.push(digest);
    bytes += received;
  }
  assert.equal(bytes, expected);
  return { bytes, added };
}
