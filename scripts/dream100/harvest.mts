// THE HARVESTER (11 Nov 2026): Swedish people found through the videos they are in, not the other way round.
//
// Adam, 11 Nov 2026, with zero Swedish people left to send (1,252 names rejected; the last open search, 3 Nov, found nobody):
// "we should definitely try to find more Swedish people … if we can't find people with the strategy that we're using right now,
// we need to be creative … find more videos that we can use, find more podcasts … that we can make videos from".
//
// Video first. Every episode of Swedish filmed podcasts and interview shows, Swedish TEDx and stage talks, and the guests on the
// channels of the people who said yes (lookalikes of the 14 yeses). The person comes out of the title (one cheap haiku call per
// 120 titles), known and rejected names drop out, and what is left waits in harvest.sv.json with the episode as the footage. The
// footage is what made the old search expensive: here every name arrives with a filmed video of them talking.
// `source.mts --harvest N` then checks money, offer and activity for N of them (opus, five per call) and puts the passes on the board.
//
//   npx tsx scripts/dream100/harvest.mts                 # refresh: list the seeds, pull the names, keep the new ones
//   npx tsx scripts/dream100/harvest.mts --dry           # print what would be kept, write nothing
//   npx tsx scripts/dream100/harvest.mts --only yes      # one seed group: podcasts | bureaus | talks | yes | searches | channels | audio | speakers (bureau lists) | ads | adbrands (T8: the firms behind Swedish Meta ads)
//   audio (26 Nov 2026): Swedish AUDIO podcasts found through Apple's podcast search, guests read from each show's own feed (no footage)
//
// channels (Adam, 11 Nov 2026: "we need to search for Swedish YouTube channels as well, but not just entertainment, of course, still
// qualifying as usual"): YouTube's own channel search on Swedish business, sales, coaching, money and training words, the man behind
// each channel judged from its name, subscribers and description (entertainment, companies, agencies and women out), a channel silent
// for 18 months out, and the rest wait for the usual checks with their channel as the footage.
const { loadEnv } = await import("../_env.mjs");
loadEnv();
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
const { db } = await import("../../lib/db");
const { runClaude, extractJson } = await import("../../lib/claude");
const { ytCookieArgs } = await import("../../lib/runtime");
const { apifyBudgetCheck } = await import("../../lib/apify");

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string) => { const i = argv.indexOf(`--${n}`); return i !== -1 ? argv[i + 1] : undefined; };
const DRY = flag("dry");
const ONLY = opt("only");
const MAX_TITLES = Number(opt("max-titles") ?? 4000);
export const HARVEST_FILE = join(import.meta.dirname, "harvest.sv.json");
const REJECTS = join(import.meta.dirname, "rejects.json");
const log = (...a: unknown[]) => console.log(`[${new Date().toISOString().slice(0, 19)}]`, ...a);

export type HarvestVideo = { id: string; url: string; title: string; channel: string; duration: number | null; views: number | null; channel_url?: string | null };
export type HarvestEntry = {
  name: string; kind: string; seed: string; found_at: string; videos: HarvestVideo[]; fit?: number; fit_why?: string;
  /** host = the man behind the channel (he already makes content: Adam's rule), guest = someone on another man's show */
  role?: "host" | "guest" | "brand"; channel_url?: string | null; followers?: number | null; last_upload?: string | null;
  status: "new" | "qualified" | "rejected" | "unclear"; reason?: string; checked_at?: string; contact_id?: string;
};

// ── the seeds ─────────────────────────────────────────────────────────────────────────────────────────────────────
// Filmed Swedish shows where guests talk about business, sales, money, health and leadership (channels resolved 11 Nov 2026).
const PODCASTS: { name: string; url: string }[] = [
  { name: "Sälj & Entreprenörspodden (Patrik Pike Lundgren)", url: "https://www.youtube.com/channel/UCVqicKUp9VceC3fOM4bX1bw/videos" },
  { name: "Company 6D52", url: "https://www.youtube.com/channel/UCIHIdQXz7PFVi0Cx1y9vkAw/videos" },
  { name: "Under Ytan (Rhys Moss)", url: "https://www.youtube.com/channel/UC2R54FC5YXT86BroYY0Gshg/videos" },
  { name: "Förebildspodden", url: "https://www.youtube.com/channel/UChoQSnP5XPaHfkRsSnVbBXQ/videos" },
  { name: "Framgångspodden (Cole Gran)", url: "https://www.youtube.com/channel/UCplxOVV3O7grwOCBMKQie-w/videos" },
  { name: "Kapitalet", url: "https://www.youtube.com/channel/UCrArFxAfeJ1lz1Mng831Dvw/videos" },
];
// Shows whose channel we look up by name (the first result whose channel name carries the show's name)
const SHOWS = ["Ecomverse podcast", "Business-podden", "Drottninggatan podcast", "Börspodden", "Fill or Kill podcast", "Breakit intervju", "Företagarpodden",
  "Entreprenörspodden", "Ledarskapspodden", "Säljpodden", "Marknadsföringspodden", "Investeringspodden", "Fastighetspodden", "Hälsopodden coach", "Träningspodden"];
// Stages: Swedish TEDx events and talks (one person on stage, the best footage there is)
const TALKS = ["TEDxStockholm", "TEDxGöteborg", "TEDxMalmö", "TEDxUppsala", "TEDxUmeå", "TEDxLinköping", "TEDxKTH", "TEDxÖrebro", "TEDxLund", "TEDxJönköping",
  "TEDxVäxjö", "TEDxNorrköping", "TEDxHelsingborg", "TEDxGävle", "TEDxSundsvall", "TEDxLuleå", "TEDxBorås", "TEDxKarlstad", "TEDxHalmstad", "TEDxStockholmSalon",
  "föreläsning ledarskap", "föreläsning försäljning", "föreläsning motivation", "inspirationsföreläsning", "föreläsning mental träning", "föreläsning entreprenörskap",
  "föreläsning kommunikation", "föreläsare showreel", "keynote föreläsare Sverige"];
