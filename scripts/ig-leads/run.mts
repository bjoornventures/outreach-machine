// Instagram cold-DM leads: coaches / consultants doing $30k+/mo who'd fit Clientb's done-for-you
// LinkedIn offer (strong elsewhere, weak or absent on LinkedIn).
//
//   npx tsx scripts/ig-leads/run.mts --run <name> --want 50 [--budget 5]
//
// 1 search     Instagram keyword search (apify~instagram-search-scraper, ~$0.0027/profile)
// 2 prefilter  free rules: 5k–500k followers, has a link, English bio, sells coaching/consulting
// 3 score      Claude reads each bio (claude -p on the Max subscription, $0) → fit + est. revenue
// 4 linkedin   free: their bio link / site — do they publish a LinkedIn at all?
// Resumable: state.json per run; already-searched keywords are never re-bought.

const { loadEnv } = await import("../_env.mjs");
loadEnv();
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
const { apifyToken } = await import("../../lib/apify-token");
const { runClaude, extractJson, JSON_CONTRACT } = await import("../../lib/claude");
const { expandLinks } = await import("../dream100/social");

const argv = process.argv.slice(2);
const opt = (n: string) => { const i = argv.indexOf(`--${n}`); return i !== -1 ? argv[i + 1] : undefined; };
const RUN = opt("run") ?? "ig-leads";
const WANT = Number(opt("want") ?? 50);
const BUDGET = Number(opt("budget") ?? 5);
const PER_KEYWORD = 50;

const KEYWORDS = [
  "business coach", "sales coach", "high ticket coach", "online business coach", "consultant for coaches",
  "scaling coach", "business mentor", "agency owner coach", "marketing consultant", "offer coach",
  "launch strategist", "coaching business", "leadership coach", "career coach", "mindset coach entrepreneurs",
  "fitness business coach", "real estate coach", "financial coach", "health coach business", "course creator",
  "mastermind founder", "executive coach", "brand strategist coach", "client acquisition", "life coach mentor",
  // round 2 — the first 25 yielded ~1.3 qualified each
  "sales consultant", "b2b coach", "agency scaling", "consulting firm founder", "high ticket sales coach",
  "business strategist", "growth consultant", "coach for coaches", "linkedin coach", "personal brand coach",
  "dental practice coach", "ecommerce coach", "amazon fba coach", "copywriting coach", "relationship coach",
  "money mindset coach", "trading mentor", "investing coach", "speaker coach", "productivity coach",
];

const DIR = join(import.meta.dirname, "../../_data/ig-leads", RUN);
mkdirSync(DIR, { recursive: true });
const STATE = join(DIR, "state.json");
type P = Record<string, any>;
const state: { spentUsd: number; searched: string[]; profiles: Record<string, P> } = existsSync(STATE)
  ? JSON.parse(readFileSync(STATE, "utf8"))
  : { spentUsd: 0, searched: [], profiles: {} };
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2));

// Never pitch someone already on Clientb's lists.
const EXCLUDE = new Set<string>();
for (const f of ["../../_data/dream100/inputs/clientb-dream100.csv"]) {
  const p = join(import.meta.dirname, f);
  if (existsSync(p)) for (const m of readFileSync(p, "utf8").matchAll(/instagram\.com\/([a-z0-9._]+)/gi)) EXCLUDE.add(m[1].toLowerCase());
}

async function runActor(actor: string, input: unknown): Promise<P[]> {
  const t = apifyToken();
  const start = await fetch(`https://api.apify.com/v2/acts/${actor}/runs?token=${t}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
  });
  if (!start.ok) throw new Error(`${actor} HTTP ${start.status}: ${(await start.text()).slice(0, 200)}`);
  const run = (await start.json()).data;
  let info: any = run;
  while (!["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"].includes(info.status)) {
    await new Promise((r) => setTimeout(r, 4000));
    info = (await (await fetch(`https://api.apify.com/v2/actor-runs/${run.id}?token=${t}`)).json()).data;
  }
  state.spentUsd += info.usageTotalUsd ?? 0;
  if (info.status !== "SUCCEEDED") throw new Error(`${actor} ${info.status}`);
  return (await (await fetch(`https://api.apify.com/v2/datasets/${info.defaultDatasetId}/items?token=${t}&clean=1`)).json()) as P[];
}

