// The Instagram-side Swedish finder (19 Nov 2026).
//
// Why: the web researcher (source.mts, lanes 10 and 11) cannot see Instagram. On 18 Nov it was asked for Swedish coaches with talking reels
// and came back with TV hosts and speaker-agency names (0 of 26, then 0 inserted of 110), because Google shows speakers, not coaches'
// reels. Adam, 18 Nov: a gift "from Instagram or any source", raw talking-head footage with no edit → we make the edit.
//
// So the Instagram facts are measured here, not guessed:
//   1. Apify hashtag scraper (not Adam's account) on Swedish coaching hashtags → the reels' owners.
//   2. Apify profile scraper on the new owners → bio, followers, link in bio, private or not.
//   3. Keep: Swedish, a coaching/selling offer in the bio, 3k–150k followers, not a known card, not a reject, not a woman's name.
//   4. ONE video we can edit is enough (Adam, 19 Nov: "we literally only need 1 video that we can edit"): a plain reel of 35 s – 4 min
//      (igReels, the same check value.mts uses), else a YouTube video of theirs or a podcast they were on, searched by name (yt-dlp, no Apify).
//   The offer in the bio is not a gate when the money shows another way (Adam, 19 Nov: "the most important thing is that they have something
//   to sell, or have a lot of money"): a link in the bio or 20k+ followers goes on to the money check.
//   5. Hand the survivors to `source.mts --people … --ig` with the measured facts, for the money check, the offer and the card.
//
// Usage:
//   npx tsx --env-file=.env.local scripts/dream100/ig-find.mts [--tags "a,b"] [--per-tag 40] [--max 20] [--source]
//   … --seeds [--seed-handles "a,b"] [--per-tag 30]   owners = who our Swedish coaches tag, collab with and mention (not hashtags)
//   … --following [--seed-handles "a,b"] [--per-seed 400]   owners = who the Swedes who said YES follow (T9, 26 Nov 2026); no footage is
//     not a reject here (recognition rule): a man without a video goes on with "no footage" and gets the carousel or words-only gift
//   --no-screen skips the haiku look at the bios
// Without --source it only writes the list (~/Library/Application Support/outreach/ig-find/<date>.json) and prints the --people line.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { runSync } from "@/lib/apify";
import { db } from "@/lib/db";
import { runClaude, extractJson } from "@/lib/claude";
import { igReels, appearances } from "@/lib/worker/value-jobs";
import type { PersonDetail } from "@/lib/people";

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > -1 ? process.argv[i + 1] : undefined; };
const has = (k: string) => process.argv.includes(`--${k}`);

