/**
 * Host-side client for the box daemon.
 *
 * Everything the agent does inside the box goes through here.
 */

import { observedImage } from "./image-stamp.ts";
import { browserKey, browserPublicKey } from "./browser-key.ts";
import { signAction } from "../protocol/browser-consent.ts";
import { withBrowserSites } from "./browser-sites-feed.ts";
import { boxFetch } from "./box-tls.ts"; // over HTTPS the box's certificate is checked or pinned (docs/106 §5 R7)
import { BOX_PROTOCOL_HEADER } from "../protocol/box-negotiation.ts";
import { boxCompatibility, selectedProtocol, BOXD_PROTOCOL, BOXD_PROTOCOL_MIN, type DisplayInfo, type DesktopResources, type TeachQueueList, type TeachClaimResult, type TeachBinding } from "../protocol/index.ts";
import type { BorrowDisplayRequest, BorrowDisplayResult, ReturnDisplayRequest, ReturnDisplayResult } from "../protocol/borrowed-desktop.ts";
import { isComputerWrite } from "../cua/execution.ts";
import { parseSensitiveInput, type SensitiveInput } from "../protocol/sensitive-input.ts";
import type { UploadPartRequest, UploadPartResult } from "../protocol/upload-part.ts";
import type {
  BrowserRequest,
  BrowserResponse,
  ClipboardReadRequest,
  ClipboardResult,
  ComputerAction,
  ComputerResult,
  EnsureDisplayResult,
  ExecResult,
  HealthResult,
  DownloadFileResult,
  UploadFileResult,
  ListDirResult,
  JobStartedResult,
  JobStatus,
  JobWaitRequest,
  JobWaitResult,
  AcpOpenRequest,
  AcpOpenResult,
  AcpSendRequest,
  AcpSendResult,
  AcpReplyRequest,
  AcpEventsRequest,
  AcpEventsResult,
  AcpCloseRequest,
  AcpSessionStatus,
  ReadFileResult,
  RecordListResult,
  RecordingInfo,
  WriteFileResult,
  XWatchdogEventsResult,
} from "../protocol/index.ts";

export interface BoxClientOptions {
  /** Base URL of the daemon as reachable from the host, e.g. http://127.0.0.1:49173 */
  baseUrl: string;
  token: string;
  /** Default per-request timeout. Computer actions get a longer one. */
  timeoutMs?: number;
  /** Told when a call goes out and when one comes back (INV-135). */
  watch?: { asked?: () => void; answered?: () => void };
}

/**
 * What kind of failure this was, because each has a different remedy:
 *
 *   - `refused` — the box answered and said no. The request or its authorization is
 *     wrong, and sending it again unchanged will be refused again.
 *   - `timeout` — no answer in time. The operation may still be running in the box, so
 *     the honest next step is to check its effect, not to redo it.
 *   - `crashed` — the box hit an internal error mid-request; the effect is unknown.
 *     Check before redoing, same as a timeout.
 *   - `unreachable` — the transport failed. It may have failed after delivery, so
 *     the outcome is unknown; check the effect before retrying.
 *   - `protocol` — the box answered something that is not the protocol, which usually
 *     means a version skew the handshake has not caught yet.
 *
 * These used to arrive as one undifferentiated message, and the reader — model or
 * person — had to guess which of three very different situations they were in.
 */
export type BoxFailure = "refused" | "timeout" | "crashed" | "unreachable" | "protocol";

export class BoxError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly kind: BoxFailure = "protocol",
    readonly sensitiveInput?: SensitiveInput,
    readonly finding?: string
  ) {
    super(message);
    this.name = "BoxError";
  }
}

/** The box will do this, but not yet: it says how long to wait (a desktop's pause after a failed start, INV-2966). */
export class BoxRetryLater extends BoxError {
  constructor(message: string, status: number, readonly retryAfterMs: number) {
    super(message, status, "refused");
    this.name = "BoxRetryLater";
  }
}

/** A supported protocol with a missing optional endpoint can use an older transport. */
export class MissingBoxCapability extends BoxError {}

const DEFAULT_TIMEOUT_MS = 60_000;
/** Computer batches can legitimately include waits and long typing runs. */
const COMPUTER_TIMEOUT_MS = 180_000;

