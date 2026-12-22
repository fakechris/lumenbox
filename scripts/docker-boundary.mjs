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

/**
 * Text for a person with every proxy account gone: any `scheme://user:pass@` in it, and each known
 * proxy's password wherever it appears on its own, as written or decoded, when it is at least
 * MIN_BARE_SECRET characters. A bare user name is left: it is no secret. A shorter password on its own
 * is no meaningful disclosure, and starring every occurrence of one letter would leave nothing to read.
 */
export const MIN_BARE_SECRET = 4;

export function redactProxies(text, proxy = {}) {
  let out = String(text ?? "").replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s"',]*@/gi, "$1***@");
  for (const value of Object.values(proxy)) {
    let url;
    try { url = new URL(value); } catch { continue; }
    const secrets = [url.password].filter(Boolean).flatMap(raw => { try { return [raw, decodeURIComponent(raw)]; } catch { return [raw]; } })
      .filter(secret => secret.length >= MIN_BARE_SECRET);
    for (const secret of [...new Set(secrets)].sort((a, b) => b.length - a.length)) out = out.split(secret).join("***");
  }
  return out;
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
