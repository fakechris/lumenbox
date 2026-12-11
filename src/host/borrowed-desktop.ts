/**
 * A routine that drives a desktop borrows one of its own for each run, and gives it back (docs/120, INV-2684).
 *
 * An agent's own desktop belongs to its main conversation: a person may ask for it at any moment, and is never refused
 * or queued behind a routine. A routine runs in a conversation of its own beside the main one (docs/117), so when its
 * file declares a desktop tool (`allowed-tools:` naming `computer` or a `browser_…` tool, INV-691), its run borrows a
 * free desktop on the agent's box instead: never the agent's own, never one another agent holds or another run has.
 * Before that desktop's browser starts, the box copies into it what carries the agent's browser login (cookies and local
 * storage, boxd/borrowed-desktop.ts) — the person logs in once, on the agent's own desktop. When the run is over, however
 * it ends, the desktop is stopped and the copy deleted; one a host that stopped mid-run never gave back is given back
 * when its box next connects, from the record kept here (`borrowed-desktops.json`, which names desktops, never a token).
 *
 * Which display a turn drives has one answer: the desktop lent to its conversation (box/display-lease.ts), else the
 * agent's own. Which index is free has one answer too: the registry's, told which are lent (registry.nextDisplayIndex).
 * No desktop free is a window skipped with `no_free_desktop`, through the scheduler's `busy` like any other.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { type AgentRegistry, MAIN_CONVERSATION } from "../agents/registry.ts";
import { desktopIndexOn } from "../box/boxes.ts";
import { BoxError, type BoxClient } from "../box/client.ts";
import type { DisplayLease, Loan } from "../box/display-lease.ts";
import { MAX_DISPLAY_INDEX } from "../protocol/index.ts";
import { declaresDesktop } from "./desktop-tools.ts";
import type { RoutineReason } from "./routine-runs.ts";
import { isRoutineConversation, routineConversation } from "./routine-session.ts";

type Lender = Pick<BoxClient, "borrowDisplay" | "returnDisplay" | "ensureDisplay">;

export interface BorrowedDesktopsDeps {
  lease: Pick<DisplayLease, "lend" | "lentTo" | "lentOn" | "giveBack" | "loans">;
  registry: Pick<AgentRegistry, "resolve" | "tryGet" | "boxOf" | "displayIndexFor" | "nextDisplayIndex" | "boxOwnerTokenFor" | "agentsIn">;
  /** The connected box an agent is on, or of a box by id. */
  boxFor: (agentId: string) => Lender | undefined;
  boxById: (boxId: string) => Lender | undefined;
  /** Where loans are written down, so a host that stops mid-run gives them back when it is next connected. */
  path: string;
  log?: (line: string) => void;
}

/** What a run is told when its box has no desktop to lend. */
export const NO_FREE_DESKTOP = "no_free_desktop";

/** Which display a turn drives: the one lent to its conversation, else the agent's own; and whether it was lent. */
export function turnDesktop(lease: Pick<DisplayLease, "lentTo"> | undefined, agentId: string, conversation: string, own: number | undefined): { displayIndex: number | undefined; lent: boolean } {
  const lent = lease?.lentTo(agentId, conversation);
  return lent !== undefined ? { displayIndex: lent, lent: true } : { displayIndex: own, lent: false };
}

export class BorrowedDesktops {
  /** Loans a previous host never gave back, until this one has: their desktops are not free meanwhile. */
  private orphans: Loan[];
  private readonly sweeping = new Set<string>();

  constructor(private readonly deps: BorrowedDesktopsDeps) {
    this.orphans = this.read();
  }

  /** Whether a run in this conversation borrows a desktop: a routine's, declaring a desktop tool, on a box that has desktops. */
  wants(agentId: string, conversation: string, tools: readonly string[] | undefined): boolean {
    return isRoutineConversation(conversation) && declaresDesktop(tools) && desktopIndexOn(this.deps.registry.boxOf(agentId), () => 0) !== undefined;
  }

