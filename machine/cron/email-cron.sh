#!/bin/bash
# Outreach autopilot tick. Hits the token-gated /api/outreach/cron on the local dev server, which
# syncs replies+bounces, syncs bookings, tops the lead pool up when it runs low, drains
# score+generate, sends every due EMAIL touch within warm-up caps, and counts what is left waiting
# for a human.
#
# CUT OVER 2026-08-23 from /api/email/cron (the old email_prospects pipeline) to the unified one.
# The new lane was proved first: 26 first emails sent by hand through exactly this code path with
# zero failures and zero bounces. LinkedIn and Instagram touches are NOT sent by this — they are
# queued for Adam, by policy, because automating them restricted the account four times.
#
# ⚠ TCC. This file lives in the repo (under ~/Documents) but launchd CANNOT exec anything inside
# ~/Documents — the agent has no Full Disk Access, and every tick from 2026-08-12 to 2026-08-22 died
# with "Operation not permitted" before reaching a single line of it. scripts/install-email-cron.sh
# therefore copies this into ~/Library/Application Support/outreach-cron/ and points the plist there.
# Nothing on the launchd path may touch ~/Documents: not the script, not the token, not the logs.
# Edit this copy, then re-run the installer.

set -uo pipefail

SUPPORT="$HOME/Library/Application Support/outreach-cron"
LOGDIR="$HOME/Library/Logs/outreach"
LOG="$LOGDIR/email-cron.log"
TOKEN_FILE="${CRON_TOKEN_FILE:-$SUPPORT/token}"
LOCK="/tmp/outreach-email-cron.lock"
# Optional query flags, e.g. ./email-cron.sh "?score=0&generate=0" for a fast plumbing test.
URL="http://127.0.0.1:3007/api/outreach/cron${1:-}"

mkdir -p "$LOGDIR"
ts() { date "+%Y-%m-%d %H:%M:%S"; }

# A tick can run for many minutes (sends are paced 20-45s apart). Never let two overlap —
# two concurrent senders would blow through a mailbox's daily cap.
if ! mkdir "$LOCK" 2>/dev/null; then
  # Stale lock guard: if the lock is older than 2h, the previous run died. Take it over.
  if [ -n "$(find "$LOCK" -maxdepth 0 -mmin +120 2>/dev/null)" ]; then
    echo "$(ts) stale lock (>2h) — reclaiming" >> "$LOG"
    rmdir "$LOCK" 2>/dev/null || true
    mkdir "$LOCK" 2>/dev/null || { echo "$(ts) could not reclaim lock, skipping" >> "$LOG"; exit 0; }
  else
    echo "$(ts) previous run still going — skipping this tick" >> "$LOG"
    exit 0
  fi
fi
trap 'rmdir "$LOCK" 2>/dev/null || true' EXIT

# The token is mirrored out of .env.local by the installer, because .env.local is unreadable from
# here. If it's missing the installer was never run (or the token rotated) — say which.
if [ ! -f "$TOKEN_FILE" ]; then
  echo "$(ts) ERROR: no token at $TOKEN_FILE — run scripts/install-email-cron.sh" >> "$LOG"; exit 1
fi
TOKEN="$(tr -d ' \r\n' < "$TOKEN_FILE")"
if [ -z "$TOKEN" ]; then
  echo "$(ts) ERROR: token file is empty — re-run scripts/install-email-cron.sh" >> "$LOG"; exit 1
fi

# Is the dashboard actually up? (launchd runs `npm run dev`; if it died, say so loudly.)
# WAIT FOR THE DASHBOARD, do not skip.
#
# launchd fires a missed StartCalendarInterval once on wake — which is exactly the case that
# matters here: the Mac is shut when the batch is due, Adam opens it at some point after, and the
# day's outreach depends on this tick running. But the dashboard is itself a launchd agent that
# needs a few seconds to boot, and this check used to exit instantly if it was not up yet. The
# missed slot fired, found nothing listening, and the day sent nothing.
#
# Up to 5 minutes of patience, checked every 10s. Cheap, and it turns "the laptop was closed at
# one" from a lost day into a late one.
# ⚠ `curl -w '%{http_code}'` ALREADY PRINTS 000 on a refused connection, and then exits
# non-zero — so the old `$(curl ... || echo 000)` produced the two-line string "000\n000",
# which is not equal to "000", so the health check passed while nothing was listening. It has
# never actually detected a down dashboard. Take the LAST line and compare that.
dashboard_code() {
  local out
  out="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "http://127.0.0.1:3007/" 2>/dev/null)" || true
  printf '%s' "${out##*$'\n'}"
}

# A HUNG dashboard looks exactly like a down one here (curl --max-time 10 returns 000 either way),
# but launchd cannot tell the difference: com.outreach.dashboard is still "running", so it never
# restarts it and we wait out the full 300s for a process that is never coming back.
#
# That is not hypothetical. On 2026-08-24 the Send screen mounted 154 concurrent banner lookups,
# the server stopped answering, and the 13:00 batch was skipped — the day's emails did not go out,
# and neither did the 17:00 or 21:00 catch-ups until someone noticed by hand.
#
# So: wait a minute, and if it is still silent, kick the dashboard job ONCE and keep waiting.
# Restarting a stuck server is strictly better than skipping a day of sends, and the double-run
# guard on the API side means a restart can never duplicate a send.
kick_dashboard() {
  launchctl kickstart -k "gui/$(id -u)/com.outreach.dashboard" >/dev/null 2>&1 \
    && echo "$(ts) dashboard was not answering — restarted com.outreach.dashboard" >> "$LOG" \
    || echo "$(ts) WARN: could not restart com.outreach.dashboard" >> "$LOG"
}

