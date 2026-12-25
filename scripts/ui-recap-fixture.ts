/**
 * The server the recap's browser check talks to (docs/137, scripts/ui-recap.mjs): the real web server on a temporary
 * AGENTBOX_HOME, a scripted model on loopback that counts what it is asked, and an in-memory sandbox with two routines.
 *
 * Nova's conversation was left three hours ago, and three of Nova's routines ended since: one done twice, one that never
 * said how it went, one that failed. Mira's is empty, with a routine to run while somebody watches. The host here waits no
 * quiet minutes, so that a check does not either.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AgentRegistry } from "../src/agents/registry.ts";
import { agentboxHome } from "../src/config.ts";
import { Principals } from "../src/host/principals.ts";
import { resolveProviderPreset } from "../src/host/provider.ts";
import { RunLedger } from "../src/host/routine-ledger.ts";
import { scheduleLogPath } from "../src/host/schedule.ts";
import { startWebServer } from "../src/web/server.ts";

if (!process.env.AGENTBOX_HOME || process.env.AGENTBOX_HOME === join(homedir(), ".agentbox")) {
  process.stderr.write("ui-recap-fixture: set AGENTBOX_HOME to a fresh temporary directory; it writes a roster, agents and routines there.\n");
  process.exit(2);
}
const zh = process.argv.includes("--zh"), say = (en: string, chinese: string) => (zh ? chinese : en);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

mkdirSync(agentboxHome(), { recursive: true });
writeFileSync(join(agentboxHome(), "config.json"), JSON.stringify({ quiet: { minutes: 0 }, rates: { scripted: { inputPerM: 0.1, outputPerM: 0.1 } } }));
new Principals().save([{ id: "chris", name: "Chris", role: "admin", identities: ["web:chris"] }]);
const registry = new AgentRegistry(join(agentboxHome(), "agents"));
const nova = registry.create({ name: "Nova" }), mira = registry.create({ name: "Mira" });
const talk = [
  say("Draft the launch post for the export fix. Leave the numbers open, I will send them.", "写一下导出修复的发布稿。数字先空着，我来发给你。"),
  say("The draft is in launch-post.md. Two numbers are left open: how many exports failed in November, and how many people were affected. Everything else is checked against the release notes.",
    "初稿在 launch-post.md 里。有两个数字还空着：11 月有多少次导出失败、影响了多少人。其余内容都和发布说明核对过了。导出的时区问题写在第二段，截图用的是修复之后的版本。"),
  say("Good. Keep the second paragraph short.", "好。第二段短一点。"),
  say("Done: the second paragraph is two sentences now. The post is ready as soon as you send the two numbers.", "改好了：第二段现在是两句话。你把两个数字发来，稿子就可以发布了。"),
];
talk.forEach((text, i) => registry.appendTranscript(nova.id, { role: i % 2 ? "assistant" : "user", text, at: ago(190 - i * 3), ...(i % 2 ? {} : { fromPerson: true as const }) }));

const routines = {
  "morning-digest": say("Morning digest", "早间摘要"), "competitor-watch": say("Competitor watch", "竞品动态"), "nightly-backup": say("Nightly backup check", "夜间备份检查"),
  "weekly-numbers": say("Weekly numbers", "每周数据"),
};
const files = new Map<string, string>();
for (const [slug, name] of Object.entries(routines)) {
  const agent = slug === "weekly-numbers" ? "Mira" : "Nova";
  files.set(`/home/box/work/skills/${slug}/SKILL.md`, `---\nname: ${name}\ndescription: ${name}\nschedule: "0 4 1 1 *"\nmode: auto\nagent: ${agent}\n---\n${name}: look, then say what you found.\n`);
}
const ledger = new RunLedger(scheduleLogPath(), () => registry.box.id, () => {});
const ran = (slug: string, minutes: number, end: { result: "done" | "failed" | "unreported"; said?: string; reason?: string }) => {
  const run = `${slug}-${minutes}`;
  ledger.append(slug, "started", ago(minutes + 6), { run, agent: nova.id, trigger: "window", conversation: `routine/${slug}` });
  ledger.append(slug, "finished", ago(minutes), { run, agent: nova.id, ms: 360_000, ...end });
};
ran("morning-digest", 170, { result: "done", said: say("Four stories, one about export time zones.", "四条新闻，其中一条说的是导出时区。") });
ran("nightly-backup", 120, { result: "failed", reason: say("the backup disk is full", "备份磁盘已满") });
ran("competitor-watch", 75, { result: "unreported", reason: "routine ended without calling ReportRoutineOutcome" });
ran("morning-digest", 20, { result: "done", said: say("Three stories, nothing on exports.", "三条新闻，没有和导出有关的。") });

const recaps: string[] = [];
interface Block { type: string; [key: string]: unknown }
function answer(body: { system?: unknown; tools?: { name: string }[]; messages?: unknown[] }): Block[] {
  const system = JSON.stringify(body.system ?? ""), told = JSON.stringify(body.messages ?? []);
  if (system.includes("Write the recap they read first")) {
    recaps.push(told);
    return [{ type: "text", text: told.includes("weekly") || told.includes(routines["weekly-numbers"])
      ? say("The weekly numbers are in: 214 exports, none failed.", "每周数据出来了：214 次导出，没有失败。")
      : say("The launch post is ready except for two numbers you are sending. The backup check failed because its disk is full, and I can't tell how the competitor watch went.",
        "发布稿只差你要发来的两个数字。夜间备份检查失败了，原因是磁盘已满；竞品动态那次运行没有说明结果。") }];
  }
  if (body.tools?.some(tool => tool.name === "ReportRoutineOutcome") && !told.includes("scripted-outcome")) {
    return [{ type: "tool_use", id: "scripted-outcome", name: "ReportRoutineOutcome", input: { outcome: "done", reason: "214 exports, none failed" } }];
  }
  return [{ type: "text", text: told.includes("scripted-outcome") ? say("214 exports this week, none failed.", "本周导出 214 次，没有失败。") : say("Got it.", "收到。") }];
}
const model = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", chunk => { chunks.push(chunk as Buffer); });
  req.on("end", () => {
    if (req.url === "/recaps") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(recaps)); return; }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { stream?: boolean }, blocks = answer(body), stop = blocks.some(block => block.type === "tool_use") ? "tool_use" : "end_turn";
    const message = { id: `msg_${Math.random().toString(36).slice(2)}`, type: "message", role: "assistant", model: "scripted", stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } };
    if (body.stream !== true) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ...message, content: blocks, stop_reason: stop })); return; }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (data: { type: string; [key: string]: unknown }) => res.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
    send({ type: "message_start", message: { ...message, content: [] } });
    for (const [index, block] of blocks.entries()) {
      const text = block.type === "text";
      send({ type: "content_block_start", index, content_block: text ? { type: "text", text: "" } : { ...block, input: {} } });
      send({ type: "content_block_delta", index, delta: text ? { type: "text_delta", text: block.text } : { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
      send({ type: "content_block_stop", index });
    }
    send({ type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10 } });
    send({ type: "message_stop" }); res.end();
  });
});
await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
const modelUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;
process.env.SCRIPTED_MODEL_KEY = "not-a-real-key";

const box: Record<string, unknown> = {
  health: async () => ({ ok: true, protocol: 1 }),
  listDir: async (dir: string) => {
    const children = new Map<string, string>();
    for (const path of files.keys()) {
      if (!path.startsWith(`${dir}/`)) continue;
      const [name, ...rest] = path.slice(dir.length + 1).split("/");
      children.set(name!, rest.length > 0 ? "directory" : "file");
    }
    return { path: dir, entries: [...children].map(([name, type]) => ({ name, type, size: 1 })) };
  },
  readFile: async (path: string) => {
    const content = files.get(path);
    if (content === undefined) throw new Error("file not found");
    return { path, content, total_lines: content.split("\n").length, truncated: false };
  },
  writeFile: async (path: string, content: string) => { files.set(path, content); return { path, bytes: content.length }; },
  exec: async () => ({ exit_code: 0, stdout: "", stderr: "" }),
};
const fakeBox = new Proxy(box, { get: (_target, name) => name === "then" ? undefined : box[String(name)] ?? (async () => ({})) });
let base = "";
const stop = await startWebServer({
  port: 0, host: "127.0.0.1", useBox: true, token: "recap", onReady: url => { base = url; }, onLog: line => { process.stderr.write(`${line}\n`); },
  boxProvisioner: { kind: "attached", label: "recap box", boxName: "recap-box", endpoint: async () => ({ url: "http://127.0.0.1:9", token: "recap" }), connect: async () => fakeBox } as never,
  provider: { ...resolveProviderPreset("anthropic")!, label: "Scripted", model: "scripted", keyEnv: "SCRIPTED_MODEL_KEY", baseUrl: modelUrl },
});
process.stdout.write(JSON.stringify({ base, model: modelUrl, nova: nova.id, mira: mira.id }) + "\n");
process.on("SIGTERM", () => { stop(); model.close(); process.exit(); });
