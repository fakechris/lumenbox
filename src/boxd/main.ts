import { daemonBuild } from "./build.ts";
import { X11_DESKTOP_CAPABILITIES } from "../cua/x11-executor.ts";
import { webpToJpeg } from "../cua/jpeg.ts";
import { withCdpAuthority } from "./cdp.ts";
/**
 * boxd — the in-box daemon.
 *
 * Runs inside the container as the unprivileged `box` user and exposes computer-use,
 * shell, and filesystem operations over HTTP on BOXD_PORT. This is the only thing
 * the host talks to; the host never runs xdotool or ffmpeg itself.
 *
 * Auth is a bearer token from BOXD_TOKEN. The port is published to the Docker host,
 * so on a remote engine it is reachable by anything that can route to that host —
 * the token is the only thing standing between the network and a shell in the box.
 */

import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { connect as netConnect, type Socket } from "node:net";
import { execFile } from "node:child_process";
import { createReadStream, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { resolveRange } from "./range.ts";
import { homedir } from "node:os";
import { BoxdTokens } from "./token-store.ts";
import {
  computerOutcome,
  actionOutcome,
  BOXD_PORT,
  BOXD_PROTOCOL,
  type ClipboardReadRequest,
  type ClipboardResult,
  type ClipboardWriteRequest,
  type BrowserRequest,
  type BrowserResponse,
  type ComputerRequest,
  type ComputerResult,
  type ExecRequest,
  type ExecResult,
  type JobStartedResult,
  type JobStatus,
  type JobWaitRequest,
  type JobWaitResult,
  type AcpOpenRequest,
  type AcpOpenResult,
  type AcpSendRequest,
  type AcpSendResult,
  type AcpReplyRequest,
  type AcpEventsRequest,
  type AcpEventsResult,
  type AcpCloseRequest,
  type AcpSessionStatus,
  type DisplayInfo,
  type EnsureDisplayRequest,
  type EnsureDisplayResult,
  type HealthResult,
  type ListDirRequest,
  type ListDirResult,
  type DownloadFileRequest,
  type DownloadFileResult,
  type UploadFileRequest,
  type UploadFileResult,
  type ReadFileRequest,
  type ReadFileResult,
  type RecordListResult,
  type RecordStartRequest,
  type RecordStopRequest,
  type RecordingInfo,
  type WriteFileRequest,
  type WriteFileResult,
  type XWatchdogQuery,
  type XWatchdogEventsResult,
  type DisplayControlRequest,
  type BrowserEndpointRequest,
  type BrowserEndpointUnregisterRequest,
  type BrowserEndpointResult,
  type DisplayGuardRevokeRequest,
  type TeachQueueList,
  type TeachClaimResult,
  type TeachDoneRequest,
} from "../protocol/index.ts";
import { DisplayManager, DisplayOwnershipError, DisplayGuardError, UserInControlError } from "./displays.ts";
import { borrowDesktop, returnDesktop } from "./borrowed-desktop.ts";
import { CdpError } from "./cdp.ts";
import { TeachService, TeachBindingConflict, defaultInputSpawner } from "./teach-service.ts";
import { copyTeachBinding, isDisplayIndex } from "../protocol/index.ts";
import { HEADLESS_NOTE, headlessFetch, withRecovery } from "./browser-recovery.ts";
import { detectDisplay, getDisplay, parseDisplayNum } from "../cua/display.ts";
import { readClipboard, writeClipboard } from "./clipboard-service.ts";
import { startBoxEgress } from "./browser-egress.ts";
import { CALL_ENV, CallRegistry, callEnvironment } from "../egress/call.ts";
import { RecordService, RECORDINGS_DIR, recordingRetentionFrom } from "./record-service.ts";
import { AGENT_NICE, reapSpool, runShell, withoutBoxToken } from "./shell-service.ts";
import { AcpOpenError, AcpService } from "./acp-service.ts";
import { JobService } from "./job-service.ts"; import { JobLimitError, jobLimitsFrom } from "./job-limits.ts"; import { logLimitsFrom } from "./log-retention.ts"; import { diskSpace, outputLimitsFrom } from "./job-output-guard.ts";
import { BrowserService, StaleSnapshotError, IrreversibleActionError } from "./browser-service.ts";
import { handleSiteSessionOp } from "./browser-session-handoff.ts";
import { BrowserEndpointRegistry, EndpointConflictError } from "./browser-endpoints.ts";
import { currentRoots, DOWNLOAD_ROOT, downloadFile, listDir, readFile, uploadFile, writeFile } from "./fs-service.ts";
import { headlessRefusal } from "./headless.ts"; import { ConfinementRefused, confinementFor } from "./confinement.ts"; import { nativeScreenFor } from "./native-screen.ts";
import { XWatchdogService } from "./xwatchdog-service.ts"; import { uploadPart } from "./upload-part.ts";
import { DesktopOperations } from "./desktop-operations.ts";
import { ComputerExecutionError, DesktopTargetError, isComputerWrite } from "../cua/execution.ts";

const MAX_BODY_BYTES = 32 * 1024 * 1024;
const startedAt = Date.now();

const display = getDisplay();
const token = process.env.BOXD_TOKEN ?? "";
/** What opens the daemon: BOXD_TOKEN, or the token a rotation put in its place (token-store.ts, docs/106 §5 R7). */
const tokens = new BoxdTokens(token, process.env.BOXD_TOKEN_STATE ?? join(homedir(), ".config", "lumenbox", "boxd-token.json"), undefined, line => log(line));
/** A box with no desktop by design (INV-438): nothing that needs X is started or served. */
const HEADLESS = process.env.BOXD_HEADLESS === "1"; /* an organisation node may open its own screen (INV-1707): */ const nativeScreen = nativeScreenFor({ headless: HEADLESS, enabled: process.env.BOXD_NATIVE_SCREEN === "1", helper: process.env.BOXD_NATIVE_SCREEN_HELPER, log: line => log(line) }); /* and on it every agent process runs under the OS sandbox, or not at all (INV-1700): */ const confinement = confinementFor({ headless: HEADLESS, screenOpen: nativeScreen !== undefined, roots: () => currentRoots(), workDir: process.env.AGENTBOX_WORK_DIR, ...(process.env.SSH_AUTH_SOCK !== undefined ? { sshAuthSock: process.env.SSH_AUTH_SOCK } : {}), egressPort: () => egressProxyPort, log: line => log(line) });

const displays = new DisplayManager(line => log(line), undefined, nativeScreen?.runtime); // the machine's own screen is desktop 1 where a node opened it
const desktopOperations = new DesktopOperations();
const recorder = new RecordService(line => log(line), undefined, undefined, recordingRetentionFrom(process.env)); setInterval(() => recorder.prune(), 3_600_000).unref(); // recordings expire by age and size (INV-1949)
const xwatchdog = new XWatchdogService();

/** The desktop `box shot` and the smoke test look at when none is named. */
const defaultDisplayIndex = (() => {
  try {
    return parseDisplayNum(display);
  } catch {
    return 1;
  }
})();

function log(message: string): void {
  process.stdout.write(`[boxd] ${message}\n`);
}

// An empty configured token means auth is disabled; refused at startup rather than serving a shell to the network.
const authorized = (req: IncomingMessage): boolean => tokens.accepts(presentedToken(req));
const presentedToken = (req: IncomingMessage): string => (req.headers.authorization ?? "").startsWith("Bearer ") ? (req.headers.authorization ?? "").slice(7) : "";

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpError(413, `Request body exceeds ${MAX_BODY_BYTES} bytes`);
    }
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    throw new HttpError(400, `Malformed JSON body: ${describe(error)}`);
  }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

