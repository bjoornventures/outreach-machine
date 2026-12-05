// The LinkedIn-side Swedish finder (21 Nov 2026).
//
// Why: Swedish supply is the constraint (0 Swedes waiting for a first message on 21 Nov), and every other source is dry: the harvester
// (~20 names left, public figures), ig-find (hashtags and second hop, 0 inserted), yt-find (craft niches, 0). The newest yeses all came
// from LinkedIn (accept → LinkedIn first message → yes in minutes), so the people who are active there are the ones to find.
//
//   1. LinkedIn people search in the machine's own browser (CDP 9353, Adam's LinkedIn login, never his Chrome), Sweden filter, Swedish
//      coach/mentor keywords, 2 pages each, with pauses like a person.
//   2. Drop known cards (by LinkedIn slug and name), Swedish rejects, earlier runs (seen.json), women's first names, companies.
//   3. A haiku look at the headlines: ONE man selling his own coaching, mentoring, talks or consulting (not an employee, not a student).
//   4. Hand the survivors to `source.mts --people … --li` with the LinkedIn facts, for the money check (1 MSEK floor), one video, the card.
//
// Usage:
//   npx tsx --env-file=.env.local scripts/dream100/li-find.mts [--queries "a|b"] [--pages 2] [--max 15] [--source] [--dry]
// Without --source it only writes the list (~/Library/Application Support/outreach/li-find/<date>.json) and prints the --people line.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { db } from "@/lib/db";
import { runClaude, extractJson } from "@/lib/claude";
import { browser } from "../sender/browser.mts";

process.env.MACHINE_BROWSER ??= "machine";
const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > -1 ? process.argv[i + 1] : undefined; };
const has = (k: string) => process.argv.includes(`--${k}`);