// ── free prefilter ───────────────────────────────────────────────────────────
const SELLS = /coach|consult|mentor|strateg|advisor|agency|founder|ceo|i help|we help|helping|clients|students|mastermind|program|academy|scale|scaling|\$\d|7.?figure|8.?figure|6.?figure|million/i;
const NOT_ICP = /shop|store|boutique|restaurant|salon|clinic|realtor\b|photograph|artist|musician|dj\b|model\b|influencer|ugc|hotel|church|ministry|news|meme|fan ?page|official account/i;
const EN = /\b(i|we|you|your|help|helping|the|and|for|to|my|with|get)\b/gi;
function prefilter(p: P): string | null {
  const bio = String(p.biography ?? "");
  const f = Number(p.followersCount ?? 0);
  if (EXCLUDE.has(String(p.username).toLowerCase())) return "already on a list";
  if (p.private) return "private";
  if (f < 5000 || f > 500000) return `followers ${f}`;
  if (!p.externalUrl) return "no link";
  if ((bio.match(EN) ?? []).length < 2) return "not English";
  if (!SELLS.test(`${bio} ${p.fullName ?? ""}`)) return "doesn't sell coaching/consulting";
  if (NOT_ICP.test(`${bio} ${p.fullName ?? ""} ${p.businessCategoryName ?? ""}`)) return "not ICP";
  return null;
}

// ── Claude scoring (subscription, $0) ────────────────────────────────────────
const RUBRIC = `You qualify Instagram accounts for a cold DM offer: a done-for-you organic LinkedIn content system that
adds cash collected for ESTABLISHED coaches and consultants (and coaching/consulting agency owners) already
making $30k+/month. They must sell a high-ticket offer (coaching, consulting, mastermind, done-for-you
service, cohort/course with sales calls) to business owners, professionals or ambitious individuals.

For each account estimate monthly revenue from public signals only: follower count, results/claims in the bio
("7-figure", "$2M+ client results", "500+ clients", team/agency), an "apply"/"book a call"/application funnel
link (= high-ticket sales process), multiple brands, media/book. Be conservative; don't invent facts.

Reject: B2C product sellers, local service businesses, beginners, pure influencers, MLM, signals-only crypto/forex
"gurus", accounts that look under ~$30k/mo, and non-English audiences.

Return a JSON array, one object per account, same order:
{"username": str, "fit": true|false, "est_monthly": "$30-50k"|"$50-100k"|"$100k+"|"<$30k",
 "niche": str (max 5 words), "offer": str (max 10 words, what they sell),
 "signals": str (max 20 words, the public evidence), "score": 1-10 (fit × revenue confidence)}`;

async function score(batch: P[]): Promise<P[]> {
  const lines = batch.map((p) => JSON.stringify({
    username: p.username, name: p.fullName, followers: p.followersCount, category: p.businessCategoryName ?? null,
    bio: String(p.biography ?? "").slice(0, 400), link: p.externalUrl,
  })).join("\n");
  const out = await runClaude({ prompt: `${RUBRIC}\n\nACCOUNTS:\n${lines}${JSON_CONTRACT}`, noMcp: true, timeoutMs: 240_000 });
  return extractJson<P[]>(out);
}

// ── main ─────────────────────────────────────────────────────────────────────
const qualified = () => Object.values(state.profiles).filter((p) => p.ai?.fit && p.ai.est_monthly !== "<$30k");

