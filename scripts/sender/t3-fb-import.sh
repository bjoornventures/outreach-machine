#!/bin/zsh
# Puts Adam's real Facebook login into T3's browser: the one Orca's browser holds (user 100003355202192, the account the machine sent from on
# Orca until 18 Nov 2026). Logging in by hand in T3 with his hotmail address lands on another, empty account (61590796139515, linked to his
# Instagram in Accounts Center), so his password cannot do it. Both browsers keep cookies unencrypted in the same format: the .facebook.com and
# .messenger.com rows are copied over, replacing T3's. T3 reads cookies only when it starts, so this runs ONLY while T3 is closed: called by
# t3-switch.sh while the file fb-import.pending exists (between its quit and its open, or when T3 is not running). Removes the file when done.
APP="$HOME/Library/Application Support/outreach"
SRC="$HOME/Library/Application Support/orca/Partitions/orca-browser/Cookies"
LOG="$HOME/Library/Logs/outreach/t3-switch.log"
[[ -f "$APP/fb-import.pending" ]] || exit 0
pgrep -f "/Applications/T3 Code" >/dev/null && { echo "$(date '+%F %T') fb import: T3 is running, waits" >> "$LOG"; exit 1; }
for DST in "$HOME/Library/Application Support/t3code-v2/Partitions"/t3code-preview-*/Cookies; do
  [[ -f "$DST" ]] || continue
  cp "$DST" "$DST.before-fb-import" 2>/dev/null
  /usr/bin/sqlite3 "$DST" "ATTACH '$SRC' AS o; BEGIN; DELETE FROM cookies WHERE host_key LIKE '%facebook.com' OR host_key LIKE '%messenger.com'; INSERT INTO cookies SELECT * FROM o.cookies WHERE host_key LIKE '%facebook.com' OR host_key LIKE '%messenger.com'; COMMIT;" \
    && echo "$(date '+%F %T') fb import: Orca's Facebook login copied into $(basename "$(dirname "$DST")") ($(/usr/bin/sqlite3 "$DST" "select value from cookies where name='c_user' and host_key like '%facebook.com'"))" >> "$LOG"
done
rm -f "$APP/fb-import.pending"