/** The crash log PID 1 keeps, newest last and bounded. */
const CRASH_LOG = process.env.BOX_CRASH_LOG ?? "/tmp/agentbox-crashes.jsonl";
const CRASH_LIMIT = 20;

function recentCrashes(): HealthResult["crashes"] {
  try {
    return readFileSync(CRASH_LOG, "utf8")
      .split("\n")
      .filter(line => line.trim() !== "")
      .slice(-CRASH_LIMIT)
      .flatMap(line => {
        try {
          return [JSON.parse(line)];
        } catch {
          // A line written while the file was being appended to. One record is not worth
          // failing a health check over.
          return [];
        }
      });
  } catch {
    // No crashes recorded, or no log yet.
    return [];
  }
}

function containerMemory(): { memory_bytes?: number } {
  try {
    const bytes = Number(readFileSync("/sys/fs/cgroup/memory.current", "utf8").trim());
    return Number.isSafeInteger(bytes) && bytes >= 0 ? { memory_bytes: bytes } : {};
  } catch { return {}; }
}

async function handleHealth(): Promise<HealthResult> {
  // Never block on a desktop coming up: shell and fs work without one, and the
  // container health check must not hang while Xvfb starts.
  const running = displays.list();
  const primary = running.find(entry => entry.index === defaultDisplayIndex);
  // Default desktop resolution even before registration: after a restart the desktop is up.
  let resolution = primary?.resolution;
  if (resolution === undefined && !HEADLESS) {
    try {
      resolution = (await detectDisplay(display)).resolution;
    } catch {
      // Genuinely no display yet.
    }
  }
  return {
    ok: true,
    version: daemonBuild.version, build: daemonBuild,
    ...(imageContract() !== undefined ? { contract: imageContract()! } : {}),
    protocol: BOXD_PROTOCOL,
    ...(!HEADLESS || nativeScreen !== undefined ? { desktop_driver: nativeScreen?.capabilities ?? X11_DESKTOP_CAPABILITIES, desktop_contract: { version: 1 as const, snapshot_refs: true as const, final_observation: true as const, batch_progress: true as const } } : {}),
    display, work_dir: DOWNLOAD_ROOT,
    ...(HEADLESS ? { headless: true, confinement: confinement?.state() ?? { active: false, reason: "no confinement" } } : {}),
    ...(currentRoots().restricted ? { repositories: currentRoots().list() } : {}),
    resolution,
    refresh_rate: undefined,
    uptime_seconds: Math.round((Date.now() - startedAt) / 1000),
    displays: running,
    desktop_health: displays.health(),
    desktop_resources: { ...displays.resources(), ...containerMemory() },
    crashes: recentCrashes(),
  };
}

/** The image's own statement of what it carries; read once, absent on older images. */
let contractCache: { contract: number; engines: Record<string, string>; builtAt?: string } | null | undefined;
function imageContract(): { contract: number; engines: Record<string, string>; builtAt?: string } | undefined {
  if (contractCache === undefined) {
    try {
      contractCache = JSON.parse(readFileSync("/etc/lumenbox/contract.json", "utf8")) as typeof contractCache;
    } catch {
      contractCache = null;
    }
  }
  return contractCache ?? undefined;
}

async function handleComputer(body: ComputerRequest): Promise<ComputerResult> {
  if (!Array.isArray(body.actions) || body.actions.length === 0) {
    throw new HttpError(400, "actions must be a non-empty array");
  }
  const index = body.display ?? defaultDisplayIndex;
  const authorize = () => {
    displays.assertControl(index, body);
    displays.assertOwner(index, body.owner);
    if (body.actions.some(isComputerWrite)) {
      displays.assertAgentControls(index);
    }
  };
  authorize();
  if (body.actions.some(isComputerWrite)) displays.markWorkload(index);
  const desktop = await displays.ensure(index, body.owner);
  authorize();
  const x11 = desktop.executor;
  const started = Date.now();

  try {
    const result = await x11.execute(body.actions, {
      bindUnmappedCharacters: body.bind_unmapped_characters ?? true,
      expect: body.expect,
      authorize,
    });
    return {
      // Ran, but nothing to show for it, is not "ok": the capture is the only evidence the host has that the screen is in
      // the state the actions were meant to leave it. An outline that was asked for and could not be read is the same:
      // the model has to know it is working from the screenshot alone (INV-412).
      outcome: computerOutcome({ ...result, elements_note: result.elementsNote }),
      verification: result.verification,
      ...(result.effect !== undefined
        ? { effect: result.effect, effect_detail: result.effectDetail }
        : {}),
      success: result.success,
      observation: result.observation,
      elements_observation_id: result.elementsObservationId,
      progress: result.progress,
      screenshot: result.screenshot, ...(result.screenshotMediaType !== undefined ? { screenshot_media_type: result.screenshotMediaType } : {}),
      ...(body.jpeg === true && result.screenshot !== "" ? { screenshot_jpeg: await webpToJpeg(result.screenshot, body.mark !== undefined ? { mark: body.mark } : {}).catch(() => undefined) } : {}),
      windows: result.windows,
      ...(result.elements !== undefined ? { elements: result.elements } : {}),
      ...(result.elementsNote !== undefined ? { elements_note: result.elementsNote } : {}),
      ...(result.elementsWindow !== undefined ? { elements_window: result.elementsWindow } : {}),
      cursor_position: result.cursorPosition,
      action_count: result.actionCount,
      duration_ms: result.durationMs,
      error: result.error,
    };
  } catch (error) {
    const original = error instanceof ComputerExecutionError ? error.original : error;
    const progress = error instanceof ComputerExecutionError ? error.progress : { executed_count: 0, dispatch: "not_started" as const };
    const refused = original instanceof DisplayGuardError || original instanceof DisplayOwnershipError || original instanceof UserInControlError || original instanceof DesktopTargetError;
    // A failed action is exactly when the model most needs to see the screen: it has to work out what state the
    // desktop is actually in before retrying. Returning only an error string leaves it guessing, so settle and
    // capture before reporting. A capture that also fails must not mask the real error.
    let screenshot = "";
    try {
      const recovery = await x11.execute([
        { action: "wait", duration_ms: 400 },
        { action: "screenshot" },
      ], { authorize });
      screenshot = recovery.screenshot;
    } catch (captureError) {
      log(`could not capture an error screenshot: ${describe(captureError)}`);
    }

    return {
      outcome: progress.dispatch !== "not_started" ? "unknown" : refused ? "refused" : "failed",
      success: false,
      progress,
      ...(original instanceof DesktopTargetError ? { refusal_code: original.code } : {}),
      screenshot,
      action_count: progress.executed_count,
      duration_ms: Date.now() - started,
      error: describe(error),
    };
  }
}

/**
 * Parses "/vnc/<index>/<rest>" into the desktop and the upstream path.
 *
 * Each desktop's noVNC listens on its own in-container port and none of them are
 * published. Proxying here means one published port serves any number of desktops,
 * where fixed port mappings would cap the count at container-create time.
 */
function parseVncPath(
  path: string
): { index: number; upstream: string; viewOnly: boolean } | undefined {
  // Two prefixes for the same desktop. `/vnc-ro/` reaches the view-only x11vnc, and which one a
  // person gets is decided upstream by their role — boxd checks only the server's box token here, not
  // who the person is, so it must not be the thing making that decision.
  const match = /^\/(vnc|vnc-ro)\/(\d+)(\/.*)?$/.exec(path);
  if (!match) return undefined;
  const index = Number(match[2]);
  const rest = match[3] ?? "/";
  return {
    index,
    upstream: rest === "/" ? "/vnc.html" : rest,
    viewOnly: match[1] === "vnc-ro",
  };
}

