#!/bin/zsh
# Nightly Swedish supply (30 Nov 2026). Replaces the bare "source.mts --harvest 40" launchd job, which failed on 28 and 29 Nov when the
# internet was down at 19:00 and never ran again until the next night (two nights, zero Swedes checked).
#  1. wait for the internet (up to 45 min), 2. the universe: the next 60 money-first Swedes by score into the finder,
#  3. the old harvest (podcast/talk guests) after it, 4. each step retried up to 3 times. The last line is DONE or FAILED for health.mts.
cd /Users/you/outreach-machine
export CLAUDE_MAX_CONCURRENT=1
online() { curl -s -m 10 -o /dev/null -w "%{http_code}" https://api.anthropic.com/ | grep -qE "^[2-4]"; }
for i in {1..45}; do online && break; echo "$(date -u +%FT%T) offline, waiting"; sleep 60; done
online || { echo "$(date -u +%FT%T) FAILED: no internet for 45 min"; exit 1; }
run() { for t in 1 2 3; do "$@" && return 0; echo "$(date -u +%FT%T) try $t failed: $*"; sleep 300; online || sleep 600; done; return 1; }
ok=1
# (the allabolag universe as a first step was killed 30 Nov: 0 of 60, the register names the wrong person and the companies have no public face)
# (T31 Instagram via Apify taken out the same day: Adam wants the finding without Apify, and the carousels need the Apify month for photos.
# The non-stop finder, scripts/dream100/supply-sv-loop.mts, does the finding all day and night instead.)
run npx --yes tsx scripts/dream100/source.mts --harvest 40 || ok=0
# Sundays: the finder's own test on the known yeses (scripts/dream100/calibrate.sh)
[[ $(date +%u) == 7 ]] && { zsh scripts/dream100/calibrate.sh || ok=0; }
[[ $ok == 1 ]] && echo "$(date -u +%FT%T) DONE" || echo "$(date -u +%FT%T) FAILED: a step failed 3 times"
