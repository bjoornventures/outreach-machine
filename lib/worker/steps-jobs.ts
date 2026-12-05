// THE STEPS ON THE VALUE PAGE (4 Nov 2026). Runs when a Loom link is pasted.
//
//   transcript  what Adam actually said in the Loom, from Loom itself, nothing for him to do
//   accounts    every account of theirs, personal and company: Instagram, YouTube, X, LinkedIn, Facebook. Followers, bio and the links on each, read today.
//               The first version read one Instagram: Axel Moss's 272-follower one, while the Loom went through 7.7k on X, 9.1k on LinkedIn and the company's Instagram with its five links.
//   steps       per account: where to go, which links to remove as he says in the Loom (never one to add: 7 Nov 2026), the exact words to paste. Only what can be done on what they have today.
//
// Worker only: Apify, headless Chrome and `claude -p` live on the Mac. lib/page-steps.ts checks what comes back.

import fs from "node:fs";
import path from "node:path";
import { runSync } from "@/lib/apify";
import { runClaude, extractJson, JSON_CONTRACT } from "@/lib/claude";
import { loomInfo, loomTranscript } from "@/lib/loom";
import { accountUrl, cleanSteps, dedupeAccounts, parseSocial, pickAccounts, sameUrl, type FoundAccount, type PageSteps, type Platform, type StepAnswer } from "@/lib/page-steps";
import { langOf } from "@/lib/outreach-templates";
import { getPerson, updateValuePlan, type PersonDetail } from "@/lib/people";
import { playbookPrompt } from "@/lib/playbook";
import { requireWorker } from "@/lib/runtime";
import { publishValuePageFor } from "@/lib/value-publish";
import { isV2Page } from "@/lib/loom-version";
import type { ValuePlan } from "@/lib/value-plan";
import { openBrowser, renderPage, scrapeInstagram, type PageFacts, type Presence } from "./audit-jobs";
import { ensureLoomExtras, presenceFor } from "./value-jobs";

const DATA_DIR = path.join(process.cwd(), "_data", "dream100", "value");
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";
/** How long a Loom's transcript may take before the job says so on the Looms tab. */
const TRANSCRIPT_PATIENCE_MS = 40 * 60_000;
/** Read at the press and still good when the Loom comes, so pasting the link does not read everything again. "Redo the steps" always reads them again. */
const ACCOUNTS_FRESH_MS = 3 * 24 * 3_600_000;
/** How long one run waits for Loom to finish the transcript, a minute or two after the recording stops: he is waiting to send. */
const TRANSCRIPT_WAIT_MS = 4 * 60_000;

// ── who they are, for checking a guessed account ──────────────────────────────────────────────
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
function brandWords(person: PersonDetail, p: Presence): string[] {
  const legal = new Set(["ab", "hb", "kb", "ltd", "inc", "llc", "gmbh", "as", "the", "and", "och", "group", "holding", "fonder", "funds", "am"]);
  const words = norm(person.company ?? "").split(" ").filter((w) => w.length >= 3 && !legal.has(w));
  const host = (() => { try { return new URL(p.site?.final ?? person.website ?? "").hostname.replace(/^www\./, "").split(".")[0]; } catch { return ""; } })();
  return [...new Set([...words, host].filter(Boolean))];
}
/** A guessed handle is theirs only when the name fits AND something ties it to the brand: @handle-4ec60 on X is another Axel Moss, with a customer-service site. */
function looksLikeThem(person: PersonDetail, brands: string[], a: { handle: string; name?: string | null; bio?: string | null; website?: string | null }): boolean {
  const name = norm(a.name ?? "");
  const hay = norm(`${a.handle} ${a.bio ?? ""} ${a.website ?? ""}`);
  const tied = brands.some((b) => hay.replace(/ /g, "").includes(b.replace(/ /g, "")));
  const parts = norm(person.full_name ?? "").split(" ").filter(Boolean);
  const theirName = parts.length > 1 && parts.every((x) => name.includes(x));
  const brandName = brands.some((b) => name.replace(/ /g, "").includes(b.replace(/ /g, "")));
  return tied && (theirName || brandName);
}