/** Which of a desktop's two noVNC stacks a parsed path names. */
function vncPortOf(parsed: { index: number; viewOnly: boolean }): number {
  return parsed.viewOnly
    ? DisplayManager.novncViewOnlyPort(parsed.index)
    : DisplayManager.novncPort(parsed.index);
}

function proxyVnc(req: IncomingMessage, res: ServerResponse, path: string): void {
  const parsed = parseVncPath(path.split("?")[0] ?? path);
  if (!parsed) {
    send(res, 404, { error: `Not a desktop path: ${path}` });
    return;
  }
  if (!displays.has(parsed.index)) {
    send(res, 404, {
      error: `Desktop ${parsed.index} is not running. Ensure it first.`,
    });
    return;
  }

  const releaseResource = displays.hold(parsed.index);
  res.once("close", releaseResource);
  if (displays.resources().desktops.find(entry => entry.index === parsed.index)?.state === "stopping") {
    send(res, 503, { error: "Desktop is being reclaimed; retry the open request." });
    return;
  }
  const query = req.url?.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
  const port = vncPortOf(parsed);
  const upstream = httpRequest(
    {
      host: "127.0.0.1",
      port,
      method: req.method,
      path: `${parsed.upstream}${query}`,
      headers: { ...req.headers, host: `127.0.0.1:${port}` },
    },
    response => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(res);
    }
  );

  upstream.on("error", error => {
    if (!res.headersSent) send(res, 502, { error: `Desktop unreachable: ${error.message}` });
    else res.end();
  });
  req.pipe(upstream);
}

/**
 * A route handler, which declares its own request type.
 *
 * `any` is deliberate and the alternative is worse: with `unknown` every handler below would need a
 * cast at its own boundary, moving one honest `any` into a dozen dishonest ones. The type each
 * handler declares is the checked contract; this signature only has to let them differ.
 */
// biome-ignore lint/suspicious/noExplicitAny: see above — the handlers' own parameter types are the contract
type Handler = (body: any) => Promise<unknown>;

/** Background jobs live for the life of the daemon, like the shell sessions do. */
const jobs = new JobService(undefined, jobLimitsFrom(process.env), logLimitsFrom(process.env), outputLimitsFrom(process.env), diskSpace); jobs.watchMemory(); jobs.watchLogs(); // per-job memory and per-agent limits (INV-1557)
/** Delegated engines kept alive between prompts (INV-1234); same directory as the jobs. */
const acp = new AcpService();

// Yesterday's spilled output is dead weight; today's is evidence.
//
// On a timer as well as at startup. It used to run once, here, which made "a 24-hour
// buffer" untrue of any daemon that stays up: a box running for a week held week-old
// output, and the adversarial review of docs/15 said so. Hourly is far more often than
// needed to keep a 24-hour promise, and costs one directory listing.
{
  // The spool's canonical home is the hardcoded constant in shell-service — the host's
  // backup exclusion shares it, so this override exists only to let a spawned test
  // daemon sweep a scratch directory instead of a live box's files.
  const sweepDir = process.env.BOXD_SPOOL_SWEEP_DIR;
  const reap = (): void => {
    const removed = reapSpool(sweepDir, undefined, logLimitsFrom(process.env).spoolKeepBytes); // a day, and a size ceiling (INV-1558)
    if (removed > 0) log(`reaped ${removed} stale spool file(s)`);
  };
  reap();
  // Unref'd: a sweep of temporary files is not a reason for the process to stay alive.
  setInterval(reap, 3_600_000).unref();
}

/**
 * Per-desktop CDP endpoint registry: controller registers the
 * browser instance serving each desktop; boxd compares, stores, and never mints epochs.
 * Shares the display guard's reconcile token — one token per boot binds both halves of
 * the desktop control state to this process, so a delayed message from before a restart
 * can pose as neither the endpoint snapshot nor the guard projection.
 */
const endpoints = new BrowserEndpointRegistry(line => log(line), undefined, undefined, undefined, displays.reconcileToken);

/**
 * The semantic browser, per desktop. Connections are held open between calls, so this
 * outlives any one request — see browser-service.ts for why that is load-bearing.
 */
const browser = new BrowserService(endpoints);

/**
 * A demonstration is recorded while a person holds a desktop (INV-405). Started by the
 * takeover route, ended by hand-back, by the lease lapsing (the reaper below), or by
 * shutdown; every ended session is queued for a teaching turn.
 */
const teach = new TeachService({
  spawnInput: defaultInputSpawner,
  pointer: async index => {
    const desktop = displays.has(index) ? await displays.ensure(index) : undefined;
    if (desktop === undefined) throw new Error(`no desktop ${index}`);
    const where = await desktop.executor.pointerWithWindow();
    return where;
  },
  snapshot: async index => {
    const result = await browser.snapshotIfOpen(index);
    return result === undefined ? undefined : { url: result.url, title: result.title, snapshot: result.snapshot, ...(result.snapshot_id !== undefined ? { snapshot_id: result.snapshot_id } : {}) };
  },
  startRecording: (index, name) => {
    if (recorder.isRecording(index)) return undefined;
    const desktop = [...displays.list()].find(entry => entry.index === index);
    if (desktop?.resolution === undefined) return undefined;
    try {
      const status = recorder.start({ display: index, resolution: desktop.resolution.display, name });
      // The id is the recording's identity; the path is presentation. The session
      // captures the id, and stop-by-identity matches on it.
      return { id: status.id, path: status.path };
    } catch {
      return undefined;
    }
  },
  stopRecording: async (display, recordingId) => {
    const stopped = await recorder.stopIfCurrent(display, recordingId);
    return stopped === undefined ? undefined : { path: stopped.path };
  },
  execsBetween: async (from, to) => {
    const result = await xwatchdog.events(0, 500, true);
    return result.events
      .filter(event => event.type === "exec" && event.time >= from && event.time <= to)
      .map(event => ({ at: event.time, cmd: String(event.detail.cmd ?? ""), ...(typeof event.detail.user === "string" ? { user: event.detail.user } : {}) }));
  },
  log: line => log(line),
});
setInterval(() => {
  void teach.reapLapsed(index => displays.userInControl(index) !== undefined);
}, 5_000).unref();

/**
 * The calls this daemon vouches for to the egress proxy (INV-784, egress/call.ts), and the
 * proxy's port once it is up. A command run for a call gets the token in its environment
 * and the proxy as its HTTP proxy with the token as credential; without a proxy it gets the
 * token alone, so `AGENTBOX_CALL` means the same thing wherever the box runs.
 */
const calls = new CallRegistry();
let egressProxyPort: number | undefined;
function environmentForCall(call: string | undefined): Record<string, string> {
  if (call === undefined) return {};
  return egressProxyPort === undefined ? { [CALL_ENV]: call } : callEnvironment(call, egressProxyPort);
}

