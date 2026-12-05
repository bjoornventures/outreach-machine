// B-roll on-screen text extractor.
//
// A b-roll reel's value lives in the TEXT burned onto the footage, not in spoken
// audio — so Whisper (lib/research-analysis.ts) captures nothing useful for it.
// This module reads that on-screen text straight off the pixels:
//   download (yt-dlp) → ffmpeg scene-cut detection + one frame per segment →
//   a single `claude -p` vision call reads every frame's overlay text at once ($0,
//   subscription auth, same bridge the script engine uses) → ordered segments.
//
// Verified 2026-07-03: headless `claude -p` reads PNG frames verbatim via its Read
// tool, so no OCR dependency (Tesseract) is needed.

import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { claudeSem, transcribeSem } from "@/lib/content/concurrency";
import { HOME } from "@/lib/runtime";

const CLAUDE = `${HOME}/.local/bin/claude`;
// yt-dlp/ffmpeg/ffprobe live in miniconda; the dev server's own PATH lacks them
// (same gotcha as runner.ts transcription). Pin a rich PATH for every subprocess.
const BIN_PATH = `${os.homedir()}/.local/bin:${os.homedir()}/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`;
const WORKSPACE = `${HOME}/Documents/Claude`;

// Text often changes WITHOUT a footage cut (a caption swapping over one continuous
// clip), so scene detection alone misses it. We sample at a regular interval AND add
// scene-cut points, read text at every sample, then merge consecutive identical reads
// into real blocks — robust to text-on-cut, text-without-cut, and unchanging text.
const MAX_FRAMES = 16;         // cap frames per vision call — bounds cost + wall-clock
const MIN_INTERVAL = 1.5;      // seconds; finest sampling cadence
const SCENE_THRESHOLD = 0.3;   // ffmpeg scene score for a "cut" (bonus sample points)

export interface OnScreenSegment {
  index: number;    // 0-based order
  startSec: number;
  endSec: number;
  text: string;     // on-screen overlay text for this segment ("" if none)
}

export interface OnScreenTextResult {
  segments: OnScreenSegment[];
  structure: "single" | "multi";   // one text whole video vs. text changes across cuts
}

interface ProcResult { code: number; stdout: string; stderr: string; }

/** Spawn a process, collect stdout/stderr, resolve on close (never rejects). */
function runProc(
  cmd: string,
  args: string[],
  opts: { timeoutMs: number; input?: string; stripApiKey?: boolean } = { timeoutMs: 120000 },
): Promise<ProcResult> {
  return new Promise((resolve) => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { ANTHROPIC_API_KEY: _drop, ...rest } = process.env;
    const baseEnv = opts.stripApiKey ? rest : process.env;
    const env = { ...baseEnv, PATH: `${BIN_PATH}:${process.env.PATH ?? ""}` };
    const child = spawn(cmd, args, { env, cwd: WORKSPACE, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "", settled = false;
    const done = (code: number) => { if (!settled) { settled = true; resolve({ code, stdout, stderr }); } };
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} done(-1); }, opts.timeoutMs);
    child.stdout.on("data", d => stdout += d.toString());
    child.stderr.on("data", d => stderr += d.toString());
    child.on("close", c => { clearTimeout(timer); done(c ?? 0); });
    child.on("error", () => { clearTimeout(timer); done(-1); });
    if (opts.input !== undefined) { child.stdin.write(opts.input); child.stdin.end(); }
  });
}