/** A placed box can be recreated locally. A remote daemon needs its own operator. */
export function assertCompatible(health: Pick<HealthResult, "protocol" | "protocolMin" | "capabilities">, where: string, canRecreate = false): void {
  const decision = boxCompatibility(health, BOXD_PROTOCOL_MIN, BOXD_PROTOCOL);
  if (decision === "upgrade-app") throw new BoxError(`The box at ${where} requires protocol ${health.protocolMin} or later. Upgrade this app before connecting.`, undefined, "refused");
  if (decision !== "upgrade-box") return;
  if (health.protocol === undefined || health.protocol >= BOXD_PROTOCOL_MIN) {
    throw new BoxError(`The box at ${where} lacks required exec or jobs support. ${canRecreate ? "Update the box." : "Update the Box image or contact its operator."}`, undefined, "refused");
  }
  const speaks = health.protocol;
  const box = `The box at ${where} is older than this host expects (it speaks ${speaks}; this host needs at least ${BOXD_PROTOCOL_MIN}).`;
  throw new BoxError(canRecreate
    ? `${box} Rebuild the image and recreate the container: \`npm run build:box\`, rebuild the image, then \`lumenbox box up --recreate\`. Note that \`box down\` and \`box up\` restart the old container and will not fix this.`
    : `${box} The daemon is too old; whoever runs it must upgrade it.`, undefined, "refused");
}

export class BoxClient {
  private readonly baseUrl: string;
  /** Changed only by a token rotation (token-rotation.ts); every call after it carries the new one. */
  private token: string;
  private readonly timeoutMs: number;
  /**
   * Told when a call goes out and when one comes back, so the host can tell a busy box
   * from a wedged one (INV-135). Every call reports, including the ones that fail: an
   * error is an answer, and the state worth alerting on is *no* answer at all.
   */
  private readonly watch: { asked?: () => void; answered?: () => void };

  // Work and routine guards wrap methods in async proxies. Compare the underlying
  // connection on the original client, never call a synchronous predicate on a guard.
  private readonly connection = Symbol();
  connectsTo(url: string, caller: BoxClient): boolean {
    return this.baseUrl === url && this.connection === caller.connection;
  }

  constructor(options: BoxClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.watch = options.watch ?? {};
  }

