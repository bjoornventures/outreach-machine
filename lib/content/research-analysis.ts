import { spawn } from "child_process";
import os from "os";
import { claudeSem, transcribeSem } from "@/lib/content/concurrency";
import { fetchReelMedia, needsApifyResolve } from "@/lib/content/reel-fetch";
import { HOME } from "@/lib/runtime";

const EXTRACT_TRANSCRIPT = `${HOME}/.claude/lib/video_kit/scripts/extract_transcript.py`;
const ENV_FILE = `${HOME}/Documents/Claude/.env.api`;
const CLAUDE = `${HOME}/.local/bin/claude`;

/** Hook = first spoken sentence. */
export function firstSentence(full: string): string {
  return full.match(/^[^.!?\n]+[.!?]?/)?.[0]?.trim() ?? full.slice(0, 120);
}

/** Whisper a single video URL/path (yt-dlp + Groq Whisper). "" on failure. Pins /usr/bin/python3
 *  (has `groq`) + miniconda on PATH (has ffmpeg) — the dev server's PATH has neither, so plain
 *  `python3` silently returns empty. */
function whisperUrl(url: string): Promise<string> {
  return transcribeSem.run(() => new Promise<string>((resolve) => {
    const env = { ...process.env, ENV_FILE, PATH: `${os.homedir()}/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH ?? ""}` };
    const child = spawn("/usr/bin/python3", [EXTRACT_TRANSCRIPT, url], {
      env, cwd: `${HOME}/Documents/Claude`,
    });
    let out = "";
    let done = false;
    const finish = (v: string) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    // Hard ceiling — a stalled download/transcription must never block the batch.
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} finish(""); }, 180_000);
    child.stdout.on("data", d => out += d.toString());
    child.on("close", () => {
      try {
        const json = JSON.parse(out);
        const full = (json.paragraphs as { text: string }[])?.map(p => p.text).join(" ")
          || (json.segments as { text: string }[])?.map(s => s.text).join(" ") || "";
        finish(full.trim());
      } catch { finish(""); }
    });
    child.on("error", () => finish(""));
  }));
}

/**
 * Full spoken transcript of a video. Instagram/TikTok are login-walled to yt-dlp, so those are
 * resolved to a direct CDN video URL via Apify first (falling back to the post caption); everything
 * else goes straight to Whisper. "" if nothing could be read — callers must NOT fabricate from "".
 */
export async function transcribeFull(url: string): Promise<string> {
  if (needsApifyResolve(url)) {
    const media = await fetchReelMedia(url);
    if (media?.videoUrl) {
      const t = await whisperUrl(media.videoUrl);
      if (t.trim()) return t.trim();
    }
    if (media?.caption?.trim()) return media.caption.trim();
    return (await whisperUrl(url)).trim();
  }
  return (await whisperUrl(url)).trim();
}

export async function transcribeHook(url: string): Promise<string> {
  return firstSentence(await transcribeFull(url));
}

export interface VideoAnalysis {
  hook: string;          // the spoken opening line
  hookMechanism: string; // WHY the hook works (curiosity gap, contrast, pain, stakes…)
  retention: string;     // how it keeps you watching (open loops, pacing, visuals)
  reward: string;        // the payoff / final insight (educational or entertaining)
  scriptStructure: string; // how the script is built, beat by beat
  concept: string;       // the underlying transferable idea
}

/**
 * Deconstructs a viral video from its transcript so a NEW script can be modelled on
 * its mechanics (not its content). Built-in prompt — runs $0 via the claude -p
 * subscription bridge (ANTHROPIC_API_KEY stripped). Returns null on any failure.
 */
export async function analyzeVideo(transcript: string, caption: string): Promise<VideoAnalysis | null> {
  if (!transcript || transcript.length < 40) return null;
  return claudeSem.run(() => new Promise<VideoAnalysis | null>((resolve) => {
    const { ANTHROPIC_API_KEY: _s, ...env } = process.env;
    const prompt = `You are a short-form video strategist. Deconstruct the viral video below so its mechanics can be rebuilt for a different creator. Analyse the STRUCTURE, not the surface topic.

Return ONLY a JSON object (no preamble, no markdown fence, no sign-off, do not address anyone) with exactly these string fields:
- "hook": the exact spoken opening line (first sentence).
- "hookMechanism": WHY the opening grabs attention — name the device (curiosity gap, bold claim, stakes, pain, contrast, pattern-break) in 1-2 sentences.
- "retention": how it keeps you watching — open loops, pacing, escalation, visual changes, list structure — 1-2 sentences.
- "reward": the payoff/insight the viewer leaves with, and whether it's educational or entertaining — 1-2 sentences.
- "scriptStructure": the beat-by-beat skeleton (e.g. Hook → Problem → Reframe → Proof → Takeaway) — one line.
- "concept": the transferable core idea in one sentence, abstracted away from the specific topic so another creator could reuse it.

CAPTION: ${caption?.slice(0, 300) || "(none)"}

TRANSCRIPT:
${transcript.slice(0, 6000)}`;
    const child = spawn(CLAUDE, ["-p"], { stdio: ["pipe", "pipe", "pipe"], env, cwd: `${HOME}/Documents/Claude` });
    child.stdin.write(prompt); child.stdin.end();
    let out = "";
    child.stdout.on("data", d => out += d.toString());
    child.on("close", () => {
      try {
        const match = out.match(/\{[\s\S]*\}/);
        if (!match) return resolve(null);
        const j = JSON.parse(match[0]) as Partial<VideoAnalysis>;
        resolve({
          hook: (j.hook || firstSentence(transcript)).trim(),
          hookMechanism: (j.hookMechanism || "").trim(),
          retention: (j.retention || "").trim(),
          reward: (j.reward || "").trim(),
          scriptStructure: (j.scriptStructure || "").trim(),
          concept: (j.concept || "").trim(),
        });
      } catch { resolve(null); }
    });
    child.on("error", () => resolve(null));
  }));
}