// ── reading one account ───────────────────────────────────────────────────────────────────────
async function readX(handle: string): Promise<{ handle: string; name: string; bio: string; followers: number | null; website: string | null } | null> {
  for (const api of ["https://api.fxtwitter.com", "https://api.vxtwitter.com"]) {
    try {
      const r = await fetch(`${api}/${encodeURIComponent(handle)}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(15_000) });
      if (r.status === 404) continue;
      const d = (await r.json()) as Record<string, any>;
      const u = (d.user ?? d) as Record<string, any>;
      const name = u.name ?? null;
      if (!name) continue;
      const website = typeof u.website === "string" ? u.website : u.website?.url ?? null;
      return { handle: String(u.screen_name ?? handle), name: String(name), bio: String(u.description ?? ""), followers: u.followers ?? u.followers_count ?? null, website };
    } catch { /* the next one */ }
  }
  return null;
}

async function readYouTube(url: string): Promise<{ url: string; label: string; name: string; bio: string; links: { title: string; url: string }[] } | null> {
  const base = url.replace(/\/+$/, "").replace(/\/(videos|shorts|featured|streams|about)$/, "");
  const r = await fetch(`${base}/about`, { headers: { "user-agent": UA, "accept-language": "en", cookie: "CONSENT=YES+1; SOCS=CAI" }, signal: AbortSignal.timeout(25_000) });
  if (!r.ok) return null;
  const html = await r.text();
  const links = [...html.matchAll(/"channelExternalLinkViewModel":\{"title":\{"content":"([^"]+)"\},"link":\{"content":"([^"]+)"/g)].map((m) => ({ title: m[1], url: `https://${m[2].replace(/^https?:\/\//, "")}` }));
  const canon = html.match(/"canonicalChannelUrl":"([^"]+)"/)?.[1]?.replace(/^http:/, "https:");
  const name = html.match(/<meta property="og:title" content="([^"]+)"/)?.[1] ?? "";
  const bio = html.match(/<meta property="og:description" content="([^"]*)"/)?.[1] ?? "";
  const handle = canon?.match(/@[^/]+$/)?.[0];
  return { url: canon ?? base, label: handle ?? name, name, bio, links };
}

async function readFacebook(url: string): Promise<{ name: string; bio: string; followers: number | null; links: { title: string; url: string }[] } | null> {
  const items = await runSync<Record<string, any>>("apify~facebook-pages-scraper", { startUrls: [{ url }] });
  const d = items[0];
  if (!d?.title) return null;
  const links = ((d.websites ?? []) as string[]).filter((w) => /^https?:/.test(w) && !/maps\.google|facebook\.com/.test(w)).map((w) => ({ title: "Website", url: w }));
  return { name: String(d.title), bio: String(d.intro ?? ""), followers: d.followers ?? null, links };
}

async function readLinkedIn(url: string, kind?: "company" | "profile"): Promise<{ name: string; bio: string; followers: number | null; links: { title: string; url: string }[] } | null> {
  if (kind === "company") {
    const d = (await runSync<Record<string, any>>("harvestapi~linkedin-company", { companies: [url] }))[0];
    if (!d?.name) return null;
    return { name: String(d.name), bio: String(d.tagline ?? ""), followers: d.followerCount ?? null, links: d.website ? [{ title: "Website", url: String(d.website) }] : [] };
  }
  const d = (await runSync<Record<string, any>>("harvestapi~linkedin-profile-scraper", { profileScraperMode: "Profile details no email ($4 per 1k)", queries: [url] }))[0];
  if (!d?.firstName && !d?.headline) return null;
  return { name: `${d.firstName ?? ""} ${d.lastName ?? ""}`.trim(), bio: `${d.headline ?? ""}${d.about ? `\nAbout starts: ${String(d.about).slice(0, 300)}` : ""}`, followers: d.followerCount ?? null, links: ((d.websites ?? []) as unknown[]).map((w) => (typeof w === "string" ? w : String((w as { url?: string })?.url ?? ""))).filter(Boolean).map((w) => ({ title: "Website", url: w })) };
}

// ── finding them all ──────────────────────────────────────────────────────────────────────────
type Cand = { platform: Platform; slug: string; kind?: "company" | "profile"; guess?: boolean };

