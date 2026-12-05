// THE LEAK AUDIT for one Dream 100 person (28 Oct 2026).
//
// Adam, 27 Oct: "Can you analyze all of their links to see where they are leaking, so we can do that
// in the Loom and the page? Something so good they can't say no." And 28 Oct: the bio has to come from
// his own profile-optimization prompts, "because if it's not a good bio, we're not delivering value."
//
//   scrape   Instagram (Apify profile scraper: name field, bio, links, followers, the last 12 posts),
//            every bio link rendered in a headless browser (link hubs expanded, tracking pixels and
//            booking widgets read off the network, the main button followed one hop), and their
//            YouTube (yt-dlp: subscribers, last uploads, what the description links to).
//   measure  the numbers are computed HERE, never by the model: days since the last post, posts in
//            90 days, reel views against followers, the best post against the median, pixels yes/no.
//   write    the three leaks closest to money (evidence + the fix), with Opus; then the bio with
//            Adam's "08 Instagram Profile" prompt and the pinned reel with "12 Pinned Post", both read
//            from the vault at run time and filled with what the scrape found.
//
// Worker only (Apify token, headless Chrome, yt-dlp and `claude -p` live on the Mac).

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { runSync } from "@/lib/apify";
import { playbookPrompt } from "@/lib/playbook";
import { runClaude, extractJson, JSON_CONTRACT } from "@/lib/claude";
import { HOME, vaultPath, ytCookieArgs } from "@/lib/runtime";
import type { PersonDetail } from "@/lib/people";
import type { ValueAudit, ValuePlan } from "@/lib/value-plan";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";
const PROMPTS = "Business/Prompts/Profile Optimization";

// ── what the scrape returns ───────────────────────────────────────────────────────────────────
export interface IgPost { date: string; type: "reel" | "carousel" | "photo" | "video"; likes: number; comments: number; views: number | null; caption: string; pinned: boolean; url: string; image?: string }
export interface IgFacts {
  handle: string; name: string; bio: string; followers: number | null; following: number | null; posts: number | null;
  category: string | null; verified: boolean; highlights: number | null; private: boolean;
  links: { title: string; url: string }[]; latest: IgPost[];
  /** profile photo: who a guest clip must show (30 Oct, Company 029C's first cut showed the host) */
  pic?: string;
}
export interface PageFacts {
  url: string; final: string; title: string; description: string; text: string;
  ctas: { text: string; href: string }[];
  /** every social / email / chat link on the page, icon-only ones too (Rhys Pryce's footer, 30 Oct) */
  socials?: string[];
  trackers: { meta: boolean; google: boolean; tiktok: boolean; linkedin: boolean };
  booking: boolean; emailCapture: boolean; forms: number; rendered: boolean;
  /** distinct links a visitor can press on the page (scrapes before 4 Nov 2026 don't have it: lib/loom-notes.ts counts ctas instead) */
  linkCount?: number;
}
export interface YtFacts {
  url: string; channel: string; subscribers: number | null;
  videos: { id: string; title: string; views: number | null; duration: number | null }[];
  shorts: { title: string; views: number | null }[];
  latest: { title: string; date: string | null; description: string } | null;
}
export interface Presence {
  scraped_at: string;
  instagram: IgFacts | null;
  hub: { url: string; links: { title: string; url: string }[]; socials?: string[] } | null;
  site: PageFacts | null;
  cta: PageFacts | null;
  youtube: YtFacts | null;
  errors: string[];
}

