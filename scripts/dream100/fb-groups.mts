// Swedish supply T12 (27 Nov 2026): the ADMINS of Swedish Facebook groups around coaching, money, health and business. A man who runs a group
// next to a paid program already sells and has an audience. Read through the machine's own browser (his Facebook login; never his Chrome).
//
//   npx tsx scripts/dream100/fb-groups.mts                  # search, read admins → ~/Library/Application Support/outreach/fb-groups.json
//   npx tsx scripts/dream100/fb-groups.mts --pick 20        # men, new to the hub and rejects → fb-groups-pick.txt ("Name (link); …")
//
// Reads search results and admin lists only; never opens a chat, never joins a group.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const APP = path.join(os.homedir(), "Library", "Application Support", "outreach");
const OUT = path.join(APP, "fb-groups.json");
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = (a: number, b: number) => sleep((a + Math.random() * (b - a)) * 1000);
const QUERIES = ["affärscoach", "coaching sverige", "mentorskap", "mental träning", "personlig utveckling", "försäljning tips", "säljare sverige",
  "trading sverige", "aktier investera", "fastighetsinvestering", "e-handel sverige", "dropshipping sverige", "onlinecoach", "träning online coach",
  "kost och träning", "hälsa coach", "ledarskap", "entreprenör mindset", "frihet ekonomisk", "marknadsföring företagare", "egenföretagare tips", "kurs online"];
const SV = /[åäöÅÄÖ]|\b(sverige|svensk|svenska|stockholm|göteborg|malmö|och|för|med|företag|företagare|entreprenörer|aktier|fastighet|träning|hälsa|ledarskap|försäljning|ekonomi|pengar|tjäna)\b/i;
type Group = { url: string; name: string; q: string; admins?: { name: string; href: string }[] };

async function read(): Promise<Group[]> {
  const { browser } = await import("../sender/browser.mts");
  const t = browser("tab", "create", "--url", "about:blank") as { result?: { browserPageId?: string } };
  const PAGE = t.result?.browserPageId ?? "";
  if (!PAGE) throw new Error("no tab");
  const p = (...a: string[]) => browser(...a, "--page", PAGE) as { result?: { result?: unknown } };
  const ev = (js: string): unknown => p("eval", "--expression", js).result?.result;
  const groups = new Map<string, Group>();
  let prev: Group[] = [];
  try { prev = JSON.parse(fs.readFileSync(OUT, "utf8")); } catch { /* first run */ }
  for (const g of prev) groups.set(g.url, g);
  try {
    for (const q of QUERIES) {
      p("goto", "--url", `https://www.facebook.com/search/groups/?q=${encodeURIComponent(q)}`); p("wait", "--load", "load"); await jitter(6, 9);
      for (let i = 0; i < 2; i++) { ev("window.scrollBy(0, 3000)"); await jitter(2, 3.5); }
      const rows = JSON.parse(String(ev(`JSON.stringify(Array.from(document.querySelectorAll('[role="feed"] a[href*="/groups/"], [role="main"] a[href*="/groups/"]')).map(a => ({ url: a.href.split('?')[0], name: a.innerText.trim() })).filter(x => x.name && /\\/groups\\/[^/]+\\/$/.test(x.url)))`) || "[]")) as Group[];
      let n = 0;
      for (const r of rows) if (!groups.has(r.url)) { groups.set(r.url, { ...r, q }); n++; }
      process.stderr.write(`  ${q}: ${rows.length} groups, ${n} new\n`);
    }
    // admins: the group's members page lists "Admins and moderators" first
    for (const g of groups.values()) {
      // the search is global: only groups whose name reads Swedish (28 Nov 2026: the first run read hundreds of Bangladeshi dropshipping groups)
      if (g.admins || !SV.test(g.name)) continue;
      p("goto", "--url", `${g.url}members/admins`); p("wait", "--load", "load"); await jitter(5, 8);
      g.admins = JSON.parse(String(ev(`JSON.stringify(Array.from(document.querySelectorAll('[role="main"] a[href*="/user/"], [role="main"] a[href*="facebook.com/"][role="link"]')).map(a => ({ name: a.innerText.trim(), href: a.href.split('?')[0] }))
        .filter(x => x.name && x.name.split(/\\s+/).length >= 2 && x.name.length < 40 && !/admin|moderat|grupp|group|member|medlem|see all|visa/i.test(x.name)).slice(0, 6))`) || "[]"));
      fs.writeFileSync(OUT, JSON.stringify([...groups.values()], null, 1));
      process.stderr.write(`  ${g.name}: ${g.admins!.map((a) => a.name).join(", ") || "none"}\n`);
      await jitter(3, 6);
    }
  } finally { browser("tab", "close", "--page", PAGE); }
  return [...groups.values()];
}