for (const kw of KEYWORDS) {
  if (qualified().length >= WANT * 1.3) break; // a margin for the LinkedIn step + spot checks
  if (state.searched.includes(kw)) continue;
  if (state.spentUsd + PER_KEYWORD * 0.0027 > BUDGET) { console.log(`budget $${BUDGET} reached`); break; }
  const items = await runActor("apify~instagram-search-scraper", { search: kw, searchType: "user", searchLimit: PER_KEYWORD });
  state.searched.push(kw);
  let fresh = 0;
  for (const it of items) {
    const u = String(it.username ?? "").toLowerCase();
    if (!u || state.profiles[u]) continue;
    state.profiles[u] = { ...it, keyword: kw, drop: prefilter(it) };
    fresh++;
  }
  const toScore = Object.values(state.profiles).filter((p) => !p.drop && !p.ai);
  for (let i = 0; i < toScore.length; i += 25) {
    const batch = toScore.slice(i, i + 25);
    try {
      const res = await score(batch);
      for (const r of res) { const p = state.profiles[String(r.username).toLowerCase()]; if (p) p.ai = r; }
    } catch (e) { console.log(`  ! scoring: ${String(e).slice(0, 120)}`); }
  }
  save();
  console.log(`"${kw}": ${items.length} found, ${fresh} new, ${toScore.length} passed filter → ${qualified().length} qualified · $${state.spentUsd.toFixed(2)}`);
}

// ── second look (free): bigger accounts the cheap rules threw out ───────────────
// A 3-word bio fails the English test and a link-less bio fails the link test, but at 10k+ followers
// that is often a real business — let Claude decide instead of the regex.
if (argv.includes("--rescore-near")) {
  const near = Object.values(state.profiles).filter((p) => !p.ai && ["not English", "no link", "doesn't sell coaching/consulting", "not ICP"].includes(p.drop) && (p.followersCount ?? 0) >= 10000 && (p.followersCount ?? 0) <= 500000);
  console.log(`second look: ${near.length}`);
  for (let i = 0; i < near.length; i += 25) {
    try {
      const res = await score(near.slice(i, i + 25));
      for (const r of res) { const p = state.profiles[String(r.username).toLowerCase()]; if (p) { p.ai = r; if (r.fit) p.drop = null; } }
    } catch (e) { console.log(`  ! scoring: ${String(e).slice(0, 120)}`); }
    save();
  }
  console.log(`→ ${qualified().length} qualified`);
}

// ── LinkedIn presence (free) ─────────────────────────────────────────────────
const ranked = qualified().sort((a, b) => (b.ai.score ?? 0) - (a.ai.score ?? 0) || (b.followersCount ?? 0) - (a.followersCount ?? 0));
for (const p of ranked.slice(0, Math.ceil(WANT * 1.3))) {
  if (p.linkedin !== undefined) continue;
  const bio = String(p.biography ?? "");
  let li = bio.match(/linkedin\.com\/in\/[a-z0-9\-_%]+/i)?.[0] ?? null;
  if (!li) {
    const { sites } = await expandLinks([p.externalUrl, ...((p.externalUrls ?? []).map((l: any) => l.url))].filter(Boolean));
    for (const s of [p.externalUrl, ...sites].slice(0, 3)) {
      try {
        const html = await (await fetch(s, { signal: AbortSignal.timeout(8000), headers: { "user-agent": "Mozilla/5.0" } })).text();
        li = html.match(/linkedin\.com\/in\/[a-z0-9\-_%]+/i)?.[0] ?? null;
        if (li) break;
      } catch {}
    }
  }
  p.linkedin = li ? `https://www.${li}` : null;
  save();
}

// ── output ───────────────────────────────────────────────────────────────────
const top = ranked.slice(0, WANT);
const cell = (v: unknown) => { const s = v == null ? "" : String(v).replace(/\n/g, " "); return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const cols = ["#", "Instagram", "Name", "Followers", "Est. monthly", "Score", "Niche", "Offer", "Signals", "Link", "LinkedIn on their site", "Bio"];
const rows = top.map((p, i) => [i + 1, `https://instagram.com/${p.username}`, p.fullName, p.followersCount, p.ai.est_monthly, p.ai.score,
  p.ai.niche, p.ai.offer, p.ai.signals, p.externalUrl, p.linkedin ?? "none found", String(p.biography ?? "").slice(0, 200)]);
writeFileSync(join(DIR, "leads.csv"), [cols, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n");
const dropped = Object.values(state.profiles).filter((p) => p.drop).length;
console.log(`\nDONE: ${Object.keys(state.profiles).length} profiles seen · ${dropped} dropped by rules · ${qualified().length} qualified · top ${top.length} written · Apify $${state.spentUsd.toFixed(2)}`);
console.log(join(DIR, "leads.csv"));