// Searches for episodes across smaller shows
const SEARCHES = ["podcast entreprenör intervju", "podd företagare intervju avsnitt", "affärspodd avsnitt", "säljcoach intervju", "affärscoach podcast",
  "mental coach intervju", "mindset podd avsnitt", "online coach podcast svensk", "investeringspodd avsnitt", "fastighetsinvesterare intervju", "e-handel podd avsnitt",
  "personlig tränare företagare podcast", "ledarskap podd avsnitt", "egenföretagare podcast avsnitt", "mastermind företagare",
  // coaches' own channels: the man behind the channel is the prospect (11 Nov 2026: podcast guests mostly make no content of their own)
  "säljcoach tips", "så ökar du försäljningen", "affärscoach tips företagare", "mental träning tips", "mindset coach svenska", "online coach tips",
  "personlig tränare tips kost", "bli din egen chef", "starta eget företag tips", "e-handel tips svenska", "aktier för nybörjare svenska", "fastighetsinvestering tips",
  "ledarskapscoach tips", "självförtroende tips män", "framgång tips entreprenör", "prisa dina tjänster", "skala upp ditt företag", "coaching företagare vlogg"];

// Speaker agencies (17 Nov 2026). The 15 Swedes who said yes are mostly men who sell talks, courses and training through their own name
// (Anders Sandberg, Mattias Moss, Arvid Nash, Hugo Nash), and the week before this the finder checked 54 founders and investors
// off podcast guest lists for 0 passes. An agency's channel is a list of working Swedish speakers, each with a film of him talking, and
// being on an agency's books means he is paid for it. Their films are short (1 to 5 minutes), so the 5-minute floor does not apply here.
const BUREAUS: { name: string; url: string }[] = [
  { name: "Talarforum", url: "https://www.youtube.com/channel/UCnN7DIEUA3EuSFZMbrDBGQw/videos" },
  { name: "Athenas talarbyrå", url: "https://www.youtube.com/channel/UCVVgqef3G46n9d2j42afEQQ/videos" },
  { name: "MySpeaker", url: "https://www.youtube.com/channel/UCDm4KyNI1H3HJysXCsdWLRA/videos" },
  { name: "Speakers&friends", url: "https://www.youtube.com/channel/UCiyc5BD3aBqdl26EKO8lIXA/videos" },
  { name: "Holmbergs Talare", url: "https://www.youtube.com/channel/UCjIXRcpJKIXH2XqIArIzUsg/videos" },
];

// Swedish words for YouTube's channel search: business, sales, leadership, mind, health and training coaching, money and property
// education, e-commerce. Marketing and personal-branding words stay out on purpose: those channels are Adam's competitors.
const CHANNEL_SEARCHES = ["säljcoach", "säljträning", "säljtips", "affärscoach", "företagscoach", "företagare tips", "entreprenör tips", "egenföretagare",
  "starta eget företag", "ledarskap", "ledarskapscoach", "mental träning", "mental coach", "mindset coach", "personlig utveckling", "självledarskap",
  "föreläsare", "inspirationsföreläsare", "livscoach", "online coach", "personlig tränare", "pt online", "kostcoach", "träningscoach", "styrketräning tips",
  "hälsocoach", "aktier tips", "investera pengar", "privatekonomi", "trading svenska", "daytrading", "optionshandel", "fastighetsinvestering", "hyreshus",
  "fastighetsinvesterare", "e-handel tips", "dropshipping svenska", "amazon fba svenska", "b2b försäljning", "prissättning tjänster", "ai för företagare",
  "produktivitet tips", "retorik", "kommunikationscoach", "relationscoach", "pappa coach", "dejtingcoach"];

