import { databaseAt, OrgDatabase } from "./org-db.ts";
import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BoxEntry } from "../box/boxes.ts";
import { DOCKER_WORK } from "./box-paths.ts";
import { personalBoxesOf } from "./box-quota.ts";
import type { ClearedPlace, PendingClear } from "./hand-over-clear.ts";

type Status = "provisioning" | "ready" | "failed" | "deleting" | "detached" | "deleted";
export function personalBoxUsesQuota(status: Status | "interrupted"): boolean {
  return status === "provisioning" || status === "ready" || status === "deleting";
}

export interface PersonalBoxRecord {
  id: string;
  owner: string;
  request: string;
  name: string;
  displayName?: string;
  ownerName?: string;
  image?: string;
  retained?: boolean;
  tokenFile: string;
  status: Status;
  createdAt: string;
  worker?: number;
  deleteData?: boolean;
  deleteAgents?: boolean;
  deletionBy?: string;
  error?: string;
  /** Why the box is in its state, in the platform's word (ImagePullBackOff, Unschedulable) — INV-712's state_reason. */
  stateReason?: string;
  stateMessage?: string;
  stateChangedAt?: string;
  /** An Admin asked to hand this box to somebody else while its owner can still sign in: the owner agrees or declines (INV-2298). */
  transferAsked?: TransferAsk;
  /**
   * Whose box this was before a hand-over (INV-2298), and their sign-ins in it (INV-2753, `hand-over-clear.ts`): `pending`
   * until the host cleared them, then what each place held. Absent on a hand-over made before the host cleared any.
   */
  handedFrom?: { owner: string; name: string; at: string; clear?: "pending" | ClearedPlace[] };
}
export interface TransferAsk { to: string; toName: string; by: string; at: string; reason?: string }
/** What a driver found of a ready box after a server restart (INV-1692). */
export interface RecoveredBox {
  state: "running" | "restarted" | "gone" | "failed";
  /** Launched from another configuration than the one this server would launch it with now. */
  drifted: boolean;
  endpoint?: string;
  reason?: string;
  image?: string;
}
export type BoxUpgrade = {
  beforeRemove(): Promise<void>;
  verify(): Promise<string | undefined>;
};

