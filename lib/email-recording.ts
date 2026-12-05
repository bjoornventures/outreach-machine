// Recording → clips handoff. Pulls the Riverside/Drive recording for a booked prospect into a
// staging folder, extracts the speech map with the video_kit Silero-VAD silence detector (the
// silence-cutting Adam likes), and marks it ready for the /video-editing pipeline to finish
// (clips, captions, title hooks, b-roll). Final render stays in that pipeline — this is the
// one-click ingest + first pass.

import { spawn } from "child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, statSync } from "fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import os from "os";
import path from "path";
import { getProspect, setRecording, saveClips, updateProspect } from "./email-prospects";
import { deriveAccentColor } from "./email-brand";
import type { EmailClip } from "./email-types";

const STAGING_ROOT = path.join(os.homedir(), "Documents/Claude/outreach-recordings");
const VAD = path.join(os.homedir(), ".claude/lib/video_kit/scripts/silence_detect_vad.py");
const RICH_PATH = `${os.homedir()}/.local/bin:${os.homedir()}/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`;
// The video_kit VAD deps (silero_vad/onnxruntime) live in the SYSTEM python's user site-packages,
// NOT homebrew/conda — so invoke it explicitly. Overridable via VIDEO_KIT_PYTHON.
const VAD_PYTHON = process.env.VIDEO_KIT_PYTHON || "/usr/bin/python3";

function run(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env: { ...process.env, PATH: `${RICH_PATH}:${process.env.PATH ?? ""}` } });
    let stderr = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`${cmd} timed out`)); }, timeoutMs);
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? 0, stderr }); });
  });
}

function extFromUrl(url: string): string {
  const m = url.split("?")[0].match(/\.(mp4|mov|m4v|webm|mkv|mp3|wav|m4a)$/i);
  return m ? m[1].toLowerCase() : "mp4";
}

async function download(url: string, dest: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(dest));
}

export interface ProcessResult { staging: string; source: string; analysis?: Record<string, unknown>; note: string }

/**
 * Ingest + first-pass a prospect's recording. Updates recording_status through the steps so the
 * Studio page can poll. Best-effort VAD (skips gracefully if the python env lacks it) — the file is
 * always staged and marked ready_to_edit for /video-editing.
 */
export async function processRecording(id: string): Promise<ProcessResult> {
  const p = await getProspect(id);
  if (!p) throw new Error("prospect not found");
  const src = (p.recording_url ?? "").trim();
  if (!src) throw new Error("no recording link on this prospect");

  const staging = path.join(STAGING_ROOT, id);
  mkdirSync(staging, { recursive: true });

  // 1. Resolve/download the source into staging.
  await setRecording(id, src, "downloading");
  let sourcePath: string;
  if (/^https?:\/\//i.test(src)) {
    // A Google Drive *folder/viewer* link can't be fetched directly — flag for manual download.
    if (/drive\.google\.com\/(drive|file)\//i.test(src) && !/uc\?export=download/i.test(src)) {
      await saveClips(id, [{ note: `Drive link needs manual download → drop the file in ${staging} and re-run.` }], "needs_download");
      return { staging, source: src, note: "Drive link — download manually into staging, then re-process." };
    }
    sourcePath = path.join(staging, `recording.${extFromUrl(src)}`);
    await download(src, sourcePath);
  } else if (existsSync(src)) {
    sourcePath = src; // already a local file path
  } else {
    await saveClips(id, [{ note: `Could not resolve source: ${src}` }], "needs_download");
    throw new Error(`recording source not reachable: ${src}`);
  }
  const sizeMB = existsSync(sourcePath) ? Math.round(statSync(sourcePath).size / 1e6) : 0;

  // 2. Extract mono 16k WAV for the VAD.
  await setRecording(id, src, "analyzing");
  const wav = path.join(staging, "audio.wav");
  let analysis: Record<string, unknown> | undefined;
  let vadNote = "silence map skipped (deps unavailable) — edit manually";
  try {
    const ff = await run("ffmpeg", ["-nostdin", "-y", "-i", sourcePath, "-ar", "16000", "-ac", "1", wav], 600_000);
    if (ff.code !== 0) throw new Error(`ffmpeg failed: ${ff.stderr.slice(-200)}`);
    // 3. Silero VAD → speech segments + report (the "silence cutting").
    const segOut = path.join(staging, "segments.json");
    const repOut = path.join(staging, "report.json");
    const vad = await run(VAD_PYTHON, [VAD, wav, segOut, repOut], 600_000);
    if (vad.code === 0 && existsSync(repOut)) {
      const rep = JSON.parse(readFileSync(repOut, "utf8")) as Record<string, unknown>;
      analysis = {
        duration_s: rep.total_duration_s, kept_s: rep.total_kept_s, removed_s: rep.removed_s,
        segments: rep.segment_count, pauses_removed: rep.num_pauses,
      };
      vadNote = `${analysis.duration_s}s → ${analysis.kept_s}s after silence cut · ${analysis.segments} segments`;
    } else {
      vadNote = `silence map failed: ${vad.stderr.slice(-160) || `ffmpeg/vad exit`}`;
    }
  } catch (e) {
    vadNote = `silence map skipped: ${e instanceof Error ? e.message : String(e)}`;
  }

  // 4. Brand accent for the neutral "interview" caption preset (call-prep value, else scrape now).
  const accent = p.call_prep?.accent_color ?? (await deriveAccentColor(p.website ?? p.company_domain));
  const accentArg = accent ? ` --accent ${accent}` : "";

  // 5. Stage complete → ready for /video-editing to produce captioned clips with the interview preset.
  const clips: EmailClip[] = [{
    path: staging,
    title: path.basename(sourcePath),
    note: `Staged (${sizeMB}MB). ${vadNote}.${accent ? ` Accent ${accent}.` : ""} Edit: /video-editing "${sourcePath}" --client interview${accentArg}`,
  }];
  await saveClips(id, clips, "ready_to_edit");
  await updateProspect(id, { recording_url: src });

  return { staging, source: sourcePath, analysis, note: vadNote };
}
