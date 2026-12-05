import type { Platform, GraduationStrategy } from "@/lib/content/supabase";

// Single abstraction over Zernio's REST API. If we ever migrate to Postiz,
// only this file needs to change.

const ZERNIO_API_BASE = "https://api.zernio.com/v1";

export interface PublishRequest {
  postId: string;
  mp4Url: string;
  socialSetId: string;        // Zernio PROFILE id (we resolve per-platform accountIds from it)
  platforms: Platform[];
  captionsByPlatform: Partial<Record<Platform, { body: string; hashtags: string[] }>>;
  scheduledAt?: Date;
  youtubeTitle?: string;
  youtubeTags?: string;       // comma-separated, separate field from description
  youtubeThumbnailUrl?: string;
  timezone?: string;          // IANA tz for scheduling display (default Europe/Stockholm)
  youtubeVisibility?: "public" | "unlisted" | "private";
  trial?: boolean;            // Instagram trial reel — shown only to non-followers first
  graduationStrategy?: GraduationStrategy; // MANUAL (default, stays trial-only) | SS_PERFORMANCE
}

interface ZernioAccount {
  _id: string;
  platform: string;
  enabled: boolean;
  profileId?: { _id: string } | string;
}

/**
 * Resolve the per-platform connected-account IDs for a Zernio profile.
 * Zernio's POST /posts wants platforms:[{ platform, accountId }] where accountId is the
 * connected social account's _id — NOT the profile id. We look them up from /v1/accounts.
 */
export async function resolveAccountIds(
  profileId: string,
  platforms: Platform[]
): Promise<Partial<Record<Platform, string>>> {
  const res = await fetch(`${ZERNIO_API_BASE}/accounts`, {
    headers: { Authorization: `Bearer ${key()}` },
  });
  if (!res.ok) throw new Error(`Zernio /accounts failed (${res.status}): ${await res.text().catch(() => "")}`);
  const data = (await res.json()) as { accounts: ZernioAccount[] };
  const want = new Set(platforms.map(String));
  const out: Partial<Record<Platform, string>> = {};
  for (const a of data.accounts ?? []) {
    const pid = typeof a.profileId === "string" ? a.profileId : a.profileId?._id;
    if (pid === profileId && a.enabled && want.has(a.platform)) {
      out[a.platform as Platform] = a._id;
    }
  }
  return out;
}

export interface PublishResponse {
  zernioPostIds: Partial<Record<Platform, string>>;
  scheduled: boolean;
}

function key(): string {
  const k = process.env.ZERNIO_API_KEY;
  if (!k) throw new Error("ZERNIO_API_KEY not set");
  return k;
}

// Ask Zernio for a presigned upload URL. The browser (or server) then PUTs the file
// bytes directly to `uploadUrl` (up to 5 GB), and the post references `publicUrl`.
// No Drive, no routing the file through our server.
export async function zernioPresign(filename: string, contentType: string): Promise<{ uploadUrl: string; publicUrl: string }> {
  const res = await fetch(`${ZERNIO_API_BASE}/media/presign`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ filename, contentType }),
  });
  if (!res.ok) throw new Error(`Zernio presign failed (${res.status}): ${await res.text().catch(() => "")}`);
  const d = await res.json() as { uploadUrl: string; publicUrl: string };
  return { uploadUrl: d.uploadUrl, publicUrl: d.publicUrl };
}

// Server-side upload of a local file path → Zernio (for paths the browser can't read,
// e.g. exported clips from the Editing tab). Streams the file to the presigned URL.
export async function uploadPathToZernio(filePath: string, onProgress?: (pct: number) => void): Promise<string> {
  const fs = await import("fs");
  const path = await import("path");
  const https = await import("https");
  const ext = path.extname(filePath).toLowerCase();
  const ct = ext === ".mov" ? "video/quicktime" : ext === ".png" ? "image/png"
    : (ext === ".jpg" || ext === ".jpeg") ? "image/jpeg" : ext === ".webp" ? "image/webp"
    : ext === ".webm" ? "video/webm" : "video/mp4";
  const size = fs.statSync(filePath).size;

  // One streamed PUT attempt against a fresh presigned URL. Returns the publicUrl on success.
  const attempt = async (): Promise<string> => {
    const { uploadUrl, publicUrl } = await zernioPresign(path.basename(filePath), ct);
    const u = new URL(uploadUrl);
    // Explicit Content-Length — R2/S3 presigned PUTs reject chunked transfer encoding (HTTP 411).
    await new Promise<void>((resolve, reject) => {
      const req = https.request(
        { method: "PUT", hostname: u.hostname, path: u.pathname + u.search, port: 443, headers: { "Content-Type": ct, "Content-Length": size } },
        res => {
          const sc = res.statusCode ?? 0;
          if (sc >= 200 && sc < 300) { res.resume(); resolve(); }
          else { let b = ""; res.on("data", d => (b += d)); res.on("end", () => reject(new Error(`Zernio upload failed (${sc}): ${b.slice(0, 200)}`))); }
        },
      );
      req.on("error", reject);
      const rs = fs.createReadStream(filePath);
      let sent = 0;
      if (onProgress) rs.on("data", (chunk: string | Buffer) => { sent += chunk.length; onProgress(Math.min(99, Math.round((sent / size) * 100))); });
      rs.on("error", reject).pipe(req);
    });
    return publicUrl;
  };

  // Retry transient network/TLS failures (e.g. "bad record mac", ECONNRESET) — a dropped
  // packet mid-transfer shouldn't kill a multi-GB upload. HTTP 4xx errors are not retried.
  let lastErr: unknown;
  for (let i = 1; i <= 3; i++) {
    try {
      const publicUrl = await attempt();
      onProgress?.(100);
      return publicUrl;
    } catch (e) {
      lastErr = e;
      const msg = String(e);
      const retryable = !/failed \(4\d\d\)/.test(msg); // network/TLS/5xx → retry; 4xx → don't
      if (!retryable || i === 3) break;
      onProgress?.(0); // restart the bar for the retry
      await new Promise(r => setTimeout(r, 2000 * i));
    }
  }
  throw new Error(`Zernio upload failed after retries: ${String(lastErr)}`);
}

