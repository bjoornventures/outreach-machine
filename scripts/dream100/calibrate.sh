#!/bin/zsh
# The finder's own test (30 Nov 2026, leak pattern 1): the finder's rules rejected Tage Vik (26 Nov) and Grant Yates (28 Nov), men who
# said yes, and nothing noticed for days. Every Sunday night the known yeses go through the finder dry (--calibrate: no write, no dedupe).
# Writes ~/Library/Application Support/outreach/calibration.json; health.mts names anyone it rejected.
cd /Users/you/outreach-machine
# the men the rules SHOULD pass: Patrik (881 KSEK, under his floor) and Tage (no revenue or prices found) are left out on purpose
# T42 (2 Dec 2026): four more Swedish yeses the proof rules used to reject (co-founder/family buyer, hidden price, quiet)
SV="Anders Sandberg; Mattias Moss; Tage Vik; Sefer Grant Holmgren (Brandco); Arvid Nash; Robin Pryce; Rhys Pryce; Simon Hart"
EN="Mattias Hart; Grant Yates"
OUT=~/Library/Application\ Support/outreach/calibration.json
sv=$(npx --yes tsx scripts/dream100/source.mts --market sv --calibrate --people "$SV" 2>&1 | tee /dev/stderr | grep -o "would insert [^—]*" | sed 's/would insert //; s/ *$//' | paste -sd ';' -)
en=$(npx --yes tsx scripts/dream100/source.mts --market en --calibrate --people "$EN" 2>&1 | tee /dev/stderr | grep -o "would insert [^—]*" | sed 's/would insert //; s/ *$//' | paste -sd ';' -)
python3 - "$OUT" "$SV" "$sv" "$EN" "$en" <<'PY'
import json,sys,datetime
out,sv_all,sv_ok,en_all,en_ok=sys.argv[1:]
split=lambda s:[x.strip() for x in s.split(';') if x.strip()]
json.dump({"at":datetime.datetime.utcnow().isoformat()+"Z","sv":{"asked":split(sv_all),"passed":split(sv_ok)},"en":{"asked":split(en_all),"passed":split(en_ok)}},open(out,"w"),indent=1)
print("calibration:", len(split(sv_ok)),"/",len(split(sv_all)),"sv ·",len(split(en_ok)),"/",len(split(en_all)),"en")
PY
