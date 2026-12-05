// Photos for the carousel gift without Apify (27 Nov 2026: 1 carousel made, 13 held: "only N good photos (5 needed)" from the 12 posts Apify
// read, and "no Instagram posts on file" while Apify's month was spent). The machine's own browser (his Instagram login, never his Chrome)
// reads up to 36 post links off the person's grid; each post's caption comes free from its public embed page. They are added to the
// person's presence.json, the old "no carousel" reason is cleared, and the 5-minute carousel tick makes it again.
//
//   npx tsx scripts/carousel/ig-grid.mts            # everyone held for no video whose carousel failed on photos or posts
//   npx tsx scripts/carousel/ig-grid.mts --id <contact id> [--id …]
//
// Reads profile pages only; never opens a chat.
import fs from "node:fs";
import path from "node:path";

const { loadEnv } = await import("../_env.mjs"); loadEnv();
const { db } = await import("../../lib/db.ts");
const { updateValuePlan } = await import("../../lib/people.ts");
const { browser } = await import("../sender/browser.mts");

const ROOT = path.join(import.meta.dirname, "..", "..");
const DATA = path.join(ROOT, "_data", "dream100", "value");
const MAX = 36;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = (a: number, b: number) => sleep((a + Math.random() * (b - a)) * 1000);
const ids = process.argv.flatMap((a, i) => (process.argv[i - 1] === "--id" ? [a] : []));
// the reasons a re-read can fix: too few photos, no posts on file, or no photo that leaves his head clear of the text (more photos = more choice)
const FIXABLE = /good photos? of him|No Instagram posts|head clear of the text/;

type Row = { id: string; full_name: string | null; instagram_handle: string | null; cw: string | null };
let rows: Row[];
if (ids.length) rows = ((await db.from("contacts").select("id,full_name,instagram_handle,cw:value_plan->>carousel_why").in("id", ids)).data ?? []) as Row[];
else {
  const { data } = await db.from("contacts").select("id,full_name,instagram_handle,cw:value_plan->>carousel_why,status:value_plan->>status,asset:value_plan->>asset_url")
    .eq("dream100", true).in("value_plan->>status", ["ready", "approved"]).is("value_plan->>asset_url", null).not("instagram_handle", "is", null).limit(200);
  rows = ((data ?? []) as Row[]).filter((r) => r.cw && FIXABLE.test(r.cw));
  // 1 Dec 2026 (T29): the carousel round after the video was held for photos 11 of 12 times, and this reader only took people with no
  // video. Silent people after the video whose round carousel was held on photos are read too (the round tick makes it again).
  const { data: round } = await db.from("contacts").select("id,full_name,instagram_handle,cw:value_plan->>carousel_why,reply:value_plan->>reply,yes:value_plan->>yes_at,no:value_plan->>no_at,loom:value_plan->>loom_id")
    .eq("dream100", true).eq("value_plan->>status", "sent").not("value_plan->>asset_url", "is", null).not("value_plan->>carousel_why", "is", null).not("instagram_handle", "is", null).limit(300);
  const seen = new Set(rows.map((r) => r.id));
  for (const r of (round ?? []) as (Row & { reply: string | null; yes: string | null; no: string | null; loom: string | null })[])
    if (!seen.has(r.id) && r.cw && FIXABLE.test(r.cw) && !r.reply && !r.yes && !r.no && !r.loom) rows.push(r);
}
console.log(`${rows.length} people to re-read`);

const caption = (html: string): string => {
  const m = html.match(/class="Caption"[^>]*>([\s\S]*?)<div class="CaptionComments"/) ?? html.match(/class="Caption"[^>]*>([\s\S]*?)<\/div>/);
  if (!m) return "";
  return m[1].replace(/<a class="CaptionUsername"[\s\S]*?<\/a>/, "").replace(/<br\s*\/?>/g, "\n").replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
};

const t = browser("tab", "create", "--url", "about:blank") as { result?: { browserPageId?: string } };
const PAGE = t.result?.browserPageId ?? "";
if (!PAGE) throw new Error("no tab");
const p = (...a: string[]) => browser(...a, "--page", PAGE) as { result?: { result?: unknown } };
const ev = (js: string): unknown => p("eval", "--expression", js).result?.result;
let fixed = 0;
try {
  for (const r of rows) {
    const handle = String(r.instagram_handle ?? "").replace(/^@/, "").trim();
    if (!handle) continue;
    p("goto", "--url", `https://www.instagram.com/${handle}/`); p("wait", "--load", "load"); await jitter(5, 9);
    const links = new Set<string>();
    for (let i = 0; i < 5 && links.size < MAX; i++) {
      for (const u of JSON.parse(String(ev(`JSON.stringify(Array.from(document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')).map(a => a.href.split('?')[0]))`) || "[]")) as string[]) {
        const m = u.match(/instagram\.com\/(?:[\w.]+\/)?(p|reel)\/([\w-]+)/);
        if (m) links.add(`https://www.instagram.com/${m[1]}/${m[2]}/`);
      }
      ev("window.scrollBy(0, 2500)"); await jitter(2, 4);
    }
    const file = path.join(DATA, r.id, "presence.json");
    let pres: { instagram?: { handle?: string; latest?: { url: string; type?: string; caption?: string; date?: string | null }[] } } = {};
    try { pres = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* none yet */ }
    pres.instagram ??= { handle };
    const latest = (pres.instagram.latest ??= []);
    const have = new Set(latest.map((x) => x.url.replace(/\/reels?\//, "/p/")));
    let added = 0;
    for (const u of [...links].slice(0, MAX)) {
      if (have.has(u.replace(/\/reels?\//, "/p/"))) continue;
      const html = await fetch(`${u}embed/captioned/`, { headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36" } }).then((x) => x.text()).catch(() => "");
      latest.push({ url: u, type: /\/reel\//.test(u) ? "video" : "image", caption: caption(html), date: null });
      added++;
      await jitter(0.5, 1.5);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(pres, null, 1));
    console.log(`${r.full_name}: ${links.size} posts on the grid, ${added} new, ${latest.length} on file`);
    if (latest.length) {
      // the old photo cache is kept; the new posts are downloaded next to it. Clearing the reason lets carouselTick queue it again.
      await updateValuePlan(r.id, { carousel_why: null } as never);
      fixed++;
    }
    await jitter(6, 12);
  }
} finally { browser("tab", "close", "--page", PAGE); }
console.log(`DONE: ${fixed} cleared for a new carousel`);