// ── yt-dlp ────────────────────────────────────────────────────────────────────────────────────────────────────────────
function ytList(target: string, seed: string, channelName?: string, limit?: number, minSec = 300): HarvestVideo[] {
  const r = spawnSync("yt-dlp", [...ytCookieArgs(), "--remote-components", "ejs:github", "--flat-playlist", "--ignore-errors", ...(limit ? ["--playlist-end", String(limit)] : []),
    "--print", "%(id)s\t%(title)s\t%(duration)s\t%(view_count)s\t%(channel)s\t%(channel_url)s", target], { encoding: "utf8", timeout: 300_000, maxBuffer: 64 * 1024 * 1024 });
  const out: HarvestVideo[] = [];
  for (const line of (r.stdout ?? "").split("\n")) {
    const [id, title, dur, views, channel, curl] = line.split("\t");
    if (!id || !title || id.length !== 11) continue;
    const d = Number(dur); const duration = Number.isFinite(d) && d > 0 ? d : null;
    // filmed long-form: 5 minutes to 2 hours (an unknown length stays; the clip pipeline checks again)
    if (duration != null && (duration < minSec || duration > 7200)) continue;
    const v = Number(views);
    out.push({ id, url: `https://www.youtube.com/watch?v=${id}`, title: title.trim(), channel: (channelName ?? (channel && channel !== "NA" ? channel : seed)).trim(), duration, views: Number.isFinite(v) ? v : null, channel_url: curl && curl !== "NA" ? curl.trim() : null });
  }
  if (!out.length && r.stderr) log(`  ${seed}: nothing (${String(r.stderr).split("\n").find((l) => /ERROR/.test(l))?.slice(0, 160) ?? "no videos"})`);
  return out.map((x) => ({ ...x, seed } as HarvestVideo & { seed: string }));
}
/** YouTube's channel search (the "Channels" filter): name, url, subscribers, the channel's own description. */
type FoundChannel = { url: string; name: string; followers: number | null; description: string; queries: string[] };
function ytChannels(q: string): FoundChannel[] {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&sp=EgIQAg%253D%253D`;
  const r = spawnSync("yt-dlp", [...ytCookieArgs(), "--remote-components", "ejs:github", "--flat-playlist", "--ignore-errors", "--playlist-end", "40",
    "--print", "%(url)s\t%(channel)s\t%(channel_follower_count)s\t%(description).300s", url], { encoding: "utf8", timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
  const out: FoundChannel[] = [];
  for (const line of (r.stdout ?? "").split("\n")) {
    const [u, name, f, desc] = line.split("\t");
    if (!u || !/youtube\.com\/(channel\/|@)/.test(u) || !name) continue;
    const n = Number(f);
    out.push({ url: u.replace(/\/+$/, ""), name: name.trim(), followers: Number.isFinite(n) ? n : null, description: desc && desc !== "NA" ? desc.replace(/\s+/g, " ").trim() : "", queries: [q] });
  }
  return out;
}
/** The newest upload's date (YYYY-MM-DD), one video's metadata: a channel silent for a year and a half is not "already posting". */
function lastUpload(channelUrl: string): string | null {
  const r = spawnSync("yt-dlp", [...ytCookieArgs(), "--remote-components", "ejs:github", "--playlist-items", "1", "--skip-download", "--print", "%(upload_date)s", `${channelUrl}/videos`], { encoding: "utf8", timeout: 120_000 });
  const d = (r.stdout ?? "").trim().split("\n").pop() ?? "";
  return /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null;
}
function resolveShow(q: string): { name: string; url: string } | null {
  const r = spawnSync("yt-dlp", [...ytCookieArgs(), "--remote-components", "ejs:github", "--flat-playlist", "--print", "%(channel)s\t%(channel_url)s", `ytsearch5:${q}`], { encoding: "utf8", timeout: 120_000 });
  const key = q.toLowerCase().replace(/\b(podcast|intervju|coach)\b/g, "").replace(/[^a-zåäö0-9]+/g, "");
  for (const line of (r.stdout ?? "").split("\n")) {
    const [channel, url] = line.split("\t");
    if (!channel || !url || url === "NA") continue;
    if (channel.toLowerCase().replace(/[^a-zåäö0-9]+/g, "").includes(key)) return { name: channel, url: `${url.replace(/\/+$/, "")}/videos` };
  }
  return null;
}

// ── who is already known ──────────────────────────────────────────────────────────────────────────────────────────────
export const normName = (s: string | null | undefined) =>
  (s ?? "").replace(/\(.*?\)/g, " ").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z\s-]/g, " ").replace(/\s+/g, " ").trim();
async function knownNames(): Promise<Set<string>> {
  const known = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("contacts").select("full_name").range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const r of data ?? []) { const n = normName((r as { full_name: string | null }).full_name); if (n.includes(" ")) known.add(n); }
    if ((data ?? []).length < 1000) break;
  }
  const rejects = existsSync(REJECTS) ? (JSON.parse(readFileSync(REJECTS, "utf8")) as { name: string }[]) : [];
  for (const r of rejects) { const n = normName(r.name); if (n.includes(" ")) known.add(n); }
  return known;
}

// ── titles → people (haiku, 120 titles a call) ──────────────────────────────────────────────────────────────────────────
type Pulled = { i: number; full_name: string; male: boolean; kind: string; business: boolean };
async function peopleIn(videos: HarvestVideo[]): Promise<Map<number, Pulled[]>> {
  const out = new Map<number, Pulled[]>();
  for (let s = 0; s < videos.length; s += 120) {
    const chunk = videos.slice(s, s + 120);
    const prompt = `These are YouTube video titles from Swedish podcasts, interview shows and talks (channel name after the bar).
For each title, name the GUEST or SPEAKER: the person interviewed or giving the talk. Never the host, the show or the channel owner (a channel's own name is the host). Skip titles with no named person. Exception: a line from "Meta ad (SE)" is a Swedish advertiser's page name + ad text, and a line from a talarbyrå is a speaker's page: there the person IS the one named (a page named after a person, e.g. "Carl Dahlberg Online Coach" → Carl Dahlberg); a company or brand page with no person's name has nobody.
For each person give: i (the title's number), full_name (first and last name as written), male (true only if the person is a man), kind (one of: entrepreneur, coach, speaker, author, expert, investor, doctor, athlete, celebrity, politician, journalist, artist, other), business (true if they most likely run their own business or sell coaching, courses, talks, consulting or a program).

${chunk.map((v, n) => `${n}. ${v.title} | ${v.channel}`).join("\n")}

Return JSON {"people":[{"i":0,"full_name":"","male":true,"kind":"","business":true}]}`;
    try {
      const j = extractJson(await runClaude({ prompt, model: "haiku", noMcp: true, timeoutMs: 180_000, label: "harvest-names" })) as { people?: Pulled[] } | null;
      for (const p of j?.people ?? []) {
        if (typeof p?.i !== "number" || !chunk[p.i] || !p.full_name) continue;
        const k = s + p.i;
        out.set(k, [...(out.get(k) ?? []), p]);
      }
    } catch (e) { log(`  names: a batch failed (${(e as Error).message.slice(0, 120)})`); }
  }
  return out;
}

/** The first look (haiku, 80 a call): 0-3 fit, written onto each entry. */
export async function firstLook(list: HarvestEntry[]): Promise<void> {
  // A cheap first look before the expensive check: Framgångspodden alone brings Bolt's and Lovable's founders, Niklas Hjelm and gang
  // leaders turned speakers. Haiku knows most well-known Swedes; the opus research only gets the people who could be Adam's clients.
  for (let s0 = 0; s0 < list.length; s0 += 80) {
    const chunk = list.slice(s0, s0 + 80);
    const prompt = `Adam sells a done-for-you personal-brand retainer (20-25,000 SEK a month) to Swedish MEN who run their own small or mid-size business and sell coaching, courses, talks, consulting or a program through their own name: business, sales, mindset, leadership, health and training coaches, speakers, experts, investors who teach.
Adam ALSO wants wealthy Swedish founders and investors who are building their own personal brand (their own podcast, YouTube, social media), like Simon Hart (Company 0875, ex Nordnet CEO). Adam, 11 Nov 2026: "rich founders building a personal brand is literally perfect".
Rate each person 0-3 for fit, from what you know and the video title:
3 = clearly that kind of person (a Swedish coach, speaker or expert selling through his own name, or a wealthy Swedish founder or investor building his own brand himself, like Simon Hart; NOT a celebrity founder of a famous company with a media team, such as Lovable, Klarna, Spotify or Truecaller: those are 1)
2 = plausible (a Swedish founder, investor or expert who may sell talks or coaching or may be building a brand; the research will check)
1 = unlikely (an employed CEO or researcher with no business or brand of his own)
0 = no (a celebrity known for entertainment, international star, politician, athlete only, journalist, artist, criminal story only, not Swedish, or not a man)

${chunk.map((e, n) => `${n}. ${e.name} | ${e.videos[0]?.title} | ${e.videos[0]?.channel}`).join("\n")}

Return JSON {"fit":[{"i":0,"score":0,"why":"few words"}]}`;
    try {
      const j = extractJson(await runClaude({ prompt, model: "haiku", noMcp: true, timeoutMs: 180_000, label: "harvest-fit" })) as { fit?: { i: number; score: number; why?: string }[] } | null;
      for (const f of j?.fit ?? []) { const e = chunk[f?.i]; if (e) { e.fit = Number(f.score); e.fit_why = String(f.why ?? "").slice(0, 120); } }
    } catch (e) { log(`  fit: a batch failed (${(e as Error).message.slice(0, 120)})`); }
  }
}

// ── audio podcasts (Apple's search and the shows' own feeds) ─────────────────────────────────────────────────────────────
const AUDIO_TERMS = ["entreprenör", "företagare", "framgång", "ledarskap", "försäljning", "sälj", "mindset", "personlig utveckling", "hälsa podd",
  "träning podd", "pengar", "investera", "aktier", "fastigheter", "e-handel", "affärer", "coach", "karriär", "motivation", "mental träning", "kost och hälsa", "näringsliv"];
type AudioShow = { name: string; feed: string };
async function audioShows(): Promise<AudioShow[]> {
  const seen = new Map<string, AudioShow>();
  for (const term of AUDIO_TERMS) {
    try {
      const r = await fetch(`https://itunes.apple.com/search?media=podcast&entity=podcast&country=se&limit=25&term=${encodeURIComponent(term)}`, { signal: AbortSignal.timeout(20_000) });
      const j = (await r.json()) as { results?: { collectionName?: string; feedUrl?: string; primaryGenreName?: string }[] };
      for (const x of j.results ?? []) {
        if (!x.feedUrl || !x.collectionName) continue;
        // comedy, true crime, fiction and kids' shows bring no clients
        if (/comedy|humor|true crime|fiction|kids|barn|music|musik|sport$/i.test(x.primaryGenreName ?? "")) continue;
        if (PODCASTS.some((p) => normName(p.name).includes(normName(x.collectionName)))) continue;
        if (!seen.has(x.feedUrl)) seen.set(x.feedUrl, { name: x.collectionName, feed: x.feedUrl });
      }
    } catch (e) { log(`  audio search "${term}" failed (${(e as Error).message.slice(0, 80)})`); }
  }
  return [...seen.values()];
}
const unx = (t: string) => t.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
async function feedEpisodes(show: AudioShow, limit = 200): Promise<HarvestVideo[]> {
  try {
    const r = await fetch(show.feed, { signal: AbortSignal.timeout(30_000) });
    const xml = await r.text();
    // a Swedish show: the feed says so, or its titles carry å, ä or ö
    const lang = xml.match(/<language>([^<]+)<\/language>/i)?.[1]?.toLowerCase() ?? "";
    const items = xml.split(/<item[\s>]/i).slice(1, limit + 1);
    const titles = items.map((it) => unx(it.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? ""));
    if (!lang.startsWith("sv") && titles.filter((t) => /[åäö]/i.test(t)).length < titles.length / 5) return [];
    return items.map((it, k) => {
      const guid = unx(it.match(/<guid[^>]*>([\s\S]*?)<\/guid>/i)?.[1] ?? "") || titles[k];
      const link = unx(it.match(/<link>([\s\S]*?)<\/link>/i)?.[1] ?? "") || it.match(/<enclosure[^>]*url="([^"]+)"/i)?.[1] || show.feed;
      const id = "rss:" + createHash("sha1").update(`${show.feed}|${guid}`).digest("hex").slice(0, 16);
      return { id, url: link, title: titles[k], channel: show.name, duration: null, views: null, seed: `audio: ${show.name}` } as HarvestVideo & { seed: string };
    }).filter((v) => v.title);
  } catch (e) { log(`  feed ${show.name} failed (${(e as Error).message.slice(0, 80)})`); return []; }
}