const LINK_HUB = /(^|\.)(linktr\.ee|linktree\.com|stan\.store|beacons\.ai|bio\.link|lnk\.bio|campsite\.bio|taplink\.cc|hoo\.be|komi\.io|snipfeed\.co|linkin\.bio|tap\.bio|bio\.site|solo\.to|allmylinks\.com|linkpop\.com|carrd\.co|lynx\.bio)$/i;
const SOCIAL = /(^|\.)(instagram|facebook|fb|tiktok|twitter|x|youtube|youtu|linkedin|snapchat|threads|spotify|apple|wa|whatsapp|t)\.(com|be|me|ee)$/i;
const host = (u: string) => { try { return new URL(u).host.replace(/^www\./, "").toLowerCase(); } catch { return ""; } };
const days = (iso: string | null | undefined) => (iso ? Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 86_400_000)) : null);
const median = (xs: number[]) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const n = (x: number | null | undefined) => (x == null ? "?" : x >= 10_000 ? `${Math.round(x / 1000)}k` : x >= 1000 ? `${(x / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(x));

function igHandle(p: PersonDetail): string | null {
  const h = (p.instagram_handle ?? "").trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//, "").split(/[/?#]/)[0];
  return h || null;
}

// ── Instagram ─────────────────────────────────────────────────────────────────────────────────
export async function scrapeInstagram(handle: string): Promise<IgFacts | null> {
  const items = await runSync<Record<string, any>>("apify~instagram-profile-scraper", { usernames: [handle] });
  const it = items.find((x) => String(x.username ?? "").toLowerCase() === handle.toLowerCase()) ?? items[0];
  // a restricted profile (age/region gate: Troy, 30 Oct) still hands back its bio link: keep that, it holds the Linktree
  if (!it || (it.error && !it.externalUrl && !(it.externalUrls ?? []).length)) return null;
  const typeOf = (p: Record<string, any>): IgPost["type"] => (p.productType === "clips" ? "reel" : p.type === "Sidecar" ? "carousel" : p.type === "Video" ? "video" : "photo");
  return {
    handle, name: String(it.fullName ?? ""), bio: String(it.biography ?? "").trim(), pic: it.profilePicUrlHD ?? it.profilePicUrl ?? undefined,
    followers: it.followersCount ?? null, following: it.followsCount ?? null, posts: it.postsCount ?? null,
    category: it.businessCategoryName ?? null, verified: !!it.verified, highlights: it.highlightReelCount ?? null, private: !!it.private,
    links: ((it.externalUrls ?? []) as { title?: string; url?: string }[]).filter((l) => l.url).map((l) => ({ title: String(l.title ?? ""), url: String(l.url) }))
      .concat(it.externalUrl && !(it.externalUrls ?? []).length ? [{ title: "", url: String(it.externalUrl) }] : []),
    latest: ((it.latestPosts ?? []) as Record<string, any>[]).map((p) => ({
      date: String(p.timestamp ?? ""), type: typeOf(p), likes: Number(p.likesCount ?? 0), comments: Number(p.commentsCount ?? 0),
      views: typeof p.videoViewCount === "number" ? p.videoViewCount : null, caption: String(p.caption ?? "").replace(/\s+/g, " ").slice(0, 300),
      pinned: !!p.isPinned, url: String(p.url ?? ""), image: p.displayUrl ? String(p.displayUrl) : undefined,   // the brand colour is read from these
    })),
  };
}

// ── pages, rendered ───────────────────────────────────────────────────────────────────────────
type Browser = { newPage(): Promise<any>; close(): Promise<void> };

export async function openBrowser(): Promise<Browser | null> {
  try {
    const puppeteer = (await import("puppeteer")).default;
    return (await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"], timeout: 45_000, protocolTimeout: 90_000 })) as unknown as Browser;
  } catch { return null; } // Resolve open on the Air can starve Chrome (27 Oct): fall back to plain fetch
}

const TRACK = {
  meta: /connect\.facebook\.net|facebook\.com\/tr|fbq\(/,
  google: /googletagmanager\.com|google-analytics\.com|gtag\(|analytics\.google\.com/,
  tiktok: /analytics\.tiktok\.com|ttq\./,
  linkedin: /snap\.licdn\.com|px\.ads\.linkedin/,
};
const BOOKING = /calendly\.com|cal\.com|acuityscheduling|youcanbook\.me|tidycal|savvycal|hubspot\.com\/meetings|bokadirekt|timecenter|zcal\.co/;
const EMAIL_TOOLS = /klaviyo|mailchimp|convertkit|kit\.com|mailerlite|activecampaign|sendinblue|brevo|rule\.io|getresponse|flodesk|beehiiv|substack/;

export async function renderPage(browser: Browser | null, url: string): Promise<PageFacts | null> {
  if (browser) {
    let page: any = null;
    try {
      page = await browser.newPage();
      await page.setUserAgent(UA);
      const reqs: string[] = [];
      page.on("request", (r: { url(): string }) => reqs.push(r.url()));
      await page.goto(url, { waitUntil: "networkidle2", timeout: 35_000 }).catch(() => null);
      // Pixels often load late (tag managers, consent banners, lazy scripts): Robin's homepage pixel
      // showed up on one run and not the next. Scroll and wait before reading the network.
      await page.evaluate("window.scrollTo(0, document.body.scrollHeight)").catch(() => null);
      await new Promise((r) => setTimeout(r, 6000));
      // A STRING, not a function: tsx/esbuild wraps inner arrow functions in `__name(...)`, which does
      // not exist in the browser, so a function here threw and every SPA site fell back to an empty
      // static fetch (Robin's ecomlaunch.se, 28 Oct 2026).
      const d = (await page.evaluate(`(() => {
        const m = document.querySelector('meta[name="description"], meta[property="og:description"]');
        const ctas = Array.from(document.querySelectorAll("a,button")).map((a) => ({ text: (a.innerText || a.getAttribute("aria-label") || "").trim().replace(/\\s+/g, " ").slice(0, 80), href: a.href || "" })).filter((c) => c.text);
        return {
          final: location.href, title: document.title, description: m ? m.content : "", text: (document.body ? document.body.innerText : "").slice(0, 8000),
          ctas, socials: Array.from(document.querySelectorAll("a[href]")).map((a) => a.href).filter((h) => /instagram\\.com|facebook\\.com|fb\\.com|linkedin\\.com|youtube\\.com|youtu\\.be|tiktok\\.com|(\\/\\/|\\.)(x|twitter)\\.com\\/|wa\\.me|api\\.whatsapp|mailto:|t\\.me\\/|skool\\.com|discord\\.(gg|com)/i.test(h)).slice(0, 60),
          links: new Set(Array.from(document.querySelectorAll("a[href]")).map((a) => a.href.split("#")[0].replace(/\\/$/, "")).filter((h) => /^https?:/.test(h))).size, forms: document.querySelectorAll("form").length, email: !!document.querySelector('input[type="email"]'), html: document.documentElement.outerHTML.slice(0, 400000),
        };
      })()`)) as { final: string; title: string; description: string; text: string; ctas: { text: string; href: string }[]; socials: string[]; links: number; forms: number; email: boolean; html: string };
      const all = reqs.join("\n") + "\n" + d.html;
      return {
        url, final: d.final, title: d.title, description: d.description, text: d.text,
        ctas: dedupeCtas(d.ctas), socials: [...new Set(d.socials)], linkCount: d.links, forms: d.forms, rendered: true,
        trackers: { meta: TRACK.meta.test(all), google: TRACK.google.test(all), tiktok: TRACK.tiktok.test(all), linkedin: TRACK.linkedin.test(all) },
        booking: BOOKING.test(all), emailCapture: d.email || EMAIL_TOOLS.test(all),
      };
    } catch { /* fall through to fetch */ }
    finally { try { await page?.close(); } catch {} }
  }
  try {
    const res = await fetch(url, { headers: { "user-agent": UA }, redirect: "follow", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const html = (await res.text()).slice(0, 400_000);
    const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, "\n").replace(/&nbsp;/g, " ").replace(/\n\s*\n+/g, "\n").slice(0, 8000);
    const ctas = [...html.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({ text: m[2].replace(/<[^>]+>/g, "").trim().slice(0, 80), href: new URL(m[1], res.url).href })).filter((c) => c.text);
    return {
      url, final: res.url, title: (html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "").trim(), description: html.match(/name="description" content="([^"]*)"/)?.[1] ?? "",
      text, ctas: dedupeCtas(ctas), forms: (html.match(/<form/g) ?? []).length, rendered: false,
      socials: [...new Set([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&")).filter((h) => SOCIAL_LINK.test(h)))].slice(0, 60),
      trackers: { meta: TRACK.meta.test(html), google: TRACK.google.test(html), tiktok: TRACK.tiktok.test(html), linkedin: TRACK.linkedin.test(html) },
      booking: BOOKING.test(html), emailCapture: /type="email"/.test(html) || EMAIL_TOOLS.test(html),
    };
  } catch { return null; }
}

const SOCIAL_LINK = /instagram\.com|facebook\.com|fb\.com|linkedin\.com|youtube\.com|youtu\.be|tiktok\.com|(\/\/|\.)(x|twitter)\.com\/|wa\.me|api\.whatsapp|mailto:|t\.me\/|skool\.com|discord\.(gg|com)/i;

function dedupeCtas(cs: { text: string; href: string }[]) {
  const seen = new Set<string>();
  return cs.filter((c) => { const k = `${c.text}|${c.href}`; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 40);
}

/** The button a buyer presses: apply, book, buy, start. Same site, not an anchor on the same page. */
function mainCta(site: PageFacts): string | null {
  const own = host(site.final);
  const bare = (u: string) => u.split("#")[0].replace(/\/$/, "");
  const hit = site.ctas.find((c) => /ansök|boka|book|apply|köp|buy|kom igång|get started|starta|anmäl|join|gå med|bli medlem|ladda ner|download|gratis|free|kontakt|contact/i.test(c.text)
    && /^https?:/.test(c.href) && bare(c.href) !== bare(site.final)
    && (host(c.href) === own || BOOKING.test(c.href)));
  return hit?.href ?? null;
}

// ── YouTube ───────────────────────────────────────────────────────────────────────────────────
export function ytdlp(args: string[], timeoutMs = 150_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("yt-dlp", [...ytCookieArgs(), "--remote-components", "ejs:github", ...args], {
      timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, PATH: `${HOME}/.local/bin:${HOME}/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH ?? ""}` },
    }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

async function scrapeYouTube(url: string): Promise<YtFacts | null> {
  const base = url.trim().replace(/\/+$/, "").replace(/\/(videos|shorts|featured|streams)$/, "");
  if (/watch\?v=|youtu\.be\//.test(base)) return null; // a single episode on someone else's channel is not their channel
  const d = JSON.parse(await ytdlp(["--flat-playlist", "--playlist-end", "12", "-J", `${base}/videos`])) as Record<string, any>;
  const videos = ((d.entries ?? []) as Record<string, any>[]).map((e) => ({ id: String(e.id), title: String(e.title ?? ""), views: e.view_count ?? null, duration: e.duration ?? null }));
  let shorts: YtFacts["shorts"] = [];
  try { shorts = ((JSON.parse(await ytdlp(["--flat-playlist", "--playlist-end", "6", "-J", `${base}/shorts`], 90_000)).entries ?? []) as Record<string, any>[]).map((e) => ({ title: String(e.title ?? ""), views: e.view_count ?? null })); } catch { /* no shorts tab */ }
  let latest: YtFacts["latest"] = null;
  if (videos[0]) {
    try {
      const v = JSON.parse(await ytdlp(["--skip-download", "-J", `https://www.youtube.com/watch?v=${videos[0].id}`])) as Record<string, any>;
      const ud = String(v.upload_date ?? "");
      latest = { title: String(v.title ?? ""), date: ud.length === 8 ? `${ud.slice(0, 4)}-${ud.slice(4, 6)}-${ud.slice(6)}` : null, description: String(v.description ?? "").slice(0, 700) };
    } catch { /* fine */ }
  }
  return { url: base, channel: String(d.channel ?? d.uploader ?? d.title ?? ""), subscribers: d.channel_follower_count ?? null, videos, shorts, latest };
}

