#!/bin/bash
# Installs the email autopilot as a launchd agent — TCC-safe.
#
# Why an installer at all: launchd agents get no Full Disk Access, so anything they exec, read or
# write inside ~/Documents fails with "Operation not permitted". The previous plist pointed straight
# at scripts/email-cron.sh in the repo and every tick for ten days died before running a line of it.
# So this mirrors three things out of ~/Documents:
#   script → ~/Library/Application Support/outreach-cron/email-cron.sh
#   token  → ~/Library/Application Support/outreach-cron/token          (chmod 600)
#   logs   → ~/Library/Logs/outreach/
# Re-run after editing scripts/email-cron.sh or rotating CRON_TOKEN. Idempotent.

set -euo pipefail

PROJECT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SUPPORT="$HOME/Library/Application Support/outreach-cron"
LOGDIR="$HOME/Library/Logs/outreach"
PLIST="$HOME/Library/LaunchAgents/com.outreach.emailcron.plist"
LABEL="com.outreach.emailcron"
CATCHUP_PLIST="$HOME/Library/LaunchAgents/com.outreach.emailcron.catchup.plist"
CATCHUP_LABEL="com.outreach.emailcron.catchup"
RESEARCH_PLIST="$HOME/Library/LaunchAgents/com.outreach.research.plist"
RESEARCH_LABEL="com.outreach.research"

mkdir -p "$SUPPORT" "$LOGDIR" "$HOME/Library/LaunchAgents"

install -m 755 "$PROJECT/scripts/email-cron.sh" "$SUPPORT/email-cron.sh"
install -m 755 "$PROJECT/scripts/email-catchup.sh" "$SUPPORT/email-catchup.sh"
install -m 755 "$PROJECT/scripts/research-cron.sh" "$SUPPORT/research-cron.sh"

# The Keychain is the source of truth for secrets (2026-09-07); .env.local is generated and may not
# exist at all. Fall back to it so an older checkout still installs.
TOKEN="$(security find-generic-password -a CRON_TOKEN -s bjoorn-outreach-dashboard -w 2>/dev/null \
         | sed 's/^b64://' | base64 --decode 2>/dev/null || true)"
if [ -z "$TOKEN" ]; then
  TOKEN="$(grep -m1 '^CRON_TOKEN=' "$PROJECT/.env.local" 2>/dev/null | cut -d= -f2- | tr -d '"'"'"' \r' || true)"
fi
if [ -z "${TOKEN:-}" ]; then
  echo "ERROR: CRON_TOKEN not in the Keychain (bjoorn-outreach-dashboard) or $PROJECT/.env.local." >&2; exit 1
fi
printf '%s' "$TOKEN" > "$SUPPORT/token"
chmod 600 "$SUPPORT/token"

cat > "$PLIST" <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>

  <!-- Every path below is OUTSIDE ~/Documents. See the header of email-cron.sh. -->
  <key>ProgramArguments</key>
  <array>
    <string>$SUPPORT/email-cron.sh</string>
  </array>

  <!-- Machine is Asia/Makassar (UTC+8); prospects are Swedish (CEST, UTC+2).
       Bali 13:00 = Stockholm 07:00, so every hour below lands inside Swedish business hours.
       Going earlier than 13:00 Bali is not free: it would deliver before 07:00 Swedish time.
       That is the floor, not a preference.

       EVERYTHING DONE BEFORE 16:00 BALI. Adam asked for the day to be finished by his afternoon,
       so the batch and all of its catch-ups are packed into 13:05-15:45 rather than trailing to
       the evening.

       Four ticks, not one, because a tick ships only what is DUE when it runs — and the 13:00
       batch was skipped outright on 2026-08-24 when the dashboard hung. Each later tick is a full
       catch-up: it re-syncs replies, writes copy that is still missing, and sends everything due
       including follow-ups. Volume safety is the per-mailbox cap (30), the daily first-touch
       budget (25) and the 45s gap between sends, not the hour.

       ⚠ These four values are the LIVE schedule. This file used to say 13/17/21 while the
       installed plist said 13:05/14/15/15:45 — so re-running the installer would silently have
       rolled the schedule back. Edit here, then re-run; never hand-edit the plist. -->
  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Hour</key><integer>13</integer><key>Minute</key><integer>5</integer></dict>
    <dict><key>Hour</key><integer>14</integer><key>Minute</key><integer>0</integer></dict>
    <dict><key>Hour</key><integer>15</integer><key>Minute</key><integer>0</integer></dict>
    <dict><key>Hour</key><integer>15</integer><key>Minute</key><integer>45</integer></dict>
  </array>

  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOME</key>
    <string>$HOME</string>
  </dict>

  <key>WorkingDirectory</key>
  <string>$SUPPORT</string>

  <key>StandardOutPath</key>
  <string>$LOGDIR/email-cron.launchd.log</string>
  <key>StandardErrorPath</key>
  <string>$LOGDIR/email-cron.launchd.err</string>

  <!-- Not RunAtLoad: installing this should not fire an unscheduled send. -->
