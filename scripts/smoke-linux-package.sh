#!/bin/bash
# Run under an X11 window manager. Launch the release archive with its normal
# Chromium sandbox, then send actual X11 keyboard events to the panel.
set -euo pipefail
test "$(uname -m)" = x86_64
temp=$(mktemp -d)
pid=
cleanup() {
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  node -e "require('node:fs').rmSync(process.argv[1], { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })" "$temp"
}
trap cleanup EXIT
tar -xzf dist/Mania-Tracker-Overlay-Linux-x64.tar.gz -C "$temp"
bundle="$temp/Mania-Tracker-Overlay"
exe="$bundle/ManiaTrackerOverlay"
test -x "$exe" && test -x "$bundle/chrome_crashpad_handler"
LC_ALL=C readelf -h "$exe" | grep -q 'Machine:.*X86-64'
cmp main.cjs "$bundle/resources/app/main.cjs"
cmp ui/index.html "$bundle/resources/app/ui/index.html"

wait_until() {
  for ((attempt=0; attempt<120; attempt++)); do
    if "$@"; then return 0; fi
    if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 0.2
  done
  echo "Failed to verify: $*" >&2
  if [ -e "$temp/app.log" ]; then cat "$temp/app.log" >&2; fi
  return 1
}
wm_ready() { xprop -root _NET_SUPPORTING_WM_CHECK | grep -q 'window id'; }
wait_until wm_ready
"$exe" "--user-data-dir=$temp/profile" >"$temp/app.log" 2>&1 &
pid=$!
find_panel() {
  window=$(xdotool search --all --onlyvisible --pid "$pid" --name 'Mania Tracker 谱面与玩家统计' | head -n 1)
  test -n "$window"
}
above() { xprop -id "$window" _NET_WM_STATE | grep -q _NET_WM_STATE_ABOVE; }
visible() { xwininfo -id "$window" | grep -q 'Map State: IsViewable'; }
hidden() { ! visible; }
wait_until find_panel
wait_until above
timeout 5 xdotool windowactivate --sync "$window"
xdotool key --clearmodifiers Escape
wait_until hidden
xdotool key --clearmodifiers ctrl+alt+m
wait_until visible
wait_until above
echo 'PASS: the extracted Linux x64 application opened on X11, hid on Esc, and returned topmost via its global shortcut.'
