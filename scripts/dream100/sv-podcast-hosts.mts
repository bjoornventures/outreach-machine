// SWEDISH PODCAST HOSTS (test T22, 29 Nov 2026): the men who RUN a Swedish podcast and sell under their own name.
//
// Twelve Swedish pools were tried 25-28 Nov (audio and video GUESTS, speakers' bureau, Meta ads, hitta.se, FB groups, the yeses' circle, hub lists):
// ~1 % passed. Guests turned out to be executives, consultants and employees. A HOST has the recognition already (his own show, an audience
// that comes back) and a man who runs a coaching, mentorship or course business often hosts a show to sell it. The video-channel hosts
// were read before (harvest.mts host pass, YouTube only); audio-only hosts never were. This reads Apple's podcast search (country se), keeps
// Swedish shows with an episode in the last 120 days, reads each feed's owner, author and description, and asks haiku which shows are ONE
// man's own show where he sells something under his own name. Names already in the hub, rejected before, or read by the harvester are dropped.
// `source.mts --people "Name (show); ..." --tag t22-hosts` then runs the usual Swedish checks (man, recognition, sells, 1 MSEK).
//
//   npx tsx scripts/dream100/sv-podcast-hosts.mts             # refresh the list, print the best 40
//   npx tsx scripts/dream100/sv-podcast-hosts.mts --pick 20   # 20 unchecked names as "Name (show)", '; '-joined for --people
//   flags: --dry (write nothing)

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const { loadEnv } = await import("../_env.mjs");
loadEnv();
const { db } = await import("../../lib/db");
const { runClaude, extractJson } = await import("../../lib/claude");

const argv = process.argv.slice(2);
const opt = (n: string) => { const i = argv.indexOf(`--${n}`); return i !== -1 ? argv[i + 1] : undefined; };
const DRY = argv.includes("--dry");
const PICK = opt("pick") ? Number(opt("pick")) : null;
const OUT = join(import.meta.dirname, "sv-podcast-hosts.json");
const log = (m: string) => console.log(`[${new Date().toISOString().slice(0, 19)}] ${m}`);

type Host = { name: string; show: string; feed: string; episodes: number; last: string; kind: string; fit: number; why: string; checked_at?: string | null };

const normName = (s: string | null | undefined) =>
  (s ?? "").replace(/\(.*?\)/g, " ").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z\s-]/g, " ").replace(/\s+/g, " ").trim();

async function knownNames(): Promise<Set<string>> {
  const known = new Set<string>();
  for (let from = 0; ; from += 1000) {
    let data: { full_name: string | null }[] | null = null;
    for (let t = 0; ; t++) {
      const r = await db.from("contacts").select("full_name").range(from, from + 999);
      if (!r.error) { data = r.data; break; }
      if (t >= 4) throw new Error(r.error.message);
      await new Promise((ok) => setTimeout(ok, 5000 * (t + 1)));
    }
    for (const r of data ?? []) { const n = normName(r.full_name); if (n.includes(" ")) known.add(n); }
    if ((data ?? []).length < 1000) break;
  }
  for (const f of ["rejects.json", "harvest.sv.json"]) {
    const p = join(import.meta.dirname, f);
    if (!existsSync(p)) continue;
    for (const r of JSON.parse(readFileSync(p, "utf8")) as { name: string; status?: string }[]) {
      if (f === "harvest.sv.json" && r.status === "new") continue;   // the harvester's unchecked names are still fair game
      const n = normName(r.name); if (n.includes(" ")) known.add(n);
    }
  }
  return known;
}

const read = (): Host[] => (existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : []);

if (PICK) {
  const known = await knownNames();
  const list = read().filter((h) => !h.checked_at && !known.has(normName(h.name)) && h.fit >= 2).sort((a, b) => b.fit - a.fit || b.episodes - a.episodes).slice(0, PICK);
  console.log(list.map((h) => `${h.name} (${h.show.replace(/[;()]/g, " ").trim()})`).join("; "));
  process.exit(0);
}

