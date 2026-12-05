// Dream 100 CONTACT FINDER, Apify edition (19 Nov 2026). Adam: reach every Dream 100 person on every platform, and put more effort into the
// channels that convert best: LinkedIn first (18 % yes per first message in English), then Instagram, then email, then Facebook.
//
// The 4 Nov finder drove his own Chrome. That is not allowed any more ([[feedback_never_open_orca]]): nothing here opens a browser, logs in
// anywhere, or loads a linkedin.com / instagram.com / facebook.com page. It only reads:
//   1. their own pages, free: website (home + contact/about/…), YouTube About's link list, link-in-bio pages on the card;
//   2. Google's result list through Apify (apify~google-search-scraper): site:linkedin.com/in "<name>", site:instagram.com "<name>",
//      site:facebook.com "<name>", "<name>" "@<their domain>" — one Apify run for a whole batch of people;
//   3. LinkedIn only, when Google gave nothing sure: Apify's cookie-less LinkedIn people search (harvestapi, ~$0.12 a person).
//
// Sure = a link on their own page, or the same full name AND something that is theirs (company, website, a handle we know, two words of their
// trade, trade + town). Sure goes on the card (only into an empty field, never over what is there) with a note on their timeline.
// Not sure (name only) = "Is this them?" in value_plan.channels.unsure, the way the old finder did it.
// A new LinkedIn → the li_connect lane invites them. A new Instagram / email / Facebook → /api/send gives that platform a first message
// ("First message · new platform", lib/cadence dueTouches keeps a step per channel), so the first message lands on every platform.
//
//   npx tsx scripts/dream100/find_contacts.mts --count                     # who is live and missing what, nothing looked up
//   npx tsx scripts/dream100/find_contacts.mts --name "Ross Ahl" --dry  # print what it finds, write nothing
//   npx tsx scripts/dream100/find_contacts.mts --n 80                      # the nightly run (launchd com.outreach.contactfinder)
//   flags: --market sv|en  --only linkedin,instagram,email,facebook  --again <days, 21>  --no-li-search  --force
//
// State (who was looked up when): ~/Library/Application Support/outreach/contact-find/state.json. A person comes back after --again days.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadEnv } from "../_env.mjs";

loadEnv();
const { db } = await import("../../lib/db");
const { getPerson, updatePerson, updateValuePlan, addNote } = await import("../../lib/people");
const { canAsk } = await import("../../lib/contact-gaps");
const { parseContact, normalizeFacebook } = await import("../../lib/contact-fields");
const { messageableFacebook, platformHandle } = await import("../../lib/cadence");
const { emailsIn, keepEmail, hostOf, rootDomain, pagesToRead } = await import("../../lib/email-find");
const { runSync, searchProfiles } = await import("../../lib/apify");

// ── input ─────────────────────────────────────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const has = (k: string) => argv.includes(`--${k}`);
const DRY = has("dry"), COUNT = has("count"), FORCE = has("force"), LI_SEARCH = !has("no-li-search");
const N = Math.max(1, Math.min(500, Number.parseInt(arg("n") ?? "80", 10) || 80));
const AGAIN_DAYS = Math.max(1, Math.min(365, Number.parseInt(arg("again") ?? "21", 10) || 21));
const MARKET = arg("market");
if (MARKET && !["sv", "en"].includes(MARKET)) { console.error("--market is sv or en"); process.exit(2); }
const NAME = (arg("name") ?? "").trim().slice(0, 80);
type Chan = "linkedin" | "instagram" | "email" | "facebook";
const ORDER: Chan[] = ["linkedin", "instagram", "email", "facebook"];   // his priority: what converts best first
const ONLY = (arg("only") ?? ORDER.join(",")).split(",").map((s) => s.trim()).filter((s): s is Chan => (ORDER as string[]).includes(s));
const BATCH = 15;

const APP = path.join(os.homedir(), "Library", "Application Support", "outreach", "contact-find");
const STATE = path.join(APP, "state.json");
fs.mkdirSync(APP, { recursive: true });
type Seen = Record<string, { at: string; result: Partial<Record<Chan, "sure" | "unsure" | "none">> }>;
let seen: Seen = {};
try { seen = JSON.parse(fs.readFileSync(STATE, "utf8")) as Seen; } catch { seen = {}; }

