/**
 * One turn's guards, kept (docs/31 layer 1e): how often it has been sent back, what it was sent back
 * for, and what stood registered to wake the agent when it began (INV-2652).
 *
 * A turn may not end on a verdict reached with no tool, an offer to check instead of a check, a promise
 * with no call, a claim with no call behind it — those on a turn a person opened — or, on any turn, a
 * promise about a later turn that nothing registered will open. Bounded: twice per turn at most across
 * the families, and the promise family once, so no reply can be sent back for ever. Logged. The
 * send-back is kept out of the durable record: the caller files the model's text as blocks so the
 * record has it, but it is not a reply (`replySince` would have delivered the wrong verdict beside the
 * corrected one).
 */

import { crossTurnPromise, guardFor, guardsEnabled, MAX_GUARD_NUDGES, nudgeFor, type GuardReason } from "./guards.ts";
import { REMINDER } from "./reminders.ts";
import { backing, routineWrittenBy, wakeKey, wakeSources, type WakeWorld } from "./wake-sources.ts";

export interface FinalText {
  personOpened: boolean;
  /** The tools this turn was offered, by name. */
  offered: readonly { name: string }[];
  toolCalls: number;
  toolNames: readonly string[];
  chinese: boolean;
}

export class TurnGuards {
  private nudges = 0;
  private pending: GuardReason | undefined;
  private promiseNudged = false;
  private routineWritten: string | undefined;
  private readonly before: ReadonlySet<string>;

  /**
   * `world` is read when the turn begins and again at each final text: what is in the second reading
   * and not the first was registered by this turn. `unheld` is told of a promise that went out with
   * nothing behind it after the turn had been sent back for it.
   */
  constructor(
    private readonly who: string,
    private readonly world: () => Omit<WakeWorld, "routineWritten">,
    private readonly unheld: (said: string) => void = () => {}
  ) {
    this.before = new Set(this.sources().map(wakeKey));
  }

  private sources() {
    return wakeSources({ ...this.world(), ...(this.routineWritten !== undefined ? { routineWritten: this.routineWritten } : {}) });
  }

  /** A tool call that succeeded: a routine it wrote is a wake source the skill list will not show until the next turn. */
  called(tool: string, input: unknown): void {
    this.routineWritten ??= routineWrittenBy(tool, input);
  }

  /** The model answered a send-back: say in the log whether it acted. */
  answered(toolUses: number): void {
    if (this.pending === undefined) return;
    console.error(`[conduct] ${this.who}: guard ${this.pending} ${toolUses > 0 ? "complied (tool calls followed)" : "ignored (answered again without a tool)"}`);
    this.pending = undefined;
  }

  /** What to send the model back with instead of ending on this text, or undefined when it may go out. */
  check(text: string, turn: FinalText): { nudge: string; forceTools: boolean } | undefined {
    // Every guard answers with a demand for a tool call, so none may fire where no tool was offered
    // (INV-761): asking a toolless context to act is how a model ends up writing the call as text.
    if (!guardsEnabled() || turn.offered.length === 0 || this.nudges >= MAX_GUARD_NUDGES || text.trim() === "") return undefined;
    const reason = guardFor(text, turn.toolCalls, turn.toolNames, {
      personOpened: turn.personOpened,
      backs: promise => backing(promise, this.sources(), this.before) !== undefined,
    });
    if (reason === undefined) return undefined;
    if (reason === "promise-without-wake") {
      // Pointed out once. Made again with nothing registered, it goes out as written and onto the
      // exception list, where a person sees it: a second send-back that changed nothing is a loop.
      if (this.promiseNudged) {
        const said = crossTurnPromise(text)?.text ?? text.trim().slice(-200);
        console.error(`[conduct] ${this.who}: still promises a later turn with no wake source: "${said.slice(0, 80)}"`);
        this.unheld(said);
        return undefined;
      }
      this.promiseNudged = true;
    }
    this.nudges += 1;
    this.pending = reason;
    console.error(`[conduct] ${this.who}: guard ${reason} fired (${this.nudges}/${MAX_GUARD_NUDGES}, ${turn.toolCalls} tool calls so far): "${text.trim().slice(0, 80)}"`);
    // Where the reminder tool waits behind the lookup pair, the send-back says how to reach it.
    const reminder = turn.offered.some(tool => tool.name === REMINDER) ? REMINDER : `UseMcpTool (tool: "${REMINDER}", arguments: {…})`;
    return {
      nudge: nudgeFor(reason, turn.chinese, text, reminder),
      // A verdict or an offer is answered with a demand for a tool call, which is what the wires can
      // carry; a trailing intent is left to the model, which already named the action; a claim without
      // a call and a promise without a wake are left to it too — the honest answer may be "not yet" or
      // "I will not come back to this by myself", which is text.
      forceTools: reason === "verdict-without-check" || reason === "offers-to-check",
    };
  }
}
