// T40 (1 Dec 2026): Adam's OWN Instagram network as a Swedish source. The only Swedish source that ever passed people at a real rate is his own
// lists (T14: 8 of 69 = 12% vs 0.5% for the research lanes, 3 of 659 since 30 Nov). LinkedIn is read (li-connections.mts); his Instagram is not.
// Reads the accounts that follow him and that he follows, through the machine's own browser (his login is in it, never his Chrome, no Apify),
// at a person's pace, and picks the Swedish men new to the hub for the finder (source.mts --people, recognition + 1 MSEK floor as always).
//
//   npx tsx scripts/dream100/ig-network.mts [--max 1500]      # read → ~/Library/Application Support/outreach/ig-network.json
//   npx tsx scripts/dream100/ig-network.mts --pick 20         # Swedish-looking men, new to the hub, not rejected → ig-network-pick.txt
//
// Reads only: one tab of its own, opens his followers/following lists, scrolls, closes the tab.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const APP = path.join(os.homedir(), "Library", "Application Support", "outreach");
const OUT = path.join(APP, "ig-network.json");
const PICK = path.join(APP, "ig-network-pick.txt");
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = (a: number, b: number) => sleep((a + Math.random() * (b - a)) * 1000);
type Row = { username: string; name: string; from: string[] };

async function read(max: number): Promise<{ me: string; rows: Row[] }> {
  const { browser } = await import("../sender/browser.mts");
  // the send lanes borrow the same browser: wait for a free tab instead of failing (1 Dec: "no tab" twice while a lane ran)
  let PAGE = "";
  for (let i = 0; i < 40 && !PAGE; i++) {
    const t = browser("tab", "create", "--url", "about:blank") as { result?: { browserPageId?: string } };
    PAGE = t.result?.browserPageId ?? "";
    if (!PAGE) await sleep(20_000);
  }
  if (!PAGE) throw new Error("no tab");
  const p = (...a: string[]) => browser(...a, "--page", PAGE) as { result?: { result?: unknown } };
  const ev = (js: string): unknown => p("eval", "--expression", js).result?.result;
  const rows = new Map<string, Row>();
  let me = arg("--me") ?? "";
  try {
    p("goto", "--url", "https://www.instagram.com/"); p("wait", "--load", "load"); await jitter(6, 9);
    if (!me) {
      // his own profile link: the nav link whose text is "Profile"/"Profil", else the avatar link in the side bar
      me = String(ev(`(() => { const a = Array.from(document.querySelectorAll('a[href^="/"]')).find(x => /^(profile|profil)$/i.test(x.innerText.trim()) || x.querySelector('img[alt*="profile picture" i], img[alt*="profilbild" i]')); return a ? a.getAttribute('href').replace(/\\//g, '') : ''; })()`) || "");
    }
    if (!me) throw new Error(`not logged in to Instagram in the machine browser (${String(ev("location.href"))})`);
    for (const list of ["followers", "following"]) {
      p("goto", "--url", `https://www.instagram.com/${me}/`); p("wait", "--load", "load"); await jitter(5, 8);
      // 1 Dec 2026: the counts on the profile are a span, not an <a href="/<me>/followers/">; click the "N followers" / "N following" text
      const word = list === "followers" ? "followers" : "following";
      const opened = String(ev(`(() => { const el = Array.from(document.querySelectorAll('a,span,div[role="button"],button')).filter(x => /^[\\d.,]+[kKmM]? ${word}$/i.test(x.innerText.trim())).pop(); if (!el) return 'none'; (el.closest('a,[role="button"]') || el).click(); return 'ok'; })()`));
      if (opened !== "ok") { process.stderr.write(`  ${list}: count not found on the profile\n`); continue; }
      await jitter(4, 6);
      // one row per account: climb from its link while the ancestor still holds links to that one account only
      const GRAB = `JSON.stringify((() => { const d = document.querySelector('div[role="dialog"]'); if (!d) return []; const seen = new Set(); const out = [];
        for (const a of d.querySelectorAll('a[href^="/"]')) { const h = a.getAttribute('href'); if (!/^\\/[^/]+\\/$/.test(h) || seen.has(h)) continue; seen.add(h);
          let row = a; while (row.parentElement && row.parentElement !== d && new Set(Array.from(row.parentElement.querySelectorAll('a[href^="/"]')).map(x => x.getAttribute('href'))).size === 1) row = row.parentElement;
          out.push({ username: h.replace(/\\//g, ''), lines: row.innerText.split(/\\n+/).map(s => s.trim()).filter(Boolean) }); }
        return out; })())`;
      let still = 0;
      for (let i = 0; still < 5 && i < 300 && rows.size < max; i++) {
        const before = rows.size;
        for (const r of JSON.parse(String(ev(GRAB) || "[]")) as { username: string; lines: string[] }[]) {
          if (!r.username || r.username === me) continue;
          const name = r.lines.find((l) => l !== r.username && !/^(follow|following|remove|följ|följer|ta bort|·|message|requested)$/i.test(l)) ?? "";
          const cur = rows.get(r.username);
          if (cur) { if (!cur.from.includes(list)) cur.from.push(list); if (!cur.name && name) cur.name = name; }
          else rows.set(r.username, { username: r.username, name, from: [list] });
        }
        still = rows.size === before ? still + 1 : 0;
        // the list scrolls inside the dialog: scroll the element that actually scrolls
        ev(`(() => { const d = document.querySelector('div[role="dialog"]'); if (!d) return 'no dialog'; const s = Array.from(d.querySelectorAll('div')).find(x => x.scrollHeight > x.clientHeight + 20 && getComputedStyle(x).overflowY !== 'visible'); if (s) { s.scrollTop = s.scrollHeight; return 'ok'; } return 'none'; })()`);
        await jitter(2.5, 5);
        if (i % 10 === 9) { process.stderr.write(`  ${list}: ${rows.size} rows\n`); fs.writeFileSync(OUT, JSON.stringify({ me, rows: [...rows.values()], partial: true }, null, 1)); }   // saved as it reads: a restart mid-read loses nothing (1 Dec: killed at 601 rows)
      }
      process.stderr.write(`  ${list} done: ${rows.size} rows in all\n`);
    }
  } finally { browser("tab", "close", "--page", PAGE); }
  return { me, rows: [...rows.values()] };
}

