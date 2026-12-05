// The YouTube-side English solo finder (19 Nov 2026).
//
// Why: the English solo test (source.mts --market en --solo) asks the web researcher to find one man under his own name, 5K–50K followers,
// who answers his own messages. Two runs on 19 Nov gave 2 cards out of 318 people looked at (Owen Ljung, Emil Yates): the lanes hand
// it agencies, franchises, co-owned brands and local trade firms, and it spends its searches turning them away.
//
// So the first facts are measured here, like ig-find.mts does for Instagram:
//   1. Apify YouTube search (streamers~youtube-scraper, not Adam's account) on coaching queries → long videos (≥ 4 min) and their channels.
//   2. Keep a channel with 5K–50K subscribers whose video descriptions sell something of his own (a call, an application, a program,
//      a Skool, coaching): a solo coach links his own calendar.
//   3. Drop known cards (by YouTube URL and name), English rejects, women's first names, and names that read as a company.
//   4. Hand the survivors to `source.mts --market en --solo --people … --yt` with the measured facts (channel, subscribers, the video as
//      footage_url), for the money check, the solo check and the card.
//
// Usage:
//   npx tsx --env-file=.env.local scripts/dream100/yt-find.mts [--queries "a|b"] [--per 25] [--max 15] [--source]
// Without --source it only writes the list (~/Library/Application Support/outreach/yt-find/<date>.json) and prints the --people line.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { runSync } from "@/lib/apify";
import { db } from "@/lib/db";

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > -1 ? process.argv[i + 1] : undefined; };
const has = (k: string) => process.argv.includes(`--${k}`);

