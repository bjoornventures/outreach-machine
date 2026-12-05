import { spawn } from "child_process";
import os from "os";
import path from "path";
import fs from "fs";
import https from "https";
import http from "http";
import type { TrialTransformParams } from "@/lib/content/supabase";

// Generates trivial ffmpeg variants of a winning reel — small, integrity-preserving tweaks
// (saturation/brightness/contrast, audio volume, micro-speed, slight zoom). NO horizontal flip
// (it mirrors on-screen text). Encodes SEQUENTIALLY with the HW encoder; this machine has crashed
// from parallel ffmpeg fan-out, so variants are produced one at a time.

// ffmpeg lives only in ~/miniconda3/bin on this machine (same gotcha as the transcription path).
// Node resolves the bin via process.env.PATH, not options.env.PATH, so we use an absolute path.
function ffmpegBin(): string {
  const candidates = [
    path.join(os.homedir(), "miniconda3/bin/ffmpeg"),
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "/usr/bin/ffmpeg",
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return "ffmpeg";
}

// Tier-1 scratch (throwaway) keyed by winner so a regenerate is easy to clean up.
export function trialScratchDir(winnerId: string): string {
  const dir = path.join(os.tmpdir(), "bv-trial-variants", winnerId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function rnd(min: number, max: number): number {
  return Math.round((min + Math.random() * (max - min)) * 1000) / 1000;
}

// Small ranges only — enough to read as a distinct upload to Instagram, never enough to
// change WHY the original performed.
export function randomTransform(): TrialTransformParams {
  return {
    saturation: rnd(0.92, 1.1),
    brightness: rnd(-0.04, 0.04),
    contrast: rnd(0.95, 1.06),
    volume: rnd(0.9, 1.1),
    speed: rnd(0.97, 1.03),
    zoom: rnd(1.02, 1.04),
  };
}

function buildArgs(input: string, output: string, p: TrialTransformParams): string[] {
  // Zoom = scale up by Z then centre-crop back to original size (even dims for the encoder).
  const vf = [
    `eq=saturation=${p.saturation}:brightness=${p.brightness}:contrast=${p.contrast}`,
    `scale=trunc(iw*${p.zoom}/2)*2:trunc(ih*${p.zoom}/2)*2`,
    `crop=trunc(iw/${p.zoom}/2)*2:trunc(ih/${p.zoom}/2)*2`,
    `setpts=PTS/${p.speed}`,
  ].join(",");
  const af = `volume=${p.volume},atempo=${p.speed}`;
  return [
    "-nostdin", "-y",
    "-i", input,
    "-vf", vf,
    "-af", af,
    "-c:v", "h264_videotoolbox", "-b:v", "6M",
    "-c:a", "aac", "-b:a", "128k",
    "-pix_fmt", "yuv420p",
    "-movflags", "+faststart",
    output,
  ];
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    let stderr = "";
    const p = spawn(ffmpegBin(), args, { stdio: ["ignore", "ignore", "pipe"] });
    p.stderr.on("data", (d) => { stderr += d.toString(); });
    p.on("error", reject);
    p.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`ffmpeg failed (exit ${code}): ${stderr.trim().split("\n").slice(-1)[0] || "unknown"}`))
    );
  });
}

// Download a remote source (Zernio/Drive URL) to scratch so ffmpeg has a local file.
export async function ensureLocalSource(srcUrlOrPath: string, scratchDir: string): Promise<string> {
  if (!/^https?:\/\//i.test(srcUrlOrPath)) {
    if (!fs.existsSync(srcUrlOrPath)) throw new Error(`source not found: ${srcUrlOrPath}`);
    return srcUrlOrPath;
  }
  const dest = path.join(scratchDir, `source-${Date.now()}.mp4`);
  await new Promise<void>((resolve, reject) => {
    const mod = srcUrlOrPath.startsWith("https") ? https : http;
    const file = fs.createWriteStream(dest);
    mod.get(srcUrlOrPath, (res) => {
      if (res.statusCode && res.statusCode >= 400) { reject(new Error(`download failed (${res.statusCode})`)); return; }
      res.pipe(file);
      file.on("finish", () => file.close(() => resolve()));
    }).on("error", (e) => { try { fs.unlinkSync(dest); } catch {} reject(e); });
  });
  return dest;
}

export interface GeneratedVariant {
  path: string;
  params: TrialTransformParams;
}

// Produce `count` variants of `input` (a LOCAL file), one at a time. `onVariant` fires after each
// file is encoded so the caller can persist it immediately (partial progress survives a later
// failure). Returns all successfully produced variants.
export async function generateVariants(
  input: string,
  outDir: string,
  count: number,
  onVariant?: (done: number, total: number, variant: GeneratedVariant) => void | Promise<void>,
): Promise<GeneratedVariant[]> {
  if (!fs.existsSync(input)) throw new Error(`source not found: ${input}`);
  const out: GeneratedVariant[] = [];
  for (let i = 0; i < count; i++) {
    const params = randomTransform();
    const file = path.join(outDir, `variant-${Date.now()}-${i}.mp4`);
    await runFfmpeg(buildArgs(input, file, params));
    const v = { path: file, params };
    out.push(v);
    await onVariant?.(i + 1, count, v);
  }
  return out;
}