/**
 * Maps our internal platform names to Zernio's expected platform keys.
 * (Zernio uses the same names — kept as a function so future renames stay
 * in one place.)
 */
function toZernioPlatform(p: Platform): string {
  return p;
}

/**
 * Builds a per-platform caption string. For X we cap at 280 chars; the
 * caller has already adapted via the platform adapter, this is just safety.
 */
function captionForPlatform(
  platform: Platform,
  caption: { body: string; hashtags: string[] }
): string {
  const tags = caption.hashtags.length
    ? "\n\n" + caption.hashtags.map((h) => (h.startsWith("#") ? h : `#${h}`)).join(" ")
    : "";
  const full = caption.body + tags;
  if (platform === "x" && full.length > 280) return full.slice(0, 277) + "…";
  return full;
}

/**
 * Publish a video to one or more platforms via Zernio.
 * Returns Zernio's per-platform post IDs.
 */
/**
 * Make a YouTube-safe tag list. YouTube rejects the whole upload (400 invalidTags) if ANY tag
 * breaks its rules:
 *   - each tag must be ≤ 30 characters  (a single 39-char tag was failing every upload)
 *   - total across all tags ≤ 500 chars (multi-word tags are quoted → count +2)
 *   - no angle brackets
 * So: strip <>, drop empties, DROP any tag > 30 chars, and accumulate until the 480 budget
 * (safe margin under 500) is reached.
 */
export function sanitizeYoutubeTags(raw: string): string[] {
  const cleaned: string[] = [];
  let total = 0;
  for (const t0 of raw.split(",")) {
    const t = t0.trim().replace(/[<>]/g, "").replace(/\s+/g, " ");
    if (!t || t.length > 30) continue; // YouTube enforces ≤30 chars per tag
    const cost = t.length + (/\s/.test(t) ? 2 : 0);
    if (total + cost > 480) break;
    cleaned.push(t);
    total += cost;
  }
  return cleaned;
}

