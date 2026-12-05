// The carousel gift (27 Nov 2026). For a right person with no video to cut from, the machine makes the carousel Adam locked that day
// (Arvid Nash's "M": a full photo of HIM on every slide, one bold headline with an accent half, one line under it; a cover, four steps,
// a last slide that asks people to comment a word). Adam: "we can use this to hammer outreach … people who actually qualified before but
// didn't have a video to cut from".
//
//   photos  his own, free: each Instagram post's og:image (link-preview user agent, no Apify), his profile picture as the face to match,
//           the big images on his site. scripts/carousel/photos.py keeps a photo only when it is him, he is the main face, it is sharp
//           enough and has no text burned in. Fewer than 5 good photos of him: no carousel (Adam: "no photos = no carousel").
//   look    his site's fonts and colours (scripts/carousel/brand.mjs, headless Chrome on its own profile), the locked layout (gen4.py + fit.js).
//   words   Claude, only from his own captions and site: every line carries the URL it came from, a number only when that source says it,
//           and the comment word sends people to one of HIS videos or episodes that really exists (27 Nov: "100 avsnitt" had to be checked).
//   check   fit.js flags a slide where his whole head can't sit clear of the text; that slide gets another photo, three rounds.
//
// Worker only (python3 with OpenCV, Chrome, claude -p). Queued as "Make carousel for <name>" (lib/worker/person-jobs.ts).

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { supabaseAdmin as db } from "@/lib/supabase";
import { runClaude, extractJson, JSON_CONTRACT } from "@/lib/claude";
import { requireWorker, ytCookieArgs } from "@/lib/runtime";
import { getPerson, updateValuePlan, type PersonDetail } from "@/lib/people";
import { langOf } from "@/lib/outreach-templates";
import { ensurePageSlug } from "@/lib/value-publish";
import { refreshWords } from "@/lib/value-actions";
import { clipUrl } from "@/lib/value-page";
import type { Carousel } from "@/lib/value-plan";
import type { Presence } from "./audit-jobs";

const run = promisify(execFile);
const DATA_DIR = path.join(process.cwd(), "_data", "dream100", "value");
const KIT = path.join(process.cwd(), "scripts", "carousel");
const MODELS = path.join(process.env.HOME ?? "", "Library", "Application Support", "outreach", "carousel", "models");
// OpenCV lives in this Python (the hub's PATH has the system one, which has none)
const PY = process.env.CAROUSEL_PY ?? (fs.existsSync("/Users/you/miniconda3/bin/python3") ? "/Users/you/miniconda3/bin/python3" : "python3");
const UA = "facebookexternalhit/1.1";
const BUCKET = "value-assets";
/** the Today question Adam answers once: after his yes every carousel goes out without him */
export const GATE_KEY = "carousel-gift";

type Log = (l: string) => void;
type Photo = { file: string; w: number; h: number; ok: boolean; why?: string; score?: number; face?: number[]; boxes?: [number, number][] };
export type Words = {
  cover: { h1: string; h2: string; sub: string; src: string };
  steps: { h1: string; h2: string; p: string; src: string }[];
  cta: { h1: string; h2: string; p: string; word: string; give: string; link: string; link_title: string; src: string };
};

// 2 Dec 2026: yt-dlp lives in ~/miniconda3/bin, which the worker's launchd PATH lacks, so every video still failed with "no stream ()" and
// T5 made 0 of 5 (Erik Rowe, Brandco held at 3 photos). Appended, not prepended: python3 for photos.py stays the one it was.
const SH_ENV = { ...process.env, PATH: `${process.env.PATH ?? ""}:${process.env.HOME ?? "/Users/you"}/miniconda3/bin:/opt/homebrew/bin` };
const sh = async (cmd: string, args: string[], timeout = 300_000) => {
  try { const r = await run(cmd, args, { timeout, maxBuffer: 32_000_000, env: SH_ENV }); return { ok: true, out: r.stdout, err: r.stderr }; }
  catch (e) { const x = e as { stdout?: string; stderr?: string; message?: string }; return { ok: false, out: x.stdout ?? "", err: x.stderr ?? x.message ?? "" }; }
};
const unesc = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** T54: what scripts/carousel/li-posts.mts read off his LinkedIn activity page, if anything. */
type LiFacts = { url: string; photo: string | null; latest: { url: string; text: string; images: string[]; videos?: string[] }[] };
const liOf = (p: Presence | null): LiFacts | null => ((p as (Presence & { linkedin?: LiFacts }) | null)?.linkedin ?? null);

async function fetchText(url: string): Promise<string> {
  const r = await sh("curl", ["-sL", "-m", "25", "-A", UA, url], 40_000);
  return r.out;
}
async function download(url: string, file: string, min = 8_000): Promise<boolean> {
  const r = await sh("curl", ["-sL", "-m", "40", "-A", "Mozilla/5.0", "-o", file, url], 60_000);
  return r.ok && fs.existsSync(file) && fs.statSync(file).size > min;
}
const ogImage = (html: string) => { const m = html.match(/property="og:image" content="([^"]+)"/); return m ? unesc(m[1]) : null; };
/** the post's full picture from its public embed (a reel's first frame comes uncropped, 9:16); og:image is a square crop */
const embedImage = (html: string) => { const m = html.match(/class="EmbeddedMediaImage"[^>]*?src="([^"]+)"/); return m ? unesc(m[1]) : null; };

/** His photos, all free: every post's preview image, the big images on his site. */
async function gatherPhotos(person: PersonDetail, presence: Presence, dir: string, siteImages: string[], log: Log): Promise<{ files: string[]; ref: string | null }> {
  const pdir = path.join(dir, "photos");
  fs.mkdirSync(pdir, { recursive: true });
  const files: string[] = [];
  let ref: string | null = null;
  const handle = presence.instagram?.handle ?? (person.instagram_handle ?? "").replace(/^@/, "").trim();
  if (handle) {
    const pic = ogImage(await fetchText(`https://www.instagram.com/${handle}/`));
    const f = path.join(pdir, "ref.jpg");
    if (pic && (await download(pic, f, 1_500))) ref = f;
  }
  const posts = (presence.instagram?.latest ?? []).filter((p) => p.url);
  for (const [i, p] of posts.entries()) {
    const f = path.join(pdir, `ig_${String(i).padStart(2, "0")}.jpg`);
    if (fs.existsSync(f)) { files.push(f); continue; }
    const base = p.url.replace(/\/?(\?.*)?$/, "/");
    const img = embedImage(await fetchText(`${base}embed/captioned/`)) ?? ogImage(await fetchText(p.url));
    if (img && (await download(img, f))) files.push(f);
  }
  const li = liOf(presence);
  if (li) {
    if (!ref && li.photo) { const f = path.join(pdir, "ref_li.jpg"); if (await download(li.photo, f, 1_500)) ref = f; }
    for (const [i, u] of li.latest.flatMap((q) => q.images).slice(0, 20).entries()) {
      const f = path.join(pdir, `li_${String(i).padStart(2, "0")}.jpg`);
      if (fs.existsSync(f) || (await download(u, f))) files.push(f);
    }
  }
  for (const [i, u] of siteImages.slice(0, 14).entries()) {
    const f = path.join(pdir, `site_${String(i).padStart(2, "0")}.jpg`);
    if (fs.existsSync(f) || (await download(u, f))) files.push(f);
  }
  log(`photos: ${files.length} found (${posts.length} posts, ${siteImages.length} site images)${ref ? ", profile picture as the face to match" : ", no profile picture"}`);
  return { files, ref };
}

/**
 * 1 Dec 2026 (T35): stills of him from his OWN long videos, free. English coaches post reels, and a reel's cover carries its caption burned in,
 * so 7 of 8 English carousels were held ("text in the photo", "no set keeps his head clear of the text"). A long video's frames carry no
 * caption: the video the clip came from first (moment.json), then his latest YouTube videos, 4 stills each, spread from 15% to 85%.
 * Every still still goes through photos.py (is it him, alone, no writing), so a slide is never a stranger or a title card.
 */
