// Dream 100 SOURCER — finds new Swedish male coaches for Adam to say yes/no to in the morning.
//
//   npx tsx scripts/dream100/source.mts                 # default: --n 15, inserts into the hub
//   npx tsx scripts/dream100/source.mts --n 3 --dry     # research + validate, print, write nothing
//   npx tsx scripts/dream100/source.mts --from x.json   # skip Claude; validate + insert a hand-made batch
//   npx tsx scripts/dream100/source.mts --market en     # the English market: English-speaking male coaches, on the way up
//   npx tsx scripts/dream100/source.mts --market en --people "name or link; name or link"   # people Adam came across himself: same checks, nobody else looked at
//   npx tsx scripts/dream100/source.mts --harvest 15    # Swedish: check 15 people the harvester found in filmed podcasts and talks (harvest.mts, 11 Nov 2026)
//   npx tsx scripts/dream100/source.mts --probe         # launchd smoke test: DB + claude CLI reachable
//   flags: --model opus|sonnet (default opus), --batch 5 (candidates asked per claude call),
//          --lane 0-6 (start lane; default = weekday)
//
// How it works
//   1. Loads every contact (paged) + scripts/dream100/rejects.json for dedupe.
//   2. Asks `claude -p` (subscription, WebSearch + WebFetch only, no MCP) for candidates in batches,
//      one source LANE per batch. The weekday picks the first lane, later batches rotate onwards,
//      so a week covers podcasts, YouTube, trading/property, Skool/IG, fitness/men, ecom/peers.
//   3. Validates every candidate in code: required evidence per check, male (who they sell to is free),
//      not an agency/recruiter/accountant, ≤ 500K followers (Swedish), and the footage URL must resolve on
//      YouTube oEmbed (kills hallucinated links). Then dedupes against the hub by name, IG handle,
//      website domain and YouTube URL.
//   4. Inserts each survivor straight onto the Dream 100 (relationship lead, tag "sourced", pointers
//      face/buyer/money = yes, scanned_by "sourcer", a note: where found, footage, evidence, leak hint)
//      and queues Prepare value, so the Mac makes the clip, finds the channels and writes the email
//      without anyone touching it. Adam reviews the PERSON by watching the clip in Ready to send
//      (29 Oct 2026: "only have that as a review step with the video"). --hold keeps the old way:
//      tag "candidate", dream100 false, a yes/no on the Dream 100 list first.
//   5. Appends every rejected name (Claude's and the validator's) to rejects.json so nobody is
//      researched twice, and prints a summary.
//
// Runs nightly from ~/Library/LaunchAgents/com.outreach.sourcer.plist (01:00 Bali, Mon–Sat).

const { loadEnv } = await import("../_env.mjs");
loadEnv();
import { readFileSync, writeFileSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
const { db } = await import("../../lib/db");
const { createPerson, addNote, getPerson, updatePerson } = await import("../../lib/people");
const { queueValue } = await import("../../lib/value-actions");
const { isQuiet, QUIET_MONTHS } = await import("../../lib/contact-gaps");
const { runClaude, extractJson, JSON_CONTRACT } = await import("../../lib/claude");
// A finder call takes 13-23 min; two hung calls on 3 Dec 20:00 Bali each burned the old 60-min limit and the run found nobody.
const CALL_TIMEOUT_MS = 35 * 60_000;
const { CLAUDE_BIN } = await import("../../lib/runtime");

// ── args ─────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string) => { const i = argv.indexOf(`--${n}`); return i !== -1 ? argv[i + 1] : undefined; };
const HARVEST = opt("harvest") != null ? Math.max(1, Number(opt("harvest"))) : null;   // video first (Adam, 11 Nov 2026: "be creative … find more podcasts")
// --seed "bureau page" checks only harvested names whose seed starts so: one test source read on its own (test board, 26 Nov 2026)
const SEED = opt("seed");
const N = Math.max(1, Number(opt("n") ?? HARVEST ?? 15));
// --calibrate (28 Nov 2026, test T18): run known positives (people who said yes or booked) through the finder to see if the gate itself rejects
// them. Implies --dry; hub rows and earlier rejects are not a reason to skip.
const CALIBRATE = flag("calibrate");
const DRY = flag("dry") || CALIBRATE;
const FROM = opt("from");
const MODEL = opt("model") ?? "opus";   // opus: ~25 min/call but checks ~50 people; sonnet gave up after ~8 searches (29 Oct 2026)
const BATCH = Math.max(1, Number(opt("batch") ?? 5));
const HOLD = flag("hold");   // candidates wait for a yes on the Dream 100 list instead of going straight to Create value
const LANE = opt("lane") != null ? Number(opt("lane")) : null;
// --lanes: print how many lanes there are and stop (the non-stop runner reads it)
if (process.argv.includes("--lanes")) { console.log(`LANES ${(await import("node:fs")).readFileSync(new URL(import.meta.url), "utf8").split("const LANES = [").at(-1)!.split("\n];")[0].split("\n").filter((l) => /^\s*"/.test(l)).length}`); process.exit(0); }   // force a start lane (0-6) instead of the weekday
const PEOPLE = opt("people")?.split(";").map((x) => x.trim()).filter(Boolean);   // Adam, 4 Nov 2026: "I found them on LinkedIn while connecting to others so qualify them first"
const EN = opt("market") === "en";   // the English market has its own prompt, lanes, floors, ceiling and reject list (2 Nov 2026)
// the English solo test (Adam, 18 Nov 2026: "test small solo coaches … one man, his own name, answers his own messages", 30 of them, compared
// with the Swedes' 33 % yes and the big English names' 3 %): 5K–50K followers, nobody between him and his inbox, tagged en-solo, and the
// only English first messages the sender lets through while no-first-en stands
const SOLO = EN && flag("solo");
// --promote (27 Nov 2026, test T14): the names are people already in the hub but not on the Dream 100 (Adam's own LinkedIn network and old lead
// lists: 3,900 Swedes there, never checked by this finder). A hub row with that name is not a reason to skip; a pass lifts that row onto the Dream 100.
const PROMOTE = !!PEOPLE && flag("promote");
const SOLO_MIN_USD = 100_000; // the Swedish floor (1 MSEK) in dollars: these are meant to look like the Swedes who said yes
const REJECTS = join(import.meta.dirname, EN ? "rejects.en.json" : "rejects.json");
const log = (...a: unknown[]) => console.log(`[${new Date().toISOString().slice(0, 19)}]`, ...a);

// ── types ────────────────────────────────────────────────────────────────────
interface Candidate {
  full_name: string; first_name?: string | null; company?: string | null; website?: string | null;
  instagram_handle?: string | null; instagram_followers?: string | number | null; max_followers?: number | null;
  youtube_url?: string | null; footage_url: string; linkedin_url?: string | null;
  niche?: string | null; where_found?: string | null; gender?: string | null; audience?: string | null;
  face: string; buyer: string; money: string; offer?: string; revenue_sek?: number | null; money_signals?: string[]; evidence_links?: string[]; leak_hint?: string | null; last_post?: string | null;
  revenue_usd?: number | null; growth_gap?: string | null; content_team?: string | null; country?: string | null; online_product?: string | null; solo_evidence?: string | null;
}
interface Reject { name: string; reason: string; at: string }
interface Batch { qualified?: Candidate[]; rejected?: { name: string; reason: string }[] }

// ── probe (launchd smoke test) ───────────────────────────────────────────────
if (flag("probe")) {
  const { count, error } = await db.from("contacts").select("id", { count: "exact", head: true });
  let cli = "";
  try { cli = execFileSync(CLAUDE_BIN, ["--version"], { encoding: "utf8", timeout: 30_000 }).trim(); } catch (e) { cli = `ERROR ${(e as Error).message}`; }
  log(`probe: cwd=${process.cwd()} contacts=${count ?? "?"}${error ? ` (db error ${error.message})` : ""} claude=${cli} rejects=${existsSync(REJECTS)}`);
  process.exit(error ? 1 : 0);
}

// ── normalisers ──────────────────────────────────────────────────────────────
const PLATFORM = /(^|\.)(youtube\.com|youtu\.be|instagram\.com|skool\.com|whop\.com|linktr\.ee|facebook\.com|tiktok\.com|linkedin\.com|kajabi\.com|stan\.store|beacons\.ai|calendly\.com|google\.com|hitta\.se|allabolag\.se)$/i;
const normName = (s: string | null | undefined) =>
  (s ?? "").replace(/\(.*?\)/g, " ").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z\s-]/g, " ").replace(/\s+/g, " ").trim();