/** A research pass for the accounts nothing links to. Adam shows them in the Loom: Mattias's own X was linked from nowhere on his site or his profiles. */
async function searchMissing(person: PersonDetail, have: Cand[], log: (l: string) => void): Promise<Cand[]> {
  const prompt = `Find the social media accounts of ${person.full_name}${person.company ? `, of ${person.company}` : ""}${person.website ? ` (${person.website})` : ""}. Both their own personal accounts and the company's: Instagram, X, LinkedIn, Facebook, YouTube, TikTok. Use WebSearch and WebFetch, a few searches are enough.

Already known: ${have.map((c) => `${c.platform}:${c.slug}`).join(", ") || "none"}.

List only the accounts you are sure are theirs and that are not on the known list. Someone with the same name is not them.

Return a JSON object: { "urls": string[] }${JSON_CONTRACT}`;
  try {
    const out = await runClaude({ prompt, allowedTools: ["WebSearch", "WebFetch"], model: "sonnet", timeoutMs: 4 * 60_000, noMcp: true });
    const urls = (extractJson(out) as { urls?: unknown } | null)?.urls;
    const list = (Array.isArray(urls) ? urls : []).map((u) => parseSocial(String(u))).filter((c): c is NonNullable<typeof c> => !!c);
    log(`steps: the search added ${list.map((c) => `${c.platform}:${c.slug}`).join(", ") || "nothing"}`);
    return list;
  } catch (e) { log(`steps: account search skipped: ${e instanceof Error ? e.message : e}`); return []; }
}