  /** The scheduler's question before a declaring routine's window (routine-start.ts): a reason when no desktop is free. */
  unavailable(skill: { slug: string; allowedTools?: readonly string[] }, agent: string): RoutineReason | undefined {
    const agentId = this.deps.registry.resolve(agent).id;
    if (!this.wants(agentId, routineConversation(skill.slug), skill.allowedTools) || this.deps.boxFor(agentId) === undefined) return undefined;
    const box = this.deps.registry.boxOf(agentId);
    this.deps.registry.displayIndexFor(agentId); // its own is assigned, and so never free
    return this.free(box.id, new Set()) === undefined ? noneFree(box.name) : undefined;
  }

  /**
   * Borrows a desktop for one run. The loan is written down before the first await, so two routines due together never
   * pick one desktop. `busy`: nothing was free — the run did not start, and is not the routine failing.
   */
  async borrow(agentId: string, conversation: string): Promise<{ index: number } | { refused: string; busy?: true }> {
    const box = this.deps.boxFor(agentId), entry = this.deps.registry.boxOf(agentId);
    if (box === undefined) return { refused: "its box is not connected" };
    const from = this.deps.registry.displayIndexFor(agentId), owner = this.deps.registry.boxOwnerTokenFor(agentId);
    // A desktop the box would not take back earlier is asked back now (INV-2852): until then it only went back when its box
    // next connected, and on a box that stays up it stayed running, with its copied logins, and out of the free ones.
    await this.sweep(entry.id);
    const refused = new Set<number>();
    for (let attempt = 0; attempt < 3; attempt++) {
      const index = this.free(entry.id, refused);
      if (index === undefined) return { refused: noneFree(entry.name).text, busy: true };
      if (!this.deps.lease.lend({ agentId, conversation, boxId: entry.id, index })) return { refused: "this conversation has a desktop lent already" };
      this.write();
      try {
        const lent = await box.borrowDisplay({ index, from, owner });
        this.deps.log?.(`${conversation}: borrowed desktop ${index} (${lent.copied.length} login file(s) copied from desktop ${from})`);
        return { index };
      } catch (error) {
        // Somebody's desktop after all (running, or claimed by another agent): the next free one. Anything else is the box failing.
        const taken = error instanceof BoxError && (error.status === 403 || error.status === 409);
        if (!taken) await box.returnDisplay({ index, owner }).catch(() => undefined);
        this.deps.lease.giveBack(agentId, conversation);
        this.write();
        if (!taken) {
          const old = error instanceof BoxError && error.status === 404 ? " (the box's image predates borrowed desktops; update the box)" : "";
          return { refused: `the box could not lend desktop ${index}: ${error instanceof Error ? error.message : String(error)}${old}` };
        }
        refused.add(index);
      }
    }
    return { refused: noneFree(entry.name).text, busy: true };
  }

  /** The run is over, however it ended: the desktop is stopped and its copy deleted. One the box would not take back is kept for the next sweep. */
  async giveBack(agentId: string, conversation: string): Promise<void> {
    const loan = this.deps.lease.giveBack(agentId, conversation);
    if (loan === undefined) return;
    try {
      const back = await this.lender(loan)?.returnDisplay({ index: loan.index, owner: this.deps.registry.boxOwnerTokenFor(agentId) });
      if (back === undefined) throw new Error("its box is not connected");
      this.deps.log?.(`${conversation}: gave back desktop ${loan.index}${back.stopped ? "" : ` (not stopped: ${back.reason ?? "unknown"})`}`);
    } catch (error) {
      this.deps.log?.(`${conversation}: desktop ${loan.index} could not be given back (${error instanceof Error ? error.message : String(error)}); it is given back at the next borrow there, or when its box next connects`);
      this.orphans.push(loan);
    }
    this.write();
  }

