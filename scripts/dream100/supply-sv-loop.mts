// The non-stop Swedish finder (30 Nov 2026). Adam: "I'll keep the computer open so you can literally run all day and night to find people …
// it would be perfect if we can do it without apify … if I increase I wanna be sure that I actually get more leads … a lot of times you just
// do a search, spend a lot of credits and it's not even new people or people who go through the qualification."
//
// No Apify anywhere: the Claude researcher (source.mts, his subscription, web search) one lane at a time, all day and night, with a scoreboard
// per lane. A lane earns its next turn by passing people: the lane with the best passes per run goes next, a lane that brought 0 passes in its
// last 2 runs rests for 3 days, a lane that mostly returns names already known is told so in the board. Once a day the YouTube harvest
// (yt-dlp, free) gets a turn. Pauses: a capped Claude model (model-capped.json), no internet, or another finder running. 15 minutes between
// runs so the clip engine and the reply writer always get Claude in between.
//
//   npx tsx scripts/dream100/supply-sv-loop.mts            # forever (launchd com.outreach.supplysv, KeepAlive)
//   npx tsx scripts/dream100/supply-sv-loop.mts --board    # the scoreboard
//
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = "/Users/you/outreach-machine";
const APP = path.join(os.homedir(), "Library", "Application Support", "outreach");
const BOARD = path.join(APP, "supply-sv.json");
const GAP_MIN = 15, REST_DAYS = 3, HARVEST_EVERY_H = 24;   // harvest 24 h: its queue is mostly audio guests and bureau names (30 Nov: 0 of 15)
type Lane = { runs: number; passed: number; rejected: number; last: { at: string; passed: number; rejected: number }[]; rest_until?: string | null };
type Board = { lanes: Record<string, Lane>; harvest_at?: string | null; calibrated_at?: string | null; started_at: string; total_passed: number; total_runs: number };

const now = () => new Date().toISOString();
const log = (m: string) => console.log(`[${now()}] ${m}`);
const read = (): Board => { try { return JSON.parse(fs.readFileSync(BOARD, "utf8")); } catch { return { lanes: {}, started_at: now(), total_passed: 0, total_runs: 0 }; } };
const save = (b: Board) => fs.writeFileSync(BOARD, JSON.stringify(b, null, 1));
const sleep = (min: number) => spawnSync("sleep", [String(Math.round(min * 60))]);
const online = () => spawnSync("curl", ["-s", "-m", "10", "-o", "/dev/null", "https://api.anthropic.com/"]).status === 0;
// only a SWEDISH source run blocks this loop (1 Dec 2026: the English sourcer's 4-hour run held every Swedish lane idle 01:05-05:00 UTC)
const busy = () => (spawnSync("pgrep", ["-fl", "scripts/dream100/source.mts"], { encoding: "utf8" }).stdout ?? "").split("\n").some((l) => l.includes("source.mts") && !/--market en\b/.test(l));
function capped(): boolean {
  try { const c = JSON.parse(fs.readFileSync(path.join(APP, "model-capped.json"), "utf8")) as Record<string, number>; return Object.values(c).some((t) => t > Date.now()) && Object.values(c).filter((t) => t > Date.now()).length >= 2; }
  catch { return false; }
}
function laneCount(): number { const r = spawnSync("npx", ["tsx", "scripts/dream100/source.mts", "--lanes"], { cwd: ROOT, encoding: "utf8" }); return Number(r.stdout.match(/LANES (\d+)/)?.[1] ?? 12); }

/** The next lane: never run first (newest lanes get their chance), then the best passes per run; resting lanes wait. */
function pick(b: Board, n: number): number | null {
  const t = Date.now();
  const open = [...Array(n).keys()].filter((i) => { const l = b.lanes[i]; return !l?.rest_until || Date.parse(l.rest_until) < t; });
  if (!open.length) return null;
  // newest lanes first: lanes 0-11 were read through in November, 12+ are the 30 Nov niches (first run of lane 0: 0 of 47)
  const fresh = open.filter((i) => !b.lanes[i]?.runs).sort((a, c) => c - a);
  if (fresh.length) return fresh[0];
  return open.sort((a, c) => { const A = b.lanes[a], C = b.lanes[c]; return C.passed / C.runs - A.passed / A.runs || Date.parse(A.last.at(-1)?.at ?? "0") - Date.parse(C.last.at(-1)?.at ?? "0"); })[0];
}

