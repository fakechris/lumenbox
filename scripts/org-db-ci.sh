#!/usr/bin/env bash
# All data, including PostgreSQL's Unix socket, belongs to this run.
set -euo pipefail
chrome=$1
root=$(mktemp -d)
export HOME="$root" PGHOST="$root" PGPORT=55494
export PATH="$(pg_config --bindir):$PATH"
initdb -D "$root/data" --auth-local=trust --auth-host=reject --locale=C --encoding=UTF8 >"$root/init.log"
cleanup() {
  if [ -f "$root/data/postmaster.pid" ]; then pg_ctl -D "$root/data" -m fast -w stop; fi
  rm -rf -- "$root"
}
trap cleanup EXIT
pg_ctl -D "$root/data" -l "$root/server.log" -o "-k $root -c listen_addresses='' -p $PGPORT" -w start
createuser --no-superuser --no-createdb --no-createrole recovery_operator
for name in upgrade direct transfer setup recovered; do
  if [ "$name" = recovered ]; then
    createdb -O recovery_operator "$name"
  else
    createdb "$name"
  fi
  node -e 'const host=process.env.PGHOST, name=process.argv[1];
    const user=name==="recovered" ? "recovery_operator@" : "";
    require("node:fs").writeFileSync(host+"/"+name,"postgresql://"+user+"localhost:"+process.env.PGPORT+"/"+name+"?host="+encodeURIComponent(host),{mode:0o600})' "$name"
done
# Exercise the packaged worker, not only the TypeScript entry point. A second home
# must not be able to claim the same database, even before the first member joins.
npm run build
node scripts/pack-npm.mjs --out "$root/staged"
ln -s "$PWD/node_modules" "$root/staged/node_modules"
cli() { AGENTBOX_HOME="$root/$1" node "$root/staged/dist/cli.js" org-db "${@:2}"; }
cli new setup postgres "$root/setup"
cli new validate
if cli other setup postgres "$root/setup"; then exit 1; fi
test ! -e "$root/other/organisation-db.json"
cli new status
node --experimental-transform-types scripts/org-schema-walk.mjs "$root/upgrade"
walk() { node --experimental-transform-types scripts/org-admin-walk.mjs "$chrome" "$@"; }
walk
walk "$root/direct"
walk "$root/transfer" '' '' migrate "$root/live"
# Only disposable data from the walk. Use a fresh process for every operator command.
AGENTBOX_HOME="$root/live" node "$root/staged/dist/cli.js" backup "$root/snapshots"
mkdir "$root/restored"
snapshots=("$root"/snapshots/*)
test "${#snapshots[@]}" = 1
cp -R "${snapshots[0]}/." "$root/restored/"
psql -X -v ON_ERROR_STOP=1 -d postgres -c 'ALTER DATABASE transfer ALLOW_CONNECTIONS false'
if cli live status || cli live upgrade; then exit 1; fi
cli restored validate
cli restored status
# An occupied destination must leave the recovery copy usable and the backed-up home intact.
if cli restored migrate postgres "$root/setup"; then exit 1; fi
cmp "$root/restored/organisation-db.json" "${snapshots[0]}/organisation-db.json"
cli new validate
cli restored validate
cli restored migrate postgres "$root/recovered"
cli restored validate
psql -X -v ON_ERROR_STOP=1 -d postgres -c 'ALTER DATABASE transfer ALLOW_CONNECTIONS true'
cli live validate
node scripts/org-recovery-check.mjs "$root" "${snapshots[0]}"
