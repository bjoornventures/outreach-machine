#!/bin/bash
# "The Mac was closed at batch time" — the recovery path.
#
# Runs every 15 minutes (StartInterval), and does nothing at all on almost every firing. It only
# exists for one case: the day's batch hour passed while the machine was asleep or shut down.
#
# launchd fires a missed StartCalendarInterval once on wake, which covers a short nap. It does not
# cover a Mac that was off through the whole 13:05-15:45 window — that day simply sends nothing,
# and the first anyone knows is the Send screen reading 12/25 the following afternoon.
#
# So: com.outreach.emailcron writes ~/Library/Application Support/outreach-cron/last-batch-day
# after any tick the API accepted. This checks for today's stamp. Missing, and past the batch
# hour, means the batch never ran — fire it now. Because launchd runs an ELAPSED StartInterval
# immediately on wake, opening the lid is itself the trigger; the day goes out within seconds of
# the machine coming back, not at tomorrow's 13:05.
#
# The full tick is what gets fired, not a send-only path: replies sync first, copy gets written,
# and the daily cap (25 first touches) plus the per-mailbox caps still hold. A late day is a
# normal day, just later.
#
# ⚠ TCC — same rule as email-cron.sh. Nothing on this path may touch ~/Documents. The installer
# mirrors this file into ~/Library/Application Support/outreach-cron/.

set -uo pipefail

SUPPORT="$HOME/Library/Application Support/outreach-cron"
LOGDIR="$HOME/Library/Logs/outreach"
LOG="$LOGDIR/email-cron.log"
STAMP="$SUPPORT/last-batch-day"

# The window. Earlier than 13:00 Bali is 07:00 Stockholm — that is a delivery-time floor, not a
# preference, and the catch-up must not undercut it. After 22:00 a "catch-up" would land in a
# Swedish afternoon on a batch nobody is watching; let it roll to tomorrow instead.
FIRST_HOUR="${OUTREACH_BATCH_HOUR:-13}"
LAST_HOUR="${OUTREACH_CATCHUP_LAST_HOUR:-22}"

mkdir -p "$LOGDIR"
ts() { date "+%Y-%m-%d %H:%M:%S"; }

HOUR=$(date "+%H"); HOUR=$((10#$HOUR))
TODAY="$(date "+%Y-%m-%d")"

[ "$HOUR" -lt "$FIRST_HOUR" ] && exit 0
[ "$HOUR" -ge "$LAST_HOUR" ] && exit 0
[ -f "$STAMP" ] && [ "$(cat "$STAMP" 2>/dev/null)" = "$TODAY" ] && exit 0

echo "$(ts) catch-up: no batch recorded for $TODAY and it is past ${FIRST_HOUR}:00 — firing the day's tick" >> "$LOG"
exec "$SUPPORT/email-cron.sh"