</dict>
</plist>
PLISTEOF

# ── the wake catch-up ────────────────────────────────────────────────────────
#
# A second agent, because one job cannot tell a calendar firing from an interval firing. This one
# runs every 15 minutes and exits instantly unless today's batch never ran (see email-catchup.sh).
# It is what turns "my Mac was shut at noon" from a lost day into a late one: launchd runs an
# elapsed StartInterval immediately on wake, so opening the lid fires the day's batch.
cat > "$CATCHUP_PLIST" <<CATCHEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$CATCHUP_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$SUPPORT/email-catchup.sh</string>
  </array>
  <key>StartInterval</key>
  <integer>900</integer>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOME</key>
    <string>$HOME</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>$SUPPORT</string>
  <key>StandardOutPath</key>
  <string>$LOGDIR/email-catchup.launchd.log</string>
  <key>StandardErrorPath</key>
  <string>$LOGDIR/email-catchup.launchd.err</string>
  <!-- RunAtLoad is safe here and wanted: the guard in email-catchup.sh is what decides, and a
       login after a day off is exactly the moment the batch should go. -->
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
CATCHEOF

launchctl bootout "gui/$UID/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$UID" "$PLIST"
launchctl bootout "gui/$UID/$CATCHUP_LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$UID" "$CATCHUP_PLIST"

# ── weekly research loop ────────────────────────────────────────────────────────────────────────
# Monday 16:30 Bali. AFTER the day's send window (13:05-15:45) so the week just gone is complete,
# and on a Monday so the finding is in front of Adam at the start of a week he can still change.
cat > "$RESEARCH_PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$RESEARCH_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$SUPPORT/research-cron.sh</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Weekday</key><integer>1</integer>
    <key>Hour</key><integer>16</integer>
    <key>Minute</key><integer>30</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>$LOGDIR/research.launchd.log</string>
  <key>StandardErrorPath</key>
  <string>$LOGDIR/research.launchd.err</string>
  <!-- Not RunAtLoad: reinstalling should not fire an unscheduled analysis. It is read-only apart
       from the vault file, but a surprise rewrite of that file is still a surprise. -->
</dict>
</plist>
PLIST

launchctl bootout "gui/$UID/$RESEARCH_LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$UID" "$RESEARCH_PLIST"

echo "installed $LABEL + $CATCHUP_LABEL"
echo "  script $SUPPORT/email-cron.sh"
echo "  token  $SUPPORT/token (600)"
echo "  catchup $SUPPORT/email-catchup.sh (every 15 min, fires only if today never ran)"
echo "  research $SUPPORT/research-cron.sh (Mondays 16:30) -> $LOGDIR/research.log"
echo "  stamp  $SUPPORT/last-batch-day"
echo "  logs   $LOGDIR/email-cron.log"
echo "Smoke test (no sends):  \"$SUPPORT/email-cron.sh\" '?score=0&generate=0'"