export interface PersonalBoxDriver {
  relayEndpoint?(record: PersonalBoxRecord): string;
  /** Read live platform resources only. A name, desired manifest or healthy daemon cannot attest isolation. */
  isolatedInstance?(record: PersonalBoxRecord, endpoint: string): Promise<string | undefined>;
  upgrade?(record: PersonalBoxRecord, hooks: BoxUpgrade): Promise<import("../box/box-update.ts").UpdateResult>;
  readonly image?: string;
  /** One box's memory request as the allocator places it (`4Gi`): what starting a box asks of the cluster. Absent where the backend does not say. */
  readonly memoryRequest?: string;
  start(record: PersonalBoxRecord): Promise<string>;
  remove(record: PersonalBoxRecord, deleteData: boolean): Promise<void>;
  podStatus?(name: string): Promise<string>;
  /** Bring a ready box back after this server restarted. Docker's restart policy needs no help, so optional. */
  recover?(record: PersonalBoxRecord): Promise<RecoveredBox>;
  /**
   * After a rotation saved a new token in `record.tokenFile`: write it wherever else the platform keeps
   * the box's token for its next start (a Kubernetes Secret). Docker passes it at creation from the file, so optional.
   */
  keepToken?(record: PersonalBoxRecord): Promise<void>;
  /** Carry the installation's private sites for the browser into the platform's network rules (a Kubernetes NetworkPolicy, INV-2368). Docker has none to carry. */
  allowBrowserSites?(sites: readonly string[]): Promise<void>;
}
export class PersonalBoxStartError extends Error {
  constructor(message: string, readonly reason: string, readonly nextStep: string) {
    super(message);
    this.name = "PersonalBoxStartError";
  }
}
/** The platform's reason when a driver gave one, else the error's kind. */
function reasonOf(error: unknown): { stateReason: string; stateMessage: string } {
  const reason = (error as { reason?: unknown } | undefined)?.reason;
  return {
    stateReason: typeof reason === "string" && reason !== "" ? reason : error instanceof Error ? error.name : "Error",
    stateMessage: (error instanceof Error ? error.message : String(error)).slice(0, 500),
  };
}
interface Options {
  home: string;
  entries(): readonly BoxEntry[];
  quota(owner: string): number | undefined;
  authorize(owner: string): boolean;
  attach(entry: BoxEntry): void;
  detach(id: string): void;
  residents(id: string): number;
  removeResidents?(id: string, by: string): void;
  checkResidents?(id: string, deleting: boolean): void;
  driver: PersonalBoxDriver;
}
/** Durable reservations precede Docker effects; worker ownership outlives HTTP requests. */
type BoxDB = DatabaseSync | OrgDatabase;
export class PersonalBoxes {
  private readonly store?: OrgDatabase;
  private readonly path: string;
  private readonly locks = new Map<string, DatabaseSync>();
  private readonly active = new Map<string, Promise<PersonalBoxRecord>>();
  /** Called after a box changed hands: the host clears the previous holder's sign-ins (set by `attachHandOverClear`'s caller). */
  handedOver: (id: string) => void = () => {};
  constructor(private readonly options: Options) {
    mkdirSync(options.home, { recursive: true, mode: 0o700 });
    this.path = join(options.home, "personal-boxes.sqlite");
    this.store = databaseAt(join(options.home, ".."));
    if (this.store) return;
    this.transaction((db) => {
      if (db instanceof OrgDatabase) return;
      db.exec(
      "CREATE TABLE IF NOT EXISTS boxes (id TEXT PRIMARY KEY, owner TEXT NOT NULL, request TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(owner,request))",
      );
    });
    chmodSync(this.path, 0o600);
  }
  /** SQLite owns the live operation lock, so process death releases it even after PID reuse. */
  private openLock(id: string): DatabaseSync | undefined {
    const path = join(this.options.home, `${id}.lock.sqlite`);
    const db = new DatabaseSync(path);
    try {
      chmodSync(path, 0o600);
      db.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");
      return db;
    } catch (error) {
      db.close();
      if ((error as { errcode?: number }).errcode === 5) return;
      throw error;
    }
  }
  private running(row: PersonalBoxRecord): boolean {
    if (this.locks.has(row.id)) return true;
    const lock = this.openLock(row.id);
    if (!lock) return true;
    lock.close();
    return false;
  }
  private acquire(id: string): void {
    const lock = this.openLock(id);
    if (!lock) throw new Error("Personal box operation is still running");
    this.locks.set(id, lock);
  }
  // Lock files and deleted tombstones retain the stable deduplication namespace; never unlink a live lock.
  private release(id: string): void {
    this.locks.get(id)?.close();
    this.locks.delete(id);
  }
  private transaction<T>(action: (db: BoxDB) => T): T {
    const before = new Set(this.locks.keys());
    if (this.store) {
      const store = this.store;
      try { return store.transaction(() => action(store)); }
      catch (error) { for (const id of this.locks.keys()) if (!before.has(id)) this.release(id); throw error; }
    }
    const db = new DatabaseSync(this.path);
    try {
      db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
      try {
        const result = action(db);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        for (const id of this.locks.keys()) if (!before.has(id)) this.release(id);
        throw error;
      }
    } finally {
      db.close();
    }
  }
  private records(db: BoxDB): PersonalBoxRecord[] {
    if (db instanceof OrgDatabase) return db.query("SELECT data FROM org_boxes").map(row => JSON.parse(row.data!));
    return (db.prepare("SELECT data FROM boxes").all() as { data: string }[]).map(
      (row) => JSON.parse(row.data) as PersonalBoxRecord,
    );
  }
  private save(db: BoxDB, record: PersonalBoxRecord): void {
    if (db instanceof OrgDatabase) { db.saveBox(record.id, record.owner, record.request, JSON.stringify(record)); return; }
    db.prepare("INSERT INTO boxes VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner, request=excluded.request, data=excluded.data").run(
      record.id,
      record.owner,
      record.request,
      JSON.stringify(record),
    );
  }
  private own(db: BoxDB, owner: string, id: string): PersonalBoxRecord {
    const record = this.records(db).find((row) => row.owner === owner && row.id === id);
    if (!record) throw new Error("Personal box not found");
    return record;
  }
  private entry(record: PersonalBoxRecord, baseUrl?: string): BoxEntry {
    return {
      id: record.id,
      name: record.name,
      kind: "attached",
      members: [record.owner],
      displayFloor: 1,
      workDir: DOCKER_WORK,
      createdAt: record.createdAt,
      ...(baseUrl ? { endpoint: { baseUrl, tokenFile: record.tokenFile } } : {}),
      ...(record.image !== undefined && record.image !== "" ? { image: record.image } : {}),
    };
  }
  /** Includes durable, not-yet-attached reservations so administrator allocations see the same quota. */
  quotaEntries(): BoxEntry[] {
    return this.transaction((db) => this.combined(db));
  }
  private combined(db: BoxDB): BoxEntry[] {
    const rows = this.records(db);
    const managed = new Set(rows.map(row => row.id));
    return [
      ...this.options.entries().filter(entry => !managed.has(entry.id)),
      ...rows.filter(row => !row.retained && personalBoxUsesQuota(row.status)).map(row => this.entry(row)),
    ];
  }
  private read<T>(action: (db: BoxDB) => T): T {
    if (this.store) return action(this.store);
    const db = new DatabaseSync(this.path, { readOnly: true });
    try {
      return action(db);
    } finally {
      db.close();
    }
  }
  revision(): string {
    if (this.store) return this.store.document("boxRevision") ?? "empty";
    const stat = statSync(this.path, { bigint: true });
    return `${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}`;
  }
  /** What a rotation of this box's token calls once the token file holds the new one (docs/106 §5 R7), or nothing when the platform keeps no copy. */
  tokenKeeper(id: string): (() => Promise<void>) | undefined {
    const keep = this.options.driver.keepToken?.bind(this.options.driver);
    const record = keep === undefined ? undefined : this.read((db) => this.records(db).find((row) => row.id === id));
    return record === undefined || keep === undefined ? undefined : () => keep(record);
  }
  unavailable(): Set<string> {
    return this.read(
      (db) =>
        new Set(
          this.records(db)
            .filter((row) => row.status !== "ready")
            .map((row) => row.id),
        ),
    );
  }
  /** Only the cluster driver's own Service may receive a job route. This grants no shell or MCP privileges. */
  relayTarget(box: BoxEntry): string | undefined {
    const row = this.read(db => this.records(db).find(r => r.id === box.id));
    if (!row || row.status !== "ready" || row.retained || row.worker !== undefined || row.transferAsked ||
        box.kind !== "attached" || box.screen !== undefined || box.workDir !== DOCKER_WORK || box.createdAt !== row.createdAt ||
        box.members.length !== 1 || box.members[0] !== row.owner || box.endpoint?.tokenFile !== row.tokenFile ||
        !this.options.authorize(row.owner)) return;
    const url = this.options.driver.relayEndpoint?.(row);
    if (url && url === box.endpoint?.baseUrl) return url;
  }
  manages(id: string): boolean {
    return this.read((db) => this.records(db).some((row) => row.id === id));
  }
  /** A point-in-time observation. Recheck before dispatch, never cache across a wait or use as a grant. */
  async isolatedInstance(box: BoxEntry, principalId: string): Promise<string | undefined> {
    const driver = this.options.driver;
    const endpoint = box.endpoint?.baseUrl;
    if (!endpoint || !principalId || !driver.isolatedInstance) return;
    const current = () => {
      const row = this.read(db => this.own(db, principalId, box.id));
      if (row.status !== "ready" || row.retained || row.worker !== undefined || row.transferAsked ||
          row.handedFrom || this.running(row) || !this.options.authorize(principalId)) return;
      const entries = this.options.entries();
      const live = entries.find(entry => entry.id === row.id);
      if (!live || entries.some(entry => entry !== live &&
          (entry.id === row.id || entry.endpoint?.baseUrl === endpoint || entry.endpoint?.tokenFile === row.tokenFile))) return;
      for (const entry of [box, live]) {
        if (entry.id !== row.id || entry.kind !== "attached" || entry.screen !== undefined ||
            entry.name !== row.name || entry.workDir !== DOCKER_WORK || entry.displayFloor !== 1 ||
            entry.createdAt !== row.createdAt || entry.endpoint?.baseUrl !== endpoint || entry.endpoint.tokenFile !== row.tokenFile ||
            !Array.isArray(entry.members) || entry.members.length !== 1 || entry.members[0] !== principalId) return;
      }
      return row;
    };
    try {
      const row = current();
      if (!row) return;
      const instance = await driver.isolatedInstance(row, endpoint);
      if (instance && JSON.stringify(row) === JSON.stringify(current())) return instance;
    } catch { /* Missing evidence preserves the existing policy. */ }
    return undefined;
  }
  private listed(owner?: string) {
    return this.read(db => this.records(db)
      .filter(row => row.status !== "deleted" && (owner === undefined || (row.owner === owner && !row.retained))));
  }
  private summary(row: PersonalBoxRecord) {
    const updateImage = this.target(row);
    return {
      id: row.id,
      owner: row.owner,
      ownerName: row.ownerName,
      name: row.displayName ?? row.name,
      createdAt: row.createdAt,
      image: row.image,
      ...(updateImage ? { updateImage } : {}),
      retained: row.retained === true,
      pendingRemoval: row.status === "deleting",
      status: row.worker && !this.running(row) ? "interrupted" as const : row.status,
      error: row.error,
      ...(row.stateReason !== undefined ? { stateReason: row.stateReason } : {}),
      dataRetained: row.status === "detached" || row.status === "failed",
      ...(row.transferAsked !== undefined ? { transferAsked: row.transferAsked } : {}),
      ...(row.handedFrom !== undefined ? { handedFrom: row.handedFrom } : {}),
    };
  }
  list(owner: string) { return this.listed(owner).map(row => this.summary(row)); }
  /** Whether this person was ever given a personal box, deleted ones included (INV-2203). */
  known(owner: string): boolean { return this.read(db => this.records(db).some(row => row.owner === owner)); }
  /** One box's memory request, as the driver places it; undefined where the backend does not say. */
  memoryRequest(): string | undefined { return this.options.driver.memoryRequest; }
  /** The request id a box was made under: how the box an installation made for a member is told from one they made by hand (INV-2220). */
  requestOf(id: string): string | undefined { return this.read(db => this.records(db).find(row => row.id === id)?.request); }
  checkMemberRemoval(owner: string): void {
    if (this.listed(owner).some(row => row.status === "provisioning" || row.status === "deleting" || this.running(row)))
      throw new Error("Finish the pending computer operation before removing this person.");
  }
  inventory() { return this.listed().map(row => this.summary(row)); }
  names(): Map<string, string> {
    return this.read(db => new Map(this.records(db).filter(row => row.status !== "deleted").map(row => [row.id, row.displayName ?? row.name])));
  }