const TAGS = (arg("tags") ?? [
  "affärscoach", "säljcoach", "coachsverige", "mentorskap", "businesscoach", "säljträning", "ledarskapscoach", "mentaltränare",
  "entreprenörskap", "egenföretagare", "företagare", "onlinecoach", "affärsutveckling", "personligutveckling", "livscoach",
].join(",")).split(",").map((t) => t.trim().replace(/^#/, "")).filter(Boolean);
const PER_TAG = Number(arg("per-tag") ?? 40);
const MAX = Number(arg("max") ?? 20);
// --recheck: give the ones turned away for footage or a bare bio (before the 19 Nov loosening) another look
const RECHECK = /plain talking reel|no offer in the bio/;
const OUT_DIR = path.join(os.homedir(), "Library", "Application Support", "outreach", "ig-find");
const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Makassar" });
const log = (l: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${l}`);

// Women's first names (ICP = male coaches, [[feedback_icp_coaches_no_womens_niches]]). Unknown names pass; the researcher checks gender.
const WOMEN = new Set(("anna maria eva karin sara sofia emma elin ida julia hanna johanna linda malin camilla jessica caroline cecilia frida lisa "
  + "helena louise emelie josefin therese sandra jenny annika ulrika petra susanne ann åsa lena kristina katarina madeleine matilda moa "
  + "amanda alexandra jennifer nathalie rebecca victoria wilma ebba alva klara agnes elsa stina tove mikaela diana hanan erma "
  + "elisabeth monica marie maja linn lotta pia anneli charlotte jeanette sanna tina yvonne gabriella fanny isabella nina olivia "
  + "lina natalie natalia clara mia kendra jessie emilia felicia evelina sofie amelia my ellen saga tilda irene").split(" "));

// Swedish, and selling something a coach sells. Bio words, not hashtags.
const NORDIC_NOT_SV = /[øæ]|\b(meg|jeg|ikke|bedrifter|hjelper)\b/i;   // Norwegian/Danish (Reid Norberg, 19 Nov: "Bedrifter kommer til meg")
const SWEDISH = /[åäö]|\b(och|jag|för|med|hjälper|företag|din|ditt|dig|boka|samtal|kostnadsfritt|utbildning|föreläs)/i;
const OFFER = /coach|mentor|boka|ansök|samtal|program|utbildning|kurs|föreläs|rådgiv|tränare|konsult|sälj|ledarskap|akademi|academy|masterclass|1:1|webinar/i;
const NOT_A_PERSON = /\b(ab|byrå|agency|science park|startup|kommun|förening|organisation|magasin|podd|podcast|shop|butik|design|fashion|studio|gård)\b|organisation/i;
// the handle often carries the first name when the display name is a slogan ("Rally Coach Keynote Speaker" = @jeanette.fi_…)
const handleFirst = (u: string) => u.split(/[._\d]/)[0].toLowerCase();

type Owner = { username: string; fullName: string; tags: Set<string>; reels: number };
type Profile = { username: string; fullName?: string; biography?: string; followersCount?: number; externalUrl?: string; private?: boolean; verified?: boolean; businessCategoryName?: string };

// ── 1. owners: from the hashtags, or (--seeds) from the people our Swedish coaches tag and work with ─────────
// --seeds (19 Nov evening): hashtags surface small, female, hobby accounts; the money coaches don't tag. The people a Swedish coach on
// our list tags, collaborates with (coauthor) or names in a caption are peers: podcast hosts, guests, partners, the same circle.
// Seeds = every Swedish card with an Instagram handle that we chose and messaged (value_plan status set), plus --seed-handles.
const owners = new Map<string, Owner>();
const addOwner = (u0: unknown, fullName: unknown, tag: string, video: boolean) => {
  const u = String(u0 ?? "").replace(/^@/, "").toLowerCase(); if (!u) return;
  const o = owners.get(u) ?? { username: u, fullName: String(fullName ?? ""), tags: new Set<string>(), reels: 0 };
  if (!o.fullName && fullName) o.fullName = String(fullName);
  o.tags.add(tag); if (video) o.reels++;
  owners.set(u, o);
};
// --following (T9, 26 Nov 2026): four list sources read 104 Swedes on 26 Nov and 1 passed. The Swedish yeses (Tage, Henrik, Isak, Patrik,
// Centreco) were IG coaches picked by hand; the accounts THEY follow are their circle (peers, mentors, the coaches they watch).
// Instagram's "similar accounts" needs a login; the following list does not (louisdeconinck~instagram-following-scraper, no cookies).
// An account followed by 2+ yeses ranks first.
const YES_SEEDS = ["handle-6ad9e", "handle-64bed", "handle-c790a", "handle-0b41d", "site-3a2f.example"];
const FOLLOWING = has("following");
if (FOLLOWING) {
  const seeds = [...new Set([...YES_SEEDS, ...(arg("seed-handles") ?? "").split(",")].map((h) => h.trim().replace(/^@/, "").toLowerCase()).filter(Boolean))];
  const PER_SEED = Number(arg("per-seed") ?? 400);
  for (const h of seeds) {
    try {
      const items = await runSync<Record<string, any>>("louisdeconinck~instagram-following-scraper", { usernames: [h], maxItems: PER_SEED });
      for (const x of items) if (!x.is_private && !seeds.includes(String(x.username ?? "").toLowerCase())) addOwner(x.username, x.full_name, `@${h}`, false);
      log(`following of @${h}: ${items.length} accounts, ${owners.size} owners so far`);
    } catch (e) { log(`following of @${h}: failed (${(e as Error).message.slice(0, 160)})`); }
  }
} else if (has("seeds")) {
  const seeds = new Set<string>((arg("seed-handles") ?? "").split(",").map((h) => h.trim().replace(/^@/, "").toLowerCase()).filter(Boolean));
  const { data } = await db.from("contacts").select("instagram_handle,vp:value_plan->>status").eq("market", "sv").not("instagram_handle", "is", null);
  for (const r of data ?? []) if ((r as { vp?: string | null }).vp) seeds.add(String(r.instagram_handle).replace(/^@/, "").toLowerCase());
  const list = [...seeds].filter((h) => h !== "bjoornventures");
  log(`seeds: ${list.length} Swedish coaches on the list (+ --seed-handles), last ${PER_TAG} posts each`);
  for (let i = 0; i < list.length; i += 10) {
    const batch = list.slice(i, i + 10);
    try {
      const items = await runSync<Record<string, any>>("apify~instagram-scraper", { directUrls: batch.map((h) => `https://www.instagram.com/${h}/`), resultsType: "posts", resultsLimit: PER_TAG, addParentData: false });
      for (const x of items) {
        const by = String(x.ownerUsername ?? "").toLowerCase(), tag = `@${by}`;
        if (by && !seeds.has(by)) addOwner(by, x.ownerFullName, tag, x.type === "Video");   // a collab post shows up under its other owner
        for (const t of [...(x.taggedUsers ?? []), ...(x.coauthorProducers ?? [])]) if (!seeds.has(String(t.username ?? "").toLowerCase())) addOwner(t.username, t.full_name, tag, false);
        for (const m of x.mentions ?? []) if (!seeds.has(String(m).toLowerCase())) addOwner(m, "", tag, false);
      }
      log(`seeds ${i + 1}-${i + batch.length}: ${items.length} posts, ${owners.size} owners so far`);
    } catch (e) { log(`seeds ${i + 1}-${i + batch.length}: failed (${(e as Error).message.slice(0, 160)})`); }
  }
} else for (const tag of TAGS) {
  try {
    const items = await runSync<Record<string, any>>("apify~instagram-hashtag-scraper", { hashtags: [tag], resultsType: "reels", resultsLimit: PER_TAG });
    for (const x of items) addOwner(x.ownerUsername, x.ownerFullName, tag, x.type === "Video");
    log(`#${tag}: ${items.length} posts, ${owners.size} owners so far`);
  } catch (e) { log(`#${tag}: failed (${(e as Error).message.slice(0, 160)})`); }
}

