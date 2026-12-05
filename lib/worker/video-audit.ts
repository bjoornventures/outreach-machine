// THE VIDEO AUDIT (9 Nov 2026): Gemini watches their latest 3 to 4 short videos and says, plainly, how good they are and the one fix to make first.
//
// Adam's mentor, 8 Nov: turn the account audit into a system, let Gemini judge the video and the picture, write the Loom script in the same
// process. So this runs where the Loom notes read their accounts (writeLoomOutline at the yes, lib/worker/value-jobs.ts), the verdict goes into
// the notes writer's input, and the result sits on value_plan.video_audit for the card (components/people/ValueCard.tsx).
//
//   pick     Instagram reels first: the newest ones in the scrape we already have (presence.json), pinned ones last. No reels: their YouTube
//            shorts, listed with yt-dlp and the spare account's cookies (ytdlp in audit-jobs), or their latest long videos.
//   fetch    a reel: Apify's instagram-scraper hands back the CDN mp4 (the same hop as lib/content/reel-fetch.ts and /fb-carousel, raw yt-dlp is
//            login-walled on Instagram), downloaded and put in Gemini's Files API. A YouTube video: the link goes to Gemini as it is, so the Mac
//            downloads nothing from YouTube and its bot check is never touched. A long video: its first minute and its last 45 seconds.
//   watch    one Gemini call with every video in it, JSON back: a score and six plain sentences per video, then the verdict in 2 or 3 lines.
//
// A bonus, never a blocker: anything that fails is logged and returns what was there before (or null). Worker only (Apify token, yt-dlp, the key).
// The key: GEMINI_API_KEY in the Keychain (bjoorn-outreach-dashboard), created in AI Studio on 9 Nov 2026.

import fs from "node:fs";
import path from "node:path";
import { runSync } from "@/lib/apify";
import { updateValuePlan, type PersonDetail } from "@/lib/people";
import { videoAuditOf, type VideoAudit, type VideoAuditVideo } from "@/lib/video-audit";
import { ytdlp, type Presence } from "./audit-jobs";

const API = "https://generativelanguage.googleapis.com";
/**
 * Best first. gemini-4-argon is Google's flagship (9 Nov 2026) but has no free-tier quota: it answers 429 "limit: 0" in half a second, so on
 * the free key the 3.x Flash models do the watching, and the day billing is switched on Argon takes over by itself. On the free tier the
 * Flash models answer 503 "high demand" or hang at busy hours (9 Nov), so Gemini 3 Flash and 3.5 Flash-Lite are the last resorts.
 */
const MODELS = (process.env.GEMINI_VIDEO_MODELS ?? "gemini-4-argon,gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash,gemini-3-flash-preview,gemini-3.5-flash-lite").split(",").map((m) => m.trim()).filter(Boolean);
const MAX_VIDEOS = 4;
/** A week, like the scrape: the Loom notes rewritten twice in a day never pay twice. */
const FRESH_MS = 7 * 86_400_000;
const MAX_BYTES = 150 * 1024 * 1024;
/** Longer than this, Gemini gets the first minute and the last 45 seconds instead of the whole thing. */
const LONG_SEC = 180;
/** The whole watch, every model and retry included: the Loom notes wait for it. */
const DEADLINE_MS = 15 * 60_000;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One video to watch: what the card shows about it, plus its length when known. */
type Chosen = Pick<VideoAuditVideo, "url" | "platform" | "date" | "title" | "views"> & { duration?: number | null };