const TERMS = ["entreprenör", "företagare", "framgång", "ledarskap", "försäljning", "sälj", "mindset", "personlig utveckling", "hälsa", "träning",
  "pengar", "investera", "aktier", "fastigheter", "e-handel", "affärer", "coach", "coaching", "karriär", "motivation", "mental träning", "kost",
  "näringsliv", "marknadsföring", "personligt varumärke", "frihet", "relationer", "män", "manlighet", "terapi", "stress", "sömn", "löpning",
  "styrketräning", "ekonomi", "privatekonomi", "startup", "eget företag", "mentor", "kommunikation", "retorik", "självledarskap", "välmående",
  "biohacking", "nutrition", "säljpodd", "företagspodd", "ledarskapspodd", "hälsopodd", "affärspodd"];
const known = await knownNames();
type Show = { name: string; feed: string; artist: string };
const shows = new Map<string, Show>();
for (const term of TERMS) {
  try {
    const r = await fetch(`https://itunes.apple.com/search?media=podcast&entity=podcast&country=se&limit=50&term=${encodeURIComponent(term)}`, { signal: AbortSignal.timeout(20_000) });
    const j = (await r.json()) as { results?: { collectionName?: string; feedUrl?: string; primaryGenreName?: string; artistName?: string }[] };
    for (const x of j.results ?? []) {
      if (!x.feedUrl || !x.collectionName) continue;
      if (/comedy|humor|true crime|fiction|kids|barn|music|musik|religion|tv & film|history/i.test(x.primaryGenreName ?? "")) continue;
      if (!shows.has(x.feedUrl)) shows.set(x.feedUrl, { name: x.collectionName, feed: x.feedUrl, artist: x.artistName ?? "" });
    }
    await new Promise((ok) => setTimeout(ok, 3200));
  } catch (e) { await new Promise((ok) => setTimeout(ok, 3200)); log(`search "${term}" failed (${(e as Error).message.slice(0, 80)})`); }
}
log(`${shows.size} shows`);

const unx = (t: string) => t.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&apos;|&#8217;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
type Card = { show: string; feed: string; artist: string; owner: string; author: string; about: string; episodes: number; last: string; titles: string[] };
const cards: Card[] = [];
const list = [...shows.values()];
for (let s = 0; s < list.length; s += 10) {
  const got = await Promise.all(list.slice(s, s + 10).map(async (show): Promise<Card | null> => {
    try {
      const r = await fetch(show.feed, { signal: AbortSignal.timeout(25_000) });
      const xml = await r.text();
      const head = xml.split(/<item[\s>]/i)[0] ?? "";
      const items = xml.split(/<item[\s>]/i).slice(1);
      const titles = items.slice(0, 8).map((it) => unx(it.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "")).filter(Boolean);
      const lang = head.match(/<language>([^<]+)<\/language>/i)?.[1]?.toLowerCase() ?? "";
      // Swedish by the feed's own word, or by å in the titles (German shares ä and ö: 29 Nov 2026, 3 of the first 6 hosts were German)
      if (lang && !lang.startsWith("sv")) return null;
      if (!lang && titles.filter((t) => /å/i.test(t)).length < Math.max(1, titles.length / 4)) return null;
      const last = Date.parse(items[0]?.match(/<pubDate>([^<]+)<\/pubDate>/i)?.[1] ?? "");
      if (!last || Date.now() - last > 120 * 864e5) return null;   // a show that stopped is not his shop window any more
      return {
        show: show.name, feed: show.feed, artist: show.artist, episodes: items.length, last: new Date(last).toISOString().slice(0, 10), titles,
        owner: unx(head.match(/<itunes:owner>[\s\S]*?<itunes:name>([\s\S]*?)<\/itunes:name>/i)?.[1] ?? ""),
        author: unx(head.match(/<itunes:author>([\s\S]*?)<\/itunes:author>/i)?.[1] ?? ""),
        about: unx(head.match(/<description>([\s\S]*?)<\/description>/i)?.[1] ?? head.match(/<itunes:summary>([\s\S]*?)<\/itunes:summary>/i)?.[1] ?? "").slice(0, 600),
      };
    } catch { return null; }
  }));
  for (const g of got) if (g) cards.push(g);
}
log(`${cards.length} live Swedish shows`);