  private async post<T>(
    path: string,
    body: unknown,
    timeoutMs = this.timeoutMs,
    signal?: AbortSignal
  ): Promise<T> {
    // The upgrade guard reads running jobs even on a daemon too old to drive.
    // Failure of that read must still propagate so the caller cannot assume idle.
    if (this.identity && path !== "/jobs") assertCompatible(this.identity, this.baseUrl);
    const selected = this.identity?.selectedProtocol;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    this.watch.asked?.();
    try {
      const response = await boxFetch(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(selected === undefined ? {} : { [BOX_PROTOCOL_HEADER]: String(selected) }),
          authorization: `Bearer ${this.token}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      // It answered. Not "it succeeded" — an error status is an answer too, and the
      // state this watch exists for is the one where nothing comes back at all.
      this.watch.answered?.();
      const text = await response.text();
      let parsed: unknown;
      try {
        parsed = text ? JSON.parse(text) : {};
      } catch {
        throw new BoxError(
          `Box returned non-JSON on ${path} (HTTP ${response.status}): ${text.slice(0, 200)}`,
          response.status,
          "protocol"
        );
      }

      if (!response.ok) {
        const message =
          (parsed as { error?: string }).error ?? `HTTP ${response.status}`;
        // A 4xx is the box saying no; a 5xx is the box breaking. The difference decides
        // whether redoing the request is pointless or merely needs checking first.
        if (response.status >= 500) {
          throw new BoxError(
            `${path}: ${message}. The box hit an internal error mid-request, so the ` +
              `effect is unknown — check what happened before redoing it.`,
            response.status,
            "crashed"
          );
        }
        const retryAfterMs = (parsed as { retryAfterMs?: unknown }).retryAfterMs;
        if (response.status === 429 && typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
          throw new BoxRetryLater(`${path}: ${message}.`, response.status, retryAfterMs);
        }
        throw new BoxError(
          `${path}: ${message}. The box refused this; sending it again unchanged will ` +
            `be refused again.`,
          response.status,
          "refused",
          response.status === 428 ? parseSensitiveInput((parsed as { sensitiveInput?: unknown }).sensitiveInput) : undefined,
          response.status === 428 ? message : undefined
        );
      }
      return parsed as T;
    } catch (error) {
      if (error instanceof BoxError) throw error;
      if (error instanceof Error && error.name === "AbortError") {
        throw new BoxError(
          `${path} timed out after ${timeoutMs}ms. The operation may still be running ` +
            `in the box — check its effect before redoing it.`,
          undefined,
          "timeout"
        );
      }
      // A fetch rejection does not prove non-delivery: the box may have committed
      // before the socket or response body broke. Even a connection error can follow
      // a redirect, after the original endpoint already received the request.
      const failure = new BoxError(
        `${path} lost contact with the box: ` +
          `${error instanceof Error ? error.message : String(error)}. The outcome is unknown — ` +
          `check its effect or reconcile by operation ID before retrying.`,
        undefined,
        "unreachable"
      );
      failure.cause = error;
      throw failure;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /** Rotation, step one (src/boxd/token-store.ts): names `next`, asked for with the current token. */
  async rotateToken(next: string): Promise<void> {
    await this.post("/token/rotate", { token: next });
  }

  /** From now on this client presents `next`. */
  useToken(next: string): void {
    this.token = next;
  }

  /** Rotation, step two, asked for with the new token: the old one keeps working for `overlapSeconds`. */
  async confirmToken(overlapSeconds: number): Promise<{ overlap_until?: string; overlapUntil?: string }> {
    return this.post("/token/confirm", { overlap_seconds: overlapSeconds });
  }

  identity?: Pick<HealthResult, "build" | "protocol" | "protocolMin" | "capabilities"> & { selectedProtocol?: number; observedAt: string };
  /** Which boxd process last answered `health` (INV-2838); absent until it has, and on an image that does not say. */
  bootId?: string;
  imageBuild?: string;

  async health(timeoutMs = 5000): Promise<HealthResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await boxFetch(`${this.baseUrl}/health`, {
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new BoxError(`health: HTTP ${response.status}`, response.status);
      }
      const health = (await response.json()) as HealthResult;
      const { build, protocol, protocolMin, capabilities } = health;
      this.identity = { build, protocol, protocolMin, capabilities, selectedProtocol: selectedProtocol(health, BOXD_PROTOCOL_MIN, BOXD_PROTOCOL), observedAt: new Date().toISOString() };
      this.imageBuild = observedImage(health);
      this.bootId = health.boot_id;
      return health;
    } catch (error) {
      this.identity = undefined;
      this.imageBuild = undefined;
      this.bootId = undefined;
      if (error instanceof BoxError) throw error;
      throw new BoxError(
        `health failed: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async computer(
    actions: readonly ComputerAction[],
    options: {
      display?: number;
      executionScope?: string;
      bindUnmappedCharacters?: boolean;
      expect?: import("../protocol/index.ts").DesktopExpectation;
      /** Proof that this desktop is the caller's. Refused if it belongs to someone else. */
      owner?: string;
      /** Also return the final frame as JPEG, outlined around `mark` (INV-1417, INV-1420). An older box ignores it. */
      jpeg?: boolean;
      mark?: { x: number; y: number; width: number; height: number };
    } = {}
  ): Promise<ComputerResult> {
    // Older daemons can execute a prefix before rejecting a new action, and cannot
    // report that prefix reliably. Discover the contract before sending ANY input.
    // Read-only inspection remains available while the operator upgrades the box.
    if (options.expect !== undefined || actions.some(isComputerWrite)) {
      let health: HealthResult;
      try {
        health = await this.health();
      } catch {
        throw new BoxError("Desktop capability check failed before dispatch; no computer actions were sent. Check the box connection and host/box versions.", undefined, "refused");
      }
      assertCompatible(health, this.baseUrl);
      this.requireCapability(health, "desktop.write");
      const contract = health.desktop_contract;
      const semantic = health.desktop_driver?.semantic_actions;
      if (contract?.version !== 1 || contract.snapshot_refs !== true ||
          contract.final_observation !== true || contract.batch_progress !== true ||
          actions.some(action => (action.action === "invoke_element" && !semantic?.includes("invoke")) ||
            (action.action === "set_value" && !semantic?.includes("set_value")))) {
        throw new BoxError("Desktop writes and expectations require the current desktop contract and requested driver capabilities. Refused before dispatch; no computer actions were sent. Ask the Box operator to upgrade it. Read-only inspection remains available.", undefined, "refused");
      }
    }
    return this.post<ComputerResult>(
      options.executionScope ? "/computer/scoped" : "/computer",
      {
        executionScope: options.executionScope,
        actions,
        expect: options.expect,
        display: options.display,
        owner: options.owner,
        bind_unmapped_characters: options.bindUnmappedCharacters ?? true,
        ...(options.jpeg === true ? { jpeg: true } : {}),
        ...(options.mark !== undefined ? { mark: options.mark } : {}),
      },
      COMPUTER_TIMEOUT_MS
    );
  }

  /** Every desktop and who drives it (INV-404). */
  listDisplays(): Promise<DisplayInfo[]> {
    return this.post<DisplayInfo[]>("/displays", {}, 10_000);
  }

  /** A person takes a desktop over, or hands it back (INV-404). */
  setDisplayControl(index: number, controller: "agent" | "user", ttlSeconds?: number, teaching?: TeachBinding): Promise<DisplayInfo> {
    return this.post<DisplayInfo>(
      "/displays/control",
      { index, controller, ...(ttlSeconds !== undefined ? { ttl_seconds: ttlSeconds } : {}), ...(teaching === undefined ? {} : { teaching }) },
      10_000
    );
  }

  /** Demonstrations waiting for a teaching turn, and desktops being recorded (INV-405). */
  teachSessions(): Promise<TeachQueueList> {
    return this.post<TeachQueueList>("/teach/sessions", {}, 10_000);
  }

  /** Claims the oldest pending demonstration; `entry` absent when there is none. */
  teachClaim(id?: string): Promise<TeachClaimResult> {
    return this.post<TeachClaimResult>("/teach/claim", id === undefined ? {} : { id }, 10_000);
  }

  teachRelease(id: string): Promise<{ released: boolean }> {
    return this.post<{ released: boolean }>("/teach/release", { id }, 10_000);
  }

  teachDone(id: string, deleteVideo = false): Promise<{ done: boolean }> {
    return this.post<{ done: boolean }>("/teach/done", { id, delete_video: deleteVideo }, 10_000);
  }

  /** Brings up an agent's desktop, or adopts it if already running. */
  async readyDisplay(index: number, owner?: string): Promise<boolean> {
    try { return (await this.post<{ ready: boolean }>("/displays/ready", { index, owner }, 10_000)).ready === true; }
    catch (error) { if (error instanceof BoxError && error.status === 404) return false; throw error; }
  }

  async pinDisplay(index: number, owner: string, pinned: boolean): Promise<DesktopResources> {
    return this.post("/displays/pin", { index, owner, pinned }, 10_000);
  }

  /** A desktop lent to a routine's run, with the agent's browser login copied in before its browser starts (docs/120). */
  borrowDisplay(request: BorrowDisplayRequest): Promise<BorrowDisplayResult> {
    return this.post<BorrowDisplayResult>("/displays/borrow", request, 120_000);
  }

  /** The run is over: the borrowed desktop is stopped and its copied profile deleted. */
  returnDisplay(request: ReturnDisplayRequest): Promise<ReturnDisplayResult> {
    return this.post<ReturnDisplayResult>("/displays/return", request, 60_000);
  }

  ensureDisplay(index: number, owner?: string): Promise<EnsureDisplayResult> {
    // Starting Xvfb, a window manager, VNC and noVNC takes a moment.
    return this.post<EnsureDisplayResult>("/displays/ensure", { index, owner }, 120_000);
  }

  executionScope(action: "open" | "renew" | "close", id?: string) {
    return this.post<{ id?: string; confirmed?: boolean; confirmationBasis?: "no-process" | "process-group" | "group-and-pipe" | "linux-subreaper" }>("/jobs/scope", { action, id }, 5000);
  }

  exec(
    command: string,
    options: {
      cwd?: string;
      timeoutMs?: number;
      session?: string;
      display?: number;
      owner?: string;
      /** Who asked, for the box's record. A label, not a permission. */
      actor?: string;
      /** The call token (INV-784, egress/call.ts) the box attributes the command's connections to. */
      call?: string;
      /** Answer after this long with the command still running as a job (INV-1461). */
      foregroundMs?: number;
      scope?: string;
      /** Variables for this command only, over the box's own (a granted secret, INV-2394). */
      env?: Record<string, string>;
      /** A name in `env` whose value is also the command's stdin (INV-2496). */
      stdinEnv?: string;
      /** On a confined box, the folders this one command may reach: narrows the box's roots, never widens them (INV-2394). */
      roots?: { path: string; mode: "ro" | "rw" }[];
    } = {}
  ): Promise<ExecResult> {
    const commandTimeout = options.timeoutMs ?? 120_000;
    return this.post<ExecResult>(
      options.scope ? "/exec/scoped" : "/exec",
      {
        command, scope: options.scope,
        cwd: options.cwd,
        timeout_ms: commandTimeout,
        ...(options.foregroundMs !== undefined ? { foreground_ms: options.foregroundMs } : {}),
        session: options.session,
        display: options.display,
        owner: options.owner,
        actor: options.actor,
        call: options.call,
        ...(options.env !== undefined ? { env: options.env } : {}),
        ...(options.stdinEnv !== undefined ? { stdin_env: options.stdinEnv } : {}),
        ...(options.roots !== undefined ? { roots: options.roots } : {}),
      },
      // Give the HTTP layer headroom over the command's own timeout, so a
      // command that times out reports its output instead of aborting the request.
      commandTimeout + 15_000
    );
  }

  /**
   * Starts a command and answers now, with a job id instead of its output.
   *
   * For work that outlives a tool call. Its output goes to a file in the box, which is
   * both how a wait reads it later and how truncation stops being loss.
   */
  startJob(
    command: string,
    options: { cwd?: string; env?: Record<string, string>; display?: number; owner?: string; jobId?: string; call?: string; actor?: string; scope?: string } = {}
  ): Promise<JobStartedResult> {
    return this.post<JobStartedResult>(options.scope ? "/exec/scoped" : "/exec", {
      command, scope: options.scope,
      background: true,
      cwd: options.cwd,
      env: options.env,
      display: options.display,
      owner: options.owner,
      job_id: options.jobId,
      call: options.call,
      actor: options.actor,
    });
  }

  jobs(): Promise<{ jobs: JobStatus[] }> {
    return this.post<{ jobs: JobStatus[] }>("/jobs", {});
  }

  /** Waits for a job to finish, for a line to appear, or for the time to run out. */
  waitForJob(request: JobWaitRequest, signal?: AbortSignal): Promise<JobWaitResult> {
    // The HTTP timeout has to outlast the wait the box is doing, or the request dies
    // before the answer it is waiting for exists.
    return this.post<JobWaitResult>("/jobs/wait", request, (request.timeout_ms ?? 60_000) + 15_000, signal);
  }

  killJob(jobId: string): Promise<JobStatus> {
    return this.post<JobStatus>("/jobs/kill", { job_id: jobId });
  }

  // ACP sessions (INV-1234, docs/81): an engine kept alive; opened, spoken to, polled, closed.
  acpOpen(request: AcpOpenRequest): Promise<AcpOpenResult> {
    // initialize and session/new each get a minute inside the box; the request outlasts both.
    return this.post<AcpOpenResult>("/acp/open", request, 150_000);
  }

  acpSend(request: AcpSendRequest): Promise<AcpSendResult> {
    return this.post<AcpSendResult>("/acp/send", request);
  }

  acpReply(request: AcpReplyRequest): Promise<{ ok: true }> {
    return this.post<{ ok: true }>("/acp/reply", request);
  }

  acpEvents(request: AcpEventsRequest): Promise<AcpEventsResult> {
    return this.post<AcpEventsResult>("/acp/events", request, (request.timeout_ms ?? 30_000) + 15_000);
  }

  acpClose(request: AcpCloseRequest): Promise<AcpSessionStatus> {
    return this.post<AcpSessionStatus>("/acp/close", request);
  }

  acpSessions(): Promise<{ sessions: AcpSessionStatus[] }> {
    return this.post<{ sessions: AcpSessionStatus[] }>("/acp/sessions", {});
  }

  /** What is on a desktop's clipboard. Empty when nothing owns the selection. */
  readClipboard(display?: number, after?: ClipboardReadRequest["after"]): Promise<ClipboardResult> {
    return this.post<ClipboardResult>("/clipboard/read", { display, after });
  }

  /** Puts text on a desktop's clipboard, ready for the user or agent to paste. */
  writeClipboard(text: string, display?: number, paste?: boolean): Promise<ClipboardResult> {
    return this.post<ClipboardResult>("/clipboard/write", { display, text, paste });
  }

  /** Starts recording a desktop. One recording per desktop at a time. */
  startRecording(
    options: { display?: number; name?: string; framerate?: number; drawMouse?: boolean } = {}
  ): Promise<RecordingInfo> {
    return this.post<RecordingInfo>("/record/start", {
      display: options.display,
      name: options.name,
      framerate: options.framerate,
      draw_mouse: options.drawMouse,
    });
  }

  /** Stops it and returns the finished file. Waits for ffmpeg to write its trailer. */
  stopRecording(display?: number, id?: string): Promise<RecordingInfo> { // id: only that recording, not one that replaced it
    return this.post<RecordingInfo>("/record/stop", { display, ...(id ? { id } : {}) }, 30_000);
  }

  listRecordings(): Promise<RecordListResult> {
    return this.post<RecordListResult>("/recordings", {});
  }

  readFile(
    path: string,
    range: { startLine?: number; endLine?: number } = {}
  ): Promise<ReadFileResult> {
    return this.post<ReadFileResult>("/fs/read", {
      path,
      start_line: range.startLine,
      end_line: range.endLine,
    });
  }

  async writeFile(path: string, content: string, reportPath?: string): Promise<WriteFileResult> {
    if (reportPath === undefined) return this.post<WriteFileResult>("/fs/write", { path, content });
    if (path !== reportPath) throw new BoxError("Report path changed before dispatch.", undefined, "refused");
    // Old boxes would silently ignore an unfamiliar flag on /fs/write.
    try { return await this.post<WriteFileResult>("/fs/write-report", { path, content }); }
    catch (error) {
      if (error instanceof BoxError && error.status === 404) {
        throw new BoxError("This Box cannot verify the report path. Update the Box or return the report in the reply. No file was written.", 404, "refused");
      }
      throw error;
    }
  }

  /**
   * A file's bytes, for handing to a person.
   *
   * Separate from `readFile` because that one is for the model — it returns text with line ranges
   * and refuses anything it cannot decode. This returns the file exactly, which is what a download
   * has to be, and is confined to the work directory by the daemon.
   */
  downloadFile(path: string): Promise<DownloadFileResult> {
    return this.post<DownloadFileResult>("/fs/download", { path });
  }

  uploadFile(path: string, base64: string): Promise<UploadFileResult> {
    return this.post<UploadFileResult>("/fs/upload", { path, base64 });
  }

  private requireCapability(health: Pick<HealthResult, "capabilities">, name: string): void {
    if (health.capabilities !== undefined && (!Array.isArray(health.capabilities) || !health.capabilities.includes(name))) {
      throw new MissingBoxCapability(`Box does not support ${name}. Update the Box image or contact its operator. No write was sent.`, undefined, "refused");
    }
  }

  /** One part of a file written in parts (protocol/upload-part.ts); a minute each, as a part may be 8 MB on a slow link. */
  async uploadPart(request: UploadPartRequest): Promise<UploadPartResult> {
    // The first part negotiates. Continuations and cleanup reuse the negotiated connection.
    const health = !this.identity || (request.offset === 0 && !request.abort) ? await this.health() : this.identity;
    assertCompatible(health, this.baseUrl);
    this.requireCapability(health, "fs.upload-part");
    return this.post<UploadPartResult>("/fs/upload-part", request, 60_000);
  }

  /**
   * Drives the browser on a desktop. Longer than the default timeout because a page
   * that is slow to settle is normal, and the service already bounds its own waits.
   */
  async browser(request: BrowserRequest): Promise<BrowserResponse> {
    let body = withBrowserSites(request);
    if (request.confirmed) {
      const health = await this.health();
      if (!health.boot_id || !health.browserApprovalKey || health.browserApprovalKey !== browserPublicKey()) {
        throw new BoxError("Update the Box or provision the host browser approval public key before retrying.", 403, "refused");
      }
      body = signAction(body, health.boot_id, browserKey());
    }
    return this.post<BrowserResponse>(request.executionScope ? "/browser/scoped" : "/browser", body, 120_000);
  }

  listDir(path: string, workOnly = false): Promise<ListDirResult> {
    return this.post<ListDirResult>("/fs/list", { path, ...(workOnly ? { work_only: true } : {}) });
  }

  /**
   * Reads events from xwatchdog (Snoopy command execution + GUI/input interaction).
   * Monotonic sequence cursor for reliable catch-up, or tail=true for recent live events.
   */
  xwatchdogEvents(since = 0, limit = 100, tail = false, epoch?: string): Promise<XWatchdogEventsResult> {
    return this.post<XWatchdogEventsResult>("/xwatchdog/events", { since, limit, ...(tail ? { tail: true } : {}), ...(epoch ? { epoch } : {}) });
  }
}
