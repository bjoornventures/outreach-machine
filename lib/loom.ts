// What Loom hands out without a login (4 Nov 2026). Adam: "create something so you can get the transcript from the Loom as well, just without me having to do anything".
// oEmbed gives the title and the length, the same GraphQL call Loom's own share page makes gives the transcript. Hosted-safe: plain fetch, no secrets.

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";

/**
 * His Looms play at 1.2x by default: a 4:52 recording shows as "5 min ⚡ 4 min 2 sec" on the player (Mattias's, 4 Nov 2026).
 * The page promises what they actually sit through ("it's not five minutes, but it's four minutes with 1.2x").
 */
export const LOOM_SPEED = 1.2;

/** Whole minutes at the speed it plays at, never below one. */
export const watchMinutes = (seconds: number): number => Math.max(1, Math.round(seconds / LOOM_SPEED / 60));

const WORDS = {
  sv: ["En", "Två", "Tre", "Fyra", "Fem", "Sex", "Sju", "Åtta", "Nio", "Tio"],
  en: ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"],
};
/** "Fyra minuter", "One minute", "12 minutes". */
export function minutesPhrase(seconds: number, lang: "sv" | "en"): string {
  const m = watchMinutes(seconds);
  const n = WORDS[lang][m - 1] ?? String(m);
  return lang === "sv" ? `${n} ${m === 1 ? "minut" : "minuter"}` : `${n} ${m === 1 ? "minute" : "minutes"}`;
}

export async function loomInfo(id: string): Promise<{ title: string; seconds: number } | null> {
  try {
    const r = await fetch(`https://www.loom.com/v1/oembed?url=${encodeURIComponent(`https://www.loom.com/share/${id}`)}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return null;
    const d = (await r.json()) as { title?: string; duration?: number };
    return typeof d.duration === "number" && d.duration > 0 ? { title: String(d.title ?? ""), seconds: d.duration } : null;
  } catch { return null; }
}

/**
 * A still of the Loom for the link preview: their own account on his screen, him small in the corner (Adam, 6 Nov 2026, on Rhys's: "the picture should be like the Loom").
 * oEmbed hands out an animated .gif; the same address as .jpg is the still, and apps show a still more reliably. Cached a day, so a page view never waits on Loom.
 */
export async function loomThumbnail(id: string): Promise<string | null> {
  try {
    const r = await fetch(`https://www.loom.com/v1/oembed?url=${encodeURIComponent(`https://www.loom.com/share/${id}`)}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(5_000), next: { revalidate: 86_400 } });
    if (!r.ok) return null;
    const url = ((await r.json()) as { thumbnail_url?: string }).thumbnail_url;
    return url ? url.replace(/\.gif$/, ".jpg") : null;
  } catch { return null; }
}

const QUERY = "query FetchVideoTranscript($videoId: ID!, $password: String) { fetchVideoTranscript(videoId: $videoId, password: $password) { ... on VideoTranscriptDetails { captions_source_url transcription_status language __typename } ... on GenericError { message __typename } __typename } }";

/** `waiting` = Loom is still writing it, usually a minute or two after the recording stops. `none` = there will not be one. */
export type LoomTranscript = { status: "ready"; text: string; language: string | null } | { status: "waiting" } | { status: "none"; why: string };

export async function loomTranscript(id: string): Promise<LoomTranscript> {
  const r = await fetch("https://www.loom.com/graphql", {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": UA, "x-loom-request-source": "loom_web", "apollographql-client-name": "web" },
    body: JSON.stringify({ operationName: "FetchVideoTranscript", variables: { videoId: id, password: null }, query: QUERY }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) return { status: "none", why: `Loom answered ${r.status}` };
  const d = (await r.json()) as { data?: { fetchVideoTranscript?: { captions_source_url?: string | null; transcription_status?: string | null; language?: string | null; message?: string } | null } };
  const t = d.data?.fetchVideoTranscript;
  if (!t) return { status: "waiting" };
  if (t.message) return { status: "none", why: t.message };
  if (t.transcription_status !== "success" || !t.captions_source_url) return /fail|error/i.test(t.transcription_status ?? "") ? { status: "none", why: `transcript ${t.transcription_status}` } : { status: "waiting" };
  const vtt = await fetch(t.captions_source_url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20_000) });
  if (!vtt.ok) return { status: "none", why: `the captions file answered ${vtt.status}` };
  const text = vttToText(await vtt.text());
  return text ? { status: "ready", text, language: t.language ?? null } : { status: "none", why: "the transcript is empty" };
}

/** Captions into readable lines: "[0:13] Som du säkert redan vet …", one line about every 30 seconds so the writer can see the order he said things in. */
export function vttToText(vtt: string): string {
  const lines: string[] = [];
  let start: number | null = null, buf: string[] = [];
  const flush = () => { if (buf.length && start != null) lines.push(`[${Math.floor(start / 60)}:${String(Math.floor(start % 60)).padStart(2, "0")}] ${buf.join(" ")}`); buf = []; start = null; };
  for (const cue of vtt.replace(/\r/g, "").split(/\n{2,}/)) {
    const m = cue.match(/(\d+):(\d\d):(\d\d)\.\d+\s*-->/) ?? cue.match(/(?:^|\n)()(\d\d):(\d\d)\.\d+\s*-->/);
    if (!m) continue;
    const at = Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    const words = cue.split("\n").filter((l) => l.trim() && !l.includes("-->") && !/^\d+$/.test(l.trim())).join(" ").replace(/<[^>]+>/g, "").trim();
    if (!words) continue;
    if (start == null) start = at;
    buf.push(words);
    if (at - start >= 30) flush();
  }
  flush();
  return lines.join("\n");
}
