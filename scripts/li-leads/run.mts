// LinkedIn cold-DM leads: niche coaches (default: career coaches) doing $30k+/mo (floor $20k) in
// US/UK/CA/AU/IE/DE, English-speaking, for Clientb's done-for-you LinkedIn offer.
//
//   npx tsx scripts/li-leads/run.mts --run <name> --want 100 [--budget 10]
//
// 1 search     harvestapi~linkedin-profile-search, Full mode (~$0.10/page + $0.004/profile), no cookie,
//              no account — never Adam's or Clientb's LinkedIn. Only people who posted in the last 30 days.
// 2 prefilter  free rules: country, not open-to-work, not recruiter/HR/university, 1k+ followers
// 3 score      Claude reads each profile (claude -p on the Max subscription, $0) → fit + est. revenue
// Resumable: state.json per run; already-bought lane pages are never re-bought.

const { loadEnv } = await import("../_env.mjs");
loadEnv();
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
const { apifyToken } = await import("../../lib/apify-token");
const { runClaude, extractJson, JSON_CONTRACT } = await import("../../lib/claude");

const argv = process.argv.slice(2);
const opt = (n: string) => { const i = argv.indexOf(`--${n}`); return i !== -1 ? argv[i + 1] : undefined; };
const RUN = opt("run") ?? "li-leads";
const WANT = Number(opt("want") ?? 100);
const BUDGET = Number(opt("budget") ?? 10);
const PAGE_COST = 0.1 + 25 * 0.004;

const COUNTRIES: Record<string, string> = {
  US: "United States", GB: "United Kingdom", CA: "Canada", AU: "Australia", IE: "Ireland", DE: "Germany",
  // added 9 Oct: wealthy, English-friendly markets — the rubric still rejects non-English profiles
  CH: "Switzerland", NL: "Netherlands", NZ: "New Zealand", SG: "Singapore", SE: "Sweden", NO: "Norway",
  DK: "Denmark", FI: "Finland", AT: "Austria", BE: "Belgium", LU: "Luxembourg", AE: "United Arab Emirates",
};
const COACH_TITLES = ["Career Coach", "Executive Career Coach", "Career Strategist", "Career Consultant",
  "Job Search Coach", "Career Transition Coach", "Interview Coach", "Career Advisor"];
const FOUNDER_TITLES = ["Founder", "CEO", "Owner", "Co-Founder", "Managing Director"];

