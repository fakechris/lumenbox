import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const deploy = new URL("deploy/kubernetes/", root);
const read = (file, base = deploy) => readFileSync(new URL(file, base), "utf8");

test("the Kubernetes manifest deploys the release image for both the control plane and new boxes", () => {
  const manifest = read("control-plane.yaml");
  const image = /^\s+image: (\S+)$/m.exec(manifest)?.[1];
  assert.match(image, /^fakechris\/lumenbox(?::\d+\.\d+\.\d+|@sha256:[a-f0-9]{64})$/, "pin a published Box release independently of App version");
  assert.equal(/^\s+AGENTBOX_IMAGE: "([^"]+)"$/m.exec(manifest)?.[1], image, "both roles must use the same Box release");
});

test("the documented gateway account command sends the saved password to kubectl without printing it", () => {
  const command = /^```bash\n([^`]*kubectl -n agentbox create secret generic agentbox-control-users[^`]*)^```$/m.exec(read("README.md"))?.[1];
  assert.ok(command, "README must show how to create the gateway users Secret");
  const password = "test123Password";
  const script = `kubectl() { printf "%s\\n" "$@" >&3; echo "secret/agentbox-control-users created"; }\n${command}`;
  const result = spawnSync("bash", ["-ec", script], {
    input: `${password}\n`, encoding: "utf8", stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.output[3].trimEnd().split("\n"), [
    "-n", "agentbox", "create", "secret", "generic", "agentbox-control-users",
    `--from-literal=AGENTBOX_CONTROL_USERS=admin:${password}:default`,
  ]);
  assert.equal(result.stdout.trim(), "secret/agentbox-control-users created");
  assert.equal(result.stderr, "");
});

test("the documented organisation Secret command gives the server a DingTalk app without printing its secret (INV-2227)", () => {
  const command = /^```bash\n([^`]*kubectl -n agentbox create secret generic agentbox-organisation-env[^`]*)^```$/m.exec(read("README.md"))?.[1];
  assert.ok(command, "README must show how to create the Secret organisation.yaml reads with envFrom");
  const script = `kubectl() { printf "%s\\n" "$@" >&3; echo "secret/agentbox-organisation-env created"; }\n${command}`;
  const result = spawnSync("bash", ["-ec", script], {
    input: "ding-app\nding-s3cret\n", encoding: "utf8", stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.output[3].trimEnd().split("\n"), [
    "-n", "agentbox", "create", "secret", "generic", "agentbox-organisation-env",
    "--from-literal=DINGTALK_CLIENT_ID=ding-app", "--from-literal=DINGTALK_CLIENT_SECRET=ding-s3cret",
  ]);
  assert.equal(result.stdout.trim(), "secret/agentbox-organisation-env created");
  assert.equal(result.stderr, "");
  // The manifest names the same Secret and the same variables, and the callback the vendor needs.
  const manifest = read("organisation.yaml");
  assert.match(manifest, /secretRef:\n\s+name: agentbox-organisation-env/);
  for (const name of ["DINGTALK_CLIENT_ID", "DINGTALK_CLIENT_SECRET", "FEISHU_APP_ID", "FEISHU_APP_SECRET", "/auth/dingtalk/callback", "/auth/feishu/callback"]) {
    assert.ok(manifest.includes(name) && read("README.md").includes(name), `organisation.yaml and README.md name ${name}`);
  }
});

test("the organisation's state claim is the size the guides size it at, and they say how to grow it (INV-2338)", () => {
  const claim = /name: agentbox-organisation-state\n[\s\S]*?storage: (\d+Gi)/.exec(read("organisation.yaml"))?.[1];
  assert.ok(claim, "organisation.yaml requests a size for agentbox-organisation-state");
  const guide = read("docs/108-resource-requirements.md", root);
  assert.ok(guide.includes(`Organisation: \`${claim}\` RWO PVC`) && guide.includes(`\`agentbox-organisation-state\` requests \`${claim}\``), `docs/108 sizes the claim at ${claim}`);
  assert.ok(read("README.md").includes(`asks for \`${claim}\``), `README.md says ${claim}`);
  assert.match(guide, /kubectl -n agentbox patch pvc agentbox-organisation-state/, "docs/108 says how to grow the claim");
});

test("organisation boxes reach the relay on the declared Service and port", () => {
  const manifest = read("organisation.yaml");
  const service = manifest.split(/^---$/m).find(doc => /^kind: Service$/m.test(doc));
  assert.ok(service);
  const name = /^  name: (\S+)/m.exec(service)?.[1];
  const port = /^ +port: (\d+)/m.exec(service)?.[1];
  assert.ok(name && port);
  assert.equal(/- name: AGENTBOX_MCP_FACE_URL\s+value: (\S+)/.exec(manifest)?.[1], `http://${name}:${port}`);
});
