// The channel finder: every way to reach a Dream 100 person, filled in when the card goes to
// Create value (29 Oct 2026). Adam: "once I've put them in the pipeline, then you fill out all the
// information with the platforms … don't just scrape all of their profiles just to scrape."
//
// So it only ever looks for CHANNELS, and only for people Adam dragged in:
//   free first — what the leak audit already scraped (bio links, link hubs, the site, YouTube) is
//                handed over as the starting point, so nothing is fetched twice;
//   then one `claude -p` research pass (WebSearch + WebFetch, the subscription, no Apify credits)
//                for the personal email, LinkedIn, Facebook, WhatsApp and any community they run.
// It FILLS GAPS and never overwrites what Adam typed. A guessed email pattern is reported on the
// plan, never written to the row: a guess that bounces costs more than a missing address.

import { runClaude, extractJson, JSON_CONTRACT } from "@/lib/claude";
import { playbookPrompt } from "@/lib/playbook";
import { getPerson, updatePerson, updateValuePlan, type PersonDetail } from "@/lib/people";
import { cleanEmails, cleanLinks, normalizeFacebook, numberFor, type OtherLink } from "@/lib/contact-fields";
import { parseSocial } from "@/lib/page-steps";
import type { Presence } from "./audit-jobs";
import { hostOf, rootDomain } from "@/lib/email-find";
import { huntEmails } from "./email-hunt";
import { verifyDomain } from "../../scripts/dream100/smtp";
import { candidateEmails } from "../../scripts/dream100/names";

/** The footer of a site built on these links to the tool's page, not the person's (3 Nov 2026, Hugh's card had facebook.com/kajabi). */
const PLATFORM_PAGE = /facebook\.com\/(kajabi|teachable|thinkific|clickfunnels|shopify|wix|squarespace|wordpress|hubspot|mailchimp|stripe|calendly|systemeio|kartra|podia|gohighlevel|skool|samcart|webflow|elementor)\b/i;

export interface ChannelFindings {
  personal_emails?: { email: string; source?: string }[];
  generic_emails?: { email: string; source?: string }[];
  guessed_emails?: { email: string; why?: string }[];
  /** an address on the card (or found) that is NOT confirmed as theirs: an event, employer or other person's domain (29 Nov 2026, Reid Björk) */
  doubted_emails?: { email: string; why?: string }[];
  linkedin_url?: string | null;
  facebook_url?: string | null;
  youtube_url?: string | null;
  instagram_handle?: string | null;
  tiktok_handle?: string | null;
  x_handle?: string | null;
  phone?: string | null;
  /** found by searching a platform for their name, not linked from anything of theirs: Adam confirms */
  unsure?: { channel: string; value: string; why?: string }[];
  whatsapp?: string | null;
  other_links?: OtherLink[];
  sells?: string | null;
  notes?: string | null;
}

const GENERIC = /^(info|kontakt|contact|hello|hej|support|admin|office|kundtjanst|kundservice|order|store|shop|team|mail|post|bokning|booking|press|faktura|ekonomi|noreply|no-reply)@/i;

function known(p: PersonDetail): string {
  const lines = [
    `Name: ${p.full_name}`, p.company && `Company: ${p.company}`, p.website && `Website: ${p.website}`,
    p.instagram_handle && `Instagram: @${p.instagram_handle}`, p.youtube_url && `YouTube: ${p.youtube_url}`,
    p.linkedin_url && `LinkedIn (known): ${p.linkedin_url}`, p.facebook_url && `Facebook (known): ${p.facebook_url}`,
    p.email && `Email (known): ${p.email}`, p.emails?.length && `More emails (known): ${p.emails.join(", ")}`,
    p.phone && `Phone (known): ${p.phone}`, p.x_handle && `X (known): @${p.x_handle}`, p.whatsapp && `WhatsApp (known): ${p.whatsapp}`,
  ];
  return lines.filter(Boolean).join("\n");
}

