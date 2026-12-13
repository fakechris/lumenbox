import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the image-only release gate needs neither local artifacts nor a browser, but requires a verified image", { skip: process.platform === "win32" }, t => {
  const dir = mkdtempSync(join(tmpdir(), "image-release-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("./release-check.mjs", import.meta.url));
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  writeFileSync(join(dir, "docker"), '#!/bin/sh\ncase "$1" in\n  pull) exit "${PULL_STATUS:-0}" ;;\n  run) printf "%s" \'{"engines":{"pi":"1"}}\' ;;\n  *) exit 2 ;;\nesac\n', { mode: 0o700 });
  writeFileSync(join(dir, "curl"), '#!/bin/sh\nprintf "%s" "$TAG_JSON"\n', { mode: 0o700 });
  const amd64 = { os: "linux", architecture: "amd64" };
  const arm64 = { os: "linux", architecture: "arm64" };
  const run = ({ images = [amd64, arm64], ...overrides } = {}) => spawnSync(process.execPath, [script, "--image-only"], {
    cwd: dir, encoding: "utf8", timeout: 10_000,
    env: { PATH: [dir, process.env.PATH].join(delimiter), LUMENBOX_RELEASE_ENGINES: "pi", TAG_JSON: JSON.stringify({ name: version, images }), ...overrides },
  });

  const success = run();
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stdout, /carries both platforms and the declared engines/);
  assert.doesNotMatch(success.stdout, /CLI bundle|conversation walked|macOS app/);

  const pin = { name: "0.4.28", digest: `sha256:${"a".repeat(64)}`, images: [amd64, arm64] };
  const config = { BOX_VERSION: pin.name, BOX_DIGEST: pin.digest, TAG_JSON: JSON.stringify(pin) };
  const reused = run(config);
  assert.equal(reused.status, 0, reused.stdout);
  assert.ok(reused.stdout.includes(`fakechris/lumenbox@${pin.digest}`));
  const moved = run({ ...config, BOX_DIGEST: `sha256:${"b".repeat(64)}` });
  assert.equal(moved.status, 1);
  assert.match(moved.stdout, /no longer matches/);

  const empty = run({ images: [] });
  assert.equal(empty.status, 1);
  assert.match(empty.stdout, /lacks linux\/amd64, linux\/arm64/);

  const offline = run({ PULL_STATUS: "1" });
  assert.equal(offline.status, 1);
  assert.match(offline.stdout, /could not pull published image/);

  const skipped = run({ RELEASE_CHECK_SKIP_IMAGE: "1" });
  assert.equal(skipped.status, 1);
  assert.match(skipped.stderr, /--image-only cannot skip/);
});
