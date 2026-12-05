// Extra research links on a prospect — the ones that aren't their LinkedIn or their homepage.
//
// One `website` column was never enough. A real prep for a discovery call reads a company site AND
// a personal site AND the podcast they went on AND the press piece someone sent. Each link here is
// fetched once, its visible text cached on the account row, and every cached link is folded into
// the brief that writes the call plan (lib/call-prep.ts).
//
// Fetching is best-effort by design: a link that 403s or times out is still worth keeping in the
// list (Adam can open it himself before the call), it just carries an `error` instead of text.

import { db } from "./db";
import { fetchSite } from "./email-callprep";
import { normalizeUrl, readLinks, type ResearchLink } from "./research-links-shared";

// Re-exported so server callers have one import for the whole feature.
export { normalizeUrl, parseLinkLines, readLinks, type ResearchLink } from "./research-links-shared";

/** Per-link cap. Ten links at 6k each is 60k of a 100k brief — the LinkedIn scrape and any prior
 *  call transcript still need room, so this stays well under what one page could dump. */
const MAX_TEXT = 6000;

/** Fetch one link into a cached ResearchLink. Never throws. */
export async function fetchLink(url: string, label: string | null): Promise<ResearchLink> {
  const { text } = await fetchSite(url);
  const trimmed = text.slice(0, MAX_TEXT);
  return {
    url,
    label: label?.trim() || null,
    text: trimmed,
    chars: trimmed.length,
    fetched_at: new Date().toISOString(),
    // fetchSite swallows every failure into an empty string, so "no text" is the only signal there
    // is. Say so plainly rather than pretending the link was read.
    error: trimmed ? null : "Nothing readable came back (blocked, JS-only, or empty page).",
  };
}

/** Fetch a batch of pasted links, sequentially — a prospect's own sites are usually one host and
 *  hammering it in parallel is how you get rate-limited on the one page you needed. */
export async function fetchLinks(raw: { url: string; label?: string | null }[]): Promise<ResearchLink[]> {
  const out: ResearchLink[] = [];
  for (const r of raw) {
    const url = normalizeUrl(r.url);
    if (!url) continue;
    if (out.some((l) => l.url === url)) continue;
    out.push(await fetchLink(url, r.label ?? null));
  }
  return out;
}

export async function getLinks(accountId: string): Promise<ResearchLink[]> {
  const { data } = await db.from("accounts").select("research_links").eq("id", accountId).single();
  return readLinks((data as { research_links?: unknown } | null)?.research_links);
}

export async function saveLinks(accountId: string, links: ResearchLink[]): Promise<void> {
  const { error } = await db.from("accounts").update({ research_links: links }).eq("id", accountId);
  if (error) throw new Error(error.message);
}

/**
 * The links as they reach the model writing the call prep.
 *
 * Labelled, so a page Adam tagged "her podcast" is read as her own words rather than as marketing
 * copy. Links that failed to fetch are omitted — an empty section is honest, a section full of
 * error strings is noise the model will try to interpret.
 */
export function researchLinksBrief(value: unknown): string {
  const withText = readLinks(value).filter((l) => l.text);
  if (!withText.length) return "";
  const blocks = withText.map(
    (l) => `### ${l.label ?? l.url}\n(${l.url})\n${l.text}`
  );
  return `## Other research links Adam added\n${blocks.join("\n\n")}`;
}
