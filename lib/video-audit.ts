// THE VIDEO AUDIT (9 Nov 2026): Gemini watched their latest short videos before Adam records the Loom.
//
// His mentor, 8 Nov: turn the account audit into a system, let Gemini judge the video and picture quality, and write the Loom script in the
// same process. lib/worker/video-audit.ts does the watching; this file is the shape that is stored on value_plan.video_audit, its sanitizer,
// and the block the Loom notes writer reads. Pure: the card and the hosted hub use it too.

export interface VideoAuditVideo {
  url: string;
  platform: "instagram" | "youtube";
  date?: string | null;
  /** the caption's start or the YouTube title, for Adam to know which one it is */
  title?: string | null;
  views?: number | null;
  score: number;
  picture: string; sound: string; hook: string; captions: string; pace: string; next_step: string;
}
export interface VideoAudit {
  at: string;
  model: string;
  videos: VideoAuditVideo[];
  /** 2 or 3 short lines: the single biggest fix they can make today with what they already have */
  verdict: string[];
}

/** The six things Gemini says one sentence about, in the order the card shows them. */
export const VIDEO_ASPECTS = [
  ["picture", "Picture"], ["sound", "Sound"], ["hook", "Hook"], ["captions", "Captions"], ["pace", "Pace"], ["next_step", "Next step"],
] as const satisfies readonly (readonly [keyof VideoAuditVideo, string])[];

const str = (x: unknown, max = 400) => (typeof x === "string" ? x.replace(/\s*[—–]\s*/g, ", ").replace(/\s+/g, " ").trim().slice(0, max) : "");

export function videoAuditOf(v: unknown): VideoAudit | null {
  const o = (v && typeof v === "object" ? v : null) as Record<string, unknown> | null;
  if (!o || typeof o.at !== "string" || !Array.isArray(o.videos)) return null;
  const videos = (o.videos as unknown[]).map((x) => {
    const b = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const score = typeof b.score === "number" ? Math.max(1, Math.min(10, Math.round(b.score))) : 0;
    return {
      url: str(b.url, 400), platform: b.platform === "youtube" ? "youtube" as const : "instagram" as const,
      date: str(b.date, 40) || null, title: str(b.title, 120) || null, views: typeof b.views === "number" ? b.views : null, score,
      picture: str(b.picture), sound: str(b.sound), hook: str(b.hook), captions: str(b.captions), pace: str(b.pace), next_step: str(b.next_step),
    };
  }).filter((x) => x.url && x.score).slice(0, 6);
  const verdict = Array.isArray(o.verdict) ? (o.verdict as unknown[]).map((l) => str(l, 300)).filter(Boolean).slice(0, 3) : [];
  if (!videos.length || !verdict.length) return null;
  return { at: o.at, model: str(o.model, 60), videos, verdict };
}

export const averageScore = (a: VideoAudit) => Math.round((a.videos.reduce((s, v) => s + v.score, 0) / a.videos.length) * 10) / 10;

/** What the Loom notes writer reads: the verdict, then one line per video. English; the writer puts it in the Loom's language. */
export function videoAuditForPrompt(a: VideoAudit): string {
  return [
    `WHAT GEMINI SAW IN THEIR LAST ${a.videos.length} ${a.videos[0]?.platform === "youtube" ? "YOUTUBE VIDEOS" : "REELS"} (it watched them on ${a.at.slice(0, 10)}, average ${averageScore(a)}/10)`,
    `The biggest fix they can make today: ${a.verdict.join(" ")}`,
    ...a.videos.map((v) => `- ${v.score}/10${v.date ? `, ${v.date.slice(0, 10)}` : ""}${v.title ? ` "${v.title.slice(0, 60)}"` : ""}. Picture: ${v.picture} Sound: ${v.sound} Hook: ${v.hook} Captions: ${v.captions} Pace: ${v.pace} Next step: ${v.next_step}`),
  ].join("\n");
}