const browserRoute = async (body: BrowserRequest): Promise<BrowserResponse> => desktopOperations.run(body.display ?? defaultDisplayIndex, async () => {
    const display = body.display ?? defaultDisplayIndex;
    const authorize = () => {
      displays.assertControl(display, body);
      displays.assertOwner(display, body.owner);
      if (!["snapshot", "read", "wait", "check"].includes(body.op)) displays.assertAgentControls(display);
    };
    authorize();
    displays.markWorkload(display);
    const desktop = await displays.ensure(display);
    if (!["snapshot", "read", "wait", "check", "pages"].includes(body.op)) desktop.executor.invalidateElements();
    const localRecovery = endpoints.resolve(display).kind === "local";
    const executeBrowserOp = async (): Promise<BrowserResponse> => {
    authorize();
    if (localRecovery && endpoints.resolve(display).kind !== "local") throw new HttpError(409, "Desktop attachment changed during recovery");
    switch (body.op) {
      case "open":
        return browser.open(display, String(body.url ?? "about:blank"), body.page);
      case "pages":
        return browser.tabs(display);
      case "switch":
        return browser.switchPage(display, String(body.page ?? ""));
      case "close":
        return browser.closePage(display, String(body.page ?? ""));
      case "snapshot":
        return browser.snapshot(display);
      case "read": {
        const result = await browser.read(display);
        return { url: result.url, title: "", snapshot: "", text: result.text, ...(result.note !== undefined ? { note: result.note } : {}) };
      }
      case "act":
        return browser.act(display, String(body.action ?? ""), {
          ...(body.ref !== undefined ? { ref: body.ref } : {}),
          ...(body.text !== undefined ? { text: body.text } : {}),
          ...(body.key !== undefined ? { key: body.key } : {}),
          ...(body.replace !== undefined ? { replace: body.replace } : {}),
          ...(body.snapshot !== undefined ? { snapshot: body.snapshot } : {}),
          ...(body.find !== undefined ? { find: body.find } : {}),
          ...(body.confirmed === true ? { confirmed: true } : {}),
          ...(body.inputApproval !== undefined ? { inputApproval: body.inputApproval } : {}),
          ...(body.expect !== undefined ? { expect: body.expect } : {}),
        });
      case "scroll":
        return browser.scroll(display, String(body.direction ?? "down"), Number(body.amount ?? 3));
      case "upload":
        return browser.upload(display, String(body.ref ?? ""), body.files ?? []);
      case "check": {
        const checked = await browser.check(display, String(body.url ?? "about:blank"));
        return { url: String(body.url ?? ""), title: checked.title, snapshot: checked.snapshot };
      }
      case "fill_secret":
        return browser.fillSecret(display, String(body.ref ?? ""), String(body.secret_value ?? ""), body.domains ?? [], body.snapshot);
      case "import_session":
      case "revoke_session":
        return handleSiteSessionOp(body.op, await browser.sessionCdp(display), body.session);
      case "wait":
        return browser.waitFor(
          display,
          String(body.waitFor ?? "text"),
          String(body.value ?? ""),
          body.seconds
        );
      default:
        throw new Error(`Unknown browser op ${body.op}`);
    }
    };
    const browserOp = async (): Promise<BrowserResponse> => withCdpAuthority(authorize, async () => {
      const result = await executeBrowserOp();
      const writes = !["snapshot", "read", "wait", "check", "pages"].includes(body.op);
      const progress = result.progress ?? (writes ? { executed_count: 1, dispatch: "sent" as const } : undefined);
            try { authorize(); }
      catch (error) {
        if (!writes) throw error;
        return { url: "", title: "", snapshot: "", progress, outcome: "unknown", note: "Desktop authority changed after dispatch. Input may have been sent; do not replay." };
      }
      return { ...result, progress, outcome: actionOutcome({ ...result, progress }, writes) };
    }, () => { authorize(); displays.assertAgentControls(display); });
    // Recovery policy for externally owned applications belongs to their controller.
    if (!localRecovery) {
      return browserOp();
    }
    // Retry and degrade (INV-146): a read that lost the browser is retried once after
    // re-attaching; a write is never repeated and comes back unknown; a browser that
    // stays down degrades `open` to a fetch without a browser, said as such.
    const recovered = await withRecovery(body.op, browserOp, { forget: () => { if (endpoints.resolve(display).kind === "local") browser.forget(display); }, log });
    if (recovered.kind === "ok") {
      if (recovered.recovered === undefined) return recovered.result;
      const said =
        recovered.recovered === "connection"
          ? "The browser connection had dropped; it was re-attached and this is a fresh read."
          : "The page was still loading on the first try; this is the second.";
      return { ...recovered.result, note: [recovered.result.note, said].filter(Boolean).join(" ") };
    }
    if (recovered.kind === "unknown") {
      return {
        url: "",
        title: "",
        snapshot: "",
        outcome: "unknown",
        note:
          `The browser connection failed while ${body.op} was in flight (${recovered.error.message}). ` +
          "It may or may not have happened: take a snapshot and look before repeating it.",
      };
    }
    const url = String(body.url ?? "");
    if (body.op === "open" && /^https?:\/\//.test(url) && endpoints.resolve(display).kind === "local") {
      log(`browser open: browser unavailable, degrading to a headless fetch of ${url}`);
      const page = await headlessFetch(url);
      authorize();
      if (endpoints.resolve(display).kind !== "local") throw new HttpError(409, "Desktop attachment changed during fallback");
      return { url: page.url, title: page.title, snapshot: "", text: page.text, outcome: "unknown", note: `${HEADLESS_NOTE} (${recovered.error.message})` };
    }
    throw recovered.error;
  });