  rename(owner: string, id: string, name: string): void {
    const displayName = this.validName(name);
    this.transaction(db => {
      const row = this.own(db, owner, id);
      if (row.retained || row.status === "deleted" || this.running(row)) throw new Error("Personal box is not available to rename");
      this.save(db, { ...row, displayName });
    });
  }
  private validName(name: string): string {
    const value = name.trim();
    if (!value || value.length > 100 || /\p{Cc}/u.test(value)) throw new Error("Enter a computer name between 1 and 100 characters");
    return value;
  }
  private allowed(owner: string): void {
    if (!this.options.authorize(owner)) throw new Error("Personal box permission revoked");
  }
  async listWithPodStatus(owner?: string) {
    const status = this.options.driver.podStatus?.bind(this.options.driver);
    return Promise.all(this.listed(owner).map(async row => ({
      ...this.summary(row), ...(status ? { podStatus: await status(row.name).catch(() => "Unavailable") } : {}),
    })));
  }
  private reserve(db: BoxDB, row: PersonalBoxRecord): void {
    this.allowed(row.owner);
    const quota = this.options.quota(row.owner);
    const held = personalBoxesOf(this.combined(db), row.owner).filter((entry) => entry.id !== row.id).length;
    if (quota !== undefined && held >= quota) throw new Error("Personal box quota reached");
    row.status = "provisioning";
    row.worker = process.pid;
    delete row.error;
    this.save(db, row);
  }
  async create(
    owner: string,
    request: string,
    stillAuthorized: () => boolean = () => true,
    details?: { name?: string; ownerName: string },
  ): Promise<PersonalBoxRecord> {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(request)) throw new Error("A request ID is required");
    let created = false;
    const row = this.transaction((db) => {
      this.allowed(owner);
      const existing = this.records(db).find((r) => r.owner === owner && r.request === request);
      if (existing) return existing;
      const id = `box_${randomUUID()}`,
        name = `personal-${id.slice(4)}`;
      const tokenFile = join(this.options.home, `${id}.token`);
      const record: PersonalBoxRecord = {
        id,
        owner,
        request,
        name,
        tokenFile,
        status: "provisioning",
        createdAt: new Date().toISOString(),
        ...(details ? { ownerName: details.ownerName } : {}),
        ...(details?.name !== undefined ? { displayName: this.validName(details.name) } : {}),
        ...(this.options.driver.image !== undefined ? { image: this.options.driver.image } : {}),
      };
      this.reserve(db, record);
      created = true;
      writeFileSync(tokenFile, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
      this.acquire(record.id);
      return record;
    });
    if (this.active.has(row.id)) return this.active.get(row.id)!;
    if (!created) return row;
    return this.start(row, stillAuthorized);
  }
  private target(row: PersonalBoxRecord) {
    const { driver } = this.options;
    if (!driver.upgrade || row.status !== "ready" || row.retained || !row.image || !driver.image || row.image === driver.image) return;
    const version = (image: string) => /:(?:v)?(\d+\.\d+\.\d+)(?:@.*)?$/.exec(image)?.[1];
    const from = version(row.image), to = version(driver.image);
    if (from && to && from.localeCompare(to, "en", { numeric: true }) > 0) return;
    return driver.image;
  }

