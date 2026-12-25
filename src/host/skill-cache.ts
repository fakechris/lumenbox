import { envNumber } from "../config.ts";
import { loadSkills, type OrgSkillRoot, SKILLS_DIR, type SkillsLoad, type SkillSource } from "./skills.ts";

/**
 * Skills, re-read at most every few seconds.
 *
 * A prompt is built once per turn, so without this a four-agent box makes four listings and a read
 * per skill every time anyone says anything — over a local socket that is survivable and still
 * pointless. Short rather than long, because a person who has just edited a skill in the files view
 * should see it apply on their next message, not in a minute.
 */
export class SkillCache {
  private loaded: SkillsLoad = { skills: [], problems: [], read: false };
  // Undefined distinguishes "never read" from a read at time zero.
  private attemptAt: number | undefined;
  private inFlight: Promise<void> | undefined;
  private started = 0;
  private readAt = 0;

  constructor(
    private readonly source: () => SkillSource | undefined,
    /** Further roots to search after the box's own, read at each refresh (R26). */
    private readonly roots: () => readonly string[] = () => [],
    private readonly ttlMs = envNumber("AGENTBOX_SKILL_TTL_MS", 5_000),
    private readonly now: () => number = Date.now,
    /** The box's own skills directory, read at each refresh: a box's record may change under it. */
    private readonly dir: () => string = () => SKILLS_DIR,
    /** The organisation's skills in this box, read at each refresh: undefined on a personal installation (INV-2222). */
    private readonly org: () => OrgSkillRoot | undefined = () => undefined
  ) {}

  /** What was last read. Synchronous, because prompt assembly is. */
  current(): SkillsLoad {
    return this.loaded;
  }

  async readFresh(): Promise<SkillsLoad | undefined> {
    const before = this.started;
    const loaded = await this.refresh(true);
    return this.readAt > before ? loaded : undefined;
  }

  /**
   * Re-reads if the cache is stale. Awaited by the caller before assembling a prompt.
   *
   * Concurrent calls share one read: four agents waking at once should not produce four listings of
   * the same directory.
   */
  async refresh(force = false): Promise<SkillsLoad> {
    // A read already running is joined before anything else is decided. This order is
    // the fix for a race the TTL-on-attempt change introduced on 2026-09-01: arming the
    // gate at the *start* of a read made a concurrent first caller pass the TTL check
    // and return the empty pre-read cache instead of waiting — two callers, two
    // different answers, from one refresh.
    // A forced caller (it just wrote a file) needs a read that started after it asked: a read
    // already running may have listed the directory before the write. Reads never overlap, so an
    // older one cannot publish over a newer one.
    const asked = this.started;
    while (this.inFlight !== undefined) {
      const runningStartedAfterAsk = this.started > asked;
      await this.inFlight;
      if (!force || runningStartedAfterAsk) return this.loaded;
    }
    if (force && this.started > asked) return this.loaded;
    // Gated on the last *attempt*, not the last success: a box that is down (or a fresh
    // box with no skills directory yet) used to fail the read, leave the gate unarmed,
    // and every turn and scheduler tick re-issued the listing — negative results need
    // the same TTL as positive ones, or the cache only works when nothing is wrong.
    if (!force && this.attemptAt !== undefined && this.now() - this.attemptAt < this.ttlMs) {
      return this.loaded;
    }
    const source = this.source();
    if (source === undefined) return this.loaded;

    this.started += 1;
    this.inFlight = (async () => {
      try {
        const loaded = await loadSkills(source, this.roots(), this.dir(), this.org());
        // Only replaced when the directory was actually read. A box that is restarting must not make
        // an agent believe its skills were deleted — and since the list is in the prompt, an empty
        // one reads as "you have none" rather than "we could not check".
        if (loaded.read) {
          this.loaded = loaded;
          this.readAt = this.started;
        } else if (loaded.unread !== undefined) this.loaded = { ...this.loaded, unread: loaded.unread };
      } catch {
        // Same reasoning for anything loadSkills did not catch itself.
      }
    })().finally(() => {
      // Even a synchronous error obtaining roots must clear the slot *after* assignment.
      this.inFlight = undefined;
      this.attemptAt = this.now();
    });
    await this.inFlight;
    return this.loaded;
  }
}
