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
 *   back from memory. The host's records of sites imported into them (`browser-sessions.json`) go with them.
 * - **home** — the container's own layer of the home (INV-2755): every `~/.<name>` but what the image put there
 *   (`HOME_KEPT`), so `~/.ssh`, `~/.netrc`, `~/.docker`, `~/.gitconfig`, `~/.git-credentials`, `~/.npmrc` and any
 *   tool's `~/.<name>` go without a list of them; inside what the image put there, the places a sign-in is kept
 *   (`HOME_SIGN_INS`). Cleared rather than rebuilt: docs/111 §2.3 says why.
 *
 * The hand-over marks the box (`handedFrom.clear: "pending"`), which outlives a restart and a stopped box. The clear is
 * tried at once, when the box next connects, and before any turn of an agent in it (`turnOpening`); after it the skills'
 * check lines run again, so a `signed_in:` that passed for the previous holder fails and opens a new failure episode
 * (INV-2744), and the agent offers the new holder the sign-in. One `personal-box.sign-ins-cleared` line in the
 * administration ledger says which box, from whom to whom, what each place held, and each organisation skill's answer
 * that stands from before the hand-over (who gave it, when): an answer is the box's and does not lapse (docs/111 §2.3).
 */

import type { WriteAdminAct } from "./admin-ledger.ts";
import type { BoxEntry } from "../box/boxes.ts";
import { DOCKER_HOME, skillsDir, toolsDir } from "./box-paths.ts";
import type { PersonalBoxes } from "./personal-boxes.ts";

export const CLEARED_PLACES = ["tools", "config", "browser", "home"] as const;
export type ClearedPlace = (typeof CLEARED_PLACES)[number];

/** Where the image keeps its own copy of `~/.config` (docker/box/Dockerfile, re-seeded by entrypoint.sh). */
export const IMAGE_SKEL_CONFIG = "/usr/local/share/agentbox/skel/.config";

/** Kept in `~/.config`: the box daemon's state, which belongs to the box and not to whoever holds it. */
const KEPT_IN_CONFIG = "lumenbox";

/**
 * The `~/.<name>` entries of the container's layer the image puts there (docker/box/Dockerfile, entrypoint.sh): the
 * `.config` volume (its own place above), the shell's start files, npm's cache, `.local` (programs in `bin`, `lib`) and
 * the engines' homes, whose `skills` links the image made. Every other `~/.<name>` is a person's or a tool's.
 */
export const HOME_KEPT = [".config", ".local", ".cache", ".npm", ".bashrc", ".profile", ".bash_logout", ".claude", ".pi", ".agents"] as const;

/** Inside what the image put there, where a sign-in is kept: XDG data and state (keyrings, a tool's `auth.json`), the engines' own logins. */
export const HOME_SIGN_INS = [".local/share/*", ".local/state/*", ".claude/.credentials.json", ".pi/agent/auth.json"] as const;

/**
 * The links the image makes from each engine's skills place to the box's skills (docker/box/Dockerfile, entrypoint.sh),
 * relative to the home. The clear removes `~/.config/opencode` with the rest of `~/.config`, and a link may have been
 * replaced: each is made again, pointing at the box's skills, where its engine's home is, so an agent keeps its skills
 * after a hand-over without a restart. opencode's home is made as the entrypoint makes it, always.
 */
export const ENGINE_SKILL_LINKS = [".config/opencode/skill", ".claude/skills", ".pi/agent/skills", ".agents/skills"] as const;

const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * The shell that clears a box's sign-ins, run as the box's user. Prints `held: <places>` (those that held anything)
 * and exits 0 only when, afterwards, the tool state is empty, no browser profile and no `~/.<name>` of the
 * person's is left, and opencode's skills link is back (`ENGINE_SKILL_LINKS`). The browser pattern starts `[-]-`, so it never matches the shell running it.
 */
