// The Swedish universe (30 Nov 2026). Adam: "we started with the actual podcasts or videos and then qualified after that. So we need to find
// everyone with a new process and qualify after that. So that the constraint isn't in the first step."
//
// Until now every Swedish source was a test of 20-40 names from ONE pool (podcast guests, bureaus, Skool, course platforms), and each ended at
// about 10% because the pool was small and most of it failed on MONEY. This turns it around: first EVERY Swedish company in the trades our
// people sell in, with the money already on the row (allabolag: revenue, the CEO's name, the website), then the cheap filters in code, and
// only the best of them through the expensive finder (source.mts --people), a big batch a day.
//
//   npx tsx scripts/dream100/universe-sv.mts --pull            # allabolag through Apify, ~35 search words, raw files kept (skips words already pulled)
//   npx tsx scripts/dream100/universe-sv.mts --build           # filter + dedupe against the hub and rejects + score → universe.json
//   npx tsx scripts/dream100/universe-sv.mts --queue 60        # the next 60 by score into the Swedish finder (tag t30-universe), marked queued
//   npx tsx scripts/dream100/universe-sv.mts --stats           # how many in each state, and the finder's pass rate on what it has checked
//
// Money is the first filter, not the last: revenue >= 1 MSEK (the floor Adam kept on 14 and 24 Nov), a small company (<= 15 people, one man's
// business), the CEO a man. The finder then checks the rest: he sells under his own name, recognition, a face, not a consultancy.

const { loadEnv } = await import("../_env.mjs");
loadEnv();
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
const { db } = await import("../../lib/db");

const DIR = path.join(os.homedir(), "Library", "Application Support", "outreach", "universe-sv");
const RAW = path.join(DIR, "raw");
const UNI = path.join(DIR, "universe.json");
fs.mkdirSync(RAW, { recursive: true });
const ROOT = "/Users/you/outreach-machine";

// what our men sell, in the words a Swedish company register uses
export const WORDS = [
  "coaching", "coach", "mentor", "mentorskap", "föreläsning", "föreläsare", "föredrag", "talare", "personlig utveckling", "självutveckling",
  "ledarskap", "ledarskapsutveckling", "utbildning online", "onlinekurs", "kurser", "akademi", "academy", "personlig träning", "pt", "träning",
  "hälsa", "kost", "nutrition", "mindset", "mental träning", "prestation", "säljträning", "försäljning utbildning", "trading", "investering utbildning",
  "ekonomi utbildning", "podcast", "podd", "retorik", "kommunikation utbildning", "nlp", "terapi", "relation", "parterapi", "yoga", "andning", "författare",
];
const REV_FLOOR_K = 1000;           // 1 MSEK, in the thousands allabolag gives
const REV_CEIL_K = 60_000;          // above this it is a company, not a man's brand
const MAX_EMP = 15;
// industries that are never our man (the finder rejects them anyway; dropping them here saves its time)
const BAD_INDUSTRY = /rekryter|bemanning|redovisning|bokföring|revision|bygg|fastighet|IT-konsult|dataprogram|data-|programvar|grossist|parti|transport|åkeri|restaurang|livsmedel|vård och omsorg|sjukvård|tandvård|apotek|bank|försäkring|juridik|advokat|städ|fordon|bil|el-|vvs|måleri|tryck|reklambyr|webbyr|marknadsföringsbyr/i;
// Swedish women's first names (the CEO on the row): the finder only takes men; this keeps them from costing a check
const WOMEN = new Set(("anna eva maria karin sara kristina lena emma kerstin marie malin ingrid hanna linda jenny annika susanne elin monica birgitta sofia johanna inger carina elisabeth julia ulla katarina linnea marianne amanda helena camilla ida emelie josefin cecilia anneli frida louise therese caroline maja ebba alice moa matilda wilma elsa agnes ella klara lisa jessica petra åsa ylva lotta pia helen madeleine sandra rebecka victoria viktoria jennie stina gunilla margareta britt siv ann charlotte ulrika agneta yvonne marie-louise ellinor tove maja-lisa felicia isabelle isabella nathalie natalie alexandra angelica angelika erika fanny lovisa tilda tina mia mikaela michaela evelina ronja hedvig hilda sigrid ines nora signe astrid saga vera tyra sanna cajsa kajsa jeanette jannike sofie sophie lina lena-maria eleonor eleonora emilia amelia ann-sofie ann-charlotte annette anette marlene maud ewa ewelina katja kim-louise madelene magdalena maj marita mona nina paula paulina rose rut ruth sylvia susanna tora ulrica vanessa veronica veronika vanja bessie rebecca jessika malena mira jasmine josephine cornelia emilie minna liv hanne ann anne annie britta birgit gun kicki lollo jonna sabina selma stella elina ella-maria ebba-maria lova majken elvira ester judith hillevi tuva").split(/\s+/));