// A lane = one search; each page is bought once. Order = where the money is.
type Lane = { id: string; query: string; titles: string[]; country: string; pages: number };
const LANES: Lane[] = [
  { id: "US-coach", query: "career coach", titles: COACH_TITLES, country: "US", pages: 4 },
  { id: "GB-coach", query: "career coach", titles: COACH_TITLES, country: "GB", pages: 3 },
  { id: "US-founder", query: "career coaching", titles: FOUNDER_TITLES, country: "US", pages: 2 }, // bought; noisy (leadership coaches)
  { id: "CA-coach", query: "career coach", titles: COACH_TITLES, country: "CA", pages: 3 },
  { id: "AU-coach", query: "career coach", titles: COACH_TITLES, country: "AU", pages: 3 },
  { id: "IE-coach", query: "career coach", titles: COACH_TITLES, country: "IE", pages: 1 },
  { id: "DE-coach", query: "career coach", titles: COACH_TITLES, country: "DE", pages: 1 },
  // founders who call themselves career coaches in the headline (title filter = founder, query = the niche)
  { id: "US-cfounder", query: "career coach", titles: FOUNDER_TITLES, country: "US", pages: 3 },
  { id: "GB-cfounder", query: "career coach", titles: FOUNDER_TITLES, country: "GB", pages: 2 },
  { id: "US-exec", query: "executive career coach", titles: [], country: "US", pages: 3 },
  { id: "US-jobsearch", query: "job search coach", titles: [], country: "US", pages: 2 },
  { id: "GB-exec", query: "executive career coach", titles: [], country: "GB", pages: 2 },
  { id: "CA-cfounder", query: "career coach", titles: FOUNDER_TITLES, country: "CA", pages: 1 },
  { id: "AU-cfounder", query: "career coach", titles: FOUNDER_TITLES, country: "AU", pages: 1 },
  { id: "CH-coach", query: "career coach", titles: COACH_TITLES, country: "CH", pages: 1 },
  { id: "NL-coach", query: "career coach", titles: COACH_TITLES, country: "NL", pages: 1 },
  { id: "NZ-coach", query: "career coach", titles: COACH_TITLES, country: "NZ", pages: 1 },
  { id: "SG-coach", query: "career coach", titles: COACH_TITLES, country: "SG", pages: 1 },
  { id: "AE-coach", query: "career coach", titles: COACH_TITLES, country: "AE", pages: 1 },
  { id: "SE-coach", query: "career coach", titles: COACH_TITLES, country: "SE", pages: 1 },
  { id: "US-salary", query: "salary negotiation coach", titles: [], country: "US", pages: 2 },
  { id: "US-interview", query: "interview coach", titles: [], country: "US", pages: 2 },
  { id: "US-tech", query: "tech career coach", titles: [], country: "US", pages: 2 },
  { id: "GB-jobsearch", query: "job search coach", titles: [], country: "GB", pages: 1 },
  // round 3 (9 Oct): the lanes that actually paid — UAE 5/25 at $30k+, salary negotiation 4/25
  { id: "AE-coach2", query: "career coach", titles: COACH_TITLES, country: "AE", pages: 3 },
  { id: "SG-coach2", query: "career coach", titles: COACH_TITLES, country: "SG", pages: 2 },
  { id: "NZ-coach2", query: "career coach", titles: COACH_TITLES, country: "NZ", pages: 2 },
  { id: "US-salary2", query: "salary negotiation coach", titles: [], country: "US", pages: 4 },
  { id: "GB-salary", query: "salary negotiation coach", titles: [], country: "GB", pages: 1 },
  { id: "US-coach-more", query: "career coach", titles: COACH_TITLES, country: "US", pages: 8 },
];

const DIR = join(import.meta.dirname, "../../_data/li-leads", RUN);
mkdirSync(DIR, { recursive: true });
const STATE = join(DIR, "state.json");
type P = Record<string, any>;
const state: { spentUsd: number; bought: string[]; profiles: Record<string, P> } = existsSync(STATE)
  ? JSON.parse(readFileSync(STATE, "utf8"))
  : { spentUsd: 0, bought: [], profiles: {} };
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2));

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
const NOT_ICP = /recruit|talent acquisition|human resources|\bhr\b|hrbp|people partner|university|college|school|student|career services|career centre|career center|outplacement consultant at|intern\b/i;
function prefilter(p: P): string | null {
  const cc = p.location?.countryCode ?? p.location?.parsed?.countryCode;
  if (!COUNTRIES[cc]) return `country ${cc ?? "?"}`;
  if (p.openToWork) return "open to work";
  if ((p.followerCount ?? 0) < 1000) return `followers ${p.followerCount ?? 0}`;
  // Current position only: "Former Recruiter → Career Coach" headlines are exactly the ICP.
  const pos = (p.currentPosition ?? []).map((c: P) => `${c.position ?? ""} ${c.companyName ?? ""}`).join(" ");
  if (NOT_ICP.test(pos) && !/coach/i.test(pos)) return "recruiter/HR/university";
  return null;
}