export async function gatherAccounts(person: PersonDetail, p: Presence, log: (l: string) => void): Promise<FoundAccount[]> {
  const raw: string[] = [
    person.instagram_handle ? `https://www.instagram.com/${person.instagram_handle.replace(/^@/, "")}` : "",
    person.x_handle ? `https://x.com/${person.x_handle.replace(/^@/, "")}` : "",
    person.linkedin_url ?? "", person.facebook_url ?? "", person.youtube_url ?? "",
    ...(person.links ?? []).map((l) => l.url),
    ...(p.site?.socials ?? []), ...(p.cta?.socials ?? []), ...(p.hub?.socials ?? []), ...(p.hub?.links ?? []).map((l) => l.url),
    ...(p.instagram?.links ?? []).map((l) => l.url), ...(p.site?.ctas ?? []).map((c) => c.href),
    p.youtube?.url ?? "",
  ];
  const cands = new Map<string, Cand>();
  const add = (c: Cand) => { const k = `${c.platform}:${c.slug.toLowerCase()}`; if (!cands.has(k)) cands.set(k, c); };
  for (const u of raw) { if (!u) continue; const c = parseSocial(u); if (c) add(c); }
  for (const c of await searchMissing(person, [...cands.values()], log)) add(c);
  // the handle they use on one platform, tried on the others (@handle-ee381 on Instagram is @fundhandle on X), and "@handle-923f3 on all platforms" in a video description
  const said = [...(p.youtube?.latest?.description ?? "").matchAll(/@([A-Za-z0-9_.]{3,30})/g)].map((m) => m[1]);
  const handles = new Set([...said, ...[...cands.values()].filter((c) => ["instagram", "x"].includes(c.platform) || c.slug.startsWith("@")).map((c) => c.slug.replace(/^@/, ""))]);
  for (const h of handles) {
    if (!/^[A-Za-z0-9_]{3,15}$/.test(h)) continue;
    add({ platform: "x", slug: h, guess: true });
  }
  for (const h of handles) if (/^[A-Za-z0-9_.]{3,30}$/.test(h)) add({ platform: "instagram", slug: h, guess: true });

  const brands = brandWords(person, p);
  const found: FoundAccount[] = [];
  const keep = (a: FoundAccount) => { if (!found.some((f) => sameUrl(f.url) === sameUrl(a.url))) found.push(a); };
  const read = async (c: Cand) => {
    const url = accountUrl(c);
    try {
      if (c.platform === "instagram") {
        const ig = await scrapeInstagram(c.slug);
        if (!ig || ig.followers == null) { if (!c.guess) log(`steps: instagram ${c.slug} does not open`); return; }
        if (c.guess && !looksLikeThem(person, brands, { handle: ig.handle, name: ig.name, bio: ig.bio, website: ig.links[0]?.url })) return;
        keep({ key: `instagram:${ig.handle.toLowerCase()}`, platform: "instagram", label: `@${ig.handle}`, url: `https://www.instagram.com/${ig.handle}/`, name: ig.name, bio: ig.bio, followers: ig.followers, links: ig.links });
      } else if (c.platform === "x") {
        const x = await readX(c.slug);
        if (!x) return;
        if (c.guess && !looksLikeThem(person, brands, { handle: x.handle, name: x.name, bio: x.bio, website: x.website })) return;
        keep({ key: `x:${x.handle.toLowerCase()}`, platform: "x", label: `@${x.handle}`, url: `https://x.com/${x.handle}`, name: x.name, bio: x.bio, followers: x.followers, links: x.website ? [{ title: "Website", url: x.website }] : [] });
      } else if (c.platform === "youtube") {
        const y = await readYouTube(url);
        if (!y) return;
        const main = p.youtube && sameUrl(p.youtube.url) === sameUrl(url);
        const facts = p.youtube && (main || (y.name && p.youtube.channel === y.name)) ? p.youtube : null;
        keep({ key: `youtube:${y.label.replace(/^@/, "").toLowerCase()}`, platform: "youtube", label: y.label, url: y.url, name: y.name, bio: y.bio, followers: facts?.subscribers ?? null, links: y.links,
          note: facts?.latest ? `Their latest video, "${facts.latest.title}", has this description: ${facts.latest.description}` : null });
      } else if (c.platform === "facebook") {
        const f = await readFacebook(url);
        keep({ key: `facebook:${c.slug.toLowerCase()}`, platform: "facebook", label: f?.name.split("|")[0].trim() || c.slug, url, name: f?.name, bio: f?.bio, followers: f?.followers, links: f?.links ?? [], note: f ? null : "Could not be read today, so what is on it is unknown." });
      } else if (c.platform === "linkedin") {
        const l = await readLinkedIn(url, c.kind);
        // Rhys Pryce's site names his manager, Lyle Lindqvist, and his page told her to change her own profile (Adam, 6 Nov 2026: "remove this")
        const hisNames = norm(person.full_name ?? "").split(" ").filter((x) => x.length > 1);
        if (c.kind === "profile" && l?.name && hisNames.length && !hisNames.some((x) => norm(l.name).includes(x))) { log(`steps: linkedin ${c.slug} is ${l.name}, someone else: left out`); return; }
        keep({ key: `linkedin:${c.slug.toLowerCase()}`, platform: "linkedin", label: l?.name || c.slug, url, name: l?.name, bio: `${c.kind === "company" ? "(a company page) " : "(a personal profile) "}${l?.bio ?? ""}`, followers: l?.followers, links: l?.links ?? [], note: l ? null : "Could not be read today, so what is on it is unknown." });
      } else if (c.platform === "tiktok") {
        keep({ key: `tiktok:${c.slug.replace(/^@/, "").toLowerCase()}`, platform: "tiktok", label: c.slug, url, note: "Not read today, so what is on it is unknown." });
      }
    } catch (e) { log(`steps: ${c.platform} ${c.slug}: ${e instanceof Error ? e.message : e}`); }
  };
  // a few at a time: the Apify calls take half a minute each and the Mac has 8 GB
  const queue = [...cands.values()];
  await Promise.all(Array.from({ length: 4 }, async () => { for (let c = queue.shift(); c; c = queue.shift()) await read(c); }));
  const one = dedupeAccounts(found);
  log(`steps: accounts ${one.map((a) => `${a.key} (${a.followers ?? "?"})`).join(", ") || "none"}`);
  return one;
}

/**
 * Their accounts, read once a day: the Apify reads cost money and the search takes minutes, and the Loom notes (before he records) and the steps (after) want the same list.
 * `force` reads them again: "Redo the steps" means what is on the accounts today.
 */
export async function accountsFor(person: PersonDetail, p: Presence, log: (l: string) => void, opts: { force?: boolean } = {}): Promise<FoundAccount[]> {
  const dir = path.join(DATA_DIR, person.id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "accounts.json");
  if (!opts.force && fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < ACCOUNTS_FRESH_MS) {
    try {
      const cached = JSON.parse(fs.readFileSync(file, "utf8")) as { found?: FoundAccount[] };
      if (cached.found?.length) { const one = dedupeAccounts(cached.found); log(`steps: accounts (cached) ${one.map((a) => a.key).join(", ")}`); return one; }
    } catch { /* read them again */ }
  }
  const found = await gatherAccounts(person, p, log);
  if (found.length) fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), found }, null, 2));
  return found;
}

