#!/usr/bin/env bash
#
# Upgrade a Kubernetes LumenBox installation to a released version — from the operator's machine,
# in one run, with the checks and the way back that a hand-run upgrade improvises at 2am.
#
# Why this exists: the 0.4.25 and 0.4.28 upgrades were typed by hand. 0.4.28 caught a race — the
# box pod was deleted and the organisation restarted back to back, the old pod was still
# Terminating when recovery looked, it read "running (drifted)" and did not rebuild (INV-2895).
# A run that fails halfway leaves the cluster on a mixed version, and the image has to be pulled
# on a machine that can reach Docker Hub and streamed to one that cannot.
#
# The order is the safe one: check, pull, back up, import, pin, recreate, verify — and on any
# failure after the pins move, put the previous manifest back and rebuild on the old image.
#
#   scripts/deploy-test-cluster.sh 0.4.28
#   scripts/deploy-test-cluster.sh 0.4.28 --dry-run     # read-only checks and the plan
#   scripts/deploy-test-cluster.sh --rollback 0.4.25    # back to an earlier release
#
# Configuration is environment (or ~/.config/lumenbox/test-cluster.env, sourced when present).
# Nothing here is committed: the host, the namespace and the paths belong to an installation.
#
#   LUMENBOX_TEST_HOST          ssh target, e.g. operator@test-cluster (required)
#   LUMENBOX_TEST_NAMESPACE     default agentbox
#   LUMENBOX_TEST_DEPLOYMENT    default agentbox-organisation
#   LUMENBOX_TEST_MANIFEST      default /opt/lumenbox/manifests/organisation.yaml
#   LUMENBOX_TEST_DOC           default /opt/lumenbox/docs/test-cluster.md
#   LUMENBOX_TEST_IMAGE_REPO    default fakechris/lumenbox
#   LUMENBOX_TEST_KUBECTL       default "k3s kubectl"
#   LUMENBOX_TEST_CTR           default "k3s ctr -n k8s.io"
#
set -euo pipefail

# ── arguments ────────────────────────────────────────────────────────────────────────────────────
MODE=deploy
VERSION=""
DRY=0
FORCE=0
REDEPLOY=0
WRITE_DOC=1
KEEP_BACKUPS=3

usage() {
  sed -n '2,32p' "$0" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --force) FORCE=1 ;;
    --redeploy) REDEPLOY=1 ;; # run the whole flow even when the pins already name this version
    --no-doc) WRITE_DOC=0 ;;
    --rollback) MODE=rollback; shift; VERSION="${1:-}" ;;
    -h|--help) usage 0 ;;
    -*) echo "unknown flag: $1" >&2; usage 2 ;;
    *) VERSION="$1" ;;
  esac
  shift
done

[ -n "$VERSION" ] || { echo "usage: $0 <version> [--dry-run] [--force] [--no-doc]" >&2; usage 2; }
case "$VERSION" in v*) VERSION="${VERSION#v}" ;; esac
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "not a version: $VERSION" >&2; exit 2; }

# ── configuration ────────────────────────────────────────────────────────────────────────────────
CONFIG_FILE="${LUMENBOX_TEST_CONFIG:-$HOME/.config/lumenbox/test-cluster.env}"
# shellcheck disable=SC1090
[ -f "$CONFIG_FILE" ] && . "$CONFIG_FILE"

HOST="${LUMENBOX_TEST_HOST:-}"
NAMESPACE="${LUMENBOX_TEST_NAMESPACE:-agentbox}"
DEPLOYMENT="${LUMENBOX_TEST_DEPLOYMENT:-agentbox-organisation}"
MANIFEST="${LUMENBOX_TEST_MANIFEST:-/opt/lumenbox/manifests/organisation.yaml}"
DOC="${LUMENBOX_TEST_DOC:-/opt/lumenbox/docs/test-cluster.md}"
REPO="${LUMENBOX_TEST_IMAGE_REPO:-fakechris/lumenbox}"
KUBECTL="${LUMENBOX_TEST_KUBECTL:-k3s kubectl}"
CTR="${LUMENBOX_TEST_CTR:-k3s ctr -n k8s.io}"

