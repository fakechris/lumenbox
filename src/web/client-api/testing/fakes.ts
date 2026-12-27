/**
 * Two things outside the server that the client API's tests stand in for on loopback: an agent's sandbox (a box daemon that
 * keeps what is uploaded to it) and a model that answers from a script. Test-only (`testing/` is not production code).
 */

import { neutralBrief } from "../../../host/testing/brief.ts";
import type { TestContext } from "node:test";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { BOXD_PROTOCOL } from "../../../protocol/index.ts";

/** A box daemon: health, uploads kept by path, listings of what was uploaded, desktop sockets held open, and an empty answer for anything else. */
export async function fakeBox(t: TestContext) {
  const uploads = new Map<string, Buffer>(), files = new Map<string, string>();
  const clipboard = { calls: [] as { path: string; body: unknown }[], text: "From the desktop", fail: false };
  const desktop = { running: true, started: 0, onList: async () => {} };
  const parts = new Map<string, { size: number; sha256: string; largest: number }>(), writing = new Map<string, { size: number; hash: ReturnType<typeof createHash>; largest: number }>();
  const daemon = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) as Record<string, string> : {};
    res.setHeader("content-type", "application/json");
    if (req.url === "/health") { res.end(JSON.stringify({ ok: true, protocol: BOXD_PROTOCOL })); return; }
    if (req.url === "/displays") {
      try { await desktop.onList(); } catch { res.writeHead(500).end("{}"); return; }
      res.end(JSON.stringify(desktop.running ? Array.from({ length: 12 }, (_, index) => ({ index })) : []));
      return;
    }
    if (req.url === "/displays/ensure") desktop.started += 1;
    if (req.url === "/clipboard/read" || req.url === "/clipboard/write") {
      clipboard.calls.push({ path: req.url, body });
      if (clipboard.fail) { res.statusCode = 400; res.end(JSON.stringify({ error: "Clipboard unavailable" })); return; }
      if (req.url === "/clipboard/write") clipboard.text = body.text!;
      res.end(JSON.stringify({ text: clipboard.text, ...(req.url === "/clipboard/write" && (body as { paste?: boolean }).paste === true ? { pasted: true } : {}) }));
      return;
    }
    // A file's bytes as they are now, from what was uploaded: gone, the daemon's 404.
    if (req.url === "/fs/download") {
      const kept = uploads.get(body.path!);
      if (kept === undefined) { res.statusCode = 404; res.end(JSON.stringify({ error: `no such file: ${body.path}` })); return; }
      res.end(JSON.stringify({ path: body.path, size: kept.length, media_type: "application/octet-stream", base64: kept.toString("base64") }));
      return;
    }
    if (req.url === "/fs/upload") { uploads.set(body.path!, Buffer.from(body.base64!, "base64")); res.end(JSON.stringify({ path: body.path, bytes: uploads.get(body.path!)!.length })); return; }
    // A file in parts (boxd upload-part.ts), kept as its size, its digest and its largest part, never whole: a test sends 150 MB.
    if (req.url === "/fs/upload-part") {
      const part = Buffer.from(String(body.base64 ?? ""), "base64"), key = `${body.path}\n${body.id}`, open = writing.get(key) ?? { size: 0, hash: createHash("sha256"), largest: 0 };
      if ((body as { abort?: boolean }).abort === true) { writing.delete(key); res.end(JSON.stringify({ path: body.path, size: 0 })); return; }
      if (Number(body.offset) !== open.size) { res.statusCode = 400; res.end(JSON.stringify({ error: `part at ${body.offset} refused` })); return; }
      open.hash.update(part); open.size += part.length; open.largest = Math.max(open.largest, part.length); writing.set(key, open);
      if ((body as { done?: boolean }).done === true) { writing.delete(key); parts.set(body.path!, { size: open.size, sha256: open.hash.digest("hex"), largest: open.largest }); }
      res.end(JSON.stringify({ path: body.path, size: open.size }));
      return;
    }
    // Text files put here by a test, read and written whole (a routine's SKILL.md, INV-2264); any other read answers as before.
    if (req.url === "/fs/read" && files.has(body.path!)) {
      const content = files.get(body.path!)!;
      res.end(JSON.stringify({ path: body.path, content, total_lines: content.split("\n").length, truncated: false }));
      return;
    }
    if (req.url === "/fs/write") { files.set(body.path!, body.content!); res.end(JSON.stringify({ path: body.path, bytes: Buffer.byteLength(body.content!) })); return; }
    if (req.url === "/fs/list") {
      const prefix = `${body.path}/`, entries = new Map<string, string>();
      for (const path of [...uploads.keys(), ...parts.keys()]) if (path.startsWith(prefix)) entries.set(path.slice(prefix.length), "file");
      for (const path of files.keys()) if (path.startsWith(prefix)) { const [name, ...deeper] = path.slice(prefix.length).split("/"); entries.set(name!, deeper.length > 0 ? "directory" : "file"); }
      res.end(JSON.stringify({ entries: [...entries].map(([name, type]) => ({ name, type, size: 1 })) }));
      return;
    }
    res.end(JSON.stringify({ entries: [], skills: [], recordings: [], sessions: [], jobs: [], stdout: "", stderr: "", exit_code: 0 }));
  });
  // A desktop's socket: answered as a WebSocket, held open, and named by the path it asked for.
  const sockets: { path: string; socket: import("node:net").Socket }[] = [];
  daemon.on("upgrade", (req, socket) => {
    sockets.push({ path: req.url ?? "", socket: socket as import("node:net").Socket });
    socket.on("error", () => {});
    socket.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: x\r\n\r\n");
  });
  await new Promise<void>(resolve => daemon.listen(0, "127.0.0.1", resolve));
  t.after(() => { for (const held of sockets) held.socket.destroy(); daemon.closeAllConnections(); daemon.close(); });
  return { uploads, files, parts, sockets, clipboard, desktop, port: (daemon.address() as { port: number }).port };
}