const normIg = (s: string | null | undefined) => {
  const v = (s ?? "").trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/[/?#].*$/, "").toLowerCase();
  return v && v !== "null" ? v : "";
};
const domainOf = (u: string | null | undefined) => {
  if (!u) return "";
  try { const h = new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.toLowerCase().replace(/^www\./, ""); return PLATFORM.test(h) ? "" : h; } catch { return ""; }
};
const ytKey = (u: string | null | undefined) => {
  if (!u) return "";
  const m = u.match(/youtube\.com\/(@[\w.-]+|channel\/[\w-]+|c\/[\w.-]+|user\/[\w.-]+)/i) ?? u.match(/(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/i);
  return m ? m[1].toLowerCase() : "";
};
const isUrl = (s: unknown): s is string => typeof s === "string" && /^https?:\/\/\S+\.\S+/i.test(s);
const str = (v: unknown) => (typeof v === "string" && v.trim() && v.trim().toLowerCase() !== "null" ? v.trim() : null);

// ── one run at a time ────────────────────────────────────────────────────────
// Two runs each load the hub once and would both insert the same new name (the 01:00 launchd run and
// an extra overnight pass, 29 Oct 2026). A pid file stops the second; a dead pid does not block.
const LOCK = join(import.meta.dirname, EN ? ".source.en.lock" : ".source.lock");
// --from inserts a hand-made batch (no research calls), so it may run next to a nightly run: insert() re-checks the
// hub right before each insert (31 Oct 2026, a research agent's batch went in while the sourcer was mid-run).
if (!DRY && !FROM) {
  try {
    const pid = Number(readFileSync(LOCK, "utf8"));
    if (pid && pid !== process.pid) { process.kill(pid, 0); log(`another sourcer is running (pid ${pid}), stopping`); process.exit(0); }
  } catch { /* no lock, or its process is gone */ }
  writeFileSync(LOCK, String(process.pid));
  process.on("exit", () => { try { if (Number(readFileSync(LOCK, "utf8")) === process.pid) unlinkSync(LOCK); } catch { /* fine */ } });
}

// ── load existing ────────────────────────────────────────────────────────────
type Row = { id: string; full_name: string | null; instagram_handle: string | null; website: string | null; youtube_url: string | null; country: string | null; language: string | null; market: string | null; dream100: boolean; tags: string[] | null; relationship: string | null };
async function loadContacts(): Promise<Row[]> {
  const all: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("contacts").select("id,full_name,instagram_handle,website,youtube_url,country,language,market,dream100,tags,relationship").range(from, from + 999);
    if (error) throw new Error(error.message);
    all.push(...((data ?? []) as Row[]));
    if (!data || data.length < 1000) break;
  }
  return all;
}
const contacts = await loadContacts();
const rejects: Reject[] = existsSync(REJECTS) ? JSON.parse(readFileSync(REJECTS, "utf8")) : [];
const seen = { name: new Set<string>(), ig: new Set<string>(), domain: new Set<string>(), yt: new Set<string>() };
const remember = (c: { full_name?: string | null; instagram_handle?: string | null; website?: string | null; youtube_url?: string | null }) => {
  const n = normName(c.full_name); if (n.includes(" ")) seen.name.add(n);
  const i = normIg(c.instagram_handle); if (i) seen.ig.add(i);
  const d = domainOf(c.website); if (d) seen.domain.add(d);
  const y = ytKey(c.youtube_url); if (y) seen.yt.add(y);
};
contacts.forEach(remember);
const promotable = new Map<string, string>();   // name → id of a hub row off the Dream 100 (--promote)
if (PROMOTE) for (const r of contacts) { const n = normName(r.full_name); if (n && !r.dream100) promotable.set(n, r.id); }
const rejectedNames = new Set(rejects.map((r) => normName(r.name)).filter(Boolean));
log(`loaded ${contacts.length} contacts, ${rejects.length} rejects`);

function dupeReason(c: Candidate): string | null {
  if (CALIBRATE) return null;
  const n = normName(c.full_name);
  if (n && promotable.has(n)) return null;
  if (n && seen.name.has(n)) return "already in the hub (name)";
  // 28 Nov 2026 (T20): a --people run IS the re-check of named people; the research passed Grant Hart, Grant Webb, Erik Östlund, Elias Rowe
  // and Henrik Boyd under the new money rule and all five were then dropped as "already rejected before". On such a run the old no is not a reason.
  if (n && rejectedNames.has(n) && !PEOPLE) return "already rejected before";
  const i = normIg(c.instagram_handle); if (i && seen.ig.has(i)) return `already in the hub (@${i})`;
  const d = domainOf(c.website); if (d && seen.domain.has(d)) return `already in the hub (${d})`;
  for (const u of [c.youtube_url, c.footage_url]) { const y = ytKey(u); if (y && y.startsWith("@") && seen.yt.has(y)) return `already in the hub (${y})`; }
  const y = ytKey(c.youtube_url); if (y && seen.yt.has(y)) return `already in the hub (${y})`;
  return null;
}

// ── validation ───────────────────────────────────────────────────────────────
// Business topics Adam does not take on (Adam, 30 Nov 2026, Folke Ward): matched on niche and company, like EXCLUDED_BIZ.
const EXCLUDED_TOPIC = /(?!)/; // put your own topic exclusions here (a regex over the page text); empty by default
const EXCLUDED_BIZ = /\b(byrå|agency|agentur|rekryter\w*|recruit\w*|bemanning|redovisning|accounting|bokföring|revision|konsultbolag|consultancy|mlm|network marketing|nätverksförsäljning|personal brand\w*|content agency)\b/i;
function parseFollowers(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v !== "string") return 0;
  let max = 0;
  for (const m of v.matchAll(/(\d+(?:[.,]\d+)?)\s*([km])?/gi)) {
    let x = parseFloat(m[1].replace(",", ".")); const u = (m[2] ?? "").toLowerCase();
    if (u === "k") x *= 1_000; if (u === "m") x *= 1_000_000;
    if (x > max) max = x;
  }
  return max;
}
async function footageOk(url: string): Promise<{ ok: boolean; title?: string; author?: string }> {
  try {
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return { ok: false };
    const j = (await r.json()) as { title?: string; author_name?: string };
    return { ok: true, title: j.title, author: j.author_name };
  } catch { return { ok: false }; }
}
// The floors live on the Process page (Qualify), defaults 2 MSEK and 5,000; Adam's Find/Qualify rules ride along in the prompt.
const { qualifyNumbers, playbookPrompt } = await import("../../lib/playbook");
const NUM = await qualifyNumbers();
const MIN_REVENUE_SEK = NUM.min_revenue_sek;   // 3_000_000 = 10× a 25k/month retainer
const MIN_AUDIENCE = NUM.min_audience;
const ADAM_RULES = `${await playbookPrompt("find")}${await playbookPrompt("qualify")}`;
async function validate(c: Candidate): Promise<string | null> {
  if (!str(c.full_name)) return "no name";
  if (!str(c.face) || !str(c.buyer) || !str(c.money)) return "missing evidence for a check";
  if (!str(c.offer)) return "sells nothing through the brand";
  // A dead channel is not "already posting" (Adam, 2 Nov 2026, Ludvig Ahl: videos six years old). The Mac checks again with real dates.
  // Swedes: recognition, not their own posting, is the signal (25 Nov 2026); T42 (2 Dec) showed Rhys Pryce, a yes, rejected as "gone quiet". The prompt's ACTIVE check (a live company or offer) stays.
  if (EN && str(c.last_post) && isQuiet(c.last_post!)) return `gone quiet, last post ${c.last_post}`;
  if (str(c.gender) && !/^m(ale|an)?$/i.test(c.gender!.trim())) return `gender: ${c.gender}`;
  // The PERSON must be a man; who he sells to is free (Adam, 29 Oct 2026, on Robin Sandberg: "he's still a
  // guy that's selling to women … I'm not working with any women, just selling to women. That's no problem.")
  if (EXCLUDED_TOPIC.test([c.niche, c.company, c.offer].filter(Boolean).join(" "))) return `excluded topic (${[c.niche, c.company, c.offer].join(" ").match(EXCLUDED_TOPIC)?.[0]})`;
  if (EXCLUDED_BIZ.test([c.niche, c.company].filter(Boolean).join(" "))) return `excluded business type (${[c.niche, c.company].join(" ").match(EXCLUDED_BIZ)?.[0]})`;
  const f = Math.max(parseFollowers(c.instagram_followers), Number(c.max_followers) || 0);
  if (EN) {
    const bad = englishChecks(c, f);
    if (bad) return bad;
    return footageChecks(c);
  }
  // Adam, 25 Nov 2026: "No Norway/Denmark." The Swedish market is Sweden (T46/T47 broke it on 3 Dec; 37 cards taken off, none written to)
  if (nordicCountry(c) !== "Sweden") return `outside the market (${nordicCountry(c)}: Adam 25 Nov, no Norway/Denmark)`;
  // 500K, not 300K (30 Nov 2026, the finder's own test: Brandco, 414K, booked a call and was rejected as "too big")
  if (f > 500_000) return `too big (${f} followers)`;
  // Too small to afford a monthly retainer (Adam, 30 Oct, on Arvid Sandberg: "two hundred followers, no engagement …
  // he won't be able to afford my prices"): 5,000 on the biggest channel, unless their revenue is known and over the floor
  // (Adam, 2 Nov: "the important thing is that they have money, number one").
  const rev = Number(c.revenue_sek) || 0;
  // a small audience with revenue unknown is too small, unless two money signs say he earns (30 Nov 2026: the same gate rejected Grant Yates in English)
  const signs0 = new Set((c.money_signals ?? []).map((x) => String(x).toLowerCase()).filter((x) => ["team", "ads", "high_ticket", "apply_offer", "client_base"].includes(x)));
  if (f < MIN_AUDIENCE && rev < MIN_REVENUE_SEK && signs0.size < 2) return `too small (${f || "unknown"} followers, revenue ${rev || "unknown"})`;
  if (/borderline|far below|under [23] ?MSEK|below [23] ?MSEK/i.test(c.money)) return "money is borderline";
  // Adam, 30 Oct 2026: "if I want to charge a minimum of 25,000 per month, then they need to be making probably 10 times
  // that per month … I don't want to work with cheap clients." 10 × 25k × 12 = 3 MSEK; 2 MSEK while he is starting out.
  if (rev && rev < MIN_REVENUE_SEK) return `revenue ${Math.round(rev / 1000)}k SEK/yr, under ${MIN_REVENUE_SEK / 1e6} MSEK`;
  const signals = new Set((c.money_signals ?? []).map((x) => String(x).toLowerCase()));
  if (f >= 20_000) signals.add("big_audience");
  // apply_offer + client_base count in Sweden too (2 Dec 2026, T42: the English T20 fix of 28 Nov was never ported; Swedish yeses with hidden prices fell here)
  if (!rev && [...signals].filter((x) => ["team", "ads", "high_ticket", "big_audience", "apply_offer", "client_base"].includes(x)).length < 2)
    return `revenue unknown and only ${signals.size} money sign(s) (${[...signals].join(", ") || "none"})`;
  return footageChecks(c);
}
async function footageChecks(c: Candidate): Promise<string | null> {
  // their own Instagram reel of them talking counts as footage too (18 Nov 2026, Adam: "create a video from another source, like Instagram …
  // where they just sit in front of the camera with no editing at all. Then we create an actual edit for them"). The clip engine reads their
  // reels itself (igReels in value-jobs.ts); a handle that has none ends as words only and is held, never sent with a bad clip.
  // no footage is not a reason to skip a right man (Swedish 25 Nov 2026, English 28 Nov after T18: the gate rejected Grant Yates, an English
  // yes who played the Loom; recognition is the signal, the gift is a carousel then)
  if (!str(c.footage_url)) return (c.evidence_links ?? []).filter(isUrl).length ? null : "no evidence links";
  const igReel = isUrl(c.footage_url) && /instagram\.com\/(reel|reels|p)\/[\w-]+/i.test(c.footage_url);
  if (igReel && !str(c.instagram_handle)) return "Instagram footage but no Instagram handle";
  if (!isUrl(c.footage_url) || (!igReel && !/youtube\.com|youtu\.be/i.test(c.footage_url))) return "no YouTube or Instagram reel footage URL";
  const ev = (c.evidence_links ?? []).filter(isUrl);
  if (!ev.length) return "no evidence links";
  if (igReel) return null;
  const ft = await footageOk(c.footage_url);
  if (!ft.ok) return `footage URL does not resolve on YouTube (${c.footage_url})`;
  return null;
}
// English market (2 Nov 2026). Adam: "not gonna reach out to the biggest people, so someone like Luke Belmar", and "there should not
// be a cap on what they make a year, but definitely minimum two hundred K … they can be very small on social media but make stupid
// amounts of money. That would be perfect": a working business whose social media has barely started.
function englishChecks(c: Candidate, f: number): string | null {
  if (!PEOPLE && str(c.country) && !/united states|^usa?$|united kingdom|^uk$|england|scotland|wales|canada|australia|ireland|new zealand/i.test(c.country!.trim())) return `outside the market (${c.country})`;
  // 4 Nov 2026, Adam: "the English people we sell to or even send just send videos to are fully online so that I don't have to get videographers … I can just tell
  // them what to record." Anders (Swedish, his own real estate company) was the exception, not the rule: an agent or broker with no product stays off this list.
  if (opt("tag") === "t48-li-en" && !/linkedin\.com\/in\//i.test(str(c.linkedin_url) ?? "")) return "T48: no own LinkedIn profile";
  if (!/https?:\/\//.test(str(c.online_product) ?? "")) return "no product sold online";
  const rev = Number(c.revenue_usd) || 0;
  if (SOLO) {
    if (f > 50_000) return `over 50K followers (${f}): not the solo test`;
    if (f && f < 5_000 && !(Number(c.revenue_usd) >= SOLO_MIN_USD)) return `under 5K followers (${f}) and no revenue shown`;
    if (str(c.content_team) !== "none") return `content: ${c.content_team ?? "unknown"}, the solo test wants nobody between him and his inbox`;
    if (!str(c.solo_evidence)) return "no evidence that he answers his own messages";
    if (Number(c.revenue_usd) && Number(c.revenue_usd) < SOLO_MIN_USD) return `revenue $${Math.round(Number(c.revenue_usd) / 1000)}k a year, under $100k`;
    return null;
  }
  if (f > NUM.max_audience_en) return `too established (${f} followers)`;
  if (/team|agency/i.test(str(c.content_team) ?? "")) return "already has a content team";
  if (!str(c.growth_gap)) return "no visible room to grow";
  // 30 Nov 2026, the finder's own test (calibrate.sh): Grant Yates, an English yes who played the Loom, was rejected "too small (1600
  // followers, revenue unknown)". Revenue unknown + a small audience is spared when two money signs (team, ads, a high-ticket or apply offer,
  // a client base) show he earns; the two-signs rule below still has to pass.
  const signsEn = new Set((c.money_signals ?? []).map((x) => String(x).toLowerCase()).filter((x) => ["team", "ads", "high_ticket", "apply_offer", "client_base"].includes(x)));
  if (f < NUM.min_audience_en && rev < NUM.min_revenue_usd && signsEn.size < 2) return `too small (${f || "unknown"} followers, revenue ${rev || "unknown"})`;
  if (/borderline|far below/i.test(c.money)) return "money is borderline";
  if (rev && rev < NUM.min_revenue_usd) return `revenue $${Math.round(rev / 1000)}k a year, under $${Math.round(NUM.min_revenue_usd / 1000)}k`;
  const signals = new Set((c.money_signals ?? []).map((x) => String(x).toLowerCase()));
  if (f >= 20_000) signals.add("big_audience");
  if (!rev && [...signals].filter((x) => ["team", "ads", "high_ticket", "big_audience", "apply_offer", "client_base"].includes(x)).length < 2)
    return `revenue unknown and only ${signals.size} money sign(s) (${[...signals].join(", ") || "none"})`;
  return null;
}

// ── the research prompt ──────────────────────────────────────────────────────
const LANES = [
  // index = Date.getDay(): 0 Sunday … 6 Saturday
  "Guests and collaborators of people already on Adam's Dream 100 (who appears on their channels/podcasts, who they partner with, who they mention). Also guests on Swedish entrepreneur YouTube shows.",
  "Guests on FILMED Swedish business podcasts on YouTube: Framgångspodden, Förebildspodden, Sälj & Entreprenörspodden, Under Ytan (Rhys Moss), Company 6D52, Ecomverse podcast, Oskyddat Samtal, Drottninggatan Podcast, Business-podden. Pick guests who are coaches/educators.",
  "Swedish YouTube channels of business, sales and mindset coaches. Search in Swedish: säljcoach, affärscoach, mental coach, mindset coach, entreprenör coach, egenföretagare coach, ledarskap coach.",
  "Swedish trading, investing, personal-finance and property-investing educators who sell courses/mentorships: aktiekurs, optionshandel, trading mentorskap, börsutbildning, fastighetsinvestering, köpa hyreshus, flippa lägenheter.",
  "Skool communities run by Swedish men and Swedish male coaches selling high-ticket programs on Instagram (search 'skool.com' + Swedish, 'mentorskap ansök', 'boka samtal coach', 'mastermind för företagare').",
  "Swedish men's fitness / men's health online coaches with a coach team, and men's personal-development coaches (self-confidence, discipline, 'bli en bättre man', dating coach för män).",
  "Swedish e-commerce, dropshipping, Amazon FBA and online-business educators with a program, plus guests/collaborators of people already on the Dream 100.",
  // more stages to find people on (Adam, 30 Oct 2026: "people who have been on stage like a TED Talk … high authority
  // … podcast … more creative ways"). The talk or the episode on YouTube is the footage.
  "Swedish TED / TEDx speakers who run their own business and sell coaching, a course, a program or speaking (search TEDxStockholm, TEDxGöteborg, TEDxMalmö, TEDxUppsala, TEDxUmeå, TEDxLinköping, TEDxKTH, 'TEDx svensk'). The talk on YouTube is the footage.",
  "Keynote speakers (föreläsare) on Swedish business stages who also coach or sell a program: Ledarskapsdagarna, Entreprenörsdagen, Säljdagarna, Framgångsdagen, Mäklardagarna, Hälsa & Prestation events, föreläsarbyråer (Talarforum, Speakers Bureau, Föreläsarförmedlingen) with a YouTube talk.",
  "Founders and coaches interviewed on Swedish finance, wealth and business podcasts and talk shows filmed on YouTube: Börspodden, Investerarens podcast, Kapitalet, Rikatillsammans, Fill or Kill, Breakit, Dagens industri interviews, Sommar-pratare with a business.",
  // Instagram-only (18 Nov 2026): Swedish coaches with no YouTube who post talking reels. The footage is their best talking reel; Adam's edit is the gift.
  "Swedish male coaches and experts who are active on INSTAGRAM with talking-head reels (them speaking to camera, often plain and unedited) and have little or no YouTube: business, sales, mindset, fitness, finance, property, health. Search Instagram via Google ('site:instagram.com coach Sverige', 'site:instagram.com mentorskap', 'boka samtal' + coach + reels, Swedish coach hashtags like #coachsverige #affärscoach #mentalträning #personligträning). The footage_url is their best instagram.com/reel/ where they talk.",
  "Swedish founders and coaches who sell a program, a mentorship or high-ticket coaching and market it with Instagram reels where they talk (no YouTube needed): Skool and Kajabi owners, online PT with a coach team, trading and property mentors, sales trainers. The footage_url is their best instagram.com/reel/ where they talk.",
  // 30 Nov 2026 (Adam: "find a lot of people now … without Apify"): the shape that worked best (T23, men selling their OWN course or program:
  // 3 of 9 on its first batch), one niche per lane, so the non-stop runner (supply-sv-loop.mts) can score each lane and drop the dry ones.
  "Swedish men who sell their own ONLINE COURSE or membership in Swedish on Coursio, Kajabi, Thinkific, Teachable, Podia, LearnWorlds, Systeme.io or their own site (search 'onlinekurs', 'videokurs', 'medlemskap', 'kursplattform' + a niche). Money first: price × students, a team, ads.",
  "Swedish SALES trainers and B2C sales educators who sell an open program or course to individuals (säljutbildning online, bli bättre säljare, telefonförsäljning kurs, closer-utbildning), not B2B consultancies.",
  "Swedish ONLINE PT and body-transformation coaches (men) with a paying client base or a coach team: onlinecoach, distanscoachning, onlinept, viktminskning program, 12-veckors program. Look for 'ansök', 'boka samtal', client before/after pages.",
  "Swedish men coaching OTHER MEN: confidence, discipline, dating and relationships, fatherhood ('pappa-coach'), men's groups and retreats (mansgrupp, mansretreat), sobriety and life change, who sell a program, retreat or membership.",
  "Swedish MENTAL TRAINERS and performance coaches (mental tränare, prestationscoach) for athletes, founders and salespeople who sell a program or online course to individuals, with a podcast, book or audience.",
  "Swedish 'START YOUR OWN BUSINESS' educators: men teaching side income, starting an aktiebolag, freelancing, consulting income, coaching business, social-media income (not agencies), who sell a course, mastermind or community.",
  "Swedish AUTHORS of self-help, health, money or business books (bestsellers on Adlibris/Bokus, Storytel top lists) who also sell a course, coaching, retreat or program under their own name.",
  "Swedish DAY-TRADING, forex, options and crypto educators (men) with paid courses, signal groups or mentorships (daytrading kurs, optionsutbildning, kryptoutbildning). Revenue from price × members; exclude anonymous brands.",
  "Swedish PROPERTY educators and investors who teach (fastighetsinvestering kurs, köpa första hyreshuset, Airbnb-investering, flippa bostäder) or coach real-estate agents (mäklarcoach), selling a course, mentorship or mastermind.",
  "Swedish HEALTH and nutrition educators (men): kostrådgivare, funktionsmedicin, tarmhälsa, sömn, andning, kallbad, fasta, who sell a program, course or retreat and have an audience or a podcast.",
  "Swedish HYPNOSIS, NLP, breathwork, meditation and therapy-method TRAINERS (men) who sell their own education or certification (utbildning till coach, NLP-practitioner, hypnosutbildning) to individuals.",
  "Swedish SPORT and hobby coaches (men) with an ONLINE program or academy: padel, golf, tennis, running, triathlon, strength, martial arts, fishing, hunting, dog training, photography; academy-style brands that sell courses to individuals.",
  "Swedish CAREER and job-search coaches, LinkedIn educators and salary-negotiation coaches (karriärcoach, jobbcoach, lönesamtal) who sell their own program or course to individuals, not recruiters.",
  "Swedish PODCAST HOSTS and YouTubers (men) in business, money, health or self-development with 2,000+ followers who sell their own coaching, course, community or events under their own name (Spotify Sverige toplists, Podtoppen).",
  // 30 Nov 2026 19:50 Bali (T33, two pools no lane had read; the 26 lanes in Sweden gave 0 of 146, 52 on money): Swedes who moved abroad
  // and sell to Swedes (the move itself is press and recognition, and it usually needs money), and Swedish-speaking Finns.
  "Swedish MEN LIVING ABROAD (Dubai, Spain/Marbella, Portugal, Bali, Thailand, Cyprus, Malta, Miami) who sell coaching, a course, a mentorship, a program or retreats IN SWEDISH to Swedes, and have recognition: an Aftonbladet/Expressen/DI/Breakit piece ('svensken i Dubai', 'flyttade till Marbella'), a podcast guest spot, or an audience. Search in Swedish: 'svensk entreprenör Dubai coach', 'bor i Marbella mentorskap', 'från Bali coachning', 'utlandssvensk kurs'.",
  "FINLAND-SWEDISH men (finlandssvenska, Swedish as mother tongue, Helsingfors, Åbo, Vasa, Österbotten, Åland) who sell coaching, a course, a program or speaking under their own name and have recognition (Yle Svenska, Hufvudstadsbladet, Vasabladet, a podcast, TEDx Helsinki/Åbo, an audience). Their company revenue counts the same as a Swede's.",
  // 30 Nov 2026 22:50 Bali (T34): a platform no lane had read. Swedes with a big LinkedIn audience have recognition (the audience is the press),
  // and most of the 30 Nov money rejects had no audience at all. Only men who sell their own offer, never a consultancy's or an employer's.
  "Swedish men with a LARGE LINKEDIN AUDIENCE (10,000+ followers, LinkedIn Top Voice, Favikon/Breakit/Resumé lists of Sweden's top LinkedIn creators, 'mest följda på LinkedIn Sverige', LinkedIn-ghostwriters' client lists) who sell their OWN coaching, course, program, mastermind or paid community to individuals or founders under their own name, not employees and not consultancies selling hours.",
  // 1 Dec 2026 07:50 Bali (T36): recognition from TV and press, not from coaching. 28 lanes asked for men who sell coaching or a course and
  // ran dry on money (1 of ~400 since 30 Nov); founders who were on TV or in the business press already have the recognition and the money.
  "Swedish FOUNDERS with TV or business-press recognition whose company sells under HIS name or face: pitchers and investors on Draknästet (SVT), DI Gasell winners, Årets Företagare / Årets Unga Företagare / Årets Entreprenör nominees, men profiled in Breakit, Dagens Industri, Driva Eget or Expressen Dina Pengar. A man who runs his own company (1-60 MSEK, not employed, not an agency selling hours), is the face of it in public (TV, interview, talk, podcast guest), and sells to people or businesses online. Search: 'Draknästet' + säsong + deltagare, 'DI Gasell' + grundare + intervju, 'Årets Företagare' + län + vinnare, Breakit grundare + intervju 2025/2026.",
  // 2 Dec 2026 19:50 Bali (T45): MONEY FIRST FROM THE PRESS. Every Swedish lane since 30 Nov died on money (T42b: the rejects are real, the
  // floor stays), so this lane starts from the one place a man's own revenue is printed next to his name: a Swedish article or interview that
  // says what HIS coaching, course, speaking or program business makes. The article is the money proof and the recognition in one.
  "Swedish men whose OWN coaching, course, program, speaking or membership business has its revenue or income PRINTED in Swedish press or a filmed interview: search Swedish phrases like 'omsätter miljoner' / 'omsatte' / 'tjänar miljoner' / 'miljonomsättning' together with coach, onlinekurs, föreläsare, mentorskap, mastermind, PT, kursplattform, Skool (Aftonbladet, Expressen, DI, Breakit, Dagens PS, Driva Eget, Resumé, Café, Expressen Dina Pengar, local papers, podcast show notes). Start from the article, then check he sells it under his own name today, is a man, and the printed figure is 1 MSEK or more a year; put the article URL as the money proof.",
   // 3 Dec 2026 07:50 Bali: the Norway (T46) and Denmark (T47) lanes are gone. Adam, 25 Nov 2026: "No Norway/Denmark."
  // T51 (3 Dec 2026): money FIRST. Every Swedish lane died on the 1 MSEK check, so this one starts from companies whose revenue is already public.
  "REGISTER FIRST: Swedish aktiebolag in coaching, training, course and health branches whose OMSÄTTNING is ≥ 1 MSEK on allabolag.se / hitta.se / ratsit.se / proff.se (SNI 85.599 Övrig utbildning, 85.592 Personalutbildning, 85.510 Sport- och fritidsutbildning, 70.220 Konsultverksamhet avseende företags organisation, 96.040 Friskvård, 86.909 Annan hälso- och sjukvård, 90.020 Föreläsning/scenkonst). Use the branch lists and 'största företagen inom' pages, then keep only firms where ONE MAN is VD/owner and the business sells HIS coaching, course, program, retreat, education or speaking under his own name or face (not a clinic chain, not a staffing/consulting firm with employees billing hours). Then confirm recognition: a podcast or YouTube interview guest, press, a book, a stage, or an audience. The revenue line from the register is the money proof: write it in the card.",
  // 5 Dec 2026 02:40 Bali (T57, "write new lanes from what passed"): of 32 lanes only 21 (health), 22 (method trainers) and 23 (sport and
  // hobby academies, passes in 7 of 9 runs) ever passed a Swede. What they share: a man selling a SKILL to many paying individuals online,
  // so the money is there (price x students) and his name is the brand. These three lanes take that shape into niches no lane has read.
  "Swedish SKILL and HOBBY academies run by one man, part 2 (none of padel, golf, tennis, running, triathlon, strength, martial arts, fishing, hunting, dog training, photography): MUSIC (gitarrkurs online, pianokurs, sångcoach, producera musik, DJ-kurs), CRAFT (snickeri, knivmakeri, smide, träslöjd, renovera själv), OUTDOOR (segling, båtkörkort, bushcraft, överlevnad, fjällvandring), CARS and MC (bilvård, motorsport, MC-körning), FOOD and DRINK (grillkurs, surdeg, whiskyprovning, vinutbildning, barista), CHESS and POKER, DRONE and FILM. He is the face of the academy (his name or face on the site and the videos), sells online courses or memberships to individuals, and the company makes at least 1 MSEK.",
  "Swedish men who sell ONLINE REHAB, PAIN and BODY programs under their own name: naprapater, kiropraktorer, fysioterapeuter, osteopater and movement coaches with an online program or app (ryggont program, nackspärr, löparskador, hållning, rörlighet, mobility, knäskador, axelrehab), plus men's-health clinics (testosteron, prostata, sömn för män) that sell a program. Recognition from a podcast, book, TV, press or a big audience; company at least 1 MSEK.",
  "Swedish men who sell CERTIFICATION and TRADE education to individuals under their own name: coach- and PT-utbildningar, massageutbildning, kostrådgivarutbildning, yogalärarutbildning, mäklar- and försäkrings-kurser, fastighetsförvaltning, elbehörighet, drönarkort, vapenlicens/jägarexamen online, trafikskola-teori online, bartender- and kockutbildning. The education carries his name or face, he teaches in it, and the company makes at least 1 MSEK.",
  // 5 Dec 2026 05:30 Bali (T57 scaled by its rule): lane 32 passed 1 on its first run (Isak Finch, champagne), lanes 33-34 0 of 64.
  // Two more lanes in the niche that passed: a man who is the known name of a food/drink craft, and hobby experts known from TV.
  "Swedish men who are the KNOWN NAME of a FOOD or DRINK craft and sell it under their own name: sommeliers, champagne/wine/whisky/rum/beer/coffee experts, TV and cookbook chefs, pitmasters, bakers, chocolatiers, butchers, cheese and charcuterie makers who sell online courses, tastings, clubs, memberships, books plus courses, or a product line with his name on it. Recognition from TV (Sveriges Mästerkock, Halv åtta hos mig, Nyhetsmorgon), cookbooks, press, prizes or a big audience; company at least 1 MSEK. Not restaurants run by a group, not employed chefs.",
  "Swedish men known from HOBBY and HOME TV and books who sell courses, clubs or programs under their own name: TV carpenters and builders (Äntligen hemma, Bygglov), gardeners and growers (odlingskurs, trädgårdsdesign), antiques and collecting experts (Antikrundan), fishing and hunting TV hosts, sailors and adventurers, magicians, watch and car experts, outdoor and survival instructors. He is the face, sells online courses, memberships, trips or workshops to individuals, and the company makes at least 1 MSEK.",
  // 5 Dec 2026 08:30 Bali (T58, T57's scale rule again): lane 35 passed 6 Swedes in 5 runs (Bergman, Ludvig, Axel: wine/champagne;
  // Marsh: chef with a product line; Erik Ekström: food and wine; Nash: coffee), lane 36 0 of 37. Two more lanes in lane 35's niche.
  "Swedish men who are the FACE of a DRINK business, part 2 (beyond the names lane 35 already found): craft brewers, distillers (gin, whisky, akvavit, rum), cider and mead makers, wine importers and wine clubs led by one known man, tasting and sommelier schools, bartender and cocktail schools, coffee and tea educators. Recognition from prizes, Systembolaget launches, TV, cookbooks or drink books, press or a large audience; company at least 1 MSEK; he sells tastings, clubs, courses, memberships or a product line with his name or face on it.",
  "Swedish men who are the FACE of a FOOD craft, part 2: bakers and sourdough teachers, BBQ, grill and smokehouse masters, chocolatiers and konditorer, butchers and charcuterie makers, fish and game chefs, sauce, spice and deli product lines under a chef's name, cooking schools and online cooking courses run by one man. Recognition from TV (Sveriges Mästerkock, Sveriges bästa konditor, Grillmästarna, Bonde söker fru is not it), cookbooks, competitions (Årets Kock, Årets Konditor), press or a large audience; company at least 1 MSEK. Not chefs employed by a restaurant group.",
];

// 3 Dec 2026 (T46): the non-stop runner tags a lane run "t32-laneN", so the tag alone left 6 Norwegians from lane 31 as "Sweden".
// The country comes from the lane run (its text starts NORWAY / DENMARK), the research's country, the tag, or the site's domain.
function nordicCountry(c: { country?: unknown; website?: unknown }): string {
  const laneText = LANE != null && process.argv.includes("--one-lane") ? LANES[LANE % LANES.length] ?? "" : "";
  const site = String(c.website ?? "");
  if (/^NORWAY/.test(laneText) || /norw|norge/i.test(String(c.country ?? "")) || opt("tag") === "t46-norway" || /\.no(\/|$)/i.test(site)) return "Norway";
  if (/^DENMARK/.test(laneText) || /denmark|danmark/i.test(String(c.country ?? "")) || opt("tag") === "t47-denmark" || /\.dk(\/|$)/i.test(site)) return "Denmark";
  return "Sweden";
}

// The English lanes aim one level below the famous names: guests rather than hosts, mid-size channels, niche communities.
const LANES_EN = [
  "Guests and collaborators of people already on Adam's English list (who appears on their channels and podcasts, who they partner with), plus guests on small filmed interview shows for coaches and course creators.",
  "Guests on FILMED mid-size business and coaching podcasts on YouTube (under about 100K subscribers). Pick the guests who are coaches or educators selling a program, not the famous hosts.",
  "YouTube channels of business, sales, mindset and leadership coaches with 5K to 100K subscribers: 'sales coach', 'high ticket coach', 'business coach for', 'executive coach', 'consultant to coach'.",
  "Trading, investing, personal-finance and property-investing educators who sell a course or mentorship, 5K to 100K followers: 'options trading mentorship', 'real estate investing coach', 'BRRRR coach', 'property investing mentor UK'.",
  "Paid Skool communities run by men (Skool Discovery, 'skool.com' plus a niche), and male coaches selling high-ticket programs on Instagram: 'apply now', 'book a call', 'mastermind for founders'.",
  "Men's fitness and health online coaches with a coach team, and men's development coaches: 'online coach for busy dads', 'fat loss coach for men', 'confidence coach for men', 'dating coach for men', 'fatherhood coach'.",
  "E-commerce, Amazon FBA and online-business educators with a program, plus coaches who teach a trade or local business owners how to scale (roofers, gyms, clinics, trades).",
  "TEDx speakers who run their own business and sell coaching, a course, a program or speaking (TEDx talks in the US, UK, Canada, Australia and Ireland). The talk on YouTube is the footage.",
  "Breakout-stage speakers at industry conferences, not the headliners, who also coach or sell a program, with a filmed talk on YouTube: sales, leadership, marketing, property and fitness business events.",
  "Coaches outside the US, where far fewer people cold-message them: 'UK business coach', 'Australian sales coach', 'Canadian mindset coach', 'Irish business mentor', 'New Zealand coach', with their own YouTube channel or filmed podcast.",
  // lane 10 (T48, 3 Dec 2026 08:00 Bali): LinkedIn is the best English first-message channel (1 of 31 yes vs Instagram 1 of 182, email 2 of 180;
  // Kent Rowe pressed 10 min after a LinkedIn message), but the English lanes find men on YouTube/IG who are rarely active on LinkedIn.
  "Men who POST ON LINKEDIN every week, in their own words, and sell their own coaching, consulting, a course or a program under their own name (sales, leadership, business growth, executive and founder coaching, B2B, recruiting-free). Search LinkedIn posts and profiles through the web ('site:linkedin.com/posts coach', 'site:linkedin.com/in \"I help\" coach founder', LinkedIn Top Voices in sales/leadership under 50K followers, guests on LinkedIn Live shows). linkedin_url is REQUIRED and must be their own profile; the footage can be a LinkedIn video, a podcast guest spot or a YouTube talk. US, UK, Canada, Australia, Ireland, New Zealand.",
  // lane 10 (T43, Bali) KILLED 2 Dec 2026: 44 Bali-linked men read, 0 passed; they are small local operators with no visible money
  // lane 11 (T50, 3 Dec 2026 13:50 Bali): English money is the weak proof (revenue never public), and Sweden at 1 MSEK is read through for
  // Swedish speakers. Men who live in Sweden and sell in ENGLISH sit in neither pool, and their Swedish company's revenue is public.
  "Men who LIVE AND WORK IN SWEDEN (Stockholm, Göteborg, Malmö, Uppsala; expats, internationals, or Swedes who run their business in English) and sell their own coaching, consulting, a course, a program, speaking or a paid community IN ENGLISH under their own name: executive and leadership coaches, sales trainers, founder coaches, career coaches for internationals, health and performance coaches, TEDxStockholm/TEDxGöteborg speakers, guests on English-language podcasts. Search: 'Stockholm-based coach', 'executive coach Stockholm', 'leadership coach Sweden', 'business coach based in Sweden', LinkedIn 'Stockholm' + coach + 'book a call'. MONEY: his Swedish company (AB or enskild firma) has public revenue on hitta.se/allabolag: convert it to dollars (1 MSEK = $95,000) into revenue_usd and quote the SEK figure and its URL in money; the English money floor applies to that figure, and a known figure under it is a reject. Content in English is required; content only in Swedish = reject (the Swedish finder reads those).",
];

// The solo test's own lanes (19 Nov 2026): its first run went through the big-name lanes (TEDx, conference speakers, "with a coach team")
// and the research turned away ~120 of 121. These look where one man under his own name sells and answers his own inbox.
const LANES_SOLO = [
  "Men who post weekly YouTube videos as a coach or consultant and have 2K to 20K subscribers, selling a program or 1:1 coaching from a 'book a call' or 'apply' link in the description: business coach, sales coach, offer coach, LinkedIn coach, agency-owner coach, mindset coach for entrepreneurs.",
  "Guests on small filmed podcasts for coaches and founders (shows with under 10K subscribers): pick the guest who is ONE man selling his own coaching or program under his own name, with a personal email or 'DM me' on his site.",
  "Paid Skool communities with 50 to 500 members run by one man under his own name (Skool Discovery categories business, sales, fitness, money): the owner posts video lessons or calls, the about page shows the price.",
  "Men's coaches with their own name as the brand: fat loss for men over 40, coaching for dads, confidence and dating for men, sobriety and discipline coaches, with talking YouTube videos or podcast appearances and a 'book a call' link.",
  "Trade and local-business coaches who are one man: coaches for roofers, plumbers, HVAC, gym owners, physios, dentists, real-estate agents, mortgage brokers; they film talking videos on YouTube and sell a program or a mastermind.",
  "Coaches in the UK, Ireland, Australia, New Zealand and Canada with their own name as the brand, 5K to 50K followers, a filmed podcast or YouTube channel, and a personal contact (firstname@ email or open DMs).",
  // 19 Nov 2026: the converting English person (Ross Ahl) is a solo coach who posts on LinkedIn; LinkedIn first messages gave 18 % yes
  "Men who post on LinkedIn at least weekly about their own coaching, consulting or training business (search LinkedIn posts via Google: site:linkedin.com/posts \"coach\" \"book a call\" or \"DM me\"), one man under his own name, who also has talking videos on YouTube, a podcast or Instagram reels. Give his linkedin.com/in/ URL and his last LinkedIn post date.",
];

// the solo test's brief, added at the end of the English prompt (overrides the size and money lines above)
const SOLO_BRIEF = `

THIS RUN IS THE SOLO TEST, AND THESE RULES OVERRIDE SIZE AND MONEY ABOVE. Adam's Swedish yeses are one man under his own name who reads his own inbox; his English big names with teams said yes 3 times in 94. So find ONLY:
- ONE man, brand = his own name or his own face (not a company brand with a team page, not a co-hosted brand).
- 5,000 to 50,000 followers on his biggest channel. Over 50,000 = reject.
- He answers his own messages: his DMs are open and his bio or site invites people to message HIM ("DM me", "message me 'X'", a personal email like firstname@), replies to comments himself, no "my team will get back to you", no assistant, VA, setter team or support desk between him and his inbox, no content agency. Put the proof and its link in solo_evidence. content_team must be "none".
- Money: solo coaches almost never publish revenue, so "no revenue figure" is NOT a reason to reject (19 Nov 2026: 87 of 188 were turned away for that alone, among them the best fits). Pass him when he sells, online and under his own name, coaching, a program, a mentorship or a paid community at $1,000 or more per client (or $50+/month with 150+ members); put the price and its URL in offer and money, revenue_usd null. Reject only when figures SHOW under $100K a year, or when everything he sells is under $300 (books, Udemy, cheap courses). PRICE HIDDEN (28 Nov 2026, test T20: 12 of 27 look-alikes of the two English yeses were turned away only for "money not verified"): a paid coaching or program offer of his own that people apply or book a call for, plus an ACTIVE CLIENT BASE (a client count he states, e.g. "1,500 clients", or 5+ named client testimonials with results, or a waitlist), counts as the money; put the client evidence and its URL in money. Still reject when the business is mostly in person, local, deals or a side job next to employment.
- His own inbox: a hello@ or info@ on HIS OWN name's domain, open DMs, or "DM me" all count, as long as nothing shows an assistant, setter team or support desk.
- ACTIVE ON LINKEDIN IS THE STRONGEST PLUS (19 Nov 2026: English yes per first message on LinkedIn 2 of 11 against 1 of 82 by email or Instagram; Ross Ahl, a small solo coach, accepted the request within hours and pressed yes 1 minute after the LinkedIn message). Always find his personal LinkedIn profile (linkedin.com/in/...) and put it in linkedin_url; say in where_found whether he posted on LinkedIn in the last 30 days (date of the last post you saw). Between two fits, take the one who posts on LinkedIn. A man with no LinkedIn profile still passes when everything else fits.
- An Instagram account is a plus; talking footage is a plus, not a must (28 Nov 2026).
Good places: men who post on LinkedIn every week about their own coaching (a few hundred to a few thousand followers there, "DM me" or "book a call" in the posts), podcast guests with small channels, Skool owners with 50 to 500 members, coaches whose reels get a few hundred to a few thousand views, men who post weekly YouTube videos with under 20K subscribers.`;

function buildPromptEn(want: number, lane: string, exclude: string[]): string {
  const minUsd = `$${Math.round(NUM.min_revenue_usd / 1000)}K`;
  return `You are sourcing the English-market Dream 100 for Adam Bjöörn. Adam builds profitable personal brands; he sells a 2-month done-for-you retainer (strategy, profile, content editing, launch) to coaches, about $2,500 a month. He gifts each prospect a vertical clip cut from their own long-form footage, so footage is mandatory.

THE POINT OF THIS LIST: a working business whose content has barely started. A free clip means nothing to someone with a media team and means a lot to a coach with real buyers and real money who has been on a podcast or started a YouTube channel but has little on social. Adam, in his words: "They can be very small on social media but make stupid amounts of money. That would be perfect … I can do short form for them and grow the social media when they already have a working business." And: "I'm not gonna reach out to the biggest people, so someone like Luke Belmar." If you knew their name before searching, they are probably too big.

Find ${want} NEW, genuinely qualified people. Use WebSearch and WebFetch for real evidence. Never invent a URL, figure or handle: if you could not verify it, leave it null or drop the person.

BE PERSISTENT. This is a deep research job, not a quick lookup: run at least 25 searches and look at at least 15 different people before you stop. If the lane runs dry, widen it (other niches in the ICP, guests of the podcasts below, collaborators of anyone you found). Only stop early once you have ${want} qualified people. Useful moves: search YouTube via WebSearch, read podcast episode lists and check the guests, then look for the money: their own statements on podcasts ("we did $X last year"), press, UK filed accounts on Companies House, or price × clients.

SOURCE LANE FOR THIS RUN: ${lane}

ICP (hard rules):
- English-speaking MALE coaches / coach-like owner-operators based in the United States, United Kingdom, Canada, Australia, Ireland or New Zealand, who ALREADY post content themselves, talking to camera (business, sales, mindset, trading/investing, men's fitness, property investing, e-commerce educators, leadership). Fill country.
- Footage is a PLUS, not a must (28 Nov 2026, test T18: the gate rejected Grant Yates, one of the two English yeses, for no verifiable footage): when there is filmed footage of him talking (his own YouTube, a filmed podcast, his own Instagram reels where he talks to camera for 35 s or more), give the exact youtube.com/watch or instagram.com/reel/ URL as footage_url and he gets a clip; when there is none, footage_url is null and he gets a carousel gift. Never reject a man for having no footage.
- Eight checks, each with evidence (one fail = drop):
  ACTIVE: in the last ${QUIET_MONTHS} months they posted a video or a post on a channel of their own, on any platform, or appeared on a filmed podcast or talk. YouTube and no Instagram is fine. Put the newest date you can see in last_post (YYYY-MM-DD).
  FACE: RECOGNITION, not his own posting (25 Nov 2026 mandate, the English market too from 28 Nov): he has been seen and heard somewhere: his own videos or posts, a podcast guest spot (audio counts), a talk, press, or a known name in his field. That shows he already believes attention matters. A man with no public trace at all is a reject.
  BUYER: they can say yes alone (owner/founder; not an employee of a big firm; not a co-owned couple brand).
  OFFER: they SELL something THROUGH their personal brand: a course, coaching, mentorship, program, paid community, or a service the brand leads to (a link in bio or on the channel to a sales or booking page). Someone who runs a store or company and keeps a personal brand on the side does not qualify.
  FULLY ONLINE: they sell a product people buy and use from anywhere: an online course, program, membership, paid community, or coaching or mentorship delivered online. Put what it is and its sales page URL in online_product. They film their own content wherever they are, so Adam can tell them what to record and nobody needs a videographer. REJECT anyone whose money comes from deals, listings, commissions or local work, however good their content is: real estate agents, brokers, brokerages, flippers, wholesalers, landlords and developers with no product to sell, and any local or in-person business (a gym, a clinic, a contractor). A property educator whose business is a course, membership or online coaching is fine. Mostly one-off in-person events or classes = reject.
  SIZE: fill max_followers with the NUMBER on their biggest channel (Instagram, YouTube or TikTok). Over ${NUM.max_audience_en.toLocaleString("en")} = reject as too established, no exceptions. There is NO lower limit when their revenue is known: 300 followers and a $2M business is the best person on this list. Only when revenue is unknown do they need ${NUM.min_audience_en.toLocaleString("en")}+ followers.
  MONEY: the business must turn over at least ${minUsd} a year, so a $2,500 retainer is easy for them. Put the latest yearly figure or your estimate in revenue_usd as a NUMBER. Price × clients is revenue: a $5,000 program with 200 students is about $1M, do the maths. There is NO upper limit on money. Under ${minUsd} = reject, however good the rest looks. No figure and no maths possible? Then it needs at least TWO of these in money_signals: "team" (pays 2+ people: coaches, editors, setters), "ads" (ads running now, Meta Ad Library), "high_ticket" (an offer of $2,000+ that visibly sells: cohorts, client results, waitlists), "big_audience" (20,000+ followers). One sign alone is not enough. PRICE HIDDEN (28 Nov 2026, test T20: 12 of 27 look-alikes of the two English yeses were turned away only for "money not verified"; solo coaches hide prices): two more signs count, "apply_offer" (a paid coaching, program or mentorship of his own that people apply or book a call for, its URL) and "client_base" (an ACTIVE client base he shows: a client count he states such as "1,500 clients", or 5+ named client testimonials with results, or a waitlist; put it and its URL in money). Both together are enough. Still reject when the business is mostly in person, local, deals or a side job next to employment.
  ROOM TO GROW: fill growth_gap with the specific gap Adam could close, with the numbers you saw: "38K YouTube subscribers but 1.2K on Instagram, reels average 400 views", "long podcasts and no short clips at all", "posts twice a month, nothing vertical". Their business has to be ahead of their content. No visible gap = reject.
  NO CONTENT MACHINE: fill content_team with "none", "editor" or "team". "team" = reject: a media team, a content agency credited, clip pages reposting them, daily polished shorts averaging 100K+ views. One freelance editor is fine.
- Sweet spot: owner-run, $300K a year or far more, anywhere from a few hundred to 50K followers, a podcast appearance or a YouTube channel they started, and little or no short form. Look hard for these: guests on podcasts, founders of coaching businesses with a big client list and a quiet Instagram.
- NEVER: household names and anyone one step below them (Luke Belmar, Alex Hormozi, Iman Gadzhi, Dan Koe, Elias Tate, Neil Dahlberg, Tai Lopez, Russell Brunson, Patrick Bet-Isak, Gary Vaynerchuk, Tony Robbins, Ed Mylett and the like); female coaches or female founders (a MAN whose customers are mostly women is fine); agencies, consultancies, recruiting, accounting; MLM; competitors selling personal-brand or content services.

ALREADY KNOWN: do not research or return any of these (in the hub or rejected before):
${exclude.join("; ")}

full_name and first_name are the name he goes by in public (his channel, his site), never the registry's full legal name ("Grant Rudd", not "Hugo Kvist Rudd"): the first message greets him by first_name.

Return ONLY this JSON object:
{"qualified":[{"full_name":"","first_name":"","gender":"male","audience":"male|female|mixed","country":"","company":"legal or brand name","website":"https://... or null","instagram_handle":"handle or null","instagram_followers":"e.g. 12K or null","max_followers":0,"revenue_usd":null,"money_signals":[],"growth_gap":"","solo_evidence":"SOLO TEST ONLY: how you know he answers his own messages, with the link","content_team":"none|editor|team","last_post":"YYYY-MM-DD","youtube_url":"their own channel URL, or the podcast episode URL if no own channel","footage_url":"https://www.youtube.com/watch?v=... (long-form, them talking) or https://www.instagram.com/reel/... (their own talking reel)","linkedin_url":null,"niche":"","where_found":"how/where you found them","face":"one line of evidence","buyer":"one line of evidence","money":"one line of evidence incl. the figure","offer":"what they sell through the brand + price if visible, with the URL","online_product":"what they sell online + the sales page https://...","evidence_links":["https://... (program price page, filed accounts, interview, etc.)"],"leak_hint":"ONE obvious gap in their funnel: empty bio, link in bio to homepage, no IG, no booking link, no lead magnet, etc."}],
 "rejected":[{"name":"","reason":"short reason"}]}
List every person you looked at and dropped under "rejected" with the reason.${SOLO ? SOLO_BRIEF : ""}${ADAM_RULES}${JSON_CONTRACT}`;
}

function buildPrompt(want: number, lane: string, exclude: string[]): string {
  return `You are sourcing Dream 100 prospects for Adam Bjöörn. Adam builds profitable personal brands; he sells a 2-month done-for-you retainer (strategy, profile, content editing, launch) to coaches. He gifts each prospect a vertical clip cut from their own long-form footage, so footage is mandatory.

Find ${want} NEW, genuinely qualified people. Use WebSearch and WebFetch for real evidence. Never invent a URL, figure or handle: if you could not verify it, leave it null or drop the person.

BE PERSISTENT. This is a deep research job, not a quick lookup: run at least 25 searches and look at at least 15 different people before you stop. If the lane runs dry, widen it (other niches in the ICP, guests of the podcasts below, collaborators of anyone you found). Only stop early once you have ${want} qualified people. Useful moves: search YouTube via WebSearch ("site:youtube.com <niche> svenska"), read podcast episode lists, then check each person's company on hitta.se/verksamhet or with "<company> omsättning".

SOURCE LANE FOR THIS RUN: ${lane}

ICP (hard rules):
- Swedish MALE coaches / coach-like owner-operators WITH RECOGNITION from somewhere (business, sales, mindset, trading/investing, men's fitness, property investing, e-commerce educators, leadership, health): a podcast or interview guest, press, a speaker on an agency's books, an author, an audience, a known name in his field. He does NOT have to post himself (Adam, 25 Nov 2026: Anders Sandberg and Mattias Moss were podcast guests who did not post and were perfect; recognition shows he already believes attention matters).
- AND, just as wanted: wealthy Swedish founders and investors deliberately building their own personal brand on camera (their own podcast, YouTube or social media), like Simon Hart (Company 0875, ex Nordnet CEO). Adam, 11 Nov 2026: "rich founders building a personal brand is literally perfect, just like Simon." For them the company size is no limit downwards, but NEVER a celebrity founder of a famous, venture-scale company with its own marketing or media team (Lovable, Klarna, Spotify, Truecaller, Bolt and the like: a free clip means nothing to them, and Adam does not reach out to the biggest names). The kind he means: personally wealthy (a holding, an exit, a fund, a profitable company of their own), building his OWN channel himself, small or mid audience. The brand must be theirs and they must already be posting.
- Footage is a PLUS, not a must (25 Nov 2026): when there is filmed footage of him talking (his own YouTube, a filmed podcast, his own talking reels of 35 s or more), give it as footage_url and he gets a clip; when there is none, footage_url is null and he gets a carousel or story gift. Never reject a man for having no footage or no channel of his own.
- Five checks, each with evidence (one fail = drop):
  ACTIVE: the business is alive NOW: a company still filing, a sales or booking page that works, or anything dated in the last ${QUIET_MONTHS} months (a talk, a podcast or press appearance, a post). Put the newest date you can see in last_post (YYYY-MM-DD). A man whose company is closed and who has shown nothing for years is a reject.
  RECOGNITION (in place of FACE since 25 Nov 2026): he has been seen: a podcast or interview guest, press, a speaker on an agency's books, an author, an audience of his own of any size. Say where in where_found. He does not need to post himself, BUT he must show his face in public (Adam, 27 Nov 2026, Grant Björk: "only one photo … I believe that means he doesn't post at all, and might not even want to be on camera"): a video of him talking anywhere (a filmed podcast, a talk, an interview, his own reels) or a social account with photos of himself from the last 12 months. An audio-only podcast, written columns and one headshot on his own site are NOT enough: reject him. Fill the field named face with that evidence.
  BUYER: they can say yes alone (owner/founder; not an employee of a big firm; not a co-owned couple brand). A CO-FOUNDER or a member of the owning family who is the public face of the company and of its offer counts as a buyer (2 Dec 2026, test T42: Arvid Nash, head of education in his family's 12 MSEK company, and Robin Pryce, co-founder of his academy, both said yes and had been rejected here).
  OFFER: they SELL something THROUGH their personal brand — a course, coaching, mentorship, program, paid community, or a service the brand leads to (a link in bio / on the channel to a sales or booking page). An operator who runs a store or company and keeps a personal brand on the side as an asset does NOT qualify (Adam, 29 Oct 2026: Neil Strid runs his own e-com store and sells nothing through his brand → no point reaching out). SMALL BOOKING BUSINESSES (Adam, 30 Nov 2026, Folke Ward: a stage actor-speaker touring schools with monologues through agencies, 3 MSEK, "I can't find anything I could help him sell"): a speaker, actor or performer whose whole business is one-off bookings (talks, shows, workshops, school tours) and who sells no coaching, course, program, mentorship or paid community is a reject. He still qualifies if he ALSO sells one of those, or if he fits the exception below: money is not the problem, a rich man who sees why his own brand matters is a client whatever he sells (Adam, 30 Nov 2026). Topic: Adam does not take HBTQ+/LGBTQ businesses: reject a person whose talks, books, coaching or business are about HBTQ+/LGBTQ. ONE EXCEPTION: a clearly wealthy founder (a fund, an exit, a large company of their own) deliberately building a personal brand that will feed their business, e.g. Simon Hart (Company 0875, ex Nordnet CEO); then write "wealthy founder building a brand: <evidence>" as the offer. Name the offer and, if visible, its price.
  SIZE: fill max_followers with the NUMBER on their biggest channel (Instagram, YouTube or TikTok). There is NO lower limit when their revenue is known and over the floor below: a few hundred followers and a 5 MSEK business is the best person on this list. Only when revenue is unknown do they need ${MIN_AUDIENCE.toLocaleString("en")}+ followers.
  MONEY: Adam's retainer is 20–25,000 SEK a MONTH, so the business must turn over ≥ ${MIN_REVENUE_SEK / 1e6} MSEK a year. Look the revenue up (hitta.se/verksamhet pages and "<company> omsättning" searches work; allabolag/ratsit often block bots) and put the latest yearly figure in revenue_sek. Under ${MIN_REVENUE_SEK / 1e6} MSEK = reject, however good the rest looks (a 0.5 MSEK coaching AB is a hobby, not a client). Revenue not public (sole trader, foreign company)? Do the maths when you can: price × clients is revenue (a 40,000 SEK mentorship with 2,000+ students = millions; Adam, 30 Oct: "you can easily do the maths") and put that estimate in revenue_sek. Otherwise it needs at least TWO of these in money_signals: "team" (pays 2+ people: coaches, editors, setters), "ads" (ads running now, Meta Ad Library), "high_ticket" (an offer ≥ 10,000 SEK on sale now under his own name: a price, a sales page, an application or a booking page for it; proof that it sells is NOT needed), "big_audience" (20,000+ followers), and when the price is hidden: "apply_offer" (a paid coaching, program, academy or mentorship of his own that people apply or book a call for, its URL) and "client_base" (an active client base he shows: a stated client or student count, 5+ named client results, a waitlist; put it and its URL in money). One sign alone is not enough. Revenue NOT PUBLIC is never by itself a reason to reject (2 Dec 2026, test T42: 9 of 15 Swedes who said yes were rejected by this finder, most on proof, not on money); only a known figure under the floor is. CALIBRATION (26 Nov 2026): Tage Vik, the best yes so far (97.7K followers, programs at 14,950–39,950 SEK, no public revenue), was rejected for "no visible sales"; he counts as high_ticket + big_audience = two signs and qualifies. Never reject for missing proof of sales when the offer is on sale and the audience is there.
- Sweet spot: owner-run, 3–100 MSEK, a few thousand to ~150K followers (wealthy founders building a brand: any company size).
- NEVER: female coaches or female founders (a MAN whose customers are mostly women is fine: weight loss, menopause coaching run by a man qualifies); agencies, consultancies, recruiting, accounting; MLM; competitors selling personal-brand/content services; celebrities with no offer of their own, or creators over 500K followers.

ALREADY KNOWN — do not research or return any of these (in the hub or rejected before):
${exclude.join("; ")}

full_name and first_name are the name he goes by in public (his channel, his site), never the registry's full legal name ("Grant Rudd", not "Hugo Kvist Rudd"): the first message greets him by first_name.

Return ONLY this JSON object:
{"qualified":[{"full_name":"","first_name":"","gender":"male","audience":"male|female|mixed","company":"legal or brand name","website":"https://... or null","instagram_handle":"handle or null","instagram_followers":"e.g. 12K or null","max_followers":0,"revenue_sek":null,"money_signals":[],"last_post":"YYYY-MM-DD","youtube_url":"their own channel URL, or the podcast episode URL if no own channel","footage_url":"https://www.youtube.com/watch?v=... (long-form, them talking) or https://www.instagram.com/reel/... (their own talking reel)","linkedin_url":null,"niche":"","where_found":"how/where you found them","face":"one line of evidence","buyer":"one line of evidence","money":"one line of evidence incl. the figure","offer":"what they sell through the brand + price if visible, with the URL","evidence_links":["https://... (registry page, program price page, etc.)"],"leak_hint":"ONE obvious gap in their funnel: empty bio, link in bio to homepage, no IG, no booking link, no lead magnet, etc."}],
 "rejected":[{"name":"","reason":"short reason"}]}
List every person you looked at and dropped under "rejected" with the reason.${ADAM_RULES}${JSON_CONTRACT}`;
}

// ── run ──────────────────────────────────────────────────────────────────────
const newRejects: Reject[] = [];
const inserted: { id: string; c: Candidate; footageTitle?: string }[] = [];
const accepted: Candidate[] = [];
const recheckedNames = new Set<string>();
const now = () => new Date().toISOString();
const addReject = (name: string, reason: string) => {
  const n = normName(name);
  // 20 Nov 2026: a --people re-check of earlier rejects (the "revenue unknown" Swedes) came back "0 inserted, 0 new rejects":
  // the research had rejected all three again, but a name already on the reject list was dropped without a word, so the new
  // reason was lost. On a --people run every rejection is logged, and a re-checked name gets its new reason (the old line goes).
  if (n && PEOPLE) log(`rejected ${name.trim()}: ${reason.trim().slice(0, 300)}`);
  if (n && PEOPLE && rejectedNames.has(n) && !newRejects.some((r) => normName(r.name) === n)) { recheckedNames.add(n); newRejects.push({ name: name.trim(), reason: `re-checked: ${reason.trim()}`, at: now() }); return; }
  if (!n || rejectedNames.has(n)) return;
  // Not people: Claude's own summaries, and names that were skipped only because we already have them.
  if (/^(run )?summary|^note$|^none$/i.test(name.trim())) return;
  if (/already (in|on) (the )?(known|existing|skip|hub)|already known|on the skip list/i.test(reason)) return;
  rejectedNames.add(n);
  newRejects.push({ name: name.trim(), reason: reason.trim(), at: now() });
};

async function handleBatch(batch: Batch, source: string) {
  // 28 Nov 2026 (T19): the research passed Rhys Shaw and in the same answer wrote a "rejected" line "Rhys Shaw (third-party 357K
  // subscriber figure): Not a rejection: this is the same Rhys Shaw who is qualified above". That line put his name on the reject list
  // first, so the pass was skipped as "already rejected before". A rejected line naming a man qualified in the same answer is a note, not a no.
  const passedHere = new Set((batch.qualified ?? []).map((c) => normName(str(c?.full_name))).filter(Boolean));
  for (const r of batch.rejected ?? []) if (r?.name && !passedHere.has(normName(r.name)) && !/^not a rejection/i.test(String(r.reason ?? "").trim())) addReject(r.name, r.reason ?? "rejected by research");
  for (const c of batch.qualified ?? []) {
    if (accepted.length >= N) break;
    const name = str(c?.full_name) ?? "(no name)";
    const dupe = dupeReason(c);
    if (dupe) { log(`skip ${name}: ${dupe}`); continue; }
    const bad = await validate(c);
    if (bad) { log(`reject ${name}: ${bad}`); addReject(name, `validator: ${bad}`); continue; }
    remember(c);
    accepted.push(c);
    if (DRY) { log(`[dry] would insert ${name} — ${c.company ?? ""} — ${c.footage_url}`); continue; }
    try {
      const id = await insert(c, source);
      inserted.push({ id, c });
      log(`inserted ${name} (${id})`);
    } catch (e) {
      log(`ERROR inserting ${name}: ${(e as Error).message}`);
    }
  }
}

// "Company ADC7 (org.nr 556578-2751)": the company is the name, the org number belongs in the note (31 Oct 2026)
const ORG_NR = /\b\d{6}-\d{4}\b/;
function splitCompany(raw: string | null): { company: string | null; orgnr: string | null } {
  if (!raw) return { company: null, orgnr: null };
  const orgnr = raw.match(ORG_NR)?.[0] ?? null;
  const company = raw.replace(/\s*\([^)]*\d{6}-\d{4}[^)]*\)/g, "").replace(/,?\s*(org\.?\s*nr\.?\s*)?\d{6}-\d{4}/gi, "").trim();
  return { company: company || null, orgnr };
}

