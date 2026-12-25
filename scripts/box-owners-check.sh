#!/usr/bin/env bash
# What root leaves in the workspace goes back to box, on a real image with its real entrypoint (INV-3571).
# Usage: scripts/box-owners-check.sh <image>. Three containers of its own (--rm), no network, nothing mounted.
set -euo pipefail
image="${1:?supply a Box image}"
fix="owners-fix-$$" report="owners-report-$$" empty="owners-empty-$$"
trap 'docker stop -t 3 "$fix" "$report" "$empty" >/dev/null 2>&1 || true' EXIT
start() { docker run -d --rm --name "$1" --network none -e BOXD_TOKEN=owners-check-only -e BOX_WORKSPACE_OWNERS_SECONDS=2 -e BOX_WORKSPACE_OWNERS="$2" "$image" >/dev/null; }
root() { docker exec -i -u root "$1" bash -euc "umask 022; $2"; }
box() { docker exec -i -u box -w /home/box/work "$1" bash -euc "umask 022; $2"; }
fail() { echo "FAILED $1"; docker logs "$fix" 2>&1 | tail -20; exit 1; }
want() { [[ "$2" == "$3" ]] || fail "$1: wanted '$3', got '$2'"; echo "ok $1"; }
owner() { root "$1" "stat -c '%U %a' /home/box/work/$2"; }

start "$fix" fix & start "$report" report & start "$empty" "" & wait
for name in "$fix" "$report" "$empty"; do
  for _ in $(seq 60); do docker exec "$name" curl -fsS http://127.0.0.1:1337/health >/dev/null 2>&1 && break; sleep 0.5; done
  docker exec "$name" curl -fsS http://127.0.0.1:1337/health >/dev/null || fail "boxd did not start in $name"
done

# With the sweep stopped, what is seen is the end of the sudo session itself. The sweep is the shell whose child sleeps.
sweep=$(root "$fix" 'for _ in $(seq 40); do p=$(pgrep -f "^sleep 2$" | head -1) && break; sleep 0.1; done; ps -o ppid= -p "$p" | tr -d " "')
root "$fix" "kill -STOP $sweep"
want "sudo keeps its exit code" "$(box "$fix" 'c=0; sudo -n sh -c "exit 7" 2>/dev/null || c=$?; echo $c')" 7
box "$fix" 'echo a > file; sudo -n sh -c "echo b > n && mv n file" 2>/dev/null; echo c > file'
want "a file replaced through sudo is box's again" "$(owner "$fix" file)" "box 644"
box "$fix" 'sudo -n sh -c "mkdir -p tree/a/b && echo 1 > tree/a/b/f" 2>/dev/null; echo 2 >> tree/a/b/f; touch tree/a/b/new'
want "so is a folder tree made through sudo" "$(owner "$fix" tree/a/b)" "box 755"

box "$fix" 'sudo -n sh -c "cp /bin/true run; chmod 755 run" 2>/dev/null; ./run'
want "a program is given back and still runs" "$(owner "$fix" run)" "box 755"

root "$fix" 'cd /home/box/work; echo k > key; chmod 600 key; mkdir locked; echo i > locked/inside; chmod 700 locked
  echo v > /etc/victim; ln -s /etc/victim link; echo h > one; ln one two; cp /bin/true suid; chmod 4755 suid; cp /bin/true cap
  echo r > r444; chmod 444 r444; echo r > r044; chmod 044 r044; cp /bin/true x655; chmod 655 x655; mkdir d555; chmod 555 d555; echo a > acl; chmod 664 acl
  python3 -c "import os, struct; os.setxattr(\"acl\", \"system.posix_acl_access\", struct.pack(\"<I\", 2) + b\"\".join(struct.pack(\"<HHI\", *e) for e in ((1, 6, 2**32 - 1), (2, 4, 1000), (4, 4, 2**32 - 1), (16, 6, 2**32 - 1), (32, 4, 2**32 - 1))))"
  python3 -c "import os, struct; os.setxattr(\"cap\", \"security.capability\", struct.pack(\"<5I\", 0x02000001, 1 << 10, 0, 0, 0))"'
box "$fix" 'sudo -n true 2>/dev/null'
for kept in "key:root 600" "locked:root 700" "locked/inside:root 644" "one:root 644" "suid:root 4755" "cap:root 755" "r444:root 444" "r044:root 44" "x655:root 655" "d555:root 555" "acl:root 664"; do
  want "${kept%%:*} is left alone" "$(owner "$fix" "${kept%%:*}")" "${kept#*:}"
