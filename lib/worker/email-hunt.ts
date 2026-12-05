// The email hunt (2 Nov 2026). Adam: "we should be able to find their email anyway. We just need to be better at it because I can
// probably do it manually. Which means that you should be able to do it for me if it's on their website, LinkedIn, YouTube,
// whatever it is. Otherwise flag it to me." The old pass spent about a minute on one web search and guessed at the wrong domain;
// 8 of the first 10 English people came back with no address.
//
// What he would do by hand, free, before any research call: every page of their sites that can hold an address (contact, about,
// privacy policy, terms, footer), the descriptions on their YouTube channel and latest videos, the owner email in the RSS feed of a
// podcast they host. What is left to him: LinkedIn's contact info (a machine never reads his LinkedIn) and YouTube's "View email
// address" (it sits behind a captcha).

import { emailsIn, hostOf, keepEmail, pagesToRead, rootDomain } from "@/lib/email-find";
import type { PersonDetail } from "@/lib/people";
import { openBrowser, renderPage, ytdlp, type Presence } from "./audit-jobs";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";
const PLATFORM = /(^|\.)(instagram|facebook|fb|youtube|youtu|linkedin|tiktok|twitter|x|threads|linktr|beacons|stan|skool|whop|calendly|cal|kajabi|podia|teachable|thinkific|spotify|apple|patreon|substack|hoo|lovable|typeform|google|trustpilot|rephonic|pocketcasts|lenus)\.[a-z.]+$/i;

export interface Hunted { email: string; source: string }