type Raw = { name: string; orgNumber: string; url?: string; homePage?: string | null; revenue?: number | string | null; employees?: number | string | null; currentIndustry?: string | null; industries?: string[] | null; description?: string | null; contactPerson?: { name?: string | null; role?: string | null; birthDate?: string | null } | null; location?: { municipality?: string | null } | null };
type Row = { org: string; company: string; person: string; first: string; revenue_k: number; employees: number | null; industry: string | null; home: string | null; city: string | null; words: string[]; score: number; why: string[]; status: "new" | "queued" | "passed" | "rejected" | "skip"; at?: string; note?: string };

const num = (v: unknown): number | null => { if (typeof v === "number") return v; const m = String(v ?? "").match(/\d[\d\s]*/); return m ? Number(m[0].replace(/\s/g, "")) : null; };
// "Marcus Holmgren Arvid Kvist" → "Marcus Kvist"
const personOf = (full: string) => { const p = full.trim().split(/\s+/); return p.length > 2 ? `${p[0]} ${p[p.length - 1]}` : full.trim(); };
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

async function pull() {
  const tok = process.env.APIFY_API_KEY || process.env.APIFY_TOKEN;
  if (!tok) throw new Error("no Apify key");
  for (const w of WORDS) {
    const f = path.join(RAW, `${norm(w).replace(/ /g, "-")}.json`);
    if (fs.existsSync(f)) { console.log(`have ${w}`); continue; }
    const r = await fetch(`https://api.apify.com/v2/acts/solidcode~allabolag-scraper/run-sync-get-dataset-items?token=${tok}&timeout=290`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ searchTerm: w, maxResults: 500 }) });
    const items = await r.json().catch(() => null);
    if (!Array.isArray(items)) { console.log(`${w}: ${r.status} ${JSON.stringify(items).slice(0, 200)}`); continue; }
    fs.writeFileSync(f, JSON.stringify(items));
    console.log(`${w}: ${items.length}`);
  }
}