const have = new Map(read().map((h) => [normName(h.name), h]));
const fresh: Host[] = [];
const chunks: Card[][] = [];
for (let s = 0; s < cards.length; s += 25) chunks.push(cards.slice(s, s + 25));
let done = 0, raw = 0, dropped = 0;
const readChunk = async (chunk: Card[]) => {
  const prompt = `Below are Swedish podcasts: show name, Apple artist, feed owner and author, the show's own description, and recent episode titles.
For each show decide: is it ONE MAN's own show (he hosts it alone or is clearly the main host, it is his name or his brand), and does the description or the titles show that HE sells something under his own name: coaching, mentorship, a program, a course, a paid community, talks/föreläsningar, a book with a program, consulting he fronts himself?
Leave out: shows run by a media company, a bank, a big brand, a union, a public body, a school; shows with two or more equal hosts; any show where the main host may be a woman (judge from the first name); comedy and entertainment shows; journalists.
fit: 3 = one man's own show AND he clearly sells coaching/program/course/talks under his own name; 2 = one man's own show and he plausibly sells something of his own (entrepreneur, author, expert); 1 = unclear; 0 = not a fit.
Return only shows with fit 2 or 3, with the host's FULL name (first and last). If the full name is not in the text, leave the show out.

${chunk.map((c, n) => `#${n} | ${c.show} | artist: ${c.artist} | owner: ${c.owner} | author: ${c.author} | ${c.episodes} episodes, last ${c.last}\n   about: ${c.about}\n   titles: ${c.titles.slice(0, 5).join(" / ").slice(0, 400)}`).join("\n")}

Return JSON {"hosts":[{"i":0,"name":"First Last","kind":"coach|mentor|speaker|author|entrepreneur|expert|pt","fit":3,"why":"what he sells, few words"}]}`;
  try {
    const j = extractJson(await runClaude({ prompt, model: "haiku", noMcp: true, timeoutMs: 180_000, label: "sv-podcast-hosts" })) as { hosts?: { i: number; name: string; kind?: string; fit: number; why?: string }[] } | null;
    raw += (j?.hosts ?? []).length;
    for (const h of j?.hosts ?? []) {
      const c = chunk[h?.i]; const n = normName(h?.name);
      if (c && n.includes(" ") && known.has(n)) dropped++;
      if (!c || !n.includes(" ") || known.has(n) || have.has(n) || fresh.some((f) => normName(f.name) === n)) continue;
      if (Number(h.fit) < 2) continue;
      fresh.push({ name: h.name.trim(), show: c.show, feed: c.feed, episodes: c.episodes, last: c.last, kind: String(h.kind ?? ""), fit: Number(h.fit), why: String(h.why ?? "").slice(0, 120), checked_at: null });
    }
  } catch (e) { log(`  a batch failed (${(e as Error).message.slice(0, 120)})`); }
  done++;
  log(`  ${done}/${chunks.length} batches read, ${raw} hosts named, ${dropped} already known, ${fresh.length} new`);
  if (!DRY) writeFileSync(OUT, JSON.stringify([...have.values(), ...fresh], null, 1) + "\n");
};
for (let k = 0; k < chunks.length; k += 4) await Promise.all(chunks.slice(k, k + 4).map(readChunk));
if (!DRY) writeFileSync(OUT, JSON.stringify([...have.values(), ...fresh], null, 1) + "\n");
log(`DONE: ${fresh.length} new hosts (${fresh.filter((h) => h.fit === 3).length} clearly sell under their own name)`);
for (const h of fresh.sort((a, b) => b.fit - a.fit).slice(0, 40)) console.log(`  ${h.fit} ${h.name} | ${h.kind} | ${h.show} | ${h.episodes} ep, last ${h.last} | ${h.why}`);
process.exit(0);
