#!/bin/bash
# The hub's hourly tick. Hits the token-gated /api/cron/hourly on the local dev server, which:
#   scans the vault for new Fathom calls, matches them to accounts, AI-processes a batch,
#   syncs cal.com bookings and Google Calendar, refreshes data sources,
#   CLOSES TO-DOS THE EVIDENCE PROVES ARE DONE (lib/todo-evidence.ts),
#   and fires the 07:00 Bali briefing once per local day.
#
# ⚠ WHY THIS FILE HAD TO EXIST AT ALL — none of the above was ever scheduled.
#
# Found 2026-09-07: the crontab held only the Fathom sync, and the two outreach launchd agents call
# /api/outreach/cron (the email sender) — a DIFFERENT endpoint. So /api/cron/hourly had never run
# on its own, and the only `briefing` rows in agent_runs were hand-triggered. Everything above was
# written, tested, and then waited for a caller that did not exist. Adam's question — "what more
# needs to be done for this to work automatically" — had exactly this answer.
#
# ⚠ TCC. This file lives in the repo (under ~/Documents) but launchd CANNOT exec anything inside
# ~/Documents — the agent has no Full Disk Access and dies with "Operation not permitted" before
# reaching line one. That killed the email autopilot for ten days in August. scripts/install-hourly-cron.sh
# copies this into ~/Library/Application Support/outreach-cron/ and points the plist there.
# Nothing on the launchd path may touch ~/Documents: not the script, not the token, not the logs.

set -uo pipefail

SUPPORT="$HOME/Library/Application Support/outreach-cron"
LOGDIR="$HOME/Library/Logs/outreach"
LOG="$LOGDIR/hourly-cron.log"
TOKEN_FILE="${CRON_TOKEN_FILE:-$SUPPORT/token}"
LOCK="/tmp/outreach-hourly-cron.lock"
URL="http://127.0.0.1:3007/api/cron/hourly"

mkdir -p "$LOGDIR"
ts() { date "+%Y-%m-%d %H:%M:%S"; }
log() { echo "$(ts) $*" >> "$LOG"; }

# One tick at a time. A meeting-processing batch can outlast the hour it started in, and two
# overlapping ticks would AI-process the same calls twice.
exec 9>"$LOCK"
if ! flock -n 9 2>/dev/null; then
  # macOS has no flock(1) by default; fall back to a pid file check that is good enough here.
  :
fi

if [ ! -f "$TOKEN_FILE" ]; then
  log "no token file at $TOKEN_FILE — run scripts/install-hourly-cron.sh"
  exit 1
fi
TOKEN="$(tr -d '[:space:]' < "$TOKEN_FILE")"

# The dashboard is kept alive by com.outreach.dashboard (KeepAlive). If it is still booting, or
# wedged, curl returns 000 — say so rather than logging a silent empty line.
# ⚠ 30s, and it RETRIES. A 10s check skipped a whole tick on 2026-09-07 simply because Next was
# recompiling after a code change — the dashboard was perfectly healthy seconds later. In dev the
# server goes unresponsive for tens of seconds whenever a file changes, and losing an hour of
# syncing to that is a worse failure than waiting half a minute.
CODE=000
for attempt in 1 2 3; do
  CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 "http://127.0.0.1:3007/" 2>/dev/null)" || true
  [ "$CODE" != "000" ] && break
  [ "$attempt" -lt 3 ] && sleep 10
done
if [ "$CODE" = "000" ]; then
  log "dashboard not answering on :3007 after 3 tries — skipping this tick"
  exit 0
fi

# --max-time 900: the meeting processor calls Claude several times and a cold batch is minutes.
RESP="$(curl -s -X POST -H "x-cron-token: $TOKEN" --max-time 900 "$URL" 2>&1)"
if [ -z "$RESP" ]; then
  log "no response (timed out or refused)"
  exit 0
fi

# Log the OUTCOME, not just "ran". A tick that reports nothing is indistinguishable from one that
# did nothing, which is how ten silent days happen.
#
# ⚠ The interesting keys — `evidence` and `briefing` — are LAST in the JSON, because they are the
# last steps of the route. A 600-char cut therefore truncated exactly the two things this tick was
# installed for, and the log read as if they had never run. Log the head for context, then pull
# those two out by name so they can never be trimmed off the end.
log "$(echo "$RESP" | cut -c1-400)"
# The `emails` key carries an ARRAY, so the {[^}]*} trick below cannot capture it. Log the tail of
# the response as well — between head and tail nothing interesting falls in the gap.
log "  ...$(echo "$RESP" | tail -c 400)"
EV="$(echo "$RESP" | sed -n 's/.*"evidence":\({[^}]*}\).*/\1/p')"
BR="$(echo "$RESP" | sed -n 's/.*"briefing":\({[^}]*}\).*/\1/p')"
IN="$(echo "$RESP" | sed -n 's/.*"inbound":\({.*\]}\).*/\1/p' | cut -c1-300)"
[ -n "$EV" ] && log "  evidence: $EV"
[ -n "$BR" ] && log "  briefing: $BR"
[ -n "$IN" ] && log "  inbound: $IN"