// ── 2. drop who we know: cards (by handle and name) and rejects ───────────────────────────────────
const known = new Set<string>(), knownNames = new Set<string>();
for (let from = 0; ; from += 1000) {
  const { data } = await db.from("contacts").select("full_name,instagram_handle").range(from, from + 999);
  for (const r of data ?? []) { if (r.instagram_handle) known.add(String(r.instagram_handle).replace(/^@/, "").toLowerCase()); if (r.full_name) knownNames.add(String(r.full_name).toLowerCase().trim()); }
  if (!data || data.length < 1000) break;
}
const rejects = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "rejects.json"), "utf8")) as { name: string }[];
// "Simon Vance (Coach Midas)": the researcher adds the brand in brackets; match on the name alone (19 Nov: Midas went the whole way and was dropped there)
for (const r of rejects) knownNames.add(r.name.replace(/\s*\(.*?\)\s*/g, " ").toLowerCase().trim());
const seenFile = path.join(OUT_DIR, "seen.json");
let seen: Record<string, string> = {}; try { seen = JSON.parse(fs.readFileSync(seenFile, "utf8")); } catch { /* first run */ }
if (has("recheck")) for (const [u, v] of Object.entries(seen)) if (RECHECK.test(v)) delete seen[u];

const firstName = (n: string) => n.replace(/[^\p{L}\s-]/gu, " ").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
const nameOnly = (n: string) => n.split(/[|•\-–—,]/)[0].replace(/[^\p{L}\s]/gu, " ").replace(/\s+/g, " ").trim();
const fresh = [...owners.values()].filter((o) => !known.has(o.username) && !seen[o.username] && !knownNames.has(nameOnly(o.fullName).toLowerCase()) && !WOMEN.has(firstName(o.fullName)) && !NOT_A_PERSON.test(o.fullName));
if (FOLLOWING) { fresh.sort((a, b) => b.tags.size - a.tags.size); fresh.splice(Number(arg("profiles") ?? 400)); }
log(`${owners.size} owners, ${fresh.length} new and not ruled out by name`);
if (!fresh.length) process.exit(0);