// Swedish men by name: Swedish letters, or a common Swedish man's first name (the finder checks Swedish, man, money, recognition again)
const SV_MALE = /^(adam|albin|alex|alexander|alfred|algot|anders|andreas|anton|arvid|august|axel|benjamin|bengt|bertil|birger|björn|bo|carl|casper|jonas|christian|christoffer|claes|dan|daniel|david|dennis|edvin|elias|emil|eric|erik|filip|fredrik|gabriel|gustav|gustaf|göran|hampus|hans|henrik|hugo|isak|jakob|jacob|jan|jens|jesper|joakim|joel|johan|johannes|john|jonas|jonathan|josef|jörgen|karl|kalle|kenneth|kevin|kim|anders|klas|kristian|kristoffer|lars|lasse|leo|linus|lucas|ludvig|lukas|magnus|marcus|markus|martin|mattias|mats|max|melker|mikael|michael|niklas|nicklas|nils|olle|oliver|olof|ola|oscar|oskar|patrik|per|peter|petter|philip|pontus|rasmus|richard|rikard|robert|robin|roger|rolf|sebastian|simon|stefan|sten|sven|tobias|tom|tomas|thomas|tommy|ulf|viktor|victor|vilhelm|william|åke|örjan|pelle|janne|micke|mikke|jocke|fille|seb|ronny|conny|leif|lennart|stig|torbjörn|tord|uno|kent|mårten|måns|teodor|theodor|elliot|melvin|valter|walter|wille|frans|harald|ivar|knut|loke|sixten|ture|vincent|samuel|sam|douglas|edward|charlie|felix|isac|noah|liam)$/i;
const NOT_PERSON = /(official|shop|store|studio|agency|byrå|media|group|ab$|club|klubb|gym|team|podcast|podd|magazine|news|förlag|sweden$|sverige$|official)/i;

async function pick(n: number): Promise<void> {
  const { rows } = JSON.parse(fs.readFileSync(OUT, "utf8")) as { me: string; rows: Row[] };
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
      && !known.has(r.username.toLowerCase()) && !known.has(r.name.toLowerCase()) && !rejects.includes(r.name.toLowerCase()) && !rejects.includes(r.username.toLowerCase());
  }).sort((a, b) => b.from.length - a.from.length);   // mutual follows first: the closest part of his network
  console.log(`${rows.length} accounts · ${hits.length} Swedish-looking men new to the hub (${hits.filter((h) => h.from.length > 1).length} mutual)`);
  for (const h of hits.slice(0, n)) console.log(`  ${h.name} | @${h.username} | ${h.from.join("+")}`);
  fs.writeFileSync(PICK, hits.slice(0, n).map((h) => `${h.name} (https://www.instagram.com/${h.username}/, from Adam's own Instagram ${h.from.join(" and ")})`).join("; "));
  fs.writeFileSync(path.join(APP, "ig-network-hits.json"), JSON.stringify(hits, null, 1));
  console.log(`→ ${PICK}`);
}

if (process.argv.includes("--pick")) await pick(Number(arg("--pick") ?? 20));
else {
  const r = await read(Number(arg("--max") ?? 1500));
  fs.writeFileSync(OUT, JSON.stringify(r, null, 1));
  console.log(`@${r.me}: ${r.rows.length} accounts (followers ${r.rows.filter((x) => x.from.includes("followers")).length}, following ${r.rows.filter((x) => x.from.includes("following")).length}) → ${OUT}`);
}
