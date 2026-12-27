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
for name in upgrade direct transfer setup; do
  createdb "$name"
  node -e 'const host=process.env.PGHOST, name=process.argv[1];
    require("node:fs").writeFileSync(host+"/"+name,"postgresql://localhost:"+process.env.PGPORT+"/"+name+"?host="+encodeURIComponent(host),{mode:0o600})' "$name"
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
walk "$root/transfer" '' '' migrate