async function known(): Promise<{ names: Set<string>; companies: Set<string> }> {
  const names = new Set<string>(), companies = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("contacts").select("full_name,company").range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const r of (data ?? []) as { full_name: string | null; company: string | null }[]) { if (r.full_name) names.add(norm(personOf(r.full_name))); if (r.company) companies.add(norm(r.company)); }
    if ((data ?? []).length < 1000) break;
  }
  for (const f of ["rejects.json", "rejects.en.json"]) {
    try { for (const r of JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/dream100", f), "utf8")) as { name: string }[]) names.add(norm(personOf(r.name.split("(")[0]))); } catch { /* none */ }
  }
  return { names, companies };
}

async function build() {
  const old: Record<string, Row> = fs.existsSync(UNI) ? Object.fromEntries((JSON.parse(fs.readFileSync(UNI, "utf8")) as Row[]).map((r) => [r.org, r])) : {};
  const seen = new Map<string, { raw: Raw; words: Set<string> }>();
  for (const f of fs.readdirSync(RAW)) {
    const w = f.replace(/\.json$/, "");
    for (const x of JSON.parse(fs.readFileSync(path.join(RAW, f), "utf8")) as Raw[]) {
      if (!x?.orgNumber) continue;
      const s = seen.get(x.orgNumber) ?? { raw: x, words: new Set<string>() };
      s.words.add(w); seen.set(x.orgNumber, s);
    }
  }
  const { names, companies } = await known();
  const out: Row[] = [];
  const drop: Record<string, number> = {};
  const no = (k: string) => { drop[k] = (drop[k] ?? 0) + 1; };
  for (const [org, { raw: x, words }] of seen) {
    const rev = num(x.revenue), emp = num(x.employees);
    if (rev === null || rev < REV_FLOOR_K) { no("revenue under 1 MSEK or unknown"); continue; }
    if (rev > REV_CEIL_K) { no("revenue over 60 MSEK"); continue; }
    if (emp !== null && emp > MAX_EMP) { no("over 15 people"); continue; }
    if (BAD_INDUSTRY.test(x.currentIndustry ?? "")) { no("industry never ours"); continue; }
    const full = x.contactPerson?.name?.trim() ?? "";
    if (!full || x.contactPerson && /^(Company|Organisation)/i.test(String((x.contactPerson as { type?: string }).type ?? ""))) { no("no person on the row"); continue; }
    const first = full.split(/\s+/)[0];
    if (WOMEN.has(first.toLowerCase())) { no("CEO a woman"); continue; }
    const person = personOf(full);
    if (names.has(norm(person)) || companies.has(norm(x.name))) { no("already in the hub or checked"); continue; }
    // the score: how much it looks like ONE man's own brand that sells to people
    const why: string[] = [];
    let score = 0;
    const last = full.split(/\s+/).pop()!.toLowerCase(), cname = x.name.toLowerCase();
    if (cname.includes(last) || cname.includes(first.toLowerCase())) { score += 3; why.push("company named after him"); }
    if (/coach|mentor|föreläs|akademi|academy|kurs|utbildning|utveckling|träning|mindset|hälsa|podd|podcast/i.test(`${x.name} ${x.description ?? ""}`)) { score += 2; why.push("sells coaching/courses/talks"); }
    if (/skolor och utbildning|företagsutveckling|hälsa|kultur|nöje|media|privat tjänst/i.test((x.industries ?? []).join(" "))) { score += 1; why.push("industry fits"); }
    if (x.homePage) { score += 1; why.push("own website"); }
    if (emp !== null && emp <= 3) { score += 1; why.push("1-3 people"); }
    if (words.size >= 2) { score += 1; why.push(`${words.size} search words`); }
    if (/konsult|consult|rådgivning|advisory|management|interim|bolag|holding|invest(?!ering ?utbild)/i.test(cname) && !/coach|mentor/i.test(cname)) { score -= 3; why.push("looks like a consultancy/holding"); }
    const prev = old[org];
    out.push({ org, company: x.name, person, first, revenue_k: rev, employees: emp, industry: x.currentIndustry ?? null, home: x.homePage ?? null, city: x.location?.municipality ?? null, words: [...words], score, why, status: prev?.status ?? "new", at: prev?.at, note: prev?.note });
  }
  out.sort((a, b) => b.score - a.score || b.revenue_k - a.revenue_k);
  fs.writeFileSync(UNI, JSON.stringify(out, null, 1));
  console.log(`companies read: ${seen.size} · in the universe: ${out.length} (new ${out.filter((r) => r.status === "new").length})`);
  console.log("dropped:", JSON.stringify(drop));
  console.log("score ≥ 5:", out.filter((r) => r.score >= 5).length, "· score 3-4:", out.filter((r) => r.score >= 3 && r.score < 5).length);
  for (const r of out.slice(0, 15)) console.log(` ${r.score} ${r.person} | ${r.company} | ${(r.revenue_k / 1000).toFixed(1)} MSEK | ${r.employees ?? "?"} | ${r.home ?? ""} | ${r.why.join(", ")}`);
}

async function queue(n: number) {
  const all = JSON.parse(fs.readFileSync(UNI, "utf8")) as Row[];
  const next = all.filter((r) => r.status === "new" && r.score >= 3).slice(0, n);
  if (!next.length) { console.log("nothing new to queue"); return; }
  const people = next.map((r) => `${r.person} (${r.company}, ${(r.revenue_k / 1000).toFixed(1)} MSEK${r.home ? `, ${r.home}` : ""})`).join("; ");
  const at = new Date().toISOString();
  for (const r of next) { r.status = "queued"; r.at = at; }
  fs.writeFileSync(UNI, JSON.stringify(all, null, 1));
  console.log(`queued ${next.length}`);
  // one finder at a time on this Mac
  while (spawnSync("pgrep", ["-f", "scripts/dream100/source.mts"]).status === 0) spawnSync("sleep", ["60"]);
  const res = spawnSync("npx", ["tsx", "scripts/dream100/source.mts", "--market", "sv", "--tag", "t30-universe", "--people", people], { cwd: ROOT, stdio: "inherit" });
  console.log(`finder exit ${res.status}`);
  await stats();
}

/** Read the outcome of what was queued back from the hub (passed) and rejects.json (rejected). */
function stats() {
  const all = JSON.parse(fs.readFileSync(UNI, "utf8")) as Row[];
  const rej = new Set((JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/dream100/rejects.json"), "utf8")) as { name: string }[]).map((r) => norm(personOf(r.name.split("(")[0]))));
  return (async () => {
    const { data } = await db.from("contacts").select("full_name").contains("tags", ["t30-universe"]).limit(2000);
    const passed = new Set(((data ?? []) as { full_name: string }[]).map((r) => norm(personOf(r.full_name))));
    for (const r of all) if (r.status === "queued") { if (passed.has(norm(r.person))) r.status = "passed"; else if (rej.has(norm(r.person))) r.status = "rejected"; }
    fs.writeFileSync(UNI, JSON.stringify(all, null, 1));
    const c: Record<string, number> = {};
    for (const r of all) c[r.status] = (c[r.status] ?? 0) + 1;
    const checked = (c.passed ?? 0) + (c.rejected ?? 0);
    console.log(`universe ${all.length}: ${JSON.stringify(c)} · pass rate ${checked ? Math.round((100 * (c.passed ?? 0)) / checked) : 0}% of ${checked} checked`);
  })();
}

const argv = process.argv.slice(2);
if (argv.includes("--pull")) await pull();
if (argv.includes("--build")) await build();
const qi = argv.indexOf("--queue");
if (qi >= 0) await queue(Number(argv[qi + 1] ?? 40));
if (argv.includes("--stats")) await stats();
