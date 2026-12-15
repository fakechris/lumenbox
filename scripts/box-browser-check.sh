#!/bin/sh
# Run as the image's normal desktop user in a disposable, disconnected sandbox.
set -eu
test -u /usr/lib/chromium/chrome-sandbox
test -s /etc/chromium/policies/managed/agentbox.json
fc-match -f '%{family}\n' 'sans:lang=zh-cn' | grep -i CJK
cat >/tmp/desktop-check.html <<'HTML'
<!doctype html><meta charset="utf-8"><title>Loading</title>
<canvas width="160" height="80"></canvas>
<script>
const canvas = document.querySelector("canvas");
const ctx = canvas.getContext("2d");
ctx.font = '48px "Noto Sans CJK SC"';
function glyph(text) {
  ctx.clearRect(0,0,160,80);
  ctx.fillText(text,10,60);
  return canvas.toDataURL();
}
if (glyph("中") !== glyph("文")) document.title = "CJK-rendered";
</script>
HTML
box-chrome file:///tmp/desktop-check.html >/tmp/browser.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
if ! timeout 45 xdotool search --sync --onlyvisible --name CJK-rendered; then
  tail -30 /tmp/browser.log
  exit 1
fi
chromium --version
