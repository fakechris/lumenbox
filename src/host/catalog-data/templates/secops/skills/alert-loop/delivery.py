"""Cooperative notification journal for one Box. This never grants permission."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import uuid

DB = Path(os.environ.get("ALERT_LOOP_DB", "/home/box/work/alert-loop/delivery.sqlite3")).resolve()


def emit(row):
    print(json.dumps(row, ensure_ascii=False), flush=True)


def connect():
    DB.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB, timeout=10, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA synchronous=FULL")
    db.executescript("""
        CREATE TABLE IF NOT EXISTS attempts(
          attempt TEXT PRIMARY KEY, revision TEXT NOT NULL, keys TEXT NOT NULL,
          reserved TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          status TEXT NOT NULL DEFAULT 'pending', checked TEXT, evidence TEXT
        );
        CREATE TABLE IF NOT EXISTS latest(key TEXT PRIMARY KEY, attempt TEXT NOT NULL);
    """)
    return db


def describe(row):
    return {**dict(row), "keys": json.loads(row["keys"])}


def lookup(db, key):
    row = db.execute("SELECT a.* FROM latest l JOIN attempts a ON a.attempt=l.attempt WHERE l.key=?", (key,)).fetchone()
    return describe(row) if row else {"status": "new", "keys": [key]}


def lock_path(attempt):
    return DB.with_name(DB.name + "." + str(uuid.UUID(attempt)) + ".lock")


def send(db, args):
    if not args.command or args.command[0] != "--" or len(args.command) < 2:
        raise ValueError("supply -- PROGRAM [ARGS...]")
    keys = args.key
    if any(not k.strip() or k.strip() != k for k in keys) or len(set(keys)) != len(keys):
        raise ValueError("supply distinct, nonempty stable keys without surrounding whitespace")
    payload = args.payload.read_bytes()
    revision = hashlib.sha256(payload).hexdigest()
    attempt = str(uuid.uuid4())
    # Serialize the reservation only. A slow sender must not stop unrelated keys.
    db.execute("BEGIN IMMEDIATE")
    for key in keys:
        previous = lookup(db, key)
        if previous["status"] not in ("new", "not-delivered"):
            db.rollback()
            emit(previous)
            return 3
    with lock_path(attempt).open("xb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        db.execute("INSERT INTO attempts(attempt, revision, keys) VALUES (?, ?, ?)", (attempt, revision, json.dumps(keys)))
        db.executemany("INSERT OR REPLACE INTO latest(key, attempt) VALUES (?, ?)", [(k, attempt) for k in keys])
        db.commit()
        db.close()
        # The child gets the bytes we hashed. Neither its text nor its exit code is a receipt.
        result = subprocess.run(args.command[1:], input=payload, pass_fds=(lock.fileno(),))
        return result.returncode if result.returncode >= 0 else 128 - result.returncode


def verify(db, args):
    if not args.evidence.strip():
        raise ValueError("missing independent evidence reference")
    path = lock_path(args.attempt)
    previous = db.execute("SELECT status, revision FROM attempts WHERE attempt=?", (args.attempt,)).fetchone()
    if not previous or previous["status"] != "pending" or previous["revision"] != args.revision:
        raise ValueError("attempt closed or revision mismatch")
    # A backup can restore the journal without ephemeral lock files.
    with path.open("ab") as lock:
        # Never release a key while this wrapper (or a sender inheriting its fd) is still active.
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        db.execute("BEGIN IMMEDIATE")
        changed = db.execute("""UPDATE attempts SET status=?, evidence=?, checked=CURRENT_TIMESTAMP
            WHERE attempt=? AND revision=? AND status='pending'""",
            (args.outcome, args.evidence, args.attempt, args.revision))
        if changed.rowcount != 1:
            raise ValueError("attempt closed or revision mismatch")
        row = db.execute("SELECT * FROM attempts WHERE attempt=?", (args.attempt,)).fetchone()
        db.commit()
        path.unlink()
        emit(describe(row))
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    launch = sub.add_parser("send")
    launch.add_argument("--key", required=True, action="append")
    launch.add_argument("--payload", required=True, type=Path)
    launch.add_argument("command", nargs=argparse.REMAINDER)
    sub.add_parser("status").add_argument("--key", required=True)
    sub.add_parser("pending")
    check = sub.add_parser("verify")
    check.add_argument("--attempt", required=True)
    check.add_argument("--revision", required=True)
    check.add_argument("--outcome", required=True, choices=("sent", "not-delivered"))
    check.add_argument("--evidence", required=True)
    args = parser.parse_args()
    db = connect()
    if args.action == "send":
        return send(db, args)
    if args.action == "verify":
        return verify(db, args)
    if args.action == "status":
        emit(lookup(db, args.key))
    else:
        for row in db.execute("SELECT * FROM attempts WHERE status='pending' ORDER BY rowid"):
            emit(describe(row))
    return 0


if __name__ == "__main__":
    os.umask(0o077)
    try:
        sys.exit(main())
    except (OSError, ValueError, sqlite3.Error) as error:
        print("Delivery journal or launch error:", error, file=sys.stderr)
        sys.exit(2)
