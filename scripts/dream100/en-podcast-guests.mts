// ENGLISH PODCAST GUESTS (test T3, 28 Nov 2026): the English market under the recognition rule.
//
// English sits at 1 % yes (156 first messages) from men found by their own posting (IG/YT search, 5K–50K followers). The Swedes who
// said yes and booked (Anders, Mattias, Tage) were men with RECOGNITION: podcast guests who sell something and earn. This reads the
// guest lists of English business, coaching, sales, money and health podcasts (Apple's podcast search, US/UK/AU/CA, each show's own
// feed), pulls the guest out of each episode title (haiku, 120 titles a call), keeps men who sell under their own name, drops anyone
// already in the hub or rejected, and writes the list. `source.mts --market en --people "a; b" --tag t3-podcast` then runs the usual
// English checks (money, product online, footage) on them.
//
//   npx tsx scripts/dream100/en-podcast-guests.mts            # refresh the list, print the best 40 names
//   npx tsx scripts/dream100/en-podcast-guests.mts --pick 20  # print 20 names not yet checked, '; '-joined for --people
//   flags: --episodes 40 (newest per show), --dry (write nothing)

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
const EPISODES = Number(opt("episodes") ?? 40);
const OUT = join(import.meta.dirname, "en-podcast-guests.json");
const REJECTS = join(import.meta.dirname, "rejects.en.json");
const log = (m: string) => console.log(`[${new Date().toISOString().slice(0, 19)}] ${m}`);

type Guest = { name: string; show: string; title: string; url: string; kind: string; fit: number; why: string; checked_at?: string | null };

const normName = (s: string | null | undefined) =>
  (s ?? "").replace(/\(.*?\)/g, " ").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z\s-]/g, " ").replace(/\s+/g, " ").trim();

async function knownNames(): Promise<Set<string>> {
  const known = new Set<string>();
  for (let from = 0; ; from += 1000) {
    let data: { full_name: string | null }[] | null = null;
    for (let t = 0; ; t++) {   // the hub's database drops a fetch now and then (28 Nov 2026: the first run died here after 3 minutes of feeds)
      const r = await db.from("contacts").select("full_name").range(from, from + 999);
      if (!r.error) { data = r.data; break; }
      if (t >= 4) throw new Error(r.error.message);
      await new Promise((ok) => setTimeout(ok, 5000 * (t + 1)));
    }
    for (const r of data ?? []) { const n = normName((r as { full_name: string | null }).full_name); if (n.includes(" ")) known.add(n); }
    if ((data ?? []).length < 1000) break;
  }
  const rejects = existsSync(REJECTS) ? (JSON.parse(readFileSync(REJECTS, "utf8")) as { name: string }[]) : [];
  for (const r of rejects) { const n = normName(r.name); if (n.includes(" ")) known.add(n); }
  return known;
}

const read = (): Guest[] => (existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : []);

if (PICK) {
  const known = await knownNames();
  const list = read().filter((g) => !g.checked_at && !known.has(normName(g.name)) && g.fit >= 2).sort((a, b) => b.fit - a.fit).slice(0, PICK);
  console.log(list.map((g) => g.name).join("; "));
  process.exit(0);
}

// shows: Apple's podcast search in the English markets, the words of what our buyers sell
const TERMS = ["business coaching", "high ticket coaching", "coaching business", "online business", "entrepreneur interviews", "sales coaching",
  "personal brand", "consulting business", "agency owner", "real estate investing", "wealth building", "financial freedom", "men's coaching",
  "masculinity podcast", "fitness business", "online fitness coach", "health coach", "mindset coach", "leadership coach", "public speaking",
  "author interviews business", "course creator", "info products", "scaling business", "small business owner"];
const COUNTRIES = ["us", "gb", "au", "ca"];
const known = await knownNames();
type Show = { name: string; feed: string };
const shows = new Map<string, Show>();
for (const c of COUNTRIES) for (const term of TERMS) {
  try {
    const r = await fetch(`https://itunes.apple.com/search?media=podcast&entity=podcast&country=${c}&limit=25&term=${encodeURIComponent(term)}`, { signal: AbortSignal.timeout(20_000) });
    const j = (await r.json()) as { results?: { collectionName?: string; feedUrl?: string; primaryGenreName?: string }[] };
    for (const x of j.results ?? []) {
      if (!x.feedUrl || !x.collectionName) continue;
      if (/comedy|true crime|fiction|kids|music|religion|christian|spirituality/i.test(x.primaryGenreName ?? "")) continue;
      if (!shows.has(x.feedUrl)) shows.set(x.feedUrl, { name: x.collectionName, feed: x.feedUrl });
    }
    await new Promise((ok) => setTimeout(ok, 3200));
  } catch (e) { await new Promise((ok) => setTimeout(ok, 3200)); log(`search ${c} "${term}" failed (${(e as Error).message.slice(0, 80)})`); }
}
log(`${shows.size} shows`);