/** The card the scripted model draws, and its one action. */
export const CARD = [
  { id: "root", component: "Column", children: ["title", "pick"] },
  { id: "title", component: "Text", text: "Which cover?", variant: "h3" },
  { id: "pick", component: "Button", child: "pick-label", action: { event: { name: "pick", context: { choice: "blue" } } } },
  { id: "pick-label", component: "Text", text: "Blue" },
];

/**
 * An Anthropic-compatible model on loopback, answering from a script: "Draw a card" is answered with a ShowUI call, whose
 * result is answered once `release` is called (the turn stays open meanwhile, so the card's work is live); "Ask me" with an
 * AskUser question to the person who wrote it (something new waits on them); anything else with "Done.". Every request is
 * kept, to count the turns a message made.
 */
export async function scriptedModel(t: TestContext) {
  const requests: { tools: number; last: string; history: string }[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const model = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}") as { stream?: boolean; tools?: unknown[]; messages?: { role: string; content: unknown }[] };
    const brief = neutralBrief((body as { system?: unknown }).system);
    if (brief) { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(brief)); return; }
    const lastMessage = body.messages?.at(-1);
    const last = typeof lastMessage?.content === "string" ? lastMessage.content : JSON.stringify(lastMessage?.content ?? "");
    requests.push({ tools: body.tools?.length ?? 0, last, history: JSON.stringify(body.messages) });
    const drawn = /tool_result/.test(last) && /"tu-card"/.test(last);
    if (drawn) await held;
    if (last.includes("Hold the draft.")) await new Promise(resolve => setTimeout(resolve, 1500));
    const content = /Show the colour choices/.test(last) && !drawn
      ? [{ type: "tool_use", id: "tu-card", name: "ShowUI", input: {
        surface: "colours", lang: 'root = Row([r, b])\nr = Button(red, "pick_red")\nred = Text("Red")\nb = Button(blue, "pick_blue")\nblue = Text("Blue")',
      } }]
      : /Draw a card/.test(last) && !drawn
      ? [{ type: "tool_use", id: "tu-card", name: "ShowUI", input: { surface: "pick", title: "Pick a cover", components: CARD } }]
      : /Ask me/.test(last) && !/tool_result/.test(last) ? [{ type: "tool_use", id: "tu-ask", name: "AskUser", input: { question: "Which font, serif or sans?", default: "Use serif." } }]
        : [{ type: "text", text: last.includes("on card colours") && last.includes("pick_blue") ? "Blue selected." : "Done." }];
    const stop = content[0]!.type === "tool_use" ? "tool_use" : "end_turn";
    const message = { id: `msg_${requests.length}`, type: "message", role: "assistant", model: "scripted", content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (body.stream !== true) { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(message)); return; }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type: string, data: Record<string, unknown>) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send("message_start", { message: { ...message, content: [], stop_reason: null } });
    content.forEach((block, index) => {
      if (block.type === "text") {
        send("content_block_start", { index, content_block: { type: "text", text: "" } });
        send("content_block_delta", { index, delta: { type: "text_delta", text: (block as { text: string }).text } });
      } else {
        send("content_block_start", { index, content_block: { ...block, input: {} } });
        send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify((block as { input: unknown }).input) } });
      }
      send("content_block_stop", { index });
    });
    send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
    send("message_stop", {});
    res.end();
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  t.after(() => { release(); model.closeAllConnections(); model.close(); });
  return { url: `http://127.0.0.1:${(model.address() as { port: number }).port}`, requests, release: () => release() };
}
