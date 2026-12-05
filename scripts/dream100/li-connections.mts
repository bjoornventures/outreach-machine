// Adam's LinkedIn 1st-degree connections, read through the machine's own browser (his login is in it), so test T14 can scale past the hub
// without asking him for an export (27 Nov 2026: the hub's own Swedish men ran dry after 56 checked, 7 passed = 12.5% vs 1% for outside lists).
//
//   npx tsx scripts/dream100/li-connections.mts                 # read up to 1,200 rows → ~/Library/Application Support/outreach/li-connections.json
//   npx tsx scripts/dream100/li-connections.mts --max 300
//   npx tsx scripts/dream100/li-connections.mts --pick 20        # from the saved file: Swedish men whose headline says they sell under their own
//                                                                  name, not yet in the hub or rejected → li-connections-pick.txt (links, "; ")
//
// Reads only: it opens one tab of its own (never his Chrome), scrolls the list at a person's pace and closes the tab.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const APP = path.join(os.homedir(), "Library", "Application Support", "outreach");
const OUT = path.join(APP, "li-connections.json");
const PICK = path.join(APP, "li-connections-pick.txt");
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = (a: number, b: number) => sleep((a + Math.random() * (b - a)) * 1000);
type Row = { name: string; headline: string; href: string; connected?: string };

async function read(max: number): Promise<Row[]> {
  const { browser } = await import("../sender/browser.mts");
  const t = browser("tab", "create", "--url", "about:blank") as { result?: { browserPageId?: string } };
  const PAGE = t.result?.browserPageId ?? "";
  if (!PAGE) throw new Error("no tab");
  const p = (...a: string[]) => browser(...a, "--page", PAGE) as { result?: { result?: unknown } };
  const ev = (js: string): unknown => p("eval", "--expression", js).result?.result;
  const rows = new Map<string, Row>();
  try {
    p("goto", "--url", "https://www.linkedin.com/mynetwork/invite-connect/connections/"); p("wait", "--load", "load"); await jitter(7, 11);
    if (!/connections/i.test(String(ev("document.title")))) throw new Error(`not the connections page: ${String(ev("location.href"))}`);
    // each card: a profile link holding the name + headline text, then "Connected on <date>"
    const GRAB = `JSON.stringify(Array.from(document.querySelectorAll('a[href*="/in/"]')).map(a => ({ href: a.href.split('?')[0], t: a.innerText.trim() }))
      .filter(x => x.t).map(x => { const l = x.t.split(/\\n+/).map(s => s.trim()).filter(Boolean); return { href: x.href, name: l[0] || '', headline: l.slice(1).join(' ') }; }))`;
    for (let i = 0, still = 0; rows.size < max && still < 4 && i < 400; i++) {
      const before = rows.size;
      for (const r of JSON.parse(String(ev(GRAB) || "[]")) as Row[]) if (r.name && !rows.has(r.href)) rows.set(r.href, r);
      still = rows.size === before ? still + 1 : 0;
      // the list grows by a "Show more results" button at the bottom, or by scrolling into it
      ev(`(() => { const b = Array.from(document.querySelectorAll('button')).find(x => /^(show more results|load more|visa fler( resultat)?)$/i.test(x.innerText.trim())); if (b) { b.click(); return 'btn'; } window.scrollTo(0, document.body.scrollHeight); const m = document.querySelector('main'); if (m) m.scrollTop = m.scrollHeight; return 'scroll'; })()`);
      await jitter(2.5, 5);
      if (i % 10 === 9) process.stderr.write(`  ${rows.size} rows\n`);
    }
  } finally { browser("tab", "close", "--page", PAGE); }
  return [...rows.values()];
}