const routes: Record<string, Handler> = {
  "POST /browser": async (body: BrowserRequest): Promise<BrowserResponse> => {
    // The browser sends no credential, so its connections are attributed to the one
    // action in flight (call.ts). Released however the action ends.
    const release = body.call !== undefined ? calls.beginAmbient(body.call) : () => {};
    try {
      return await boxEgress.browser.browse(body, () => browserRoute(body));
    } finally {
      release();
    }
  },
  "POST /computer": (body: ComputerRequest) => desktopOperations.run(body.display ?? defaultDisplayIndex, () => handleComputer(body)),
  "POST /exec": async (body: ExecRequest): Promise<ExecResult | JobStartedResult> => {
    // A shell on someone else's desktop can do everything computer-use can — start a
    // window on it, type with xdotool — so it is gated the same way.
    if (body.display !== undefined) {
      displays.assertControl(body.display, body);
      displays.assertOwner(body.display, body.owner);
      // A shell given a display can type into it; while a person holds that display, no.
      displays.assertAgentControls(body.display);
    }
    displays.markWorkload(body.display ?? defaultDisplayIndex);
    // Every shell command, with who asked for it. Nothing recorded this before, so the
    // box could not answer "who ran that" for the one endpoint where the answer matters
    // most. Truncated because a log is not a transcript; the spool files hold output.
    log(`exec [${body.actor ?? "unlabelled"}]${body.background === true ? " (background)" : ""}: ${body.command.replace(/\s+/g, " ").slice(0, 200)}`);
    // Vouched for to the egress proxy for as long as the command runs (INV-784), so the
    // relay's record says which call opened each connection. A job is vouched for until
    // it ends, which is when its connections end.
    const release = body.call !== undefined ? calls.begin(body.call) : () => {};
    if (body.background === true) {
      try {
        return jobs.start({
          command: body.command,
          ...(body.cwd !== undefined ? { cwd: body.cwd } : {}),
          env: { ...body.env, ...environmentForCall(body.call) },
          ...(body.display !== undefined ? { display: body.display } : {}),
          ...(body.job_id !== undefined ? { jobId: body.job_id } : {}),
          nice: AGENT_NICE, ...(body.actor !== undefined ? { actor: body.actor } : {}), ...(confinement !== undefined ? { confine: confinement } : {}),
          scrubbedEnv: withoutBoxToken(process.env),
          onSettled: release,
        });
      } catch (error) {
        release();
        throw error instanceof JobLimitError ? new HttpError(429, error.message) : error;
      }
    }
    try {
      // A command past its foreground window is adopted as a job (INV-1461); the call stays vouched for until that job ends.
      let adopted = false;
      const result = await runShell(body, environmentForCall(body.call), input => { const job = jobs.adopt({ ...input, onSettled: release, ...(body.actor !== undefined ? { actor: body.actor } : {}) }); adopted = true; return job; }, confinement);
      if (adopted) return result;
      release();
      return result;
    } catch (error) { release(); throw error; }
  },
  // Background work, once started, is asked about rather than waited on.
  "POST /jobs": async (): Promise<{ jobs: JobStatus[] }> => ({ jobs: jobs.list() }),
  "POST /jobs/wait": async (body: JobWaitRequest): Promise<JobWaitResult> => {
    const result = await jobs.wait(body);
    if (result === undefined) throw new Error(`No job ${body.job_id}`);
    return result;
  },
  "POST /jobs/kill": async (body: { job_id: string }): Promise<JobStatus> => {
    const result = jobs.kill(body.job_id);
    if (result === undefined) throw new Error(`No job ${body.job_id}`);
    return result;
  },
  // An engine kept alive and spoken to (docs/81). Opened like a job — same nice, same scrubbed
  // environment, same vouch to the egress proxy for as long as it lives — then polled.
  "POST /acp/open": async (body: AcpOpenRequest): Promise<AcpOpenResult> => {
    log(`acp open [${body.session_id}]${body.engine_session_id !== undefined ? ` load ${body.engine_session_id}` : ""} in ${body.cwd}`);
    const release = body.call !== undefined ? calls.begin(body.call) : () => {};
    try {
      return await acp.open({
        ...body,
        env: { ...body.env, ...environmentForCall(body.call) },
        nice: AGENT_NICE,
        scrubbedEnv: withoutBoxToken(process.env), ...(confinement !== undefined ? { confine: confinement } : {}),
      });
    } catch (error) {
      release();
      throw error instanceof AcpOpenError ? new HttpError(422, error.message) : error;
    }
  },
  "POST /acp/send": async (body: AcpSendRequest): Promise<AcpSendResult> => {
    try {
      return acp.send(body);
    } catch (error) {
      throw error instanceof AcpOpenError ? new HttpError(404, error.message) : error;
    }
  },
  "POST /acp/reply": async (body: AcpReplyRequest): Promise<{ ok: true }> => {
    try {
      acp.reply(body);
      return { ok: true };
    } catch (error) {
      throw error instanceof AcpOpenError ? new HttpError(404, error.message) : error;
    }
  },
  "POST /acp/events": async (body: AcpEventsRequest): Promise<AcpEventsResult> => {
    const result = await acp.events(body);
    if (result === undefined) throw new HttpError(404, `No ACP session ${body.session_id}`);
    return result;
  },
  "POST /acp/close": async (body: AcpCloseRequest): Promise<AcpSessionStatus> => {
    const result = await acp.close(body);
    if (result === undefined) throw new HttpError(404, `No ACP session ${body.session_id}`);
    return result;
  },
  "POST /acp/sessions": async (): Promise<{ sessions: AcpSessionStatus[] }> => ({ sessions: acp.list() }),
  // Gated on desktop ownership exactly as /exec and /computer are: driving the browser on
  // someone else's desktop is driving their screen, whichever protocol it goes over.
  "GET /displays": async (): Promise<DisplayInfo[]> => displays.list(),
  "POST /displays": async (): Promise<DisplayInfo[]> => displays.list(),
  "POST /displays/ready": async (body: EnsureDisplayRequest) => {
    if (!isDisplayIndex(body.index)) throw new HttpError(400, "Invalid display index");
    if (displays.resources().desktops.some(entry => entry.index === body.index && entry.state === "stopping")) return { ready: false };
    if (body.epoch !== undefined) {
      displays.armControl(body.index, body.epoch, body.op_token, body.reconcile_token, body.scope_complete === true);
    } else if (displays.isManaged(body.index)) {
      throw new DisplayGuardError("managed desktop readiness requires the control projection");
    }
    displays.assertOwner(body.index, body.owner);
    return { ready: await displays.ready(body.index, body.owner) };
  },
  "POST /displays/reclaim": async (body: { index: number; epoch: number; reconcile_token: string }) => {
    if (!isDisplayIndex(body.index) || !Number.isSafeInteger(body.epoch)) throw new HttpError(400, "Invalid desktop reclaim request");
    if (teach.isTeaching(body.index)) return { released: false, reason: "teaching recording active" };
    return displays.reclaimControlled(body.index, body.epoch, body.reconcile_token);
  },
  "POST /displays/pin": async (body: EnsureDisplayRequest & { pinned: boolean }) => {
    if (typeof body.pinned !== "boolean") throw new HttpError(400, "pinned must be a boolean");
    displays.assertControl(body.index, body);
    displays.assertOwner(body.index, body.owner);
    displays.pin(body.index, body.pinned);
    return displays.resources();
  },
  // A person takes a desktop over, or hands it back (INV-404). Not gated on the agent's
  // owner token: the host asks on the person's behalf, with its own token. The route is
  // also the trusted guard entry: a call carrying the projection moves the guard
  // (armControl reconciles after a restart and refuses a stale generation); a call
  // carrying none on a controller-managed desktop is an ordinary-shaped call and is refused.
  "POST /displays/control": async (body: DisplayControlRequest): Promise<DisplayInfo> => {
    let teaching: ReturnType<typeof copyTeachBinding>;
    try { teaching = copyTeachBinding(body.teaching); } catch { throw new HttpError(400, "Invalid teaching binding"); }
    if (body.controller === "user") teach.validateBegin(body.index, body.epoch, teaching);
    if (body.epoch !== undefined) {
      displays.armControl(body.index, body.epoch, body.op_token, body.reconcile_token, body.scope_complete === true);
    } else if (displays.isManaged(body.index)) {
      throw new DisplayGuardError(
        `desktop ${body.index} is externally managed; control calls must carry the guard projection`
      );
    }
    if (body.controller === "user") {
      displays.takeOver(body.index, body.ttl_seconds !== undefined ? body.ttl_seconds * 1000 : undefined);
      displays.markWorkload(body.index);
      // The takeover is the demonstration (INV-405). Started after the lease, so a
      // takeover that is refused records nothing; not awaited past its start.
      if (nativeScreen === undefined) await teach.begin(body.index, body.epoch, teaching); // a person at a node's own screen is not recorded (INV-1707)
    } else {
      displays.handBack(body.index);
      await teach.finish(body.index, "handback");
    }
    const info = displays.list().find(entry => entry.index === body.index);
    if (info === undefined) throw new HttpError(404, `Desktop ${body.index} is not running.`);
    return info;
  },
  "POST /clipboard/read": async (body: ClipboardReadRequest): Promise<ClipboardResult> => ({
    text: await readClipboard(body, defaultDisplayIndex),
  }),
  "POST /clipboard/write": async (body: ClipboardWriteRequest): Promise<ClipboardResult> => {
    const text = typeof body.text === "string" ? body.text : "";
    const display = body.display ?? defaultDisplayIndex;
    displays.markWorkload(display);
    const pasted = await writeClipboard(display, text, body.paste === true);
    return pasted ? { text, pasted: true } : { text };
  },
  // Recording needs the desktop's real resolution, so it goes through ensure() rather
  // than trusting the request: a recording of a display that is not up is an empty file.
  "POST /record/start": async (body: RecordStartRequest): Promise<RecordingInfo> => {
    displays.assertControl(body.display ?? defaultDisplayIndex, body);
    displays.markWorkload(body.display ?? defaultDisplayIndex);
    const desktop = await displays.ensure(body.display ?? defaultDisplayIndex);
    return recorder.start({
      display: desktop.index,
      resolution: desktop.detection.resolution.display,
      name: body.name,
      framerate: body.framerate,
      crf: body.crf,
      drawMouse: body.draw_mouse,
    });
  },
  // Stopping is idempotent: a desktop that is not recording
  // answers success with an empty result, so a hand-back whose teach session already
  // stopped the recorder does not block resolve.
  "POST /record/stop": async (body: RecordStopRequest): Promise<RecordingInfo> => {
    const index = body.display ?? defaultDisplayIndex;
    displays.assertControl(index, body);
    const stopped = body.id ? await recorder.stopIfCurrent(index, body.id) : await recorder.stop(index);
    if (stopped !== undefined) return stopped;
    return { id: "", display: index, file: "", path: "", started_at: new Date().toISOString() };
  },
  // Both methods: curl reaches for GET on a listing, the host client posts everything.
  "GET /recordings": async (): Promise<RecordListResult> => ({
    recordings: recorder.list(),
  }),
  "POST /recordings": async (): Promise<RecordListResult> => ({
    recordings: recorder.list(),
  }),
  "POST /displays/ensure": async (
    body: EnsureDisplayRequest
  ): Promise<EnsureDisplayResult> => {
    // ensure is the other trusted guard entry: a carried projection moves the guard (a
    // newer generation arms, a stale one is refused before the desktop is touched); on a
    // controller-managed desktop a projectionless ensure is an ordinary call and is refused.
    if (body.epoch !== undefined) {
      displays.armControl(body.index, body.epoch, body.op_token, body.reconcile_token, body.scope_complete === true);
    } else if (displays.isManaged(body.index)) {
      throw new DisplayGuardError(
        `desktop ${body.index} is externally managed; ensure must carry the guard projection`
      );
    }
    const desktop = await displays.ensure(body.index, body.owner);
    return {
      index: desktop.index,
      display: desktop.display,
      resolution: desktop.detection.resolution,
      vnc_path: DisplayManager.vncPath(desktop.index),
    };
  },
  "POST /displays/borrow": body => borrowDesktop(displays, body),
  "POST /displays/return": body => returnDesktop(displays, browser, body),
  "POST /fs/download": (body: DownloadFileRequest): Promise<DownloadFileResult> =>
    downloadFile(body),

  // ── external desktop control ────────────────────────────────────────────────
  // controller registers, per desktop, the external browser instance serving it — the endpoint
  // teach snapshots and /browser must use instead of the box's own Chromium. boxd only
  // compares and stores; the epoch is controller's. A same-five-tuple heartbeat refreshes
  // without side effects; any change of the effective target (first registration,
  // replacement, restore, unregister) invalidates the desktop's CDP session and caches.
  "POST /browser/endpoint": async (body: BrowserEndpointRequest): Promise<BrowserEndpointResult> => {
    const result = endpoints.register({
      index: Number(body.index),
      host: String(body.host ?? ""),
      port: Number(body.port),
      generation: Number(body.generation),
      browserInstanceId: String(body.browserInstanceId ?? ""),
      endpointEpoch: Number(body.endpointEpoch),
      ...(body.reconcile_token !== undefined ? { reconcileToken: String(body.reconcile_token) } : {}),
      ...(body.scope_complete === true ? { scopeComplete: true } : {}),
    });
    if (result.outcome !== "refreshed") browser.endpointReplaced(Number(body.index));
    return result;
  },
  // The bridge reads this each cycle and presents it on its registrations while a
  // restart gate is closed: it binds controller's current snapshot to this boxd boot, so a
  // delayed message replaying the persisted five-tuple cannot reconcile on its own.
  "GET /browser/endpoint/reconcile-token": async (): Promise<{ reconcile_token: string }> => ({
    reconcile_token: endpoints.reconcileToken,
  }),
  // Conditional unregister: executes only when the presented browserInstanceId is the
  // standing one, so a late unregister from a replaced instance cannot delete the new
  // registration. controller confirming termination keeps the high water and marks the
  // instance terminated; the successor registers with a higher epoch.
  "POST /browser/endpoint/unregister": async (body: BrowserEndpointUnregisterRequest): Promise<{ cleared: boolean }> => {
    const result = endpoints.unregister(
      Number(body.index),
      String(body.browserInstanceId ?? ""),
      body.endpointEpoch !== undefined ? Number(body.endpointEpoch) : undefined,
      body.reconcile_token !== undefined ? String(body.reconcile_token) : undefined,
      body.scope_complete === true
    );
    browser.endpointReplaced(Number(body.index));
    return result;
  },
  // controller's revocation relayed by the bridge, carrying the generation it
  // revokes from and an idempotency key. A replayed or stale revocation changes nothing,
  // so the outbox retry that delivers it twice can never disturb a newer grant.
  "POST /displays/guard/revoke": async (body: DisplayGuardRevokeRequest): Promise<{ index: number; epoch: number; applied: boolean }> => {
    const index = Number(body.index);
    if (!Number.isInteger(index)) throw new HttpError(400, "index must be an integer");
    const revokeId = String(body.revoke_id ?? "");
    const fromEpoch = Number(body.from_epoch);
    if (revokeId === "" || !Number.isFinite(fromEpoch)) {
      throw new HttpError(400, "revoke needs revoke_id and from_epoch");
    }
    return {
      index,
      ...displays.revokeControl(
        index,
        revokeId,
        fromEpoch,
        body.reconcile_token !== undefined ? String(body.reconcile_token) : undefined,
        body.scope_complete === true
      ),
    };
  },

  "POST /fs/upload": (body: UploadFileRequest): Promise<UploadFileResult> => uploadFile(body), "POST /fs/upload-part": uploadPart, // in parts (upload-part.ts)

  "POST /fs/read": (body: ReadFileRequest): Promise<ReadFileResult> =>
    readFile(body),
  "POST /fs/write": (body: WriteFileRequest): Promise<WriteFileResult> =>
    writeFile(body),
  "POST /fs/list": (body: ListDirRequest): Promise<ListDirResult> =>
    listDir(body),
  "POST /xwatchdog/events": (body: XWatchdogQuery): Promise<XWatchdogEventsResult> =>
    xwatchdog.events(body.since, body.limit, body.tail),
  // The demonstrations waiting for a teaching turn (INV-405). Claim is atomic and leased.
  "GET /teach/sessions": async (): Promise<TeachQueueList> => ({
    ...teach.queue.list(),
    recording: displays.list().map(entry => entry.index).filter(index => teach.isTeaching(index)),
  }),
  "POST /teach/sessions": async (): Promise<TeachQueueList> => ({
    ...teach.queue.list(),
    recording: displays.list().map(entry => entry.index).filter(index => teach.isTeaching(index)),
  }),
  "POST /teach/claim": async (body: { id?: string }): Promise<TeachClaimResult> => {
    if (body.id !== undefined && typeof body.id !== "string") throw new HttpError(400, "Invalid teaching session id");
    const entry = teach.queue.claim(body.id);
    return entry === undefined ? {} : { entry };
  },
  "POST /teach/release": async (body: { id: string }): Promise<{ released: boolean }> => ({
    released: teach.queue.release(String(body.id ?? "")),
  }),
  "POST /teach/done": async (body: TeachDoneRequest): Promise<{ done: boolean }> => ({
    done: teach.queue.done(String(body.id ?? ""), body.delete_video === true),
  }),
};

