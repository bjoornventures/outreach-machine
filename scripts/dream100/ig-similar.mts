// T41 (1 Dec 2026): Instagram's own "similar accounts" of the Swedes who said yes, as a Swedish source.
// Why: the 28 Oct batch (Swedish men selling an info-product on Instagram: Tage Vik, Arvid Nash, Hugo Nash, Patrik Pike Lundgren,
// Isak Ahl, Henrik Thorn, Rhys Norberg, Sam Wallin …) got 9+ yes of 20 written to, the best batch the machine ever had. Every
// research lane since 30 Nov passed 0.5%, and T9 (who the yeses FOLLOW) gave friends and brands. Instagram's similar-accounts list is its own
// look-alike engine for an account, needs a login (the machine browser has his), and no lane has read it.
//
//   npx tsx scripts/dream100/ig-similar.mts [--seeds "handle-6ad9e,handle-7e353"]   # read → ~/Library/Application Support/outreach/ig-similar.json
//   npx tsx scripts/dream100/ig-similar.mts --pick 20                          # Swedish-looking men new to the hub → ig-similar-pick.txt
//
// Reads only: one tab of its own in the machine browser (never his Chrome, never Orca, no Apify), opens each seed's profile, opens the
// similar-accounts row, reads the names, closes the tab. Never follows, likes or messages.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const APP = path.join(os.homedir(), "Library", "Application Support", "outreach");
const OUT = path.join(APP, "ig-similar.json");
const PICK = path.join(APP, "ig-similar-pick.txt");
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = (a: number, b: number) => sleep((a + Math.random() * (b - a)) * 1000);
type Row = { username: string; name: string; from: string[] };

// the Swedish Instagram yeses (28 Oct batch and the IG coaches who said yes)
const SEEDS = ["handle-6ad9e", "handle-7e353", "handle-57f4c", "handle-0b41d", "handle-c790a", "handle-64bed", "handle-216d4",
  "handle-55276", "handle-38123", "handle-1b675", "handle-fc032", "handle-3aebe", "handle-d1c4a", "handle-a2a7d"];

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
  for (const r of old) rows.set(r.username, r);
  try {
    for (const seed of seeds) {
      p("goto", "--url", `https://www.instagram.com/${seed}/`); p("wait", "--load", "load"); await jitter(6, 10);
      // the chevron next to Follow/Message: an svg titled "Similar accounts" / "Liknande konton" (or "Suggested for you"), inside a button
      const opened = String(ev(`(() => { const svg = Array.from(document.querySelectorAll('svg')).find(s => /similar accounts|liknande konton|suggested|förslag/i.test(s.getAttribute('aria-label') || s.querySelector('title')?.textContent || '')); if (!svg) return 'none'; (svg.closest('[role="button"],button,a') || svg).click(); return 'ok'; })()`));
      if (opened !== "ok") { process.stderr.write(`  @${seed}: no similar-accounts button (${String(ev("location.href"))})\n`); continue; }
      await jitter(4, 6);
      // "See all" opens the full list in a dialog when it is there; else read the row on the page
      ev(`(() => { const a = Array.from(document.querySelectorAll('a,span,[role="button"]')).find(x => /^(see all|visa alla)$/i.test(x.innerText.trim())); if (a) { (a.closest('a,[role="button"]') || a).click(); return 'all'; } return 'row'; })()`);
      await jitter(4, 6);
      const GRAB = `JSON.stringify((() => { const root = document.querySelector('div[role="dialog"]') || document.querySelector('main') || document.body; const seen = new Set(); const out = [];
        for (const a of root.querySelectorAll('a[href^="/"]')) { const h = a.getAttribute('href'); if (!/^\\/[A-Za-z0-9._]+\\/$/.test(h) || seen.has(h)) continue; seen.add(h);
          let row = a; while (row.parentElement && row.parentElement !== root && new Set(Array.from(row.parentElement.querySelectorAll('a[href^="/"]')).map(x => x.getAttribute('href'))).size === 1) row = row.parentElement;
          out.push({ username: h.replace(/\\//g, ''), lines: row.innerText.split(/\\n+/).map(s => s.trim()).filter(Boolean) }); }
        return out; })())`;
      let n = 0;
      for (let i = 0; i < 12; i++) {
        const before = rows.size;
        for (const r of JSON.parse(String(ev(GRAB) || "[]")) as { username: string; lines: string[] }[]) {
          if (!r.username || r.username === seed || /^(explore|reels|direct|accounts|p|stories|about|legal|web)$/.test(r.username)) continue;
          const name = r.lines.find((l) => l !== r.username && !/^(follow|following|följ|följer|remove|ta bort|·|message|suggested for you|förslag till dig|followed by.*|följs av.*)$/i.test(l)) ?? "";
          const cur = rows.get(r.username);
          if (cur) { if (!cur.from.includes(seed)) cur.from.push(seed); if (!cur.name && name) cur.name = name; }
          else { rows.set(r.username, { username: r.username, name, from: [seed] }); n++; }
        }
        // scroll the dialog list (or the carousel's next arrow) for more
        const more = String(ev(`(() => { const d = document.querySelector('div[role="dialog"]'); if (d) { const s = Array.from(d.querySelectorAll('div')).find(x => x.scrollHeight > x.clientHeight + 20 && getComputedStyle(x).overflowY !== 'visible'); if (s) { s.scrollTop = s.scrollHeight; return 'scrolled'; } return 'end'; } const nx = Array.from(document.querySelectorAll('button,[role="button"]')).find(b => /^(next|nästa)$/i.test(b.getAttribute('aria-label') || '')); if (nx) { nx.click(); return 'next'; } return 'end'; })()`));
        if (more === "end" || rows.size === before) { if (i > 1) break; }
        await jitter(2, 4);
      }
      process.stderr.write(`  @${seed}: +${n} (in all ${rows.size})\n`);
      fs.writeFileSync(OUT, JSON.stringify({ rows: [...rows.values()], partial: true }, null, 1));
      await jitter(8, 15);   // a person's pace between profiles
    }
  } finally { browser("tab", "close", "--page", PAGE); }
  return [...rows.values()];
}