async function insert(c: Candidate, source: string): Promise<string> {
  // the hub may have changed since it was loaded (a second run, a manual add): ask it again
  const name = c.full_name.replace(/\s*\(.*?\)\s*/g, " ").trim();
  const ig = normIg(c.instagram_handle);
  let { data: twin } = await db.from("contacts").select("id,dream100").or([`full_name.ilike.${name.replace(/[,()]/g, " ")}`, ig ? `instagram_handle.ilike.${ig}` : null].filter(Boolean).join(",")).limit(1);
  // the research may spell the name with its accents (Hart) while his row has none (Haren), or match only on LinkedIn:
  // without this the insert hit contacts_linkedin_key and a pass was lost (Rhys Hart, T14, 27 Nov 2026)
  if (!twin?.length) {
    const byName = promotable.get(normName(name));
    const li = str(c.linkedin_url);
    if (byName) twin = [{ id: byName, dream100: false }];
    else if (li) ({ data: twin } = await db.from("contacts").select("id,dream100").eq("linkedin_url", li).limit(1));
  }
  const lift = PROMOTE && twin?.length && !twin[0].dream100 ? (twin[0].id as string) : null;
  if (twin?.length && !lift) throw new Error(`already in the hub (${twin[0].id})`);
  const scannedAt = now();
  const { company, orgnr } = splitCompany(str(c.company));
  const fields = {
    full_name: c.full_name.replace(/\s*\(.*?\)\s*/g, " ").trim(),
    first_name: str(c.first_name) ?? c.full_name.trim().split(/\s+/)[0],
    company,
    website: str(c.website),
    instagram_handle: normIg(c.instagram_handle) || null,
    // only THEIR OWN channel is their YouTube; a talk or a podcast episode sits on someone else's channel, whose other
    // videos are other people (30 Oct 2026), so it goes in as a link and the clip comes from their appearances
    youtube_url: [c.youtube_url, c.footage_url].map((u) => str(u)).find((u) => !!u && /youtube\.com\/(@|channel\/|c\/|user\/)/i.test(u)) ?? null,
    video_sources: [c.footage_url, c.youtube_url].map((u) => str(u)).filter((u): u is string => !!u && /youtube\.com\/watch|youtu\.be\//i.test(u)).slice(0, 2)
      .map((url) => ({ url, title: "", kind: /podd|podcast|avsnitt|episode/i.test(String(c.where_found ?? "")) ? "podcast" : /tedx?|föreläs|keynote|scen|stage/i.test(String(c.where_found ?? "")) ? "talk" : "video", added_by: "sourcer" })),
    linkedin_url: str(c.linkedin_url),
    relationship: "lead",
    dream100: !HOLD,
    tags: [HOLD ? "candidate" : "sourced", ...(SOLO ? ["en-solo"] : []), ...(opt("tag") ? [opt("tag")!] : [])],   // --tag t3-podcast: a test source counted on its own (28 Nov 2026)
    country: EN ? str(c.country) : nordicCountry(c),   // T46 Norway, T47 Denmark (3 Dec 2026)
    market: EN ? "en" : "sv",
  };
  // a lifted row keeps what it already holds (his email, LinkedIn, notes); the research only fills what is empty
  let person: { id: string };
  if (lift) {
    const { data: cur, error: ce } = await db.from("contacts").select("*").eq("id", lift).single();
    if (ce) throw new Error(`lift: ${ce.message}`);
    const patch: Record<string, unknown> = { dream100: !HOLD, relationship: "lead", market: fields.market, country: fields.country, tags: [...new Set([...(cur.tags ?? []), ...fields.tags, "promoted"])] };
    for (const k of ["company", "website", "instagram_handle", "youtube_url", "linkedin_url", "first_name"] as const) if (!cur[k] && (fields as Record<string, unknown>)[k]) patch[k] = (fields as Record<string, unknown>)[k];
    if (!(cur.video_sources ?? []).length && fields.video_sources.length) patch.video_sources = fields.video_sources;
    const { error: ue } = await db.from("contacts").update(patch).eq("id", lift);
    if (ue) throw new Error(`lift: ${ue.message}`);
    person = { id: lift };
  } else person = await createPerson(fields);
  const pointers = {
    face: "yes", buyer: "yes", money: "yes",
    note: `FACE: ${c.face}\nBUYER: ${c.buyer}\nMONEY: ${c.money}\nOFFER: ${c.offer}${EN ? `\nONLINE PRODUCT: ${c.online_product}\nROOM TO GROW: ${c.growth_gap}${Number(c.revenue_usd) ? `\nREVENUE_USD: ${Math.round(Number(c.revenue_usd))}` : ""}` : Number(c.revenue_sek) ? `\nREVENUE_SEK: ${Math.round(Number(c.revenue_sek))}` : ""}${str(c.last_post) ? `\nLAST_ON_CAMERA: ${c.last_post}` : ""}`.slice(0, 2000),
    scanned_by: "sourcer", scanned_at: scannedAt,
  };
  const { error } = await db.from("contacts").update({ language: EN ? "en" : "sv", pointers, updated_at: scannedAt }).eq("id", person.id);
  if (error) throw new Error(`pointers: ${error.message}`);
  const note = [
    `Dream 100 sourcer (${source}, ${scannedAt.slice(0, 10)})`,
    `Where found: ${c.where_found ?? "?"}`,
    c.niche ? `Niche: ${c.niche}` : null,
    orgnr ? `Org.nr: ${orgnr}` : null,
    `Footage: ${c.footage_url}`,
    c.instagram_followers ? `IG followers: ${c.instagram_followers}` : null,
    `Evidence:\n${(c.evidence_links ?? []).filter(isUrl).map((u) => `- ${u}`).join("\n")}`,
    `Leak hint: ${c.leak_hint ?? "?"}`,
  ].filter(Boolean).join("\n");
  await addNote(person.id, note);
  if (!HOLD) await queueValue(person.id);
  return person.id;
}

if (FROM) {
  const batch = JSON.parse(readFileSync(FROM, "utf8")) as Batch;
  await handleBatch(batch, "manual research");
} else if (HARVEST && !EN) {
  // Video first: people the harvester pulled out of Swedish filmed podcasts, talks and the yes-people's channels, each with the episode as footage.
  // The research only has to answer the checks for named people, which is what made the open search slow and 2.5 % accurate.
  const { HARVEST_FILE, harvest } = await import("./harvest.mts");
  type HE = import("./harvest.mts").HarvestEntry;
  const read = (): HE[] => (existsSync(HARVEST_FILE) ? JSON.parse(readFileSync(HARVEST_FILE, "utf8")) : []);
  let entries = read();
  const waiting = () => entries.filter((e) => e.status === "new" && !dupeReason({ full_name: e.name } as Candidate));
  if (waiting().length < HARVEST * 2) {
    log(`only ${waiting().length} harvested names waiting: harvesting first`);
    try { const r = await harvest(); log(`harvest: ${r.titles} titles read, ${r.kept} new names`); } catch (e) { log(`harvest failed: ${(e as Error).message.slice(0, 200)}`); }
    entries = read();
  }
  const RANK: Record<string, number> = { coach: 3, speaker: 3, entrepreneur: 2, investor: 2, author: 1, expert: 1, doctor: 1 };
  // best first: the first look's fit (3 = a Swedish coach or speaker selling through his own name), then the kind of person, then reach
  // the men behind their own channels before podcast guests: they already post (11 Nov 2026, the first ten guests: 0 passed, FACE and ACTIVE)
  // Adam, 11 Nov 2026: "rich founders building a personal brand is literally perfect, just like Simon": founders and investors first, then
  // the best channel owners, then the rest by fit (the first 35 guests and channel owners all failed on the 2 MSEK floor)
  // 17 Nov 2026: founders and investors first gave 54 checked, 0 passed in a week (Ash Pournouri, Petter Stordalen, VCs: too big, or no content
  // and nothing sold through their own name), while the Swedish list stood empty and 20 coaches and speakers with the best first look waited
  // behind them. The 15 yeses are men who sell talks, courses and training themselves. So: coaches, speakers and experts with the best
  // first look, then the best channel owners, then the rest of the coaches and speakers, founders and investors last.
  // Speakers off the agencies' channels (harvest.mts BUREAUS) get no place of their own: the first ten checked that evening all failed
  // (entertainers, no content of their own, or 0.5 to 0.8 MSEK), so they wait in line by first look like everyone else.
  const SELLS = ["coach", "speaker", "expert", "author", "doctor"];
  const tier = (e: HE) => {
    const fit = e.fit ?? 0, own = SELLS.includes(e.kind);
    if (own && fit >= 3) return 0;
    if (e.role === "host" && fit >= 3) return 1;
    if (own) return 2;
    if (e.role === "host") return 3;
    return 4;
  };
  const queue = waiting().filter((e) => !SEED || String(e.seed ?? "").startsWith(SEED)).sort((a, b) => tier(a) - tier(b) || (b.fit ?? 2) - (a.fit ?? 2) || (RANK[b.kind] ?? 0) - (RANK[a.kind] ?? 0) || (b.videos[0]?.views ?? 0) - (a.videos[0]?.views ?? 0)).slice(0, HARVEST);
  const save = () => { if (!DRY) { const latest = read(); const byName = new Map(entries.map((e) => [normName(e.name), e])); writeFileSync(HARVEST_FILE, JSON.stringify(latest.map((e) => byName.get(normName(e.name)) ?? e), null, 1) + "\n"); } };
  // "Isak JP Philips" (the title) is "Isak JP Phillips" (the research): one letter apart per word is the same person
  const near = (p: string, q: string) => {
    if (p === q) return true;
    if (Math.abs(p.length - q.length) > 1 || p.length < 4) return false;
    let i = 0, j = 0, edits = 0;
    while (i < p.length && j < q.length) {
      if (p[i] === q[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (p.length > q.length) i++; else if (q.length > p.length) j++; else { i++; j++; }
    }
    return edits + (p.length - i) + (q.length - j) <= 1;
  };
  const same = (a: string, b: string) => {
    const x = normName(a), y = normName(b);
    if (x === y || (x.split(" ").length > 1 && y.includes(x)) || (y.split(" ").length > 1 && x.includes(y))) return true;
    const xs = x.split(" "), ys = y.split(" ");
    return xs.length === ys.length && xs.length > 1 && xs.every((w, k) => near(w, ys[k]));
  };
  const deadline = Date.now() + 5.5 * 3600_000;
  log(`harvest mode: ${queue.length} of ${waiting().length} waiting names, ${BATCH} per call`);
  for (let s = 0; s < queue.length && accepted.length < N; s += BATCH) {
    if (Date.now() > deadline - 45 * 60_000) { log("time budget reached, stopping"); break; }
    const group = queue.slice(s, s + BATCH);
    const list = group.map((e) => e.role === "host" && e.channel_url
      ? `${e.name} — his own YouTube channel ${e.channel_url}${e.followers ? ` (${e.followers} subscribers)` : ""} (for example "${e.videos[0].title.replace(/"/g, "'")}": ${e.videos[0].url})`
      : e.videos[0].id.startsWith("rss:")
        // an audio podcast guest (harvest.mts audio, 26 Nov 2026): recognition without footage
        ? `${e.name} — guest on the AUDIO podcast ${e.videos[0].channel}: "${e.videos[0].title.replace(/"/g, "'")}" (${e.videos[0].url}); audio only, so footage_url is null unless you find a video of him talking`
        : e.role === "brand"
        // T8 (26 Nov 2026): a Swedish firm's page running Meta ads; the man who owns and fronts it is the person to check
        ? `the Swedish firm "${e.name}" — its page runs Meta ads right now: "${e.videos[0].title.replace(/"/g, "'")}" (${e.videos[0].url}). Find the MAN who owns it and is its face (the board and VD on hitta.se/allabolag, the website's about page, the man in the ads) and check HIM against every rule; full_name = his name, company = "${e.name}". Reject under the name "${e.name}" when the owner is a woman, there is no one owner who fronts it, or it is a chain or a team; footage_url is null unless you find a video of him talking`
        : e.videos[0].id.startsWith("ad:")
        // a Swedish advertiser (harvest.mts ads, 26 Nov 2026): he pays for Meta ads for his own offer, so he sells; footage only if you find it
        ? `${e.name} — runs Meta ads in Sweden right now from his page: "${e.videos[0].title.replace(/"/g, "'")}" (${e.videos[0].url}); footage_url is null unless you find a video of him talking`
        : e.videos[0].id.startsWith("bureau:")
        // a speaker on a bureau's list (harvest.mts speakers, 26 Nov 2026): booked on stage is recognition; footage only if you find it
        ? `${e.name} — a paid speaker listed by the Swedish speakers' bureau ${e.videos[0].channel}: "${e.videos[0].title.replace(/"/g, "'")}" (${e.videos[0].url}); footage_url is null unless you find a video of him talking`
        : `${e.name} — ${e.videos[0].url} (on ${e.videos[0].channel}: "${e.videos[0].title.replace(/"/g, "'")}")`);
    const lane = `ONLY these people, nobody else. They were found in filmed Swedish videos, as guests or speakers, or as the man behind his own YouTube channel: ${list.join(" ; ")}. The video after each name shows them talking: use it as footage_url unless you find a better one of them alone; a man with his own channel gets it as youtube_url. Work out who each one is (Swedish founders, coaches, speakers; a namesake is not them), using web search and public pages, as deep as it takes to answer every check. A wealthy founder or investor building his own brand qualifies through the ONE EXCEPTION under OFFER. This replaces the search targets above. Everyone goes either under qualified, or under rejected with the exact reason.`;
    log(`harvest call ${s / BATCH + 1}: ${group.map((e) => e.name).join(", ")}`);
    const insertedBefore = inserted.length, rejectsBefore = newRejects.length;
    let batch: Batch;
    try {
      batch = extractJson<Batch>(await runClaude({ prompt: buildPrompt(group.length, lane, []), allowedTools: ["WebSearch", "WebFetch"], model: MODEL, timeoutMs: CALL_TIMEOUT_MS, noMcp: true }));
    } catch (e) { log(`call failed: ${(e as Error).message.slice(0, 300)}`); continue; }
    log(`call: ${batch.qualified?.length ?? 0} proposed, ${batch.rejected?.length ?? 0} rejected by research`);
    await handleBatch(batch, "harvest");
    const at = now();
    for (const e of group) {
      // a brand page (T8) comes back under its owner's name: match it on the company instead
      const brand = (n: string | null | undefined) => e.role === "brand" && !!n && (normName(n).includes(normName(e.name)) || normName(e.name).includes(normName(n)));
      const ins = inserted.slice(insertedBefore).find((x) => same(x.c.full_name, e.name) || brand(x.c.company));
      const rej = newRejects.slice(rejectsBefore).find((r) => same(r.name, e.name) || brand(r.name)) ?? (batch.rejected ?? []).find((r) => r?.name && (same(r.name, e.name) || brand(r.name)));
      const dupe = (batch.qualified ?? []).find((c) => same(c.full_name ?? "", e.name) && dupeReason(c));
      if (ins) {
        Object.assign(e, { status: "qualified", checked_at: at, contact_id: ins.id });
        // the other harvested videos of them go on the card too: more footage to choose from when the first one cuts badly
        try {
          const p = await getPerson(ins.id);
          const have = new Set((p?.video_sources ?? []).map((v) => v.url));
          const extra = e.videos.filter((v) => !have.has(v.url)).slice(0, 3).map((v) => ({ url: v.url, title: v.title, kind: (/tedx|föreläs|keynote|talk/i.test(`${v.title} ${v.channel}`) ? "talk" : "podcast") as "talk" | "podcast", added_by: "sourcer" as const }));
          if (p && extra.length) await updatePerson(ins.id, { video_sources: [...(p.video_sources ?? []), ...extra] });
        } catch { /* the card stands without them */ }
      } else if (rej) Object.assign(e, { status: "rejected", checked_at: at, reason: (rej as { reason?: string }).reason ?? "rejected" });
      else if (dupe) Object.assign(e, { status: "rejected", checked_at: at, reason: dupeReason(dupe) ?? "already known" });
      else Object.assign(e, { status: "unclear", checked_at: at, reason: "not answered by the research call" });
    }
    save();
    log(`harvest so far: ${inserted.length} on the board, ${entries.filter((e) => e.status === "rejected" && e.checked_at === at).length} rejected in this call`);
  }
} else if (PEOPLE) {
  const known = contacts.map((r) => (r.full_name ?? "").trim()).filter((x) => PEOPLE.some((q) => x && q.toLowerCase().includes(x.toLowerCase().replace(/\s+/g, ""))));
  if (known.length) log(`already in the hub: ${known.join(", ")}`);
  // --ig (19 Nov 2026): the names come from ig-find.mts, which MEASURED their Instagram (followers, bio, one plain talking reel or a YouTube video by name). The web
  // researcher cannot see Instagram, so it must take those facts as given and spend its searches on the money, the offer and who they are.
  const lane = `ONLY these people, nobody else. ${process.argv.includes("--ig") ? `The Instagram finder found them on Swedish coaching hashtags and MEASURED their Instagram: the followers, the bio and the videos given below are facts, so use them as is (the first reel listed is the footage_url; with no reel, the YouTube link is the footage_url once you have checked it is HIM talking in it, from the title and the channel; the handle is instagram_handle, the follower count is instagram_followers) and do not reject anyone for footage or for not finding them on Instagram. ONE video is all Adam needs. The coaching offer is not required: what matters most is that they have something to sell OR clearly have the money for a 20–25,000 SEK a month retainer while building a personal brand (a wealthy founder or investor building his name is a client too). Only the money decides. Spend your searches on the money (hitta.se, "<company> omsättning", price × clients), what they sell and to whom, and whether this is a man selling to men or to mixed buyers` : process.argv.includes("--yt") ? `The YouTube finder (yt-find.mts) found them on YouTube search and MEASURED their channel: the channel URL, the subscriber count and the video given below are facts, so use them as is (that video is the footage_url once you have checked from the title and the channel that it is HIM talking; the channel is youtube_url; the subscribers count as max_followers) and do not reject anyone for footage or for the follower window. His description already sells something of his own (a call, an application, a program): find what it is, its price and who buys it, and whether he answers his own messages (solo_evidence). Spend your searches on the money, the offer and the solo check, not on finding his videos` : process.argv.includes("--li") ? `The LinkedIn finder (li-find.mts) found them in a LinkedIn people search in Sweden: the LinkedIn profile URL, the place and the headline given below are facts (the URL is linkedin_url; being active on LinkedIn is the strongest plus). Spend your searches on the money (hitta.se/allabolag, "<company> omsättning", price × clients, the 1 MSEK floor), what he sells and to whom, and ONE video of him talking (his YouTube, a podcast he was on, or a plain talking reel on his Instagram) for footage_url` : "Adam came across them himself"}: ${PEOPLE.join(" ; ")}. Work out who each one is from the link (the name is in the address), using web search and public pages. This replaces the search targets above: look up these ${PEOPLE.length} and no one else, as deep as it takes to answer every check. ${EN ? "They may live anywhere as long as they make their content in English. " : ""}Everyone goes either under qualified, or under rejected with the exact reason.`;
  const src = process.argv.includes("--li") ? "found by the LinkedIn finder" : process.argv.includes("--yt") ? "found by the YouTube finder" : process.argv.includes("--ig") ? "found by the Instagram finder" : "found by Adam";
  // 20 Nov 2026: the research answered for Niro de la Rua and left Mattias Voss Löhndorf out without a word (neither qualified nor rejected).
  // Anyone it leaves out is asked about once more on his own; whoever is still missing is named in the log, never dropped silently.
  // names come back as "Mattias Voss Löhndorf (Benjoo, @biobenjoo)": the part before "(" and every @handle count
  const answered = (b: Batch) => [...(b.qualified ?? []).map((c) => [c.full_name, c.instagram_handle ?? ""]), ...(b.rejected ?? []).map((r) => [r.name, ""])]
    .flat().flatMap((s) => { const t = String(s ?? "").toLowerCase(); return [t.split("(")[0], ...(t.match(/@[\w.]+/g) ?? [])]; })
    .map((s) => s.replace(/^@/, "").trim()).filter((s) => s.length > 2);
  const missingFrom = (list: string[], b: Batch) => { const a = answered(b); return list.filter((q) => { const ql = q.toLowerCase(); return !a.some((s) => ql.includes(s) || ql.includes(s.split(/\s+/).slice(-1)[0] ?? "\u0000")); }); };
  let todo = PEOPLE;
  for (let round = 0; round < 2 && todo.length; round++) {
    try {
      const l = round === 0 ? lane : lane.replace(PEOPLE.join(" ; "), todo.join(" ; ")).replace(`these ${PEOPLE.length} and`, `these ${todo.length} and`);
      const out = await runClaude({ prompt: (EN ? buildPromptEn : buildPrompt)(todo.length, l, []), allowedTools: ["WebSearch", "WebFetch"], model: MODEL, timeoutMs: CALL_TIMEOUT_MS, noMcp: true });
      const b = extractJson<Batch>(out);
      await handleBatch(b, src);
      todo = missingFrom(todo, b);
      if (todo.length) log(`research left out ${todo.length}: ${todo.map((q) => q.slice(0, 60)).join(" | ")}${round === 0 ? " → asking once more" : " → still missing, check by hand"}`);
    } catch (e) { log(`call failed: ${(e as Error).message.slice(0, 300)}`); break; }
  }
} else {
  // Exclusion list for the prompt: everyone Swedish / on the list / tagged, plus every reject.
  const exclude = [...new Set([
    ...contacts.filter((r) => (EN ? r.market === "en" : r.dream100 || (r.tags ?? []).includes("candidate") || r.country === "Sweden" || r.language === "sv" || ["client", "prospect", "network", "partner"].includes(r.relationship ?? "")))
      .map((r) => (r.full_name ?? "").trim()),
    ...rejects.map((r) => r.name),
  ].filter((s) => s && s.length > 2))];
  const day = LANE ?? new Date().getDay();
  const maxCalls = Math.ceil(N / BATCH) * 2;   // headroom: a lane often yields fewer than asked
  const deadline = Date.now() + 5.5 * 3600_000;  // 01:00 start → done before ~06:30, whatever happens
  for (let call = 0; call < maxCalls && accepted.length < N; call++) {
    if (Date.now() > deadline - CALL_TIMEOUT_MS) { log("time budget reached, stopping"); break; }
    const lanes = SOLO ? LANES_SOLO : EN ? LANES_EN : LANES;
    // --one-lane: every call of this run stays in the lane asked for, so the non-stop runner can score lanes (30 Nov 2026)
    const lane = lanes[(day + (process.argv.includes("--one-lane") ? 0 : call)) % lanes.length];
    const want = Math.min(BATCH, N - accepted.length);
    log(`claude call ${call + 1}/${maxCalls}: want ${want} · lane: ${lane.slice(0, 70)}…`);
    let batch: Batch;
    try {
      const out = await runClaude({
        prompt: (EN ? buildPromptEn : buildPrompt)(want, lane, [...exclude, ...accepted.map((c) => c.full_name), ...newRejects.map((r) => r.name)]),
        allowedTools: ["WebSearch", "WebFetch"], model: MODEL, timeoutMs: CALL_TIMEOUT_MS, noMcp: true,
      });
      batch = extractJson<Batch>(out);
    } catch (e) {
      log(`call failed: ${(e as Error).message.slice(0, 300)}`);
      continue;
    }
    log(`call ${call + 1}: ${batch.qualified?.length ?? 0} proposed, ${batch.rejected?.length ?? 0} rejected by research`);
    await handleBatch(batch, `lane ${(day + call) % lanes.length}`);
  }
}

// ── write rejects + summary ──────────────────────────────────────────────────
if (!DRY && newRejects.length) writeFileSync(REJECTS, JSON.stringify([...rejects.filter((r) => !recheckedNames.has(normName(r.name))), ...newRejects], null, 2) + "\n");
log(`DONE${DRY ? " (dry)" : ""}: ${DRY ? accepted.length + " would insert" : inserted.length + " inserted"}, ${newRejects.length} new rejects${DRY ? " (not written)" : ""}`);
for (const { id, c } of inserted) log(`  + ${c.full_name} | ${c.company ?? ""} | ${c.footage_url} | ${id}`);
if (DRY) for (const c of accepted) log(`  ~ ${c.full_name} | ${c.company ?? ""} | ${c.footage_url}`);
process.exit(0);
