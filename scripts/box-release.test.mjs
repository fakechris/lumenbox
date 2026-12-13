import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { aptEpoch, runtimeArgs, boxInputs, previousIndex, releasePlan } from "./box-release.mjs";

test("App provenance alone reuses both platforms while payloads and runtime pins invalidate reuse", t => {
  const fail = stderr => () => { throw Object.assign(new Error(stderr), { stderr }); };
  assert.equal(previousIndex(true, fail("unreachable")), "{}");
  assert.equal(previousIndex(false, fail("repo:latest: not found")), "{}");
  assert.equal(previousIndex(false, fail("manifest unknown")), "{}");
  assert.throws(() => previousIndex(false, fail("unauthorized")), /unauthorized/);
  const week = 7 * 86400000;
  assert.deepEqual(runtimeArgs([], aptEpoch(week - 1)), ["--build-arg", "APT_EPOCH=0"]);
  assert.notDeepEqual(runtimeArgs([], aptEpoch(week)), runtimeArgs([], aptEpoch(week - 1)));
  const root = mkdtempSync(join(tmpdir(), "box-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (name, data) => writeFileSync(join(root, name), data);
  function stamp(version, commit, code = "run()") {
    put("package.json", JSON.stringify({ name: "agentbox", version, buildCommit: commit }));
    put("boxd.cjs", `var define_BOXD_BUILD_default = { version: "${version}", commit: "${commit}" };\n${code}`);
  }
  const inputs = () => boxInputs(root, ["PI_VERSION=1"]);
  stamp("0.5.0", "a".repeat(40));
  put("hostd.mjs", "host()");
  const key = inputs();
  const index = {
    annotations: { "org.opencontainers.image.version": "0.5.0", "com.lumenbox.inputs": key },
    manifests: ["amd64", "arm64"].map(architecture => ({ platform: { os: "linux", architecture } })),
  };
  const raw = JSON.stringify(index);
  stamp("0.5.1", "b".repeat(40));
  const plan = releasePlan("0.5.1", inputs(), raw);
  assert.equal(plan.reuse, true);
  assert.equal(plan.version, "0.5.0");
  assert.match(plan.digest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(releasePlan("0.5.1", inputs(), raw, true).reuse, false);
  assert.equal(releasePlan("0.5.1", inputs(), "{}").reuse, false);
  assert.notEqual(boxInputs(root, ["PI_VERSION=2"]), key);
  put("hostd.mjs", "newHost()");
  assert.equal(releasePlan("0.5.1", inputs(), raw).reuse, false);
  put("hostd.mjs", "host()");
  stamp("0.5.1", "b".repeat(40), "changed()");
  assert.notEqual(inputs(), key);
  index.manifests.pop();
  assert.throws(() => releasePlan("0.5.1", key, JSON.stringify(index)), /lacks linux\/arm64/);
});