[ -n "$HOST" ] || {
  echo "LUMENBOX_TEST_HOST is not set (or $CONFIG_FILE does not define it)." >&2
  echo "  echo 'LUMENBOX_TEST_HOST=root@your-host' >> $CONFIG_FILE" >&2
  exit 2
}

TAG="$REPO:$VERSION"
LOCAL_AMD64="$REPO:$VERSION-amd64"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
LOG="${LUMENBOX_TEST_LOG:-$HOME/.local/state/lumenbox/deploy-$VERSION-$STAMP.log}"
mkdir -p "$(dirname "$LOG")"
exec > >(tee -a "$LOG") 2>&1

# ── helpers ──────────────────────────────────────────────────────────────────────────────────────
log()  { printf '%s  %s\n' "$(date -u +%H:%M:%SZ)" "$*"; }
step() { printf '\n%s  ── %s\n' "$(date -u +%H:%M:%SZ)" "$*"; }
die()  { log "FAILED: $*"; exit 1; }
run()  { if [ "$DRY" = 1 ]; then log "would run: $*"; else "$@"; fi; }
remote() { ssh -o BatchMode=yes -o ConnectTimeout=20 "$HOST" "$@"; }
# Predicates for wait_until: each runs on the server, never on this machine.
pod_gone() {
  local remaining
  remaining="$(remote "$KUBECTL -n $NAMESPACE get pod $1 --ignore-not-found -o name")" || return 1
  [ -z "$remaining" ]
}
box_pod_ready() {
  local pod; pod="$(box_pod)"
  [ -n "$pod" ] && remote "$KUBECTL -n $NAMESPACE get pod $pod -o jsonpath='{.status.containerStatuses[0].ready}'" | grep -qx true
}

wait_until() { # wait_until <seconds> <description> <command...>
  local limit="$1" what="$2"; shift 2
  local deadline=$((SECONDS + limit))
  while [ $SECONDS -lt $deadline ]; do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 5
  done
  log "timed out after ${limit}s waiting for $what"
  return 1
}

image_platform() { # image_platform <ref>  → "linux/amd64", empty when absent
  remote "$CTR images ls | awk -v ref='$1' '\$1 == ref { print \$5 }' | head -n1" | tr -d '\r'
}

# ── preflight ────────────────────────────────────────────────────────────────────────────────────
step "preflight"
remote true || die "cannot reach $HOST over ssh"
remote "$KUBECTL -n $NAMESPACE get deploy $DEPLOYMENT -o name" >/dev/null || die "no deployment $DEPLOYMENT in $NAMESPACE"
remote "test -f $MANIFEST" || die "no manifest at $MANIFEST"

PREVIOUS_VERSION="$(remote "grep -o '$REPO:[0-9][0-9.]*' $MANIFEST | head -n1 | cut -d: -f2" | tr -d '\r')"
[ -n "$PREVIOUS_VERSION" ] || die "cannot read the pinned version from $MANIFEST"
log "pinned now: $PREVIOUS_VERSION; target: $VERSION"

if [ "$MODE" = deploy ] && [ "$PREVIOUS_VERSION" = "$VERSION" ] && [ "$REDEPLOY" = 0 ]; then
  log "already on $VERSION — nothing to do (--redeploy runs it again)"
  exit 0
fi

# The release has to exist before anything is touched. Read-only, so it runs in a dry run too.
if ! docker manifest inspect --verbose "$TAG" >/dev/null 2>&1; then
  if ! env DOCKER_CONFIG="$(mktemp -d)" docker manifest inspect --verbose "$TAG" >/dev/null 2>&1; then
    die "no image $TAG in the registry (is the release published?)"
  fi
fi

# A running turn is work the box recreate would kill. Say so, and make the operator say yes.
LAST_TURN="$(remote "$KUBECTL -n $NAMESPACE exec deploy/$DEPLOYMENT -- tail -n 1 /state/turns.jsonl 2>/dev/null" | tr -d '\r')"
case "$LAST_TURN" in
  *'"event":"begin"'*|*'"event":"step"'*)
    if [ "$FORCE" = 1 ]; then log "a turn is running; continuing because --force was given"
    else die "a turn is running on the box; wait for it, or pass --force to interrupt it"; fi ;;
  *) log "no turn in flight" ;;
esac

