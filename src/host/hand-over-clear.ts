/**
 * A box that changes hands loses its previous holder's outside sign-ins (INV-2753, docs/123 §4, docs/111 §2.3).
 *
 * A hand-over (`PersonalBoxes.transfer`) moves a box whole: its files, agents, memory and routines stay. What was
 * personal to the person who held it — their sign-ins to outside services — is cleared by the host before the new
 * holder's agents next work there, so nobody acts as the previous holder by accident. Three places hold them in a box:
 *
 * - **tools** — each skill's tool state, `$LUMENBOX_TOOLS/state/<slug>` on the work volume (docs/93 §2a). The programs
 *   in `$LUMENBOX_TOOLS/bin` stay: a tool installed is the box's, a sign-in to it is a person's.
 * - **config** — the `~/.config` volume, except what is not the person's: the box daemon's own state (`lumenbox/`, its
 *   token) and what the image owns (the skel it re-seeds at every start: desktop launchers, file-manager and dock
 *   settings), which is copied back. Everything else goes, because a tool following XDG keeps its sign-in there under a
 *   directory of its own name (`gh/hosts.yml`, `dws/`, `git/config` naming who commits) and no list of tools is ever
 *   complete; a person's tool settings in there go with it, as they were that person's too.
 * - **browser** — the browser profiles: one per desktop, `~/.config/box-chrome-<n>` (`box-chrome`), and the profiles
 *   `box-chrome` seeds a fresh one from. Each running browser on them is stopped first, or it would write its cookies
 *   back from memory.
 *
 * The hand-over marks the box (`handedFrom.clear: "pending"`), which outlives a restart and a stopped box. The clear is
 * tried at once, when the box next connects, and before any turn of an agent in it (`turnOpening`); after it the skills'
 * check lines run again, so a `signed_in:` that passed for the previous holder fails and opens a new failure episode
 * (INV-2744), and the agent offers the new holder the sign-in. One `personal-box.sign-ins-cleared` line in the
 * administration ledger says which box, from whom to whom, and what each place held; `audit export` carries it.
 */

import type { WriteAdminAct } from "./admin-ledger.ts";
import type { BoxEntry } from "../box/boxes.ts";
import { DOCKER_HOME, toolsDir } from "./box-paths.ts";
import type { PersonalBoxes } from "./personal-boxes.ts";

export const CLEARED_PLACES = ["tools", "config", "browser"] as const;
export type ClearedPlace = (typeof CLEARED_PLACES)[number];

/** Where the image keeps its own copy of `~/.config` (docker/box/Dockerfile, re-seeded by entrypoint.sh). */
export const IMAGE_SKEL_CONFIG = "/usr/local/share/agentbox/skel/.config";

/** Kept in `~/.config`: the box daemon's state, which belongs to the box and not to whoever holds it. */
const KEPT_IN_CONFIG = "lumenbox";

const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * The shell that clears a box's sign-ins, run as the box's user. Prints `held: <places>` (those that held anything)
 * and exits 0 only when, afterwards, the tool state is empty and no browser profile is left.
 * The browser pattern starts `[-]-`, so it never matches the shell running it.
 */
export function clearSignInsCommand(place: { tools: string; home?: string; skel?: string }): string {
  const home = place.home ?? DOCKER_HOME;
  return [
    `tools=${quoted(place.tools)}; cfg=${quoted(`${home}/.config`)}; skel=${quoted(place.skel ?? IMAGE_SKEL_CONFIG)}; held=""`,
    `pat="[-]-user-data-dir=$cfg/box-chrome-"`,
    `pkill -f "$pat" 2>/dev/null; i=0; while pgrep -f "$pat" >/dev/null 2>&1 && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done; pkill -KILL -f "$pat" 2>/dev/null`,
    `[ -n "$(ls -A "$tools/state" 2>/dev/null)" ] && held="$held tools"; rm -rf "$tools/state" && mkdir -p "$tools/state"`,
    `b=""; for p in "$cfg"/box-chrome-* "$cfg/google-chrome" "$cfg/chromium" ${quoted(`${home}/chrome-profile`)}; do [ -e "$p" ] && b=1 && rm -rf "$p"; done; [ -n "$b" ] && held="$held browser"`,
    `c=""; for p in "$cfg"/* "$cfg"/.[!.]* "$cfg"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; n="\${p##*/}"; [ "$n" = ${KEPT_IN_CONFIG} ] && continue;`,
    `  [ -e "$skel/$n" ] || [ -L "$skel/$n" ] || c=1; rm -rf "$p"; done; [ -n "$c" ] && held="$held config"`,
    `[ -d "$skel" ] && cp -R "$skel/." "$cfg/"`,
    `echo "held:$held"; [ -z "$(ls -A "$tools/state")" ] && ! ls -d "$cfg"/box-chrome-* >/dev/null 2>&1`,
  ].join("\n");
}

/** What the box held of each place, from the command's output. */
export function heldPlaces(stdout: string): ClearedPlace[] {
  const line = /held:([^\n]*)/.exec(stdout)?.[1] ?? "";
  return CLEARED_PLACES.filter(place => line.split(/\s+/).includes(place));
}