// ── speakers' bureaus (their own speaker pages, read from the sitemap) ───────────────────────────────────────────────────
// Talarforum and Leadstar refuse plain fetches (403); Athenas serves its sitemap (795 speaker pages, 26 Nov 2026). The bureau's own
// "kvinnliga talare" page names its women; they are dropped before any call (no women, Adam 25 Nov 2026).
const SPEAKER_BUREAUS = [{ name: "Athenas", sitemap: "https://site-1bc2.example/sitemap.xml", path: "/foerelaesare/", women: "https://site-1bc2.example/amne/kvinnliga-talare/" }];
async function bureauSpeakers(): Promise<HarvestVideo[]> {
  const out: HarvestVideo[] = [];
  const get = async (u: string) => { try { const r = await fetch(u, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20_000) }); return r.ok ? await r.text() : ""; } catch { return ""; } };
  for (const b of SPEAKER_BUREAUS) {
    const xml = await get(b.sitemap);
    const pages = [...new Set([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).filter((u) => { const p = new URL(u).pathname; return p.startsWith(b.path) && p.length > b.path.length; }))];
    const womenHtml = await get(b.women);
    const women = new Set([...womenHtml.matchAll(/href="([^"]*\/foerelaesare\/[^"/]+\/?)"/g)].map((m) => new URL(m[1], b.sitemap).pathname.replace(/\/?$/, "/")));
    const todo = pages.filter((u) => !women.has(new URL(u).pathname.replace(/\/?$/, "/")));
    log(`bureau ${b.name}: ${pages.length} speaker pages, ${pages.length - todo.length} women dropped`);
    for (let s = 0; s < todo.length; s += 8) {
      const got = await Promise.all(todo.slice(s, s + 8).map(async (u) => {
        const html = await get(u);
        const name = unx(html.match(/<h1[^>]*>([^<]+)/i)?.[1] ?? "");
        const pitch = unx(html.match(/og:description" content="([^"]*)"/i)?.[1] ?? html.match(/<title>([^<]*)<\/title>/i)?.[1] ?? "").slice(0, 220);
        if (!name) return null;
        const id = "bureau:" + createHash("sha1").update(u).digest("hex").slice(0, 16);
        return { id, url: u, title: `${name}: ${pitch}`, channel: `${b.name} (talarbyrå)`, duration: null, views: null, seed: `bureau page: ${b.name}` } as HarvestVideo & { seed: string };
      }));
      for (const v of got) if (v) out.push(v);
    }
  }
  return out;
}

// ── Swedish advertisers (Meta Ad Library through Apify) ──────────────────────────────────────────────────────────────
const AD_TERMS = ["affärscoach", "mentorskap", "säljträning", "coachingprogram", "onlinecoach", "mitt program", "högre omsättning",
  "fler kunder", "entreprenör kurs", "mental träning", "ledarskapsutbildning", "föreläsning biljetter", "masterclass", "gratis webinar", "online kurs"];
// T8 (26 Nov 2026): high-ticket words, so the brand pages behind them are small firms selling something big, not gyms and webshops
const AD_TERMS_HT = ["business coach", "skala företaget", "fastighetsutbildning", "trading utbildning", "investera utbildning", "säljcoach",
  "ledarskapsprogram", "mentorprogram", "boka strategisamtal", "gratis strategisamtal", "e-handel utbildning", "fler kunder coach"];
async function swedishAdvertisers(terms: string[] = AD_TERMS): Promise<HarvestVideo[]> {
  const t = process.env.APIFY_TOKEN;
  if (!t) { log("ads: no APIFY_TOKEN"); return []; }
  const out = new Map<string, HarvestVideo>();
  for (const q of terms) {
    const url = `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=SE&q=${encodeURIComponent(q)}&search_type=keyword_unordered&media_type=all`;
    try {
      await apifyBudgetCheck("apify~facebook-ads-scraper");
      const r = await fetch(`https://api.apify.com/v2/acts/apify~facebook-ads-scraper/run-sync-get-dataset-items?token=${t}&timeout=240`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ startUrls: [{ url }], resultsLimit: 80 }), signal: AbortSignal.timeout(300_000),
      });
      const items = (await r.json()) as { pageName?: string; pageId?: string; snapshot?: { page_name?: string; page_profile_uri?: string; body?: { text?: string }; title?: string } }[];
      if (!Array.isArray(items)) { log(`  ads "${q}": ${JSON.stringify(items).slice(0, 120)}`); continue; }
      let n = 0;
      for (const it of items) {
        const page = it.pageName ?? it.snapshot?.page_name;
        const text = String(it.snapshot?.body?.text ?? it.snapshot?.title ?? "").replace(/\{\{[^}]+\}\}/g, "").replace(/\s+/g, " ").trim();
        if (!page || !text || out.has(page)) continue;
        const id = "ad:" + createHash("sha1").update(page).digest("hex").slice(0, 16);
        out.set(page, { id, url: it.snapshot?.page_profile_uri ?? `https://www.facebook.com/${it.pageId ?? ""}`, title: `${page}: ${text.slice(0, 200)}`, channel: "Meta ad (SE)", duration: null, views: null, seed: `meta ad: ${q}` } as HarvestVideo & { seed: string });
        n++;
      }
      log(`  ads "${q}": ${items.length} ads, ${n} new advertisers`);
    } catch (e) { log(`  ads "${q}" failed (${(e as Error).message.slice(0, 100)})`); }
  }
  return [...out.values()];
}

