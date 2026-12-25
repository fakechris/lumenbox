#!/usr/bin/env bash
# What root leaves in the workspace goes back to box, on a real image with its real entrypoint (INV-3571).
# Usage: scripts/box-owners-check.sh <image>. Two containers of its own (--rm), no network, nothing mounted.
set -euo pipefail
image="${1:?supply a Box image}"
fix="owners-fix-$$" report="owners-report-$$"
trap 'docker stop -t 3 "$fix" "$report" >/dev/null 2>&1 || true' EXIT
start() { docker run -d --rm --name "$1" --network none -e BOXD_TOKEN=owners-check-only -e BOX_WORKSPACE_OWNERS_SECONDS=2 -e BOX_WORKSPACE_OWNERS="$2" "$image" >/dev/null; }
root() { docker exec -i -u root "$1" bash -euc "umask 022; $2"; }
box() { docker exec -i -u box -w /home/box/work "$1" bash -euc "umask 022; $2"; }
fail() { echo "FAILED $1"; docker logs "$fix" 2>&1 | tail -20; exit 1; }
want() { [[ "$2" == "$3" ]] || fail "$1: wanted '$3', got '$2'"; echo "ok $1"; }
owner() { root "$1" "stat -c '%U %a' /home/box/work/$2"; }

start "$fix" fix & start "$report" report & wait
for name in "$fix" "$report"; do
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

root "$fix" 'cd /home/box/work; echo k > key; chmod 600 key; mkdir locked; echo i > locked/inside; chmod 700 locked
  echo v > /etc/victim; ln -s /etc/victim link; echo h > one; ln one two; cp /bin/true suid; chmod 4755 suid; cp /bin/true cap
  python3 -c "import os, struct; os.setxattr(\"cap\", \"security.capability\", struct.pack(\"<5I\", 0x02000001, 1 << 10, 0, 0, 0))"'
box "$fix" 'sudo -n true 2>/dev/null'
for kept in "key:root 600" "locked:root 700" "locked/inside:root 644" "one:root 644" "suid:root 4755" "cap:root 755"; do
  want "${kept%%:*} is left alone" "$(owner "$fix" "${kept%%:*}")" "${kept#*:}"
done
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
for _ in $(seq 20); do root "$fix" 'grep -q "\"unreadable\": 2" /run/box-own/workspace.json' && break; sleep 0.5; done
doctor=$(box "$fix" '(box-doctor 2>/dev/null || true) | grep workspace-owners')
[[ "$doctor" == *"2 that box cannot read"* && "$doctor" == *key* && "$doctor" == *"4 left alone"* ]] || fail "box-doctor: $doctor"
echo "ok box-doctor lists what was not given back"
if docker logs "$fix" 2>&1 | grep -q "ops.txt\|locked"; then fail "the log names files"; fi

root "$report" 'echo x > /home/box/work/ops.txt'
for _ in $(seq 20); do root "$report" 'grep -q "\"pending\": 1" /run/box-own/workspace.json' && break; sleep 0.5; done
box "$report" 'sudo -n true 2>/dev/null'
want "report mode lists it" "$(root "$report" 'python3 -c "import json; print(json.load(open(\"/run/box-own/workspace.json\"))[\"examples\"][\"pending\"])"')" "['ops.txt']"
want "and changes nothing" "$(owner "$report" ops.txt)" "root 644"
echo "all owner checks passed"