// ── the whole scrape ──────────────────────────────────────────────────────────────────────────
export async function scrapePresence(person: PersonDetail, log?: (l: string) => void): Promise<Presence> {
  const out: Presence = { scraped_at: new Date().toISOString(), instagram: null, hub: null, site: null, cta: null, youtube: null, errors: [] };
  const handle = igHandle(person);
  const yt = person.youtube_url && !/watch\?v=|youtu\.be\//.test(person.youtube_url) ? person.youtube_url : null;

  const [ig, ytf] = await Promise.all([
    handle ? scrapeInstagram(handle).catch((e) => { out.errors.push(`instagram: ${e instanceof Error ? e.message : e}`); return null; }) : Promise.resolve(null),
    yt ? scrapeYouTube(yt).catch((e) => { out.errors.push(`youtube: ${e instanceof Error ? e.message : e}`); return null; }) : Promise.resolve(null),
  ]);
  out.instagram = ig; out.youtube = ytf;
  log?.(`scrape: instagram ${ig ? `@${ig.handle} ${n(ig.followers)} followers, ${ig.latest.length} posts read` : "none"} · youtube ${ytf ? `${ytf.channel} ${n(ytf.subscribers)} subs` : "none"}`);

  const browser = await openBrowser();
  try {
    // Their bio link first (it is what a follower actually clicks), a link hub expanded one level.
    const bioLinks = ig?.links ?? [];
    const hubUrl = bioLinks.map((l) => l.url).find((u) => LINK_HUB.test(host(u)));
    if (hubUrl) {
      const hub = await renderPage(browser, hubUrl);
      if (hub) out.hub = { url: hubUrl, links: hub.ctas.filter((c) => /^https?:/.test(c.href) && !LINK_HUB.test(host(c.href))).map((c) => ({ title: c.text, url: c.href })).slice(0, 12), socials: hub.socials ?? [] };
    }
    const candidates = [...bioLinks.map((l) => l.url), ...(out.hub?.links.map((l) => l.url) ?? []), person.website ?? ""]
      .filter((u) => /^https?:/.test(u) && !LINK_HUB.test(host(u)) && !SOCIAL.test(host(u)));
    const siteUrl = candidates[0] ?? null;
    if (siteUrl) {
      out.site = await renderPage(browser, siteUrl);
      const next = out.site ? mainCta(out.site) : null;
      if (next) out.cta = await renderPage(browser, next);
    }
    log?.(`scrape: site ${out.site ? `${host(out.site.final)}${out.site.rendered ? "" : " (static)"}` : "none"}${out.cta ? ` → ${out.cta.final}` : ""}`);
  } finally { try { await browser?.close(); } catch {} }
  return out;
}