export function clearSignInsCommand(place: { tools: string; home?: string; skel?: string; skills?: string }): string {
  const home = place.home ?? DOCKER_HOME;
  const links = ENGINE_SKILL_LINKS.map(link => `"$h"/${link}`).join(" ");
  const own = `case "\${p##*/}" in ${HOME_KEPT.join("|")}) continue;; esac; [ -e "$p" ] || [ -L "$p" ] || continue`;
  const signIns = HOME_SIGN_INS.map(path => `"$h"/${path}`).join(" ");
  return [
    `tools=${quoted(place.tools)}; cfg=${quoted(`${home}/.config`)}; skel=${quoted(place.skel ?? IMAGE_SKEL_CONFIG)}; h=${quoted(home)}; held=""`,
    `pat="[-]-user-data-dir=$cfg/box-chrome-"`,
    `pkill -f "$pat" 2>/dev/null; i=0; while pgrep -f "$pat" >/dev/null 2>&1 && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done; pkill -KILL -f "$pat" 2>/dev/null`,
    `[ -n "$(ls -A "$tools/state" 2>/dev/null)" ] && held="$held tools"; rm -rf "$tools/state" && mkdir -p "$tools/state"`,
    `b=""; for p in "$cfg"/box-chrome-* "$cfg/google-chrome" "$cfg/chromium" ${quoted(`${home}/chrome-profile`)}; do [ -e "$p" ] && b=1 && rm -rf "$p"; done; [ -n "$b" ] && held="$held browser"`,
    `c=""; for p in "$cfg"/* "$cfg"/.[!.]* "$cfg"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; n="\${p##*/}"; [ "$n" = ${KEPT_IN_CONFIG} ] && continue;`,
    `  [ -e "$skel/$n" ] || [ -L "$skel/$n" ] || c=1; rm -rf "$p"; done; [ -n "$c" ] && held="$held config"`,
    `[ -d "$skel" ] && cp -R "$skel/." "$cfg/"`,
    `d=""; for p in "$h"/.[!.]* "$h"/..?*; do ${own}; d=1; rm -rf "$p" 2>/dev/null; done`,
    `for p in ${signIns}; do [ -e "$p" ] || [ -L "$p" ] || continue; d=1; rm -rf "$p" 2>/dev/null; done; [ -n "$d" ] && held="$held home"`,
    `skills=${quoted(place.skills ?? skillsDir(undefined))}; mkdir -p "$cfg/opencode"`,
    `for l in ${links}; do [ -d "\${l%/*}" ] || continue; [ -L "$l" ] || rm -rf "$l"; ln -sfn "$skills" "$l"; done`,
    `left=""; for p in "$h"/.[!.]* "$h"/..?*; do ${own}; left=1; done; for p in ${signIns}; do [ -e "$p" ] || [ -L "$p" ] && left=1; done`,
    `echo "held:$held"; [ -z "$(ls -A "$tools/state")" ] && ! ls -d "$cfg"/box-chrome-* >/dev/null 2>&1 && [ -z "$left" ] && [ -L "$cfg/opencode/skill" ]`,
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
  /** The organisation skills' answers (`OrgSkillSetup.handedOver`): the hand-over noted once, and the answers standing from before it. */
  answers?: { handedOver(boxId: string, hand: PendingClear): readonly StandingAnswer[] };
  /** The browser profiles are gone: so are the host's records of the sites imported into them (`BrowserSessionStore.forgetBox`). */
  sites?: { forgetBox(boxId: string): void };
  log(line: string): void;
}

/** An organisation skill's yes or no in a box, as it stands: who gave it, when. */
export interface StandingAnswer { slug: string; agreed: boolean; by: string; at: string }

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
    // Written at the hand-over itself, reachable or not: from here the page shows an earlier answer as the previous holder's.
    const answers = this.deps.answers?.handedOver(boxId, pending) ?? [];
    if (client === undefined) { this.deps.log(`hand-over: ${boxId} is not reachable; its previous holder's sign-ins are cleared when it is, before any turn there`); return false; }
    const result = await client.exec(clearSignInsCommand({ tools: this.deps.tools(boxId) }), { timeoutMs: 60_000, actor: "host:hand-over" })
      .catch((error: unknown) => ({ exit_code: -1, stdout: error instanceof Error ? error.message : String(error) }));
    if (result.exit_code !== 0) { this.deps.log(`hand-over: clearing the previous holder's sign-ins in ${boxId} failed (exit ${result.exit_code}); tried again before the next turn there`); return false; }
    const held = heldPlaces(result.stdout ?? "");
    this.deps.sites?.forgetBox(boxId);
    try {
      this.deps.record({ act: "personal-box.sign-ins-cleared", by: "host", box: boxId, boxName: this.deps.boxName(boxId), from: pending.from, to: pending.to,
        items: [...CLEARED_PLACES.map(place => ({ kind: "sign-ins", title: place, outcome: held.includes(place) ? "cleared" : "nothing there" })),
          ...answers.map(answer => ({ kind: "org-skill-consent", title: answer.slug, action: answer.agreed ? "agreed" : "declined", outcome: "kept", detail: `by ${answer.by} at ${answer.at}, before the hand-over` }))] });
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
  options: Pick<HandOverClearDeps, "record" | "checked" | "answers" | "sites" | "log">): HandOverClear {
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
