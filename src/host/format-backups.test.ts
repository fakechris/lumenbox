/**
 * The copy before a home format migration holds what the migration changes and is enough to undo it;
 * the copies are kept by count and nothing else in the backups directory is touched (docs/05 §2.0, INV-2772).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HOME_FORMAT_FILE, HOME_MIGRATIONS, type HomeMigration, openHome, readFormatLedger } from "../home-format.ts";
import { backupsReport } from "./doctor-cli.ts";
import { backupBeforeFormat, FORMAT_BACKUP_MARKER, type FormatBackupMarker, openInstallationHome, planBackups, pruneFormatBackups } from "./format-backups.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** A format-2 home with a transcript the upgrade has no business copying, and the same bytes kept under a task and a conversation. */
function formatTwoHome(): { home: string; root: string; digest: string } {
  const dir = tempDir("agentbox-format-backups-"), home = join(dir, "home"), root = join(dir, "backups");
  const digest = sha("the report");
  mkdirSync(join(home, "agents", "nova"), { recursive: true });
  writeFileSync(join(home, "agents", "nova", "transcript.jsonl"), "x".repeat(200_000));
  writeFileSync(join(home, "tasks.jsonl"), "");
  for (const key of ["task-1", "sent-chat"]) {
    mkdirSync(join(home, "deliverables", key), { recursive: true });
    writeFileSync(join(home, "deliverables", key, digest), "the report");
  }
  writeFileSync(join(home, HOME_FORMAT_FILE), "2\n");
  return { home, root, digest };
}

test("format 3 copies only the deliverables, as bytes of their own, and putting them back as the marker says undoes it", () => {
  const { home, root, digest } = formatTwoHome();
  const opened = openHome({ home, appVersion: "next", now: () => new Date("2027-01-02T03:04:05Z"), backup: (stamp, scope) => backupBeforeFormat({ home, root, stamp, scope }) });
  assert.deepEqual(opened.applied, [3]);
  assert.equal(opened.backup, join(root, "2027-01-02T03-04-05-before-format-3"));
  const copy = opened.backup!;
  assert.deepEqual(readdirSync(copy).sort(), ["deliverables", FORMAT_BACKUP_MARKER], "the transcript is not in it");
  const marker = JSON.parse(readFileSync(join(copy, FORMAT_BACKUP_MARKER), "utf8")) as FormatBackupMarker;
  assert.deepEqual(marker, { home, format: 2, paths: ["deliverables"], absent: [] });
  assert.equal(readFormatLedger(home).at(-1)?.backup, copy);

  // The live store now links both entries to one blob; the copy's files are not those links.
  const live = join(home, "deliverables", "task-1", digest), copied = join(copy, "deliverables", "task-1", digest);
  assert.equal(statSync(live).nlink, 3, "two entries and the blob");
  assert.equal(statSync(copied).nlink, 1);
  assert.notEqual(statSync(copied).ino, statSync(live).ino);
  assert.equal(existsSync(join(copy, "deliverables", ".blobs")), false);

  // Undo, as docs/05 §2.0 says: each named path put back, the absent ones removed, the format written back.
  for (const relative of marker.paths!) {
    rmSync(join(home, relative), { recursive: true, force: true });
    cpSync(join(copy, relative), join(home, relative), { recursive: true });
  }
  writeFileSync(join(home, HOME_FORMAT_FILE), `${marker.format}\n`);
  assert.deepEqual(readdirSync(join(home, "deliverables")).sort(), ["sent-chat", "task-1"]);
  assert.equal(statSync(live).nlink, 1, "each entry a file of its own again, as before format 3");
  assert.equal(readFileSync(live, "utf8"), "the report");
  // And the next start runs it again.
  assert.deepEqual(openHome({ home, appVersion: "next", backup: (stamp, scope) => backupBeforeFormat({ home, root, stamp, scope }) }).applied, [3]);
});

test("every rewriting migration names what it changes, and one that names nothing has the whole home copied", () => {
  for (const migration of HOME_MIGRATIONS.filter(entry => entry.rewrites)) assert.ok((migration.backs?.length ?? 0) > 0, `format ${migration.to} names its paths`);

  const { home, root } = formatTwoHome();
  const scopes: unknown[] = [];
  const migrations: HomeMigration[] = [
    ...HOME_MIGRATIONS.slice(0, 2),
    { to: 3, name: "touches the roster", rewrites: true, backs: ["principals.json"], run: () => writeFileSync(join(home, "principals.json"), "{}") },
    { to: 4, name: "touches everything", rewrites: true, run: () => {} },
  ];
  openHome({ home, appVersion: "next", migrations, backup: (stamp, scope) => { scopes.push(scope); return backupBeforeFormat({ home, root, stamp, scope }); } });
  assert.deepEqual(scopes, [{ format: 2 }], "one copy per start, and a later migration that names nothing widens it to the whole home");
  const [copy] = readdirSync(root);
  assert.ok(existsSync(join(root, copy!, "agents", "nova", "transcript.jsonl")));
  assert.equal((JSON.parse(readFileSync(join(root, copy!, FORMAT_BACKUP_MARKER), "utf8")) as FormatBackupMarker).paths, null);

  // A path the migration creates is named absent: undoing removes it.
  const fresh = formatTwoHome();
  const absentCopy = backupBeforeFormat({ home: fresh.home, root: fresh.root, stamp: "2027-01-01T00-00-00-before-format-3", scope: { format: 2, paths: ["deliverables", "principals.json"] } });
  assert.deepEqual((JSON.parse(readFileSync(join(absentCopy, FORMAT_BACKUP_MARKER), "utf8")) as FormatBackupMarker).absent, ["principals.json"]);
  assert.throws(() => backupBeforeFormat({ home: fresh.home, root: fresh.root, stamp: "x", scope: { format: 2, paths: ["../elsewhere"] } }), /only name paths inside the home/);
});