/**
 * Streams one recording out of the recordings directory.
 *
 * The name is matched against the directory listing rather than joined onto a path:
 * this parameter arrives over HTTP, and a join is how "../../etc/passwd" becomes a
 * file read. Nothing outside that directory can be named, whatever the caller sends.
 */
function serveRecording(req: IncomingMessage, res: ServerResponse): void {
  const requested = new URL(req.url ?? "", "http://box").searchParams.get("name") ?? "";
  let entries: string[] = [];
  try {
    entries = readdirSync(RECORDINGS_DIR);
  } catch {
    entries = [];
  }
  if (!entries.includes(requested)) {
    send(res, 404, { error: `No recording named ${requested}` });
    return;
  }

  const path = join(RECORDINGS_DIR, requested);
  const total = statSync(path).size;
  const range = resolveRange(req.headers.range, total);

  if (range !== undefined) {
    if (range === "unsatisfiable") {
      res.writeHead(416, { "content-range": `bytes */${total}` });
      res.end();
      return;
    }
    const { start, end } = range;
    res.writeHead(206, {
      "content-type": "video/mp4",
      "content-length": end - start + 1,
      "content-range": `bytes ${start}-${end}/${total}`,
      "accept-ranges": "bytes",
    });
    createReadStream(path, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    "content-type": "video/mp4",
    "content-length": total,
    "accept-ranges": "bytes",
  });
  createReadStream(path).pipe(res);
}