  /** The borrowed desktop of a turn, brought up again if it went down: what a desktop tool's first call waits on. */
  async ensure(agentId: string, conversation: string): Promise<boolean> {
    const index = this.deps.lease.lentTo(agentId, conversation), box = this.deps.boxFor(agentId);
    if (index === undefined || box === undefined) return false;
    await box.ensureDisplay(index, this.deps.registry.boxOwnerTokenFor(agentId));
    return true;
  }

  /**
   * A box connected: the loans a previous host made on it and never gave back are given back now. Never a desktop that
   * is now an agent's own, and never one this host has lent — only what the record says an earlier run left.
   */
  async sweep(boxId: string): Promise<void> {
    if (this.sweeping.has(boxId) || !this.orphans.some(loan => loan.boxId === boxId)) return;
    this.sweeping.add(boxId);
    try {
      const own = new Set(this.deps.registry.agentsIn(boxId).map(agent => agent.profile.displayIndex));
      for (const loan of this.orphans.filter(loan => loan.boxId === boxId)) {
        const box = this.deps.boxById(boxId), agent = this.deps.registry.tryGet(loan.agentId);
        if (box === undefined) return;
        if (!own.has(loan.index) && agent !== undefined) {
          try {
            const back = await box.returnDisplay({ index: loan.index, owner: this.deps.registry.boxOwnerTokenFor(loan.agentId) });
            this.deps.log?.(`desktop ${loan.index}, left lent by ${loan.conversation}, given back${back.stopped ? "" : ` (not stopped: ${back.reason ?? "unknown"})`}`);
          } catch (error) {
            this.deps.log?.(`desktop ${loan.index}, left lent by ${loan.conversation}, could not be given back (${error instanceof Error ? error.message : String(error)})`);
            continue;
          }
        }
        this.orphans = this.orphans.filter(kept => kept !== loan);
        this.write();
      }
    } finally { this.sweeping.delete(boxId); }
  }

  private lender(loan: Loan): Lender | undefined {
    return this.deps.boxById(loan.boxId);
  }

  /** The lowest desktop no agent has, none lent and none left lent: the registry's answer. */
  private free(boxId: string, refused: ReadonlySet<number>): number | undefined {
    const taken = [...this.deps.lease.lentOn(boxId), ...this.orphans.filter(loan => loan.boxId === boxId).map(loan => loan.index), ...refused];
    try {
      const index = this.deps.registry.nextDisplayIndex(undefined, boxId, taken);
      return index <= MAX_DISPLAY_INDEX ? index : undefined;
    } catch { return undefined; }
  }

  private read(): Loan[] {
    if (!existsSync(this.deps.path)) return [];
    try {
      const loans = (JSON.parse(readFileSync(this.deps.path, "utf8")) as { loans?: Loan[] }).loans ?? [];
      return loans.filter(loan => typeof loan?.agentId === "string" && typeof loan.boxId === "string" && Number.isInteger(loan.index) && loan.conversation !== MAIN_CONVERSATION);
    } catch (error) {
      this.deps.log?.(`${this.deps.path} could not be read (${error instanceof Error ? error.message : String(error)}); desktops left lent are not given back`);
      return [];
    }
  }

  /** Every loan out now and every one not yet given back: what a host starting after this one has to give back. */
  private write(): void {
    const temp = `${this.deps.path}.${process.pid}.tmp`;
    try {
      writeFileSync(temp, `${JSON.stringify({ loans: [...this.orphans, ...this.deps.lease.loans()] }, null, 2)}\n`, { mode: 0o600 });
      renameSync(temp, this.deps.path);
    } catch (error) { this.deps.log?.(`${this.deps.path} could not be written (${error instanceof Error ? error.message : String(error)})`); }
  }
}

function noneFree(boxName: string): RoutineReason {
  return { code: NO_FREE_DESKTOP, text: `every desktop on ${boxName} is in use, and this routine drives a desktop of its own; it runs at its next window` };
}
