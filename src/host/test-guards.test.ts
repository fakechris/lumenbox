/**
 * The guards that make every other test trustworthy, tested themselves.
 *
 * A guard nobody checks is a guard that quietly stops working — and its failure looks
 * exactly like everything being fine, because what it prevents is invisible when it
 * works. Hermes learned this the expensive way and keeps a regression test for its live
 * system guard; these are ours.
 *
 * Both guards are installed by the runner (`npm test`), not by this file, so these
 * assertions also prove the runner is the one being used: run the suite the wrong way
 * and these fail rather than silently passing.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { agentboxHome } from "../config.ts";

test("a test cannot reach the network, and says so where the call was made", async () => {
  // The two that would cost real money and real state if a test ever slipped through.
  await assert.rejects(
    fetch("https://api.anthropic.com/v1/messages", { method: "POST" }),
    /reach https:\/\/api\.anthropic\.com/,
    "a model call must not leave the machine"
  );
  await assert.rejects(
    fetch("https://open.feishu.cn/open-apis/im/v1/chats"),
    /reach https:\/\/open\.feishu\.cn/,
    "a vendor call must not leave the machine"
  );

  // A connection failure is not proof that the OS permits loopback. Require an actual
  // response from a fresh local server, rather than accepting any transport failure.
  const { createServer } = await import("node:http");
  const server = createServer((_req, response) => { response.writeHead(403); response.end("local refusal"); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address(); assert.ok(address && typeof address === "object");
    const response = await fetch(`http://127.0.0.1:${address.port}/guard-probe`);
    assert.equal(response.status, 403, "the real loopback response must pass the OS and in-process layers");
    assert.equal(await response.text(), "local refusal");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test("below HTTP too: a raw socket or a TLS connection to anywhere but loopback is refused at the call (INV-1238)", async () => {
  const net = await import("node:net");
  const tls = await import("node:tls");
  assert.throws(() => net.connect(443, "api.anthropic.com"), /BlockedByTestGuard[\s\S]*net:\/\/api\.anthropic\.com/);
  assert.throws(() => net.createConnection({ host: "open.feishu.cn", port: 443 }), /net:\/\/open\.feishu\.cn/);
  assert.throws(() => tls.connect({ host: "api.minimaxi.com", port: 443 }), /tls:\/\/api\.minimaxi\.com/);
  assert.throws(() => new net.Socket().connect(80, "example.com"), /net:\/\/example\.com/);
  // Loopback and Unix sockets stay open: the refusal comes from the stack, not the guard.
  await new Promise<void>(resolve => {
    const socket = net.connect(9, "127.0.0.1");
    socket.on("error", error => {
      assert.doesNotMatch(String(error), /BlockedByTestGuard/);
      resolve();
    });
  });
});

test("what a test spawns cannot reach out either, where the OS can be asked (INV-1238)", async () => {
  const { spawnSync } = await import("node:child_process");
  const osNet = process.env.AGENTBOX_TEST_OS_NET;
  assert.ok(osNet === "denied" || osNet === "unavailable", `the runner says which layer is in force (got ${osNet})`);
  const probe = spawnSync("curl", ["-sS", "-m", "5", "-o", "/dev/null", "https://example.com"], { encoding: "utf8" });
  if (osNet === "denied") {
    assert.notEqual(probe.status, 0, `a spawned curl must fail under the OS deny (status ${probe.status}, ${probe.stderr.trim()})`);
    if(process.platform === "darwin") {
      // No Node guard in this child, no DNS, and no reliance on a working Internet route.
      // A timeout/refused/no-route error cannot prove the Seatbelt rule still denies egress.
      const direct=spawnSync(process.execPath,["-e",`
        const socket=require('node:net').connect({host:'192.0.2.1',port:443});
        socket.setTimeout(1000,()=>process.exit(3));
        socket.on('connect',()=>process.exit(4));
        socket.on('error',error=>{process.stdout.write(error.code);process.exit(['EPERM','EACCES'].includes(error.code)?0:2);});
      `],{encoding:"utf8",timeout:3000});
      assert.equal(direct.status,0,`the OS must deny raw non-loopback TCP, not just fail DNS: ${direct.stdout} ${direct.stderr}`);
      assert.match(direct.stdout,/^(EPERM|EACCES)$/);
    }
  } else {
    // Said, not hidden: on this machine the OS layer is missing and only Node's calls are guarded.
    console.error("[test-guards] OS network layer unavailable here; spawned processes are not denied (the runner said so)");
  }
});

test("a test file run on its own, without the runner or any marker, still cannot reach the live installation (INV-3484)", async () => {
  // `node --test one-file.test.ts` is how a single test is run while writing it, and it skips the runner that sets the
  // marker. A test that built a ledger on its default path wrote into a person's installation that way (2026-12-22).
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync, existsSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "agentbox-guard-direct-"));
  try {
    const config = new URL("../config.ts", import.meta.url).href;
    const body = `const { agentboxHome } = await import(${JSON.stringify(config)}); console.log("HOME_IS=" + agentboxHome());`;
    writeFileSync(join(dir, "probe.test.mjs"), `import { test } from "node:test";\ntest("probe", async () => { ${body} });\n`);
    writeFileSync(join(dir, "product.mjs"), body);
    const { AGENTBOX_TEST: _marker, AGENTBOX_HOME: _home, NODE_TEST_CONTEXT: _context, ...rest } = process.env;
    const run = (...args: string[]) => spawnSync(process.execPath, ["--experimental-transform-types", "--no-warnings", ...args], { encoding: "utf8", env: { ...rest, HOME: dir } });

    for (const args of [["--test", join(dir, "probe.test.mjs")], [join(dir, "probe.test.mjs")]]) {
      const probe = run(...args);
      assert.notEqual(probe.status, 0, `the default must be refused (${args.join(" ")}): ${probe.stdout.slice(-300)}`);
      assert.match(probe.stdout + probe.stderr, /must not touch the live installation/);
      assert.doesNotMatch(probe.stdout, /HOME_IS=/);
    }
    assert.ok(!existsSync(join(dir, ".agentbox")), "and nothing was created under the home it would have used");

    // A process that is not a test is answered as before.
    const product = run(join(dir, "product.mjs"));
    assert.equal(product.stdout.trim(), `HOME_IS=${join(dir, ".agentbox")}`, product.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a test cannot reach the live installation by accident", () => {
  // The failure this prevents was real and silent: the orchestrator opens its usage
  // ledger off this path, so the resume tests appended to a person's actual spend
  // record on every run until 2026-09-01.
  const previous = process.env.AGENTBOX_HOME;
  try {
    delete process.env.AGENTBOX_HOME;
    assert.throws(() => agentboxHome(), /must not touch the live installation/);
    // With somewhere of its own, it answers normally.
    process.env.AGENTBOX_HOME = "/tmp/agentbox-guard-probe";
    assert.equal(agentboxHome(), "/tmp/agentbox-guard-probe");
  } finally {
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
  }
});

test("the run carries no credential a test could accidentally depend on", () => {
  // The allowlist is in scripts/test-env.mjs; this is the claim it exists to make.
  // Checked by shape rather than by name, so a credential added next month is covered
  // by a rule written today.
  const leaked = Object.keys(process.env).filter(key =>
    /(_API_KEY|_SECRET|_TOKEN|_APP_ID|_CLIENT_ID|PASSWORD)$/.test(key)
  );
  assert.deepEqual(leaked, [], `credentials visible to tests: ${leaked.join(", ")}`);
});