const WOMEN = /^(anna|maria|sara|sarah|emma|elin|johanna|karin|linda|lisa|malin|sofia|sofie|ida|hanna|jenny|camilla|frida|caroline|therese|jessica|petra|helena|eva|lena|åsa|annika|cecilia|maja|louise|josefin|matilda|amanda|julia|linnea|ebba|klara|moa|my|tove|lotta|kristina|katarina|charlotte|susanne|monica|ulrika|helen|marie|madeleine|emelie|emilie|jennifer|nathalie|natalie|rebecca|rebecka|anneli|annelie|mia|nina|pia|ann|anne|jasmine|alexandra|sanna|stina|ellen|alice|olivia|wilma|agnes|lovisa|sandra|veronica|victoria|viktoria|jonna|elsa|ylva|gunilla|birgitta|margareta|ingrid|christina|kristin|kerstin|marina|michelle|nicole|jane|kate|laura|amy|sophie|lucy|ella|zoe|kelly|claire|nicola|tanya|tina|carina|marlene|irene|agneta|eleonor|elisabeth|elisabet|britt|inger|karolina|carolina|jeanette|jannike|evelina|felicia|isabelle|isabella|lina|nora|astrid|signe|vera|selma|saga)$/i;

async function pick(n: number): Promise<void> {
  const groups = JSON.parse(fs.readFileSync(OUT, "utf8")) as Group[];
  const { loadEnv } = await import("../_env.mjs"); loadEnv();
  const { db } = await import("../../lib/db.ts");
  const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();
  const known = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data } = await db.from("contacts").select("full_name").range(from, from + 999);
    for (const r of (data ?? []) as { full_name: string | null }[]) if (r.full_name) known.add(norm(r.full_name));
    if ((data ?? []).length < 1000) break;
  }
  for (const f of ["rejects.json"]) try { for (const r of JSON.parse(fs.readFileSync(path.join(import.meta.dirname, f), "utf8")) as { name: string }[]) known.add(norm(r.name.replace(/\(.*?\)/g, ""))); } catch { /* none */ }
  const seen = new Set<string>(); const out: string[] = [];
  for (const g of groups.filter((x) => SV.test(x.name))) for (const a of g.admins ?? []) {
    if (/learn more|^freelancer|^md /i.test(a.name)) continue;
    const k = norm(a.name);
    if (seen.has(k) || known.has(k) || WOMEN.test(a.name.split(/\s+/)[0] ?? "")) continue;
    seen.add(k); out.push(`${a.name} (admin of the Facebook group "${g.name}" ${g.url}; profile ${a.href})`);
  }
  console.log(`${groups.length} groups · ${groups.reduce((s, g) => s + (g.admins?.length ?? 0), 0)} admins · ${out.length} men new to the hub`);
  for (const o of out.slice(0, n)) console.log("  " + o);
  fs.writeFileSync(path.join(APP, "fb-groups-pick.txt"), out.slice(0, n).join("; "));
}

if (process.argv.includes("--pick")) await pick(Number(arg("--pick") ?? 20));
else { const g = await read(); console.log(`${g.length} groups → ${OUT}`); }
