#!/bin/bash
# Install the hourly tick as a launchd agent.
#
# Mirrors scripts/install-email-cron.sh exactly, for the reason spelled out in hourly-cron.sh:
# launchd cannot exec anything under ~/Documents, so the script and the token are COPIED out to
# ~/Library/Application Support/outreach-cron/ and the plist points there.
#
#   ./scripts/install-hourly-cron.sh
#
# Re-run it after editing scripts/hourly-cron.sh — the copy is what actually runs.

set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SUPPORT="$HOME/Library/Application Support/outreach-cron"
PLIST="$HOME/Library/LaunchAgents/com.outreach.hourly.plist"
LABEL="com.outreach.hourly"

mkdir -p "$SUPPORT" "$HOME/Library/Logs/outreach"
cp "$REPO/scripts/hourly-cron.sh" "$SUPPORT/hourly-cron.sh"
chmod +x "$SUPPORT/hourly-cron.sh"

# The token comes out of .env.local ONCE, at install time, into a file launchd can read. It is
# never read from ~/Documents at run time — that path is exactly what TCC blocks.
if [ ! -f "$SUPPORT/token" ]; then
  # The Keychain is the source of truth for secrets (2026-09-07); .env.local is a generated file
  # that may not exist. Fall back to it so an older checkout still installs.
  TOKEN="$(security find-generic-password -a CRON_TOKEN -s bjoorn-outreach-dashboard -w 2>/dev/null \
           | sed 's/^b64://' | base64 --decode 2>/dev/null)"
  if [ -z "$TOKEN" ] && [ -f "$REPO/.env.local" ]; then
    TOKEN="$(grep -m1 '^CRON_TOKEN=' "$REPO/.env.local" | cut -d= -f2- | tr -d '"[:space:]')"
  fi
  if [ -z "$TOKEN" ]; then echo "No CRON_TOKEN in the Keychain or .env.local"; exit 1; fi
  printf '%s' "$TOKEN" > "$SUPPORT/token"
  chmod 600 "$SUPPORT/token"
fi

cat > "$PLIST" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$SUPPORT/hourly-cron.sh</string></array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key><string>$HOME</string>
    <key>PATH</key><string>/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <!-- Every hour on the hour. StartCalendarInterval with only Minute set means "every hour at :05",
       which survives sleep better than StartInterval: a laptop that was shut lands the next slot
       rather than drifting by however long it was closed. :05 rather than :00 so it does not race
       the Fathom sync, which runs at :00 and is what this tick then reads. -->
  <key>StartCalendarInterval</key>
  <dict><key>Minute</key><integer>5</integer></dict>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/outreach/hourly.launchd.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/outreach/hourly.launchd.err</string>
</dict>
</plist>
PLIST_EOF

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed $LABEL — runs at :05 past every hour."
echo "Log: ~/Library/Logs/outreach/hourly-cron.log"