// ── the numbers, measured in code ─────────────────────────────────────────────────────────────
export function measuredFacts(p: Presence): string[] {
  const f: string[] = [];
  const ig = p.instagram;
  if (ig) {
    f.push(`Instagram @${ig.handle}: ${n(ig.followers)} followers, ${n(ig.posts)} posts in total${ig.verified ? ", verified" : ""}${ig.highlights != null ? `, ${ig.highlights} highlights` : ""}.`);
    f.push(ig.bio ? `Bio (${ig.bio.length} characters): "${ig.bio.replace(/\n/g, " / ")}"` : "Bio: EMPTY. There is no text in the bio at all.");
    f.push(`Name field: "${ig.name}"${ig.category ? ` · category shown: ${ig.category}` : ""}.`);
    f.push(ig.links.length ? `Bio links: ${ig.links.map((l) => `${l.title ? `"${l.title}" → ` : ""}${l.url}`).join(" · ")}` : "Bio links: none.");
    const posts = ig.latest.filter((x) => x.date);
    if (posts.length) {
      const last = Math.min(...posts.map((x) => days(x.date) ?? 9999));
      const in90 = posts.filter((x) => (days(x.date) ?? 9999) <= 90).length;
      f.push(`Last post ${last} days ago. Posts in the last 90 days: ${in90}${posts.length >= 12 && in90 >= 12 ? "+" : ""}.`);
      const pinned = posts.filter((x) => x.pinned).length;
      f.push(`Pinned posts: ${pinned}.`);
      const reels = posts.filter((x) => x.views != null);
      if (reels.length && ig.followers) {
        const avg = Math.round(reels.reduce((a, b) => a + (b.views ?? 0), 0) / reels.length);
        f.push(`Reels/videos read: ${reels.length}, average ${n(avg)} views (${Math.round((avg / ig.followers) * 100)}% of followers).`);
      }
      const med = median(posts.map((x) => x.likes));
      const best = [...posts].sort((a, b) => b.likes - a.likes)[0];
      if (best && med > 0) f.push(`Best of the last ${posts.length} by likes: ${best.type} from ${best.date.slice(0, 10)}, ${n(best.likes)} likes (${(best.likes / med).toFixed(1)}× the median of ${n(Math.round(med))}): "${best.caption.slice(0, 90)}"`);
      const byType = (["reel", "carousel", "photo", "video"] as const).map((t) => { const xs = posts.filter((x) => x.type === t); return xs.length ? `${t} ${xs.length} (median ${n(Math.round(median(xs.map((x) => x.likes))))} likes)` : null; }).filter(Boolean);
      f.push(`Mix of the last ${posts.length}: ${byType.join(", ")}.`);
      const withCta = posts.filter((x) => /länk|link|bio|dm|kommentera|comment|ansök|boka|book|apply/i.test(x.caption)).length;
      f.push(`Captions that tell the viewer what to do next: ${withCta} of ${posts.length}.`);
    }
  }
  if (p.hub) f.push(`Link hub ${host(p.hub.url)}: ${p.hub.links.map((l) => `"${l.title}"`).join(", ")}.`);
  const page = (label: string, s: PageFacts | null) => {
    if (!s) return;
    const t = s.trackers;
    f.push(`${label} ${s.final}: "${s.title}". Tracking: Meta pixel ${t.meta ? "yes" : "NO"}, Google ${t.google ? "yes" : "NO"}, TikTok ${t.tiktok ? "yes" : "no"}. Booking widget: ${s.booking ? "yes" : "no"}. Email capture: ${s.emailCapture ? "yes" : "no"}.${s.forms ? ` Forms: ${s.forms}.` : ""}${s.rendered ? "" : " (read without a browser; trackers loaded by script may be missed)"}`);
  };
  page("Website", p.site);
  page("Main button leads to", p.cta);
  if (p.site && p.instagram?.links.length) {
    const direct = p.instagram.links.some((l) => p.cta && l.url.replace(/\/$/, "") === p.cta.final.replace(/\/$/, ""));
    if (p.cta && !direct) f.push(`The bio link lands on ${host(p.site.final)}${new URL(p.site.final).pathname}, not on the page where you apply/book (${p.cta.final}).`);
  }
  const y = p.youtube;
  if (y) {
    const vs = y.videos.filter((v) => v.views != null);
    f.push(`YouTube "${y.channel}": ${n(y.subscribers)} subscribers. Last ${vs.length} videos average ${n(Math.round(vs.reduce((a, b) => a + (b.views ?? 0), 0) / Math.max(1, vs.length)))} views; best "${[...vs].sort((a, b) => (b.views ?? 0) - (a.views ?? 0))[0]?.title ?? ""}" (${n([...vs].sort((a, b) => (b.views ?? 0) - (a.views ?? 0))[0]?.views)}).`);
    if (y.latest) f.push(`Latest upload ${y.latest.date ?? "?"} (${days(y.latest.date) ?? "?"} days ago): "${y.latest.title}". Description starts: "${y.latest.description.slice(0, 160).replace(/\n/g, " / ")}"`);
    if (y.shorts.length) f.push(`Shorts: ${y.shorts.length} read, ${y.shorts.map((s) => n(s.views)).join(", ")} views.`);
  }
  for (const e of p.errors) f.push(`(could not read: ${e.slice(0, 120)})`);
  return f;
}