done
box "$fix" 'cat r444 r044 acl >/dev/null; ./x655'; echo "ok what box could read or run it still can"
want "a link's target is left alone" "$(root "$fix" 'stat -c %U /etc/victim')" root

# The daemon meets a file no sudo session ended for.
write() { docker exec "$fix" curl -sS -o /dev/null -w '%{http_code}' -H 'authorization: Bearer owners-check-only' -H 'content-type: application/json' -d "$2" "http://127.0.0.1:1337$1"; }
root "$fix" 'cd /home/box/work; mkdir -p ops/deep; echo x > ops/deep/f; mkdir drop'
want "the daemon writes a file root left" "$(write /fs/write '{"path":"/home/box/work/ops/deep/f","content":"y"}')" 200
want "and puts an upload in a folder root left" "$(write /fs/upload '{"path":"/home/box/work/drop/u","base64":"eA=="}')" 200
want "a file box cannot read is still refused" "$(write /fs/write '{"path":"/home/box/work/key","content":"y"}')" 500
want "and unchanged" "$(root "$fix" 'cat /home/box/work/key')" k

root "$fix" "echo x > /home/box/work/ops.txt; kill -CONT $sweep"
for _ in $(seq 20); do [[ "$(owner "$fix" ops.txt)" == "box 644" ]] && break; sleep 0.5; done
want "the sweep gives back what a root shell left" "$(owner "$fix" ops.txt)" "box 644"
for _ in $(seq 20); do root "$fix" 'grep -q "\"special\": 5" /run/box-own/workspace.json' && break; sleep 0.5; done
doctor=$(box "$fix" '/usr/local/sbin/box-own status || true')
[[ "$doctor" == *"2 box cannot read"*key* && "$doctor" == *"4 whose mode gives an owner too little"* && "$doctor" == *"5 left alone"* ]] || fail "status: $doctor"
echo "ok what was not given back is listed"

# Nothing says `fix`: nothing is changed, by the sweep, a sudo or the daemon.
root "$fix" "kill -STOP $sweep"
for broken in 'rm /run/box-own/settings.json' 'echo "{\"mode\": \"fi" > /run/box-own/settings.json' 'echo "{\"mode\": \"fixx\", \"every\": 2}" > /run/box-own/settings.json' \
  'box-own set fix 2; sed -i "s/\"start\": \"/&9/" /run/box-own/settings.json'; do
  root "$fix" "$broken; echo x > /home/box/work/late; chown root:root /home/box/work/late; box-own sweep >/dev/null"
  box "$fix" 'sudo -n true 2>/dev/null'
  want "the daemon is refused too" "$(write /fs/write '{"path":"/home/box/work/late","content":"y"}')" 500
  want "without a readable setting nothing changes (${broken%% *})" "$(owner "$fix" late)" "root 644"
done
box "$fix" '/usr/local/sbin/box-own status || true' | grep -q "setting cannot be read" || fail "status does not say the setting is unreadable"
root "$fix" 'box-own set fix 2'
want "a check on request looks now" "$(box "$fix" 'box-doctor --workspace >/dev/null 2>&1 || true; stat -c %U late')" box
root "$fix" 'python3 -c "import json; p=\"/run/box-own/workspace.json\"; d=json.load(open(p)); d[\"at\"]-=3600; json.dump(d, open(p, \"w\"))"'
box "$fix" '/usr/local/sbin/box-own status || true' | grep -q "cannot confirm: the last sweep is out of date" || fail "an old result is passed off as current"
root "$fix" 'rm /run/box-own/workspace.json'
box "$fix" '/usr/local/sbin/box-own status || true' | grep -q "cannot confirm: no result" || fail "a missing result is passed off as good"
echo "ok an old or missing result says it cannot confirm"
if docker logs "$fix" 2>&1 | grep -q "ops.txt\|locked"; then fail "the log names files"; fi

for name in "$report" "$empty"; do
  root "$name" 'echo x > /home/box/work/ops.txt'
  for _ in $(seq 20); do root "$name" 'grep -q "\"pending\": 1" /run/box-own/workspace.json' && break; sleep 0.5; done
  box "$name" 'sudo -n true 2>/dev/null'
  want "${name%-*} lists it" "$(root "$name" 'python3 -c "import json; print(json.load(open(\"/run/box-own/workspace.json\"))[\"examples\"][\"pending\"])"')" "['ops.txt']"
  want "and changes nothing" "$(owner "$name" ops.txt)" "root 644"
done
echo "all owner checks passed"
