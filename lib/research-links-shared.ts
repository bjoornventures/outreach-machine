// Client-safe half of the research-links feature: URL normalisation and parsing the paste box.
//
// Kept apart from lib/research-links.ts on purpose — that file imports ./db (the service-role
// Supabase client) and pulling it into a "use client" component would drag a server secret path
// into the browser bundle. Anything the Add-prospect modal needs lives here.

export interface ResearchLink {
  url: string;
  /** What it is, in Adam's words — "her podcast", "company site", "the DI piece". */
  label: string | null;
  /** Cached visible text. Empty when the fetch failed. */
  text: string;
  chars: number;
  fetched_at: string | null;
  error: string | null;
}

/** Accepts what a person actually pastes: bare domains, no scheme, stray whitespace. */
export function normalizeUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const full = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  try {
    const u = new URL(full);
    if (!u.hostname.includes(".")) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** Parse the free-text box in the Add-prospect modal: one link per line, optional `label | url`. */
export function parseLinkLines(input: string): { url: string; label: string | null }[] {
  return input
    .split(/[\n,]/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const bar = line.lastIndexOf("|");
      if (bar > 0) return { url: line.slice(bar + 1).trim(), label: line.slice(0, bar).trim() || null };
      return { url: line, label: null };
    })
    .filter((l) => normalizeUrl(l.url) !== null);
}

export function readLinks(value: unknown): ResearchLink[] {
  if (!Array.isArray(value)) return [];
  return (value as ResearchLink[]).filter((l) => l && typeof l.url === "string");
}