// Swedish signal in the headline (the connections list shows no location): Swedish words, letters or an AB
const SV = /[åäöÅÄÖ]|\b(AB|och|jag|hjälper|för|med|föreläsare|författare|grundare|ägare|vd|podd|podcast?värd|tränare|företagare|ledarskap|försäljning|säljare|entreprenör)\b/i;
// sells under his own name (the T14 filter)
const SELLS = /coach|föreläsare|speaker|talare|podd|podcast|författare|author|mentor|hjälper|helping|grundare|founder|utbildare|kurs|program|träna|keynote|expert/i;
// not a buyer (the finder's own disqualifiers: consultancies, employees, agencies, recruiters)
const OUTX = /konsult|consult|partner at|recruit|rekryt|byrå|agency|säljchef|account manager|anställd|student|söker jobb|looking for|open to work|account executive|sdr\b|bdr\b/i;
// first names that are women's (the ICP is men only); the finder checks again
const WOMEN = /^(anna|maria|sara|sarah|emma|elin|johanna|karin|linda|lisa|malin|sofia|sofie|ida|hanna|jenny|camilla|frida|caroline|therese|jessica|petra|helena|eva|lena|åsa|annika|cecilia|maja|louise|josefin|matilda|amanda|julia|linnea|ebba|klara|moa|my|tove|lotta|kristina|katarina|charlotte|susanne|monica|ulrika|helen|marie|madeleine|emelie|emilie|jennifer|nathalie|natalie|rebecca|rebecka|anneli|annelie|mia|nina|pia|ann|anne|kim|jasmine|alexandra|sanna|stina|ellen|alice|olivia|wilma|agnes|lovisa|sandra|veronica|victoria|viktoria|jonna|elsa|ylva|gunilla|birgitta|margareta|ingrid|christina|kristin|kerstin|marina|michelle|nicole|jane|kate|rachel|laura|jessica|amy|lauren|megan|ashley|samantha|stephanie|melissa|heather|rebecca|emily|hannah|chloe|sophie|grace|lucy|ella|zoe|kelly|tiffany|claire|nicola|tanya|tara|diana|denise|donna|lisa|tina|wendy|beth|carol|karen|susan|nancy|betty|dorothy|sharon|michelle|angela|brenda|pamela|kathleen|christine|debra|catherine|carolyn|janet|ruth|maria|joyce|virginia|judith|cheryl|martha|megan|andrea|ann|alice|jean|doris|kathryn|julie|teresa|gloria|evelyn|sara|joan|ashley|marilyn|frances|kristen|natasha|valentina|daniela|gabriela|isabella|isabel|carmen|lucia|marta|paula|silvia|elena|irina|olga|svetlana|anastasia|ekaterina|yulia|priya|neha|pooja|anjali|aisha|fatima|leila|yasmin|noor|sana|zara|amira)$/i;

async function pick(n: number): Promise<void> {
  const rows = JSON.parse(fs.readFileSync(OUT, "utf8")) as Row[];
  const { loadEnv } = await import("../_env.mjs"); loadEnv();
  const { db } = await import("../../lib/db.ts");
  const slug = (u: string) => (u.match(/\/in\/([^/?#]+)/)?.[1] ?? "").toLowerCase();
  const known = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data } = await db.from("contacts").select("linkedin_url").not("linkedin_url", "is", null).range(from, from + 999);
    for (const r of (data ?? []) as { linkedin_url: string }[]) known.add(slug(r.linkedin_url));
    if ((data ?? []).length < 1000) break;
  }
  const rejects = (() => { try { return JSON.stringify(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "rejects.json"), "utf8"))).toLowerCase(); } catch { return ""; } })();
  const hits = rows.filter((r) => SV.test(r.headline) && SELLS.test(r.headline) && !OUTX.test(r.headline)
    && !WOMEN.test(r.name.split(/\s+/)[0] ?? "") && !known.has(slug(r.href)) && !rejects.includes(r.name.toLowerCase()));
  console.log(`${rows.length} connections · ${rows.filter((r) => SV.test(r.headline)).length} Swedish-looking · ${hits.length} men who sell, new to the hub`);
  for (const h of hits.slice(0, n)) console.log(`  ${h.name} | ${h.headline.slice(0, 110)} | ${h.href}`);
  fs.writeFileSync(PICK, hits.slice(0, n).map((h) => h.href).join("; "));
  fs.writeFileSync(path.join(APP, "li-connections-hits.json"), JSON.stringify(hits, null, 1));
  console.log(`→ ${PICK}`);
}

if (process.argv.includes("--pick")) await pick(Number(arg("--pick") ?? 20));
else {
  const rows = await read(Number(arg("--max") ?? 1200));
  fs.writeFileSync(OUT, JSON.stringify(rows, null, 1));
  console.log(`${rows.length} connections → ${OUT}`);
}