/** Resolve the source to a local video file. Downloads URLs via yt-dlp. */
async function resolveVideo(input: string, tmpDir: string): Promise<{ file: string; downloaded: boolean } | null> {
  const trimmed = input.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return fs.existsSync(trimmed) ? { file: trimmed, downloaded: false } : null;
  }
  // Download under the transcription gate — it's the same class of heavy yt-dlp work.
  return transcribeSem.run(async () => {
    const out = path.join(tmpDir, "video.%(ext)s");
    const res = await runProc("yt-dlp", [
      "--no-playlist", "--no-warnings", "--quiet",
      "-f", "mp4/bestvideo+bestaudio/best", "--merge-output-format", "mp4",
      "-o", out, trimmed,
    ], { timeoutMs: 180000 });
    if (res.code !== 0) return null;
    const file = fs.readdirSync(tmpDir).map(f => path.join(tmpDir, f)).find(f => /video\.\w+$/.test(f));
    return file ? { file, downloaded: true } : null;
  });
}

/** Video duration in seconds (0 on failure). */
async function probeDuration(file: string): Promise<number> {
  const res = await runProc("ffprobe", [
    "-v", "error", "-show_entries", "format=duration",
    "-of", "default=nk=1:nw=1", file,
  ], { timeoutMs: 30000 });
  const d = parseFloat(res.stdout.trim());
  return Number.isFinite(d) && d > 0 ? d : 0;
}

/** Scene-cut timestamps (seconds) via ffmpeg scene detection. */
async function detectCuts(file: string): Promise<number[]> {
  const res = await runProc("ffmpeg", [
    "-nostdin", "-i", file,
    "-vf", `select='gt(scene,${SCENE_THRESHOLD})',showinfo`,
    "-an", "-f", "null", "-",
  ], { timeoutMs: 120000 });
  // showinfo writes to stderr: "... pts_time:1.234 ..."
  const times: number[] = [];
  for (const m of res.stderr.matchAll(/pts_time:([\d.]+)/g)) {
    const t = parseFloat(m[1]);
    if (Number.isFinite(t)) times.push(t);
  }
  return times.sort((a, b) => a - b);
}

/** Times (seconds) at which to grab a frame: regular interval ∪ scene cuts, capped. */
function computeSampleTimes(cuts: number[], duration: number): number[] {
  if (!(duration > 0)) return [1.0];
  const interval = Math.max(MIN_INTERVAL, duration / MAX_FRAMES);
  const set = new Set<number>();
  for (let t = interval / 2; t < duration; t += interval) set.add(+t.toFixed(2));
  // A frame just after each cut catches text that swaps on a footage change.
  for (const c of cuts) if (c > 0.2 && c < duration - 0.2) set.add(+(c + 0.3).toFixed(2));
  let times = [...set].sort((a, b) => a - b);
  // Enforce a minimum spacing so cut+interval points don't double-sample.
  const kept: number[] = [];
  for (const t of times) if (!kept.length || t - kept[kept.length - 1] >= MIN_INTERVAL * 0.8) kept.push(t);
  times = kept;
  // Cap: evenly sample down to MAX_FRAMES so we never flood the vision call.
  if (times.length > MAX_FRAMES) {
    const step = times.length / MAX_FRAMES;
    const s: number[] = [];
    for (let i = 0; i < MAX_FRAMES; i++) s.push(times[Math.floor(i * step)]);
    times = s;
  }
  return times.length ? times : [Math.max(0.1, duration / 2)];
}

/** Extract one frame at each sample time (sequential — machine-safety rule). */
async function sampleFrames(file: string, times: number[], tmpDir: string): Promise<string[]> {
  const frames: string[] = [];
  for (let i = 0; i < times.length; i++) {
    const out = path.join(tmpDir, `frame${i}.png`);
    const res = await runProc("ffmpeg", [
      "-nostdin", "-ss", times[i].toFixed(2), "-i", file,
      "-frames:v", "1", "-vf", "scale=-2:854", "-q:v", "3", "-y", out,
    ], { timeoutMs: 30000 });
    frames.push(res.code === 0 && fs.existsSync(out) ? out : ""); // keep index alignment
  }
  return frames;
}