// ── Claude scoring (subscription, $0) ────────────────────────────────────────
const RUBRIC = `You qualify LinkedIn profiles for a cold DM offer: a done-for-you organic LinkedIn content system for
ESTABLISHED career coaches (incl. executive career coaches, job-search / interview / career-transition coaches
and owners of career-coaching firms) already making $30k+/month (absolute floor $20k/month).

Estimate monthly revenue from public signals only: their own branded coaching business (not a side hustle next
to a full-time job), team members/associates, years in business, follower count, number of recommendations,
service rating, high-ticket programs (executive job search, packages, group programs, guarantees), a book,
podcast, media, LinkedIn Top Voice / creator, corporate outplacement contracts. Be conservative; don't invent facts.
A solo 1:1 coach with no program, few followers or a full-time employer is usually under $20k.

Reject: recruiters, HR staff, university/college career advisors, people employed full-time elsewhere,
life/leadership/business coaches whose main offer is NOT careers/job search, beginners, non-English profiles.

Return a JSON array, one object per profile, same order:
{"id": str, "fit": true|false, "est_monthly": "$20-30k"|"$30-50k"|"$50-100k"|"$100k+"|"<$20k",
 "niche": str (max 6 words, who they coach), "offer": str (max 10 words, what they sell),
 "signals": str (max 20 words, the public evidence), "score": 1-10 (fit × revenue confidence)}`;

