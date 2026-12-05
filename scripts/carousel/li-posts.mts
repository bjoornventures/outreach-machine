// T54 (4 Dec 2026): his own LinkedIn posts as the carousel's photo and word source, for the right men with no Instagram.
// Why: the LinkedIn lanes (T48 posters, T53 look-alikes) find men who post on LinkedIn, not Instagram, and have no video to cut, so the clip
// engine says "nothing to cut" and the carousel says "No Instagram posts of his on file": Wilmer Thorn, Daniel Holmgren, Reid Vik, Ali
// Merchant (all passed the finder 3 Dec) sat at "ready" with no first message. LinkedIn is the channel that gets the English yeses (8%).
//
//   npx tsx scripts/carousel/li-posts.mts --id <contactId> [--id ...]     read → <DATA_DIR>/<id>/presence.json .linkedin, clear carousel_why
//   npx tsx scripts/carousel/li-posts.mts --stuck [N]                       every right man held for no gift who has a LinkedIn URL
//
// Reads only: one tab of its own in the machine browser (never his Chrome, never Orca), his recent-activity page, closes the tab.
// Never likes, comments, connects or messages.
import fs from "node:fs";
import path from "node:path";
const { loadEnv } = await import("/Users/you/outreach-machine/scripts/_env.mjs");
loadEnv("/Users/you/outreach-machine");
const { db } = await import("/Users/you/outreach-machine/lib/db.ts");
const { browser } = await import("../sender/browser.mts");

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = (a: number, b: number) => sleep((a + Math.random() * (b - a)) * 1000);

export type LiPost = { url: string; text: string; images: string[]; videos?: string[] };
export type LiFacts = { url: string; name: string; headline: string; photo: string | null; latest: LiPost[]; read_at: string };

// "held for no gift": the carousel said it could not (no Instagram, too few photos), no clip, never written to
const NO_GIFT = /No Instagram posts|good photo|head clear of the text/i;

async function ids(): Promise<{ id: string; name: string; li: string }[]> {
  const want = process.argv.flatMap((a, i) => (process.argv[i - 1] === "--id" ? [a] : []));
  const q = db.from("contacts").select("id,full_name,linkedin_url,tags,disqualified,value_plan").eq("dream100", true).not("linkedin_url", "is", null);
  const { data, error } = want.length ? await q.in("id", want) : await q.in("value_plan->>status", ["ready", "approved", "failed"]).is("value_plan->>asset_url", null).eq("disqualified", false).limit(300);
  if (error) throw error;
  const rows = (data ?? []) as { id: string; full_name: string; linkedin_url: string; tags: string[] | null; value_plan: Record<string, any> }[];
  const out = rows.filter((r) => want.length || (!(r.tags ?? []).some((t) => t === "adam-handles" || t === "test") && !r.value_plan?.sent_at && NO_GIFT.test(String(r.value_plan?.carousel_why ?? "")) && !r.value_plan?.carousel?.made_at));
  const n = Number(arg("--stuck") ?? 0) || out.length;
  return out.slice(0, n).map((r) => ({ id: r.id, name: r.full_name, li: r.linkedin_url }));
}