/** Derive [start,end] segment ranges from sample times (boundaries = midpoints between samples). */
function segmentRanges(times: number[], duration: number): [number, number][] {
  const end = duration > 0 ? duration : (times[times.length - 1] || 1);
  return times.map((t, i) => {
    const start = i === 0 ? 0 : (times[i - 1] + t) / 2;
    const stop = i === times.length - 1 ? end : (t + times[i + 1]) / 2;
    return [start, stop] as [number, number];
  });
}

/** One vision call: read overlay text for every frame at once. Returns text per index. */
async function readFramesText(frames: string[]): Promise<string[]> {
  const present = frames.map((f, i) => ({ f, i })).filter(x => x.f);
  if (!present.length) return frames.map(() => "");
  const list = present.map(x => `Frame ${x.i + 1}: ${x.f}`).join("\n");
  const prompt = `You are an OCR engine for short-form video frames. For each frame, read ONLY the large on-screen overlay text (the caption burned onto the video). IGNORE watermarks, @handles, follower/like counts, progress bars, app UI, and any text that is part of the filmed scene (signs, labels). If a frame has NO overlay caption, output exactly (none).

Frames from ONE reel, in order:
${list}

Use the Read tool to open each image. Respond with ONLY one line per frame in this EXACT format and nothing else — no preamble, no names, no commentary:
[<frame number>] <verbatim overlay text, join wrapped lines with a single space>`;

  const res = await claudeSem.run(() =>
    runProc(CLAUDE, ["-p", "--output-format", "text"], { timeoutMs: 150000, input: prompt, stripApiKey: true }),
  );
  // Parse "[n] text" lines back onto the original frame indices
  const byIndex: Record<number, string> = {};
  for (const line of res.stdout.split("\n")) {
    const m = line.match(/^\s*\[(\d+)\]\s*(.*)$/);
    if (!m) continue;
    const n = parseInt(m[1], 10) - 1;
    let txt = m[2].trim();
    if (/^\(none\)$/i.test(txt)) txt = "";
    byIndex[n] = txt;
  }
  return frames.map((_, i) => byIndex[i] ?? "");
}

/** Collapse consecutive segments that carry identical text into one spanning block. */
function mergeIdentical(segs: OnScreenSegment[]): OnScreenSegment[] {
  const out: OnScreenSegment[] = [];
  for (const seg of segs) {
    const prev = out[out.length - 1];
    const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
    if (prev && norm(prev.text) === norm(seg.text)) {
      prev.endSec = seg.endSec; // extend the block
    } else {
      out.push({ ...seg, index: out.length });
    }
  }
  return out.map((s, i) => ({ ...s, index: i }));
}

/**
 * Read the on-screen text (and its cut structure) off a b-roll reel.
 * Returns ordered, time-stamped segments. `structure` is "single" when one caption
 * spans the whole video, "multi" when the text changes across cuts.
 * Never throws — returns empty segments on failure so callers can message cleanly.
 */
export async function extractOnScreenText(input: string): Promise<OnScreenTextResult> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "broll-vision-"));
  try {
    const resolved = await resolveVideo(input, tmpDir);
    if (!resolved) return { segments: [], structure: "single" };

    const duration = await probeDuration(resolved.file);
    const cuts = await detectCuts(resolved.file);
    const times = computeSampleTimes(cuts, duration);
    const frames = await sampleFrames(resolved.file, times, tmpDir);
    const texts = await readFramesText(frames);
    const ranges = segmentRanges(times, duration);

    const raw: OnScreenSegment[] = ranges.map(([startSec, endSec], i) => ({
      index: i,
      startSec: +startSec.toFixed(2),
      endSec: +endSec.toFixed(2),
      text: texts[i] ?? "",
    }));
    const segments = mergeIdentical(raw);

    const nonEmpty = segments.filter(s => s.text);
    const structure: "single" | "multi" = nonEmpty.length <= 1 ? "single" : "multi";
    return { segments, structure };
  } catch {
    return { segments: [], structure: "single" };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}
