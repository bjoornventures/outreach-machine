#!/bin/bash
# Every 5 minutes: start the Mac's person-job drain, so a Pipeline card dragged to "Create value" on
# the hosted hub gets its clip within minutes (29 Oct 2026). The route answers at once and refuses to
# run twice. Lives here, not in ~/Documents, for TCC (see hourly-cron.sh).
TOKEN="$(tr -d '[:space:]' < "$HOME/Library/Application Support/outreach-cron/token")"
curl -s -X POST -H "x-cron-token: $TOKEN" --max-time 20 "http://127.0.0.1:3007/api/cron/value" >/dev/null 2>&1 || true

# Watchdog (12 Nov 2026): the outreach operator writes a heartbeat every cycle. No beat for 40 minutes between 07 and 23 Bali, or the
# hub not answering, = a push to Adam's phone and Mac, at most once an hour. A stopped machine must never be silent.
APP="$HOME/Library/Application Support/outreach"; WD="$APP/watchdog-last"
HOUR=$(TZ=Asia/Makassar date +%H); NOW=$(date +%s)
if [ "$HOUR" -ge 7 ] && [ "$HOUR" -lt 23 ]; then
  PROBLEM=""
  if [ -f "$APP/heartbeat" ]; then
    LAST=$(date -j -f "%Y-%m-%dT%H:%M:%S" "$(cut -c1-19 "$APP/heartbeat")" +%s 2>/dev/null || echo 0)
    LAST=$((LAST + $(date +%z | awk '{s=substr($0,1,1); h=substr($0,2,2); m=substr($0,4,2); print (s=="-"?-1:1)*(h*3600+m*60)}')))
    [ $((NOW - LAST)) -gt 2400 ] && PROBLEM="The outreach machine has stopped: no sign of life for $(( (NOW - LAST) / 60 )) minutes."
  fi
  CODE=$(curl -s -o /dev/null -w "%{http_code}" --max-time 10 http://127.0.0.1:3007/login || echo 000)
  [ "$CODE" != "200" ] && PROBLEM="${PROBLEM} The hub on the Mac is not answering (HTTP $CODE)."
  if [ -n "$PROBLEM" ]; then
    PREV=$(cat "$WD" 2>/dev/null || echo 0)
    if [ $((NOW - PREV)) -gt 3600 ]; then
      echo "$NOW" > "$WD"
      TOPIC=$(cat "$HOME/Library/Application Support/outreach-cron/ntfy-topic" 2>/dev/null)
      [ -n "$TOPIC" ] && curl -s --max-time 10 -H "Title: Outreach machine needs you" -H "Priority: high" -d "$PROBLEM" "https://ntfy.sh/$TOPIC" >/dev/null 2>&1
      osascript -e "display notification \"$PROBLEM\" with title \"Outreach machine needs you\" sound name \"Basso\"" >/dev/null 2>&1
    fi
  fi
fi