async function read(page: string, li: string): Promise<LiFacts> {
  const p = (...a: string[]) => browser(...a, "--page", page) as { result?: { result?: unknown } };
  const ev = (js: string): unknown => p("eval", "--expression", js).result?.result;
  const base = li.replace(/[?#].*$/, "").replace(/\/?$/, "/");
  p("goto", "--url", base); p("wait", "--load", "load"); await jitter(6, 9);
  if (/login|authwall|checkpoint/i.test(String(ev("location.href")))) throw new Error(`LinkedIn login needed (${String(ev("location.href"))})`);
  // his own photo only (the nav bar carries Adam's): the first profile photo in the page's main column, outside header and nav
  const head = JSON.parse(String(ev(`JSON.stringify({ name: (document.querySelector('h1')||{}).innerText||'', headline: (document.querySelector('.text-body-medium')||{}).innerText||'',
    photo: (Array.from((document.querySelector('main') || document).querySelectorAll('img')).filter(i => /profile-displayphoto/.test(i.src) && !i.closest('header, nav')).sort((a, b) => (+((b.src.match(/scale_(\\d+)/) || [])[1] || 0)) - (+((a.src.match(/scale_(\\d+)/) || [])[1] || 0)))[0] || {}).src || null })`) || "{}"));
  p("goto", "--url", `${base}recent-activity/all/`); p("wait", "--load", "load"); await jitter(6, 9);
  for (let i = 0; i < 9; i++) { ev("window.scrollBy(0, 2200)"); await jitter(3, 5); }
  // a post of HIS (4 Dec 2026: LinkedIn's new layout has no stable class names and no data-urn): each post is the highest element whose links
  // point at one activity only; its text runs from the "14h •" line to "… more"; a repost names someone else in its header; the same text
  // shared into groups counts once. Images: the post's own (feedshare, video covers, article images), never avatars or logos.
  const GRAB = `JSON.stringify((() => {
    const urnOf = (h) => (h.match(/urn:li:(activity|ugcPost|share):(\\d+)/) || [])[2] || null;
    const seen = new Set(), out = [];
    for (const a of document.querySelectorAll('a[href*="/feed/update/urn:li:"]')) {
      const u = urnOf(a.href); if (!u || seen.has(u)) continue; seen.add(u);
      let el = a;
      while (el.parentElement && el.parentElement !== document.body && new Set(Array.from(el.parentElement.querySelectorAll('a[href*="/feed/update/urn:li:"]')).map(x => urnOf(x.href)).filter(Boolean)).size <= 1) el = el.parentElement;
      const lines = el.innerText.split(/\\n/).map(x => x.trim());
      const head = lines.slice(0, 8).join(' ');
      const t0 = lines.findIndex(x => /^\\d+\\s?(m|h|d|w|mo|yr|min|hr|hrs|days?|weeks?|months?)\\b.*•/i.test(x));
      let body = lines.slice(t0 + 1);
      const end = body.findIndex(x => /^…\\s?more$|^\\.\\.\\.\\s?more$|^…\\s?mer$/i.test(x));
      if (end >= 0) body = body.slice(0, end);
      const text = body.filter(x => x && !/^(Join|Follow|Följ|Visit my website|Feed post)$/i.test(x)).join('\\n').trim();
      const images = Array.from(el.querySelectorAll('img')).map(i => i.src).filter(s => /media\\.licdn\\.com/.test(s) && !/profile-display|group-logo|company-logo|profile-framedphoto/.test(s) && /feedshare|videocover|image-shrink|articleshare|document/.test(s));
      for (const v of el.querySelectorAll('video')) if (v.poster && /media\\.licdn\\.com/.test(v.poster)) images.push(v.poster);
      const videos = Array.from(el.querySelectorAll('video')).map(v => v.currentSrc || v.src || (v.querySelector('source') || {}).src || '').filter(s => /^https:/.test(s));
      out.push({ url: 'https://www.linkedin.com/feed/update/urn:li:activity:' + u + '/', text, images, videos, repost: /\\breposted\\b|\\bdelade\\b|\\bliked\\b|\\bcommented\\b|\\bloves this\\b|\\bcelebrates this\\b|\\bfinds this\\b/i.test(head) });
    }
    const texts = new Set();
    return out.filter(x => !x.repost && (x.text.length > 40 || x.images.length) && !texts.has(x.text.slice(0, 200)) && texts.add(x.text.slice(0, 200)));
  })())`;
  const posts = (JSON.parse(String(ev(GRAB) || "[]")) as (LiPost & { repost: boolean })[]).map(({ url, text, images, videos }) => ({ url, text, images: [...new Set(images)], videos: [...new Set(videos ?? [])] }));
  return { url: base, name: String(head.name ?? "").trim(), headline: String(head.headline ?? "").trim(), photo: head.photo ?? null, latest: posts.slice(0, 25), read_at: new Date().toISOString() };
}

const people = await ids();
if (!people.length) { console.log("nobody held for no gift with a LinkedIn URL"); process.exit(0); }
let page = "";
for (let i = 0; i < 40 && !page; i++) {   // the send lanes borrow the same browser: wait for a free tab
  const t = browser("tab", "create", "--url", "about:blank") as { result?: { browserPageId?: string } };
  page = t.result?.browserPageId ?? "";
  if (!page) await sleep(20_000);
}
if (!page) throw new Error("no tab");
// the worker's own folder (lib/worker/carousel-jobs.ts DATA_DIR), whatever directory this is started from
const DIR = path.join("/Users/you/outreach-machine", "_data", "dream100", "value");
try {
  for (const x of people) {
    try {
      const f = await read(page, x.li);
      const imgs = f.latest.reduce((n, q) => n + q.images.length, 0);
      const file = path.join(DIR, x.id, "presence.json");
      let pres: Record<string, unknown> = {};
      try { pres = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* none yet */ }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ ...pres, linkedin: f }, null, 1));
      // the carousel may now be tried once more (carouselTick queues it when carousel_why is empty)
      if (f.latest.filter((q) => q.text.length > 80).length >= 3) {
        const { data } = await db.from("contacts").select("value_plan").eq("id", x.id).maybeSingle();
        const v = (data?.value_plan ?? {}) as Record<string, unknown>;
        if (NO_GIFT.test(String(v.carousel_why ?? ""))) await db.from("contacts").update({ value_plan: { ...v, carousel_why: null, carousel_src: "linkedin" } }).eq("id", x.id);
      }
      console.log(`${x.name}: ${f.latest.length} posts of his, ${imgs} images, photo ${f.photo ? "yes" : "no"} → ${file}`);
    } catch (e) { console.log(`${x.name}: ${e instanceof Error ? e.message : e}`); if (/login needed/.test(String(e))) break; }
    await jitter(12, 20);   // a person's pace between profiles
  }
} finally { browser("tab", "close", "--page", page); }