const NEXT_STEP = /subscri|newsletter|nyhetsbrev|månadsbrev|letter|\binvest|apply|ansök|book|boka|kontakt|contact|guide|free|gratis|start|join|club|klubb|course|kurs|program|call|samtal/i;

/** The pages a next step could be. They get read, so the words to paste say what is really there. */
async function nextStepPages(person: PersonDetail, found: FoundAccount[], p: Presence, log: (l: string) => void, force?: boolean): Promise<{ urls: string[]; pages: PageFacts[] }> {
  const file = path.join(DATA_DIR, person.id, "step_pages.json");
  if (!force && fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < ACCOUNTS_FRESH_MS) {
    try { const c = JSON.parse(fs.readFileSync(file, "utf8")) as { urls: string[]; pages: PageFacts[] }; if (c.urls?.length) { log("steps: pages (cached)"); return c; } } catch { /* read them again */ }
  }
  const fromAccounts = found.flatMap((a) => a.links ?? []);
  const fromSite = (p.site?.ctas ?? []).filter((c) => /^https?:/.test(c.href)).map((c) => ({ title: c.text, url: c.href }));
  const fromHub = p.hub?.links ?? [];
  const all = [...fromAccounts, ...fromHub, ...fromSite];
  const siteHost = (() => { try { return new URL(p.site?.final ?? "").hostname; } catch { return ""; } })();
  const seen = new Set<string>();
  const onlyOnce = all.filter((l) => { const k = sameUrl(l.url); if (seen.has(k) || parseSocial(l.url)) return false; seen.add(k); return true; });
  const wanted = onlyOnce.filter((l) => NEXT_STEP.test(`${l.title} ${l.url}`) && !/#/.test(l.url) && (!siteHost || l.url.includes(siteHost.replace(/^www\./, "")) || fromAccounts.includes(l))).slice(0, 5);
  const browser = await openBrowser();
  const pages: PageFacts[] = [];
  try { for (const l of wanted) { const r = await renderPage(browser, l.url); if (r) pages.push(r); } }
  catch (e) { log(`steps: reading pages: ${e instanceof Error ? e.message : e}`); }
  finally { try { await browser?.close(); } catch { /* gone */ } }
  const out = { urls: [...onlyOnce.map((l) => l.url), ...found.map((a) => a.url), ...(p.site?.final ? [p.site.final] : [])], pages };
  try { fs.writeFileSync(file, JSON.stringify(out)); } catch { /* only a cache */ }
  return out;
}

// ── the writer ────────────────────────────────────────────────────────────────────────────────
const MENUS = {
  sv: `Instagram: Profil → Redigera profil → Länkar. Bion heter Presentation i samma meny.
YouTube: studio.youtube.com → Anpassning → Profil. Länkar och Beskrivning (kanalens Om-text) finns i samma flik.
X: Profil → Redigera profil → Webbplats, och Bio i samma ruta.
LinkedIn, personlig profil: pennan högst upp på profilen → Kontaktuppgifter → Webbplats.
LinkedIn, företagssida: Redigera sida → fältet Webbplats.
Facebook, profil eller sida: Om → Kontaktuppgifter → fältet Webbplats.`,
  en: `Instagram: Profile → Edit profile → Links. The bio is in the same menu.
YouTube: studio.youtube.com → Customization → Profile. Links and Description (the channel's About text) are on the same tab.
X: Profile → Edit profile → Website, and Bio in the same box.
LinkedIn, personal profile: the pencil at the top of the profile → Contact info → Website.
LinkedIn, company page: Edit page → the Website field.
Facebook, profile or page: About → Contact info → the Website field.`,
};

/** What the steps follow: what he said in the Loom, or before it exists, his notes for it. */
type LoomSource = { kind: "transcript" | "notes"; text: string };
/** The bio already on the page in its own box (the 9 Nov Loom: "Ny bio ligger under videon"). With it, the steps never touch the bio or the name field. */
type ReadyBio = NonNullable<ValuePlan["profile_copy"]>;

/** The ready bio, when this person's page has the box for it: a Loom from 9 Nov on, and the bio written. */
export function readyBioOf(plan: ValuePlan): ReadyBio | null {
  return isV2Page(plan.loom_version) && plan.profile_copy?.bio?.trim() ? plan.profile_copy : null;
}

function buildPrompt(person: PersonDetail, loom: LoomSource, found: FoundAccount[], p: Presence, pages: PageFacts[], urls: string[], lang: "sv" | "en", retry: string[], ready: ReadyBio | null = null): string {
  const language = lang === "sv" ? "Swedish" : "English";
  const accounts = found.map((a) => [
    `- key "${a.key}": ${a.label}${a.name && a.name !== a.label ? ` (${a.name})` : ""}, ${a.followers ?? "unknown"} followers`,
    a.bio ? `  bio: ${a.bio.replace(/\n/g, " / ")}` : null,
    a.links ? (a.links.length ? `  links on it now (${a.links.length}): ${a.links.map((l) => `"${l.title}" ${l.url}`).join(" · ")}` : "  links on it now: none") : null,
    a.note ? `  ${a.note}` : null,
  ].filter(Boolean).join("\n")).join("\n");
  return `Adam Bjöörn ${loom.kind === "transcript" ? "recorded" : "is about to record"} a Loom for ${person.full_name}${person.company ? ` (${person.company})` : ""} about their social media. Under the Loom, on the same page, they get the steps to do on their own accounts straight away. You write those steps, in ${language}.

${loom.kind === "transcript" ? `WHAT ADAM SAID IN THE LOOM (an automatic transcript, it mishears names and platforms: "exo-linkedin" is "X och LinkedIn", and spell names as they are on the accounts below)` : "ADAM'S NOTES FOR THE LOOM (he follows these when he records)"}
${loom.text.slice(0, 9000) || "(no notes yet: he goes through traffic, trust and the one simple next step)"}

THEIR ACCOUNTS, read today. These are the only accounts that exist for this page.
${accounts}

THEIR WEBSITE ${p.site?.final ?? "(none read)"}: ${p.site?.title ?? ""}

THEIR PAGES, as they read today (what they offer, for the words only)
${pages.map((x) => `--- "${x.title}"\n${x.text.slice(0, 1200)}`).join("\n") || "(none)"}

WHERE THINGS ARE IN EACH APP
${MENUS[lang]}

WRITE
accounts: the accounts on the list get their steps. That is at most two boxes, their Instagram and their YouTube (only when they have neither is it the one other account listed). Leave one out only if nothing on it needs changing. 1 to 3 steps each, and only these things, because more steps means they read none of them:
${ready ? `   - Instagram: nothing about the bio or the name field. Their new bio and name field are already on the page, in a box of their own right above these steps (below, under THE NEW BIO). Their Instagram gets only the link step below, and no box at all when there is nothing to remove.` : "   - Instagram: one bio line, only if the bio does not say who it is for and what they get."}
   - YouTube: the channel's About text (Description, on the Profile tab): its first lines say who it is for and what they get.
   - The one other account, when it is the only one: one bio line.
   - Links, on any of these: only removing, and only what Adam says in the Loom. If he says to remove links so that only one is left, the step names the links to remove by what they are called now, and the one he says stays. If he says to keep one but not which, the step says to remove all but the one they most want people to go to, and does not pick it. If he says nothing about an account's links, or it has one link or none, there is no link step for it.
   Nothing about posts, videos, video descriptions, highlights or any other account. Each step:
   - do: where to go in the app and what to do, so someone who never opens these menus can do it in a minute. No reason needed: Adam gave the reason in the Loom.
   - paste: the exact words for a bio line or the first lines of the About text. Leave it out when there is nothing to paste. Every line that goes in the same bio or About is ONE step with ONE paste. Whole words, ready to paste: never a line that stops on a colon.
   Go through the Loom point by point and cover what he asks for wherever it can be done today. If he says to send people from the short platforms to the long format (YouTube, a podcast) to build trust, give the line for their bio or About that says so and names that channel by its handle.

RULES
- Only what can be done now on what they already have. Nothing to film, design, build, buy or sign up for. No next video, no pinned posts, ${ready ? "no bio and no name field on Instagram (the page already has the new one, never a second, different one)" : "no new bio to rewrite from scratch (one added line is fine"}; on YouTube the first lines of the About text are fine${ready ? "" : ")"}, no highlights, no posting plan. That work comes later, with Adam.
${ready ? `- Nothing you write may contradict the new bio: the same buyer, the same words for what they help with.` : ""}
- Same advice as the Loom, in the same spirit, for the accounts he talks about. Never contradict him. Nothing he would have to explain.
- Never add, swap or paste a link, never a link title, never a web address in the words to paste (Adam, 7 Nov 2026: the link picked for them was often wrong, one went to a single talk in one city that most of their buyers can't go to). Which link stays is theirs to choose.
- The words to paste never send people to the link or say what is behind it ("i länken", "link below", "boka här"): they say who it is for and what they get.
- Words to paste go on their own profile under their name, so every title, role, number and fact in them must be in the material above, as it stands there. Never promote or guess a title.
- Never write what it costs in words they paste: no price in a link title, bio line or description. If they offer a free trial or something free, say that instead. A result they got for someone is not a price. Words about what they help with name the range of problems on their pages, never only the one from the Loom or the clip (Adam, 6 Nov 2026).
- Never say something is on an account unless it is in the list above. If it says "could not be read", say what to set, not what is there now.
- For a company whose product is a regulated investment: no promise of returns, no prediction of prices, and leave out any words that could read as advice. Keep to what the page offers.
- Plain words a 12-year-old reads without effort. Short sentences, the instruction form ("Ta bort…", "Remove…"). ${lang === "sv" ? "\"du\", never \"ni\"." : ""} No dashes as punctuation, no exclamation marks, no hype, no marketing words (funnel, CTA, traffic, conversion, lead magnet). Do not mention Adam, the Loom, a call or an agency.

GOOD (another person, for the form only, never the specifics)
${ready ? `{ "key": "instagram:nordkraft", "steps": [
  { "do": "Öppna Instagram och gå till Profil, Redigera profil, Länkar. Ta bort Butiken och Podden, så att bara Träningsplanen är kvar." } ] }
{ "key": "youtube:nordkraft", "steps": [
  { "do": "Gå till studio.youtube.com, Anpassning, Profil. Byt de två första raderna i Beskrivning mot de här:", "paste": "Träningsplaner för dig som springer ditt första lopp\\nNya filmer om löpteknik varje vecka" } ] }` : `{ "key": "instagram:nordkraft", "steps": [
  { "do": "Öppna Instagram och gå till Profil, Redigera profil, Länkar. Ta bort Butiken och Podden, så att bara Träningsplanen är kvar." },
  { "do": "Gå tillbaka till Redigera profil och tryck på Presentation. Lägg till den här raden sist:", "paste": "Träningsplaner för dig som springer ditt första lopp" } ] }`}

BAD
"Ha en tydlig länk i bion." (which account, which link?) · "Lägg in den här länken: https://…" (never a link from us) · "Boka ett samtal i länken nedan." (we don't know where their link goes) · "Fäst tre inlägg." · "Din nästa video: …" · "Optimera din profil."
${retry.length ? `\nYOUR LAST ANSWER HAD THESE PROBLEMS, fix them:\n${retry.map((r) => `- ${r}`).join("\n")}\n` : ""}
${ready ? `THE NEW BIO, already on the page in its own box for their Instagram${person.instagram_handle ? ` @${person.instagram_handle.replace(/^@/, "")}` : ""} (never repeat it, never contradict it)\n${[ready.name ? `Name field: ${ready.name}` : null, `Bio: ${(ready.bio ?? "").replace(/\n/g, " / ")}`].filter(Boolean).join("\n")}\n` : ""}
${person.value_plan.extra_context ? `ADAM'S NOTES ON THEM (true, use them; they override the above if they say so)\n${person.value_plan.extra_context.slice(0, 3000)}\n` : ""}
Return a JSON object: { "accounts": [{ "key": string, "steps": [{ "do": string, "paste": string }] }] }`;
}

export async function writeSteps(person: PersonDetail, loom: LoomSource, found: FoundAccount[], p: Presence, pages: PageFacts[], urls: string[], lang: "sv" | "en", loomId: string): Promise<PageSteps> {
  const rules = await playbookPrompt("steps");
  const ready = readyBioOf(person.value_plan);
  let retry: string[] = [];
  let best: PageSteps | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const out = await runClaude({ prompt: `${buildPrompt(person, loom, found, p, pages, urls, lang, retry, ready)}${rules}${JSON_CONTRACT}`, noMcp: true, model: "opus", timeoutMs: 300_000 });
    const d = extractJson(out) as { accounts?: StepAnswer[] } | null;
    const { accounts, problems } = cleanSteps(d?.accounts ?? [], found, urls, { readyBio: !!ready });
    // no "the one link" any more (7 Nov 2026): links are only removed, as he says in the Loom
    if (accounts.length && (!best || !problems.length)) best = { at: new Date().toISOString(), loom_id: loomId, link: null, link_why: null, accounts };
    if (accounts.length && !problems.length) break;
    retry = problems.length ? problems : ["there were no steps"];
  }
  if (!best) throw new Error(`no steps came back: ${retry.join("; ").slice(0, 300)}`);
  return best;
}

// ── the job ───────────────────────────────────────────────────────────────────────────────────
/**
 * Before the Loom (a press or a yes): the steps from his notes, so the page is whole and only the Loom is missing (Adam, 5 Nov 2026: "as soon as someone presses the button … everything we can do is
 * done until you get the Loom from me"). After it: the same again from what he actually said, with the accounts and pages already read, so it takes minutes.
 * True when it is done. False: Loom is still writing the transcript, the order stays and a later run tries again.
 */
export async function writePageSteps(contactId: string, opts: { orderCreatedAt?: string; force?: boolean; log?: (l: string) => void } = {}): Promise<boolean> {
  requireWorker("page steps");
  const person = await getPerson(contactId);
  if (!person) throw new Error("person no longer exists");
  const dir = path.join(DATA_DIR, contactId);
  fs.mkdirSync(dir, { recursive: true });
  const log = opts.log ?? ((l: string) => fs.appendFileSync(path.join(dir, "log.txt"), `${new Date().toISOString().slice(11, 19)} ${l}\n`));
  const loomId = person.value_plan.loom_id;
  try {
    let loom: LoomSource = { kind: "notes", text: (person.value_plan.loom_outline ?? []).join("\n") };
    if (loomId) {
      let t = await loomTranscript(loomId);
      const giveUp = Date.now() + TRANSCRIPT_WAIT_MS;
      while (t.status === "waiting" && Date.now() < giveUp) {
        await new Promise((r) => setTimeout(r, 15_000));
        t = await loomTranscript(loomId);
      }
      if (t.status === "waiting") {
        if (opts.orderCreatedAt && Date.now() - new Date(opts.orderCreatedAt).getTime() > TRANSCRIPT_PATIENCE_MS) throw new Error("Loom still has no transcript after 40 minutes");
        log("steps: Loom is still writing the transcript");
        return false;
      }
      if (t.status === "none") throw new Error(`no transcript from Loom: ${t.why}`);
      loom = { kind: "transcript", text: t.text };
    }
    const info = loomId ? await loomInfo(loomId) : null;
    const lang: "sv" | "en" = langOf({ market: person.market, language: person.language, lang_locked: person.value_plan?.lang_locked });
    const p = await presenceFor(person, dir, log);
    const found = await accountsFor(person, p, log, { force: opts.force });
    if (!found.length) throw new Error("no accounts of theirs could be read");
    const { urls, pages } = await nextStepPages(person, found, p, log, opts.force);
    const steps = await writeSteps(person, loom, pickAccounts(found), p, pages, urls, lang, loomId ?? "");
    await updateValuePlan(contactId, { page_steps: steps, steps_status: "ready", steps_error: null, ...(loom.kind === "transcript" ? { loom_transcript: loom.text } : {}), ...(info ? { loom_seconds: info.seconds, loom_title: info.title } : {}) });
    await publishValuePageFor(contactId);
    log(`steps${loomId ? "" : " (from the notes, before the Loom)"}: ${steps.accounts.map((a) => `${a.platform} ${a.label} (${a.steps.length})`).join(", ")}`);
    // the Loom is in: the open question for "Nästa steg" from what he really said, and the ready bio if the yes left none. After the steps, so Send never waits on it.
    if (loom.kind === "transcript") { try { await ensureLoomExtras(contactId, log); } catch (e) { log(`next step box not written: ${e instanceof Error ? e.message : e}`); } }
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    log(`steps failed: ${msg}`);
    await updateValuePlan(contactId, { steps_status: "failed", steps_error: msg.slice(0, 300) });
    throw e;
  }
}