// ── run ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function harvest(): Promise<{ titles: number; people: number; kept: number; total: number; fresh: HarvestEntry[] }> {
  const entries: HarvestEntry[] = existsSync(HARVEST_FILE) ? JSON.parse(readFileSync(HARVEST_FILE, "utf8")) : [];
  const inFile = new Map(entries.map((e) => [normName(e.name), e]));
  const seenVideo = new Set(entries.flatMap((e) => e.videos.map((v) => v.id)));
  const videos: HarvestVideo[] = [];
  const want = (g: string) => !ONLY || ONLY === g;
  const everything: HarvestVideo[] = [];   // the host pass looks at channels behind every video, read before or not
  const add = (vs: HarvestVideo[]) => { for (const v of vs) { everything.push(v); if (!seenVideo.has(v.id) && !videos.some((x) => x.id === v.id)) videos.push(v); } };

  if (want("podcasts")) {
    for (const p of PODCASTS) { const vs = ytList(p.url, p.name, p.name); log(`podcast ${p.name}: ${vs.length} episodes`); add(vs); }
    for (const q of SHOWS) {
      const show = resolveShow(q);
      if (!show) { log(`show "${q}": no channel by that name`); continue; }
      const vs = ytList(show.url, show.name, show.name); log(`show ${show.name}: ${vs.length} episodes`); add(vs);
    }
  }
  if (want("yes")) {
    // lookalikes: the guests on the channels of the people who said yes, booked or pressed
    const { data } = await db.from("contacts").select("full_name,youtube_url,value_plan").eq("dream100", true).eq("market", "sv").not("youtube_url", "is", null);
    for (const r of (data ?? []) as { full_name: string; youtube_url: string; value_plan: { status?: string; yes_at?: string; pressed?: unknown } }[]) {
      const v = r.value_plan ?? {};
      if (!v.yes_at && !v.pressed && !["yes", "loom_owed", "page_live", "booked"].includes(v.status ?? "")) continue;
      const url = r.youtube_url.replace(/\/+$/, "").replace(/\/(videos|featured|shorts|streams)$/, "") + "/videos";
      const vs = ytList(url, `${r.full_name}'s channel`, r.full_name); log(`yes-person ${r.full_name}: ${vs.length} videos`); add(vs);
    }
  }
  // the agency's own name is the channel, so nobody on it is "the host": every film is one speaker
  if (want("bureaus")) for (const b of BUREAUS) { const vs = ytList(b.url, `bureau: ${b.name}`, b.name, undefined, 60); log(`bureau ${b.name}: ${vs.length} films`); add(vs); }
  if (want("talks")) for (const q of TALKS) { const vs = ytList(`ytsearch40:${q}`, q); log(`talks "${q}": ${vs.length}`); add(vs); }
  if (want("searches")) for (const q of SEARCHES) { const vs = ytList(`ytsearch40:${q}`, q); log(`search "${q}": ${vs.length}`); add(vs); }
  // Audio podcasts (26 Nov 2026, B4). Every filmed Swedish source was read (1,272 names, 3 passed) and the 25 Nov rule says recognition is the
  // signal, not footage: Anders Sandberg and Mattias Moss were podcast guests who did not post. Most of Sweden's big business, health,
  // mindset and money shows are audio only, so their guest lists never reached the finder. Apple's podcast search (country se) gives each
  // show's feed; the feed's episode titles name the guests. No video: the gift is a carousel or story when no footage turns up later.
  if (want("audio")) for (const show of await audioShows()) { const vs = await feedEpisodes(show); log(`audio ${show.name}: ${vs.length} episodes`); add(vs); }
  // Speakers' bureaus' own speaker lists (26 Nov 2026, T6). Anders Sandberg and Mattias Moss are paid lecturers: booked on stage is
  // recognition, and a lecturer sells something and earns. The bureaus' YouTube films were read before but their speakers failed the old
  // "posts on camera" rule; under the recognition rule the list itself is the source. Each speaker page is one "title": name + pitch.
  if (want("speakers")) { const vs = await bureauSpeakers(); log(`speakers' bureaus: ${vs.length} speaker pages`); add(vs); }
  // Swedish advertisers (26 Nov 2026, T7). The yeses (Tage Vik, Henrik Thorn, Isak Ahl, Patrik Pike, Tage Ekström, Daniel Nash)
  // all market a program of their own; podcast and bureau lists were 0 of 40 the same morning (employees, academics, entertainers). A man
  // paying for Meta ads for his own coaching or course already sells, earns and believes attention matters. Meta's Ad Library (country SE,
  // active ads) through Apify; each advertiser page is one "title": page name + ad text, and the name pass keeps only named men.
  if (want("ads")) { const vs = await swedishAdvertisers(); log(`Meta ads (SE): ${vs.length} advertiser pages`); add(vs); }
  // T8 (26 Nov 2026): T7 read 244 advertisers and 198 were brand pages with no person's name, so the name pass dropped them. The owner of a
  // small coaching, course or training firm that pays for ads is the ICP pattern (sells, earns, believes in attention). Only with --only adbrands:
  // the pages are judged here and wait as role "brand"; source.mts researches the man who owns and fronts each one.
  const brandPages: HarvestVideo[] = ONLY === "adbrands" ? (await swedishAdvertisers([...AD_TERMS_HT, ...AD_TERMS])).filter((v) => !seenVideo.has(v.id)) : [];
  if (ONLY === "adbrands") log(`Meta ads (SE), brand pages: ${brandPages.length} advertiser pages not seen before`);
  const foundChannels = new Map<string, FoundChannel>();
  if (want("channels")) for (const q of CHANNEL_SEARCHES) {
    const cs = ytChannels(q);
    for (const c of cs) { const had = foundChannels.get(c.url); if (had) had.queries.push(q); else foundChannels.set(c.url, c); }
    log(`channels "${q}": ${cs.length}`);
  }

  const pool = videos.slice(0, MAX_TITLES);
  log(`${pool.length} new videos to read (of ${videos.length})`);
  const pulled = await peopleIn(pool);
  const known = await knownNames();
  const KEEP = new Set(["entrepreneur", "coach", "speaker", "author", "expert", "investor", "doctor"]);
  let people = 0, kept = 0, hostsKept = 0;
  const freshOnes: HarvestEntry[] = [];
  const now = new Date().toISOString();
  for (const [k, ps] of pulled) {
    const v = pool[k];
    for (const p of ps) {
      people++;
      const n = normName(p.full_name);
      if (!n.includes(" ") || !p.male || !p.business || !KEEP.has(String(p.kind).toLowerCase())) continue;
      // the host of the channel is never their own guest
      if (normName(v.channel).includes(n)) continue;
      if (known.has(n)) continue;
      const video = { id: v.id, url: v.url, title: v.title, channel: v.channel, duration: v.duration, views: v.views };
      const e = inFile.get(n);
      if (e) { if (!e.videos.some((x) => x.id === v.id)) e.videos.push(video); continue; }
      const fresh: HarvestEntry = { name: p.full_name.trim(), kind: String(p.kind).toLowerCase(), seed: (v as HarvestVideo & { seed?: string }).seed ?? v.channel, found_at: now, videos: [video], status: "new", role: "guest" };
      inFile.set(n, fresh); entries.push(fresh); freshOnes.push(fresh); kept++;
    }
  }
  // The men behind the channels the searches and talks landed on: they already post (Adam's rule), and their own channel is the footage.
  // Podcast guests mostly don't (11 Nov 2026: 0 of the first 10 guests passed; FACE and ACTIVE failed most).
  const byChannel = new Map<string, HarvestVideo[]>();
  for (const v of everything) {
    const seed = (v as HarvestVideo & { seed?: string }).seed ?? "";
    if (!v.channel_url || PODCASTS.some((p) => p.name === seed) || /'s channel$/.test(seed)) continue;   // the big shows and the yes-people are known
    byChannel.set(v.channel_url, [...(byChannel.get(v.channel_url) ?? []), v]);
  }
  const knownChannels = new Set<string>();
  {
    const { data } = await db.from("contacts").select("youtube_url").not("youtube_url", "is", null).limit(10000);
    for (const r of (data ?? []) as { youtube_url: string }[]) knownChannels.add(r.youtube_url.toLowerCase().replace(/\/+$/, "").replace(/\/(videos|featured|shorts|streams)$/, ""));
  }
  const channels = [...byChannel.entries()].filter(([u]) => !knownChannels.has(u.toLowerCase().replace(/\/+$/, "")) && !entries.some((e) => e.channel_url === u));
  log(`${channels.length} channels behind the searches and talks to look at`);
  for (let c0 = 0; c0 < channels.length; c0 += 60) {
    const chunk = channels.slice(c0, c0 + 60);
    const prompt = `Each line is a YouTube channel (name | a few of its video titles). Adam looks for Swedish MEN who run their own business and post their own videos under their own name or personal brand: business, sales, mindset, leadership, health and training coaches, educators and speakers, and wealthy founders or investors building their own brand (like Simon Hart).
For each channel: person = the full name of the man behind it (first and last name) if the channel is clearly ONE man's own channel or his personal brand, else null (a company, a show with many hosts, an organisation, a TV channel, a TEDx channel, a woman); kind = coach | speaker | entrepreneur | expert | investor | author | other; fit 0-3 (3 = a Swedish man selling coaching, courses, talks or a program through his own channel; 2 = plausible; 1 = unlikely; 0 = no or not Swedish).

${chunk.map(([, vs], n) => `${n}. ${vs[0].channel} | ${vs.slice(0, 3).map((v) => v.title.slice(0, 70)).join(" / ")}`).join("\n")}

Return JSON {"channels":[{"i":0,"person":null,"kind":"","fit":0,"why":"few words"}]}`;
    try {
      const j = extractJson(await runClaude({ prompt, model: "haiku", noMcp: true, timeoutMs: 180_000, label: "harvest-hosts" })) as { channels?: { i: number; person: string | null; kind?: string; fit?: number; why?: string }[] } | null;
      for (const h of j?.channels ?? []) {
        const pair = chunk[h?.i]; if (!pair || !h.person) continue;
        const n = normName(h.person);
        if (!n.includes(" ") || known.has(n) || inFile.has(n)) continue;
        const [url, vs] = pair;
        const fresh: HarvestEntry = { name: h.person.trim(), kind: String(h.kind ?? "other").toLowerCase(), seed: (vs[0] as HarvestVideo & { seed?: string }).seed ?? vs[0].channel, found_at: now,
          videos: vs.map((v) => ({ id: v.id, url: v.url, title: v.title, channel: v.channel, duration: v.duration, views: v.views, channel_url: v.channel_url })),
          status: "new", role: "host", channel_url: url.replace(/\/+$/, ""), fit: Number(h.fit ?? 0), fit_why: String(h.why ?? "").slice(0, 120) };
        if (fresh.fit! < 2) Object.assign(fresh, { status: "rejected", reason: `first look: ${fresh.fit_why || "not a fit"}`, checked_at: now });
        inFile.set(n, fresh); entries.push(fresh); if (fresh.status === "new") hostsKept++;
      }
    } catch (e) { log(`  hosts: a batch failed (${(e as Error).message.slice(0, 120)})`); }
  }
  log(`${hostsKept} channel owners kept`);

  // Swedish YouTube channels from the channel search: judged on name, subscribers and description, then a date check, then the usual checks
  let channelsKept = 0;
  const looked = [...foundChannels.values()].filter((c) => !knownChannels.has(c.url.toLowerCase()) && !entries.some((e) => e.channel_url === c.url));
  log(`${looked.length} channels from the channel search to look at`);
  for (let c0 = 0; c0 < looked.length; c0 += 60) {
    const chunk = looked.slice(c0, c0 + 60);
    const prompt = `Each line is a YouTube channel found with a Swedish search word: name | subscribers | the channel's own description | search word.
Adam looks for Swedish MEN who run their own business and post their own videos under their own name or personal brand, teaching or coaching: sales, business, leadership, mindset and mental training, health, nutrition and training coaching, investing, trading and personal finance, property investing, e-commerce. Wealthy founders and investors building their own brand (like Simon Hart) are a perfect fit too.
NOT a fit: entertainment, gaming, comedy, music, lifestyle or family vlogs, kids, news, politics, religion only, sports clubs, schools and authorities, companies and chains (one man must be the face and the owner), marketing, content or personal-branding agencies (Adam's competitors), recruiters, accountants, women, anyone not Swedish.
For each channel: person = the full name (first and last) of the man behind it, from the name or the description, or null if it is not clearly one man's own channel; kind = coach | speaker | entrepreneur | expert | investor | author | other; fit 0-3 (3 = clearly a Swedish man selling coaching, courses, talks or a program through this channel; 2 = plausible; 1 = unlikely; 0 = not a fit).

${chunk.map((c, n) => `${n}. ${c.name} | ${c.followers ?? "?"} | ${c.description.slice(0, 220) || "-"} | ${c.queries[0]}`).join("\n")}

Return JSON {"channels":[{"i":0,"person":null,"kind":"","fit":0,"why":"few words"}]}`;
    let judged: { i: number; person: string | null; kind?: string; fit?: number; why?: string }[] = [];
    try { judged = (extractJson(await runClaude({ prompt, model: "haiku", noMcp: true, timeoutMs: 180_000, label: "harvest-channels" })) as { channels?: typeof judged } | null)?.channels ?? []; }
    catch (e) { log(`  channels: a batch failed (${(e as Error).message.slice(0, 120)})`); continue; }
    for (const h of judged) {
      const c = chunk[h?.i]; if (!c || !h.person) continue;
      const n = normName(h.person);
      if (!n.includes(" ") || known.has(n) || inFile.has(n)) continue;
      const fit = Number(h.fit ?? 0);
      const base: HarvestEntry = { name: h.person.trim(), kind: String(h.kind ?? "other").toLowerCase(), seed: `channel search: ${c.queries.join(", ")}`, found_at: now, videos: [],
        status: "new", role: "host", channel_url: c.url, followers: c.followers, fit, fit_why: String(h.why ?? "").slice(0, 120) };
      if (fit < 2) { Object.assign(base, { status: "rejected", reason: `first look: ${base.fit_why || "not a fit"}`, checked_at: now }); inFile.set(n, base); entries.push(base); continue; }
      // posting lately? one video's date. Silent for 18 months = not "already posting" (the research checks 12 months properly)
      const last = lastUpload(c.url);
      base.last_upload = last;
      if (last && Date.now() - Date.parse(last) > 548 * 86400_000) { Object.assign(base, { status: "rejected", reason: `first look: last upload ${last}`, checked_at: now }); inFile.set(n, base); entries.push(base); continue; }
      // the newest 40 uploads, long ones only: a channel posting mostly shorts can still have the talk we need further down
      base.videos = ytList(`${c.url}/videos`, base.seed, c.name, 40).slice(0, 6).map((v) => ({ id: v.id, url: v.url, title: v.title, channel: v.channel, duration: v.duration, views: v.views, channel_url: c.url }));
      if (!base.videos.length) { Object.assign(base, { status: "rejected", reason: "first look: no long video on the channel", checked_at: now }); inFile.set(n, base); entries.push(base); continue; }
      inFile.set(n, base); entries.push(base); channelsKept++;
    }
  }
  log(`${channelsKept} Swedish channel owners kept from the channel search`);
  let brandsKept = 0;
  for (let b0 = 0; b0 < brandPages.length; b0 += 60) {
    const chunk = brandPages.slice(b0, b0 + 60);
    const prompt = `Each line is a Facebook/Instagram page running ads in Sweden right now: page name: ad text | the search word.
Adam looks for SMALL Swedish firms (one owner, a man, who is the face and the seller) that sell coaching, mentoring, courses, a program, training, consulting, talks or an education: business, sales, leadership, mindset, health and training coaching, investing, trading, property, e-commerce. Behind such a page is a man who sells, earns and already pays for attention.
NOT a fit: a page named after a person (handled elsewhere), chains, franchises, gyms and studios with many trainers, shops and webshops, apps and software, schools, universities, unions, authorities, non-profits, events companies, marketing, content or branding agencies (Adam's competitors), recruiters, accountants, beauty and wellness salons, anything aimed at women, anything not Swedish.
For each page: fit 0-3 (3 = clearly a small Swedish firm selling coaching, a course or a program, likely one owner; 2 = plausible; 1 = unlikely; 0 = no); kind = coach | speaker | entrepreneur | expert | investor | author | other; why = few words.

${chunk.map((v, n) => `${n}. ${v.title.slice(0, 240)} | ${(v as HarvestVideo & { seed?: string }).seed ?? ""}`).join("\n")}

Return JSON {"pages":[{"i":0,"fit":0,"kind":"","why":"few words"}]}`;
    let judged: { i: number; fit?: number; kind?: string; why?: string }[] = [];
    try { judged = (extractJson(await runClaude({ prompt, model: "haiku", noMcp: true, timeoutMs: 180_000, label: "harvest-adbrands" })) as { pages?: typeof judged } | null)?.pages ?? []; }
    catch (e) { log(`  ad brands: a batch failed (${(e as Error).message.slice(0, 120)})`); continue; }
    for (const h of judged) {
      const v = chunk[h?.i]; if (!v) continue;
      const page = v.title.split(":")[0].trim(), n = normName(page);
      if (!page || inFile.has(n)) continue;
      const fit = Number(h.fit ?? 0);
      const e: HarvestEntry = { name: page, kind: String(h.kind ?? "other").toLowerCase(), seed: `meta ad brand: ${String((v as HarvestVideo & { seed?: string }).seed ?? "").replace(/^meta ad: /, "")}`, found_at: now,
        videos: [{ id: v.id, url: v.url, title: v.title, channel: v.channel, duration: null, views: null }], status: fit >= 2 ? "new" : "rejected", role: "brand", fit, fit_why: String(h.why ?? "").slice(0, 120) };
      if (fit < 2) Object.assign(e, { reason: `first look: ${e.fit_why || "not a fit"}`, checked_at: now });
      inFile.set(n, e); entries.push(e); if (fit >= 2) brandsKept++;
    }
  }
  if (ONLY === "adbrands") log(`${brandsKept} brand advertisers kept: the owner behind each is found by source.mts --seed "meta ad brand"`);
  hostsKept += brandsKept;
  hostsKept += channelsKept;
  await firstLook(freshOnes);
  for (const e of freshOnes) if (typeof e.fit === "number" && e.fit < 2) Object.assign(e, { status: "rejected", reason: `first look: ${e.fit_why || "not a fit"}`, checked_at: now });
  kept = freshOnes.filter((e) => e.status === "new").length + hostsKept;
  for (const e of entries) e.videos.sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
  if (!DRY) writeFileSync(HARVEST_FILE, JSON.stringify(entries, null, 1) + "\n");
  return { titles: pool.length, people, kept, total: entries.filter((e) => e.status === "new").length, fresh: freshOnes };
}