// what a solo coach who sells to men talks about on camera (the Swedes who said yes: sales, business, mindset, money, fitness, trades)
const QUERIES = (arg("queries") ?? [
  "how I got my first high ticket coaching client", "business coach for service business owners", "sales coaching tips for closers",
  "coaching for men mindset discipline", "online fitness coach for men business", "how to scale a coaching business to 10k a month",
  "real estate investing mentor for beginners", "trading mentor my students", "copywriting coach how to land clients",
  "contractor business coach", "how to get more clients as a consultant", "dating coach for men",
].join("|")).split("|").map((q) => q.trim()).filter(Boolean);
const PER = Number(arg("per") ?? 25);
const MAX = Number(arg("max") ?? 15);
const SUBS = [5_000, 50_000]; // the solo test's own window in source.mts (19 Nov: Niklas Lowe 4K, Erik Dahlberg 3.9K were turned away there)
const OUT_DIR = path.join(os.homedir(), "Library", "Application Support", "outreach", "yt-find");
const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Makassar" });
const log = (l: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${l}`);

// ICP = male coaches ([[feedback_icp_coaches_no_womens_niches]]). Unknown names pass; the researcher checks gender.
const WOMEN = new Set(("mary patricia jennifer linda elizabeth barbara susan jessica sarah karen lisa nancy betty margaret sandra ashley kimberly emily donna michelle "
  + "carol amanda dorothy melissa deborah stephanie rebecca sharon laura cynthia kathleen amy angela shirley anna brenda pamela emma nicole helen samantha katherine "
  + "christine debra rachel carolyn janet catherine maria heather diane ruth julie olivia joyce virginia victoria kelly lauren christina joan evelyn judith megan "
  + "andrea cheryl hannah jacqueline martha gloria teresa ann sara madison frances kathryn janice jean abigail alice judy sophia grace denise amber doris marilyn "
  + "danielle beverly isabella theresa diana natalie brittany charlotte marie kayla alexis lori kristen jessie fabi josefine jess kate katie chloe zoe ella mia "
  + "ava leah tiffany vanessa erin tara holly jenna kristin courtney monica brooke whitney alexandra caroline naomi jade gabrielle lucy molly bianca tanya nina "
  + "kendall lattice luisa louisa bernadette krista kristy kirsty christy marissa melanie jodie becky claire ellie gemma sophie hayley stacey kelsey taylor lindsay alyssa jasmine alani").split(" "));
const NOT_A_PERSON = /\b(llc|inc|ltd|agency|academy|association|institute|group|media|podcast|show|network|official tv|university|school|magazine|news|team|club|hq)\b/i;
// a solo coach sells his own thing in the description
const OFFER = /calendly\.com|book (a|your)( free)? call|apply (here|now|for)|application|strategy call|discovery call|coaching|mentorship|work with me|skool\.com|my program|1[:-]1|one[- ]on[- ]one|accelerator|mastermind/i;
const secs = (d: unknown): number => { const p = String(d ?? "").split(":").map(Number); return p.some(isNaN) ? 0 : p.reduce((a, b) => a * 60 + b, 0); };
const firstName = (n: string) => n.replace(/[^\p{L}\s-]/gu, " ").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
// "Life Coaching with Krista Kathleen", "I AM Builders with Grant Vance": the person is after "with"
const nameOnly = (n: string) => n.replace(/^.*\bwith\s+/i, "").split(/[|•\-–—,]/)[0].replace(/[^\p{L}\s.]/gu, " ").replace(/\s+/g, " ").trim();
const chanKey = (u: string) => u.toLowerCase().replace(/^https?:\/\/(www\.|m\.)?/, "").replace(/\/+$/, "").replace(/\/(videos|featured|about)$/, "");

// ── 1. search → videos → channels ────────────────────────────────────────────────────────────────
type Video = { url: string; title: string; duration: number; views: number; date: string; text: string };
type Channel = { url: string; name: string; subs: number; videos: Video[]; queries: Set<string> };
const channels = new Map<string, Channel>();
for (const q of QUERIES) {
  try {
    const items = await runSync<Record<string, any>>("streamers~youtube-scraper", { searchQueries: [q], maxResults: PER, maxResultsShorts: 0, maxResultStreams: 0 });
    for (const x of items) {
      if (!x.channelUrl || x.type && x.type !== "video") continue;
      const k = chanKey(String(x.channelUrl));
      const c = channels.get(k) ?? { url: String(x.channelUrl), name: String(x.channelName ?? ""), subs: Number(x.numberOfSubscribers ?? 0), videos: [], queries: new Set<string>() };
      c.queries.add(q);
      c.videos.push({ url: String(x.url), title: String(x.title ?? ""), duration: secs(x.duration), views: Number(x.viewCount ?? 0), date: String(x.date ?? "").slice(0, 10), text: String(x.text ?? "") + " " + (Array.isArray(x.descriptionLinks) ? x.descriptionLinks.map((l: { url?: string }) => l.url ?? "").join(" ") : "") });
      channels.set(k, c);
    }
    log(`"${q}": ${items.length} videos, ${channels.size} channels so far`);
  } catch (e) { log(`"${q}": failed (${(e as Error).message.slice(0, 160)})`); }
}

// ── 2. drop who we know: cards (YouTube URL, name), English rejects, earlier runs ──────────────────
const knownUrls = new Set<string>(), knownNames = new Set<string>();
for (let from = 0; ; from += 1000) {
  const { data } = await db.from("contacts").select("full_name,youtube_url").range(from, from + 999);
  for (const r of data ?? []) { if (r.youtube_url) knownUrls.add(chanKey(String(r.youtube_url))); if (r.full_name) knownNames.add(nameOnly(String(r.full_name)).toLowerCase()); }
  if (!data || data.length < 1000) break;
}
for (const f of ["rejects.en.json", "rejects.json"]) {
  try { for (const r of JSON.parse(fs.readFileSync(path.join(import.meta.dirname, f), "utf8")) as { name: string }[]) knownNames.add(nameOnly(r.name).toLowerCase()); } catch { /* none yet */ }
}
const seenFile = path.join(OUT_DIR, "seen.json");
let seen: Record<string, string> = {}; try { seen = JSON.parse(fs.readFileSync(seenFile, "utf8")); } catch { /* first run */ }

// ── 3. the measured gates ─────────────────────────────────────────────────────────────────────────
const why: Record<string, string> = {};
const found: { channel: string; name: string; subs: number; video: Video; offer: string }[] = [];
const ranked = [...channels.entries()].sort((a, b) => b[1].queries.size - a[1].queries.size || b[1].subs - a[1].subs);
for (const [k, c] of ranked) {
  if (seen[k]) continue;
  const name = nameOnly(c.name) || c.name;
  const long = c.videos.filter((v) => v.duration >= 240 && v.duration <= 3 * 3600).sort((a, b) => b.views - a.views);
  const offer = c.videos.map((v) => v.text.match(OFFER)?.[0]).find(Boolean);
  const no = knownUrls.has(k) ? "already a card" : knownNames.has(name.toLowerCase()) ? "already a card or a reject (name)"
    : c.subs < SUBS[0] || c.subs > SUBS[1] ? `${c.subs} subscribers` : WOMEN.has(firstName(name)) ? "woman's name"
    : NOT_A_PERSON.test(c.name) ? "a company or show, not a person" : !long.length ? "no long video of his" : !offer ? "nothing of his own sold in the descriptions" : null;
  if (no) { why[k] = no; continue; }
  if (found.length < MAX) found.push({ channel: c.url, name, subs: c.subs, video: long[0], offer: offer! });
  else why[k] = "over --max this run";
}
log(`${channels.size} channels, ${found.length} small solo coaches with a long video and an offer`);

// ── 4. write it down, and hand on ─────────────────────────────────────────────────────────────────
fs.mkdirSync(OUT_DIR, { recursive: true });
const at = new Date().toISOString();
// "over --max" is not remembered: those come back next run
for (const [k] of channels) if (why[k] !== "over --max this run" && !(k in seen)) seen[k] = `${at.slice(0, 10)} ${found.some((f) => chanKey(f.channel) === k) ? "handed on" : why[k] ?? "?"}`;
if (!has("dry")) fs.writeFileSync(seenFile, JSON.stringify(seen, null, 1));
fs.writeFileSync(path.join(OUT_DIR, `${day}.json`), JSON.stringify({ at, queries: QUERIES, channels: channels.size, found, why }, null, 1));
const clean = (s: string) => s.replace(/[;"]/g, ",");
const people = found.map((f) => `${clean(f.name)} (YouTube ${f.channel}, ${f.subs} subscribers, footage: ${f.video.url} "${clean(f.video.title)}" ${Math.round(f.video.duration / 60)} min, his description sells: "${clean(f.offer)}")`);
for (const p of people) console.log("  " + p);
if (has("source") && people.length) {
  log("handing them to source.mts --market en --solo --people --yt (the money check, the solo check, the card)");
  const r = spawnSync("npx", ["tsx", "--env-file=.env.local", "scripts/dream100/source.mts", "--market", "en", "--solo", "--people", people.join("; "), "--yt"], { cwd: process.cwd(), stdio: "inherit", timeout: 120 * 60_000 });
  process.exit(r.status ?? 1);
}