export async function publishPost(req: PublishRequest): Promise<PublishResponse> {
  // 1. Resolve the connected-account IDs for each requested platform.
  const accountIds = await resolveAccountIds(req.socialSetId, req.platforms);
  const missing = req.platforms.filter((p) => !accountIds[p]);
  if (missing.length) {
    throw new Error(`No connected Zernio account for: ${missing.join(", ")} (profile ${req.socialSetId}). Connect the channel in Zernio first.`);
  }

  // 2. Build the platform targets with per-platform overrides.
  const targets = req.platforms.map((p) => {
    const cap = captionForPlatform(p, req.captionsByPlatform[p] ?? { body: "", hashtags: [] });
    const target: Record<string, unknown> = {
      platform: toZernioPlatform(p),
      accountId: accountIds[p],
    };
    if (cap) target.customContent = cap;
    if (p === "instagram" && req.trial) {
      // Trial reel: Instagram shows it only to NON-followers first. graduationStrategy MANUAL
      // keeps it trial-only (never auto-pushed to followers — so 10 near-dupes don't spam the feed).
      target.platformSpecificData = {
        contentType: "reels",
        trialParams: { graduationStrategy: req.graduationStrategy ?? "MANUAL" },
      };
    }
    if (p === "youtube") {
      target.platformSpecificData = {
        ...(req.youtubeTitle ? { title: req.youtubeTitle.slice(0, 100) } : {}),
        visibility: req.youtubeVisibility ?? "public",
        madeForKids: false,
        categoryId: "22", // People & Blogs
      };
    }
    return target;
  });

  // 3. The video (with optional custom thumbnail for regular YouTube videos).
  const media: Record<string, unknown> = { type: "video", url: req.mp4Url };
  if (req.youtubeThumbnailUrl) media.thumbnail = req.youtubeThumbnailUrl;

  const body: Record<string, unknown> = {
    title: req.youtubeTitle ? req.youtubeTitle.slice(0, 100) : undefined,
    content: req.captionsByPlatform.youtube?.body ?? "",
    mediaItems: [media],
    platforms: targets,
    timezone: req.timezone ?? "Europe/Stockholm",
  };
  if (req.youtubeTags) {
    const cleaned = sanitizeYoutubeTags(req.youtubeTags);
    if (cleaned.length) body.tags = cleaned;
  }
  if (req.scheduledAt) body.scheduledFor = req.scheduledAt.toISOString();
  else body.publishNow = true;

  const res = await fetch(`${ZERNIO_API_BASE}/posts`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Zernio publish failed (${res.status}): ${text}`);
  }

  // Response is the created post: { post: { _id, status, platforms:[{platform, platformPostId, platformPostUrl}] } }
  const data = (await res.json()) as {
    post?: { _id?: string; status?: string; platforms?: Array<{ platform: string; platformPostId?: string; platformPostUrl?: string }> };
  };
  const post = data.post ?? {};
  const zernioPostIds: Partial<Record<Platform, string>> = {};
  // Key off Zernio's post _id per platform so getPostStatus can re-poll the whole post.
  for (const p of req.platforms) zernioPostIds[p] = post._id;

  return {
    zernioPostIds,
    scheduled: Boolean(req.scheduledAt) || post.status === "scheduled",
  };
}

export interface ZernioPostStatus {
  status: string | null;      // e.g. "published" | "scheduled" | "failed"
  permalink: string | null;   // public URL once live
  error: string | null;       // failure reason when the post errored
}

/**
 * Best-effort delete of a Zernio post. Used before re-publishing a reschedule so
 * we don't leave a duplicate scheduled post behind. Never throws — if Zernio has
 * no DELETE endpoint (or the post already fired), we just carry on.
 */
export async function deleteZernioPost(postId: string): Promise<boolean> {
  try {
    const res = await fetch(`${ZERNIO_API_BASE}/posts/${encodeURIComponent(postId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${key()}` },
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Poll Zernio for a single post's current status + public permalink.
 * Used to verify a post actually went live (no inbound webhook needed —
 * the dashboard runs locally and can't receive Zernio callbacks).
 * Defensive: tolerates field-name variations and never throws.
 */
export async function getPostStatus(postId: string): Promise<ZernioPostStatus> {
  try {
    const res = await fetch(`${ZERNIO_API_BASE}/posts/${encodeURIComponent(postId)}`, {
      headers: { Authorization: `Bearer ${key()}` },
    });
    if (!res.ok) return { status: null, permalink: null, error: null };
    const raw = await res.json() as Record<string, unknown>;
    // Real shape: { post: { status, platforms: [{ platform, platformPostUrl, error }] } }
    const d = (raw.post ?? raw) as Record<string, unknown>;
    const status = (d.status ?? d.state ?? null) as string | null;
    const targets = (d.platforms ?? []) as Array<{ platform?: string; platformPostUrl?: string; publishedUrl?: string; error?: unknown; errorMessage?: unknown; failureReason?: unknown }>;
    const permalink =
      targets.find((t) => t.platformPostUrl || t.publishedUrl)?.platformPostUrl ??
      targets.find((t) => t.publishedUrl)?.publishedUrl ??
      (d.permalink ?? d.url ?? d.postUrl ?? d.link ?? null) as string | null;
    // Pull a failure reason from the post or any platform target (field name varies).
    const pick = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
    const targetErr = targets
      .map((t) => pick(t.error) ?? pick(t.errorMessage) ?? pick(t.failureReason) ?? (t.platform ? null : null))
      .find(Boolean) ?? null;
    const error = pick(d.error) ?? pick(d.errorMessage) ?? pick(d.failureReason) ?? targetErr;
    return { status, permalink, error };
  } catch {
    return { status: null, permalink: null, error: null };
  }
}

/**
 * Webhook payload shape from Zernio. Used by /api/webhooks/zernio.
 */
export interface ZernioWebhookEvent {
  event: "post.published" | "post.failed" | "post.scheduled";
  socialSetId: string;
  platform: Platform;
  postId: string;          // Zernio's ID
  permalink?: string;      // public URL once published
  errorMessage?: string;
  /** Optional metadata we set when creating the post. */
  externalRef?: string;    // we send our content_posts.id as externalRef
}

/**
 * Verify the X-Zernio-Signature HMAC. If ZERNIO_WEBHOOK_SECRET is unset,
 * verification is skipped (dev only). Production deployments must set it.
 */
export async function verifyZernioSignature(
  rawBody: string,
  signatureHeader: string | null
): Promise<boolean> {
  const secret = process.env.ZERNIO_WEBHOOK_SECRET;
  if (!secret) return true;
  if (!signatureHeader) return false;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(rawBody));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return hex === signatureHeader.replace(/^sha256=/, "");
}