function scraped(pr: Presence | null): string {
  if (!pr) return "";
  const out: string[] = [];
  if (pr.instagram) out.push(`Instagram bio: ${JSON.stringify(pr.instagram).slice(0, 600)}`);
  if (pr.hub?.links.length) out.push(`Link-in-bio page ${pr.hub.url}: ${pr.hub.links.map((l) => `${l.title} ${l.url}`).join(" · ").slice(0, 900)}`);
  if (pr.site) out.push(`Site: ${JSON.stringify(pr.site).slice(0, 900)}`);
  return out.length ? `\nALREADY SCRAPED (start here, do not fetch these again):\n${out.join("\n")}` : "";
}

/**
 * Free first (30 Oct 2026, Adam: "I can just go to his Instagram, see that he has a Linktree, and there are all the
 * links … for Rhys, you can see on his website, in the bottom, links to all of his social media"): every link the
 * scrape already saw in their bio, link hub and site footer, sorted into channels without asking anyone.
 */
export function linksFromPresence(pr: Presence | null): ChannelFindings {
  if (!pr) return {};
  const urls = [
    ...(pr.instagram?.links ?? []).map((l) => l.url), ...(pr.hub?.links ?? []).map((l) => l.url), ...(pr.hub?.socials ?? []),
    ...(pr.site?.socials ?? []), ...(pr.site?.ctas ?? []).map((c) => c.href), ...(pr.cta?.socials ?? []),
  ].filter(Boolean);
  const f: ChannelFindings = { personal_emails: [], generic_emails: [], other_links: [] };
  const seen = new Set<string>();
  for (const raw of urls) {
    const u = raw.trim();
    if (seen.has(u)) continue;
    seen.add(u);
    const mail = u.match(/^mailto:([^?]+)/i)?.[1];
    if (mail) { (GENERIC.test(mail) ? f.generic_emails! : f.personal_emails!).push({ email: decodeURIComponent(mail).toLowerCase(), source: "their site / link hub" }); continue; }
    if (!f.youtube_url && /youtube\.com\/(@|channel\/|c\/|user\/)/i.test(u)) f.youtube_url = u;
    else if (!f.linkedin_url && /linkedin\.com\/in\//i.test(u)) f.linkedin_url = u;
    else if (/facebook\.com\/groups\//i.test(u)) f.other_links!.push({ label: "Facebook group", url: u });
    else if (!f.facebook_url && !PLATFORM_PAGE.test(u) && /facebook\.com\/[\w.-]+/i.test(u) && parseSocial(u)) f.facebook_url = u; // never Facebook's own pages (settings, adpreferences: 20 Nov 2026)
    else if (!f.tiktok_handle && /tiktok\.com\/@([\w.]+)/i.test(u)) f.tiktok_handle = u.match(/tiktok\.com\/@([\w.]+)/i)![1];
    else if (!f.x_handle && /\/\/(www\.)?(x|twitter)\.com\/(?!intent|share|home|i\/)(\w{2,15})\/?($|\?)/i.test(u)) f.x_handle = u.match(/(x|twitter)\.com\/(\w{2,15})/i)![2];
    else if (!f.whatsapp && /wa\.me\/\d|api\.whatsapp\.com\/send\?phone=\d/i.test(u)) f.whatsapp = u.match(/(\d{8,})/)?.[1] ?? null;
    else if (!f.instagram_handle && /instagram\.com\/(?!p\/|reel\/|explore\/|stories\/)([\w.]+)/i.test(u)) f.instagram_handle = u.match(/instagram\.com\/([\w.]+)/i)![1];
    else if (/skool\.com|discord\.(gg|com)|t\.me\//i.test(u)) f.other_links!.push({ label: /skool/i.test(u) ? "Skool" : /discord/i.test(u) ? "Discord" : "Telegram", url: u });
  }
  return f;
}

/** One research pass. Returns what it found; writes nothing. */
export async function findChannels(person: PersonDetail, presence: Presence | null = null): Promise<ChannelFindings> {
  const prompt = `You find the contact channels for one person Adam Bjöörn (personal-brand agency) will send a free video clip to. Use WebSearch and WebFetch. Only look for channels: do not read their posts, followers or content.

${known(person)}${scraped(presence)}

Find:
1. personal_emails: addresses that reach THE PERSON (their name at their domain, a podcast RSS owner email, the YouTube "about" email, the site's kontakt/om/press page, Linktree/Oscar pages). Give the URL where you saw each. Team or company inboxes (info@, kontakt@, support@, store@) go in generic_emails. A pattern nobody published (e.g. firstname@theirdomain) goes in guessed_emails with why; never present a guess as found.
2. linkedin_url: their own profile (/in/...), checked: same name and company or role.
3. facebook_url: their own profile, or the page they post as, checked.
4. whatsapp: only a number or wa.me link they publish for business.
4a. ${person.x_handle ? "" : "x_handle: their own X (Twitter) account, checked: same person (their site, link hub or bio links to it, or the name and photo match)."}
4b. ${person.youtube_url ? "" : "youtube_url: their own YouTube channel (youtube.com/@handle), checked: same person. "}${person.instagram_handle ? "" : "instagram_handle: their own Instagram handle, checked."}
4b. phone: a phone number they publish for business (site footer, contact page, Google listing), or null.
4c. Instagram, LinkedIn, Facebook and X when nothing of theirs links to it: search each platform, it usually takes one search (Adam, 31 Oct 2026: "it's not hard to find these … his account is right away"). Try their name, then their name with their company or BRAND name (a LinkedIn headline or a Facebook page carries the brand, e.g. "Fit2gether online coaching"), then the brand alone: WebSearch site:linkedin.com/in, site:facebook.com, site:instagram.com, site:x.com. Their YouTube about page and their site's footer often link X and Facebook. A match you are sure of (their name AND their company, niche or face match their site) goes in its field; one you are NOT sure of goes in "unsure" with why, never in the field.
5. other_links: places to message them: a Skool/Circle/Discord community they run, a Facebook group, Telegram, their link-in-bio page, their podcast.
5a. doubted_emails: every address already on the card, or one you came across, that you could NOT confirm reaches THIS person (it sits on an event's, employer's or someone else's domain, or no page of theirs publishes it), with why. It is taken off the card and never mailed (29 Nov 2026: Reid Björk's card held person-26c72@example.com, an event domain; the note said "check it before using", and it was mailed anyway). Never list it under personal or generic too.
6. sells: one line on what they sell through their personal brand (course, coaching, program, community; price if visible), or "nothing through the brand".
${[person.email, ...(person.emails ?? [])].some((e) => !!e && !GENERIC.test(e)) ? "Be quick: a handful of searches, their site's contact page, the YouTube about page." : `THE EMAIL IS THE MOST IMPORTANT THING ON THIS CARD, and nothing on their own pages had it. Adam finds these by hand, so keep going until you have tried all of it, around 15 searches: "${person.full_name} email", "${person.full_name}" "@" with their domain, "${person.company ?? person.full_name} contact email", their name plus speaker, booking, press, media kit or guest; the show notes of podcasts they host or were on; press releases and interviews that end with how to reach them; their Substack, Medium, About.me, Crunchbase or a business registry; other sites and companies of theirs. Say in notes where you looked. Never invent an address: an address you did not see goes under guessed_emails.`}

Return JSON: {"personal_emails":[{"email":"","source":""}],"generic_emails":[{"email":"","source":""}],"guessed_emails":[{"email":"","why":""}],"doubted_emails":[{"email":"","why":""}],"linkedin_url":null,"facebook_url":null,"youtube_url":null,"instagram_handle":null,"x_handle":null,"whatsapp":null,"phone":null,"unsure":[{"channel":"instagram|linkedin|facebook|x","value":"","why":""}],"other_links":[{"label":"","url":""}],"sells":"","notes":""}${await playbookPrompt("contact")}${JSON_CONTRACT}`;
  const out = await runClaude({ prompt, allowedTools: ["WebSearch", "WebFetch"], model: "sonnet", timeoutMs: 12 * 60_000, noMcp: true });
  const j = extractJson(out) as ChannelFindings | null;
  if (!j) throw new Error("channel finder returned no JSON");
  return j;
}

/**
 * Fill the gaps on the row from what was found. Returns the names of the fields it wrote.
 * A personal address takes the main email slot from a generic one (which moves to the list), so the
 * one-click email goes to the person and the team inbox rides along (Adam: "send to both").
 */
export async function applyFindings(contactId: string, f: ChannelFindings): Promise<{ added: string[]; guessed: string[] }> {
  const p = await getPerson(contactId);
  if (!p) throw new Error("person no longer exists");
  const patch: Record<string, unknown> = {};
  const added: string[] = [];
  const valid = (e: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);

  // an address the finder doubts never goes out, not even one already on the card: it leaves the card and waits as a guess
  const doubted = new Set(cleanEmails((f.doubted_emails ?? []).map((x) => x.email)));
  const personal = cleanEmails((f.personal_emails ?? []).map((x) => x.email)).filter((e) => valid(e) && !GENERIC.test(e) && !doubted.has(e));
  // a team inbox only at THEIR domain (30 Oct: person-f47df@example.com, a distributor's order desk, landed on Robin Sjögren)
  const base = rootDomain;
  const ownDomains = new Set([p.website, ...(p.links ?? []).map((l) => l.url)].map(hostOf).filter(Boolean).map(base));
  for (const e of [p.email, ...(p.emails ?? []), ...personal]) if (e && !/@(gmail|hotmail|outlook|icloud|yahoo|live|me)\./i.test(e)) ownDomains.add(base(e.split("@")[1].toLowerCase()));
  const generic = cleanEmails([...(f.generic_emails ?? []).map((x) => x.email), ...(f.personal_emails ?? []).map((x) => x.email).filter((e) => GENERIC.test(e))])
    .filter((e) => (!ownDomains.size || ownDomains.has(base(e.split("@")[1] ?? ""))) && !doubted.has(e));
  let main = p.email?.toLowerCase() ?? null;
  const list = new Set((p.emails ?? []).map((e) => e.toLowerCase()).filter((e) => !doubted.has(e)));
  const dropped = [main, ...(p.emails ?? []).map((e) => e.toLowerCase())].filter((e): e is string => !!e && doubted.has(e));
  if (main && doubted.has(main)) { main = null; patch.email = null; }
  if (personal.length && (!main || GENERIC.test(main))) {
    if (main) list.add(main);
    main = personal[0];
    patch.email = main;
    added.push(`email ${main}`);
  }
  for (const e of [...personal, ...generic]) {
    if (e === main || list.has(e)) continue;
    list.add(e);
    added.push(`email ${e}`);
  }
  if (!main && list.size) { main = [...list][0]; list.delete(main); patch.email = main; }
  const emails = [...list].filter((e) => e !== main);
  if (emails.length !== (p.emails ?? []).length || patch.email !== undefined || dropped.length) patch.emails = emails;

  if (!p.linkedin_url && f.linkedin_url && /linkedin\.com\/in\//i.test(f.linkedin_url)) { patch.linkedin_url = f.linkedin_url.split("?")[0]; added.push("LinkedIn"); }
  if (!p.facebook_url && f.facebook_url && !PLATFORM_PAGE.test(f.facebook_url) && /facebook\.com|fb\.com/i.test(f.facebook_url) && parseSocial(normalizeFacebook(f.facebook_url))) { patch.facebook_url = normalizeFacebook(f.facebook_url); added.push("Facebook"); }
  if (!p.youtube_url && f.youtube_url && /youtube\.com\/(@|channel\/|c\/|user\/)/i.test(f.youtube_url)) { patch.youtube_url = f.youtube_url.split("?")[0]; added.push("YouTube"); }
  const ig = (f.instagram_handle ?? "").trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/[/?#].*$/, "");
  if (!p.instagram_handle && /^[\w.]{2,30}$/.test(ig)) { patch.instagram_handle = ig.toLowerCase(); added.push("Instagram"); }
  if (!p.tiktok_handle && f.tiktok_handle) { patch.tiktok_handle = f.tiktok_handle.replace(/^@/, ""); added.push("TikTok"); }
  const xh = (f.x_handle ?? "").trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, "").replace(/[/?#].*$/, "");
  if (!p.x_handle && /^\w{2,15}$/.test(xh)) { patch.x_handle = xh; added.push("X"); }
  if (!p.phone && f.phone && f.phone.replace(/[^\d]/g, "").length >= 8) { patch.phone = numberFor(f.phone, p); added.push("phone"); }
  if (!p.whatsapp && f.whatsapp) {
    const wa = f.whatsapp.replace(/^https?:\/\/(api\.)?wa\.me\//i, "").replace(/[^\d+]/g, "");
    if (wa.length >= 8) { patch.whatsapp = numberFor(wa, p); added.push("WhatsApp"); }
  }
  // a phone number is a field, not a link (the finder hands back tel: URLs)
  const tel = (f.other_links ?? []).find((l) => /^(https?:\/\/)?tel:/i.test(l.url));
  if (tel && !p.phone) { patch.phone = numberFor(tel.url.replace(/^(https?:\/\/)?tel:/i, ""), p); added.push("phone"); }
  f = { ...f, other_links: (f.other_links ?? []).filter((l) => !/^(https?:\/\/)?tel:/i.test(l.url)) };
  const have = new Set((p.links ?? []).map((l) => l.url.replace(/\/+$/, "").toLowerCase()));
  const own = [p.website, p.youtube_url, p.linkedin_url, p.facebook_url, patch.facebook_url as string | undefined, patch.linkedin_url as string | undefined, patch.youtube_url as string | undefined]
    .filter(Boolean).map((u) => String(u).replace(/\/+$/, "").toLowerCase());
  const fresh = cleanLinks(f.other_links ?? []).filter((l) => {
    const k = l.url.replace(/\/+$/, "").toLowerCase();
    return !have.has(k) && !own.includes(k) && !/instagram\.com|youtube\.com|youtu\.be/i.test(k);
  });
  if (fresh.length) { patch.links = [...(p.links ?? []), ...fresh]; added.push(...fresh.map((l) => l.label)); }

  if (Object.keys(patch).length) await updatePerson(contactId, patch);
  const guessed = cleanEmails([...(f.guessed_emails ?? []).map((x) => x.email), ...dropped]).filter((e) => e !== main && !list.has(e));
  // merge: a links-only pass must not wipe what the research pass learned ("Sells:" on the review card)
  const prev = p.value_plan.channels;
  // never "is this them?" for a channel already on the card (31 Oct 2026: Sam's own LinkedIn came back as unsure)
  const filled: Record<string, unknown> = { instagram: p.instagram_handle ?? patch.instagram_handle, linkedin: p.linkedin_url ?? patch.linkedin_url, facebook: p.facebook_url ?? patch.facebook_url, x: p.x_handle ?? patch.x_handle };
  const unsure = (f.unsure ?? []).filter((u) => u?.channel && u?.value && !filled[u.channel]).slice(0, 8);
  await updateValuePlan(contactId, { channels: {
    at: new Date().toISOString(), added: [...new Set([...(prev?.added ?? []), ...added])], sells: f.sells ?? prev?.sells ?? null,
    guessed: [...new Set([...(prev?.guessed ?? []), ...guessed])], note: f.notes ?? prev?.note ?? null,
    unsure: unsure.length ? unsure : prev?.unsure, smtp: prev?.smtp ?? null,
  } });
  return { added, guessed };
}

/** The step in prepareValue: skipped when it ran in the last two weeks, unless forced. */
export async function enrichChannels(contactId: string, opts: { force?: boolean; presence?: Presence | null; log?: (l: string) => void } = {}): Promise<string[]> {
  const p = await getPerson(contactId);
  if (!p) throw new Error("person no longer exists");
  const last = p.value_plan.channels?.at;
  if (!opts.force && last && Date.now() - new Date(last).getTime() < 14 * 86_400_000) { opts.log?.("channels (done before)"); return []; }
  // what their bio, link hub and site already link to: free, and exact
  const free = await applyFindings(contactId, linksFromPresence(opts.presence ?? null));
  if (free.added.length) opts.log?.(`channels from their links: ${free.added.join(", ")}`);
  const noPersonal = (q: PersonDetail | null) => ![q?.email, ...(q?.emails ?? [])].some((e) => !!e && !GENERIC.test(e));
  // the email hunt: what Adam would do by hand, before any research call
  let tried: string[] = [];
  let hunted: string[] = [];
  if (noPersonal(await getPerson(contactId))) {
    try {
      const h = await huntEmails((await getPerson(contactId)) ?? p, opts.presence ?? null, opts.log);
      tried = h.tried;
      const r0 = await applyFindings(contactId, { personal_emails: h.found.filter((x) => !GENERIC.test(x.email)), generic_emails: h.found.filter((x) => GENERIC.test(x.email)) });
      hunted = r0.added;
    } catch (e) { opts.log?.(`email hunt skipped: ${e instanceof Error ? e.message : e}`); }
  }
  opts.log?.("channels: researching email, LinkedIn, Facebook, WhatsApp, communities");
  const f = await findChannels((await getPerson(contactId)) ?? p, opts.presence ?? null);
  const r = await applyFindings(contactId, f);
  const added = [...free.added, ...hunted, ...r.added];
  // still no personal address: guess it from their domain and ask their mail server, free (what Snov.io does)
  try { const s = await smtpGuess(contactId, opts.log); if (s) added.push(s); } catch (e) { opts.log?.(`email check skipped: ${e instanceof Error ? e.message : e}`); }
  opts.log?.(`channels: ${r.added.length ? r.added.join(", ") : "nothing new"}${r.guessed.length ? ` (guessed, not saved: ${r.guessed.join(", ")})` : ""}`);
  const after = await getPerson(contactId);
  if (after?.value_plan.channels) await updateValuePlan(contactId, { channels: { ...after.value_plan.channels, tried: [...tried, "web search"] } });
  return added;
}

/**
 * No personal email yet: the usual patterns at their own domain (firstname@, firstname.lastname@…), asked of their mail
 * server without sending anything (scripts/dream100/smtp.ts). A "valid" answer is saved as their email; a server that
 * accepts everything (catch-all) or will not answer (Microsoft refuses home IPs) only makes the best guess a suggestion
 * on Adam's contact list, never a saved address.
 */
export async function smtpGuess(contactId: string, log?: (l: string) => void): Promise<string | null> {
  const p = await getPerson(contactId);
  if (!p) return null;
  const personal = [p.email, ...(p.emails ?? [])].filter((e): e is string => !!e && !GENERIC.test(e));
  if (personal.length) return null;
  let domain = "";
  // the root domain: apply.themembersclub.com has no mailboxes, site-0fca.example does (2 Nov 2026)
  domain = hostOf(p.website) ? rootDomain(hostOf(p.website)) : "";
  if (!domain || /(linktr\.ee|instagram|facebook|youtube|skool|wix|squarespace|webflow|shopify|kajabi|stan\.store|beacons)\./.test(domain)) {
    const generic = [p.email, ...(p.emails ?? [])].find((e) => !!e);
    domain = generic ? rootDomain(generic.split("@")[1]) : "";
  }
  if (!domain || /gmail|hotmail|outlook|icloud|yahoo|live\./.test(domain)) return null;
  const parts = (p.full_name ?? "").replace(/\(.*?\)/g, " ").trim().split(/\s+/);
  if (parts.length < 1 || !parts[0]) return null;
  const cands = candidateEmails(p.first_name || parts[0], p.last_name || parts.slice(1).join(" "), domain, 8);
  if (!cands.length) return null;
  log?.(`email check: ${cands.length} patterns at ${domain}`);
  const chk = await verifyDomain(domain, cands);
  const valid = cands.find((e) => chk.results[e]?.verdict === "valid");
  const prev = p.value_plan.channels;
  if (valid) {
    await updatePerson(contactId, p.email ? { emails: [...(p.emails ?? []), valid], email: valid } : { email: valid });
    await updateValuePlan(contactId, { channels: { ...(prev ?? { at: new Date().toISOString(), added: [] }), smtp: `${valid} confirmed by ${domain}'s mail server` } });
    log?.(`email check: ${valid} confirmed by their mail server`);
    return `email ${valid} (confirmed)`;
  }
  const why = chk.catchAll ? "their mail server accepts every address, so a guess cannot be confirmed" : chk.error ? `their mail server would not answer (${chk.provider})` : "no pattern was accepted";
  await updateValuePlan(contactId, { channels: { ...(prev ?? { at: new Date().toISOString(), added: [] }), guessed: [...new Set([...(prev?.guessed ?? []), ...cands.slice(0, 2)])], smtp: why } });
  log?.(`email check: ${why}`);
  return null;
}