/** A hand-over whose sign-ins are not cleared yet; `at` tells it from a later one. */
export interface PendingClear { from: string; to: string; at: string }

export interface HandOverClearDeps {
  pending(boxId: string): PendingClear | undefined;
  /** The clear of the hand-over made `at` finished: the box no longer waits for it, and what each place held is kept for the page. */
  cleared(boxId: string, held: ClearedPlace[], at: string): void;
  client(boxId: string): { exec(command: string, options?: { timeoutMs?: number; actor?: string }): Promise<{ exit_code: number; stdout?: string }> } | undefined;
  /** The box's tools directory (`toolsDir`). */
  tools(boxId: string): string;
  boxName(boxId: string): string;
  record: WriteAdminAct;
  /** After a clear: the skills' check lines run again, so what is owed now is known before the turn's prompt. */
  checked?(boxId: string): Promise<void>;
  log(line: string): void;
}

export class HandOverClear {
  private readonly running = new Map<string, Promise<boolean>>();
  constructor(private readonly deps: HandOverClearDeps) {}

  /** Clears the box when a hand-over is waiting on it. True when nothing waits any more; never throws. One at a time per box. */
  settle(boxId: string): Promise<boolean> {
    if (this.deps.pending(boxId) === undefined) return Promise.resolve(true);
    const running = this.running.get(boxId);
    if (running !== undefined) return running;
    const work = this.clear(boxId).finally(() => this.running.delete(boxId));
    this.running.set(boxId, work);
    return work;
  }

  private async clear(boxId: string): Promise<boolean> {
    const pending = this.deps.pending(boxId), client = this.deps.client(boxId);
    if (pending === undefined) return true;
    if (client === undefined) { this.deps.log(`hand-over: ${boxId} is not reachable; its previous holder's sign-ins are cleared when it is, before any turn there`); return false; }
    const result = await client.exec(clearSignInsCommand({ tools: this.deps.tools(boxId) }), { timeoutMs: 60_000, actor: "host:hand-over" })
      .catch((error: unknown) => ({ exit_code: -1, stdout: error instanceof Error ? error.message : String(error) }));
    if (result.exit_code !== 0) { this.deps.log(`hand-over: clearing the previous holder's sign-ins in ${boxId} failed (exit ${result.exit_code}); tried again before the next turn there`); return false; }
    const held = heldPlaces(result.stdout ?? "");
    try {
      this.deps.record({ act: "personal-box.sign-ins-cleared", by: "host", box: boxId, boxName: this.deps.boxName(boxId), from: pending.from, to: pending.to,
        items: CLEARED_PLACES.map(place => ({ kind: "sign-ins", title: place, outcome: held.includes(place) ? "cleared" : "nothing there" })) });
    } catch (error) { this.deps.log(`hand-over: the ledger line for ${boxId} could not be written: ${error instanceof Error ? error.message : String(error)}`); }
    this.deps.cleared(boxId, held, pending.at);
    this.deps.log(`hand-over: cleared ${held.join(", ") || "nothing"} of ${pending.from}'s sign-ins in ${boxId}`);
    await this.deps.checked?.(boxId).catch(() => undefined);
    return true;
  }
}

/** Just enough of the orchestrator to put the clear before a turn and after a box connects. */
export interface HandOverHost<Inbound> {
  turnOpening: (agentId: string, inbound: readonly Inbound[]) => Promise<void>;
  boxConnected: (boxId: string) => void;
  registry: { tryGet(agentId: string): unknown; boxOf(agentId: string): { id: string }; boxById(boxId: string): BoxEntry | undefined };
  boxClientById(boxId: string): ReturnType<HandOverClearDeps["client"]>;
}

/** The server's one call: the personal boxes' hand-overs cleared in this host's boxes, written to the administration ledger. */
export function startHandOverClear<Inbound>(host: HandOverHost<Inbound>, boxes: Pick<PersonalBoxes, "signInsToClear" | "signInsCleared" | "names" | "handedOver">,
  options: Pick<HandOverClearDeps, "record" | "checked" | "log">): HandOverClear {
  const clear = new HandOverClear({
    ...options, pending: id => boxes.signInsToClear(id), cleared: (id, held, at) => boxes.signInsCleared(id, held, at),
    client: id => host.boxClientById(id), tools: id => toolsDir(host.registry.boxById(id)), boxName: id => boxes.names().get(id) ?? id,
  });
  boxes.handedOver = id => { void clear.settle(id); };
  attachHandOverClear(host, clear);
  return clear;
}

/** Puts the clear in front of the host's own hooks: a box handed over is cleared before its first turn and before its checks. */
export function attachHandOverClear<Inbound>(host: HandOverHost<Inbound>, clear: HandOverClear): void {
  const opening = host.turnOpening, connected = host.boxConnected;
  host.turnOpening = async (agentId, inbound) => {
    if (host.registry.tryGet(agentId) !== undefined) await clear.settle(host.registry.boxOf(agentId).id);
    await opening(agentId, inbound);
  };
  host.boxConnected = boxId => { void clear.settle(boxId).finally(() => connected(boxId)); };
}
