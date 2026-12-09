#!/usr/bin/env bash
# UI smoke test of the checklist on a running Android emulator or device (adb) with the app open on
# the Checklist tab: add a task, use multi-select, look at the month calendar, and use
# multi-select. It reads the screen with uiautomator, so it needs no extra tools.
#   ADB=/path/to/adb bash scripts/ui-smoke.sh
set -u
ADB="${ADB:-adb}"
PKG="${PKG:-me.calmnote.app}"
fail=0

export MSYS_NO_PATHCONV=1 # Git Bash would turn /sdcard into a Windows path
dump() { "$ADB" shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; "$ADB" exec-out cat /sdcard/ui.xml; }

# center "x y" of the first node whose text or content-desc contains $1 (empty if none)
find() {
  dump | python3 -c '
import re, sys
xml, want = sys.stdin.read(), sys.argv[1]
for m in re.finditer(r"<node [^>]*>", xml):
    n = m.group(0)
    t = re.search(r"\btext=\"([^\"]*)\"", n)
    d = re.search(r"content-desc=\"([^\"]*)\"", n)
    b = re.search(r"bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]\"", n)
    if b and ((t and want in t.group(1)) or (d and want in d.group(1))):
        x1, y1, x2, y2 = map(int, b.groups())
        print((x1 + x2) // 2, (y1 + y2) // 2)
        break
' "$1"
}

tap() { local p; p=$(find "$1"); if [ -z "$p" ]; then echo "  no \"$1\" on screen"; return 1; fi; "$ADB" shell input tap $p; sleep 1; }
see() { if [ -n "$(find "$1")" ]; then echo "ok   sees \"$1\""; else echo "FAIL does not see \"$1\""; fail=1; fi; }
gone() { if [ -z "$(find "$1")" ]; then echo "ok   no \"$1\""; else echo "FAIL still sees \"$1\""; fail=1; fi; }
hold() { local p; p=$(find "$1"); [ -z "$p" ] && return 1; "$ADB" shell input swipe ${p% *} ${p#* } $((${p% *} + 1)) ${p#* } 1000; sleep 1; }

# Never tap blindly: a stray tap on another screen (settings, sign-out) could do real harm.
# (the screen behind a sheet or dialog stays in the dump, so those are checked for too)
if [ -z "$(find "Add a task")" ] || [ -n "$(find "Language")" ] || [ -n "$(find "Sign out")" ]; then
  echo "Open the app on the Checklist tab first (no \"Add a task\" bar on screen)."
  exit 2
fi

NAME="smoke $(date +%H%M%S)"
echo "== add a task"
tap "Add a task"
"$ADB" shell input text "${NAME// /%s}%stoday"; sleep 1
"$ADB" shell input keyevent 66; sleep 1.5
see "$NAME"

echo "== multi-select by long press"
hold "$NAME"
see "selected"
tap "Cancel"
gone "selected"

echo "== calendar month view"
tap "Calendar"
tap "Month"
see "Wed"
tap "Checklist"
see "Add a task"

[ "$fail" = 0 ] && echo "PASS" || { echo "FAILED"; exit 1; }
