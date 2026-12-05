// Dream 100 email finder — every person on the list gets an email or an explicit next-best route.
//
//   npx tsx scripts/dream100/run.mts <list.csv|.tsv|.txt|.json> [--run <name>] [--dry] [--budget 15]
//   npx tsx scripts/dream100/run.mts --run <name>              # resume / re-output an existing run
//
// Waterfall — each paid step only sees the people every earlier step failed on:
//   0 social     Instagram / YouTube → bio emails, bio link → real website   (~$0.003/IG profile; YT free)
//   1 resolve    no LinkedIn URL → LinkedIn search by name + company         (~$0.12/person, Apify)
//   2 linkedin   LinkedIn URL → work email + company domain                   (~$0.03/person, Apify)
//   3 domain     still no domain → profile → employer page → website          (~$0.01/person, Apify)
//   4 site       read their website: listed emails, company inbox, IG/X       (free)
//   5 smtp       pattern guesses + every candidate → ask their mail server   (free)
//   6 clearpath  name + domain → hosted SMTP finder (works where ours is blocked) ($0.008/pattern)
//   7 parvenu    last resort, pays only when it finds one                     ($0.05/email found)
//   8 smtp       re-check whatever 6–7 added                                  (free)
//
// Every stage is recorded per person in state.json, so a rerun never pays twice for the same
// lookup. Output: results.csv (one row per person, best email + status + fallback channels) and
// manual.md (the people that still need hands-on research).

const { loadEnv } = await import("../_env.mjs");
loadEnv();
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from "node:fs";
import { join, basename, extname } from "node:path";
const { apifyToken } = await import("../../lib/apify-token");
const { searchProfiles, enrichProfile, enrichCompany } = await import("../../lib/apify");
const { parseList, candidateEmails, emailMatchesPerson, isGenericLocal, domainOf, ascii, isLinkedIn } = await import("./names");
const { verifyMany } = await import("./smtp");
const { crawlSite } = await import("./site");
const { expandLinks, youtubeAbout, igUsername, emailsIn, registrable, isPlatform, siteMentions } = await import("./social");
type Person = import("./names").Person;
type SmtpVerdict = import("./smtp").SmtpVerdict;

// ── args ─────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string) => { const i = argv.indexOf(`--${n}`); return i !== -1 ? argv[i + 1] : undefined; };
const inputPath = argv.find((a, i) => !a.startsWith("--") && !argv[i - 1]?.startsWith("--"));
const DRY = flag("dry");
const BUDGET = Number(opt("budget") ?? 15);
const ONLY = opt("only")?.split(",");
const runName = opt("run") ?? (inputPath ? `${new Date().toISOString().slice(0, 10)}_${basename(inputPath, extname(inputPath)).replace(/[^\w-]+/g, "-")}` : null);
if (!runName) { console.error("usage: run.mts <list> [--run name] [--dry] [--budget usd] [--only stage,stage]"); process.exit(1); }

const DIR = join(import.meta.dirname, "../../_data/dream100", runName);
mkdirSync(DIR, { recursive: true });
const STATE = join(DIR, "state.json");
const LOG = join(DIR, "log.txt");

// ── state ────────────────────────────────────────────────────────────────────
type Source = "linkedin-finder" | "website" | "social" | "pattern" | "clearpath" | "parvenu" | "input";
interface Candidate {
  email: string;
  sources: Source[];
  smtp?: SmtpVerdict;
  smtpLine?: string;
  thirdParty?: string;        // a hosted verifier's own status string, kept verbatim
}
interface Rec extends Person {
  linkedinMatch?: string;     // how the LinkedIn URL was obtained, when we found it
  companyLinkedin?: string | null;
  candidates: Candidate[];
  companyInbox: string[];       // info@/team@/support@ — a real route in, just not personal
  otherContacts: string[];      // named addresses that aren't them (assistant, business manager)
  altDomains: string[];         // other domains they own (funnel domains, name domain)
  brands: string[];             // @mentions from their bio + domain names — what a LinkedIn match must show
  x: string | null;
  done: Record<string, boolean>;
  raw: Record<string, unknown>;
  best?: { email: string | null; status: "verified" | "likely" | "guess" | "none"; why: string };
}
interface State { run: string; input: string | null; created: string; spentUsd: number; people: Rec[] }

