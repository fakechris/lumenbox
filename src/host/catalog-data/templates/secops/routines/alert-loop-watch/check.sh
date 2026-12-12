#!/bin/sh
# Is there an alert this routine has not seen yet? The host runs this before each timed window.
# $1 is the routine's own state directory, which outlives the box's rebuilds.
# The last line is "run: <n> new alerts: <ids>" or "skip"; a non-zero exit is the check failing.
state="$1"
seen="$state/seen"
touch "$seen" || exit 3
current=$(sh ./source.sh) || { echo "the alert source failed" >&2; exit 2; }
# Only after a successful empty read, exercise both branches against the isolated trial cursor.
if [ "$LUMENBOX_ALERT_TRIAL" = 1 ]; then
  # Exercise the same first batch twice even when the real backlog spans several batches.
  current=$(printf '%s\n' "$current" | awk 'NF {print; exit}')
  if [ -z "$current" ]; then current="trial-only simulated alert"; fi
fi
new=$(printf '%s\n' "$current" | awk 'NF { print $1 }' | grep -vxF -f "$seen" | LC_ALL=C awk '!seen[$0]++ {size += length($0)+1; if (length($0) > 269) exit 2; if (size > 270) exit; print}') || exit 2
if [ -z "$new" ]; then
  echo skip
  exit 0
fi
printf '%s\n' "$new" >> "$seen" || exit 3
echo "run: $(printf '%s\n' "$new" | wc -l | tr -d ' ') new alerts: $(printf '%s\n' "$new" | tr '\n' ' ')"