// ── 3. profiles ───────────────────────────────────────────────────────────────────────────────────
const profiles = await runSync<Profile>("apify~instagram-profile-scraper", { usernames: fresh.map((o) => o.username) });
const why: Record<string, string> = {};
const keep: Profile[] = profiles.filter((p) => {
  const u = p.username?.toLowerCase(); if (!u) return false;
  const f = p.followersCount ?? 0, bio = `${p.fullName ?? ""} ${p.biography ?? ""}`;
  const no = p.private ? "private" : f < 3000 ? `${f} followers` : f > 150_000 ? `${f} followers` : !SWEDISH.test(bio) || NORDIC_NOT_SV.test(bio) ? "bio not Swedish"
    : !OFFER.test(bio) && !p.externalUrl && f < 20_000 ? "no offer in the bio" : WOMEN.has(firstName(p.fullName ?? "")) || WOMEN.has(handleFirst(u)) ? "woman's name" : NOT_A_PERSON.test(p.fullName ?? "") ? "a company, not a person" : null;
  if (no) why[u] = no;
  return !no;
}).sort((a, b) => (b.followersCount ?? 0) - (a.followersCount ?? 0));
log(`${profiles.length} profiles read, ${keep.length} pass bio/followers`);

// ── 3b. a cheap look at the bios before the slow reel downloads (~40 s a profile): one man, under his own name, selling something.
// 19 Nov 04:10 run: of 15 with a video, 7 were women and 5 not a person; the regexes can't read "Coach & mamma till tre" or a shop's slogan.
if (keep.length && !has("no-screen")) {
  try {
    const lines = keep.map((p, i) => `${i}. @${p.username} | ${p.fullName ?? ""} | ${p.followersCount} followers | ${p.businessCategoryName ?? ""} | link: ${p.externalUrl ?? "none"} | bio: ${(p.biography ?? "").replace(/\s+/g, " ").slice(0, 300)}`);
    const prompt = `Swedish Instagram accounts. For each, decide if it is ONE MAN under his own name (not a woman, not a couple, not a company, shop, podcast, club, gym chain or media page) who SELLS something a coach, mentor, trainer, consultant, speaker or expert sells to adults (coaching, a course, a program, consulting, talks, a service under his name). Hobby, employees, athletes, influencers with nothing of their own to sell: no. When the bio is unclear but it could be a man selling his own service, say yes.\nReturn JSON only: {"keep":[index,...],"no":{"index":"short reason"}}.\n\n${lines.join("\n")}`;
    const j = extractJson<{ keep?: number[]; no?: Record<string, string> }>(await runClaude({ prompt, model: "haiku", noMcp: true, timeoutMs: 120_000, label: "ig-find-screen" } as Parameters<typeof runClaude>[0]));
    const ok = new Set(j.keep ?? []);
    const before = keep.length;
    for (let i = keep.length - 1; i >= 0; i--) if (!ok.has(i)) { why[keep[i].username.toLowerCase()] = `bio screen: ${j.no?.[String(i)] ?? "not one man selling his own service"}`; keep.splice(i, 1); }
    log(`bio screen: ${keep.length} of ${before} look like one man selling his own service`);
  } catch (e) { log(`bio screen failed, all go on (${(e as Error).message.slice(0, 120)})`); }
}