// ── which videos ──────────────────────────────────────────────────────────────────────────────
function pickReels(p: Presence | null): Chosen[] {
  const posts = (p?.instagram?.latest ?? []).filter((x) => (x.type === "reel" || x.type === "video") && /instagram\.com\//.test(x.url));
  const newest = (a: { date: string }, b: { date: string }) => (b.date || "").localeCompare(a.date || "");
  // a pinned reel can be two years old: the newest ones show how they film now
  return [...posts.filter((x) => !x.pinned).sort(newest), ...posts.filter((x) => x.pinned).sort(newest)].slice(0, MAX_VIDEOS).map((x) => ({
    url: x.url, platform: "instagram" as const, date: x.date || null, title: x.caption ? x.caption.slice(0, 90) : null, views: x.views,
  }));
}

async function pickYouTube(person: PersonDetail, p: Presence | null, log: (l: string) => void): Promise<Chosen[]> {
  const raw = (p?.youtube?.url ?? person.youtube_url ?? "").trim();
  if (!raw) return [];
  const one = raw.match(/(?:watch\?v=|youtu\.be\/|shorts\/)([\w-]{6,})/)?.[1];
  if (one) return [{ url: `https://www.youtube.com/watch?v=${one}`, platform: "youtube", date: null, title: null, views: null }];
  const base = raw.replace(/\/+$/, "").replace(/\/(videos|shorts|featured|streams)$/, "");
  const entries = async (tab: string, n: number) => {
    try { return ((JSON.parse(await ytdlp(["--flat-playlist", "--playlist-end", String(n), "-J", `${base}/${tab}`], 90_000)).entries ?? []) as Record<string, any>[]).filter((e) => e.id); }
    catch (e) { log(`video audit: no ${tab} listed (${e instanceof Error ? e.message.split("\n")[0].slice(0, 120) : e})`); return []; }
  };
  const asPick = (e: Record<string, any>): Chosen => ({ url: `https://www.youtube.com/watch?v=${e.id}`, platform: "youtube", date: null, title: String(e.title ?? "").slice(0, 90) || null, views: e.view_count ?? null, duration: e.duration ?? null });
  const shorts = await entries("shorts", MAX_VIDEOS);
  if (shorts.length) return shorts.map(asPick);
  // no shorts: their latest long videos, three of them, each cut to its start and its end
  const known = p?.youtube?.videos ?? [];
  return (known.length ? known.map((v) => ({ id: v.id, title: v.title, view_count: v.views, duration: v.duration })) : await entries("videos", 3)).slice(0, 3).map(asPick);
}

// ── fetching a reel ───────────────────────────────────────────────────────────────────────────
const codeOf = (u: string) => u.match(/instagram\.com\/(?:[^/]+\/)?(?:p|reel|reels|tv)\/([\w-]+)/)?.[1] ?? null;

async function reelFiles(picks: Chosen[], dir: string, log: (l: string) => void): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const items = await runSync<Record<string, any>>("apify~instagram-scraper", { directUrls: picks.map((p) => p.url), resultsType: "posts", resultsLimit: 1, addParentData: false });
  fs.mkdirSync(dir, { recursive: true });
  for (const p of picks) {
    const code = codeOf(p.url);
    const it = items.find((x) => code && (x.shortCode === code || String(x.url ?? "").includes(code)));
    const src = it?.videoUrl ?? it?.video?.url;
    if (!code || !src) { log(`video audit: no video file for ${p.url}`); continue; }
    try {
      const r = await fetch(String(src), { headers: { "user-agent": UA }, signal: AbortSignal.timeout(180_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      if (Number(r.headers.get("content-length") ?? 0) > MAX_BYTES) throw new Error("too big");
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > MAX_BYTES || buf.length < 10_000) throw new Error(`${buf.length} bytes`);
      const file = path.join(dir, `${code}.mp4`);
      fs.writeFileSync(file, buf);
      out.set(p.url, file);
      if (typeof it?.videoDuration === "number") p.duration = it.videoDuration;
    } catch (e) { log(`video audit: download failed for ${p.url} (${e instanceof Error ? e.message : e})`); }
  }
  return out;
}

// ── Gemini ────────────────────────────────────────────────────────────────────────────────────
type GFile = { name: string; uri: string; mime: string };

async function uploadFile(file: string, key: string): Promise<GFile> {
  const bytes = fs.readFileSync(file);
  const start = await fetch(`${API}/upload/v1beta/files`, {
    method: "POST", signal: AbortSignal.timeout(60_000),
    headers: { "x-goog-api-key": key, "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start", "X-Goog-Upload-Header-Content-Length": String(bytes.length), "X-Goog-Upload-Header-Content-Type": "video/mp4", "content-type": "application/json" },
    body: JSON.stringify({ file: { display_name: path.basename(file) } }),
  });
  const to = start.headers.get("x-goog-upload-url");
  if (!start.ok || !to) throw new Error(`upload start HTTP ${start.status}`);
  const done = await fetch(to, { method: "POST", signal: AbortSignal.timeout(300_000), headers: { "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize" }, body: bytes });
  let f = ((await done.json()) as { file?: Record<string, any> }).file;
  if (!done.ok || !f?.name) throw new Error(`upload HTTP ${done.status}`);
  // a video is processed before it can be read: PROCESSING → ACTIVE, a few seconds for a reel
  for (let i = 0; i < 60 && f.state !== "ACTIVE"; i++) {
    if (f.state === "FAILED") throw new Error("Gemini could not process the file");
    await sleep(4000);
    f = (await (await fetch(`${API}/v1beta/${f.name}`, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(30_000) })).json()) as Record<string, any>;
  }
  if (f.state !== "ACTIVE") throw new Error("the file never became ready");
  return { name: String(f.name), uri: String(f.uri), mime: String(f.mimeType ?? "video/mp4") };
}

const removeFile = (name: string, key: string) => fetch(`${API}/v1beta/${name}`, { method: "DELETE", headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(30_000) }).catch(() => null);

/** The model's answer: the text of its output step (the Interactions API; thought steps carry only a signature). */
function textOf(d: Record<string, any>): string {
  const steps = (Array.isArray(d?.steps) ? d.steps : []) as Record<string, any>[];
  const outs = steps.filter((s) => s?.type === "model_output");
  return (outs.length ? outs : steps).flatMap((s) => (Array.isArray(s?.content) ? s.content : [])).filter((c: any) => c?.type === "text" && typeof c.text === "string").map((c: any) => c.text).join("")
    || (typeof d?.output_text === "string" ? d.output_text : "");
}

const ASPECT = { type: "string" };
const SCHEMA = {
  type: "object",
  properties: {
    videos: {
      type: "array",
      items: {
        type: "object",
        properties: { n: { type: "integer" }, score: { type: "integer" }, picture: ASPECT, sound: ASPECT, hook: ASPECT, captions: ASPECT, pace: ASPECT, next_step: ASPECT },
        required: ["n", "score", "picture", "sound", "hook", "captions", "pace", "next_step"],
      },
    },
    verdict: { type: "array", items: { type: "string" } },
  },
  required: ["videos", "verdict"],
};

async function watch(key: string, input: Record<string, unknown>[], log: (l: string) => void): Promise<{ model: string; json: Record<string, any> }> {
  const until = Date.now() + DEADLINE_MS;
  for (const model of MODELS) {
    for (let attempt = 0; attempt < 2 && Date.now() < until; attempt++) {
      let r: Response;
      try {
        r = await fetch(`${API}/v1beta/interactions`, {
          method: "POST", signal: AbortSignal.timeout(Math.max(30_000, Math.min(300_000, until - Date.now()))),
          headers: { "x-goog-api-key": key, "content-type": "application/json" },
          body: JSON.stringify({ model, store: false, input, response_format: { type: "text", mime_type: "application/json", schema: SCHEMA } }),
        });
      } catch (e) { log(`video audit: ${model} did not answer (${e instanceof Error ? e.name : e})`); break; }   // hung under load: the next model
      const body = await r.text();
      if (r.ok) {
        try { const json = JSON.parse(textOf(JSON.parse(body))); if (Array.isArray(json?.videos)) return { model, json }; } catch { /* below */ }
        log(`video audit: ${model} answered without the JSON`);
        break;
      }
      // no quota for this model on this key (Argon on the free tier): the next one, at once
      if (r.status === 429 && /limit: 0|free tier/i.test(body)) { log(`video audit: ${model} not on this key's tier`); break; }
      if (r.status === 503 || r.status === 429 || r.status >= 500) { log(`video audit: ${model} busy (${r.status}), waiting`); await sleep(15_000 * (attempt + 1)); continue; }
      log(`video audit: ${model} HTTP ${r.status} ${body.slice(0, 200)}`);
      break;
    }
  }
  throw new Error("no Gemini model watched the videos");
}

function promptFor(person: PersonDetail, picks: Chosen[], parts: string[]): string {
  const sells = person.value_plan.channels?.sells ?? null;
  const buyer = person.value_plan.audit?.buyer ?? null;
  const n = (x: number) => x.toLocaleString("en-US");
  return `You just watched the latest ${picks.length} short videos of ${person.full_name}${sells ? `, who sells ${sells}` : ""}.${buyer ? ` Their buyer: ${buyer}` : ""}
Adam Bjöörn builds personal brands for founders and coaches. He is about to record a short Loom for this person, and he wants to know honestly how good their videos are and the one thing to fix first.

THE VIDEOS, in the order they came
${picks.map((p, i) => `${i + 1}. ${p.platform === "instagram" ? "Instagram reel" : "YouTube video"}${p.date ? `, posted ${p.date.slice(0, 10)}` : ""}${p.views != null ? `, ${n(p.views)} views` : ""}${p.title ? `, "${p.title.replace(/\s+/g, " ")}"` : ""}${parts[i] ? `. ${parts[i]}` : ""}`).join("\n")}

FOR EACH VIDEO
A score from 1 to 10, as a short video that should make a stranger stop, trust them and take a next step. Then ONE plain sentence on each:
- picture: the light, the framing, how sharp it is.
- sound: is the voice clear, any echo, noise, music too loud.
- hook: what is said, shown or written in the first 2 to 3 seconds, and would a stranger stop scrolling for it.
- captions: subtitles or text on screen, readable or missing.
- pace: the editing, the cuts, dead air, how fast it moves.
- next_step: does it end with a clear next step (follow, comment a word, the link in the bio, book a call), and which one.
"n" is the video's number in the list above.

THEN THE VERDICT
2 or 3 short lines: the single biggest fix they can make today with what they already have. Line 1 is the fix. Line 2 is what you saw that makes it the biggest. A third line only if it says how to do it on their phone.

RULES
- Only what they can do today with what they already have: their phone, the clips they already filmed, the app's own captions and text tools, the light in the room, the words they say. Never new gear (no microphone, lights or camera), no editor, no new kind of video to plan, no new assets of any kind.
- Say what you actually saw and heard: quote their first words, name the room, the colour of the text. Never guess at what you did not see or hear.
- They may speak Swedish. Write in English, and quote their words the way they said them.
- Plain English, short sentences a 12-year-old reads without effort. No jargon, no marketing words, no dashes as punctuation, no exclamation marks.
- Be honest with the score: 5 is an ordinary phone video, 8 is better than most, 10 is rare.`;
}

// ── the whole audit ───────────────────────────────────────────────────────────────────────────
/**
 * Watch their latest short videos, store the result on value_plan.video_audit and return it. Never throws: a failure is logged and the
 * last good audit (or null) comes back, so the Loom notes are written exactly as before.
 */
export async function auditVideosFor(person: PersonDetail, pres: Presence | null, dir: string, log: (l: string) => void, opts: { force?: boolean } = {}): Promise<VideoAudit | null> {
  const before = person.value_plan.video_audit ?? null;
  if (!opts.force && before && Date.now() - new Date(before.at).getTime() < FRESH_MS) { log("video audit (cached)"); return before; }
  const key = process.env.GEMINI_API_KEY;
  if (!key) { log("video audit skipped: no GEMINI_API_KEY"); return before; }
  const work = path.join(dir, "video-audit");
  const uploaded: string[] = [];
  try {
    let picks = pickReels(pres);
    if (!picks.length) picks = await pickYouTube(person, pres, log);
    if (!picks.length) { log("video audit skipped: no reels and no YouTube videos to watch"); return before; }

    const files = picks[0].platform === "instagram" ? await reelFiles(picks, work, log) : new Map<string, string>();
    const input: Record<string, unknown>[] = [];
    const kept: Chosen[] = [];
    const parts: string[] = [];
    for (const p of picks) {
      if (p.platform === "instagram") {
        const file = files.get(p.url);
        if (!file) continue;
        try { const g = await uploadFile(file, key); uploaded.push(g.name); input.push({ type: "video", uri: g.uri, mime_type: g.mime, resolution: "high" }); }
        catch (e) { log(`video audit: upload failed for ${p.url} (${e instanceof Error ? e.message : e})`); continue; }
        parts.push("");
      } else if (p.duration && p.duration > LONG_SEC) {
        // a long video: the opening carries the hook, the picture and the sound; the end carries the next step
        input.push({ type: "video", uri: p.url, resolution: "high", processing: { type: "static", start_offset: "0s", end_offset: "60s" } });
        input.push({ type: "video", uri: p.url, resolution: "high", processing: { type: "static", start_offset: `${Math.max(60, Math.floor(p.duration - 45))}s`, end_offset: `${Math.floor(p.duration)}s` } });
        parts.push(`It is ${Math.round(p.duration / 60)} minutes long: you get its first minute and its last 45 seconds, as two parts in a row`);
      } else {
        input.push({ type: "video", uri: p.url, resolution: "high" });
        parts.push("");
      }
      kept.push(p);
    }
    if (!kept.length) { log("video audit skipped: none of their videos could be fetched"); return before; }
    input.push({ type: "text", text: promptFor(person, kept, parts) });

    log(`video audit: Gemini watching ${kept.length} ${kept[0].platform === "instagram" ? "reels" : "YouTube videos"}`);
    const { model, json } = await watch(key, input, log);
    const rows = (json.videos as Record<string, unknown>[]);
    const audit = videoAuditOf({
      at: new Date().toISOString(), model,
      verdict: (Array.isArray(json.verdict) ? json.verdict : []).map((l: unknown) => (typeof l === "string" ? l.replace(/!+/g, ".") : l)),
      videos: kept.map((p, i) => {
        const g = rows.find((r) => r?.n === i + 1) ?? rows[i] ?? {};
        return { url: p.url, platform: p.platform, date: p.date, title: p.title, views: p.views, ...g };
      }),
    });
    if (!audit) { log("video audit: Gemini's answer was empty"); return before; }
    await updateValuePlan(person.id, { video_audit: audit });
    log(`video audit (${model}): ${audit.videos.map((v) => v.score).join(", ")} / 10 · ${audit.verdict[0]}`);
    return audit;
  } catch (e) {
    log(`video audit skipped: ${e instanceof Error ? e.message : e}`);
    return before;
  } finally {
    for (const name of uploaded) await removeFile(name, key);
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* only downloads */ }
  }
}
