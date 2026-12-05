// T13 (27 Nov 2026): the REVENUE-FIRST Swedish finder.
//
// Why: on 26 Nov ten Swedish list sources (podcasts, speakers, Meta ads, Skool, the yeses' follows) gave 1 pass of ~155. The finder's
// main reason was the 1 MSEK floor: the lists are full of real audiences on 0.3-0.9 MSEK companies. So this one starts from the money.
//   1. hitta.se company search (no login, __NEXT_DATA__) on coaching / course / speaker / training words → company ids.
//   2. Each company's page (verksamhet) gives the latest turnover (tkr), employees and the people (VD, board) with gender.
//   3. Keep: turnover 1,000-40,000 tkr, at most 20 employees, a man as VD (or the only man on the board when no VD), no woman as VD.
//   4. Write the list and print the `source.mts --people` line: the finder then checks the man for recognition, the offer and the rest.
//
// Usage: npx tsx scripts/dream100/hitta-find.mts [--words "coaching,mentor"] [--pages 6] [--max 40]
// Output: ~/Library/Application Support/outreach/hitta-find/<date>.json

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const WORDS = (arg("words") ?? "coaching,mentorskap,föreläsare,personlig utveckling,ledarskapsutveckling,onlinekurs,mental träning,säljutbildning,personlig tränare,affärscoach,kostrådgivning,utbildning online").split(",").map((w) => w.trim()).filter(Boolean);
const PAGES = Number(arg("pages") ?? 6);
const MAX = Number(arg("max") ?? 40);
const MIN_TKR = 1000, MAX_TKR = 40000, MAX_EMPLOYEES = 20;
const UA = { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get(url: string): Promise<string> {
  for (let i = 0; i < 3; i++) {
    try { const r = await fetch(url, { headers: UA }); if (r.ok) return await r.text(); if (r.status === 404) return ""; } catch {}
    await sleep(2000 * (i + 1));
  }
  return "";
}

type Hit = { id: string; slug: string; name: string; city: string; word: string };
async function search(word: string): Promise<Hit[]> {
  const out: Hit[] = [];
  for (let p = 1; p <= PAGES; p++) {
    const h = await get(`https://www.hitta.se/s%C3%B6k?vad=${encodeURIComponent(word)}&typ=ftg&sida=${p}`);
    const m = h.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) break;
    const cs = JSON.parse(m[1])?.props?.pageProps?.result?.companies ?? [];
    if (!cs.length) break;
    for (const c of cs) out.push({ id: c.id, slug: c.slug, name: c.displayName, city: c.address?.[0]?.city ?? "x", word });
    await sleep(700);
  }
  return out;
}

type Person = { name: string; positions: string[]; gender: string; realPerson: boolean };
function detail(h: string) {
  // The page streams its data as escaped JSON inside self.__next_f.push chunks.
  const s = h.replace(/\\"/g, '"');
  const num = (k: string) => { const m = s.match(new RegExp(`"${k}":(-?\\d+)`)); return m ? Number(m[1]) : null; };
  const persons: Person[] = [];
  const pm = s.match(/"persons":(\[[^\]]*?(?:\][^\]]*?)*?\])\s*[,}]/);
  if (pm) { try { persons.push(...JSON.parse(pm[1])); } catch { /* fall back below */ } }
  if (!persons.length) for (const m of s.matchAll(/\{"name":"([^"]+)","positions":\[([^\]]*)\][^}]*?"gender":"(\w+)"/g)) persons.push({ name: m[1], positions: m[2].replace(/"/g, "").split(","), gender: m[3], realPerson: true });
  const web = s.match(/"(?:homepage|website|url)":"(https?:\/\/(?!www\.hitta|cdn\.|www\.rating)[^"]+)"/)?.[1] ?? null;
  return { turnover: num("turnover"), year: num("turnoverYear"), employees: num("employees"), persons, web };
}

const seen = new Set<string>();
const hits: Hit[] = [];
for (const w of WORDS) {
  const r = await search(w);
  for (const h of r) if (!seen.has(h.id)) { seen.add(h.id); hits.push(h); }
  console.error(`${w}: ${r.length} companies (${hits.length} unique)`);
}

const kept: any[] = [];
let checked = 0;
for (const c of hits) {
  if (kept.length >= MAX) break;
  if (!/\bAB\b|aktiebolag/i.test(c.name)) continue;   // sole traders have no public turnover
  const h = await get(`https://www.hitta.se/${c.slug}/${encodeURIComponent(c.city.toLowerCase())}/f%C3%B6retag/${c.id}`);
  checked++;
  await sleep(600);
  if (!h) continue;
  const d = detail(h);
  if (d.turnover == null || d.turnover < MIN_TKR || d.turnover > MAX_TKR) continue;
  if (d.employees != null && d.employees > MAX_EMPLOYEES) continue;
  const real = d.persons.filter((p) => p.realPerson !== false);
  const vd = real.find((p) => p.positions.some((x) => /^VD$|Verkställande direktör/i.test(x.trim())));
  const men = [...new Set(real.filter((p) => p.gender === "MALE").map((p) => p.name))];
  const man = vd ? (vd.gender === "MALE" ? vd.name : null) : men.length === 1 ? men[0] : null;
  if (!man) continue;
  kept.push({ man, company: c.name, turnover_tkr: d.turnover, year: d.year, employees: d.employees, city: c.city, word: c.word, hitta: `https://www.hitta.se/verksamhet/${c.slug}-${c.id}`, web: d.web });
  console.error(`  keep ${man} · ${c.name} · ${d.turnover} tkr · ${d.employees ?? "?"} emp`);
}

const dir = path.join(os.homedir(), "Library/Application Support/outreach/hitta-find");
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `${new Date().toISOString().slice(0, 10)}.json`);
fs.writeFileSync(file, JSON.stringify({ words: WORDS, companies: hits.length, checked, kept }, null, 2));
console.log(`${hits.length} companies, ${checked} pages read, ${kept.length} kept → ${file}`);
// Full legal names read badly; the finder gets "First Last (Company AB, hitta link)" so it can find the man and his recognition.
const short = (n: string) => { const p = n.split(/\s+/); return p.length > 2 ? `${p[0]} ${p[p.length - 1]}` : n; };
console.log(`--people "${kept.map((k) => `${short(k.man)} (owner of ${k.company}, ${k.turnover_tkr} tkr ${k.year}, ${k.hitta})`).join("; ")}"`);