FREE_GB="$(remote "df -BG --output=avail /data 2>/dev/null | tail -n1 | tr -dc '0-9'" | tr -d '\r')"
[ -n "$FREE_GB" ] && [ "$FREE_GB" -lt 12 ] && die "only ${FREE_GB}G free on /data; an image and a state backup need ~12G"
log "free space on /data: ${FREE_GB:-?}G"

# ── pull (on this machine: the server cannot reach Docker Hub) ──────────────────────────────────
step "pull $TAG for linux/amd64"
if [ "$DRY" = 1 ]; then
  log "would pull $TAG with a throwaway DOCKER_CONFIG (the stored credential returns 401)"
else
  ANON="$(mktemp -d)"; trap 'rm -rf "$ANON"' EXIT
  for attempt in 1 2 3; do
    if DOCKER_CONFIG="$ANON" docker pull --platform linux/amd64 "$TAG" >>"$LOG" 2>&1; then break; fi
    [ "$attempt" = 3 ] && die "docker pull failed three times"
    log "pull attempt $attempt failed; retrying in $((attempt * 20))s"
    sleep $((attempt * 20))
  done
  ARCH="$(docker image inspect "$TAG" -f '{{.Architecture}}')"
  [ "$ARCH" = amd64 ] || die "$TAG pulled as $ARCH, not amd64 — the organisation would not start"
  docker tag "$TAG" "$LOCAL_AMD64"
  SIZE="$(docker image inspect "$LOCAL_AMD64" -f '{{.Size}}')"
  CONFIG_DIGEST="$(docker image inspect "$LOCAL_AMD64" -f '{{.Id}}')"
  log "pulled amd64, $SIZE bytes, config $CONFIG_DIGEST"
fi