test("several upgrades keep the newest copies and the latest upgrade's; snapshots, releases' and other homes' copies are never touched", () => {
  const { home, root } = formatTwoHome();
  const foreign = ["2026-11-30-pre-0.4.19", "apps", "2026-12-04T19-55-52", "2026-12-01T00-00-00-before-format-9-notes"];
  for (const name of foreign) {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, "file"), "kept");
  }
  // Another home's copy, by its marker; and one written before there were markers, which is this home's.
  backupBeforeFormat({ home: "/elsewhere/home", root, stamp: "2026-01-01T00-00-00-before-format-2", scope: { format: 1, paths: [] } });
  mkdirSync(join(root, "2026-02-01T00-00-00-before-format-2"));

  const migrations: HomeMigration[] = [...HOME_MIGRATIONS];
  const lines: string[] = [];
  for (let upgrade = 0; upgrade < 4; upgrade++) {
    migrations.push({ to: migrations.length + 1, name: `upgrade ${upgrade}`, rewrites: true, backs: ["deliverables"], run: () => {} });
    openHome({ home, appVersion: "next", migrations, now: () => new Date(Date.UTC(2027, 0, 1, 0, upgrade)), backup: (stamp, scope) => backupBeforeFormat({ home, root, stamp, scope }) });
    pruneFormatBackups({ home, root, keep: 2, log: line => lines.push(line) });
  }
  const left = readdirSync(root).sort();
  assert.deepEqual(left.filter(name => name.includes("2027")), ["2027-01-01T00-02-00-before-format-6", "2027-01-01T00-03-00-before-format-7"]);
  for (const name of [...foreign, "2026-01-01T00-00-00-before-format-2"]) assert.ok(left.includes(name), `${name} is not this code's to remove`);
  assert.equal(left.includes("2026-02-01T00-00-00-before-format-2"), false, "an unmarked copy by this code's name is this home's, and old");
  assert.equal(lines.length, 3);
  assert.match(lines[0]!, /^home: removing .*2026-02-01T00-00-00-before-format-2 \(0 B\)/, "said, with its size, before it goes");

  // Keep 1 still keeps the latest upgrade's, even when a newer-named copy is in the directory.
  mkdirSync(join(root, "2099-01-01T00-00-00-before-format-8"));
  const plan = planBackups({ home, root, keep: 1 });
  assert.deepEqual(plan.kept.map(entry => entry.name), ["2027-01-01T00-03-00-before-format-7", "2099-01-01T00-00-00-before-format-8"]);
  assert.deepEqual(plan.remove.map(entry => entry.name), ["2027-01-01T00-02-00-before-format-6"]);
  assert.deepEqual(plan.snapshots.map(entry => entry.name), ["2026-12-04T19-55-52"]);
  assert.equal(plan.other.length, 4);

  const report = backupsReport(home, root, 1);
  assert.match(report[0]!, /^backups: .* in /);
  assert.match(report.at(-1)!, /the next format upgrade removes 1 \(.*\): 2027-01-01T00-02-00-before-format-6$/);
  assert.deepEqual(readdirSync(root).sort(), [...left, "2099-01-01T00-00-00-before-format-8"].sort(), "doctor removes nothing");
});

test("every command's start copies to the backups directory and prunes there", t => {
  const { home, root } = formatTwoHome();
  const saved = process.env.AGENTBOX_BACKUP_DIR;
  process.env.AGENTBOX_BACKUP_DIR = root;
  t.after(() => { if (saved === undefined) delete process.env.AGENTBOX_BACKUP_DIR; else process.env.AGENTBOX_BACKUP_DIR = saved; });
  for (const minute of [1, 2, 3, 4]) mkdirSync(join(root, `2026-01-01T00-0${minute}-00-before-format-3`), { recursive: true });
  const lines: string[] = [];
  const opened = openInstallationHome(home, "next", line => lines.push(line));
  assert.deepEqual(opened.applied, [3]);
  assert.equal(readdirSync(root).length, 3, "the default keeps three");
  assert.ok(readdirSync(root).includes(opened.backup!.split("/").at(-1)!));
  assert.equal(lines.filter(line => line.startsWith("home: removing")).length, 2);
});