function runFinder(args: string[]): { passed: number; rejected: number; ok: boolean } {
  const r = spawnSync("npx", ["--yes", "tsx", "scripts/dream100/source.mts", ...args], { cwd: ROOT, encoding: "utf8", env: { ...process.env, CLAUDE_MAX_CONCURRENT: "1" }, timeout: 3 * 3600_000 });
  const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  fs.appendFileSync(path.join(os.homedir(), "Library", "Logs", "outreach", "supply-sv-runs.log"), out.slice(-20_000));
  const m = out.match(/DONE[^:]*: (\d+) inserted, (\d+) new rejects/);
  return { passed: Number(m?.[1] ?? 0), rejected: Number(m?.[2] ?? 0), ok: !!m };
}

function board() {
  const b = read();
  console.log(`since ${b.started_at.slice(0, 16)}: ${b.total_runs} runs, ${b.total_passed} Swedes passed`);
  for (const [i, l] of Object.entries(b.lanes).sort((a, c) => c[1].passed - a[1].passed)) console.log(` lane ${i.padStart(2)}: ${l.passed} passed / ${l.rejected} rejected in ${l.runs} runs${l.rest_until && Date.parse(l.rest_until) > Date.now() ? ` · resting to ${l.rest_until.slice(0, 10)}` : ""}`);
  if (b.harvest_at) console.log(` youtube harvest last ${b.harvest_at.slice(0, 16)}`);
}

if (process.argv.includes("--board")) { board(); process.exit(0); }
log(`non-stop Swedish finder: ${laneCount()} lanes`);
for (;;) {
  if (!online()) { log("offline, waiting"); sleep(5); continue; }
  if (capped()) { log("Claude models capped, waiting 30 min"); sleep(30); continue; }
  if (busy()) { sleep(3); continue; }
  const b = read();
  if (!b.harvest_at || Date.now() - Date.parse(b.harvest_at) > HARVEST_EVERY_H * 3600_000) {
    log("YouTube harvest turn (--harvest 15)");
    const r = runFinder(["--harvest", "15", "--tag", "t32-harvest"]);
    const bb = read(); bb.harvest_at = now(); bb.total_runs++; bb.total_passed += r.passed; save(bb);
    log(`harvest: ${r.passed} passed, ${r.rejected} rejected${r.ok ? "" : " (no DONE line)"}`);
    sleep(GAP_MIN); continue;
  }
  // Sundays: the finder's own test on the known yeses (calibrate.sh), once a week. Moved here 30 Nov 2026 from the nightly launchd job
  // com.outreach.sourcer, which macOS stopped reading scripts in ~/Documents (exit 127) and whose harvest this loop already runs.
  if (new Date().getDay() === 0 && (!b.calibrated_at || Date.now() - Date.parse(b.calibrated_at) > 5 * 86_400_000)) {
    log("calibration turn (calibrate.sh)");
    const c = spawnSync("zsh", ["scripts/dream100/calibrate.sh"], { cwd: ROOT, encoding: "utf8", timeout: 3 * 3600_000 });
    const bb = read(); bb.calibrated_at = now(); save(bb);
    log(`calibration: exit ${c.status}`);
    sleep(GAP_MIN); continue;
  }
  const N = laneCount();   // read every turn: a lane added to source.mts runs without a restart (30 Nov, T33)
  const i = pick(b, N);
  if (i === null) { log("every lane resting; harvest only for now"); b.harvest_at = null; save(b); sleep(60); continue; }
  log(`lane ${i}`);
  const r = runFinder(["--market", "sv", "--n", "15", "--batch", "15", "--lane", String(i), "--one-lane", "--tag", `t32-lane${i}`]);
  const bb = read();
  const l = bb.lanes[i] ?? { runs: 0, passed: 0, rejected: 0, last: [] };
  if (r.ok) {
    l.runs++; l.passed += r.passed; l.rejected += r.rejected; l.last = [...l.last, { at: now(), passed: r.passed, rejected: r.rejected }].slice(-5);
    if (l.last.length >= 2 && l.last.slice(-2).every((x) => x.passed === 0)) l.rest_until = new Date(Date.now() + REST_DAYS * 86_400_000).toISOString();
    bb.total_runs++; bb.total_passed += r.passed;
  }
  bb.lanes[i] = l; save(bb);
  log(`lane ${i}: ${r.passed} passed, ${r.rejected} rejected${r.ok ? "" : " (run failed, not counted)"}`);
  sleep(r.ok ? GAP_MIN : 30);
}
