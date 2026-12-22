/**
 * Every `docker` the image scripts run goes through here, and nothing they print about it comes
 * any other way (INV-2014). The Docker daemon's proxy may carry an account — `http://user:pass@…`
 * — and Docker repeats it: a failed `buildx create` reports its own command line, `buildx inspect`
 * lists the builder's driver options, a build's progress names the proxy it failed through. So the
 * one place that starts a docker process is the one place its output is redacted on the way to a
 * person: stdout and stderr line by line as they arrive (a build's output is not held in memory), and
 * the error a failure throws. No subcommand is special. What a caller reads back is the raw answer:
 * it decides things from it (which driver a builder has), and redaction is for display only — a
 * short password redacted out of `docker-container` would change the decision.
 */
import { spawn } from "node:child_process";

/** A proxy address with any account and password replaced, for printing. */
export function redactProxy(address) {
  return address.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/i, "$1***@");
}

/** From this length a password is not taken for part of an ordinary word: it is hidden inside a longer run of letters too. */
const WORD_LENGTH = 4;
const PASSWORD_FIELD = /((?:password|passwd|passphrase)(?:\\?["'])?[ \t]*[=:][ \t]*|--password[ \t]+)(?:(\\?["']).*?\2|[^\s"',;&}\]]+)/gi;

/** A known proxy's password, as written and decoded; none when its address carries no account. */
function passwordsOf(address) {
  const account = /^[a-z][a-z0-9+.-]*:\/\/(.*)@/i.exec(address)?.[1] ?? "";
  const written = account.includes(":") ? account.slice(account.indexOf(":") + 1) : "";
  try { return [written, decodeURIComponent(written)].filter(Boolean); } catch { return [written].filter(Boolean); }
}

/**
 * Text for a person with every proxy account gone, whatever the password's length: any `scheme://user:pass@` in it, the
 * value of any password field, and each known proxy's password on its own. A password too short to tell from a letter of
 * an ordinary word is hidden wherever it stands by itself, and left inside a word (`a` in `failed`), or nothing could be
 * read. A bare user name is left: it is no secret.
 */
export function redactProxies(text, proxy = {}) {
  let out = String(text ?? "");
  const secrets = new Set(Object.values(proxy).flatMap(passwordsOf));
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    if (secret.length >= WORD_LENGTH) { out = out.split(secret).join("***"); continue; }
    const literal = secret.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])`, "gu"), "***");
  }
  // After the known ones: a password may hold what ends a field or an address here (a comma), and half of it would be left.
  return out.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s"',]*@/gi, "$1***@").replace(PASSWORD_FIELD, "$1***");
}

const PROXY_FORMAT = "[{{json .HTTPProxy}},{{json .HTTPSProxy}},{{json .NoProxy}}]";

/** `docker info`'s proxy answer as `{ http_proxy, https_proxy, no_proxy }`, the unset ones left out; anything unreadable is no proxy. */
export function parseDaemonProxy(raw) {
  let values;
  try { values = JSON.parse(String(raw)); } catch { return {}; }
  if (!Array.isArray(values)) return {};
  const [http, https, no] = values.map(value => typeof value === "string" ? value.trim() : "");
  return Object.fromEntries(Object.entries({ http_proxy: http, https_proxy: https, no_proxy: no }).filter(([, value]) => value));
}

/** Writes `stream` to `write` a line at a time, each through `redact`; a line is never split, so neither is an account. */
function pipeLines(stream, write, redact) {
  let pending = "";
  stream.setEncoding("utf8");
  stream.on("data", chunk => {
    pending += chunk;
    const lines = pending.split(/(?<=\n|\r)/);
    pending = /[\r\n]$/.test(lines.at(-1)) ? "" : lines.pop();
    for (const line of lines) write(redact(line));
  });
  return () => { if (pending) write(redact(pending)); pending = ""; };
}

/**
 * The docker runner. `proxy()` asks the daemon once for its proxy — what the release builder is
 * given, and what every later line is redacted against; it is the one answer read unredacted, and it
 * is never printed. `run(args, { capture, quiet })` runs `docker args`: stdout is streamed to the
 * terminal, or with `capture` returned raw to the caller, who must not print it; stderr is streamed
 * unless `quiet`, and its last lines go with a failure. Everything shown, and the failure, is redacted.
 */
export function dockerBoundary({ command = "docker", spawnImpl = spawn, stdout = process.stdout, stderr = process.stderr } = {}) {
  let known;
  const learn = () => known ??= new Promise(resolve => {
    const child = spawnImpl(command, ["info", "--format", PROXY_FORMAT], { stdio: ["ignore", "pipe", "ignore"] });
    let raw = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => { raw += chunk; });
    child.on("error", () => resolve({}));
    child.on("close", code => resolve(code === 0 ? parseDaemonProxy(raw) : {}));
  });
  const run = async (args, { capture = false, quiet = false } = {}) => {
    const proxy = await learn();
    const redact = text => redactProxies(text, proxy);
    return new Promise((resolve, reject) => {
      const child = spawnImpl(command, args, { stdio: ["inherit", "pipe", "pipe"] });
      let captured = "";
      const tail = [];
      if (capture) { child.stdout.setEncoding("utf8"); child.stdout.on("data", chunk => { captured += chunk; }); }
      const flushOut = capture ? () => {} : pipeLines(child.stdout, line => stdout.write(line), redact);
      const flushErr = pipeLines(child.stderr, line => {
        tail.push(line.trimEnd());
        if (tail.length > 20) tail.shift();
        if (!quiet) stderr.write(line);
      }, redact);
      child.on("error", error => reject(new Error(redact(`docker ${args.join(" ")}: ${error.message}`))));
      child.on("close", code => {
        flushOut(); flushErr();
        if (code === 0) { resolve(capture ? captured : undefined); return; }
        const said = tail.filter(Boolean).join("\n");
        reject(new Error(redact(`docker ${args.join(" ")} exited ${code}${said ? `:\n${said}` : ""}`)));
      });
    });
  };
  return { proxy: learn, run };
}