// ── text helpers ──────────────────────────────────────────────────────────────────────────────────────────────
const plain = (s: string) => (s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/ø/g, "o").replace(/æ/g, "ae").replace(/ß/g, "ss");
const compact = (s: string) => plain(s).replace(/[^a-z0-9]/g, "");
const words = (s: string) => plain(s).split(/[^a-z0-9]+/).filter(Boolean);
const STOP = new Set(("ab ltd llc inc the and of co group coaching coach coaches consulting consultant academy institute company media global international solutions services " +
  "sverige sweden official team hq by with for och för i på en ett med till som är de det den du vi jag din ditt mitt min vår your you our who how what that this from " +
  "business helping helps help people their about owner founder ceo cofounder co-founder entrepreneur entrepreneurs online program programs course courses clients client mentor mentoring speaker author " +
  "expert leader life success growth best world more than over into make makes making build builds building get gets work works new top real high free www com http https se net org " +
  "personal professional certified international podcast host youtube instagram linkedin facebook tiktok channel videos video content creator " +
  "university school college system systems training network club center centre partners associates agency studio labs ventures capital holdings enterprises " +
  "foundation project method mastery collective community lab llp corp limited official").split(" "));
/** Unusual enough to tell two people with the same name apart: not a stopword, not their own name, 4+ letters. */
const distinctive = (s: string, name: string[]) => [...new Set(words(s))].filter((w) => w.length >= 4 && !STOP.has(w) && !name.includes(w) && !/^\d+$/.test(w));

type Person = {
  id: string; full_name: string; company: string | null; headline: string | null; market: string | null; location: string | null; country: string | null;
  website: string | null; youtube_url: string | null; instagram_handle: string | null; linkedin_url: string | null; facebook_url: string | null;
  x_handle: string | null; tiktok_handle: string | null; email: string | null; emails: string[] | null; links: { label?: string; url: string }[] | null;
  value_plan: any;
};
type Evidence = { strong: { word: string; why: string }[]; weak: { word: string; why: string }[]; name: string[]; handles: string[]; domains: string[] };

function evidenceOf(p: Person): Evidence {
  const name = words(p.full_name.replace(/\(.*?\)/g, " "));
  const strong: Evidence["strong"] = [], weak: Evidence["weak"] = [];
  // a word that is only their name ("mikecampbell" for mikecampbell.com.au) tells two Tom Sandberg apart no better than the name does
  // (19 Nov 2026 dry run: a TV reporter's Facebook counted as his through that). It has to carry 3+ letters of something else.
  const beyondName = (w: string) => name.reduce((x, n) => (n.length >= 2 ? x.split(n).join("") : x), w).length >= 3;
  const sites = [p.website, ...(p.links ?? []).map((l) => l.url), p.email ? `https://${p.email.split("@")[1]}` : null].map((u) => hostOf(u)).filter((h) => h && !PLATFORM_HOST.test(h)) as string[];
  const domains = [...new Set(sites.map(rootDomain))].filter((d) => !FREE_MAIL.test(d));
  const handles = [p.instagram_handle, p.x_handle, p.tiktok_handle, p.youtube_url?.match(/youtube\.com\/@([\w.-]+)/i)?.[1]].filter((h): h is string => !!h && h.length >= 4).map((h) => compact(h));
  const brandish = [...domains.map((d) => compact(d.split(".")[0])), ...handles].join(" ");
  const co = (p.company ?? "").replace(/\(.*?\)/g, " ");
  if (compact(co).length >= 5 && beyondName(compact(co))) strong.push({ word: compact(co), why: `company ${p.company}` });
  // one word of the company is proof when it is their brand (it is in their domain or a handle: "govclose"); a dictionary word ("trading") is only a hint
  for (const w of distinctive(co, name)) if (w.length >= 5) (brandish.includes(w) ? strong : weak).push({ word: w, why: `company ${p.company}` });
  for (const d of domains) { const label = compact(d.split(".")[0]); if (label.length >= 5 && beyondName(label)) strong.push({ word: label, why: `their site ${d}` }); }
  for (const h of handles) if (h.length >= 5 && beyondName(h)) strong.push({ word: h, why: `their handle ${h}` });
  for (const w of distinctive(`${p.headline ?? ""} ${p.value_plan?.channels?.sells ?? ""}`, name).slice(0, 12)) weak.push({ word: w, why: `their trade (${w})` });
  for (const w of words(`${p.location ?? ""}`).filter((w) => w.length >= 4 && !STOP.has(w))) weak.push({ word: w, why: `their town (${w})` });
  return { strong, weak, name, handles, domains };
}

