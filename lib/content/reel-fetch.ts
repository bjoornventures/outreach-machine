// Resolve a single social video URL to a directly-downloadable CDN video + caption via Apify.
//
// WHY: Instagram (and often TikTok) login-wall raw yt-dlp, so the transcription pipeline used to
// get an empty transcript and the model would silently INVENT a script unrelated to the reference
// reel. Apify returns a non-login-walled CDN .mp4 URL that Whisper CAN read, plus the post caption
// as a fallback, so scripts/captions are actually grounded in the real video.

const APIFY_BASE = "https://api.apify.com/v2";

async function runApifyActor(actorId: string, input: Record<string, unknown>, timeoutSecs = 180): Promise<unknown[] | null> {
  const token = process.env.APIFY_API_TOKEN;
  if (!token) return null;
  try {
    const res = await fetch(
      `${APIFY_BASE}/acts/${actorId}/run-sync-get-dataset-items?token=${token}&timeout=${timeoutSecs}&memory=512`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
    );
    if (!res.ok) return null;
    return await res.json() as unknown[];
  } catch {
    return null;
  }
}

export interface ReelMedia {
  videoUrl: string | null;  // direct CDN .mp4 — transcribable, not behind the login wall
  caption: string | null;   // the post caption — next-best real content if the video can't be read
}

/** True for real IG/TikTok PAGE urls whose reels yt-dlp can't fetch directly (need the Apify hop).
 *  Already-resolved CDN media URLs (*.cdninstagram.com, fbcdn, direct .mp4) are transcribable as-is
 *  and must NOT be sent back through the scraper — note they contain the substring "instagram.com". */
export function needsApifyResolve(url: string): boolean {
  if (/cdninstagram\.com|fbcdn\.net|tiktokcdn|akamaized|\.mp4(\?|$)/i.test(url)) return false;
  return /:\/\/(www\.)?instagram\.com\//i.test(url) || /:\/\/(www\.|vm\.|vt\.)?tiktok\.com\//i.test(url);
}

/** Resolve a single IG/TikTok post URL to a CDN video URL + caption. null if not IG/TikTok or on failure. */
export async function fetchReelMedia(url: string): Promise<ReelMedia | null> {
  const u = url.trim();

  if (/instagram\.com/i.test(u)) {
    const items = await runApifyActor("apify~instagram-scraper", {
      directUrls: [u], resultsType: "posts", resultsLimit: 1, addParentData: false,
    });
    const p = (items?.[0] ?? null) as { videoUrl?: string; video?: { url?: string }; caption?: string } | null;
    if (!p) return null;
    return { videoUrl: p.videoUrl ?? p.video?.url ?? null, caption: p.caption ?? null };
  }

  if (/tiktok\.com/i.test(u)) {
    const items = await runApifyActor("clockworks~tiktok-scraper", {
      postURLs: [u], resultsPerPage: 1, shouldDownloadVideos: false, shouldDownloadCovers: false,
    });
    const p = (items?.[0] ?? null) as { mediaUrls?: string[]; videoMeta?: { downloadAddr?: string }; text?: string } | null;
    if (!p) return null;
    return { videoUrl: p.mediaUrls?.[0] ?? p.videoMeta?.downloadAddr ?? null, caption: p.text ?? null };
  }

  return null;
}
