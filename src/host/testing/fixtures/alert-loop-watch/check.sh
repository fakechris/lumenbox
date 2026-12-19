#!/bin/sh
# A check written for the host's tests of an alert loop. $1 is the routine's state directory.
# It answers in the host's words: "skip" when nothing is new, else "run: <n> new alerts: <id> <id> ...".
dir="$1"
sh ./source.sh > "$dir/current.part" || { echo "the source could not be read" >&2; exit 2; }
mv "$dir/current.part" "$dir/current" || exit 3
[ -f "$dir/seen" ] || : > "$dir/seen" || exit 3

ids=""
count=0
while read -r id rest; do
  [ -n "$id" ] || continue
  if grep -qxF -- "$id" "$dir/seen"; then continue; fi
  ids="$ids $id"
  count=$((count + 1))
  [ "$LUMENBOX_CHECK_TRIAL" = 1 ] && break
done < "$dir/current"

# A trial is asked twice: once it must find something, and then nothing. With nothing waiting and nothing tried yet,
# it is given a made-up id to find.
if [ "$LUMENBOX_CHECK_TRIAL" = 1 ] && [ "$count" -eq 0 ] && [ ! -s "$dir/seen" ]; then
  ids=" trial-only"
  count=1
fi

if [ "$count" -eq 0 ]; then
  echo skip
  exit 0
fi
for id in $ids; do printf '%s\n' "$id" >> "$dir/seen" || exit 3; done
echo "run: $count new alerts:$ids"