# ── back up the state volume ─────────────────────────────────────────────────────────────────────
step "back up the organisation state"
STATE_DIR="$(remote "ls -d /data/k3s/storage/*agentbox-organisation-state 2>/dev/null | head -n1" | tr -d '\r')"
[ -n "$STATE_DIR" ] || die "cannot find the organisation state volume under /data/k3s/storage"
BACKUP="/data/lumenbox-organisation-state-$STAMP.tar.gz"
run remote "tar -czf $BACKUP -C $(dirname "$STATE_DIR") $(basename "$STATE_DIR")"
run remote "test -s $BACKUP" || die "the state backup is empty"
run remote "tar -tzf $BACKUP >/dev/null" || die "the state backup does not read back"
[ "$DRY" = 1 ] || log "state backup: $BACKUP ($(remote "du -h $BACKUP | cut -f1" | tr -d '\r'))"
# Keep the last few, oldest first.
run remote "ls -1t /data/lumenbox-organisation-state-*.tar.gz 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -f"

# ── stream the image and import it ──────────────────────────────────────────────────────────────
step "import $TAG into the cluster"
if [ "$DRY" = 1 ]; then
  log "would stream the image to $HOST and import it into containerd"
else
  if [ "$(image_platform "$REPO:$VERSION")" = "linux/amd64" ]; then
    log "$TAG is already imported"
  else
    docker save "$LOCAL_AMD64" | gzip -1 | ssh -o BatchMode=yes -o ConnectTimeout=20 "$HOST" "gunzip | $CTR images import -" \
      || die "the image stream failed"
    remote "$CTR images tag docker.io/$REPO:$VERSION-amd64 docker.io/$REPO:$VERSION" >/dev/null
  fi
  [ "$(image_platform "$REPO:$VERSION")" = "linux/amd64" ] || die "$TAG imported with the wrong platform"
  MANIFEST_DIGEST="$(remote "$CTR images ls | awk '\$1 == \"docker.io/$REPO:$VERSION\" { print \$3 }' | head -n1" | tr -d '\r')"
  log "imported: manifest $MANIFEST_DIGEST"
fi

# ── move the pins, or put them back ────────────────────────────────────────────────────────────
rollback() {
  local why="$1" back="$2"
  log "ROLLING BACK to $back: $why"
  if ! remote "cp $MANIFEST.bak-$VERSION $MANIFEST" ||
     ! remote "$KUBECTL apply -f $MANIFEST" >/dev/null ||
     ! remote "$KUBECTL -n $NAMESPACE rollout status deploy/$DEPLOYMENT --timeout=300s" >/dev/null ||
     ! verify_org "$back" || ! recreate_box "$back" || ! verify_org "$back"; then
    die "rollback unconfirmed for $back; inspect the deployment, box and $MANIFEST.bak-$VERSION"
  fi
  log "rollback finished; the cluster is on $back"
}

pin_manifest() { # pin_manifest <version>
  remote "sed -i 's|$REPO:[0-9][0-9.]*|$REPO:$1|g' $MANIFEST" || return 1
  remote "grep -q '$REPO:$1' $MANIFEST"
}

verify_org() { # verify_org <version>
  local got
  got="$(remote "$KUBECTL -n $NAMESPACE exec deploy/$DEPLOYMENT -- node -e 'const p=require(\"/opt/hostd/package.json\");process.stdout.write(p.version)'" 2>/dev/null | tr -d '\r')"
  [ "$got" = "$1" ] || { log "organisation reports '$got', expected '$1'"; return 1; }
}

# ── recreate the box on the new image ──────────────────────────────────────────────────────────
box_pod() { remote "$KUBECTL -n $NAMESPACE get pods -l app.kubernetes.io/managed-by=agentbox -o jsonpath='{.items[*].metadata.name}'" | tr -d '\r'; }
box_pod_exists() { [ -n "$(box_pod)" ]; }

# What the sandbox page reads: the personal-box record, not the pod. A rebuild that left the old
# image there made an upgraded installation look un-upgraded (INV-2903).
box_record_image() {
  remote "$KUBECTL -n $NAMESPACE exec deploy/$DEPLOYMENT -- node -e 'const{DatabaseSync}=require(\"node:sqlite\");const d=new DatabaseSync(\"/state/personal-boxes/personal-boxes.sqlite\",{readOnly:true});const r=d.prepare(\"SELECT data FROM boxes WHERE (SELECT count(*) FROM boxes) = 1\").get();process.stdout.write(r?JSON.parse(r.data).image||\"\":\"\")' 2>/dev/null" | tr -d '\r'
}

recreate_box() { # recreate_box <version>
  local want="$1" pod
  pod="$(box_pod)" || return 1
  [[ "$pod" != *" "* ]] || { log "ambiguous box pods: $pod"; return 1; }
  if [ -n "$pod" ]; then
    remote "$KUBECTL -n $NAMESPACE delete pod $pod --wait=false" >/dev/null || return 1
    # INV-2895: recovery reads a Terminating pod as "running (drifted)" and refuses to rebuild, so
    # the old pod has to be gone before the organisation looks — not merely asked to go.
    wait_until 180 "the old box pod to be gone" pod_gone "$pod" || return 1
  fi
  remote "$KUBECTL -n $NAMESPACE rollout restart deploy/$DEPLOYMENT" >/dev/null || return 1
  remote "$KUBECTL -n $NAMESPACE rollout status deploy/$DEPLOYMENT --timeout=300s" >/dev/null || return 1
  # A restart that began before the pod was fully gone can still miss it once (INV-2895).
  if ! wait_until 300 "the box pod to come back" box_pod_exists; then
    log "no box pod after the restart; restarting the organisation once more"
    remote "$KUBECTL -n $NAMESPACE rollout restart deploy/$DEPLOYMENT" >/dev/null || return 1
    remote "$KUBECTL -n $NAMESPACE rollout status deploy/$DEPLOYMENT --timeout=300s" >/dev/null || return 1
    wait_until 300 "the box pod to come back" box_pod_exists || return 1
  fi
  wait_until 300 "the box pod to be ready" box_pod_ready || return 1
  pod="$(box_pod)" || return 1
  [[ -n "$pod" && "$pod" != *" "* ]] || return 1
  local got
  got="$(remote "$KUBECTL -n $NAMESPACE exec $pod -- node -e 'const p=require(\"/opt/hostd/package.json\");process.stdout.write(p.version)'" | tr -d '\r')"
  [ "$got" = "$want" ] || { log "the box reports '$got', expected '$want'"; return 1; }
  local recorded; recorded="$(box_record_image)"
  [ "$recorded" = "$REPO:$want" ] || { log "the box record says '$recorded', expected '$REPO:$want'"; return 1; }
  remote "$KUBECTL -n $NAMESPACE exec $pod -- sh -c 'test -n \"\$LUMENBOX_TOOLS\"'" || return 1
  log "box is $want ($pod), and the record says so"
}

step "pin $VERSION and roll the organisation"
if [ "$DRY" = 1 ]; then
  log "would back up $MANIFEST, move both pins to $VERSION, apply and wait for the rollout"
else
  remote "cp $MANIFEST $MANIFEST.bak-$VERSION" || die "manifest backup failed"
  if ! pin_manifest "$VERSION" || ! remote "$KUBECTL apply -f $MANIFEST" >/dev/null \
     || ! remote "$KUBECTL -n $NAMESPACE rollout status deploy/$DEPLOYMENT --timeout=300s" >/dev/null \
     || ! verify_org "$VERSION"; then
    rollback "the organisation did not come up on $VERSION" "$PREVIOUS_VERSION"
    die "upgrade failed; rolled back to $PREVIOUS_VERSION"
  fi
  log "organisation is $VERSION"
fi

step "recreate the box on $VERSION"
if [ "$DRY" = 1 ]; then
  log "would delete the box pod, wait for it to be gone, restart the organisation and verify the box"
else
  if ! recreate_box "$VERSION" || ! verify_org "$VERSION"; then
    rollback "the box did not come up on $VERSION" "$PREVIOUS_VERSION"
    die "upgrade failed; rolled back to $PREVIOUS_VERSION"
  fi
fi

# ── report ──────────────────────────────────────────────────────────────────────────────────────
step "verify"
if [ "$DRY" = 0 ]; then
  if ! BOX_POD="$(box_pod)" || [[ -z "$BOX_POD" || "$BOX_POD" == *" "* ]] ||
     ! TOOLS="$(remote "$KUBECTL -n $NAMESPACE exec $BOX_POD -- sh -c 'echo \$LUMENBOX_TOOLS'" | tr -d '\r')" || [ -z "$TOOLS" ]; then
    rollback "box tools unconfirmed" "$PREVIOUS_VERSION"
    die "upgrade failed; rolled back to $PREVIOUS_VERSION"
  fi
  SKILLS="$(remote "$KUBECTL -n $NAMESPACE exec $BOX_POD -- sh -c 'ls /home/box/work/skills 2>/dev/null | wc -l'" | tr -d '\r')"
  CLIP="$(remote "$KUBECTL -n $NAMESPACE exec $BOX_POD -- sh -c 'pgrep -af autocutsel | head -n1'" | tr -d '\r')"
  log "box tools: $TOOLS; skills: $SKILLS"
  log "clipboard: $CLIP"
fi

if [ "$WRITE_DOC" = 1 ] && [ "$DRY" = 0 ]; then
  step "write the ops-doc section"
  SECTION="$(mktemp)"
  {
    printf '\n## %s\n\n' "$VERSION"
    printf '%s 升级到 `%s`。升级前备份组织状态卷：`%s`。\n\n' "$(date -u +%Y-%m-%d)" "$VERSION" "$BACKUP"
    printf '镜像：\n\n'
    printf -- '- 导入的 amd64 清单摘要 `%s`；配置摘要 `%s`；解压后 %s 字节。\n' "${MANIFEST_DIGEST:-?}" "${CONFIG_DIGEST:-?}" "${SIZE:-?}"
    printf -- '- 清单两处标签改为 `%s`，原文件备份 `%s.bak-%s`。\n\n' "$VERSION" "$MANIFEST" "$VERSION"
    printf '升级后核对（脚本 \`scripts/deploy-test-cluster.sh\`）：\n\n'
    printf -- '- organisation 与个人沙盒都是 `%s`。\n' "$VERSION"
    printf -- '- 沙盒 `LUMENBOX_TOOLS` 正常，`/home/box/work/skills` %s 个技能。\n' "${SKILLS:-?}"
    printf -- '- 剪贴板：`%s`。\n' "${CLIP:-?}"
  } > "$SECTION"
  remote "cat >> $DOC" < "$SECTION"
  rm -f "$SECTION"
  log "appended to $DOC"
fi

log "done: $VERSION (log $LOG)"