export function contentSample(p: Presence): string {
  const lines: string[] = [];
  if (p.youtube?.videos.length) lines.push("YouTube titles:", ...p.youtube.videos.slice(0, 12).map((v) => `- "${v.title}" (${n(v.views)} views)`));
  if (p.instagram?.latest.length) lines.push("Instagram captions (newest first):", ...p.instagram.latest.slice(0, 12).map((x) => `- ${x.date.slice(0, 10)} ${x.type}, ${n(x.likes)} likes${x.views != null ? `, ${n(x.views)} views` : ""}: "${x.caption || "(no caption)"}"`));
  return lines.join("\n");
}

function describePerson(p: PersonDetail): string {
  return [
    `Name: ${p.full_name}`, p.company ? `Company: ${p.company}` : null, p.title ? `Title: ${p.title}` : null,
    p.pointers?.note ? `Adam's scan note: ${p.pointers.note}` : null, p.notes ? `Notes: ${p.notes.slice(0, 600)}` : null,
  ].filter(Boolean).join("\n");
}

// ── 1. the leaks ──────────────────────────────────────────────────────────────────────────────
export async function writeAudit(person: PersonDetail, p: Presence, lang: "sv" | "en"): Promise<ValueAudit & { buyer: string }> {
  const facts = measuredFacts(p);
  const prompt = `You are Adam Bjöörn's marketing brain. Adam builds profitable personal brands for founders. He is about to show ONE founder where their online presence leaks money, by walking the path their buyer walks: sees content → checks the profile → clicks the link → applies / books / buys → and the owner knows which content did it. Find THREE leaks, exactly ONE per stage, in this order (Alessandro's chain, "no organic reach, no conversion, no tracking"):
1. CLARITY: does the content reach a buyer and speak to them?
2. CONVERSION: profile, bio, pinned posts, link, page: does a stranger know what to do next, and is it easy? If several things are broken, take the one closest to money.
3. TRACKING: do they know which content makes the money? You cannot see their numbers, so build it on what can be seen from the outside (one link everywhere, no keyword to count, no pixel found, no next step to measure).

THE PERSON
${describePerson(person)}

MEASURED FACTS (computed from a scrape today; these numbers are true, use them as evidence)
${facts.map((f) => `- ${f}`).join("\n")}

${contentSample(p)}

${person.value_plan.extra_context ? `ADAM PASTED THIS ABOUT THEM (his own notes, their funnel, a DM, page text; treat it as true and use it)\n${person.value_plan.extra_context.slice(0, 6000)}\n\n` : ""}THEIR WEBSITE, as rendered
${(p.site?.text ?? "(no website read)").slice(0, 4500)}
${p.cta ? `\nTHE PAGE THE MAIN BUTTON LEADS TO (${p.cta.final})\n${p.cta.text.slice(0, 2000)}` : ""}

WRITE
- buyer: one sentence: who buys from them and what that buyer wants, inferred from the site and content (English, for Adam).
- works: one sentence in ${lang === "sv" ? "Swedish" : "English"} on what ALREADY works, with its number (it opens the Loom on something true).
- leaks: exactly 3, one per stage, in the order CLARITY, CONVERSION, TRACKING. Each:
  - title: max 8 words, plain, says the problem (${lang === "sv" ? "Swedish" : "English"}).
  - saw: 1 to 2 sentences: what Adam saw, with the number or the exact thing from the facts. Addressed to them ("du"${lang === "sv" ? "" : "/\"you\""}).
  - fix: 1 to 2 sentences: the concrete change they can make this week. Specific to them, not generic advice.
- facts: the 5 to 8 most telling measured facts above, shortened to one line each, in English (for Adam's card).

RULES
- Every claim must be backed by the facts or the page text above. Never invent numbers, revenue, ad spend or problems. If something could not be read, do not build a leak on it.
- Before calling something a leak, ask whether it could be a choice that works. A link that goes to a video may be their VSL, the asset that sells: a video's age is never a problem on its own, and neither is their own domain pointing at it. Judge only what a ready buyer can do next. If you cannot say why it loses them money, pick a different leak. (Adam, 2 Nov 2026, on a year-old YouTube video behind someone's domain: "It could be a VSL that's the most important asset he has.")
- The text of a YouTube page contains ads and recommended videos served to whoever opens it. They are not theirs: never mention them.
- No tracking pixel is only a leak when there is traffic to waste (followers, views); say what it costs them (no retargeting of people who already watched). Pixel detection can miss a pixel that loads after a cookie banner, so word it as what Adam could not find ("jag hittade ingen Meta pixel på ..."), never as a certainty.
- Prefer leaks the person can check on their own phone in five seconds (an empty bio, a link to the wrong page) over technical ones.
- Plain words a 12-year-old reads without effort. ${lang === "sv" ? "Swedish, \"du\", never \"ni\"." : ""} No dashes as punctuation, no exclamation marks, no hype words (grymt, fantastiskt, amazing), no "game changer".
- Do not mention Adam, agencies or a call. This is about them.

Return a JSON object: { "buyer": string, "works": string, "leaks": [{ "title": string, "saw": string, "fix": string }], "facts": string[] }${await playbookPrompt("leaks")}${JSON_CONTRACT}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const out = await runClaude({ prompt, noMcp: true, model: "opus", timeoutMs: 300_000 });
    const d = extractJson(out) as { buyer?: string; works?: string; leaks?: { title?: string; saw?: string; fix?: string }[]; facts?: string[] } | null;
    const leaks = (d?.leaks ?? []).filter((l) => l?.title && l?.saw).map((l) => ({ title: tidy(l.title!), saw: tidy(l.saw!), fix: tidy(l.fix ?? "") })).slice(0, 3);
    if (leaks.length >= 2) return { leaks, works: d?.works ? tidy(d.works) : null, facts: (d?.facts ?? []).slice(0, 8), buyer: d?.buyer ?? "", scraped_at: p.scraped_at };
  }
  throw new Error("the leak audit came back empty twice");
}

const tidy = (s: string) => s.replace(/\s*[—–]\s*/g, ", ").replace(/ ,/g, ",").replace(/!+/g, ".").trim();

// ── 2 + 3. Adam's own profile-optimization prompts, filled with the scrape ─────────────────────
function readPrompt(file: string): string {
  return fs.readFileSync(path.join(vaultPath(), PROMPTS, file), "utf8");
}

/** The five context slots of Adam's prompts, built from what the scrape found (there is no onboarding yet). */
function contextSlots(person: PersonDetail, p: Presence, audit: { buyer: string } | null, lang: "sv" | "en"): Record<string, string> {
  const ig = p.instagram;
  const brand = [
    describePerson(person),
    ig ? `Instagram @${ig.handle}: name field "${ig.name}", ${n(ig.followers)} followers${ig.verified ? ", verified" : ""}. Current bio: ${ig.bio ? `"${ig.bio}"` : "EMPTY"}.` : null,
    p.youtube ? `YouTube channel "${p.youtube.channel}" (${n(p.youtube.subscribers)} subscribers).` : null,
    p.site ? `Website: ${p.site.final} "${p.site.title}". ${p.site.description}` : null,
    `Links they have: ${[...(ig?.links ?? []), ...(p.hub?.links ?? [])].map((l) => `${l.title ? `${l.title}: ` : ""}${l.url}`).join(" · ") || "none"}`,
  ].filter(Boolean).join("\n");
  const offer = [
    p.site ? `HOME PAGE (${p.site.final})\n${p.site.text.slice(0, 4000)}` : "",
    p.cta ? `\nWHERE THE MAIN BUTTON GOES (${p.cta.final})\n${p.cta.text.slice(0, 1500)}` : "",
  ].join("") || "[No website found. Infer the offer from the content below.]";
  const kb = contentSample(p) || "[No content read.]";
  const voice = [
    `This bio is written FOR ${person.full_name}, in THEIR voice, by Adam as a gift. Their own words from captions and titles:`,
    ...(ig?.latest ?? []).filter((x) => x.caption).slice(0, 6).map((x) => `- "${x.caption.slice(0, 200)}"`),
    ...(p.youtube?.videos ?? []).slice(0, 5).map((v) => `- "${v.title}"`),
    "",
    "House rules for everything you write:",
    `- ${lang === "sv" ? "Swedish. \"du\" to the reader." : "English."} Simple words, 5th-grade reading level.`,
    "- The bio sells the FOLLOW and the next click, not the whole offer: who it is for, what they get, proof, what to do next.",
    "- Only claims the website or content supports (numbers like members or results only if they appear on the site).",
    "- No em dashes or en dashes. No hashtags. At most two emojis, only if their own captions use emojis. No hype words.",
  ].join("\n");
  const icp = audit?.buyer ? `Inferred from their site and content: ${audit.buyer}` : "[Not documented. Infer the buyer from the offer documentation.]";
  return {
    KNOWLEDGE_BASE: kb, BRAND_MAP: brand, OFFER_DOCUMENTATION: offer, OFFERS_DOCUMENTATION: offer,
    COMMUNICATION_GUIDELINES: voice, COMMUNICATION_GUIDELINE: voice, IDEAL_CUSTOMER_PROFILE: icp, ICP: icp,
  };
}

/** The raw prompt output, next to the scrape: what Adam's prompt actually said, for when a pick looks off. */
function saveRaw(person: PersonDetail, file: string, text: string) {
  try { const dir = path.join(process.cwd(), "_data", "dream100", "value", person.id); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, file), text); } catch { /* debugging aid only */ }
}

const fill = (tpl: string, slots: Record<string, string>) => tpl.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => slots[k] ?? `[No file found for ${k}]`);

export async function writeBio(person: PersonDetail, p: Presence, audit: { buyer: string } | null, lang: "sv" | "en"): Promise<NonNullable<ValuePlan["profile_copy"]>> {
  const ig = p.instagram;
  const links = [...(p.cta ? [p.cta.final] : []), ...(ig?.links.map((l) => l.url) ?? []), ...(p.hub?.links.map((l) => l.url) ?? []), ...(p.site ? [p.site.final] : []), person.website ?? ""].filter((u, i, a) => u && a.indexOf(u) === i);
  const prompt = `${fill(readPrompt("08 Instagram Profile.md"), contextSlots(person, p, audit, lang))}

---
OVERRIDES FOR THIS RUN (Adam's value page for a prospect):
- The audience speaks ${lang === "sv" ? "Swedish: write every statement and every variation in Swedish" : "English"}.
- Do the whole bio planning phase silently. Do NOT write out <bio_planning> or any analysis: your output starts directly with "# Instagram Bio Variations".
- Skip the closing sentence about story highlights and pinned posts.
- Never write what it costs: no price anywhere in the name, bio or link. If they offer a free trial or something free, say that instead. A result they got for someone is not a price and is fine. (Adam, 6 Nov 2026, on Rhys Pryce: "not good to say in a bio, how much it costs".)
- Say the range of problems they solve, the way their website and courses name them, so more of their buyers see their own problem. Never shrink the whole person down to the one problem in the clip. (Same day: "he's solving so much more than just having a dog who's pulling on the leash, you can literally see it on his website".)
- After the "# Instagram Bio Variations" output, end with this block and nothing after it:
<final>
{"name": "the Instagram name field, max 64 characters: their name | the words their buyer would search", "bio": "the strongest four-line variation, verbatim, lines separated by \\n, max 150 characters", "short": "the strongest two-line variation, lines separated by \\n", "link": "the one URL the bio should point to, picked from this list (prefer the page where the buyer applies or books): ${links.join(" , ") || "none"}"}
</final>`;
  const out = await runClaude({ prompt, noMcp: true, model: "opus", timeoutMs: 480_000 });
  saveRaw(person, "bio_raw.md", out);
  const fm = out.match(/<final>\s*([\s\S]*?)\s*<\/final>/);
  const d = (fm ? extractJson(fm[1]) : null) as { name?: string; bio?: string; short?: string; link?: string } | null;
  if (!d?.bio?.trim()) throw new Error("the bio prompt returned no final pick");
  const i = out.indexOf("# Instagram Bio Variations");
  const variations = (i >= 0 ? out.slice(i, fm ? out.indexOf("<final>") : undefined) : "").trim();
  const clean = (s?: string) => (s ?? "").replace(/\\n/g, "\n").replace(/[—–]/g, "|").trim();
  const link = links.includes((d.link ?? "").trim()) ? d.link!.trim() : (links[0] ?? "");
  return { name: clean(d.name).slice(0, 64), bio: clean(d.bio), short: clean(d.short) || null, link, variations: variations || null };
}

export async function writePinned(person: PersonDetail, p: Presence, audit: { buyer: string } | null, lang: "sv" | "en"): Promise<NonNullable<ValuePlan["pinned"]>> {
  const prompt = `${fill(readPrompt("12 Pinned Post.md"), contextSlots(person, p, audit, lang))}

---
OVERRIDES FOR THIS RUN: "you" in the brief above is ${person.full_name}; Adam writes these for them as a gift. Write both scripts in ${lang === "sv" ? "Swedish, the way they talk in their own captions and video titles" : "English"}, 30 to 45 seconds spoken, short lines for a teleprompter, only claims their site or content supports. The call to action points to their real next step (${p.cta?.final ?? p.site?.final ?? "the link in the bio"}). Plan silently: do NOT write out <script_planning> or any analysis. Output only the two tagged scripts.`;
  const out = await runClaude({ prompt, noMcp: true, model: "opus", timeoutMs: 360_000 });
  saveRaw(person, "pinned_raw.md", out);
  const what = out.match(/<what_i_do_script>\s*([\s\S]*?)\s*<\/what_i_do_script>/)?.[1]?.trim();
  if (!what) throw new Error("the pinned post prompt returned no 'What I do' script");
  return { title: lang === "sv" ? "Vad jag gör" : "What I do", script: what.replace(/[—–]/g, ",").replace(/ ,/g, ",") };
}