  /** An upgrade keeps the existing allocation, endpoint and residents. The same
   * cross-process lock protects removal, transfer, restart and rollback. */
  async upgrade(owner: string, id: string, from: string, target: string, hooks: BoxUpgrade) {
    const driver = this.options.driver;
    const row = this.transaction(db => {
      const current = this.own(db, owner, id);
      if (!target || this.target(current) !== target || current.image !== from) throw new Error("Refresh the sandbox and review the images again.");
      this.acquire(id);
      return current;
    });
    let replacing = false;
    try {
      const result = await driver.upgrade!(row, {
        beforeRemove: async () => {
          await hooks.beforeRemove();
          this.options.checkResidents?.(id, false);
          this.transaction(db => {
            const current = this.own(db, owner, id);
            if (this.target(current) !== target || current.image !== from) throw new Error("Sandbox changed before update.");
            current.worker = process.pid;
            current.status = "provisioning";
            this.save(db, current);
          });
          replacing = true;
        },
        verify: hooks.verify,
      });
      if (!replacing) throw new Error(result.detail);
      this.transaction(db => {
        const current = this.own(db, owner, id);
        delete current.worker;
        if (result.outcome === "updated" || result.outcome === "rolled_back") {
          current.status = "ready";
          current.image = result.outcome === "updated" ? target : from;
          delete current.error;
          delete current.stateReason;
        } else {
          current.status = "failed";
          current.error = "Could not verify the sandbox after updating. Data is preserved. Retry recovery.";
        }
        this.save(db, current);
      });
      return result.outcome;
    } finally { this.release(id); }
  }

