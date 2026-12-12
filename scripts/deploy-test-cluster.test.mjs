import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("rollback confirms both old versions and never declares success on an incomplete recovery", () => {
  const source = readFileSync(new URL("./deploy-test-cluster.sh", import.meta.url), "utf8");
  // Only definitions available at the first failure site. No SSH, cluster or configuration.
  const helpers = source.slice(source.indexOf("rollback() {"), source.indexOf('step "pin '));
  for (const fault of ["apply", "rollout", "org", "recreate", "record", "tools", "none"]) {
    const result = spawnSync("bash", ["-c", `
      set -euo pipefail
      MANIFEST=m VERSION=2 REPO=r NAMESPACE=n KUBECTL=k DEPLOYMENT=d
      log() { echo "$*"; }
      die() { log "$*"; exit 1; }
      wait_until() { return 0; }
      remote() {
        case "$1" in
          *"apply "*) [ "$0" != apply ] ;;
          *"rollout status"*) [ "$0" != rollout ] ;;
          *"rollout restart"*) [ "$0" != recreate ] ;;
          *"get pods"*) echo new ;;
          *"SELECT data"*) [ "$0" != record ] && echo r:1 ;;
          *"exec deploy/"*) [ "$0" != org ] && echo 1 ;;
          *"exec new -- node"*) echo 1 ;;
          *"LUMENBOX_TOOLS"*) [ "$0" != tools ] ;;
          *) return 0 ;;
        esac
      }
      ${helpers}
      rollback failure 1
    `, fault], { encoding: "utf8" });
    assert.equal(result.status, fault === "none" ? 0 : 1, result.stderr);
    assert.equal(result.stdout.includes("rollback finished"), fault === "none", fault);
    assert.equal(result.stdout.includes("rollback unconfirmed"), fault !== "none", fault);
  }
});