async function read(url: string, timeoutMs = 12_000): Promise<string> {
  try {
    const res = await fetch(url, { headers: { "user-agent": UA }, redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? (await res.text()).slice(0, 500_000) : "";
  } catch { return ""; }
}

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export async function huntEmails(p: PersonDetail, pr: Presence | null, log?: (l: string) => void): Promise<{ found: Hunted[]; tried: string[] }> {
  const found = new Map<string, string>();
  const tried: string[] = [];
  const hubLinks = [...(pr?.hub?.links ?? []).map((l) => l.url), ...(pr?.instagram?.links ?? []).map((l) => l.url)];
  const candidates = [p.website, ...(p.links ?? []).map((l) => l.url), pr?.site?.final, ...hubLinks, p.email ? `https://${p.email.split("@")[1]}` : null];
  const roots = [...new Set(candidates.map(hostOf).filter((h) => h && !PLATFORM.test(h)).map(rootDomain))];
  const primaryHost = hostOf(p.website) || hostOf(pr?.site?.final);
  const primary = new Set(primaryHost && !PLATFORM.test(primaryHost) ? [rootDomain(primaryHost)] : []);
  const nameParts = norm((p.full_name ?? "").replace(/\(.*?\)/g, " ").trim()).split(/\s+/).filter(Boolean);
  const own = { primary, linked: new Set(roots), names: nameParts };
  const take = (text: string, source: string) => { for (const e of emailsIn(text)) if (!found.has(e) && keepEmail(e, own)) found.set(e, source); };

  // what the scrape already read
  take([pr?.instagram?.bio, pr?.site?.text, pr?.cta?.text, pr?.youtube?.latest?.description, ...(pr?.site?.socials ?? []), ...(pr?.cta?.socials ?? []), ...(pr?.hub?.socials ?? [])].filter(Boolean).join("\n"), "their bio or site");

  // their sites, page by page
  let pages = 0;
  for (const root of roots.slice(0, 3)) {
    const base = hostOf(p.website) && rootDomain(hostOf(p.website)) === root ? (/^https?:/i.test(p.website!) ? p.website! : `https://${p.website}`) : `https://${root}`;
    const home = await read(base);
    if (home) { pages++; take(home, base); }
    for (const url of pagesToRead(home, base)) {
      const html = await read(url, 8_000);
      if (html) { pages++; take(html, url); }
    }
  }
  if (pages) tried.push(`their site (${pages} pages)`);

  // a site that draws itself with JavaScript shows nothing to a plain read: open the main pages in a real browser
  if (!found.size && roots.length) {
    const browser = await openBrowser();
    if (browser) {
      try {
        const base = /^https?:/i.test(p.website ?? "") ? p.website! : `https://${roots[0]}`;
        for (const url of [base, ...pagesToRead("", base, 3)]) {
          const f = await renderPage(browser, url);
          if (f) take([f.text, ...(f.socials ?? []), ...f.ctas.map((c) => c.href)].join("\n"), url);
        }
        tried.push("their site in a real browser");
      } catch (e) { log?.(`email hunt: browser pass skipped (${e instanceof Error ? e.message : e})`); }
      finally { await (browser as unknown as { close(): Promise<void> }).close().catch(() => {}); }
    }
  }

  // the descriptions on their YouTube: the channel's own and the latest videos
  if (p.youtube_url) {
    try {
      const url = `${p.youtube_url.replace(/\/(videos|featured|about)?\/?$/, "")}/videos`;
      const out = await ytdlp(["--playlist-end", "5", "--skip-download", "--ignore-errors", "--print", "%(channel)s\n%(description)s", url], 120_000);
      take(out, "their YouTube descriptions");
      const meta = JSON.parse(await ytdlp(["--flat-playlist", "--playlist-items", "1", "-J", url], 60_000)) as { description?: string };
      take(meta.description ?? "", "their YouTube channel description");
      tried.push("YouTube descriptions");
    } catch { tried.push("YouTube descriptions (could not read)"); }
  }

  // a podcast they host: the owner's address is in its RSS feed (the best source on Clientb's list, 8 Oct 2026)
  try {
    const name = nameParts.join(" ");
    const company = norm(p.company ?? "");
    const compact = company.replace(/[^a-z0-9]/g, "");
    const proof = [...roots, (p.instagram_handle ?? "").toLowerCase(), company.length > 4 ? company : ""].filter((x) => x.length > 3);
    if (nameParts.length >= 2) {
      const res = await fetch(`https://itunes.apple.com/search?media=podcast&limit=8&term=${encodeURIComponent(p.full_name ?? "")}`, { signal: AbortSignal.timeout(12_000) });
      const j = res.ok ? ((await res.json()) as { results?: { artistName?: string; collectionName?: string; feedUrl?: string }[] }) : { results: [] };
      const theirs = (j.results ?? []).filter((r) => r.feedUrl && (norm(`${r.artistName} ${r.collectionName}`).includes(name) || (company.length > 4 && norm(`${r.artistName}`).includes(company))));
      for (const r of theirs.slice(0, 3)) {
        const xml = await read(r.feedUrl!, 12_000);
        const owner = xml.match(/<itunes:email>\s*([^<\s]+)\s*<\/itunes:email>/i)?.[1]?.toLowerCase();
        // the same name is not the same person (a Isak Ljung who marries people): the feed has to mention their site, handle or company
        const lower = norm(xml.slice(0, 200_000));
        // an address at their company's own name counts as proof (person-251f1@example.com for Company E410); a podcast host's forwarding address never does
        const ownerRoot = owner ? rootDomain(owner.split("@")[1] ?? "") : "";
        const provesItself = compact.length > 4 && ownerRoot.replace(/[^a-z0-9]/g, "").includes(compact);
        if (owner && !found.has(owner) && (provesItself || proof.some((x) => lower.includes(x))) && !/@(?:[\w-]+\.)*(anchor|libsyn|buzzsprout|transistor|spotify|podbean|acast|captivate|simplecast|megaphone|redcircle)\./i.test(owner)) found.set(owner, `the RSS feed of ${r.collectionName}`);
      }
      tried.push(theirs.length ? "their podcast's feed" : "podcast directories");
    }
  } catch { /* the directory did not answer */ }

  log?.(`email hunt: ${found.size ? [...found.keys()].join(", ") : "nothing"} (${tried.join(", ") || "nothing to read"})`);
  return { found: [...found].map(([email, source]) => ({ email, source })), tried };
}
