#!/usr/bin/env bash
# Dedicated, socket-only server and an unprivileged application user. No live credentials.
set -euo pipefail
umask 077
chrome=$1
root=$(mktemp -d /tmp/lumen-mysql.XXXXXXXX)
export HOME="$root"
socket="$root/mysql.sock"
pid=
cleanup() {
  if [ -n "$pid" ]; then
    kill -TERM "$pid" 2>/dev/null || true
    wait "$pid" || true
  fi
  rm -rf -- "$root"
}
trap cleanup EXIT
mysqld --no-defaults --initialize-insecure --datadir="$root/db" --log-error="$root/init.log"
mysqld --no-defaults --datadir="$root/db" --socket="$socket" --skip-networking --mysqlx=OFF \
  --pid-file="$root/server.pid" --log-error="$root/server.log" --secure-file-priv=NULL &
pid=$!
sql() { mysql --no-defaults --protocol=SOCKET --socket="$socket" -uroot -N -B -e "$1"; }
for _ in {1..100}; do
  if sql 'SELECT 1' >/dev/null 2>&1; then break; fi
  sleep .2
done
sql "CREATE USER 'fixture'@'localhost'"
for db in fresh directdb transfer recovered interrupted upgrade; do
  sql "CREATE DATABASE $db; GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, REFERENCES ON $db.* TO 'fixture'@'localhost'"
  printf 'mysql://fixture@localhost/%s?socketPath=%s\n' "$db" "$socket" > "$root/$db.uri"
done
node --experimental-transform-types scripts/org-control-upgrade.mjs "$root"
npm run build
node scripts/pack-npm.mjs --out "$root/staged"
ln -s "$PWD/node_modules" "$root/staged/node_modules"
cli() { AGENTBOX_HOME="$root/$1" node "$root/staged/dist/cli.js" org-db "${@:2}"; }
cli new setup mysql "$root/fresh.uri"
cli new validate
cli new upgrade
if cli other setup mysql "$root/fresh.uri"; then exit 1; fi
test ! -e "$root/other/organisation-db.json"
# DDL commits implicitly. Malformed legacy records must roll back all DML and leave the selector absent.
mkdir "$root/bad"
printf '%s\n' '{"principals":[{"id":"duplicate"},{"id":"duplicate"}]}' >"$root/bad/principals.json"
if cli bad migrate mysql "$root/interrupted.uri"; then exit 1; fi
test ! -e "$root/bad/organisation-db.json"
test ! -e "$root/bad/organisation-db.required"
test "$(sql 'SELECT COUNT(*) FROM interrupted.org_documents')" = 0
if cli another setup mysql "$root/interrupted.uri"; then exit 1; fi
node --experimental-transform-types scripts/org-admin-walk.mjs "$chrome" "$root/directdb.uri"
node --experimental-transform-types scripts/org-admin-walk.mjs "$chrome" "$root/transfer.uri" '' '' migrate "$root/live"
AGENTBOX_HOME="$root/live" node "$root/staged/dist/cli.js" backup "$root/backups"
snapshots=("$root"/backups/*)
test "${#snapshots[@]}" = 1
cp -R "${snapshots[0]}" "$root/restore"
mv "$root/transfer.uri" "$root/offline"
if cli live status; then exit 1; fi
cli restore validate
if cli restore migrate mysql "$root/fresh.uri"; then exit 1; fi
cmp "$root/restore/organisation-db.json" "${snapshots[0]}/organisation-db.json"
cli restore migrate mysql "$root/recovered.uri"
cli restore validate
mv "$root/offline" "$root/transfer.uri"
node --experimental-transform-types scripts/org-mysql-check.mjs "$root"
