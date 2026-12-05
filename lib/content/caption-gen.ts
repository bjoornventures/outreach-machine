import { spawn } from "child_process";
import os from "os";
import { runAgent } from "@/lib/content/agent/runner";
import { adaptCaption } from "@/lib/content/caption-adapt";
import { transcribeSem } from "@/lib/content/concurrency";
import { HOME } from "@/lib/runtime";

export type Platform = "instagram" | "tiktok" | "youtube" | "linkedin" | "facebook" | "x";
export type CaptionLen = "short" | "medium" | "long";

const EXTRACT_TRANSCRIPT = `${HOME}/.claude/lib/video_kit/scripts/extract_transcript.py`;
const ENV_FILE = `${HOME}/Documents/Claude/.env.api`;

/**
 * Transcribe a local file (or URL) via Groq Whisper. Returns the text plus the language
 * Groq detected (e.g. "English") so callers can force the caption into the right language
 * instead of letting the model guess. Resolves empty text on any failure.
 *
 * Two-part env gotcha on this machine (same as youtube/publish-bg): ffmpeg lives ONLY in
 * ~/miniconda3/bin (must be on PATH), but `groq` is ONLY in /usr/bin/python3 (system Python),
 * NOT miniconda's python. So pin the interpreter to /usr/bin/python3 explicitly AND prepend
 * miniconda to PATH so the script's shutil.which("ffmpeg") resolves. The Next dev server's
 * own PATH has neither, which is why plain `python3` silently produced empty transcripts.
 */
export function transcribeFile(source: string): Promise<{ transcript: string; language: string }> {
  return transcribeSem.run(() => new Promise<{ transcript: string; language: string }>((resolve) => {
    const env = { ...process.env, ENV_FILE, PATH: `${os.homedir()}/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH ?? ""}` };
    const child = spawn("/usr/bin/python3", [EXTRACT_TRANSCRIPT, source], { env, cwd: `${HOME}/Documents/Claude` });
    let out = "";
    child.stdout.on("data", d => out += d.toString());
    child.on("close", () => {
      try {
        const j = JSON.parse(out);
        const transcript = (j.paragraphs as { text: string }[])?.map(p => p.text).join("\n") || (j.segments as { text: string }[])?.map(s => s.text).join(" ") || "";
        resolve({ transcript, language: (j.language as string) || "" });
      } catch { resolve({ transcript: "", language: "" }); }
    });
    child.on("error", () => resolve({ transcript: "", language: "" }));
  }));
}

/**
 * Generate captions for one clip, retrying on transient failures (rate limits / empty
 * output from the headless `claude` call). Returns the adapted per-platform captions plus
 * an error string when every attempt failed — callers surface that instead of silently
 * queueing/saving empties.
 */
export async function generateClipCaptions(
  transcript: string, length: CaptionLen, clientName: string, platforms: Platform[], language?: string,
): Promise<{ captions: Record<string, string>; error: string | null }> {
  let lastErr = "no output";
  for (let attempt = 1; attempt <= 3; attempt++) {
    let raw = "", errText = "";
    try {
      for await (const chunk of runAgent({ skill: "caption", clientName, source: transcript, captionLength: length, captionLanguage: language })) {
        if (chunk.type === "output") raw += chunk.text;
        if (chunk.type === "error") errText += chunk.text;
      }
    } catch (e) { errText = String(e); }

    const hasTag = /<caption>[\s\S]*?<\/caption>/i.test(raw);
    if (hasTag || (raw.trim() && !errText)) {
      const captions = adaptCaption(raw, platforms);
      if (Object.values(captions).some(Boolean)) return { captions, error: null };
    }
    lastErr = errText || "empty output";
    if (attempt < 3) await new Promise(r => setTimeout(r, 2000 * attempt)); // backoff for rate limits
  }
  return { captions: {}, error: lastErr };
}