const server = createServer((req, res) => {
  void (async () => {
    const url = (req.url ?? "/").split("?")[0] ?? "/";
    const route = `${req.method ?? "GET"} ${url}`;

    try {
      if (route === "GET /health") {
        // Unauthenticated so container health checks work without the token.
        send(res, 200, await handleHealth());
        return;
      }

      if (!authorized(req)) {
        send(res, 401, { error: "Unauthorized" });
        return;
      }

      const rotation = route === "POST /token/rotate" || route === "POST /token/confirm" ? tokens.answer(route, presentedToken(req), await readBody(req)) : undefined; // two steps (token-store.ts)
      if (rotation !== undefined) { send(res, rotation.status, rotation.body); return; }

      // noVNC for a desktop, proxied so only this port has to be published. Both prefixes: the
      // driving stack at /vnc/ and the view-only stack at /vnc-ro/, which a viewer's page is served
      // from. Routing only /vnc/ meant a viewer's noVNC HTML request fell through to a 404, so the
      // correctly-view-only WebSocket was never opened and the whole feature was dead at the HTTP
      // layer — the injection-refusal was verified against the raw port and this path was not.
      if (url.startsWith("/vnc/") || url.startsWith("/vnc-ro/")) {
        proxyVnc(req, res, url);
        return;
      }

      // A recording, streamed. Range requests are honoured because that is how a
      // browser seeks in a video; without it the player can only play from the start.
      if (route === "GET /recordings/file") {
        serveRecording(req, res);
        return;
      }

      if (route === "GET /xwatchdog/events") {
        const parsedUrl = new URL(req.url ?? "", "http://box");
        const since = Number(parsedUrl.searchParams.get("since") ?? 0);
        const limit = Number(parsedUrl.searchParams.get("limit") ?? 100);
        const tail = parsedUrl.searchParams.get("tail") === "1" || parsedUrl.searchParams.get("tail") === "true";
        send(res, 200, await xwatchdog.events(since, limit, tail));
        return;
      }

      const refusedHeadless = HEADLESS ? headlessRefusal(route, nativeScreen !== undefined) : undefined;
      if (refusedHeadless !== undefined) {
        send(res, 409, { error: refusedHeadless });
        return;
      }
      const handler = routes[route];
      if (!handler) {
        send(res, 404, { error: `No route for ${route}` });
        return;
      }

      const body = req.method === "GET" ? {} : await readBody(req);
      // Hold before any queue or OS await. The stop's final authorization observes
      // this generation change; a stop already committed finishes before new effects.
      const resourceRoute = ["POST /computer", "POST /browser", "POST /exec", "POST /clipboard/read", "POST /clipboard/write", "POST /record/start", "POST /record/stop", "POST /displays/ensure", "POST /displays/control", "POST /displays/pin"].includes(route);
      const scopedBody = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
      const candidate = route.startsWith("POST /displays/") ? scopedBody.index : (scopedBody.display ?? defaultDisplayIndex);
      const index = typeof candidate === "number" ? candidate : Number.NaN;
      if (resourceRoute && !isDisplayIndex(index)) throw new HttpError(400, "Invalid display index");
      const releaseResource = resourceRoute ? displays.hold(index) : () => {};
      try {
        if (resourceRoute) await displays.waitForReclaim(index);
        send(res, 200, await handler(body));
      } finally { releaseResource(); }
    } catch (error) {
      // The status is the verdict the host reads (INV-400): 403 is refused, 4xx is
      // failed, 5xx is unknown. A CdpError is the browser saying no — a stale ref, an
      // element with no box, a covered click — which is a failure of the request, not of
      // the box; as a 500 it would read as "the box went quiet", the one thing it is not.
      const status =
        error instanceof HttpError
          ? error.status
          : error instanceof DisplayOwnershipError || error instanceof ConfinementRefused
            ? 403
            : error instanceof UserInControlError
              ? 423
              : error instanceof DisplayGuardError || error instanceof TeachBindingConflict
                ? 409
                : error instanceof EndpointConflictError
                  ? 409
                  : error instanceof StaleSnapshotError
                    ? 409
                    : error instanceof IrreversibleActionError
                      ? 428
                      : error instanceof CdpError
                        ? 422
                        : 500;
      if (status >= 500) log(`error on ${route}: ${describe(error)}`);
      send(res, status, { error: describe(error),
        ...(error instanceof IrreversibleActionError && error.sensitiveInput !== undefined ? { sensitiveInput: error.sensitiveInput } : {}) });
    }
  })();
});

if (token.length < 16) {
  process.stderr.write(
    "[boxd] refusing to start: BOXD_TOKEN must be set to at least 16 characters.\n" +
      "The daemon exposes shell access; an unauthenticated port is not survivable.\n"
  );
  process.exit(1);
}

/**
 * The WebSocket upgrade carrying a desktop's pixels.
 *
 * Replayed to the upstream verbatim and then joined byte-for-byte, because
 * everything after the handshake is framed RFB rather than HTTP.
 *
 * **Authenticated, because the reason it was not no longer holds.** It used to be open
 * like /health, on the reasoning that a browser cannot set headers on a WebSocket and
 * that only the host's proxy could reach this port. The second half was measured false
 * twice on 2026-08-28: the daemon was published on every interface, so the whole LAN
 * could open a desktop; and after that was fixed, a container on Docker's default bridge
 * still reached this port at the box's private-network address, because Docker 29's
 * DOCKER-FORWARD chain accepts forwarding out of every bridge — user-defined networks
 * are not isolated from each other on that engine, however widely that is believed.
 *
 * The browser still cannot set the header, and does not have to: it connects to the
 * host, which checks the person, and the host puts this token on the hop it makes
 * itself. What is being authenticated here is the hop, not the human.
 */
