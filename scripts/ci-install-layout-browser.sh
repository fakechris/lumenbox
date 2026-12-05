#!/usr/bin/env bash
# CI's install of the layout-check browser, bounded (INV-2717).
#
# `npx playwright-core install --with-deps chromium` is two downloads with no clock: the system
# packages Chromium needs (apt) and the browser itself. When the package mirror crawls, apt waits
# with it — it has a timeout for a silent connection and none for a slow one — and the job dies at
# its own limit having said nothing. Here each download gets a deadline and three attempts, the
# packages already downloaded are reused (from the workflow's cache, and from the attempt before),
# and a failure names the download that did not finish.
set -uo pipefail

DEADLINE=150
ATTEMPTS=3
DEBS="$HOME/.cache/layout-browser-debs"

# A connection that goes silent is dropped after 30 s and the file retried, instead of apt's two minutes.
printf 'Acquire::http::Timeout "30";\nAcquire::https::Timeout "30";\nAcquire::Retries "3";\n' | sudo tee /etc/apt/apt.conf.d/80-ci-bounded >/dev/null

# Packages a previous run downloaded: apt checks each against the index and fetches only what differs.
if compgen -G "$DEBS/*.deb" >/dev/null; then sudo cp -n "$DEBS"/*.deb /var/cache/apt/archives/; fi

bounded() {
  local what="$1"; shift
  local attempt
  for attempt in $(seq 1 "$ATTEMPTS"); do
    if timeout "$DEADLINE" "$@"; then return 0; fi
    echo "::warning::$what: attempt $attempt of $ATTEMPTS did not finish within ${DEADLINE}s"
    # The deadline ends the installer, not the apt it started as root: end that too, and let dpkg finish
    # anything it had begun. What apt had downloaded stays and is not downloaded again.
    sudo pkill -TERM -x apt-get 2>/dev/null || true
    sleep 2
    sudo pkill -KILL -x apt-get 2>/dev/null || true
    sudo dpkg --configure -a || true
  done
  echo "::error::$what did not finish in $ATTEMPTS attempts of ${DEADLINE}s each: the download is slow or unreachable, not this change. Re-run the job."
  return 1
}

bounded "system packages for the layout-check browser (apt)" node node_modules/playwright-core/cli.js install-deps chromium || exit 1
mkdir -p "$DEBS" && cp -n /var/cache/apt/archives/*.deb "$DEBS"/ 2>/dev/null || true
bounded "the layout-check browser download" node node_modules/playwright-core/cli.js install chromium || exit 1