let state: State;
if (existsSync(STATE)) {
  state = JSON.parse(readFileSync(STATE, "utf8"));
  if (inputPath) {
    // New rows appended to the list since the last run join in; existing rows keep their progress.
    const known = new Set(state.people.map((p) => p.id));
    for (const p of parseList(readFileSync(inputPath, "utf8"))) if (!known.has(p.id)) state.people.push(fresh(p));
  }
} else {
  if (!inputPath) { console.error(`no run at ${DIR} and no input list given`); process.exit(1); }
  copyFileSync(inputPath, join(DIR, `input${extname(inputPath) || ".txt"}`));
  state = { run: runName, input: inputPath, created: new Date().toISOString(), spentUsd: 0, people: parseList(readFileSync(inputPath, "utf8")).map(fresh) };
}
function fresh(p: Person): Rec {
  return { ...p, candidates: [], companyInbox: [], otherContacts: [], altDomains: [], brands: [], x: null, done: {}, raw: {} };
}
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2));
const log = (...a: unknown[]) => {
  const line = a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ");
  console.log(line);
  writeFileSync(LOG, `${new Date().toISOString()} ${line}\n`, { flag: "a" });
};
const want = (stage: string) => !ONLY || ONLY.includes(stage);

function addCandidate(p: Rec, email: string, source: Source, thirdParty?: string) {
  const e = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e)) return;
  const c = p.candidates.find((x) => x.email === e);
  if (c) {
    if (!c.sources.includes(source)) c.sources.push(source);
    if (thirdParty) c.thirdParty = thirdParty;
  } else p.candidates.push({ email: e, sources: [source], thirdParty });
}

/** Sort a found address: theirs → candidate; generic → company inbox; someone else's → other contacts. */
function file(p: Rec, email: string, source: Source) {
  const e = email.toLowerCase();
  const [local, host] = e.split("@");
  if (!host) return;
  if (emailMatchesPerson(e, p.first, p.last)) addCandidate(p, e, source);
  else if (isGenericLocal(local)) { if (!p.companyInbox.includes(e)) p.companyInbox.push(e); }
  else if (!p.otherContacts.includes(e)) p.otherContacts.push(e);
}

// ── Apify (async run + poll: run-sync times out at 300s on long lists) ──────────
async function runActor(actor: string, input: unknown): Promise<Record<string, any>[]> {
  const t = apifyToken();
  const start = await fetch(`https://api.apify.com/v2/acts/${actor}/runs?token=${t}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
  });
  if (!start.ok) throw new Error(`${actor} start HTTP ${start.status}: ${(await start.text()).slice(0, 300)}`);
  const run = (await start.json()).data;
  let status = run.status, info: any = run;
  while (!["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"].includes(status)) {
    await new Promise((r) => setTimeout(r, 5000));
    info = (await (await fetch(`https://api.apify.com/v2/actor-runs/${run.id}?token=${t}`)).json()).data;
    status = info.status;
  }
  state.spentUsd += info.usageTotalUsd ?? 0;
  log(`  apify ${actor} → ${status} ($${(info.usageTotalUsd ?? 0).toFixed(3)})`);
  if (status !== "SUCCEEDED") throw new Error(`${actor} ${status}`);
  return (await (await fetch(`https://api.apify.com/v2/datasets/${info.defaultDatasetId}/items?token=${t}&clean=1`)).json()) as Record<string, any>[];
}

