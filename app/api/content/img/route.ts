import { isAuthed } from "@/lib/auth";

export const runtime = "nodejs";

// Instagram/TikTok/YouTube CDN thumbnails are hotlink-protected — a browser <img> gets a
// 403. Fetching them server-side (no referrer enforcement) and streaming the bytes back
// makes them load same-origin. Allow-list the CDN hosts to avoid an open SSRF proxy.
const ALLOWED = [
  "cdninstagram.com", "fbcdn.net", "instagram.com",
  "tiktokcdn.com", "tiktokcdn-us.com", "ibyteimg.com", "ibytedtos.com", "muscdn.com",
  "ytimg.com", "ggpht.com",
];

function hostAllowed(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return ALLOWED.some(d => host === d || host.endsWith(`.${d}`));
  } catch { return false; }
}

export async function GET(req: Request) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  const url = new URL(req.url).searchParams.get("url");
  if (!url) return new Response("missing url", { status: 400 });

  try { new URL(url); } catch { return new Response("bad url", { status: 400 }); }
  if (!hostAllowed(url)) return new Response("host not allowed", { status: 403 });

  try {
    // Follow redirects MANUALLY, re-validating every hop against the allow-list — an
    // allowed CDN URL that 302s to an arbitrary host would otherwise turn this into
    // an open SSRF proxy (fetch's default validates only the initial URL).
    const headers = {
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
      "Referer": "https://www.instagram.com/",
      "Accept": "image/avif,image/webp,image/*,*/*;q=0.8",
    };
    let current = url;
    let upstream: Response | null = null;
    for (let hop = 0; hop < 4; hop++) {
      const res = await fetch(current, { headers, redirect: "manual" });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) return new Response("upstream error", { status: 502 });
        const next = new URL(loc, current).toString();
        if (!hostAllowed(next)) return new Response("redirect host not allowed", { status: 400 });
        current = next;
        continue;
      }
      upstream = res;
      break;
    }
    if (!upstream) return new Response("too many redirects", { status: 400 });
    if (!upstream.ok || !upstream.body) return new Response("upstream error", { status: 502 });
    return new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type": upstream.headers.get("content-type") ?? "image/jpeg",
        // Cache so re-renders don't re-hit the CDN; thumbnails are immutable per scrape.
        "Cache-Control": "public, max-age=86400, immutable",
      },
    });
  } catch {
    return new Response("fetch failed", { status: 502 });
  }
}