  async retry(
    owner: string,
    id: string,
    stillAuthorized: () => boolean = () => true,
    cleanupRetained = false,
  ): Promise<PersonalBoxRecord> {
    let acquired = false;
    const row = this.transaction((db) => {
      const record = this.own(db, owner, id);
      if (record.retained && !(cleanupRetained && record.status === "deleting")) throw new Error("An administrator must assign this retained computer before restoring it");
      if (record.status !== "deleting") this.allowed(owner);
      if (record.status === "deleted") throw new Error("Personal box not found");
      if (this.running(record)) return record;
      if (record.status === "ready") return record;
      acquired = true;
      if (record.status === "deleting" && record.deleteData && this.options.residents(id) && !record.deleteAgents)
        throw new Error("Remove agents from this box first");
      this.acquire(record.id);
      if (record.status === "deleting") {
        record.worker = process.pid;
        this.save(db, record);
        return record;
      }
      this.reserve(db, record);
      return record;
    });
    if (this.active.has(row.id)) return this.active.get(row.id)!;
    if (!acquired) return row;
    return row.status === "deleting" ? this.finishRemoval(row) : this.start(row, stillAuthorized);
  }
  private start(row: PersonalBoxRecord, stillAuthorized: () => boolean): Promise<PersonalBoxRecord> {
    const pending = this.active.get(row.id);
    if (pending) return pending;
    const operation = (async () => {
      try {
        const endpoint = await this.options.driver.start(row);
        this.transaction((db) => {
          const current = this.own(db, row.owner, row.id);
          if (!stillAuthorized()) throw new Error("Personal box permission revoked");
          this.reserve(db, current); // Recheck permission and quota after the external effect.
          const existing = this.options.entries().find((entry) => entry.id === row.id);
          if (
            existing &&
            (existing.members === "everyone" ||
              (existing.members.length !== 0 && (existing.members.length !== 1 || existing.members[0] !== row.owner)))
          )
            throw new Error("Personal box membership changed");
          this.options.attach(this.entry(row, endpoint));
          current.status = "ready";
          if (this.options.driver.image !== undefined) current.image = this.options.driver.image;
          delete current.worker;
          this.save(db, current);
          Object.assign(row, current);
          delete row.worker;
        });
      } catch (error) {
        Object.assign(row, reasonOf(error), { stateChangedAt: new Date().toISOString() });
        const detail = error instanceof PersonalBoxStartError
          ? `${error.reason}: ${row.stateMessage}. ${error.nextStep}`
          : undefined;
        this.transaction((db) => {
          row.status = "deleting";
          row.deleteData = false;
          this.save(db, row);
        });
        try {
          this.detach(row);
          await this.options.driver.remove(row, false);
          this.transaction((db) => {
            row.status = "failed";
            delete row.worker;
            row.error = detail ?? `Start failed or permission changed (${row.stateReason}). Retry or remove the box; retained data is preserved.`;
            this.save(db, row);
          });
        } catch {
          this.transaction((db) => {
            row.status = "deleting";
            row.deleteData = false;
            delete row.worker;
            row.error = [detail, "Cleanup incomplete. Retry cleanup before allocating another box."].filter(Boolean).join(" ");
            this.save(db, row);
          });
        }
      }
      return row;
    })();
    this.active.set(row.id, operation);
    void operation
      .finally(() => {
        this.release(row.id);
        this.active.delete(row.id);
      })
      .catch(() => {});
    return operation;
  }
  async remove(owner: string, id: string, deleteData: boolean, disposition?: { by?: string; ownerName?: string; deleteAgents?: boolean }): Promise<PersonalBoxRecord> {
    const row = this.transaction((db) => {
      const record = this.own(db, owner, id);
      if (record.retained && !disposition) throw new Error("Personal box not found");
      if (record.status === "deleted") return record;
      if (this.running(record)) throw new Error("Personal box operation is still running");
      if (record.status === "deleting" && record.deleteData !== deleteData)
        throw new Error("Retry the pending cleanup before changing data retention.");
      if (this.options.residents(id) && !disposition) throw new Error("Remove agents from this box first");
      if (deleteData && this.options.residents(id) && !disposition?.deleteAgents) throw new Error("Confirm deletion of the agents on this computer");
      this.options.checkResidents?.(id, deleteData);
      this.acquire(record.id);
      if (disposition?.ownerName !== undefined) {
        record.ownerName = disposition.ownerName;
        record.retained = true;
      }
      record.status = "deleting";
      record.deleteData = deleteData;
      if (disposition?.deleteAgents && !record.deletionBy) record.deletionBy = disposition.by ?? owner;
      record.deleteAgents = disposition?.deleteAgents === true || record.deleteAgents === true;
      record.worker = process.pid;
      this.save(db, record);
      return record;
    });
    return row.status === "deleted" ? row : this.finishRemoval(row);
  }
  /**
   * After this server restarted: ask the driver about every ready box, one at a time and under
   * its operation lock. A box whose objects are gone is marked failed with the reason, not
   * detached behind anyone's back; a drifted one is reported, not rebuilt (INV-712).
   */
  async recover(log: (line: string) => void): Promise<void> {
    const driver = this.options.driver;
    if (driver.recover === undefined) return;
    const ready = this.read((db) => this.records(db).filter((row) => row.status === "ready"));
    for (const row of ready) {
      if (this.running(row)) continue;
      this.acquire(row.id);
      try {
        const found = await driver.recover(row);
        log(`personal box ${row.name}: ${found.state}${found.drifted ? " (drifted: launched from another configuration)" : ""}`);
        if (found.endpoint !== undefined) {
          const entry = this.options.entries().find((e) => e.id === row.id);
          if (entry && entry.endpoint?.baseUrl !== found.endpoint) this.options.attach(this.entry(row, found.endpoint));
        }
        if (found.image !== undefined || found.state === "gone" || found.state === "failed")
          this.transaction((db) => {
            const current = this.own(db, row.owner, row.id);
            if (found.image !== undefined) current.image = found.image;
            if (found.state === "gone" || found.state === "failed") Object.assign(current, { status: "failed", stateReason: found.reason ?? "Gone", stateChangedAt: new Date().toISOString(),
              error: `The box did not come back after a restart (${found.reason ?? "Gone"}). Retry or remove the box.` });
            this.save(db, current);
          });
      } catch (error) {
        log(`personal box ${row.name}: recovery failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        this.release(row.id);
      }
    }
  }
  cleanupList(): Array<{ id: string; owner: string; name: string; status: Status }> {
    return this.transaction((db) =>
      this.records(db)
        .filter((row) => row.status !== "deleted")
        .map(({ id, owner, name, status }) => ({ id, owner, name, status })),
    );
  }
  async cleanup(id: string, deleteData: boolean): Promise<void> {
    const row = this.transaction((db) => this.records(db).find((row) => row.id === id));
    if (!row) throw new Error("Personal box not found");
    const result = await this.remove(row.owner, id, deleteData);
    if (result.error) throw new Error(result.error);
  }
  transfer(id: string, owner: string, ownerName: string): void {
    this.transaction(db => {
      const row = this.records(db).find(record => record.id === id && record.status !== "deleted");
      if (!row) throw new Error("Personal box not found");
      if (this.running(row) || row.status === "deleting") throw new Error("Finish the pending box operation before transferring");
      this.allowed(owner);
      const quota = this.options.quota(owner);
      const held = personalBoxesOf(this.combined(db), owner).filter(entry => entry.id !== id).length;
      if (personalBoxUsesQuota(row.status) && quota !== undefined && held >= quota) throw new Error("The recipient has no personal box quota available");
      if (this.options.entries().some(entry => entry.id === id)) this.options.attach({ ...this.entry(row), members: [owner] });
      const { transferAsked: _asked, ...rest } = row;
      this.save(db, { ...rest, owner, ownerName, retained: false, request: `transfer-${randomUUID()}`,
        ...(row.owner !== owner ? { handedFrom: { owner: row.owner, name: row.ownerName ?? row.owner, at: new Date().toISOString(), clear: "pending" as const } } : {}) });
    });
    this.handedOver(id);
  }
  /** A hand-over whose previous holder's sign-ins are still in the box (INV-2753). */
  signInsToClear(id: string): PendingClear | undefined {
    const row = this.read(db => this.records(db).find(record => record.id === id && record.status !== "deleted"));
    return row?.handedFrom?.clear === "pending" ? { from: row.handedFrom.owner, to: row.owner, at: row.handedFrom.at } : undefined;
  }
  /** The clear of the hand-over made `at` is done; a later hand-over made meanwhile still waits for its own. */
  signInsCleared(id: string, held: ClearedPlace[], at: string): void {
    this.transaction(db => {
      const row = this.records(db).find(record => record.id === id);
      if (row?.handedFrom?.clear === "pending" && row.handedFrom.at === at) this.save(db, { ...row, handedFrom: { ...row.handedFrom, clear: held } });
    });
  }
  /** Records an Admin's request to hand the box over; replaces an earlier one. Nothing changes hands until the owner agrees. */
  askTransfer(id: string, ask: TransferAsk): void {
    this.transaction(db => {
      const row = this.records(db).find(record => record.id === id && record.status !== "deleted");
      if (!row) throw new Error("Personal box not found");
      this.save(db, { ...row, transferAsked: ask });
    });
  }
  /** The owner's answer: the request is taken off the box either way, and returned so the caller can act on a yes. */
  answerTransfer(owner: string, id: string): TransferAsk | undefined {
    return this.transaction(db => {
      const { transferAsked, ...row } = this.own(db, owner, id);
      if (transferAsked !== undefined) this.save(db, row);
      return transferAsked;
    });
  }
  private detach(row: PersonalBoxRecord): void {
    if (this.options.residents(row.id)) throw new Error("Remove agents from this box first");
    if (this.options.entries().some((entry) => entry.id === row.id)) this.options.detach(row.id);
  }
  private finishRemoval(row: PersonalBoxRecord): Promise<PersonalBoxRecord> {
    const operation = (async () => {
      try {
        if (row.deleteAgents && row.deleteData) {
          this.options.checkResidents?.(row.id, true);
          this.options.removeResidents?.(row.id, row.deletionBy ?? "host");
        }
        if (row.deleteData && this.options.residents(row.id)) throw new Error("Remove agents from this box first");
        if (!this.options.residents(row.id)) this.detach(row);
        else if (this.options.entries().some(entry => entry.id === row.id)) this.options.attach({ ...this.entry(row), members: [] });
        await this.options.driver.remove(row, row.deleteData === true);
        if (row.deleteData) rmSync(row.tokenFile, { force: true });
        row.status = row.deleteData ? "deleted" : "detached";
        delete row.error;
      } catch {
        row.error = "Cleanup incomplete. Retry cleanup.";
      }
      delete row.worker;
      this.transaction((db) => this.save(db, row));
      return row;
    })();
    this.active.set(row.id, operation);
    void operation
      .finally(() => {
        this.release(row.id);
        this.active.delete(row.id);
      })
      .catch(() => {});
    return operation;
  }
}