server.on("upgrade", (req, clientSocket: Socket, head: Buffer) => {
  if (HEADLESS) {
    clientSocket.end("HTTP/1.1 409 Conflict\r\n\r\n");
    return;
  }
  if (!authorized(req)) {
    clientSocket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
    return;
  }
  const parsed = parseVncPath((req.url ?? "").split("?")[0] ?? "");
  if (!parsed || !displays.has(parsed.index)) {
    clientSocket.destroy();
    return;
  }

  const releaseResource = displays.hold(parsed.index, !parsed.viewOnly);
  // Modifier cleanup is itself an in-flight X operation. Keep the reference until
  // its child exits, so a supervisor capture cannot mistake it for an unknown app.
  clientSocket.once("close", () => { void releaseModifiers(parsed.index).finally(releaseResource); });
  if (displays.resources().desktops.find(entry => entry.index === parsed.index)?.state === "stopping") {
    clientSocket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n");
    return;
  }

  const query = (req.url ?? "").includes("?")
    ? (req.url ?? "").slice((req.url ?? "").indexOf("?"))
    : "";
  const port = vncPortOf(parsed);

  // A viewer that arrives or leaves is the moment keys get stuck: a browser shortcut sends
  // Alt or Meta down through noVNC, the page reloads or loses focus, and the key-up never
  // comes — the desktop then treats every keystroke as Alt+key and every click as a window
  // drag (2026-09-02, seen on the Grok VM). So the display's modifiers are released on both
  // edges; a person holding a key at that instant loses nothing they wanted.
  void releaseModifiers(parsed.index);


  const upstream = netConnect(port, "127.0.0.1", () => {
    const headers = Object.entries(req.headers)
      .map(([key, value]) =>
        `${key}: ${Array.isArray(value) ? value.join(", ") : value}\r\n`
      )
      .join("");
    upstream.write(`GET ${parsed.upstream}${query} HTTP/1.1\r\n${headers}\r\n`);
    if (head.length > 0) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });

  const drop = () => {
    upstream.destroy();
    clientSocket.destroy();
  };
  upstream.on("error", drop);
  clientSocket.on("error", drop);
});

/** Every modifier X could be holding, by keysym; xdotool ignores the ones this layout lacks. */
export const MODIFIER_KEYSYMS: readonly string[] = [
  "Alt_L", "Alt_R", "Meta_L", "Meta_R", "Control_L", "Control_R", "Shift_L", "Shift_R",
  "Super_L", "Super_R", "Hyper_L", "Hyper_R", "ISO_Level3_Shift",
];

/** Lifts every modifier on one display. Never throws: a display that is gone has nothing stuck. */
function releaseModifiers(index: number): Promise<void> {
  return new Promise(resolve => {
    execFile("xdotool", ["keyup", ...MODIFIER_KEYSYMS], { env: { ...process.env, DISPLAY: `:${index}` }, timeout: 3000 }, () => resolve());
  });
}

// Bind on all interfaces: Docker's port publishing reaches the container through
// its bridge address, not loopback. The bearer token is the access control.
// The agents' egress proxy when a relay is named; the browser's on every desktop box (INV-2368).
const listenPort = process.env.BOXD_PORT ? parseInt(process.env.BOXD_PORT, 10) : BOXD_PORT;
const boxEgress = startBoxEgress({ relay: process.env.AGENTBOX_EGRESS_RELAY, token: process.env.AGENTBOX_EGRESS_TOKEN ?? token, browser: !HEADLESS, boxdPorts: [listenPort], calls, clusterApi: process.env.KUBERNETES_SERVICE_HOST, log });
if (boxEgress.agentsPort !== undefined) { egressProxyPort = boxEgress.agentsPort; confinement?.bridge(boxEgress.agentsPort); }
// 0.0.0.0 in a container, where Docker is the only way in. As a drop-in on somebody else's
// machine — Grok Bot's VM, reached over an SSH tunnel — loopback, so the daemon is not one
// token away from that machine's network.
const listenHost = process.env.BOXD_BIND ?? "0.0.0.0";

server.listen(listenPort, listenHost, () => {
  const address = server.address();
  const boundPort = typeof address === "object" && address !== null ? address.port : listenPort;
  log(`listening on ${listenHost}:${boundPort}, display ${display}`);
  // Encoders left running by a previous daemon. They are adopted by PID 1 when boxd dies and keep
  // writing, and this process's map is empty — so without this, starting a recording gives you two
  // ffmpegs on one screen and a file nobody will ever stop.
  const reclaimed = recorder.reclaimOrphans();
  if (reclaimed > 0) log(`stopped ${reclaimed} recording(s) left by a previous daemon`);
  // Warm the display so the first computer call is not paying detection latency.
  // A default desktop that an agent already holds (the record outlives a restart) is not
  // touched: ensuring it without that agent's token would only be refused, and the agent
  // registers it again on its next call. Everything else about it — the components, the
  // supervisor — resumes then.
  if (HEADLESS) {
    log(`headless: ${nativeScreen?.describe() ?? "no desktop on this box"}; ${currentRoots().restricted ? `files limited to ${currentRoots().list().map(r => `${r.path} (${r.mode})`).join(", ")}` : "files unrestricted"}; ${confinement?.describe() ?? "commands unconfined"}`);
    return;
  }
  if (displays.isClaimed(defaultDisplayIndex)) {
    log(`default desktop ${defaultDisplayIndex} is an agent's; leaving it to them`);
  } else {
    displays.ensure(defaultDisplayIndex).catch(error => {
      log(`default desktop not ready yet: ${describe(error)}`);
    });
  }
  // A component that dies takes the user's view of the box with it, silently: the
  // agent keeps working against X while the screen stays dead. Repair is on a timer.
  displays.startSupervisor();
});

/**
 * Shutdown bounds (S7-A): after SIGTERM the HTTP surface is down but the process used to
 * stay alive — teach.shutdown() waiting on a recording that never answered, or
 * server.close() waiting on one keep-alive socket — and the supervisor could not restart
 * a process that had not exited. Every stage is bounded now, and a hard deadline exits
 * no matter what any stage is still waiting on.
 */
const SHUTDOWN_TEACH_TIMEOUT_MS = 8_000;
const SHUTDOWN_CLOSE_TIMEOUT_MS = 4_000;
const SHUTDOWN_HARD_DEADLINE_MS = 15_000;

/** Races `promise` against a timeout; a rejection or a hang is logged, never fatal. */
function withShutdownTimeout(promise: Promise<unknown>, ms: number, what: string): Promise<void> {
  return Promise.race([
    promise.then(
      () => undefined,
      error => log(`${what} failed: ${describe(error)}`)
    ),
    new Promise<void>(resolve =>
      setTimeout(() => {
        log(`${what} did not finish within ${Math.round(ms / 1000)}s; continuing shutdown`);
        resolve();
      }, ms)
    ),
  ]);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    log(`${signal} received, shutting down`);
    // The deadline is unref'd: an event loop that empties on its own does not need it, and
    // one kept alive by a hung handle cannot outrun it.
    const hardDeadline = setTimeout(() => {
      log(`shutdown did not complete within ${Math.round(SHUTDOWN_HARD_DEADLINE_MS / 1000)}s; exiting now`);
      process.exit(0);
    }, SHUTDOWN_HARD_DEADLINE_MS);
    hardDeadline.unref();
    // Engines kept alive are told to stop; their records stay for a load after the restart.
    acp.shutdown();
    // A demonstration in progress is closed and queued rather than lost with the daemon.
    void withShutdownTimeout(teach.shutdown(), SHUTDOWN_TEACH_TIMEOUT_MS, "teach shutdown")
      .then(() => withShutdownTimeout(
        new Promise<void>(resolve => server.close(() => resolve())), SHUTDOWN_CLOSE_TIMEOUT_MS, "server close"))
      .finally(() => process.exit(0));
  });
}
