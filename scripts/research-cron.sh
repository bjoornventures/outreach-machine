#!/bin/bash
# Weekly outreach research loop.
#
# Deliberately the SMALL sibling of email-cron.sh, and it copies that file's hard-won rules:
#   * every path outside ~/Documents (launchd agents are refused access there — that is what killed
#     the email autopilot silently for ten days in August)
#   * wait for the dashboard rather than skipping, because a missed weekly slot is a missed WEEK
#   * warm the route before the timed call: in dev, an API route compiles on first hit and pulling
#     the outreach graph cold has measured over 900s, longer than curl's own timeout
#   * log the OUTCOME, never just "started"
#
# Unlike the autopilot this runs inline — it is a few Supabase reads, ~20s — so there is no run row
# to poll and no lock: two overlapping research runs would only compute the same numbers twice.
set -u

SUPPORT="$HOME/Library/Application Support/outreach-cron"
TOKEN_FILE="$SUPPORT/token"
LOGDIR="$HOME/Library/Logs/outreach"
LOG="$LOGDIR/research.log"
BASE="http://127.0.0.1:3007/api/outreach/research"

mkdir -p "$LOGDIR"
ts() { date "+%Y-%m-%d %H:%M:%S"; }

if [ ! -f "$TOKEN_FILE" ]; then
  echo "$(ts) ERROR: no token at $TOKEN_FILE — run scripts/install-email-cron.sh" >> "$LOG"; exit 1
fi
TOKEN="$(tr -d ' \r\n' < "$TOKEN_FILE")"
[ -z "$TOKEN" ] && { echo "$(ts) ERROR: token file is empty" >> "$LOG"; exit 1; }

# Wait up to 5 minutes for the dashboard, checked every 10s.
WAITED=0
while [ "$WAITED" -lt 300 ]; do
  CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "http://127.0.0.1:3007/" 2>/dev/null)" || true
  [ "$CODE" != "000" ] && [ -n "$CODE" ] && break
  sleep 10
  WAITED=$((WAITED + 10))
done
if [ "$WAITED" -ge 300 ]; then
  echo "$(ts) ERROR: dashboard not answering on :3007 after 5m — research skipped" >> "$LOG"; exit 1
fi

# Compile the route before the real call (see header).
curl -s -o /dev/null --max-time 900 -H "x-cron-token: $TOKEN" "$BASE?days=7&write=0" 2>/dev/null || true

echo "$(ts) research start" >> "$LOG"
RESP="$(curl -s -X POST -H "x-cron-token: $TOKEN" --max-time 600 "$BASE?days=7" 2>&1)"

# ⚠ PARSE THE JSON WITH A PARSER.
#
# The first version pulled the headline and findings out with sed and split the notes array on
# commas — and the findings CONTAIN commas, so one of three was silently dropped from the log on
# the very first run. A report that quietly loses a third of its findings is worse than no report,
# because it still looks complete.
printf '%s' "$RESP" | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    print("PARSE_FAIL")
    raise SystemExit(0)
if not d.get("ok"):
    print("PARSE_FAIL")
    raise SystemExit(0)
print("HEADLINE\t" + str(d.get("headline", "")))
for n in d.get("notes", []):
    print("NOTE\t" + str(n))
w, e = d.get("written"), d.get("writeError")
print("WROTE\t" + (w if w else ""))
if e:
    print("WRITEERR\t" + str(e))
' > "$SUPPORT/.research-parsed" 2>/dev/null

if grep -q "^PARSE_FAIL$" "$SUPPORT/.research-parsed" 2>/dev/null || [ ! -s "$SUPPORT/.research-parsed" ]; then
  echo "$(ts) ERROR: unreadable response — $(printf '%s' "$RESP" | head -c 300)" >> "$LOG"
else
  while IFS=$'\t' read -r kind val; do
    case "$kind" in
      HEADLINE) echo "$(ts) $val" >> "$LOG" ;;
      NOTE)     echo "$(ts)   - $val" >> "$LOG" ;;
      WROTE)    if [ -n "$val" ]; then echo "$(ts) wrote $val" >> "$LOG"
                else echo "$(ts) WARN: vault file was not written" >> "$LOG"; fi ;;
      WRITEERR) echo "$(ts) WARN: vault write failed — $val" >> "$LOG" ;;
    esac
  done < "$SUPPORT/.research-parsed"
fi
rm -f "$SUPPORT/.research-parsed"
echo "$(ts) research end" >> "$LOG"