WAITED=0
KICKED=0
until [ "$(dashboard_code)" != "000" ] && [ -n "$(dashboard_code)" ]; do
  if [ "$WAITED" -ge 300 ]; then
    echo "$(ts) ERROR: dashboard still not responding on :3007 after ${WAITED}s — tick skipped" >> "$LOG"
    exit 1
  fi
  [ "$WAITED" = "0" ] && echo "$(ts) dashboard not up yet — waiting for it" >> "$LOG"
  if [ "$WAITED" -ge 60 ] && [ "$KICKED" = "0" ]; then kick_dashboard; KICKED=1; fi
  sleep 10
  WAITED=$((WAITED + 10))
done
[ "$WAITED" -gt 0 ] && echo "$(ts) dashboard came up after ${WAITED}s" >> "$LOG"

# ── WARM THE ROUTE BEFORE THE TIMED POST ────────────────────────────────────────────────────────
#
# The health check above hits `/`, which only proves the server answers — it compiles the home
# route and nothing else. In dev, /api/outreach/cron is compiled on its FIRST hit, and that route
# pulls in the whole outreach graph (imapflow, mailparser, the day runner). On a just-booted server
# on this machine that cold compile took over 900 seconds — longer than the POST's own timeout, so
# curl gave up, the log recorded an empty line, and no run was ever created. Observed 2026-09-02
# 20:47, immediately after a restart: exactly the "Mac was closed, opens at some point after"
# case the catch-up agent exists to rescue.
#
# A GET with no runId is the cheapest possible request that still compiles the module: it is
# rejected with a 400 having touched nothing. Generous timeout, because compiling is the point.
WARM_START=$(date +%s)
curl -s -o /dev/null --max-time 900 -H "x-cron-token: $TOKEN" "${URL%%\?*}" 2>/dev/null || true
WARM_SECS=$(( $(date +%s) - WARM_START ))
[ "$WARM_SECS" -gt 20 ] && echo "$(ts) route compiled in ${WARM_SECS}s (cold start)" >> "$LOG"

echo "$(ts) tick start" >> "$LOG"
RESP="$(curl -s -X POST -H "x-cron-token: $TOKEN" --max-time 900 "$URL" 2>&1)"
echo "$(ts) $RESP" >> "$LOG"

# ── WAIT FOR THE RUN, AND LOG WHAT IT ACTUALLY DID ──────────────────────────────────────────────
#
# ⚠ WITHOUT THIS BLOCK THIS LOG IS WORTHLESS.
#
# POST detaches the run and answers instantly, so every line here used to read
# `{"ok":true,...,"started":true}` — the same line whether the tick sent 47 emails or hung on IMAP
# for two and a half hours. On 2026-09-02 both happened and the log could not tell them apart.
#
# Polling also restores the meaning of the lock at the top of this file. That lock was released
# about two seconds after it was taken, while the real work ran on for hours server-side, so it
# never actually prevented the overlap it was written to prevent. Holding it until the run
# finishes is what makes "never let two overlap" true.
#
# The budget is under the ~55 min gap between calendar slots: if a run outlives it, we release the
# lock and let the next tick decide. The server has its own 45-minute deadline
# (lib/outreach-jobs.ts), so a hung run fails itself rather than blocking the lane forever.
RUN_ID="$(printf '%s' "$RESP" | sed -n 's/.*"runId":"\([^"]*\)".*/\1/p')"
if [ -n "$RUN_ID" ]; then
  WAIT_BUDGET=2400   # 40 minutes
  WAITED_RUN=0
  while [ "$WAITED_RUN" -lt "$WAIT_BUDGET" ]; do
    STAT="$(curl -s -H "x-cron-token: $TOKEN" --max-time 30 "${URL%%\?*}?runId=$RUN_ID" 2>/dev/null)"
    case "$STAT" in
      *'"status":"done"'*|*'"status":"error"'*)
        SUMMARY="$(printf '%s' "$STAT" | sed -n 's/.*"summary":"\([^"]*\)".*/\1/p')"
        SECS="$(printf '%s' "$STAT" | sed -n 's/.*"seconds":\([0-9]*\).*/\1/p')"
        echo "$(ts) result (${SECS:-?}s): ${SUMMARY:-$STAT}" >> "$LOG"
        break
        ;;
    esac
    sleep 30
    WAITED_RUN=$((WAITED_RUN + 30))
  done
  [ "$WAITED_RUN" -ge "$WAIT_BUDGET" ] && \
    echo "$(ts) WARN: run $RUN_ID still going after $((WAIT_BUDGET / 60))m — releasing the lock, the next tick will find it" >> "$LOG"
else
  echo "$(ts) WARN: no runId in the response — cannot report what this tick did" >> "$LOG"
fi

# THE DAY STAMP — what makes "the laptop was closed at batch time" recoverable.
#
# The calendar slots below only help if the Mac is awake for one of them. launchd does fire a
# missed StartCalendarInterval once on wake, but only once and only for a slot it actually
# tracked; a Mac shut through the whole window still loses the day. So a second agent
# (com.outreach.emailcron.catchup, every 15 min) watches this file: no stamp for today and it is
# past the batch hour means the batch never ran, and it fires this script. On wake, launchd runs
# an elapsed StartInterval immediately — so opening the lid IS the trigger.
#
# Written only when the API actually accepted the tick. A run that could not start leaves no
# stamp, so the catch-up keeps trying rather than recording a day that never sent.
case "$RESP" in
  *'"ok":true'*) date "+%Y-%m-%d" > "$SUPPORT/last-batch-day" ;;
  *) echo "$(ts) WARN: tick did not report ok — no day stamp written, catch-up will retry" >> "$LOG" ;;
esac
echo "$(ts) tick end" >> "$LOG"