// the words the Swedes who said yes use about themselves (sales, business, mindset, money, leadership, fitness)
const QUERIES = (arg("queries") ?? [
  "affärscoach", "mentor entreprenörer", "coach för entreprenörer", "föreläsare och coach", "grundare coach", "ledarskapscoach",
  "mental tränare", "onlinecoach", "business coach", "keynote speaker", "executive coach",
  // 21 Nov: "säljcoach"/"affärscoach" gave employees, plain "coach" gave small PTs; these lean to owners with a name and an audience
  "föreläsare ledarskap", "grundare utbildning", "coach för män", "författare föreläsare", "podcast coach", "grundare akademi",
].join("|")).split("|").map((q) => q.trim()).filter(Boolean);
const PAGES = Number(arg("pages") ?? 2);
const MAX = Number(arg("max") ?? 15);
const SWEDEN = "105117694";
const OUT_DIR = path.join(os.homedir(), "Library", "Application Support", "outreach", "li-find");
const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Makassar" });
const log = (l: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${l}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = (a: number, b: number) => sleep((a + Math.random() * (b - a)) * 1000);

// the same women's names as ig-find.mts (ICP = male coaches, [[feedback_icp_coaches_no_womens_niches]]); unknown names pass
const WOMEN = new Set(("anna maria eva karin sara sofia emma elin ida julia hanna johanna linda malin camilla jessica caroline cecilia frida lisa "
  + "helena louise emelie josefin therese sandra jenny annika ulrika petra susanne ann åsa lena kristina katarina madeleine matilda moa "
  + "amanda alexandra jennifer nathalie rebecca victoria wilma ebba alva klara agnes elsa stina tove mikaela diana hanan erma "
  + "elisabeth monica marie maja linn lotta pia anneli charlotte jeanette sanna tina yvonne gabriella fanny isabella nina olivia "
  + "lina natalie natalia clara mia kendra jessie emilia felicia evelina sofie amelia my ellen saga tilda irene jennie anna-greta "
  + "maria-louise ingrid birgitta margareta kerstin marianne gunilla agneta inger christina carina helen catharina mona eleonor").split(" "));
const NOT_A_PERSON = /\b(ab|aktiebolag|byrå|agency|group|kommun|förening|akademi|academy)\b/i;
const firstName = (n: string) => n.replace(/[^\p{L}\s-]/gu, " ").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
const slugOf = (u: string) => (u.match(/linkedin\.com\/in\/([^/?#]+)/i)?.[1] ?? "").toLowerCase();

// ── 1. search ───────────────────────────────────────────────────────────────────────────────────
type Hit = { name: string; url: string; headline: string; place: string; query: string };
const t = browser("tab", "create", "--url", "about:blank");
const PAGE = String((t.result as { browserPageId?: string } | undefined)?.browserPageId ?? "");
if (!PAGE) { log(`no tab in the machine's browser: ${JSON.stringify(t.error ?? null).slice(0, 160)}`); process.exit(1); }
const page = (...a: string[]) => browser(...a, "--page", PAGE);
// one result card = the list item around a /in/ link: name line, headline, place (LinkedIn's class names change, the text order does not)
const READ = `JSON.stringify((() => {
  const out = []; const seen = new Set();
  for (const a of document.querySelectorAll('main a[href*="/in/"]')) {
    const href = a.href.split('?')[0]; if (seen.has(href)) continue;
    const li = a.closest('li') || a.closest('[data-view-name]') || a.parentElement?.parentElement?.parentElement; if (!li) continue;
    const lines = (li.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean).filter((s) => !/^(•\\s*)?(1st|2nd|3rd\\+?)$/.test(s) && !/^View .*profile$/i.test(s));
    if (lines.length < 3) continue;
    const name = lines[0].replace(/\\s*•\\s*(1st|2nd|3rd\\+?)\\s*$/, '').trim();
    if (!name || /LinkedIn Member/i.test(name) || /mutual connection/i.test(name)) continue;
    seen.add(href); out.push({ name, url: href, headline: lines[1] || '', place: lines[2] || '' });
  }
  return { blocked: /unusual activity|verify (it.s you|your identity)|security check|captcha|reached the (commercial|monthly) (use )?limit/i.test(document.body.innerText || ''), out };
})())`;
const hits = new Map<string, Hit>();
let stop = "";
outer: for (const q of QUERIES) {
  for (let p = 1; p <= PAGES; p++) {
    const url = `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q)}&geoUrn=%5B%22${SWEDEN}%22%5D&origin=FACETED_SEARCH${p > 1 ? `&page=${p}` : ""}`;
    page("goto", "--url", url); page("wait", "--load", "load");
    await jitter(6, 11);
    let j: { blocked: boolean; out: { name: string; url: string; headline: string; place: string }[] } = { blocked: false, out: [] };
    // 21 Nov: "affärscoach" read 0 once while the list was still loading; one more look after a pause
    for (let k = 0; k < 2 && !j.out?.length && !j.blocked; k++) {
      if (k) await jitter(5, 8);
      const r = page("eval", "--expression", READ).result as { result?: unknown } | undefined;
      try { j = JSON.parse(String(r?.result ?? "{}")); } catch { /* empty page */ }
    }
    if (j.blocked) { stop = `LinkedIn showed a limit or a check on "${q}" page ${p}`; break outer; }
    for (const h of j.out ?? []) if (!hits.has(slugOf(h.url))) hits.set(slugOf(h.url), { ...h, query: q });
    log(`"${q}" page ${p}: ${j.out?.length ?? 0} people, ${hits.size} so far`);
    if (!j.out?.length) break;
  }
  await jitter(4, 9);
}
page("tab", "close");
if (stop) log(`stopped: ${stop}`);

// ── 2. drop who we know ─────────────────────────────────────────────────────────────────────────
const knownSlugs = new Set<string>(), knownNames = new Set<string>();
for (let from = 0; ; from += 1000) {
  const { data } = await db.from("contacts").select("full_name,linkedin_url,linkedin_username").range(from, from + 999);
  for (const r of data ?? []) {
    if (r.linkedin_url) knownSlugs.add(slugOf(String(r.linkedin_url)));
    if (r.linkedin_username) knownSlugs.add(String(r.linkedin_username).toLowerCase());
    if (r.full_name) knownNames.add(String(r.full_name).toLowerCase().trim());
  }
  if (!data || data.length < 1000) break;
}
for (const r of JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "rejects.json"), "utf8")) as { name: string }[]) knownNames.add(r.name.replace(/\s*\(.*?\)\s*/g, " ").toLowerCase().trim());
const seenFile = path.join(OUT_DIR, "seen.json");
let seen: Record<string, string> = {}; try { seen = JSON.parse(fs.readFileSync(seenFile, "utf8")); } catch { /* first run */ }
const why: Record<string, string> = {};
let keep: Hit[] = [];
for (const [s, h] of hits) {
  if (seen[s]) continue;
  const no = knownSlugs.has(s) ? "already a card" : knownNames.has(h.name.toLowerCase()) ? "already a card or a reject (name)"
    : WOMEN.has(firstName(h.name)) ? "woman's name" : NOT_A_PERSON.test(h.name) ? "a company, not a person" : null;
  if (no) why[s] = no; else keep.push(h);
}
log(`${hits.size} people found, ${keep.length} new men`);

// ── 3. the headlines: one man selling his own service ─────────────────────────────────────────────
if (keep.length && !has("no-screen")) {
  try {
    const lines = keep.map((h, i) => `${i}. ${h.name} | ${h.place} | ${h.headline.slice(0, 260)}`);
    const prompt = `Swedish LinkedIn profiles (name | place | headline). For each, decide if it is ONE MAN (not a woman) who runs his OWN business selling something a coach, mentor, trainer, consultant or speaker sells to adults or companies (coaching, mentoring, a course or program, talks, consulting under his own name or his own small firm). No: employees of someone else's company (a "Head of", "Manager at", HR, a sports club coach or tennis/football coach), students, job seekers, recruiters, therapists in public care. Also no (21 Nov: 15 of 15 such were rejected by the money check, a floor of 1 MSEK a year): a plain personal trainer, PT, kostrådgivare, massör, gym coach or "coach" with nothing else; a one-word or job-title-only headline. Yes needs a sign of a real business with an audience: founder/grundare/VD of his own coaching or education firm, an author, a podcast, a keynote speaker, an online program or academy, a known brand. When in doubt between a small PT and an owner with an audience, say no.\nReturn JSON only: {"keep":[index,...],"no":{"index":"short reason"}}.\n\n${lines.join("\n")}`;
    const j = extractJson<{ keep?: number[]; no?: Record<string, string> }>(await runClaude({ prompt, model: "haiku", noMcp: true, timeoutMs: 180_000, label: "li-find-screen" } as Parameters<typeof runClaude>[0]));
    const ok = new Set(j.keep ?? []);
    const before = keep.length;
    keep.forEach((h, i) => { if (!ok.has(i)) why[slugOf(h.url)] = `headline: ${j.no?.[String(i)] ?? "not one man selling his own service"}`; });
    keep = keep.filter((_, i) => ok.has(i));
    log(`headline screen: ${keep.length} of ${before} look like one man selling his own coaching`);
  } catch (e) { log(`headline screen failed, all go on (${(e as Error).message.slice(0, 120)})`); }
}
const found = keep.slice(0, MAX);
for (const h of keep.slice(MAX)) why[slugOf(h.url)] = "over --max this run";

// ── 4. write it down, and hand on ─────────────────────────────────────────────────────────────────
fs.mkdirSync(OUT_DIR, { recursive: true });
const at = new Date().toISOString();
// "over --max" is not remembered: those come back next run
for (const [s] of hits) if (!(s in seen) && why[s] !== "over --max this run") seen[s] = `${at.slice(0, 10)} ${found.some((f) => slugOf(f.url) === s) ? "handed on" : why[s] ?? "?"}`;
if (!has("dry")) fs.writeFileSync(seenFile, JSON.stringify(seen, null, 1));
fs.writeFileSync(path.join(OUT_DIR, `${day}.json`), JSON.stringify({ at, queries: QUERIES, people: hits.size, stop, found, why }, null, 1));
const clean = (s: string) => s.replace(/[;"]/g, ",");
const people = found.map((f) => `${clean(f.name)} (LinkedIn ${f.url}, ${clean(f.place)}, headline: "${clean(f.headline.slice(0, 200))}")`);
for (const p of people) console.log("  " + p);
if (has("source") && people.length) {
  log("handing them to source.mts --people --li (the money check, one video, the card)");
  const r = spawnSync("npx", ["tsx", "--env-file=.env.local", "scripts/dream100/source.mts", "--people", people.join("; "), "--li"], { cwd: process.cwd(), stdio: "inherit", timeout: 120 * 60_000 });
  process.exit(r.status ?? 1);
}
