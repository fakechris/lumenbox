#!/bin/sh
# $1 is the host's state directory. Only publish complete snapshots and cursor updates.
state="$1"
seen="$state/seen"
umask 077
snapshot=$(mktemp "$state/current.XXXXXX") || exit 3
cursor=$(mktemp "$state/seen.XXXXXX") || { rm -f "$snapshot"; exit 3; }
trap 'rm -f "$snapshot" "$cursor"' EXIT
sh ./source.sh > "$snapshot" || { echo "the alert source failed" >&2; exit 2; }
mv -f "$snapshot" "$state/current" || exit 3
if [ -f "$seen" ]; then cat "$seen" > "$cursor" || exit 3; fi

# Keep the counted ID list within the host's 300-character verdict. Ignore oversized IDs.
# On trial, exercise one ID twice even if the source is empty or spans many batches.
new=$(LC_ALL=C awk -v trial="$LUMENBOX_CHECK_TRIAL" '
  FILENAME == ARGV[1] { seen[$0] = 1; next }
  NF && length($1) <= 269 {
    if (trial == 1) { if (!seen[$1]) print $1; tried = 1; exit }
    if (seen[$1]++) next
    size += length($1) + 1
    if (size > 270) exit
    print $1
  }
  END { if (trial == 1 && !tried && !seen["trial-only"]) print "trial-only" }
' "$cursor" "$state/current") || exit 2
if [ -z "$new" ]; then
  echo skip
  exit 0
fi
printf '%s\n' "$new" >> "$cursor" || exit 3
mv -f "$cursor" "$seen" || exit 3
printf 'run: %s new alerts: %s\n' "$(printf '%s\n' "$new" | wc -l | tr -d ' ')" "$(printf '%s\n' "$new" | tr '\n' ' ')"