async function videoFrames(contactId: string, person: PersonDetail, dir: string, log: Log): Promise<string[]> {
  const ids: string[] = [];
  try { const m = JSON.parse(fs.readFileSync(path.join(DATA_DIR, contactId, "moment.json"), "utf8")) as { video_id?: string }; if (m.video_id && /^[\w-]{11}$/.test(m.video_id)) ids.push(m.video_id); } catch { /* no clip moment */ }
  if (person.youtube_url) {
    try { const { listVideos } = await import("@/lib/worker/value-jobs"); for (const v of await listVideos(person.youtube_url, log, 8)) if ((v.duration ?? 0) >= 150 && !ids.includes(v.id)) ids.push(v.id); }
    catch (e) { log(`video stills list: ${e instanceof Error ? e.message : e}`); }
  }
  const pdir = path.join(dir, "photos");
  fs.mkdirSync(pdir, { recursive: true });
  const files: string[] = [];
  for (const id of ids.slice(0, 3)) {
    const have = [0, 1, 2, 3].map((k) => path.join(pdir, `yt_${id}_${k}.jpg`));
    if (have.every((f) => fs.existsSync(f))) { files.push(...have); continue; }
    const g = await sh("yt-dlp", [...ytCookieArgs(), "--remote-components", "ejs:github", "-g", "-f", "bv*[height<=1080][height>=720]/bv*[height<=1080]/b[height<=1080]", "--print", "%(duration)s", "--no-playlist", `https://www.youtube.com/watch?v=${id}`], 180_000);
    const lines = g.out.trim().split("\n");
    const dur = Number(lines[0]), url = lines.find((l) => /^https?:/.test(l));
    if (!g.ok || !url || !(dur > 60)) { log(`video stills ${id}: no stream (${g.err.slice(-120).trim()})`); continue; }
    for (const [k, f] of have.entries()) {
      if (fs.existsSync(f)) { files.push(f); continue; }
      const r = await sh("ffmpeg", ["-nostdin", "-v", "error", "-y", "-ss", (dur * (0.15 + 0.7 * k / 3)).toFixed(1), "-i", url, "-frames:v", "1", "-q:v", "2", f], 120_000);
      if (r.ok && fs.existsSync(f) && fs.statSync(f).size > 8_000) files.push(f);
    }
  }
  log(`video stills: ${files.length} from ${Math.min(ids.length, 3)} of his own videos`);
  return files;
}

/**
 * More of his photos through Apify when the free ones fall short (Adam, 30 Nov 2026: "Let's hammer this outreach"). The free route sees his
 * 12 latest posts; most people have fewer than 5 usable photos there. One read of about 40 posts (and the photos inside his carousel posts)
 * costs a few cents and stays inside the day's read budget (lib/apify APIFY_DAY_USD). Read once per person: presence.json keeps more_at.
 */
async function morePhotos(contactId: string, presence: Presence, dir: string, log: Log): Promise<string[]> {
  const ig = presence.instagram as (Presence["instagram"] & { more_at?: string }) | undefined;
  if (!ig?.handle || ig.more_at) return [];
  const { runSync } = await import("@/lib/apify");
  let items: Record<string, unknown>[] = [];
  try { items = await runSync("apify~instagram-scraper", { directUrls: [`https://www.instagram.com/${ig.handle}/`], resultsType: "posts", resultsLimit: 40, addParentData: false }); }
  catch (e) { log(`more photos: ${e instanceof Error ? e.message : e}`); return []; }
  const known = new Set(ig.latest.map((p) => p.url.replace(/\/?(\?.*)?$/, "")));
  const pdir = path.join(dir, "photos");
  fs.mkdirSync(pdir, { recursive: true });
  const files: string[] = [];
  let n = 0;
  for (const it of items) {
    const url = String(it.url ?? "");
    // photos only: a video's cover is a reel thumbnail with its title burned in big (Rhys Tully 30 Nov: "GNYDM 2026" got past the text check)
    const isVideo = String(it.type ?? "").toLowerCase() === "video";
    const kids = ((it.childPosts as Record<string, unknown>[] | undefined) ?? []).filter((c) => String(c.type ?? "").toLowerCase() !== "video");
    const imgs = (isVideo ? [] : kids.length ? kids.map((c) => c.displayUrl) : [it.displayUrl]).filter((u): u is string => typeof u === "string" && /^https?:/.test(u)).slice(0, 4);
    for (const u of imgs) { const f = path.join(pdir, `ap_${String(n++).padStart(3, "0")}.jpg`); if (fs.existsSync(f) || (await download(u, f))) files.push(f); }
    if (url && !known.has(url.replace(/\/?(\?.*)?$/, ""))) {
      known.add(url.replace(/\/?(\?.*)?$/, ""));
      const type = String(it.type ?? "").toLowerCase();
      ig.latest.push({ date: String(it.timestamp ?? ""), type: type === "video" ? "reel" : type === "sidecar" ? "carousel" : "photo", likes: Number(it.likesCount ?? 0), comments: Number(it.commentsCount ?? 0), views: typeof it.videoViewCount === "number" ? it.videoViewCount : null, caption: String(it.caption ?? "").replace(/\s+/g, " ").slice(0, 300), pinned: false, url, image: typeof it.displayUrl === "string" ? it.displayUrl : undefined });
    }
  }
  ig.more_at = new Date().toISOString();
  fs.writeFileSync(path.join(DATA_DIR, contactId, "presence.json"), JSON.stringify(presence, null, 1));
  log(`more photos (Apify): ${files.length} images from ${items.length} posts`);
  return files;
}

async function judgePhotos(files: string[], ref: string | null): Promise<Photo[]> {
  if (!files.length) return [];
  const r = await sh(PY, [path.join(KIT, "photos.py"), ref ?? "-", ...files], 600_000);
  const out: Photo[] = [];
  for (const line of r.out.split("\n")) { try { out.push(JSON.parse(line) as Photo); } catch { /* not a result line */ } }
  return out;
}

