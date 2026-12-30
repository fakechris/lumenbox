import { randomUUID } from "node:crypto";
import type { SpawnPoint } from "../agents/admitted-message.ts";
import { versionOf } from "./files.ts";
import type { ReadFileResult } from "../protocol/index.ts";

type Readiness = { long: boolean; entry: boolean; authorized: boolean; limits: boolean; acceptance: boolean };
type Purpose = "unknown" | "execution" | "clarification" | "verification" | undefined;

/** One labelled episode. Omit the study for normal operation. Labels confer no authority.
 * Match completed parent reads against direct children of a specific call, never by timing alone.
 */
export class DispatchStudy {
  private root?: string;
  private readonly measurement = randomUUID();
  private readonly reads = new Set<string>();
  private readonly calls = new Map<string, { at: number; prior: Set<string> }>();
  private readonly workers = new Map<string, Set<string>>();
  private readonly matched = new Set<string>();
  private readonly possible = new Set<string>();
  get candidates() { return this.possible.size; }
  firstForkAt?: number;
  valid = true;

  constructor(
    private readonly mode: "observe" | "advise",
    private readonly ready: Readiness,
    private readonly purpose: (role: "parent" | "worker", call: string) => Purpose,
    private readonly live?: () => boolean,
  ) {}

  get duplicates(): number { return this.matched.size; }

  open(turn: string, offered: boolean, chinese: boolean): string | undefined {
    if (this.root !== undefined) return;
    this.root = turn;
    const { long, entry, authorized, limits, acceptance } = this.ready;
    if (this.mode !== "advise" || !offered || !long || !entry || !authorized || !limits || !acceptance) return;
    return chinese
      ? "可考虑现在用 Fork 交接入口、用户限制和验收标准，避免提前重复调查。授权或要求不明先澄清，独立核验证据后再报完成。"
      : "Consider Fork now with the entry point, user limits and acceptance criteria. Avoid duplicate investigation. Clarify any missing authority or requirements first. Independently verify evidence before claiming completion.";
  }

  start(turn: string, call: string): void {
    if (turn === this.root && (!this.live || this.live())) this.calls.set(call, { at: performance.now(), prior: new Set(this.reads) });
  }

  child(turn: string, by?: SpawnPoint): void {
    if (!this.root || by?.turnId !== this.root || !by.step) return;
    const call = this.calls.get(by.step);
    if (!call) return;
    this.firstForkAt = Math.min(this.firstForkAt ?? Infinity, call.at);
    this.workers.set(turn, call.prior);
  }

  read(turn: string, call: string, input: Record<string, unknown>, result: ReadFileResult): void {
    const parent = turn === this.root;
    const prior = this.workers.get(turn);
    if ((!parent && !prior) || input.start_line !== undefined || input.end_line !== undefined || result.truncated) return;
    try {
      if (this.live && !this.live()) return;
      const purpose = this.purpose(parent ? "parent" : "worker", call);
      if (purpose !== "execution" && purpose !== "unknown") return;
      const key = purpose + ":" + versionOf(result.path) + ":" + versionOf(result.content);
      const before = this.candidates;
      if (parent) this.reads.add(key);
      else if (prior?.has(key)) (purpose === "execution" ? this.matched : this.possible).add(key);
      if (this.live) console.info("[dispatch]", JSON.stringify({ role: parent ? "parent" : "worker",
        measurement: this.measurement, mode: this.mode, purpose, candidateDelta: this.candidates - before, prior: prior?.size }));
    } catch {
      // A faulty label must never turn a successful read into a tool failure.
      this.valid = false;
    }
  }
}