const unx = (t: string) => t.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&#39;|&apos;|&#8217;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
type Ep = { title: string; url: string; show: string };
const eps: Ep[] = [];
const list = [...shows.values()];
for (let s = 0; s < list.length; s += 10) {
  const got = await Promise.all(list.slice(s, s + 10).map(async (show) => {
    try {
      const r = await fetch(show.feed, { signal: AbortSignal.timeout(25_000) });
      const xml = await r.text();
      const lang = xml.match(/<language>([^<]+)<\/language>/i)?.[1]?.toLowerCase() ?? "en";
      if (!lang.startsWith("en")) return [];
      // a show with no episode in the last 120 days is not booking guests any more
      const items = xml.split(/<item[\s>]/i).slice(1, EPISODES + 1);
      const last = Date.parse(items[0]?.match(/<pubDate>([^<]+)<\/pubDate>/i)?.[1] ?? "");
      if (!last || Date.now() - last > 120 * 864e5) return [];
      return items.map((it) => ({
        title: unx(it.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? ""),
        url: unx(it.match(/<link>([\s\S]*?)<\/link>/i)?.[1] ?? "") || show.feed,
        show: show.name,
      })).filter((e) => e.title && /\b(with|ft\.?|feat|featuring|interview|guest)\b|[|:–—-]/i.test(e.title));
    } catch { return []; }
  }));
  for (const g of got) eps.push(...g);
}
log(`${eps.length} episode titles that may name a guest`);

const have = new Map(read().map((g) => [normName(g.name), g]));
const fresh: Guest[] = [];
// four haiku calls at a time (74 batches one by one took over half an hour)
const chunks: Ep[][] = [];
for (let s = 0; s < eps.length; s += 120) chunks.push(eps.slice(s, s + 120));
let done = 0;
const readChunk = async (chunk: Ep[]) => {
  const prompt = `Below are podcast episode titles (number | title | show). For each title that names a GUEST (not the host), give the guest's full name.
Keep only MEN (judge from the first name; leave out anyone who may be a woman) who look like they sell something under their own name: a coach, consultant, author with a program, speaker, founder of a small company he fronts, course or community owner, investor who teaches.
Score fit: 3 = sells coaching/programs/courses/consulting under his own name; 2 = founder or author who fronts his own small business; 1 = unclear; 0 = celebrity, athlete, politician, academic, employee of a big company, journalist, or the host.
Return only names with score 2 or 3.

${chunk.map((e, n) => `${n} | ${e.title} | ${e.show}`).join("\n")}

Return JSON {"guests":[{"i":0,"name":"First Last","kind":"coach|consultant|author|founder|speaker|investor","score":3,"why":"few words"}]}`;
  try {
    const j = extractJson(await runClaude({ prompt, model: "haiku", noMcp: true, timeoutMs: 180_000, label: "en-podcast-guests" })) as { guests?: { i: number; name: string; kind?: string; score: number; why?: string }[] } | null;
    for (const g of j?.guests ?? []) {
      const e = chunk[g?.i]; const n = normName(g?.name);
      if (!e || !n.includes(" ") || known.has(n) || have.has(n) || fresh.some((f) => normName(f.name) === n)) continue;
      if (Number(g.score) < 2) continue;
      fresh.push({ name: g.name.trim(), show: e.show, title: e.title, url: e.url, kind: String(g.kind ?? ""), fit: Number(g.score), why: String(g.why ?? "").slice(0, 120), checked_at: null });
    }
  } catch (e) { log(`  a batch failed (${(e as Error).message.slice(0, 120)})`); }
  done++;
  if (done % 4 === 0 || done === chunks.length) {
    log(`  ${done}/${chunks.length} batches read, ${fresh.length} new guests`);
    if (!DRY) writeFileSync(OUT, JSON.stringify([...have.values(), ...fresh], null, 1) + "\n");   // a run cut short keeps what it read
  }
};
for (let k = 0; k < chunks.length; k += 4) await Promise.all(chunks.slice(k, k + 4).map(readChunk));
if (!DRY) writeFileSync(OUT, JSON.stringify([...have.values(), ...fresh], null, 1) + "\n");
log(`DONE: ${fresh.length} new guests (${fresh.filter((g) => g.fit === 3).length} sell under their own name)`);
for (const g of fresh.sort((a, b) => b.fit - a.fit).slice(0, 40)) console.log(`  ${g.fit} ${g.name} | ${g.kind} | ${g.show} | ${g.title.slice(0, 80)}`);
