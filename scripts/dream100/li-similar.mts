// T52 (4 Dec 2026): LinkedIn's own look-alikes ("More profiles for you" / "People also viewed") of the Swedes who said yes, as a Swedish source.
// Why: every Swedish research lane passed 0 since 30 Nov (31 lanes, ~1,300 researched), T51 register-first 0 of 95, and T41 (Instagram's
// similar accounts) gave PTs under 1 MSEK. Every Swedish call came from LinkedIn-type sellers (Anders, Tage, Patrik, Tage, Daniel, Kent):
// B2B coaches, speakers and authors, the money-heavy end. T14 (his own LinkedIn network) passed 12% against 1% for outside lists; LinkedIn's
// look-alike rail on those same men is the next ring out and no lane has read it.
//
//   npx tsx scripts/dream100/li-similar.mts [--seeds "https://www.linkedin.com/in/x/,..."]   # read → li-similar.json
//   npx tsx scripts/dream100/li-similar.mts --pick 20                                     # Swedish men who sell, new to the hub → li-similar-pick.txt
//
// Reads only: one tab of its own in the machine browser (never his Chrome, never Orca, no Apify), opens each seed's profile, reads the
// right-rail profile links, closes the tab. Never connects, follows or messages.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const APP = path.join(os.homedir(), "Library", "Application Support", "outreach");
// T53 (4 Dec 2026): --en reads the same rail on the ENGLISH men who replied on LinkedIn (T48 gave 2 yes of 4 first messages there:
// Jonas Ljung, Isak Rudd; English email/IG/FB 0-1%). Own files, so the Swedish ring is never mixed in.
const EN = process.argv.includes("--en");
const OUT = path.join(APP, EN ? "li-similar-en.json" : "li-similar.json");
const PICK = path.join(APP, EN ? "li-similar-en-pick.txt" : "li-similar-pick.txt");
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = (a: number, b: number) => sleep((a + Math.random() * (b - a)) * 1000);
type Row = { href: string; name: string; headline: string; from: string[] };
const slug = (u: string) => decodeURIComponent(u.match(/\/in\/([^/?#]+)/)?.[1] ?? "").toLowerCase();

// the Swedish LinkedIn yeses and booked calls
const SEEDS = [
  "https://www.linkedin.com/in/handle-ef4dc/", "https://www.linkedin.com/in/handle-0f8b0/", "https://www.linkedin.com/in/handle-6c162/",
  "https://www.linkedin.com/in/handle-54b00/", "https://www.linkedin.com/in/handle-2dd8a/", "https://www.linkedin.com/in/handle-09cfe/",
  "https://www.linkedin.com/in/handle-09d30/",
];

async function read(seeds: string[]): Promise<Row[]> {
  const { browser } = await import("../sender/browser.mts");
  let PAGE = "";
  for (let i = 0; i < 40 && !PAGE; i++) {   // the send lanes borrow the same browser: wait for a free tab
    const t = browser("tab", "create", "--url", "about:blank") as { result?: { browserPageId?: string } };
    PAGE = t.result?.browserPageId ?? "";
    if (!PAGE) await sleep(20_000);
  }
  if (!PAGE) throw new Error("no tab");
  const p = (...a: string[]) => browser(...a, "--page", PAGE) as { result?: { result?: unknown } };
  const ev = (js: string): unknown => p("eval", "--expression", js).result?.result;
  const rows = new Map<string, Row>();
  const old: Row[] = (() => { try { return JSON.parse(fs.readFileSync(OUT, "utf8")).rows ?? []; } catch { return []; } })();
  for (const r of old) rows.set(slug(r.href), r);
  try {
    for (const seed of seeds) {
      const me = slug(seed);
      p("goto", "--url", seed); p("wait", "--load", "load"); await jitter(7, 11);
      if (/login|authwall|checkpoint/i.test(String(ev("location.href")))) throw new Error(`LinkedIn login needed (${String(ev("location.href"))})`);
      ev("window.scrollTo(0, 1600)"); await jitter(3, 5);   // the right rail loads lazily
      // right rail = <aside>; each card is a profile link whose text is name, degree, headline
      const GRAB = `JSON.stringify(Array.from(document.querySelectorAll('aside a[href*="/in/"]')).map(a => ({ href: a.href.split('?')[0], t: (a.closest('li') || a).innerText.trim() }))
        .filter(x => x.t).map(x => { const l = x.t.split(/\\n+/).map(s => s.trim()).filter(s => s && !/^(·|•|1st|2nd|3rd|3rd\\+|connect|follow|message|anslut|följ|meddelande|view profile|visa profil|· (1st|2nd|3rd\\+?))$/i.test(s)); return { href: x.href, name: l[0] || '', headline: l.slice(1).join(' ') }; }))`;
      let n = 0;
      for (const r of JSON.parse(String(ev(GRAB) || "[]")) as { href: string; name: string; headline: string }[]) {
        const s = slug(r.href);
        if (!s || s === me || !r.name) continue;
        const cur = rows.get(s);
        if (cur) { if (!cur.from.includes(me)) cur.from.push(me); if (!cur.headline && r.headline) cur.headline = r.headline; }
        else { rows.set(s, { href: `https://www.linkedin.com/in/${s}/`, name: r.name.replace(/\s*[·•].*$/, ""), headline: r.headline, from: [me] }); n++; }
      }
      process.stderr.write(`  ${me}: +${n} (in all ${rows.size})\n`);
      fs.writeFileSync(OUT, JSON.stringify({ rows: [...rows.values()], partial: true }, null, 1));
      await jitter(10, 18);   // a person's pace between profiles
    }
  } finally { browser("tab", "close", "--page", PAGE); }
  return [...rows.values()];
}

// the li-connections.mts filters: Swedish signal in the headline, sells under his own name, not a buyer-out, not a woman's first name
const SV = /[åäöÅÄÖ]|\b(AB|och|jag|hjälper|för|med|föreläsare|författare|grundare|ägare|vd|podd|podcast?värd|tränare|företagare|ledarskap|försäljning|säljare|entreprenör|sverige|stockholm|göteborg|malmö)\b/i;
const SELLS = /coach|föreläsare|speaker|talare|podd|podcast|författare|author|mentor|hjälper|helping|grundare|founder|utbildare|kurs|program|träna|keynote|expert|ägare|owner/i;
const OUTX = /web design|digital marketing|marketing agency|\bagency\b|studio\b|konsult|consult|partner at|recruit|rekryt|byrå|agency|säljchef|account manager|anställd|student|söker jobb|looking for|open to work|account executive|sdr\b|bdr\b|hr-|\bhr\b/i;
const WOMEN = /^(anna|maria|sara|sarah|emma|elin|johanna|karin|linda|lisa|malin|sofia|sofie|ida|hanna|jenny|camilla|frida|caroline|therese|jessica|petra|helena|eva|lena|åsa|annika|cecilia|maja|louise|josefin|matilda|amanda|julia|linnea|ebba|klara|moa|my|tove|lotta|kristina|katarina|charlotte|susanne|monica|ulrika|helen|marie|madeleine|emelie|emilie|jennifer|nathalie|natalie|rebecca|rebecka|anneli|annelie|mia|nina|pia|ann|anne|jasmine|alexandra|sanna|stina|ellen|alice|olivia|wilma|agnes|lovisa|sandra|veronica|victoria|viktoria|jonna|elsa|ylva|gunilla|birgitta|margareta|ingrid|christina|kristin|kerstin|marina|michelle|nicole|liselotte|carina|catharina|anette|annette|jeanette|marika|mikaela|michaela|paulina|pernilla|sabina|tina|yvonne|ewa|elisabeth|elisabet|lena|gabriella|isabella|hillevi|tuva|vera|siri|astrid|bodil|ulrica|ann|desirée|desiree|towe|silvana|paulina|lucia|danielle|aisha|ana|annette|amanda|ellinor|clara)$/i;

const WOMEN_EN = /^(mary|patricia|jennifer|linda|elizabeth|barbara|susan|jessica|sarah|karen|lisa|nancy|betty|sandra|margaret|ashley|kimberly|emily|donna|michelle|carol|amanda|melissa|deborah|stephanie|dorothy|rebecca|sharon|laura|cynthia|amy|kathleen|angela|shirley|brenda|emma|anna|pamela|nicole|samantha|katherine|christine|helen|debra|rachel|carolyn|janet|maria|catherine|heather|diane|olivia|julie|joyce|victoria|ruth|virginia|lauren|kelly|christina|joan|evelyn|judith|andrea|hannah|megan|cheryl|jacqueline|martha|madison|teresa|gloria|sara|janice|ann|kathryn|abigail|sophia|frances|jean|alice|judy|isabella|julia|grace|amber|denise|danielle|marilyn|beverly|charlotte|natalie|theresa|diana|brittany|doris|kayla|alexis|lori|marie|tina|sue|jo|jill|jane|kate|katie|claire|lucy|sophie|chloe|ellie|holly|zoe|gemma|kirsty|nina|tara|vicky|dana|erin|shweta|priya|aisha|fatima|silvia|oyinkansola|vruushali|fernanda|lise|jen|jenn|tash|natasha|kacee|angie|kristen|kristi|kim|tracy|tracey|stacy|stacey|wendy|jodi|jody|becky|beth|mandy|carly|kelsey|courtney|brooke|whitney|erica|erika|monica|veronica|leslie|shannon|crystal|tiffany|vanessa|melanie|rosie|naomi|leah|ruby|georgia|eleanor|harriet|bethany|lindsay|lindsey|jillian|gina|tanya|tonya|dawn|robin|kerry|carrie|cassie|sonia|sonja|anita|deepa|neha|pooja|anjali|nadia|yasmin|layla|mariana|gabriela|daniela|carolina|alejandra|paula|ines|ines|lea|sabrina|janine|nadine|simone|bianca|tammy|shama|sheila|joanne|jo-anne|lynn|lynne|marcia|terri|terry-ann|nikki|niki|lexi|alexa|ali|sally|penny|jacqui|jackie|maggie|meg|molly|polly|ivy|iris|rose|daisy|violet|hazel)$/i;

async function pick(n: number): Promise<void> {
  const { rows } = JSON.parse(fs.readFileSync(OUT, "utf8")) as { rows: Row[] };
  const { loadEnv } = await import("../_env.mjs"); loadEnv();
  const { db } = await import("../../lib/db.ts");
  const known = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data } = await db.from("contacts").select("linkedin_url,full_name").range(from, from + 999);
    for (const r of (data ?? []) as { linkedin_url: string | null; full_name: string | null }[]) {
      if (r.linkedin_url) known.add(slug(r.linkedin_url));
      if (r.full_name) known.add(r.full_name.toLowerCase());
    }
    if ((data ?? []).length < 1000) break;
  }
  // 4 Dec 2026: English rejects live in rejects.en.json; T53 run 1 read only the Swedish file
  const rejects = ["rejects.json", "rejects.en.json"].map((f) => { try { return JSON.stringify(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, f), "utf8"))).toLowerCase(); } catch { return ""; } }).join("\n");
  // 4 Dec 2026 run 1: Hugo Björk, Carl Falk, Jonas Tate (Swedish men, English headlines) were dropped on the headline alone. The rail
  // only shows people next to Swedish seeds, so an English headline that says coach/speaker goes to the finder, which checks Swedish itself.
  // 4 Dec 2026: "Mattias Ahl 🎯", "Tray-Hugh Pryce Salmi Esq FRSA" slipped past known/rejects on the raw rail name
  const clean = (n: string) => n.replace(/[^\p{L}\s'.-]/gu, " ").replace(/\b(dr|mr|esq|frsa|mba|phd|cpa|pcc|acc|mcc)\b\.?/gi, " ").replace(/\s+/g, " ").trim().toLowerCase();
  const first2 = (n: string) => clean(n).split(" ").slice(0, 2).join(" ");
  const hits = rows.filter((r) => (EN ? !SV.test(r.headline) && /\b(coach|speaker|keynote|author|mentor|trainer|podcast|host)\b/i.test(r.headline) && !WOMEN_EN.test(r.name.split(/\s+/)[0] ?? "") : SV.test(r.headline) || /\b(coach|speaker|keynote|author|mentor)\b/i.test(r.headline)) && SELLS.test(r.headline) && !OUTX.test(r.headline)
    && !WOMEN.test(clean(r.name).split(" ")[0] ?? "") && !WOMEN_EN.test(clean(r.name).split(" ")[0] ?? "") && !known.has(slug(r.href)) && !known.has(r.name.toLowerCase()) && !known.has(first2(r.name)) && !rejects.includes(first2(r.name)))
    .sort((a, b) => b.from.length - a.from.length);   // named by several yeses first: the closest look-alikes
  console.log(`${rows.length} profiles · ${rows.filter((r) => SV.test(r.headline)).length} Swedish-looking · ${hits.length} men who sell, new to the hub`);
  for (const h of hits.slice(0, n)) console.log(`  ${h.name} | ${h.headline.slice(0, 100)} | like ${h.from.join("+")}`);
  fs.writeFileSync(PICK, hits.slice(0, n).map((h) => `${h.name} (${h.href}, "${h.headline.slice(0, 120)}", LinkedIn lists him next to ${h.from.join(", ")}, ${EN ? "English men who replied" : "Swedes who said yes"})`).join("; "));
  console.log(`→ ${PICK}`);
}

// --hub-seeds: every Swedish man in the hub who replied or booked and has a LinkedIn profile (the second ring, 4 Dec 2026)
async function hubSeeds(): Promise<string[]> {
  const { loadEnv } = await import("../_env.mjs"); loadEnv();
  const { db } = await import("../../lib/db.ts");
  if (EN) {   // T53: every English man who wrote back and has LinkedIn, minus the ones the finder or he threw out
    // ring 2 (4 Dec 07:58 Bali): --hub-all N = the N newest English men the finder passed who have LinkedIn (ring 1 read the 22 repliers'
    // rails: 204 profiles, 2 of 20 passed; their rails are used up, so ring 2 reads the rails of men already judged right)
    const all = process.argv.includes("--hub-all");
    let q = db.from("contacts").select("linkedin_url,tags").eq("market", "en").not("linkedin_url", "is", null);
    if (!all) q = q.not("last_inbound_at", "is", null);
    const { data } = await q.order("created_at", { ascending: false }).limit(all ? Number(arg("--hub-all") ?? 60) : 500);
    return ((data ?? []) as { linkedin_url: string; tags: string[] | null }[])
      .filter((c) => /linkedin\.com\/in\//.test(c.linkedin_url) && !(c.tags ?? []).some((t) => /^(rejected|robot-yes|not-a-fit)$/.test(t)))
      .map((c) => `https://www.linkedin.com/in/${c.linkedin_url.match(/\/in\/([^/?#]+)/)![1]}/`);
  }
  const { data } = await db.from("contacts").select("linkedin_url,tags,status").in("status", ["replied", "booked"]).not("linkedin_url", "is", null).limit(500);
  return ((data ?? []) as { linkedin_url: string; tags: string[] | null }[])
    .filter((c) => /linkedin\.com\/in\//.test(c.linkedin_url) && !(c.tags ?? []).some((t) => /^(en|english)$|^t48|^en-/.test(t)))
    .map((c) => `https://www.linkedin.com/in/${c.linkedin_url.match(/\/in\/([^/?#]+)/)![1]}/`);
}

if (process.argv.includes("--pick")) await pick(Number(arg("--pick") ?? 20));
else {
  const seeds = (process.argv.includes("--hub-seeds") ? (await hubSeeds()).join(",") : arg("--seeds") ?? SEEDS.join(",")).split(",").map((s) => s.trim()).filter(Boolean);
  const rows = await read(seeds);
  fs.writeFileSync(OUT, JSON.stringify({ rows }, null, 1));
  console.log(`${seeds.length} seeds: ${rows.length} profiles → ${OUT}`);
}