const slugOf = (u: string | null | undefined) => u?.match(/linkedin\.com\/in\/([^/?#]+)/i)?.[1]?.toLowerCase() ?? null;
const people = state.people;
log(`\n=== run ${runName}: ${people.length} people${DRY ? " (dry)" : ""}`);

// ── cost preview ─────────────────────────────────────────────────────────────
{
  const noLi = people.filter((p) => !p.linkedin && !p.done.resolve).length;
  const liTodo = people.filter((p) => !p.done.linkedin).length; // everyone gets an LI URL by step 2, best case
  const est = people.filter((p) => p.instagram && !p.done.social).length * 0.005 + noLi * 0.12 + liTodo * 0.03 + people.length * 0.04 + people.length * 0.5 * 0.05;
  log(`estimated worst-case Apify spend: $${est.toFixed(2)} (budget $${BUDGET}, already spent $${state.spentUsd.toFixed(2)})`);
  if (DRY) {
    for (const p of people) log(`  ${p.row}. ${p.fullName} | ${p.company ?? "-"} | ${p.domain ?? "-"} | ${p.linkedin ?? "-"}`);
    save(); process.exit(0);
  }
  if (est > BUDGET) { log(`estimate exceeds --budget ${BUDGET}; rerun with a higher --budget`); process.exit(1); }
}
const overBudget = () => state.spentUsd > BUDGET;

// ── 0 social: Instagram / YouTube → emails + real website ────────────────────
if (want("social")) {
  const todo = people.filter((p) => (p.instagram || p.youtube) && !p.done.social);
  log(`0 social: ${todo.length}`);
  const sitesOf = new Map<string, string[]>();

  const ig = todo.filter((p) => igUsername(p.instagram));
  for (let i = 0; i < ig.length && !overBudget(); i += 50) {
    const batch = ig.slice(i, i + 50);
    try {
      const items = await runActor("apify~instagram-profile-scraper", { usernames: batch.map((p) => igUsername(p.instagram)) });
      for (const it of items) {
        const p = batch.find((x) => igUsername(x.instagram) === String(it.username ?? "").toLowerCase());
        if (!p) continue;
        p.raw.instagram = { fullName: it.fullName, bio: it.biography, followers: it.followersCount, links: (it.externalUrls ?? []).map((l: any) => l.url) };
        for (const e of emailsIn(`${it.biography ?? ""} ${it.businessEmail ?? ""} ${it.publicEmail ?? ""}`)) file(p, e, "social");
        const links = [it.externalUrl, ...(it.externalUrls ?? []).map((l: any) => l.url)].filter(Boolean);
        sitesOf.set(p.id, [...(sitesOf.get(p.id) ?? []), ...links]);
        // "@membershipio" style co-founder mentions are brands worth keeping for the LinkedIn match.
        p.title ??= String(it.fullName ?? "").split("|")[1]?.trim() || null;
        for (const m of String(it.biography ?? "").matchAll(/@([a-z0-9._]{3,30})/gi)) p.brands.push(m[1].toLowerCase());
      }
    } catch (e) { log(`  ! instagram batch ${i}: ${e}`); }
  }
  for (const p of todo.filter((x) => x.youtube)) {
    const yt = await youtubeAbout(p.youtube!);
    p.raw.youtube = yt;
    for (const e of yt.emails) file(p, e, "social");
    sitesOf.set(p.id, [...(sitesOf.get(p.id) ?? []), ...yt.links]);
  }

  // Bio links → final business sites; pick the domain that carries their name first.
  for (const p of todo) {
    const { sites, emails } = await expandLinks([...new Set(sitesOf.get(p.id) ?? [])]);
    for (const e of emails) file(p, e, "social");
    // Addresses they publish point at their domain too (person-12035@example.com → the business).
    const FREEMAIL = /^(gmail|googlemail|yahoo|hotmail|outlook|icloud|me|aol|proton|protonmail|live|msn)\./;
    const mailDoms = [...p.candidates.map((c) => c.email), ...p.companyInbox, ...p.otherContacts]
      .map((e) => e.split("@")[1]).filter((d) => d && !FREEMAIL.test(d) && !isPlatform(d));
    const doms = [...new Set([...sites.map((u) => domainOf(u)).filter((d): d is string => !!d && !isPlatform(d)), ...mailDoms].map(registrable))];
    const nameKey = ascii(`${p.first}${p.last}`).replace(/[^a-z]/g, "");
    const ranked = doms.sort((a, b) => Number(b.includes(nameKey)) - Number(a.includes(nameKey)));
    if (!p.domain && ranked[0]) { p.domain = ranked[0]; p.website = sites.find((u) => domainOf(u) && registrable(domainOf(u)!) === ranked[0]) ?? null; }
    for (const d of ranked) if (d !== p.domain && !p.altDomains.includes(d)) p.altDomains.push(d);

    // Creators very often own firstlast.com even when the bio links a funnel domain. Only kept if
    // the homepage names their handle or full name — a namesake's site is worse than none.
    if (p.last && nameKey.length > 5) {
      const guess = `${nameKey}.com`;
      if (guess !== p.domain && !p.altDomains.includes(guess)) {
        const handle = igUsername(p.instagram);
        if (await siteMentions(guess, [handle ? `instagram.com/${handle}` : "", p.fullName])) {
          // Their own name domain beats a funnel domain as the place their inbox lives.
          if (p.domain) p.altDomains.unshift(p.domain);
          p.domain = guess; p.website = `https://${guess}`;
          log(`  + ${p.fullName}: owns ${guess}`);
        }
      }
    }
    // Brand for the LinkedIn match when the list gave none: the business domain's name.
    p.company ??= p.domain ? p.domain.split(".")[0] : null;
    log(`  ${p.fullName}: ${p.domain ?? "no site"}${p.altDomains.length ? ` (+${p.altDomains.join(", ")})` : ""}${p.candidates.length ? ` · ${p.candidates.map((c) => c.email).join(" ")}` : ""}${p.companyInbox.length ? ` · inbox ${p.companyInbox.join(" ")}` : ""}`);
    p.done.social = true;
  }
  save();
}

// ── 1 resolve: find LinkedIn URLs ────────────────────────────────────────────
if (want("resolve")) {
  // Without a company or brand to confirm against, a name search is a coin flip ("Henrik Lindqvist").
  const todo = people.filter((p) => !p.linkedin && !p.done.resolve && p.last && (p.company || p.domain || p.brands?.length));
  log(`1 resolve: ${todo.length} without LinkedIn`);
  for (const p of todo) {
    if (overBudget()) break;
    try {
      // Name only: adding the brand to LinkedIn's keyword search zeroes it out more often than not.
      const hits = await searchProfiles({ query: `${p.first} ${p.last}`, maxItems: 10 });
      state.spentUsd += 0.1 + hits.length * 0.004;
      const f = ascii(p.first), l = ascii(p.last);
      const brandWords = [p.company, p.domain?.split(".")[0], ...p.altDomains.map((d) => d.split(".")[0]), ...(p.brands ?? [])]
        .filter(Boolean).map((x) => ascii(x!).replace(/[^a-z0-9 ]/g, "")).filter((w) => w.length > 3);
      const co = brandWords.length ? brandWords.join(" ") : null;
      const scored = hits.map((h) => {
        const name = ascii(h.name ?? `${h.firstName ?? ""} ${h.lastName ?? ""}`);
        const job = ascii(`${h.headline ?? ""} ${h.companyName ?? ""} ${(h.currentPosition ?? []).map((c) => c.companyName).join(" ")}`);
        let s = 0;
        if (f && name.includes(f)) s += 2;
        if (l && name.includes(l)) s += 2;
        const jobFlat = job.replace(/[^a-z0-9]/g, "");
        if (co && brandWords.some((w) => job.includes(w) || jobFlat.includes(w.replace(/ /g, "")))) s += 3;
        return { h, s };
      }).sort((a, b) => b.s - a.s);
      const top = scored[0];
      // Name must match, and with a company given the company must match too — a wrong LinkedIn
      // URL buys a confident email for a stranger.
      const need = co ? 7 : 4;
      if (top && top.s >= need) {
        const h = top.h;
        p.linkedin = h.linkedinUrl ?? h.publicProfileUrl ?? (h.publicIdentifier ? `https://www.linkedin.com/in/${h.publicIdentifier}` : null);
        p.linkedinMatch = `search score ${top.s}`;
        p.title ??= h.headline ?? null;
        p.company ??= h.companyName ?? h.currentPosition?.[0]?.companyName ?? null;
        p.companyLinkedin = (h.currentPosition as any)?.[0]?.companyLinkedinUrl ?? null;
        log(`  ✓ ${p.fullName} → ${p.linkedin}`);
      } else log(`  ✗ ${p.fullName}: no confident LinkedIn match (best score ${top?.s ?? 0})`);
      p.raw.resolve = hits.slice(0, 3).map((h) => ({ name: h.name, headline: h.headline, url: h.linkedinUrl ?? h.publicIdentifier }));
    } catch (e) { log(`  ! ${p.fullName}: ${e}`); continue; }
    p.done.resolve = true; save();
  }
}

// ── 2 linkedin: LinkedIn URL → email + domain ────────────────────────────────
if (want("linkedin") && !overBudget()) {
  const todo = people.filter((p) => p.linkedin && isLinkedIn(p.linkedin) && !p.done.linkedin);
  log(`2 linkedin finder: ${todo.length}`);
  for (let i = 0; i < todo.length; i += 25) {
    const batch = todo.slice(i, i + 25);
    try {
      const items = await runActor(process.env.LINKEDIN_EMAIL_APIFY_ACTOR || "vulnv~linkedin-email-finder", { urls: batch.map((p) => p.linkedin) });
      for (const it of items) {
        const p = batch.find((x) => slugOf(x.linkedin) === slugOf(it.linkedin_url ?? it.linkedinUrl ?? it.url));
        if (!p) continue;
        p.raw.linkedin = it;
        if (it.email) addCandidate(p, it.email, "linkedin-finder");
        if (it.domain && !p.domain) p.domain = domainOf(it.domain);
        if (it.company && !p.company) p.company = it.company;
      }
      for (const p of batch) p.done.linkedin = true;
      save();
    } catch (e) { log(`  ! batch ${i}: ${e}`); }
  }
}

// ── 3 domain: employer website via the LinkedIn company page ─────────────────
if (want("domain") && !overBudget()) {
  const todo = people.filter((p) => !p.domain && !p.done.domain && (p.linkedin || p.companyLinkedin));
  log(`3 domain: ${todo.length} without a domain`);
  for (const p of todo) {
    try {
      let companyUrl = p.companyLinkedin ?? null;
      if (!companyUrl && p.linkedin) {
        const prof = await enrichProfile(p.linkedin);
        state.spentUsd += 0.004;
        companyUrl = prof?.currentPosition?.[0]?.companyLinkedinUrl ?? null;
        p.title ??= prof?.headline ?? null;
        p.company ??= prof?.currentPosition?.[0]?.companyName ?? null;
      }
      // Only ever by exact URL: a name search lands on a different business (see lib/apify enrichCompany).
      if (companyUrl) {
        const c = await enrichCompany({ url: companyUrl });
        state.spentUsd += 0.004;
        p.website ??= c?.website ?? null;
        p.domain = domainOf(c?.website);
        log(`  ${p.fullName} → ${p.domain ?? "no website on company page"}`);
      } else log(`  ${p.fullName}: no employer page on profile`);
    } catch (e) { log(`  ! ${p.fullName}: ${e}`); continue; }
    p.done.domain = true; save();
  }
}

// ── 4 site: listed emails + company inbox + socials ──────────────────────────
if (want("site")) {
  const todo = people.filter((p) => p.domain && !p.done.site);
  const domainsOf = (p: Rec) => [p.domain!, ...p.altDomains].slice(0, 3);
  log(`4 website crawl: ${todo.length}`);
  const cache = new Map<string, Awaited<ReturnType<typeof crawlSite>>>();
  let i = 0;
  await Promise.all(Array.from({ length: 10 }, async () => {
    while (i < todo.length) {
      const p = todo[i++];
      const pages: number[] = [];
      for (const d of domainsOf(p).slice(0, 2)) {
        if (!cache.has(d)) cache.set(d, await crawlSite(d === p.domain ? (p.website ?? d) : d));
        const s = cache.get(d)!;
        pages.push(s.pagesRead.length);
        const own = [d, ...p.altDomains];
        for (const e of s.emails) {
          const host = e.split("@")[1];
          // Off-domain addresses on a site are usually vendors (agency, host, form tool) unless
          // they carry the person's name.
          if (emailMatchesPerson(e, p.first, p.last) || own.some((o) => host === o || host.endsWith(`.${o}`))) file(p, e, "website");
        }
        p.instagram ??= s.instagram ? `https://instagram.com/${s.instagram}` : null;
        p.x ??= s.x ? `https://x.com/${s.x}` : null;
        p.youtube ??= s.youtube ? `https://youtube.com/${s.youtube}` : null;
      }
      p.raw.site = { pages };
      p.done.site = true;
      save(); // per person — a stopped run keeps what it crawled
    }
  }));
  save();
}

// ── 5 / 8 smtp: patterns + verify every candidate ────────────────────────────
async function smtpPass(label: string) {
  for (const p of people) {
    if (p.domain && p.first && !p.done.patterns) {
      for (const e of candidateEmails(p.first, p.last, p.domain)) addCandidate(p, e, "pattern");
      const nameKey = ascii(`${p.first}${p.last}`).replace(/[^a-z]/g, "");
      for (const d of p.altDomains.filter((d) => d.includes(nameKey)).slice(0, 1)) {
        for (const e of candidateEmails(p.first, p.last, d, 5)) addCandidate(p, e, "pattern");
      }
      p.done.patterns = true;
    }
  }
  const byDomain = new Map<string, Set<string>>();
  for (const p of people) for (const c of p.candidates) {
    if (c.smtp) continue;
    const d = c.email.split("@")[1];
    if (!byDomain.has(d)) byDomain.set(d, new Set());
    byDomain.get(d)!.add(c.email);
  }
  log(`${label} smtp: ${[...byDomain.values()].reduce((n, s) => n + s.size, 0)} addresses across ${byDomain.size} domains`);
  const checks = await verifyMany([...byDomain].map(([domain, s]) => ({ domain, emails: [...s] })));
  for (const p of people) for (const c of p.candidates) {
    const chk = checks.get(c.email.split("@")[1]);
    const r = chk?.results[c.email];
    if (r) { c.smtp = r.verdict; c.smtpLine = `${chk!.provider}: ${r.line}`; }
  }
  for (const [d, chk] of checks) log(`  ${d} [${chk.provider}] ${chk.catchAll === true ? "CATCH-ALL" : chk.catchAll === false ? "honest" : "no answer"}${chk.error ? ` — ${chk.error.slice(0, 90)}` : ""}`);
  save();
}
if (want("smtp")) await smtpPass("5");

// A person is settled once they have an address the mail server itself confirmed, or one they
// publish themselves. Everyone else goes on down the waterfall.
const published = (c: Candidate) => c.sources.includes("website") || c.sources.includes("social");
const settled = (p: Rec) => p.candidates.some((c) => c.smtp === "valid" || (published(c) && c.smtp !== "invalid"));

// ── 6 clearpath: hosted pattern+SMTP finder ──────────────────────────────────
if (want("clearpath") && !overBudget()) {
  const todo = people.filter((p) => !settled(p) && !p.done.clearpath && p.first && p.last && (p.domain || p.company));
  log(`6 clearpath: ${todo.length}`);
  if (todo.length) {
    try {
      const nameDom = (p: Rec) => p.altDomains.find((d) => d.includes(ascii(`${p.first}${p.last}`).replace(/[^a-z]/g, "")));
      const jobs = todo.flatMap((p) => [p.domain ?? p.company, nameDom(p)].filter(Boolean).map((d) => ({ firstName: p.first, surname: p.last, domain: d })));
      const items = await runActor("clearpath~email-finder-api", { people: jobs });
      for (const it of items) {
        const p = todo.find((x) =>
          ascii(String(it.firstName ?? it.first_name ?? "")) === ascii(x.first) &&
          ascii(String(it.surname ?? it.lastName ?? it.last_name ?? "")) === ascii(x.last));
        if (!p) continue;
        (p.raw.clearpath ??= [] as unknown[]) && (p.raw.clearpath as unknown[]).push(it);
        // validationStatus is the verdict (valid / catch_all / …); `status` only says a pattern was tried.
        const status = String(it.validationStatus ?? it.status ?? "");
        const email = it.email ?? it.bestEmail ?? it.result?.email;
        if (email) addCandidate(p, email, "clearpath", status || "found");
        if (!p.domain && email) p.domain = String(email).split("@")[1];
      }
      for (const p of todo) p.done.clearpath = true;
      save();
    } catch (e) { log(`  ! clearpath: ${e}`); }
  }
}

// ── 7 parvenu: pay-per-found last resort ─────────────────────────────────────
if (want("parvenu") && !overBudget()) {
  const todo = people.filter((p) => !settled(p) && !p.candidates.some((c) => c.sources.some((s) => s !== "pattern") && c.smtp !== "invalid") && !p.done.parvenu);
  log(`7 parvenu: ${todo.length}`);
  if (todo.length) {
    const line = (p: Rec) => p.linkedin ?? [p.fullName, p.company, p.domain].filter(Boolean).join(", ");
    try {
      const items = await runActor("parvenu~email-enrichment", { people: todo.map(line) });
      for (const it of items) {
        const key = String(it.input ?? it.query ?? it.linkedinUrl ?? it.name ?? "");
        const p = todo.find((x) => key === line(x) || (slugOf(key) && slugOf(key) === slugOf(x.linkedin)) || ascii(String(it.name ?? "")) === ascii(x.fullName));
        if (!p) continue;
        p.raw.parvenu = it;
        if (it.email) addCandidate(p, it.email, "parvenu", String(it.status ?? it.verification ?? "found"));
      }
      for (const p of todo) p.done.parvenu = true;
      save();
    } catch (e) { log(`  ! parvenu: ${e}`); }
  }
}
if (want("smtp")) await smtpPass("8");

// ── pick + output ────────────────────────────────────────────────────────────
// Creator-founders overwhelmingly use first@theirdomain; first.last is the corporate default.
const PATTERN_RANK = (e: string, first = "") => {
  const local = e.split("@")[0];
  if (first && local === ascii(first).replace(/[^a-z]/g, "")) return 4;
  return local.includes(".") ? 3 : local.length <= 3 ? 1 : 2;
};
for (const p of people) {
  const live = p.candidates.filter((c) => c.smtp !== "invalid" && c.smtp !== "no_mx");
  const score = (c: Candidate) => {
    // clearpath on a catch-all domain only tried the likeliest pattern — that's a guess, not a find.
    const guessOnly = (s: Source) => s === "pattern" || (s === "clearpath" && /catch/i.test(c.thirdParty ?? ""));
    const found = c.sources.filter((s) => !guessOnly(s)).length;
    const hostedValid = /valid|verified|deliverable|high/i.test(c.thirdParty ?? "") && !/invalid|undeliverable/i.test(c.thirdParty ?? "");
    if (c.smtp === "valid") return 100 + found;
    if (published(c)) return 90;
    if (hostedValid) return 80 + found;
    if (found >= 2) return 70;
    if (found === 1) return 60;
    return (c.sources.includes("clearpath") ? 40 : 10) + PATTERN_RANK(c.email, p.first);
  };
  const best = live.sort((a, b) => score(b) - score(a))[0];
  if (!best) { p.best = { email: null, status: "none", why: p.domain ? "every candidate rejected" : "no company domain" }; continue; }
  const s = score(best);
  p.best = {
    email: best.email,
    status: s >= 80 ? "verified" : s >= 60 ? "likely" : "guess",
    // NB a "guess" on a catch-all domain will not bounce — it may just never reach them.
    why: [
      best.sources.join("+"),
      best.smtp ? `smtp:${best.smtp}` : null,
      best.thirdParty ? `3rd-party:${best.thirdParty}` : null,
    ].filter(Boolean).join(" · "),
  };
}
save();

const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
// The one address to actually write to: a real personal email, else the team, else the inbox.
const routeOf = (p: Rec) =>
  p.best?.email && p.best.status !== "guess" ? p.best.email
  : p.otherContacts.find((e) => !/privacy|legal|complaints/i.test(e))
  ?? p.companyInbox[0]
  ?? p.best?.email
  ?? (p.instagram ? `DM ${p.instagram}` : p.youtube ? `YouTube ${p.youtube}` : null);
const cols = ["#", "Name", "Best route", "Company", "Title", "Email", "Status", "Why", "Other emails", "Company inbox", "Team contacts", "LinkedIn", "Website", "Other domains", "Instagram", "X", "YouTube", "Notes"];
const rows = people.map((p) => [
  p.row, p.fullName, routeOf(p), p.company, p.title, p.best?.email, p.best?.status, p.best?.why,
  p.candidates.filter((c) => c.email !== p.best?.email && c.smtp !== "invalid" && c.sources.some((s) => s !== "pattern")).map((c) => c.email).join(" "),
  p.companyInbox.join(" "), p.otherContacts.join(" "), p.linkedin, p.website ?? (p.domain ? `https://${p.domain}` : null), p.altDomains.join(" "), p.instagram, p.x, p.youtube, p.notes,
]);
writeFileSync(join(DIR, "results.csv"), [cols, ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n");

const counts = { verified: 0, likely: 0, guess: 0, none: 0 } as Record<string, number>;
for (const p of people) counts[p.best?.status ?? "none"]++;
const manual = people.filter((p) => p.best?.status !== "verified");
writeFileSync(join(DIR, "manual.md"), [
  `# Dream 100 — manual research queue (${runName})`,
  "",
  `${counts.verified} verified · ${counts.likely} likely · ${counts.guess} guess · ${counts.none} none`,
  "",
  ...manual.map((p) => [
    `## ${p.row}. ${p.fullName}${p.company ? ` — ${p.company}` : ""}`,
    `- now: ${p.best?.email ?? "nothing"} (${p.best?.status}; ${p.best?.why})`,
    `- linkedin: ${p.linkedin ?? "NOT FOUND"} · site: ${p.domain ?? "NOT FOUND"} · ig: ${p.instagram ?? "-"}`,
    p.companyInbox.length ? `- company inbox: ${p.companyInbox.join(", ")}` : null,
    p.otherContacts.length ? `- team contacts: ${p.otherContacts.join(", ")}` : null,
    `- check: podcast guest pages, newsletter footer, personal site, IG/X bio, press/speaker pages, Crunchbase`,
    "",
  ].filter(Boolean).join("\n")),
].join("\n"));

log(`\nDONE ${runName}: ${counts.verified} verified · ${counts.likely} likely · ${counts.guess} guess · ${counts.none} none · Apify ~$${state.spentUsd.toFixed(2)}`);
log(`→ ${join(DIR, "results.csv")}\n→ ${join(DIR, "manual.md")}`);