if (resolve(process.argv[1] ?? "") === import.meta.filename && flag("rescore")) {
  // Adam, 11 Nov 2026: "rich founders building a personal brand is literally perfect, just like Simon": the founders, investors and experts
  // the first look turned away before that rule get a second look
  const entries: HarvestEntry[] = existsSync(HARVEST_FILE) ? JSON.parse(readFileSync(HARVEST_FILE, "utf8")) : [];
  const again = entries.filter((e) => e.status === "rejected" && /^first look/.test(e.reason ?? "") && e.role !== "host" && ["entrepreneur", "investor", "expert"].includes(e.kind));
  await firstLook(again);
  const back = again.filter((e) => typeof e.fit === "number" && e.fit >= 2);
  for (const e of back) { e.status = "new"; delete e.reason; delete e.checked_at; }
  if (!DRY) writeFileSync(HARVEST_FILE, JSON.stringify(entries, null, 1) + "\n");
  log(`second look: ${again.length} founders, investors and experts, ${back.length} back in the queue`);
  for (const e of back) log(`  + ${e.name} (${e.kind}, fit ${e.fit}) · ${e.fit_why} · "${e.videos[0]?.title.slice(0, 60)}"`);
  process.exit(0);
}
if (resolve(process.argv[1] ?? "") === import.meta.filename) {
  const r = await harvest();
  log(`DONE${DRY ? " (dry)" : ""}: ${r.titles} titles read, ${r.people} people named, ${r.kept} new kept; ${r.total} waiting to be checked`);
  for (const e of r.fresh.filter((x) => x.status === "new").slice(0, DRY ? 200 : 60)) log(`  + ${e.name} (${e.kind}, fit ${e.fit ?? "?"}) · ${e.videos[0]?.channel} · "${e.videos[0]?.title.slice(0, 60)}"`);
  process.exit(0);
}
