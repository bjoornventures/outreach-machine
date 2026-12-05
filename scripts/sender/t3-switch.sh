#!/bin/zsh
# Keeps T3 Code's browser reachable for the outreach machine (Adam, 17 Nov 2026: the machine runs in T3's own browser, not Chrome, not
# Orca). T3 has no setting for Chrome's debugging port, and a T3 opened from the Dock, Spotlight or after one of its own updates starts
# without it. Run every 10 s by the LaunchAgent com.outreach.t3switch: when T3 has just started (under 90 s ago) without the port, it is
# quit and opened again with the port on this Mac only (127.0.0.1:9352), before he has started working in it. A T3 that has run longer is
# never restarted under him: the machine's browser lanes wait and his moves say so. At most one restart per 5 minutes.
# The LaunchAgent runs a COPY of this file at ~/Library/Application Support/outreach/bin/t3-switch.sh: launchd cannot read a script under
# ~/Documents (18 Nov 2026: it exited 127 on each of 1,422 runs and never restarted anything). After a change here, copy it there again.
PORT=${T3_BROWSER_PORT:-9352}
APP="T3 Code (Beta)"
BIN="/Applications/$APP.app/Contents/MacOS/$APP"
STATE="$HOME/Library/Application Support/outreach/t3-switch.last"
LOG="$HOME/Library/Logs/outreach/t3-switch.log"

IMPORT="$HOME/Library/Application Support/outreach/bin/t3-fb-import.sh"
line=$(ps -axo pid=,etime=,command= | grep -F "$BIN" | grep -v -E -- "--type=|\.m?c?js|grep" | head -1)
# T3 is closed: a waiting Facebook login import runs now (it needs T3 closed; see t3-fb-import.sh)
[[ -z "$line" ]] && { [[ -f "$HOME/Library/Application Support/outreach/fb-import.pending" ]] && zsh "$IMPORT"; exit 0; }
# a waiting import also makes a T3 that has its port restart once, under the same rule as below (nobody using it)
pending=0; [[ -f "$HOME/Library/Application Support/outreach/fb-import.pending" ]] && pending=1
(( pending == 0 )) && curl -s -m 2 "http://127.0.0.1:$PORT/json/version" | grep -q Electron && exit 0
etime=$(echo "$line" | awk '{print $2}')
secs=$(echo "$etime" | awk -F'[-:]' '{ if (NF==2) print $1*60+$2; else if (NF==3) print $1*3600+$2*60+$3; else print 999999 }')
last=$(cat "$STATE" 2>/dev/null || echo 0)
if (( secs > 90 )); then
  # A T3 that has run longer without the port (18 Nov 2026: it restarted by itself at 15:56 without it, Orca was closed, and from 16:10 the
  # machine had no browser at all, for hours, because this job only ever touched a T3 under 90 s old). It is restarted too, but only when
  # nobody is using it: no chat of his is working or waiting (t3 thread list) and the keyboard and mouse have been still for 5 minutes. At
  # most once per 20 minutes. T3 reopens its chats as they were.
  (( $(date +%s) - last < 1200 )) && exit 0
  idle=$(ioreg -c IOHIDSystem | awk '/HIDIdleTime/ {print int($NF/1000000000); exit}')
  (( ${idle:-0} < 300 )) && exit 0
  busy=$("$HOME/.t3/bin/t3" thread list --project "$HOME/Documents/Claude" --json 2>/dev/null | /usr/bin/python3 -c 'import json,sys
try: print(sum(1 for t in json.load(sys.stdin) if t.get("status") in ("running","queued","starting")))
except Exception: print(99)')
  (( ${busy:-99} > 0 )) && exit 0
  why="T3 has run ${secs}s without the machine's browser port, idle ${idle}s, no chat working"
else
  (( $(date +%s) - last < 300 )) && exit 0
  why="T3 started without the machine's browser port (${secs}s ago)"
fi
date +%s > "$STATE"
echo "$(date '+%F %T') $why: restarting it with the port" >> "$LOG"
osascript -e "quit app \"$APP\""
for i in {1..30}; do pgrep -f "$BIN" >/dev/null || break; sleep 1; done
(( pending )) && zsh "$IMPORT"
# 18 Nov 2026 18:05: `open -a … --args` started T3 WITHOUT the port (macOS dropped the arguments: the old T3 was not fully gone, or
# T3 restored itself). So: -n forces a fresh launch that takes the arguments, then the port is checked, and if it still does not answer, T3
# is quit once more and its binary started directly with the port
open -n -a "$APP" --args --remote-debugging-port=$PORT --remote-debugging-address=127.0.0.1
for i in {1..40}; do sleep 1; curl -s -m 2 "http://127.0.0.1:$PORT/json/version" | grep -q Electron && { echo "$(date '+%F %T') port $PORT answers" >> "$LOG"; exit 0; }; done
echo "$(date '+%F %T') port $PORT still closed after open: starting T3's binary with the port" >> "$LOG"
osascript -e "quit app \"$APP\""
for i in {1..30}; do pgrep -f "$BIN" >/dev/null || break; sleep 1; done
nohup "$BIN" --remote-debugging-port=$PORT --remote-debugging-address=127.0.0.1 >/dev/null 2>&1 &
for i in {1..40}; do sleep 1; curl -s -m 2 "http://127.0.0.1:$PORT/json/version" | grep -q Electron && { echo "$(date '+%F %T') port $PORT answers (binary)" >> "$LOG"; exit 0; }; done
echo "$(date '+%F %T') port $PORT still closed: T3 was started both ways and has no port" >> "$LOG"