// ── 4. plain talking reels (the same check as the gift video) ────────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ig-find-"));
const found: { username: string; name: string; followers: number; bio: string; link: string | null; reels: { link: string; duration: number; views: number | null }[]; youtube?: { url: string; title: string; duration: number | null }[] }[] = [];
for (const p of keep) {
  if (found.length >= MAX) break;
  const u = p.username.toLowerCase();
  try {
    const name = nameOnly(p.fullName ?? u) || u;
    const reels = await igReels({ instagram_handle: u } as unknown as PersonDetail, path.join(tmp, u), (l) => log(`  @${u}: ${l}`), 2);
    // no plain reel: their own YouTube or a podcast they were on (needs a first and last name to search)
    const yt = reels.length ? [] : (await appearances({ full_name: name, market: "sv" } as unknown as PersonDetail, (l) => log(`  @${u}: ${l}`))).slice(0, 2);
    if (!reels.length && !yt.length && !FOLLOWING) { why[u] = "no video to edit (0 plain reels, nothing on YouTube under the name)"; continue; }
    found.push({ username: u, name, followers: p.followersCount ?? 0, bio: (p.biography ?? "").replace(/\s+/g, " ").slice(0, 220), link: p.externalUrl ?? null,
      reels: reels.map((r) => ({ link: r.ig!.link, duration: r.duration ?? 0, views: r.views })), youtube: yt.map((v) => ({ url: v.url, title: v.title, duration: v.duration })) });
    log(`✓ @${u} ${p.followersCount} followers, ${reels.length ? `${reels.length} plain reel(s)` : yt.length ? `YouTube: ${yt[0].title}` : "no footage (carousel or words-only gift)"}`);
  } catch (e) { why[u] = `reel check failed: ${(e as Error).message.slice(0, 80)}`; }
}
fs.rmSync(tmp, { recursive: true, force: true });

// ── 5. write it down, and hand on ─────────────────────────────────────────────────────────────────
fs.mkdirSync(OUT_DIR, { recursive: true });
const at = new Date().toISOString();
for (const o of fresh) seen[o.username] = `${at.slice(0, 10)} ${found.some((f) => f.username === o.username) ? "handed on" : why[o.username] ?? "no profile"}`;
fs.writeFileSync(seenFile, JSON.stringify(seen, null, 1));
fs.writeFileSync(path.join(OUT_DIR, `${day}${FOLLOWING ? "-following" : has("seeds") ? "-seeds" : ""}.json`), JSON.stringify({ at, tags: TAGS, owners: owners.size, fresh: fresh.length, found, why }, null, 1));
const people = found.map((f) => `${f.name} (https://www.instagram.com/${f.username}/, ${f.followers} followers, bio: "${f.bio.replace(/[;"]/g, ",")}", link in bio: ${f.link ?? "none"}, ${f.reels.length ? `plain talking reels: ${f.reels.map((r) => `${r.link} (${r.duration}s)`).join(" and ")}` : !f.youtube?.length ? "no footage found: no footage is not a reject (recognition rule), the gift is a carousel or words only" : `no plain reel, footage on YouTube (check it is him talking): ${f.youtube!.map((v) => `${v.url} "${v.title.replace(/[;"]/g, ",")}"`).join(" and ")}`}${OFFER.test(f.bio) ? "" : ", no offer in the bio: judge on the money"})`);
log(`${found.length} Swedish Instagram coaches with a video to edit → ${path.join(OUT_DIR, `${day}${FOLLOWING ? "-following" : has("seeds") ? "-seeds" : ""}.json`)}`);
for (const p of people) console.log("  " + p);
if (has("source") && people.length) {
  log("handing them to source.mts --people --ig (the money check, the offer, the card)");
  const r = spawnSync("npx", ["tsx", "--env-file=.env.local", "scripts/dream100/source.mts", "--people", people.join("; "), "--ig"], { cwd: process.cwd(), stdio: "inherit", timeout: 90 * 60_000 });
  process.exit(r.status ?? 1);
}