/** Is the result's leading name theirs? "Ross Ahl - Founder…", "Ross Ahl (@handle-980fc)", "Tage Vik | Facebook". All of first + last. */
function nameMatches(title: string, name: string[]): boolean {
  if (name.length < 2) return false;
  const lead = words(title.split(/\s[-–—|•·:]\s|\(|\|/)[0] ?? "");
  return lead.includes(name[0]) && lead.includes(name[name.length - 1]) && lead.length <= name.length + 2;
}

function judge(text: string, ev: Evidence, extra: string[] = []): { sure: boolean; why: string } {
  const t = ` ${words(text).join(" ")} `, c = compact(text);
  const strong = ev.strong.filter((s) => c.includes(s.word) || extra.some((x) => x === s.word));
  const weak = ev.weak.filter((w) => t.includes(` ${w.word} `));
  if (strong.length) return { sure: true, why: `same name + ${strong[0].why}` };
  if (weak.length >= 2) return { sure: true, why: `same name + ${weak.slice(0, 2).map((w) => w.why).join(" + ")}` };
  return { sure: false, why: weak.length ? `same name, only ${weak[0].why} matches` : "same name, nothing else matches" };
}

// ── URL checks: only a link Adam can message is ever written ──────────────────────────────────────────────────
const PLATFORM_HOST = /(^|\.)(instagram|facebook|fb|youtube|youtu|linkedin|tiktok|twitter|x|threads|linktr|beacons|stan|skool|whop|calendly|cal|kajabi|podia|teachable|thinkific|spotify|apple|patreon|substack|google|wixsite|squarespace)\.[a-z.]+$/i;
const FREE_MAIL = /^(gmail|googlemail|hotmail|outlook|live|icloud|me|yahoo|proton|protonmail|aol|msn|telia|spray|bredband|comhem)\./i;
const IG_RESERVED = /^(p|reel|reels|explore|accounts|stories|tv|sharer|direct|about|legal|developer|web|popular|tags|locations)$/i;

function linkedinOf(url: string): string | null {
  const m = url.match(/^https?:\/\/(?:[a-z]{2,3}\.|www\.)?linkedin\.com\/in\/([A-Za-z0-9\-_%]{3,100})\/?(?:[?#].*)?$/i);
  if (!m) return null;
  let slug = m[1];
  try { slug = decodeURIComponent(slug); } catch { /* already plain */ }
  // stored percent-encoded ("handle-7acf4-cfp%C2%AE-2b99b632"), so the link opens the same from the card, a sheet or the sender
  return `https://www.linkedin.com/in/${encodeURIComponent(slug.toLowerCase())}`;
}
function instagramOf(url: string): string | null {
  const m = url.match(/^https?:\/\/(?:www\.|m\.)?instagram\.com\/([A-Za-z0-9._]{2,30})\/?(?:[?#].*)?$/i);
  if (!m || IG_RESERVED.test(m[1]) || platformHandle(m[1])) return null;
  return m[1].toLowerCase();
}
function facebookOf(url: string): string | null {
  const u = url.replace(/^https?:\/\/(?:m\.|web\.|business\.|[a-z]{2}-[a-z]{2}\.)?facebook\.com/i, "https://www.facebook.com");
  if (!/^https:\/\/www\.facebook\.com\//i.test(u) || !messageableFacebook(u)) return null;
  const pth = u.replace(/^https:\/\/www\.facebook\.com\//i, "").replace(/[?#].*$/, "").replace(/\/+$/, "");
  if (/^profile\.php$/i.test(pth)) return /[?&]id=\d+/.test(u) ? normalizeFacebook(u) : null;
  if (/^people\/[^/]+\/\d+$/i.test(pth)) return `https://www.facebook.com/${pth}`;
  // one segment = a profile or a page; anything deeper (/about, /posts/123, /videos) is a page on it, keep its root
  const first = pth.split("/")[0];
  if (!/^[A-Za-z0-9.\-]{3,80}$/.test(first) || /^(sharer|sharer\.php|plugins|tr|dialog|pages|policies|privacy|help|business|ads|login|watch|gaming|fundraisers|legal|l\.php|permalink\.php|story\.php|photo\.php|media|notes|public|events|groups)$/i.test(first)) return null;
  if (platformHandle(first)) return null;
  return `https://www.facebook.com/${first}`;
}

// ── 1. their own pages, free ──────────────────────────────────────────────────────────────────────────────────
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";
const LINK_IN_BIO = /(^|\.)(linktr\.ee|linktree\.com|stan\.store|beacons\.ai|bio\.link|lnk\.bio|campsite\.bio|taplink\.cc|hoo\.be|komi\.io|snipfeed\.co|linkin\.bio|msha\.ke|tap\.bio|bio\.site|solo\.to|allmylinks\.com|about\.me|carrd\.co|linkpop\.com)$/i;
async function read(url: string, ms = 10_000): Promise<string> {
  try {
    const r = await fetch(url, { headers: { "user-agent": UA, accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(ms) });
    return r.ok ? (await r.text()).slice(0, 1_500_000) : "";
  } catch { return ""; }
}
/** Every outbound link in a page, YouTube's /redirect?q= wrapping undone. */
function linksIn(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/q=(https?%3A%2F%2F[^&"\\]+)/g)) { try { out.add(decodeURIComponent(m[1])); } catch { /* bad escape */ } }
  for (const m of html.matchAll(/https?:\/\/[^\s"'<>\\)]+/g)) out.add(m[0].replace(/&amp;/g, "&").replace(/[.,;]+$/, ""));
  return [...out];
}

type Hit = { ch: Chan; value: string; sure: boolean; source: string; why: string };

async function ownPages(p: Person, ev: Evidence, want: Chan[]): Promise<{ hits: Hit[]; tried: string[] }> {
  const pages: { url: string; html: string; kind: string }[] = [];
  const tried: string[] = [];
  const site = p.website && !PLATFORM_HOST.test(hostOf(p.website)) ? (/^https?:/i.test(p.website) ? p.website : `https://${p.website}`) : null;
  if (site) {
    const home = await read(site);
    if (home) {
      pages.push({ url: site, html: home, kind: "their website" });
      const more = await Promise.all(pagesToRead(home, site, 6).map(async (u) => ({ url: u, html: await read(u, 8_000), kind: "their website" })));
      pages.push(...more.filter((x) => x.html));
      tried.push(`their site (${1 + more.filter((x) => x.html).length} pages)`);
    }
  }
  if (p.youtube_url && /youtube\.com\/(@|channel\/|c\/|user\/)/i.test(p.youtube_url)) {
    const base = p.youtube_url.replace(/\/(featured|videos|about|shorts|streams)\/?$/, "").replace(/[?#].*$/, "").replace(/\/$/, "");
    const html = await read(`${base}/about`, 12_000);
    // only the channel's own link list (redirect?q=) counts on YouTube: the rest of that page is player plumbing
    if (html) { pages.push({ url: `${base}/about`, html: [...html.matchAll(/q=(https?%3A%2F%2F[^&"\\]+)/g)].map((m) => { try { return decodeURIComponent(m[1]); } catch { return ""; } }).join("\n"), kind: "their YouTube About" }); tried.push("YouTube About"); }
  }
  for (const l of (p.links ?? []).slice(0, 8)) {
    if (!LINK_IN_BIO.test(hostOf(l.url))) continue;
    const html = await read(l.url);
    if (html) { pages.push({ url: l.url, html, kind: "their link-in-bio page" }); tried.push("link in bio"); }
  }

  const hits: Hit[] = [];
  const own = { primary: new Set(ev.domains), linked: new Set(ev.domains), names: ev.name };
  const nameIn = (s: string) => ev.name.some((n) => n.length >= 3 && compact(s).includes(n)) || ev.strong.some((x) => compact(s).includes(x.word) || x.word.includes(compact(s)));
  const per: Record<Chan, Map<string, string>> = { linkedin: new Map(), instagram: new Map(), facebook: new Map(), email: new Map() };
  for (const pg of pages) {
    for (const u of linksIn(pg.html)) {
      const li = linkedinOf(u); if (li) per.linkedin.set(li, pg.kind);
      const ig = instagramOf(u); if (ig) per.instagram.set(ig, pg.kind);
      const fb = facebookOf(u); if (fb) per.facebook.set(fb, pg.kind);
    }
    for (const e of emailsIn(pg.html)) if (keepEmail(e, own)) per.email.set(e, pg.kind);
  }
  for (const ch of want) {
    const found = [...per[ch]];
    if (!found.length) continue;
    if (ch === "email") { for (const [e, src] of found.slice(0, 3)) hits.push({ ch, value: e, sure: true, source: src, why: `written on ${src}` }); continue; }
    // a site can link to a designer's LinkedIn or a partner's Instagram: one link, or the one that carries their name / brand, is theirs
    const named = found.filter(([v]) => nameIn(v.replace(/^https:\/\/www\.(linkedin|facebook)\.com\/(in\/)?/i, "")));
    const pick = named.length === 1 ? named[0] : found.length === 1 ? found[0] : null;
    if (pick && (ch !== "linkedin" || named.length === 1)) hits.push({ ch, value: pick[0], sure: true, source: pick[1], why: `linked from ${pick[1]}` });
    else for (const [v, src] of (named.length ? named : found).slice(0, 2)) hits.push({ ch, value: v, sure: false, source: src, why: `linked from ${src}, but so are other accounts` });
  }
  return { hits, tried };
}

// ── 2. Google's result list, through Apify ────────────────────────────────────────────────────────────────────
type Q = { id: string; ch: Chan; term: string };
function queriesFor(p: Person, ev: Evidence, want: Chan[]): Q[] {
  const name = `"${p.full_name.replace(/\(.*?\)/g, "").replace(/"/g, "").trim()}"`;
  const qs: Q[] = [];
  for (const ch of want) {
    if (ch === "linkedin") qs.push({ id: p.id, ch, term: `site:linkedin.com/in ${name}` });
    if (ch === "instagram") qs.push({ id: p.id, ch, term: `site:instagram.com ${name}` });
    if (ch === "facebook") qs.push({ id: p.id, ch, term: `site:facebook.com ${name}` });
    if (ch === "email") qs.push({ id: p.id, ch, term: ev.domains[0] ? `${name} "@${ev.domains[0]}"` : `${name} ${p.company ? `"${p.company.replace(/"/g, "")}" ` : ""}email` });
  }
  return qs;
}
type Organic = { url?: string; title?: string; description?: string };
async function google(qs: Q[], market: string): Promise<Map<string, Organic[]>> {
  const out = new Map<string, Organic[]>();
  if (!qs.length) return out;
  const items = await runSync<{ searchQuery?: { term?: string }; organicResults?: Organic[] }>("apify~google-search-scraper", {
    queries: [...new Set(qs.map((q) => q.term))].join("\n"), resultsPerPage: 10, maxPagesPerQuery: 1,
    ...(market === "sv" ? { countryCode: "se" } : {}),
  });
  for (const it of items) if (it.searchQuery?.term) out.set(it.searchQuery.term, it.organicResults ?? []);
  return out;
}
function fromGoogle(p: Person, ev: Evidence, q: Q, results: Organic[]): Hit[] {
  const hits: Hit[] = [];
  for (const r of results) {
    const url = r.url ?? "", title = r.title ?? "", text = `${title} ${r.description ?? ""}`;
    if (q.ch === "email") {
      const own = { primary: new Set(ev.domains), linked: new Set(ev.domains), names: ev.name };
      for (const e of emailsIn(text)) {
        if (!keepEmail(e, own)) continue;
        const atTheirs = ev.domains.includes(rootDomain(e.split("@")[1] ?? ""));
        hits.push({ ch: "email", value: e, sure: atTheirs, source: `Google: ${hostOf(url)}`, why: atTheirs ? "an address at their own domain" : "carries their name, but on a free mail service" });
      }
      continue;
    }
    const value = q.ch === "linkedin" ? linkedinOf(url) : q.ch === "instagram" ? instagramOf(url) : facebookOf(url);
    if (!value || !nameMatches(title, ev.name)) continue;
    const handle = q.ch === "instagram" ? compact(value) : compact(value.replace(/^https:\/\/www\.(linkedin|facebook)\.com\/(in\/)?/i, ""));
    const j = judge(text, ev, [handle]);
    hits.push({ ch: q.ch, value, sure: j.sure, source: `Google: ${title.slice(0, 70)}`, why: j.why });
  }
  return hits;
}

// ── 3. LinkedIn people search through Apify, only when Google left LinkedIn open ───────────────────────────────
async function linkedinSearch(p: Person, ev: Evidence): Promise<Hit[]> {
  const rows = await searchProfiles({ query: p.full_name.replace(/\(.*?\)/g, "").trim(), maxItems: 5 });
  const hits: Hit[] = [];
  for (const r of rows) {
    const nm = String(r.name ?? `${r.firstName ?? ""} ${r.lastName ?? ""}`);
    const slug = String(r.publicIdentifier ?? "");
    const value = slug ? linkedinOf(`https://www.linkedin.com/in/${slug}`) : linkedinOf(String(r.linkedinUrl ?? r.url ?? ""));
    if (!value || !nameMatches(nm, ev.name)) continue;
    const pos = (r.currentPosition ?? []).map((c) => `${c.companyName ?? ""} ${c.position ?? ""}`).join(" ");
    const loc = (r as { location?: { linkedinText?: string } }).location?.linkedinText ?? "";
    const j = judge(`${r.headline ?? ""} ${pos} ${loc} ${r.about ?? ""}`, ev, [compact(slug)]);
    hits.push({ ch: "linkedin", value, sure: j.sure, source: `LinkedIn search: ${String(r.headline ?? "").slice(0, 70)}`, why: j.why });
  }
  return hits;
}

/** Two different accounts both "sure" = neither is: they go to him as a question. */
function settle(hits: Hit[], ch: Chan): { sure: Hit | null; unsure: Hit[] } {
  const mine = hits.filter((h) => h.ch === ch);
  const sure = [...new Map(mine.filter((h) => h.sure).map((h) => [h.value, h])).values()];
  if (ch === "email") return { sure: sure[0] ?? null, unsure: sure.length ? [] : mine.filter((h) => !h.sure).slice(0, 2) };
  if (sure.length === 1) return { sure: sure[0], unsure: [] };
  if (sure.length) return { sure: null, unsure: sure.slice(0, 2).map((h) => ({ ...h, sure: false, why: `${h.why}, but another account matches too` })) };
  // name only: worth his yes-or-no when it is the ONE account under that name; three Erik Hale on LinkedIn is a list to hunt through, not a question
  const one = [...new Map(mine.map((h) => [h.value, h])).values()];
  return { sure: null, unsure: one.length === 1 ? one : [] };
}

// ── who ───────────────────────────────────────────────────────────────────────────────────────────────────────
const rows: Person[] = [];
for (let from = 0; ; from += 1000) {
  const { data, error } = await db.from("contacts")
    .select("id,full_name,company,headline,market,location,country,website,youtube_url,instagram_handle,linkedin_url,facebook_url,x_handle,tiktok_handle,email,emails,links,value_plan")
    .eq("dream100", true).not("value_plan", "is", null).range(from, from + 999);
  if (error) { console.error(error.message); process.exit(1); }
  rows.push(...((data ?? []) as Person[]));
  if (!data || data.length < 1000) break;
}
const live = (r: Person) => !["no", "skipped"].includes(String(r.value_plan?.status ?? "")) && !!r.full_name;
function missingOf(r: Person): Chan[] {
  const closed: string[] = r.value_plan?.closed_channels ?? [];
  const lack: Record<Chan, boolean> = { linkedin: !r.linkedin_url, instagram: !r.instagram_handle, email: !r.email && !(r.emails ?? []).length, facebook: !messageableFacebook(r.facebook_url) };
  return ORDER.filter((c) => lack[c] && !closed.includes(c) && ONLY.includes(c));
}
const mkt = (r: Person) => (r.market ?? "sv") === "en" ? "en" : "sv";

if (COUNT) {
  for (const m of ["sv", "en"]) {
    const ls = rows.filter((r) => live(r) && mkt(r) === m);
    console.log(`${m}: ${ls.length} live · missing ${ORDER.map((c) => `${c} ${ls.filter((r) => missingOf(r).includes(c)).length}`).join(", ")}`);
  }
  process.exit(0);
}

const fresh = Date.now() - AGAIN_DAYS * 864e5;
const people = rows.filter((r) => {
  if (NAME) return plain(r.full_name).includes(plain(NAME));
  if (!live(r) || (MARKET && mkt(r) !== MARKET) || !missingOf(r).length) return false;
  const s = seen[r.id];
  return FORCE || !s || Date.parse(s.at) < fresh;
})
  // LinkedIn first (his priority), then whoever misses the most, newest cards first within that
  .sort((a, b) => Number(missingOf(b).includes("linkedin")) - Number(missingOf(a).includes("linkedin")) || missingOf(b).length - missingOf(a).length)
  .slice(0, N);

console.log(`${people.length} people to look up${DRY ? " (dry)" : ""} · channels ${ONLY.join(", ")} · LinkedIn search ${LI_SEARCH ? "on" : "off"}`);

// ── save ──────────────────────────────────────────────────────────────────────────────────────────────────────
const FIELD: Record<Exclude<Chan, "email">, "linkedin_url" | "instagram_handle" | "facebook_url"> = { linkedin: "linkedin_url", instagram: "instagram_handle", facebook: "facebook_url" };
async function save(id: string, decided: Record<Chan, { sure: Hit | null; unsure: Hit[] }>, tried: string[]): Promise<{ saved: Hit[]; asked: Hit[] }> {
  const p = (await getPerson(id)) as unknown as Person;
  if (!p) return { saved: [], asked: [] };
  const patch: Record<string, unknown> = {};
  const saved: Hit[] = [];
  for (const ch of ORDER) {
    const s = decided[ch]?.sure;
    if (!s) continue;
    if (ch === "email") {
      if (p.email || (p.emails ?? []).length) continue;           // filled since the run started: never over what is there
      Object.assign(patch, parseContact(s.value, { ...p, ...patch } as never));
      saved.push(s);
    } else if (!p[FIELD[ch]]) {
      patch[FIELD[ch]] = s.value;
      saved.push(s);
    }
  }
  const v = p.value_plan ?? {};
  const ch0 = v.channels ?? { at: new Date().toISOString(), added: [] };
  const unsure: { channel: string; value: string; why?: string }[] = [...(ch0.unsure ?? [])];
  const asked: Hit[] = [];
  for (const ch of ORDER) for (const u of decided[ch]?.unsure ?? []) {
    if (saved.some((s) => s.ch === ch) || unsure.some((x) => x.value === u.value)) continue;
    const item = { channel: ch, value: u.value, why: `${u.why} (${u.source})`.slice(0, 160) };
    if (canAsk(item)) { unsure.push(item); asked.push(u); }
  }
  // a channel that is on the card now needs no "is this them?" any more
  const filled = { ...p, ...patch } as Person;
  const there: Record<string, unknown> = { linkedin: filled.linkedin_url, instagram: filled.instagram_handle, facebook: filled.facebook_url };
  for (let i = unsure.length - 1; i >= 0; i--) if (there[unsure[i].channel] || (unsure[i].channel === "email" && [filled.email, ...(filled.emails ?? [])].includes(unsure[i].value))) unsure.splice(i, 1);
  if (Object.keys(patch).length) await updatePerson(id, patch as never);
  const at = new Date().toISOString();
  const asks = unsure.filter(canAsk).length > 0;
  await updateValuePlan(id, { contact_find_at: at, ...(asks || v.contact_done_at ? {} : { contact_done_at: at }), channels: { ...ch0, unsure, tried: [...new Set([...(ch0.tried ?? []), ...tried])].slice(-8) } } as never);
  if (saved.length) await addNote(id, `Contact finder (Apify, nothing opened in Adam's browser):\n${saved.map((s) => `${s.ch}: ${s.value} (${s.why}; ${s.source})`).join("\n")}`);
  return { saved, asked };
}

// ── run ───────────────────────────────────────────────────────────────────────────────────────────────────────
const tally: Record<string, Record<Chan, number>> = { sv: { linkedin: 0, instagram: 0, email: 0, facebook: 0 }, en: { linkedin: 0, instagram: 0, email: 0, facebook: 0 } };
let unsureN = 0, liSearches = 0;
const LI_SEARCH_MAX = Math.max(0, Number.parseInt(arg("li-search-max") ?? "60", 10) || 0);
for (let b = 0; b < people.length; b += BATCH) {
  const batch = people.slice(b, b + BATCH);
  const state = new Map<string, { ev: Evidence; hits: Hit[]; tried: string[]; want: Chan[] }>();
  // 1. their own pages, four people at a time
  for (let i = 0; i < batch.length; i += 4) {
    await Promise.all(batch.slice(i, i + 4).map(async (p) => {
      const want = NAME ? ONLY.filter((c) => missingOf(p).includes(c) || has("all")) : missingOf(p);
      const ev = evidenceOf(p);
      const own = await ownPages(p, ev, want).catch(() => ({ hits: [] as Hit[], tried: [] as string[] }));
      state.set(p.id, { ev, hits: own.hits, tried: own.tried, want });
    }));
  }
  // 2. Google for what their pages did not settle, one Apify run per market
  for (const m of ["sv", "en"]) {
    const qs = batch.filter((p) => mkt(p) === m).flatMap((p) => {
      const s = state.get(p.id)!;
      return queriesFor(p, s.ev, s.want.filter((c) => !s.hits.some((h) => h.ch === c && h.sure)));
    });
    if (!qs.length) continue;
    let res = new Map<string, Organic[]>();
    try { res = await google(qs, m); } catch (e) { console.log(`  Google batch failed: ${e instanceof Error ? e.message : e}`); }
    for (const q of qs) {
      const s = state.get(q.id)!, p = batch.find((x) => x.id === q.id)!;
      const r = res.get(q.term);
      if (!r) continue;
      s.hits.push(...fromGoogle(p, s.ev, q, r));
      if (!s.tried.includes("Google (Apify)")) s.tried.push("Google (Apify)");
    }
  }
  // 3. LinkedIn search for LinkedIn still open
  for (const p of batch) {
    const s = state.get(p.id)!;
    if (!LI_SEARCH || !s.want.includes("linkedin") || s.hits.some((h) => h.ch === "linkedin" && h.sure) || liSearches >= LI_SEARCH_MAX) continue;
    liSearches++;
    try { s.hits.push(...(await linkedinSearch(p, s.ev))); s.tried.push("LinkedIn search (Apify)"); } catch (e) { console.log(`  LinkedIn search failed for ${p.full_name}: ${e instanceof Error ? e.message : e}`); }
  }
  // decide + write
  for (const p of batch) {
    const s = state.get(p.id)!;
    const decided = Object.fromEntries(s.want.map((c) => [c, settle(s.hits, c)])) as Record<Chan, { sure: Hit | null; unsure: Hit[] }>;
    const line = s.want.map((c) => `${c} ${decided[c].sure ? `✓ ${decided[c].sure!.value}` : decided[c].unsure.length ? `? ${decided[c].unsure.map((u) => u.value).join(" / ")}` : "–"}`).join(" · ");
    console.log(`${p.full_name} (${mkt(p)}): ${line}`);
    for (const c of s.want) { const d = decided[c]; if (d.sure) console.log(`    ${c}: ${d.sure.why} [${d.sure.source}]`); }
    if (DRY) { for (const c of s.want) { if (decided[c].sure) tally[mkt(p)][c]++; unsureN += decided[c].unsure.length; } continue; }
    try {
      const { saved, asked } = await save(p.id, decided, s.tried);
      for (const h of saved) tally[mkt(p)][h.ch]++;
      unsureN += asked.length;
      seen[p.id] = { at: new Date().toISOString(), result: Object.fromEntries(s.want.map((c) => [c, decided[c].sure ? "sure" : decided[c].unsure.length ? "unsure" : "none"])) };
      fs.writeFileSync(STATE, JSON.stringify(seen, null, 1));
    } catch (e) { console.log(`  not saved: ${e instanceof Error ? e.message : e}`); }
  }
}
console.log(`\nDONE ${new Date().toISOString()}: found (sure, ${DRY ? "dry, not written" : "on cards"}) · Swedish: ${ORDER.map((c) => `${c} ${tally.sv[c]}`).join(", ")} · English: ${ORDER.map((c) => `${c} ${tally.en[c]}`).join(", ")} · "Is this them?" ${unsureN} · LinkedIn searches ${liSearches}`);
process.exit(0);