type Brand = { head: string; headW: number; body: string; accent: string; dark: string };
const DEFAULT_BRAND: Brand = { head: "Montserrat", headW: 800, body: "Open Sans", accent: "#13b28f", dark: "#0a0a0a" };
const hexOk = (h: unknown): h is string => typeof h === "string" && /^#[0-9a-f]{6}$/i.test(h);
const lum = (h: string) => { const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(h.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
async function googleFont(family: string, weight: number): Promise<boolean> {
  if (!family || /^(system-ui|-apple-system|arial|helvetica|sans-serif|serif|times|georgia|inherit)$/i.test(family)) return false;
  const r = await sh("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", "-A", "Mozilla/5.0", `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:wght@${weight}`], 20_000);
  return r.out.trim() === "200";
}

/** His site's fonts and colours, and its big images (for photos). Falls back to the locked defaults where the site gives nothing usable. */
async function readBrand(site: string | null, dir: string, log: Log): Promise<{ brand: Brand; images: string[] }> {
  if (!site) return { brand: DEFAULT_BRAND, images: [] };
  const bdir = path.join(dir, "brand");
  const r = await sh(process.execPath, [path.join(KIT, "brand.mjs"), site, bdir], 120_000);
  let j: { heads?: [string, number][]; body?: [string, number][]; colors?: [string, number][]; dark?: string | null; images?: string[] } = {};
  try { j = JSON.parse(fs.readFileSync(path.join(bdir, "brand.json"), "utf8")); } catch { log(`brand: could not read ${site} (${r.err.slice(0, 120)})`); return { brand: DEFAULT_BRAND, images: [] }; }
  const brand = { ...DEFAULT_BRAND };
  // the locked look is a heavy sans in capitals: a serif or slab headline font from the site would change it, so those keep the default
  const SERIF = /serif|slab|fraunces|playfair|lora|merriweather|garamond|baskerville|cormorant|bodoni|crimson|spectral|prata|abril|cinzel|gelasio|newsreader|zilla|arvo|bitter|domine|vollkorn|alegreya|cardo|libre caslon|rufina/i;
  const head = j.heads?.[0]?.[0] && !SERIF.test(j.heads[0][0]) ? j.heads[0][0] : undefined;
  if (head && (await googleFont(head, 800))) brand.head = head; else if (head && (await googleFont(head, 700))) { brand.head = head; brand.headW = 700; }
  const body = j.body?.[0]?.[0];
  if (body && !SERIF.test(body) && (await googleFont(body, 400))) brand.body = body;
  if (hexOk(j.dark) && lum(j.dark) < 0.05) brand.dark = j.dark;
  // the accent carries the second half of every headline and the comment word: it has to be vivid and read well on the dark (a grey-blue did not, Neil Rask 27 Nov)
  const sat = (h: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255); const mx = Math.max(r, g, b), mn = Math.min(r, g, b); return mx === 0 ? 0 : (mx - mn) / mx; };
  const accent = (j.colors ?? []).map(([c]) => c).find((c) => hexOk(c) && sat(c) >= 0.45 && contrast(c, brand.dark) >= 4.5);
  if (accent) brand.accent = accent;
  log(`brand: ${brand.head} ${brand.headW} / ${brand.body}, accent ${brand.accent}, dark ${brand.dark}`);
  return { brand, images: (j.images ?? []).filter((u) => /^https?:\/\//.test(u)) };
}

/** What Claude may quote: his captions, his site, his videos. Every URL here is a source a line can point to. */
function sources(person: PersonDetail, presence: Presence, videos: { url: string; title: string }[]) {
  const texts = new Map<string, string>();
  for (const p of presence.instagram?.latest ?? []) if (p.url && p.caption?.trim()) texts.set(p.url, p.caption.trim());
  if (presence.site?.url && presence.site.text) texts.set(presence.site.url, presence.site.text.slice(0, 6000));
  if (presence.cta?.url && presence.cta.text) texts.set(presence.cta.url, presence.cta.text.slice(0, 3000));
  if (presence.instagram?.bio) texts.set(`https://www.instagram.com/${presence.instagram.handle}/`, presence.instagram.bio);
  for (const v of videos) texts.set(v.url, v.title);
  const li = liOf(presence);
  for (const q of li?.latest ?? []) if (q.text.length > 80) texts.set(q.url, q.text.slice(0, 3000));
  const links = new Map<string, string>();
  for (const q of li?.latest ?? []) if ((q.videos?.length || /video|podcast|episode|free|guide|webinar/i.test(q.text)) && q.text.length > 80) links.set(q.url, q.text.split("\n")[0].slice(0, 80));
  for (const v of videos) links.set(v.url, v.title);
  for (const s of person.video_sources ?? []) if (s.url) links.set(s.url, s.title ?? "");
  // a free thing on his site or in his bio: a podcast, a guide, a video page
  for (const l of [...(presence.hub?.links ?? []), ...(presence.instagram?.links ?? [])]) if (l.url && /podd|podcast|spotify|apple\.com\/.*podcast|youtube|youtu\.be|guide|gratis|free|ebook|e-bok|webinar|masterclass|kurs|course|quiz|test|kalkyl|mall|template|checklist/i.test(`${l.title} ${l.url}`)) links.set(l.url, l.title ?? "");
  for (const c of [...(presence.site?.ctas ?? []), ...(presence.cta?.ctas ?? [])]) if (/^https?:\/\//.test(c.href) && /podd|podcast|youtube|guide|gratis|free|ebook|e-bok|webinar|masterclass|ladda ner|download|quiz|kalkyl|mall|checklist/i.test(`${c.text} ${c.href}`)) links.set(c.href, c.text);
  // his own reels and videos on Instagram: a real video of his on the topic is a fine thing to send someone who commented
  for (const p of presence.instagram?.latest ?? []) if (p.url && (p.type === "reel" || p.type === "video") && p.caption?.trim()) links.set(p.url, p.caption.trim().split("\n")[0].slice(0, 80));
  return { texts, links };
}

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const digits = (s: string) => s.match(/\d[\d\s.,]*\d|\d/g)?.map((d) => d.replace(/[\s.,]/g, "")) ?? [];

/** The lines, checked: lengths for the layout, a real source for each, numbers only as the source says them, a real link for the comment word. */
function checkWords(w: Words, texts: Map<string, string>, links: Map<string, string>): string[] {
  const bad: string[] = [];
  if (!w?.cover || !Array.isArray(w.steps) || w.steps.length !== 4 || !w.cta) return ["Return exactly the cover, 4 steps and the cta."];
  const all = [{ k: "cover", t: `${w.cover.h1} ${w.cover.h2} ${w.cover.sub}`, src: w.cover.src }, ...w.steps.map((s, i) => ({ k: `step ${i + 1}`, t: `${s.h1} ${s.h2} ${s.p}`, src: s.src })), { k: "cta", t: `${w.cta.h1} ${w.cta.h2} ${w.cta.p}`, src: w.cta.src }];
  for (const x of all) {
    const src = texts.get(x.src);
    if (!src) { bad.push(`${x.k}: src must be one of the source URLs given, exactly`); continue; }
    const have = new Set(digits(src));
    for (const d of digits(x.t)) if (!have.has(d)) bad.push(`${x.k}: the number ${d} is not in its source; drop it or use the source's number`);
  }
  if (words(w.cover.h1) > 6 || words(w.cover.h2) > 5 || words(w.cover.sub) > 12) bad.push("cover: h1 max 6 words, h2 max 5, sub max 12");
  w.steps.forEach((s, i) => { if (words(s.h1) > 4 || words(s.h2) > 4 || words(s.p) > 18) bad.push(`step ${i + 1}: h1 max 4 words, h2 max 4, p max 18`); });
  if (words(w.cta.h1) > 4 || words(w.cta.h2) > 4 || words(w.cta.p) > 12 || words(w.cta.give) > 10) bad.push("cta: h1 max 4 words, h2 max 4, p max 12, give max 10");
  if (!/^[A-ZÅÄÖ0-9]{3,10}$/.test(w.cta.word ?? "")) bad.push("cta.word: one word, 3 to 10 capital letters");
  if (!links.has(w.cta.link)) bad.push("cta.link must be one of the LINKS given, exactly");
  return bad;
}

async function writeWords(person: PersonDetail, lang: "sv" | "en", texts: Map<string, string>, links: Map<string, string>, log: Log): Promise<Words> {
  const sv = lang === "sv";
  const src = [...texts.entries()].map(([u, t]) => `SOURCE ${u}\n${t.replace(/\s+/g, " ").slice(0, 1500)}`).join("\n\n");
  const linkList = [...links.entries()].map(([u, t]) => `- ${u}${t ? ` (${t})` : ""}`).join("\n");
  const base = `You write an Instagram carousel FOR ${person.full_name}, to post on his own account, in ${sv ? "Swedish" : "English"}, in HIS words. Adam made it as a gift.

THE SHAPE (fixed, Adam approved it): a cover with a hook (h1, then h2 in the accent colour, then one short sub line), 4 steps (each: h1 + h2 = one punchy instruction split in two, and p = one plain line that explains it), and a last slide (h1 + h2 = a short question like "${sv ? "Vill du / lära dig mer?" : "Want / to learn more?"}", p = one line about the free thing, then "word" = the word people comment and "give" = the thing he sends them, as it reads after "${sv ? "Kommentera WORD så skickar jag dig" : "Comment WORD and I'll send you"}": just the thing, e.g. "${sv ? "mina bästa avsnitt om sälj" : "a free training seat"}").
Example (Arvid Nash, sales): cover "Så blir du en toppsäljare." / "Ett steg i taget." / "Från den som driver Sveriges största säljevent." · step "Prata kundnytta," / "inte fördelar" / "Det är det vanligaste misstaget säljare gör." · last "Vill du" / "lära dig mer?" / "100 avsnitt av Sälj med Arvid Nash." / PODD / "mina bästa avsnitt om sälj" (the slide reads "Kommentera PODD så skickar jag dig mina bästa avsnitt om sälj").

RULES
- Every line comes from HIS OWN words in the sources below: his tips, his claims, his phrasing, shortened. Never invent a tip, a claim, a result or a credential. Each slide names the ONE source URL it came from ("src"), exactly as given.
- A number only when that source says that number. No promises of results.
- Every slide's h1 + h2 read together as ONE complete, grammatical sentence a stranger understands at once (with a verb: "Train your techs / to run the call." never a fragment like "Techs who run the call."). Read each pair out loud before you answer.
- The cover tells a stranger in one look who it is for and what they get from swiping. If the hook does not make the topic plain, it is useless (Adam, 27 Nov 2026).
- No step repeats the cover's hook.
- The 4 steps are one topic (the one his sources say most about), in a natural order. The cover's hook promises exactly that topic.
- "link" = the one thing from LINKS below he sends people who comment, on the same topic (his video, episode, guide). Exactly as given. "link_title" = its name in a few words. "word" = one word in capitals that fits it (e.g. PODD, GUIDE, VIDEO, ${sv ? "TIPS" : "TIPS"}).
- Plain words, short, no emojis, no hashtags, no dashes as punctuation, no exclamation marks.${sv ? ' Swedish: "du".' : ""}

LINKS (the only allowed values for "link")
${linkList}

SOURCES
${src}

Return JSON {"cover":{"h1":"","h2":"","sub":"","src":""},"steps":[{"h1":"","h2":"","p":"","src":""} x4],"cta":{"h1":"","h2":"","p":"","word":"","give":"","link":"","link_title":"","src":""}}${JSON_CONTRACT}`;
  let prompt = base;
  for (let t = 0; t < 3; t++) {
    const w = extractJson(await runClaude({ prompt, model: "opus", noMcp: true, timeoutMs: 300_000, label: "carousel" })) as Words;
    const bad = checkWords(w, texts, links);
    if (!bad.length) return w;
    log(`words try ${t + 1}: ${bad.join("; ")}`);
    prompt = `${base}\n\nYOUR LAST ANSWER BROKE THESE RULES, fix every one:\n- ${bad.join("\n- ")}\nYour last answer: ${JSON.stringify(w)}`;
  }
  throw new Error("NO_CAROUSEL: the words did not pass the checks in three tries");
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Does this photo keep his whole head in the clear part of a slide (the same sums as fit.js, which places it in the page)? Hair to chin above the
 * shade, with room, zooming in no further than 2x the photo's own pixels.
 */
function fits(p: Photo, clear: number, strict = true): boolean {
  if (!p.face) return false;
  // H = where the shade turns solid (fit.js: tt + 40 = clear + 210 or less), not the slide's 1350 px: the photo only has to reach it (28 Nov 2026)
  const [fx, fy, fw, fh] = p.face, W = 1080, H = Math.min(1350, clear + 210), s0 = Math.max(W / p.w, H / p.h);
  void fx; void fw;
  // place() in scripts/carousel/fit.js, step for step: the first tier and zoom that keeps his head clear is where the page puts the photo
  for (const tier of [1, 2, 3]) {
    for (let z = 1; z <= 2.0001 && (z === 1 || s0 * z <= 2); z += 0.05) {
      const s = s0 * z, sh2 = p.h * s, cy = (fy + fh / 2) * s, top0 = fy * s - fh * s * 0.35;
      const oy = Math.min(0, Math.max(H - sh2, tier === 3 ? Math.min(20 - top0, clear - (fy + fh * 0.8) * s) : clear * 0.5 - cy));
      const t = top0 + oy, c = (fy + fh) * s + fh * s * 0.1 + oy, mouth = (fy + fh * 0.8) * s + oy;
      const hit = (tier === 1 && t >= 15 && c <= clear - 10) || (tier === 2 && t >= 0 && c <= clear + 60) || (tier === 3 && (fh * s >= 430 || (fh * s >= 250 && t >= -0.2 * fh * s)) && fy * s + oy >= 0 && mouth <= clear + 30);   // 29 Nov: a close-up may lose the top of his hair, never the face; 4 Dec (T55): a medium face 250 px+ up to a fifth of its height, same as fit.js
      if (hit) {
        if (strict && tier > 1) return false;
        // text burned into the photo must land deep in the shade (its solid part starts about 210 px under the clear part), never where it shows
        return (p.boxes ?? []).every(([y, h]) => { const top = y * p.h * s + oy, bot = (y + h) * p.h * s + oy; return bot <= 0 || top >= clear + 170 || top >= 1350; });
      }
      if (tier === 3) break;
    }
  }
  return false;
}

/**
 * 29 Nov 2026: the same check for a slide with its text at the TOP (gen4 "flip", fit.js placeLow, step for step): his whole head in the
 * bottom "clear" px, the photo reaching up to where the shade turns solid. For portraits with the head low (5 English carousels held 28 Nov).
 */
function fitsLow(p: Photo, clear: number, strict = true): boolean {
  if (!p.face) return false;
  const [fx, fy, fw, fh] = p.face, W = 1080, R = Math.min(1350, clear + 210), s0 = Math.max(W / p.w, R / p.h), lo = R - clear;
  void fx; void fw;
  for (const tier of [1, 2]) {
    for (let z = 1; z <= 2.0001 && (z === 1 || s0 * z <= 2); z += 0.05) {
      const s = s0 * z, sh2 = p.h * s, cy = (fy + fh / 2) * s, top0 = fy * s - fh * s * 0.35;
      const oy = Math.min(0, Math.max(R - sh2, (lo + R) / 2 - cy));
      const t = top0 + oy, c = (fy + fh) * s + fh * s * 0.1 + oy;
      const hit = (tier === 1 && t >= lo + 10 && c <= R - 15) || (tier === 2 && t >= lo - 60 && c <= R);
      if (hit) {
        if (strict && tier > 1) return false;
        // text burned into the photo must sit in the solid shade at the top of the photo's part, never where it shows
        return (p.boxes ?? []).every(([y, h]) => { const top = y * p.h * s + oy, bot = (y + h) * p.h * s + oy; return bot <= lo - 170 || top >= R; });
      }
    }
  }
  return false;
}

type Slot = { p: Photo; flip: boolean };
/** Text at the bottom when the photo fits that way, else text at the top (never the cover, never the last slide: its video card sits at the top). */
function fitsAny(p: Photo, clear: number, i: number, strict: boolean): Slot | null {
  if (fits(p, clear, strict)) return { p, flip: false };
  // never the cover either: it is his full photo with the hook under it (30 Nov 2026, Rhys Tully's cover came out as a black block over a cut-off photo)
  if (i > 0 && i < 5 && fitsLow(p, clear, strict)) return { p, flip: true };
  return null;
}

/** Each slide its own photo that fits it: the slide with the least room first, the best-scoring photo that fits; five photos can share the cover's on the last slide. */
function assign(ok: Photo[], clears: number[]): Slot[] | null {
  const order = clears.map((c, i) => ({ c, i })).sort((a, b) => a.c - b.c);
  const out: (Slot | null)[] = clears.map(() => null);
  const used = new Set<string>();
  const first = (cands: Photo[], c: number, i: number, strict: boolean) => { for (const x of cands) { const f = fitsAny(x, c, i, strict); if (f) return f; } return null; };
  for (const strict of [true, false]) {
    for (const { c, i } of order) {
      if (out[i]) continue;
      const f = first(ok.filter((x) => !used.has(x.file)), c, i, strict);
      if (f) { out[i] = f; used.add(f.p.file); }
    }
  }
  // the last slide may reuse a photo when there are only five
  if (!out[5]) out[5] = first(ok, clears[5], 5, false);
  // a slide still empty may reuse a photo that fits it, never the one on the slide next to it (27 Nov 2026: Boyd and Patrik Vik had
  // 36 posts and enough photos of themselves, and were held only because no UNUSED photo kept his head clear on one or two slides)
  for (const { c, i } of order) {
    if (out[i]) continue;
    out[i] = first(ok.filter((x) => out[i - 1]?.p.file !== x.file && out[i + 1]?.p.file !== x.file), c, i, false);
  }
  return out.every(Boolean) ? (out as Slot[]) : null;
}

/** Render with the locked template; slides fit.js flags get the next photo, three rounds. */
async function render(w: Words, brand: Brand, lang: "sv" | "en", photos: Photo[], dir: string, log: Log): Promise<string[]> {
  const ok = photos.filter((p) => p.ok).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  let pick: Slot[] = ok.slice(0, 6).map((p) => ({ p, flip: false }));
  if (pick.length === 5) pick.push(pick[0]);   // five good photos: the cover's comes back on the last slide
  // T55 (4 Dec 2026): four good photos: the second step's photo comes back on step 4, the cover's on the last slide (never side by side)
  if (pick.length === 4) pick.push(pick[1], pick[0]);
  const rdir = path.join(dir, "render");
  fs.mkdirSync(rdir, { recursive: true });
  for (const p of ok) fs.copyFileSync(p.file, path.join(rdir, path.basename(p.file)));
  const out = path.join(rdir, "out");
  const once = async () => {
    const spec = {
      out: "carousel.html", name: "",
      cover: { img: path.basename(pick[0].p.file), flip: pick[0].flip, h1: esc(w.cover.h1), h2: esc(w.cover.h2), sub: esc(w.cover.sub), foot: lang === "sv" ? "4 steg" : "4 steps" },
      steps: w.steps.map((s, i) => ({ img: path.basename(pick[i + 1].p.file), flip: pick[i + 1].flip, h1: esc(s.h1), h2: esc(s.h2), p: esc(s.p) })),
      cta: { img: path.basename(pick[5].p.file), h1: esc(w.cta.h1), h2: esc(w.cta.h2), p: esc(w.cta.p), word: esc(w.cta.word), give: esc(w.cta.give), verb: lang === "sv" ? "Kommentera" : "Comment", and: lang === "sv" ? "så skickar jag dig" : "and I'll send you" },
      brand: { head: brand.head, headW: brand.headW, upper: true, track: "-.01em", body: brand.body, accent: brand.accent, dark: brand.dark, serif: null },
    };
    fs.writeFileSync(path.join(rdir, "spec.json"), JSON.stringify(spec));
    const g = await sh(PY, [path.join(KIT, "gen4.py"), path.join(rdir, "spec.json")], 300_000);
    if (!g.ok) throw new Error(`carousel template: ${g.err.slice(-300)}`);
    fs.rmSync(out, { recursive: true, force: true });
    const r = await sh(process.execPath, [path.join(KIT, "shoot.mjs"), path.join(rdir, "carousel.html"), "6", out], 300_000);
    if (!r.ok) throw new Error(`carousel render: ${r.err.slice(-300)}`);
    return {
      flagged: [...r.out.matchAll(/CHECK slide (\d+): (.*)/g)].map((m) => ({ n: Number(m[1]), why: m[2] })),
      clears: [...r.out.matchAll(/CLEAR slide (\d+): (\d+)/g)].sort((a, b) => Number(a[1]) - Number(b[1])).map((m) => Number(m[2])),
    };
  };
  // the first render measures how much room each slide leaves above its text; then every slide gets a photo that fits that room
  let r = await once();
  const textShows = r.clears.length === 6 && pick.some((x, i) => !(x.flip ? fitsLow : fits)(x.p, r.clears[i], false));
  if (r.flagged.length || textShows) {
    const better = r.clears.length === 6 ? assign(ok, r.clears) : null;
    if (!better) throw new Error(`NO_CAROUSEL: no set of his photos keeps his head clear of the text${r.flagged.length ? ` on every slide (slide ${r.flagged.map((f) => f.n).join(", ")})` : " and the writing in his photos out of sight"}`);
    log(`${r.flagged.length ? `slide ${r.flagged.map((f) => `${f.n} (${f.why})`).join(", ")}` : "text in a photo would show"}: photos placed by the room each slide has`);
    pick = better;
    if (better.some((x) => x.flip)) log(`text at the top on slide ${better.map((x, i) => (x.flip ? i + 1 : 0)).filter(Boolean).join(", ")} (his head sits low in those photos)`);
    r = await once();
    if (r.flagged.length) throw new Error(`NO_CAROUSEL: slide ${r.flagged.map((f) => f.n).join(", ")} still has his head under the text`);
  }
  // one video's stills look alike (same room, same shirt): 1 Dec 2026, Tom Gran and Grant Rask got six slides of one frame,
  // held after the contact-sheet look. At most two slides from one video, else it is not a carousel of him.
  const perVideo = new Map<string, number>();
  for (const x of pick) { const m = path.basename(x.p.file).match(/^yt_([\w-]{11})_/); if (m) perVideo.set(m[1], (perVideo.get(m[1]) ?? 0) + 1); }
  const most = Math.max(0, ...perVideo.values());
  if (most > 2) throw new Error(`NO_CAROUSEL: ${most} of 6 slides are stills from one video, so the slides look the same`);
  log("rendered, every head clear of the text");
  return fs.readdirSync(out).filter((f) => /^\d\d\.png$/.test(f)).sort().map((f) => path.join(out, f));
}

/** 1080x1350 JPEGs (what Instagram takes). */
async function publish(contactId: string, pngs: string[], dir: string): Promise<{ slides: string[]; zip: string | null }> {
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
  const jdir = path.join(dir, "jpg");
  fs.rmSync(jdir, { recursive: true, force: true });
  fs.mkdirSync(jdir, { recursive: true });
  const conv = await sh(PY, ["-c", `import sys\nfrom PIL import Image\nfor i,f in enumerate(sys.argv[2:],1):\n    Image.open(f).convert("RGB").resize((1080,1350),Image.LANCZOS).save(f"{sys.argv[1]}/{i:02d}.jpg",quality=92)`, jdir, ...pngs]);
  if (!conv.ok) throw new Error(`jpeg: ${conv.err.slice(-200)}`);
  const slides: string[] = [];
  for (const f of fs.readdirSync(jdir).filter((x) => x.endsWith(".jpg")).sort()) {
    const key = `carousel/${contactId}/${stamp}/${f}`;
    const { error } = await db.storage.from(BUCKET).upload(key, fs.readFileSync(path.join(jdir, f)), { upsert: true, contentType: "image/jpeg" });
    if (error) throw new Error(`upload failed: ${error.message}`);
    slides.push(db.storage.from(BUCKET).getPublicUrl(key).data.publicUrl);
  }
  // the bucket takes images and video only (no zip): the page saves the slides one by one instead
  const zip: string | null = null;
  return { slides, zip };
}

async function gateOpen(): Promise<boolean> {
  const { data } = await db.from("decisions").select("answer").eq("key", GATE_KEY).maybeSingle();
  return (data as { answer?: string | null } | null)?.answer === "yes";
}

/**
 * Make the carousel for one person. Returns why not, in plain words, when there is none to make (that is not a failure: the card says why).
 * Throws on a broken run (the order tries again on a later tick when the cause is passing, e.g. Claude's limit).
 */
export async function makeCarousel(contactId: string, log: Log = () => {}, opts: { followup?: boolean; words?: Words } = {}): Promise<{ made: boolean; why?: string }> {
  requireWorker("carousel");
  const person = await getPerson(contactId);
  if (!person) throw new Error("person no longer exists");
  const plan = person.value_plan;
  if ((person.tags ?? []).some((t) => t === "adam-handles" || t === "test")) return { made: false, why: "Adam handles this person himself." };
  // a disqualified card never gets a gift (27 Nov 2026: Patrik Vik, disqualified, got a carousel stamped to go out)
  if (((await db.from("contacts").select("disqualified").eq("id", contactId).maybeSingle()).data as { disqualified?: boolean | null } | null)?.disqualified) return { made: false, why: "Disqualified." };
  // a follow-up gift for someone warm who already got the video (Adam, 27 Nov 2026: "send this to him as well to give even more value as a follow up to the loom")
  if (plan.asset_url && !opts.followup && plan.gift_first !== "carousel") return { made: false, why: "Has a video gift." };
  const lang = langOf({ market: person.market, language: person.language, lang_locked: plan.lang_locked });
  const dir = path.join(DATA_DIR, contactId, "carousel");
  fs.mkdirSync(dir, { recursive: true });
  // a carousel-first card (T35) with no carousel goes out with its clip after all
  const no = async (why: string) => { await updateValuePlan(contactId, { carousel_why: why, ...(plan.gift_first === "carousel" ? { gift_first: null } : {}) }); log(`no carousel: ${why}`); return { made: false, why }; };

  let presence: Presence | null = null;
  try { presence = JSON.parse(fs.readFileSync(path.join(DATA_DIR, contactId, "presence.json"), "utf8")) as Presence; } catch { /* never scraped */ }
  // T54 (4 Dec 2026): a man who posts on LinkedIn, not Instagram (the LinkedIn lanes find them), gets his carousel from his LinkedIn posts
  // (scripts/carousel/li-posts.mts writes presence.linkedin): their text for the words, their images, video covers and his photo for the slides
  const li = liOf(presence);
  if (!presence) return no("No Instagram posts of his on file to take photos and words from.");
  if (!presence.instagram?.latest?.length && !(li && li.latest.filter((q) => q.text.length > 80).length >= 3)) return no("No Instagram posts of his on file to take photos and words from.");
  for (const f of ["yunet.onnx", "sface.onnx"]) if (!fs.existsSync(path.join(MODELS, f))) throw new Error(`face model missing: ${path.join(MODELS, f)}`);

  const site = presence.site?.url ?? person.website ?? null;
  const { brand, images } = await readBrand(site, dir, log);
  const { files, ref: pic } = await gatherPhotos(person, presence, dir, images, log);
  // the face the clip pipeline already checked against his videos is a better match than a 150 px profile picture
  const known = path.join(DATA_DIR, contactId, "face_ref.jpg");
  const photos = await judgePhotos(files, fs.existsSync(known) ? known : pic);
  // too few: read more of his posts once (Apify), judge those too
  if (photos.filter((p) => p.ok).length < 12) { const more = await morePhotos(contactId, presence, dir, log); if (more.length) photos.push(...(await judgePhotos(more, fs.existsSync(known) ? known : pic))); }
  // still short (reel covers carry their captions): stills from his own long videos, which carry none
  if (photos.filter((p) => p.ok).length < 12) { const st = await videoFrames(contactId, person, dir, log); if (st.length) photos.push(...(await judgePhotos(st, fs.existsSync(known) ? known : pic))); }
  const good = photos.filter((p) => p.ok);
  log(`photos of him that carry text: ${good.length} of ${photos.length}${photos.length ? ` (${[...new Set(photos.filter((p) => !p.ok).map((p) => p.why))].join(", ")} left out)` : ""}`);
  // T55 (4 Dec 2026): 4 is enough (two of them come back, never on slides side by side); T54 held 8 of 8 LinkedIn men at 0-4
  if (good.length < 4) return no(`Only ${good.length} good photo${good.length === 1 ? "" : "s"} of him (4 needed): the rest are not him, have text in them, or are too small.`);

  let videos: { url: string; title: string }[] = [];
  if (person.youtube_url) {
    try { const { listVideos } = await import("@/lib/worker/value-jobs"); videos = (await listVideos(person.youtube_url, log, 12)).map((v) => ({ url: v.url, title: v.title })); }
    catch (e) { log(`youtube list: ${e instanceof Error ? e.message : e}`); }
  }
  const { texts, links } = sources(person, presence, videos);
  if (texts.size < 3) return no("Too little of his own writing to take the words from.");
  if (!links.size) return no("No video, episode or free guide of his own to send people who comment.");

  let w: Words;
  // words fixed by hand (Adam's notes on a carousel) still pass the same checks
  if (opts.words) { const bad = checkWords(opts.words, texts, links); if (bad.length) throw new Error(`hand words: ${bad.join("; ")}`); }
  try { w = opts.words ?? await writeWords(person, lang, texts, links, log); }
  catch (e) { const m = e instanceof Error ? e.message : String(e); if (m.startsWith("NO_CAROUSEL: ")) return no(m.slice(13)); throw e; }

  let pngs: string[];
  try { pngs = await render(w, brand, lang, photos, dir, log); }
  catch (e) { const m = e instanceof Error ? e.message : String(e); if (m.startsWith("NO_CAROUSEL: ")) return no(m.slice(13)); throw e; }
  const { slides, zip } = await publish(contactId, pngs, dir);
  const now = new Date().toISOString();
  const carousel: Carousel = {
    slides, zip, word: w.cta.word, give: w.cta.give, link: w.cta.link, link_title: w.cta.link_title, lang, made_at: now, ok_at: (await gateOpen()) ? now : null,
    lines: [
      { text: `${w.cover.h1} ${w.cover.h2} ${w.cover.sub}`, src: w.cover.src },
      ...w.steps.map((s) => ({ text: `${s.h1} ${s.h2} ${s.p}`, src: s.src })),
      { text: `${w.cta.h1} ${w.cta.h2} ${w.cta.p} ${w.cta.word}: ${w.cta.give}`, src: w.cta.src },
    ],
  };
  // a failed clip no longer holds him: the carousel is his gift, so the card is ready to send (Neil Rask, 27 Nov 2026)
  await updateValuePlan(contactId, { carousel, carousel_why: null, ...(plan.status === "failed" && !opts.followup ? { status: "ready" as const, error: null } : {}) });
  const slug = await ensurePageSlug(contactId);
  log(`carousel: ${clipUrl(slug)}?preview=1 (${slides.length} slides)${carousel.ok_at ? ", goes out" : ", waits for Adam's yes on Today"}`);
  if (opts.followup) { log(`follow-up gift page: ${clipUrl(slug)}?gift=carousel`); return { made: true }; }
  // a card that never got its words (the clip failed before they were written) gets them written now, with the carousel in the video's place
  if (!plan.cadence?.steps?.length) { const { queueRewrite } = await import("@/lib/value-actions"); await queueRewrite(contactId, person.full_name); }
  else if (carousel.ok_at) await refreshWords(contactId);
  else await askAdam();
  return { made: true };
}

/**
 * The first two carousels go to Adam once, as a Today decision with their links (outreach-loop step 5: "the first real example of a new gift
 * type goes to Adam once"). His yes clears every carousel made so far and every one after it.
 */
export async function askAdam(): Promise<void> {
  const { data: row } = await db.from("decisions").select("key,answer").eq("key", GATE_KEY).maybeSingle();
  if (row) return;
  const { data } = await db.from("contacts").select("full_name,page_slug:value_plan->>page_slug,made:value_plan->carousel->>made_at")
    .eq("dream100", true).not("value_plan->carousel->>made_at", "is", null).order("updated_at", { ascending: true }).limit(2);
  const made = ((data ?? []) as { full_name: string | null; page_slug: string | null }[]).filter((r) => r.page_slug);
  if (!made.length) return;
  // two, or one when no other carousel is still being made (with free photos only, most people have too few: one example should not wait for days)
  if (made.length < 2) {
    const { count } = await db.from("work_orders").select("id", { count: "exact", head: true }).ilike("title", "Make carousel for %").eq("status", "running");
    if ((count ?? 0) > 0) return;
  }
  const why = `The first ${made.length === 1 ? "carousel" : "two carousels"} the machine made, for people with no video to cut from: ${made.map((r) => `${r.full_name}: ${clipUrl(r.page_slug!)}?preview=1`).join(" · ")}. Every line is from their own posts, with its source on the card. Say yes and ${made.length === 1 ? "this one" : "these two"} and every carousel after them go out by themselves, with the same messages as the video, the carousel in its place ("I just made a carousel for you" / "jag har gjort en karusell åt dig"). Say no and nothing goes; tell Claude what to change.`;
  await db.from("decisions").insert({
    key: GATE_KEY, question: `Carousel gift: send ${made.length === 1 ? "this one" : "these two"}, and every one after them?`, why,
    options: [{ key: "yes", label: "Yes, send them" }, { key: "no", label: "No, change something first" }], recommended: "yes", asked_at: new Date().toISOString(),
  });
}

/**
 * On the value tick: Adam's yes clears every carousel waiting (their words turn into the carousel words at once), and people held for having
 * no video get a carousel queued. Never someone already written to, someone Adam handles, or a test person.
 */
export async function carouselTick(): Promise<{ cleared: number; queued: number }> {
  let cleared = 0, queued = 0;
  const { data: gate } = await db.from("decisions").select("answer,applied_at").eq("key", GATE_KEY).maybeSingle();
  const g = gate as { answer?: string | null; applied_at?: string | null } | null;
  // the question for Adam waits until the first carousels are made; asked here too, so it comes even when the later ones all end without a carousel
  if (!g) await askAdam();
  if (g?.answer === "yes") {
    const { data } = await db.from("contacts").select("id").eq("dream100", true).not("value_plan->carousel->>made_at", "is", null).is("value_plan->carousel->>ok_at", null);
    for (const r of (data ?? []) as { id: string }[]) {
      const p = await getPerson(r.id);
      if (!p?.value_plan.carousel) continue;
      await updateValuePlan(r.id, { carousel: { ...p.value_plan.carousel, ok_at: new Date().toISOString() } });
      await refreshWords(r.id);
      cleared++;
    }
    if (!g.applied_at) await db.from("decisions").update({ applied_at: new Date().toISOString(), applied_note: `${cleared} carousel${cleared === 1 ? "" : "s"} cleared; every new one goes out by itself.` }).eq("key", GATE_KEY);
  }
  // held for no video: queue a carousel once (carousel_why records a "can't", so it is not tried again every tick)
  const { data: held } = await db.from("contacts").select("id,full_name,tags,value_plan->>status,asset:value_plan->>asset_url,ok:value_plan->>no_video_ok_at,why:value_plan->>no_clip_why,cw:value_plan->>carousel_why,made:value_plan->carousel->>made_at,sent:value_plan->>sent_at,sent_on:value_plan->sent_on")
    .eq("dream100", true).eq("disqualified", false).in("value_plan->>status", ["ready", "approved", "failed"]).is("value_plan->>asset_url", null).limit(200);
  const rows = (held ?? []) as { id: string; full_name: string | null; tags: string[] | null; status: string; asset: string | null; ok: string | null; why: string | null; cw: string | null; made: string | null; sent: string | null; sent_on: Record<string, string> | null }[];
  const want = rows.filter((r) => !r.ok && !r.cw && !r.made && !r.sent && !Object.keys(r.sent_on ?? {}).some((k) => k !== "linkedin") && !(r.tags ?? []).some((t) => t === "adam-handles" || t === "test"));
  if (want.length) {
    const { data: open } = await db.from("work_orders").select("contact_id").ilike("title", "Make carousel for %").in("status", ["running", "failed"]).in("contact_id", want.map((r) => r.id));
    const has = new Set(((open ?? []) as { contact_id: string }[]).map((o) => o.contact_id));
    for (const r of want.filter((x) => !has.has(x.id))) {
      await db.from("work_orders").insert({ contact_id: r.id, title: `Make carousel for ${r.full_name ?? "this person"}`, steps: [{ label: "His photos, his words, the locked carousel", done: false }], status: "running", needs: "worker" });
      queued++;
    }
  }
  // T35 (1 Dec 2026): carousel-first cards (a clip exists, but the carousel leads) get theirs made before the first message
  const { data: first } = await db.from("contacts").select("id,full_name,sent_on:value_plan->sent_on")
    .eq("dream100", true).eq("disqualified", false).eq("value_plan->>gift_first", "carousel").in("value_plan->>status", ["ready", "approved"])
    .is("value_plan->carousel->>made_at", null).is("value_plan->>carousel_why", null).limit(50);
  const firstWant = ((first ?? []) as { id: string; full_name: string | null; sent_on: Record<string, string> | null }[]).filter((r) => !Object.keys(r.sent_on ?? {}).some((k) => k !== "linkedin"));
  if (firstWant.length) {
    const { data: open } = await db.from("work_orders").select("contact_id").ilike("title", "Make carousel for %").in("status", ["running", "failed"]).in("contact_id", firstWant.map((r) => r.id));
    const has = new Set(((open ?? []) as { contact_id: string }[]).map((o) => o.contact_id));
    for (const r of firstWant.filter((x) => !has.has(x.id))) {
      await db.from("work_orders").insert({ contact_id: r.id, title: `Make carousel for ${r.full_name ?? "this person"}`, steps: [{ label: "His photos, his words, the locked carousel (T35: the carousel leads)", done: false }], status: "running", needs: "worker" });
      queued++;
    }
  }
  return { cleared, queued };
}

/** For the dry run in scripts (no Claude, no upload, nothing saved). */
export const _parts = { readBrand, gatherPhotos, judgePhotos, render, sources, checkWords };

// ── the carousel round (30 Nov 2026) ─────────────────────────────────────────────────────────────────────────────────────────────────────
// Adam: "we can send to a lot more people now especially swedish … the same kind of results as we did with the videos but for a lot more
// people now and when the leads doesn't run out as easily". Everyone who got the video, whose rounds are over and who never answered (no
// reply, no yes, no no, no press, not Later) gets his carousel as ONE new gift round, in the carousel words he cleared. Swedes first.
// The order is "Make carousel for <name>" with blocked_reason "followup"; once made, addCarouselRound puts the round at the end of the
// card's sequence, where the sender takes it like any follow-up (due at once: the last round went days ago).

const ROUND_RUNNING_MAX = 3;      // follow-up carousels being made at once (each one is Chrome + Claude on the Mac)
const ROUND_QUIET_DAYS = 2;       // the last round went at least this long ago

/** A round, made from the carousel and his words, joins the card. Never twice, never when they answered meanwhile. */
export async function addCarouselRound(contactId: string): Promise<boolean> {
  const person = await getPerson(contactId);
  const plan = person?.value_plan;
  if (!person || !plan?.cadence?.steps.length || plan.status !== "sent" || !plan.carousel?.ok_at) return false;
  if (plan.reply || plan.yes_at || plan.no_at || plan.pressed || plan.loom_id) return false;
  if (plan.cadence.steps.some((s) => s.gift === "carousel")) return false;
  const { carouselRoundStep, saveCadence } = await import("@/lib/value-actions");
  const lang = langOf({ market: person.market, language: person.language, lang_locked: plan.lang_locked });
  const step = await carouselRoundStep(person, plan, lang);
  await saveCadence(contactId, { ...plan.cadence, steps: [...plan.cadence.steps, step] });
  const { addNote } = await import("@/lib/people");
  await addNote(contactId, "Carousel round added: the carousel goes to them as a new gift on every platform the first message reached.");
  return true;
}

type RoundRow = { id: string; full_name: string | null; tags: string[] | null; market: string | null; language: string | null; disqualified: boolean | null; value_plan: Record<string, unknown> | null };

/** Who gets the round next: had the video, rounds over, silent. Swedes first, the longest quiet first. */
export async function carouselRoundCandidates(now = Date.now()): Promise<{ id: string; name: string; lang: "sv" | "en"; quietSince: string }[]> {
  const { data, error } = await db.from("contacts").select("id,full_name,tags,market,language,disqualified,value_plan")
    .eq("dream100", true).eq("value_plan->>status", "sent").not("value_plan->>asset_url", "is", null).limit(1000);
  if (error) throw new Error(error.message);
  const out: { id: string; name: string; lang: "sv" | "en"; quietSince: string }[] = [];
  for (const r of (data ?? []) as RoundRow[]) {
    const v = (r.value_plan ?? {}) as Record<string, unknown> & { cadence?: { steps?: { gift?: string }[]; done?: Record<string, { at: string; skipped?: boolean }> }; carousel?: { made_at?: string } | null };
    if (r.disqualified || (r.tags ?? []).some((t) => t === "adam-handles" || t === "test")) continue;
    if (v.reply || v.yes_at || v.no_at || v.pressed || v.loom_id || v.later || v.followups_off || v.booked_at) continue;
    if (v.carousel?.made_at || v.carousel_why) continue;
    const steps = v.cadence?.steps ?? [], done = v.cadence?.done ?? {};
    if (!steps.length || steps.some((s) => s.gift)) continue;
    // every platform the first message reached has had its last round
    const chans = Object.keys(done).filter((k) => k.startsWith("0:") && !done[k].skipped).map((k) => k.slice(2));
    if (!chans.length || !chans.every((ch) => done[`${steps.length - 1}:${ch}`])) continue;
    const last = Object.values(done).map((d) => d.at).sort().at(-1)!;
    if (now - Date.parse(last) < ROUND_QUIET_DAYS * 86_400_000) continue;
    const lang = langOf({ market: r.market, language: r.language, lang_locked: v.lang_locked === true });
    out.push({ id: r.id, name: r.full_name ?? "", lang, quietSince: last });
  }
  return out.sort((a, b) => (a.lang === b.lang ? a.quietSince.localeCompare(b.quietSince) : a.lang === "sv" ? -1 : 1));
}

// ── T5: the carousel after the Loom (2 Dec 2026) ──────────────────────────────────────────────────────────
// The call stage had no test while calls stayed at 0 (Looms out 4 in 7 days, 0 booked). Adam, 25 Nov: after the Loom every follow-up adds something
// new, "a gift" among them, until they say no or book. Everyone past the Loom (page_live, follow-ups on, no stand-in) gets his carousel once, made from
// their own posts; it goes as the next follow-up that is not the booking one (carousel_loom_fu), in his first-message words (lib/press-flow afterLoomWords).

/** Who gets the carousel after the Loom: page live, still in the follow-ups, no carousel tried yet. Swedes first. */
export async function afterLoomCarouselCandidates(): Promise<{ id: string; name: string; lang: "sv" | "en" }[]> {
  const { data, error } = await db.from("contacts").select("id,full_name,tags,market,language,disqualified,value_plan")
    .eq("dream100", true).eq("value_plan->>status", "page_live").limit(300);
  if (error) throw new Error(error.message);
  const out: { id: string; name: string; lang: "sv" | "en" }[] = [];
  for (const r of (data ?? []) as RoundRow[]) {
    const v = (r.value_plan ?? {}) as Record<string, unknown> & { carousel?: { made_at?: string; ok_at?: string | null } | null };
    if (r.disqualified || (r.tags ?? []).some((t) => t === "adam-handles" || t === "test" || t === "robot-yes" || t === "not-a-fit")) continue;
    if (v.no_at || v.booked_at || v.followups_off || v.followups_to || v.later || !v.page_sent_at) continue;
    if (v.carousel?.made_at || v.carousel_why || typeof v.carousel_loom_fu === "number") continue;
    out.push({ id: r.id, name: r.full_name ?? "", lang: langOf({ market: r.market, language: r.language, lang_locked: v.lang_locked === true }) });
  }
  return out.sort((a, b) => (a.lang === b.lang ? 0 : a.lang === "sv" ? -1 : 1));
}

/** A carousel made for someone past the Loom: it goes in their next follow-up that is not the booking one. Once. */
export async function addLoomCarousel(contactId: string): Promise<boolean> {
  const person = await getPerson(contactId);
  const plan = person?.value_plan;
  if (!person || !plan || plan.status !== "page_live" || !plan.carousel?.ok_at || typeof plan.carousel_loom_fu === "number") return false;
  // they already had this carousel as a round before their yes (T29): not new to them
  if (plan.cadence?.steps.some((s) => s.gift === "carousel")) return false;
  const { bookingFu, timesFu } = await import("@/lib/press-flow");
  let fu = (plan.page_fu_n ?? 0) + 1;
  // never on the booking follow-up, nor on the one with two free times (T44)
  while (fu === bookingFu(plan) || fu === timesFu(plan)) fu++;
  await updateValuePlan(contactId, { carousel_loom_fu: fu });
  const { addNote } = await import("@/lib/people");
  await addNote(contactId, `T5: carousel made after the Loom; it goes in follow-up ${fu} after the Loom, on every platform that follow-up reaches.`);
  return true;
}

/** On the value tick: keep up to ROUND_RUNNING_MAX follow-up carousels being made, and add the round to any made one that lacks it. */
export async function carouselRoundTick(): Promise<{ queued: number; added: number }> {
  let queued = 0, added = 0;
  // a made follow-up carousel whose round never joined (the worker stopped between the two): join it now
  const { data: madeRows } = await db.from("contacts").select("id").eq("dream100", true).eq("value_plan->>status", "sent")
    .not("value_plan->>asset_url", "is", null).not("value_plan->carousel->>ok_at", "is", null).limit(200);
  for (const r of (madeRows ?? []) as { id: string }[]) if (await addCarouselRound(r.id).catch(() => false)) added++;
  // a failed order (its blocked_reason becomes the error) keeps that person out, so a broken one is not queued again every tick
  const { data: open } = await db.from("work_orders").select("contact_id").ilike("title", "Make carousel for %").in("status", ["running", "failed"]);
  const busy = new Set(((open ?? []) as { contact_id: string }[]).map((o) => o.contact_id));
  const { count } = await db.from("work_orders").select("id", { count: "exact", head: true }).ilike("title", "Make carousel for %").eq("blocked_reason", "followup").eq("status", "running");
  let room = ROUND_RUNNING_MAX - (count ?? 0);
  // T5: a made carousel for someone past the Loom whose follow-up number was never set (the worker stopped between the two)
  const { data: loomMade } = await db.from("contacts").select("id").eq("dream100", true).eq("value_plan->>status", "page_live")
    .not("value_plan->carousel->>ok_at", "is", null).is("value_plan->carousel_loom_fu", null).limit(50);
  for (const r of (loomMade ?? []) as { id: string }[]) if (await addLoomCarousel(r.id).catch(() => false)) added++;
  if (room <= 0) return { queued, added };
  // people past the Loom first: the call stage is where the goal is behind
  for (const c of [...(await afterLoomCarouselCandidates()), ...(await carouselRoundCandidates())]) {
    if (room <= 0) break;
    if (busy.has(c.id)) continue;
    await db.from("work_orders").insert({ contact_id: c.id, title: `Make carousel for ${c.name || "this person"}`, steps: [{ label: "His photos, his words: the carousel round after the video", done: false }], status: "running", needs: "worker", blocked_reason: "followup" });
    queued++; room--;
  }
  return { queued, added };
}