async function score(batch: P[]): Promise<P[]> {
  const lines = batch.map((p) => JSON.stringify({
    id: p.publicIdentifier, name: `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim(), headline: p.headline,
    country: p.location?.countryCode, followers: p.followerCount, creator: p.creator || p.influencer || undefined,
    recommendations: p.sectionTotals?.receivedRecommendations, services: p.services?.servicesList, rating: p.services?.rating,
    current: (p.currentPosition ?? []).slice(0, 3).map((c: P) => `${c.position} @ ${c.companyName} (${c.duration ?? "?"}): ${String(c.description ?? "").slice(0, 250)}`),
    about: String(p.about ?? "").slice(0, 600),
  })).join("\n");
  const out = await runClaude({ prompt: `${RUBRIC}\n\nPROFILES:\n${lines}${JSON_CONTRACT}`, noMcp: true, timeoutMs: 300_000 });
  return extractJson<P[]>(out);
}

const qualified = () => Object.values(state.profiles).filter((p) => p.ai?.fit && p.ai.est_monthly !== "<$20k");
const strong = () => qualified().filter((p) => p.ai.est_monthly !== "$20-30k");

async function scorePending() {
  const toScore = Object.values(state.profiles).filter((p) => !p.drop && !p.ai);
  for (let i = 0; i < toScore.length; i += 20) {
    try {
      const res = await score(toScore.slice(i, i + 20));
      for (const r of res) { const p = state.profiles[String(r.id)]; if (p) p.ai = r; }
    } catch (e) { console.log(`  ! scoring: ${String(e).slice(0, 120)}`); }
    save();
  }
}

// ── main ─────────────────────────────────────────────────────────────────────
const ADD = opt("add");
if (ADD) {
  const slugs = [...readFileSync(ADD, "utf8").matchAll(/linkedin\.com\/in\/([^/?\s]+)/gi)].map((m) => decodeURIComponent(m[1]).toLowerCase());
  const fresh = [...new Set(slugs)].filter((id) => !state.profiles[id]);
  console.log(`add: ${slugs.length} urls, ${fresh.length} not seen yet`);
  if (fresh.length) {
    const items = await runActor("harvestapi~linkedin-profile-scraper", { urls: fresh.map((id) => `https://www.linkedin.com/in/${id}/`) });
    for (const it of items) {
      const id = String(it.publicIdentifier ?? "").toLowerCase();
      if (id) state.profiles[id] = { ...it, lane: "added-by-hand", drop: prefilter(it) };
    }
    save();
  }
  for (const id of new Set(slugs)) state.profiles[id] && (state.profiles[id].handAdded = true);
  save();
}
await scorePending(); // finish anything a killed run left unscored
outer: for (const lane of LANES) {
  for (let page = 1; page <= lane.pages; page++) {
    if (strong().length >= WANT * 1.15) break outer;
    // "-more" lanes continue the same search further down, so they start after the first lane's pages.
    const base = lane.id.endsWith("-more") ? LANES.find((l) => l.id === lane.id.replace("-more", ""))!.pages : 0;
    const key = `${lane.query}|${lane.titles[0] ?? "-"}|${lane.country}|p${base + page}`;
    if (state.bought.includes(key)) continue;
    if (state.spentUsd + PAGE_COST > BUDGET) { console.log(`budget $${BUDGET} reached`); break outer; }
    let items: P[] = [];
    try {
      items = await runActor("harvestapi~linkedin-profile-search", {
        searchQuery: lane.query, ...(lane.titles.length ? { currentJobTitles: lane.titles } : {}), locations: [COUNTRIES[lane.country]],
        maxItems: 25, startPage: base + page, profileScraperMode: "Full", recentlyPostedOnLinkedIn: true,
      });
    } catch (e) { console.log(`  ! ${lane.id} p${base + page}: ${String(e).slice(0, 120)}`); continue; }
    state.bought.push(key);
    let fresh = 0;
    for (const it of items) {
      const id = String(it.publicIdentifier ?? "");
      if (!id || state.profiles[id]) continue;
      state.profiles[id] = { ...it, lane: lane.id, drop: prefilter(it) };
      fresh++;
    }
    save();
    await scorePending();
    console.log(`${lane.id} p${base + page}: ${items.length} found, ${fresh} new → ${qualified().length} qualified (${strong().length} at $30k+) · $${state.spentUsd.toFixed(2)}`);
    if (items.length < 25) break; // lane exhausted
  }
}

// ── activity (--activity): are they actually posting? ~$0.002/post, cached per profile ──────
if (argv.includes("--activity")) {
  const need = Object.values(state.profiles).filter((p) => (p.handAdded || (p.ai?.fit && p.ai.est_monthly !== "<$20k")) && !p.activity && !String(p.drop ?? "").startsWith("country"));
  console.log(`activity: ${need.length} profiles`);
  for (let i = 0; i < need.length; i += 20) {
    const batch = need.slice(i, i + 20);
    try {
      const posts = await runActor("harvestapi~linkedin-profile-posts", { targetUrls: batch.map((p) => `https://www.linkedin.com/in/${p.publicIdentifier}/`), maxPosts: 10 });
      const now = Date.now();
      for (const p of batch) {
        const mine = posts.filter((x) => String(x.query?.targetUrl ?? "").toLowerCase().includes(`/in/${String(p.publicIdentifier).toLowerCase()}/`));
        const ts = mine.map((x) => x.postedAt?.timestamp ?? Date.parse(x.postedAt?.date ?? "")).filter((t) => t > 0).sort((a, b) => b - a);
        p.activity = { posts30: ts.filter((t) => now - t < 30 * 864e5).length, last: ts[0] ? new Date(ts[0]).toISOString().slice(0, 10) : null };
      }
    } catch (e) { console.log(`  ! activity: ${String(e).slice(0, 120)}`); }
    save();
    console.log(`  activity ${Math.min(i + 20, need.length)}/${need.length} · $${state.spentUsd.toFixed(2)}`);
  }
}

// ── output ───────────────────────────────────────────────────────────────────
const tier = (e: string) => ({ "$100k+": 4, "$50-100k": 3, "$30-50k": 2, "$20-30k": 1 } as Record<string, number>)[e] ?? 0;
const active = (p: P) => (p.activity ? Math.min(p.activity.posts30, 4) : 2); // unknown sits mid-pack
const ranked = qualified().sort((a, b) => tier(b.ai.est_monthly) - tier(a.ai.est_monthly) || active(b) - active(a) || (b.ai.score ?? 0) - (a.ai.score ?? 0) || (b.followerCount ?? 0) - (a.followerCount ?? 0));
// Hand-found profiles that qualify always make the list; the ones that don't go underneath it.
const handIn = ranked.filter((p) => p.handAdded);
const top = [...ranked.filter((p) => !p.handAdded).slice(0, WANT - handIn.length), ...handIn].sort((a, b) => ranked.indexOf(a) - ranked.indexOf(b));
const handOut = Object.values(state.profiles).filter((p) => p.handAdded && !top.includes(p));
const cell = (v: unknown) => { const s = v == null ? "" : String(v).replace(/\n/g, " "); return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const cols = ["#", "Name", "LinkedIn", "Country", "Followers", "Est. monthly", "Posts last 30d", "Last post", "Niche", "Signals"];
const row = (p: P, n: number | string, est?: string) => [n, `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim(), `https://www.linkedin.com/in/${p.publicIdentifier}/`,
  p.location?.countryCode, p.followerCount, est ?? p.ai?.est_monthly, p.activity ? (p.activity.posts30 >= 10 ? "10+" : p.activity.posts30) : "", p.activity?.last ?? "", p.ai?.niche ?? "", p.ai?.signals ?? p.drop ?? ""];
const rows = top.map((p, i) => row(p, i + 1));
if (handOut.length) {
  rows.push([], ["", "ADDED BY HAND, DID NOT QUALIFY"]);
  for (const p of handOut) rows.push(row(p, "", p.ai ? `${p.ai.est_monthly} (no fit)` : `not scored: ${p.drop}`));
}
// Full export: the 100, then everyone else qualified, then every profile that didn't make it and why.
{
  const full = [...rows.slice(0, top.length)].map((r) => [...r, ""]);
  const reserve = ranked.filter((p) => !top.includes(p) && !p.handAdded);
  const section = (title: string) => { full.push([], ["", title]); };
  if (reserve.length) { section(`ALSO QUALIFIED – ${reserve.length} more, ranked`); reserve.forEach((p, i) => full.push([...row(p, top.length + i + 1), ""])); }
  if (handOut.length) { section("ADDED BY HAND – DID NOT QUALIFY"); for (const p of handOut) full.push([...row(p, "", p.ai?.est_monthly ?? ""), p.ai ? (p.ai.fit ? "Under $20k/mo" : "Not an established career coach") : `Filtered: ${p.drop}`]); }
  const why = (d: string) => d.startsWith("country") ? `Outside target countries (${d.slice(8)})` : d.startsWith("followers") ? `Under 1,000 followers (${d.slice(10)})` : d === "open to work" ? "Open to work (job hunting themselves)" : d === "recruiter/HR/university" ? "Current job is recruiter / HR / university" : d;
  const nofit = Object.values(state.profiles).filter((p) => p.ai && !p.handAdded && !qualified().includes(p))
    .sort((a, b) => tier(b.ai.est_monthly) - tier(a.ai.est_monthly) || (b.followerCount ?? 0) - (a.followerCount ?? 0));
  if (nofit.length) { section(`NOT QUALIFIED – ${nofit.length} scored, reason in last column`); for (const p of nofit) full.push([...row(p, "", p.ai.est_monthly), p.ai.fit ? "Under $20k/mo on public signals" : (p.ai.est_monthly === "<$20k" ? "Not a fit and under $20k/mo" : "Not a career coach (other niche or business)")]); }
  const dropped = Object.values(state.profiles).filter((p) => p.drop && !p.ai && !p.handAdded).sort((a, b) => (b.followerCount ?? 0) - (a.followerCount ?? 0));
  if (dropped.length) { section(`NOT QUALIFIED – ${dropped.length} filtered before scoring`); for (const p of dropped) full.push([...row(p, "", ""), why(String(p.drop))]); }
  writeFileSync(join(DIR, "full.csv"), [[...cols, "Why not qualified"], ...full].map((r) => r.map(cell).join(",")).join("\n") + "\n");
}
writeFileSync(join(DIR, "leads.csv"), [cols, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n");
const dropped = Object.values(state.profiles).filter((p) => p.drop).length;
console.log(`\nDONE: ${Object.keys(state.profiles).length} profiles seen · ${dropped} dropped by rules · ${qualified().length} qualified (${strong().length} at $30k+) · top ${top.length} written · Apify $${state.spentUsd.toFixed(2)}`);
console.log(join(DIR, "leads.csv"));