// Swedish men by name; the finder checks Swedish, man, money (1 MSEK floor) and recognition again
const SV_MALE = /^(adam|albin|alex|alexander|alfred|algot|anders|andreas|anton|arvid|august|axel|benjamin|bengt|bertil|birger|björn|bo|calle|carl|casper|jonas|christian|christoffer|claes|dan|daniel|david|dennis|edvin|elias|emil|eric|erik|fabian|fedja|filip|fredrik|gabriel|gustav|gustaf|hampus|hannes|hans|harald|henrik|hugo|isak|jacob|jakob|jan|jens|jesper|jimmy|joakim|joel|johan|johannes|john|jonas|jonathan|josef|kalle|karl|kasper|kenneth|kevin|kim|anders|klas|kristian|kristoffer|lars|leo|leif|lennart|linus|love|lucas|ludvig|lukas|magnus|malte|marcus|markus|martin|mats|mattias|max|melker|michael|micke|mikael|mohammed|nicklas|niklas|nils|olle|olof|oliver|oscar|oskar|otto|patrik|erik|per|peter|philip|pontus|rasmus|richard|rikard|robert|robin|roger|rolf|samuel|sebastian|simon|stefan|sten|sven|teodor|theo|thomas|tim|tobias|tom|tommy|tony|ulf|valter|viktor|vilhelm|ville|william|wilhelm|zlatan|örjan|ola|janne|jonny|johnny|danne|sami|emir|amir|ali|ahmed|omar|tigran|don|kousha)$/i;
const NOT_PERSON = /(official|shop|store|studio|agency|byrå|media|group|ab$|club|klubb|gym|team|podcast|podd|magazine|news|förlag|sweden$|sverige$|academy|akademi|brand)/i;

async function pick(n: number): Promise<void> {
  const { rows } = JSON.parse(fs.readFileSync(OUT, "utf8")) as { rows: Row[] };
  const { loadEnv } = await import("../_env.mjs"); loadEnv();
  const { db } = await import("../../lib/db.ts");
  const known = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data } = await db.from("contacts").select("instagram_handle,full_name").range(from, from + 999);
    for (const r of (data ?? []) as { instagram_handle: string | null; full_name: string | null }[]) {
      if (r.instagram_handle) known.add(r.instagram_handle.replace(/^@/, "").replace(/.*instagram\.com\//, "").replace(/\/.*/, "").toLowerCase());
      if (r.full_name) known.add(r.full_name.toLowerCase());
    }
    if ((data ?? []).length < 1000) break;
  }
  const rejects = (() => { try { return JSON.stringify(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "rejects.json"), "utf8"))).toLowerCase(); } catch { return ""; } })();
  const hits = rows.filter((r) => {
    const first = (r.name.split(/\s+/)[0] ?? "").replace(/[^\p{L}]/gu, "");
    const swedish = SV_MALE.test(first) || (/[åäöÅÄÖ]/.test(r.name) && r.name.split(/\s+/).length >= 2);
    return swedish && r.name.split(/\s+/).length >= 2 && !NOT_PERSON.test(`${r.name} ${r.username}`)
      && !known.has(r.username.toLowerCase()) && !known.has(r.name.toLowerCase()) && !rejects.includes(r.name.toLowerCase()) && !rejects.includes(`"${r.username.toLowerCase()}`);
  }).sort((a, b) => b.from.length - a.from.length);   // named by several yeses first: the closest look-alikes
  console.log(`${rows.length} accounts · ${hits.length} Swedish-looking men new to the hub (${hits.filter((h) => h.from.length > 1).length} from 2+ seeds)`);
  for (const h of hits.slice(0, n)) console.log(`  ${h.name} | @${h.username} | like ${h.from.join("+")}`);
  fs.writeFileSync(PICK, hits.slice(0, n).map((h) => `${h.name} (https://www.instagram.com/${h.username}/, Instagram lists him as similar to ${h.from.map((s) => "@" + s).join(", ")}, Swedes who said yes)`).join("; "));
  console.log(`→ ${PICK}`);
}

if (process.argv.includes("--pick")) await pick(Number(arg("--pick") ?? 20));
else {
  const seeds = (arg("--seeds") ?? SEEDS.join(",")).split(",").map((s) => s.trim().replace(/^@/, "")).filter(Boolean);
  const rows = await read(seeds);
  fs.writeFileSync(OUT, JSON.stringify({ rows }, null, 1));
  console.log(`${seeds.length} seeds: ${rows.length} accounts → ${OUT}`);
}
