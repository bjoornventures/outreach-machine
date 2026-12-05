"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "@/components/content/ClientContext";
import { useUpload, UploadQueueItem } from "@/components/content/UploadContext";
import { useDescribe } from "@/components/content/DescribeContext";
import { useYoutubeDraft } from "@/components/content/YoutubeDraftContext";
import { fetchArray } from "@/lib/content/fetch-json";
import { localToISO } from "@/lib/content/local-time";

// Drag-and-drop a file onto any box → grab the first dropped file
function fileDropProps(onFile: (f: File) => void) {
  return {
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); },
    onDrop: (e: React.DragEvent) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) onFile(f); },
  };
}
import {
  Loader2, Sparkles, Send, Calendar, PlaySquare,
  Tag, X, ChevronDown, ChevronUp, Check,
  Image as ImageIcon, Link as LinkIcon, Clock,
  FolderOpen
} from "lucide-react";
import { whenVisible } from "@/lib/content/when-visible";

// ─── Repurpose into Shorts (clip the long-form → schedule the snippets) ──────────
// MOVED to components/RepurposeSection.tsx and rendered in the Editing tab (below
// Exported). Kept out of the YouTube tab entirely.

interface YTPost {
  id: string;
  account_id: string;
  platforms: string[];
  captions: Record<string, string>;
  mp4_url: string | null;
  status: string;
  scheduled_at: string | null;
  posted_at: string | null;
  failure_reason: string | null;
  created_at: string;
  permalinks?: Record<string, string> | null;
  zernio_post_ids?: Record<string, string> | null;
}

function extractBlock(output: string, tag: string): string {
  const m = output.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? m[1].trim() : "";
}

const STATUS_CONFIG: Record<string, { label: string; color: string }> = {
  uploading:  { label: "Uploading",  color: "text-[var(--ember)] border-[var(--ember)]/20 bg-[var(--blue)]/10" },
  ready:      { label: "Ready",      color: "text-[#F59E0B] border-[#F59E0B]/20 bg-[#F59E0B]/10" },
  scheduled:  { label: "Scheduled",  color: "text-[#3B82F6] border-[#3B82F6]/20 bg-[#3B82F6]/10" },
  publishing: { label: "Publishing", color: "text-[#A855F7] border-[#A855F7]/20 bg-[#A855F7]/10" },
  posted:     { label: "Posted",     color: "text-[#22C55E] border-[#22C55E]/20 bg-[#22C55E]/10" },
  failed:     { label: "Failed",     color: "text-[#EF4444] border-[#EF4444]/20 bg-[#EF4444]/10" },
};

// ─── Post card ────────────────────────────────────────────────────────────────

function YTPostCard({ post, onPublish, onDelete, onRefresh }: {
  post: YTPost;
  onPublish: (id: string, scheduledAt?: string) => Promise<void>;
  onDelete: (id: string) => void;
  onRefresh: () => void;
}) {
  const [publishing, setPublishing] = useState(false);
  const [checking, setChecking] = useState(false);
  // datetime-local default from the suggested date (or blank = publish now)
  const [pubDate, setPubDate] = useState(
    post.scheduled_at ? new Date(post.scheduled_at).toLocaleString("sv").slice(0, 16).replace(" ", "T") : ""
  );
  const captions = post.captions ?? {};
  const cfg = STATUS_CONFIG[post.status] ?? STATUS_CONFIG.ready;

  const permalinks = post.permalinks ?? {};
  const hasLiveLinks = Object.keys(permalinks).length > 0;
  const canCheck = (post.status === "scheduled" || post.status === "posted" || post.status === "publishing")
    && Object.keys(post.zernio_post_ids ?? {}).length > 0;

  async function handlePublish() {
    setPublishing(true);
    try { await onPublish(post.id, pubDate || undefined); }
    finally { setPublishing(false); }
  }

  async function checkStatus() {
    setChecking(true);
    try {
      await fetch("/api/content/publish/status", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ post_id: post.id }),
      });
      onRefresh();
    } finally { setChecking(false); }
  }

  return (
    <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-[var(--text)] truncate">{captions.youtube_title || "Untitled"}</p>
          <span className={`inline-block mt-1 text-[10px] rounded-full border px-2 py-0.5 ${cfg.color}`}>{cfg.label}</span>
          {post.scheduled_at && (
            <p className="text-[10px] text-[#3B82F6] mt-1 flex items-center gap-1">
              <Clock size={9} />
              {new Date(post.scheduled_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
            </p>
          )}
          {post.status === "failed" && post.failure_reason && <p className="text-[10px] text-[#EF4444] mt-1 truncate">{post.failure_reason}</p>}
        </div>
        <button onClick={() => onDelete(post.id)} className="text-[var(--faint)] hover:text-[#EF4444] transition-colors flex-shrink-0"><X size={13} /></button>
      </div>

      {(post.status === "uploading" || post.status === "publishing") && (() => {
        const caps = post.captions as Record<string, unknown>;
        const pct = typeof caps?._pct === "number" ? caps._pct as number : 0;
        const phase = (caps?._phase as string) || "Working…";
        return (
          <div className="space-y-1.5">
            <p className="text-[10px] text-[var(--ember)] flex items-center gap-1.5"><Loader2 size={10} className="animate-spin flex-shrink-0" /> {phase}</p>
            <div className="h-1.5 w-full rounded-full bg-[var(--bg)] overflow-hidden">
              <div className="h-full bg-[var(--blue)] transition-all duration-500" style={{ width: `${Math.max(pct, 4)}%` }} />
            </div>
          </div>
        );
      })()}

      {captions.youtube_thumbnail && (
        <img src={captions.youtube_thumbnail} alt="Thumbnail" className="w-full h-28 object-cover rounded-lg border border-[var(--panel-2)]" />
      )}

      {captions.youtube && (
        <p className="text-[11px] text-[var(--faint)] line-clamp-2 leading-relaxed">{captions.youtube}</p>
      )}

      {captions.youtube_tags && (
        <div className="flex items-center gap-1.5">
          <Tag size={10} className="text-[var(--faint)] flex-shrink-0" />
          <p className="text-[10px] text-[var(--faint)] truncate">{captions.youtube_tags}</p>
        </div>
      )}

      {/* Live links — verify it actually went live */}
      {(hasLiveLinks || canCheck) && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {Object.entries(permalinks).map(([platform, url]) => (
            <a key={platform} href={url} target="_blank" rel="noopener noreferrer"
              className="flex items-center gap-1 rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1 text-[10px] text-[var(--dim)] hover:text-[var(--text)] hover:border-[#FF0000] transition-colors">
              View on {platform === "youtube" ? "YouTube" : platform} <LinkIcon size={9} />
            </a>
          ))}
          {canCheck && (
            <button onClick={checkStatus} disabled={checking}
              className="flex items-center gap-1 rounded-md border border-[var(--line)] px-2 py-1 text-[10px] text-[var(--faint)] hover:text-[var(--muted)] transition-colors disabled:opacity-50">
              {checking ? <Loader2 size={9} className="animate-spin" /> : <Clock size={9} />}
              {hasLiveLinks ? "Recheck" : "Check status"}
            </button>
          )}
        </div>
      )}

      {(post.status === "ready" || post.status === "failed" || post.status === "scheduled") && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <Clock size={11} className="text-[var(--faint)] flex-shrink-0" />
            <input type="datetime-local" value={pubDate} onChange={e => setPubDate(e.target.value)}
              className="flex-1 min-w-0 rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1 text-[10px] text-[var(--muted)] focus:border-[#FF0000] outline-none" />
            {pubDate && <button onClick={() => setPubDate("")} title="Clear (publish now)" className="text-[var(--faint)] hover:text-[var(--text)] flex-shrink-0"><X size={11} /></button>}
          </div>
          <button onClick={handlePublish} disabled={publishing}
            className="w-full flex items-center justify-center gap-1.5 rounded-lg bg-[#FF0000] py-1.5 text-xs font-medium text-[var(--text)] hover:bg-[#cc0000] disabled:opacity-40 transition-colors">
            {publishing ? <Loader2 size={11} className="animate-spin" /> : <Send size={11} />}
            {!pubDate ? "Publish to YouTube now" : post.status === "scheduled" ? "Reschedule on YouTube" : "Schedule to YouTube"}
          </button>
        </div>
      )}
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function YoutubeView() {
  const { client } = useClient();
  const { startUpload, jobs: uploadJobs, retry: retryUpload, dismiss: dismissUpload } = useUpload();
  const [posts, setPosts] = useState<YTPost[]>([]);
  const [loading, setLoading] = useState(false);
  // Always-current client id so an in-flight load can tell if the client switched mid-fetch.
  const clientIdRef = useRef<string | null>(null);
  clientIdRef.current = client?.id ?? null;

  // Publish form state — lives in an app-level provider (YoutubeDraftContext) mounted in
  // (dash)/layout.tsx, so the whole draft (incl. the selected files) survives navigating
  // away from this tab and back. See YoutubeDraftContext for the reload caveat.
  const {
    title, setTitle,
    videoUrl, setVideoUrl,
    thumbnailUrl, setThumbnailUrl,
    description, setDescription,
    tags, setTags,
    scheduledAt, setScheduledAt,
    thumbNotes, setThumbNotes,
    videoFile, setVideoFile,
    thumbFile, setThumbFile,
    transcript, setTranscript,
    ytUrl, setYtUrl,
    ctaLine, setCtaLine,
    videoTitleForGen, setVideoTitleForGen,
    descGenOpen, setDescGenOpen, // collapsed by default — auto-gen handles most videos
  } = useYoutubeDraft();
  const [scheduling] = useState(false);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const thumbInputRef = useRef<HTMLInputElement>(null);
  // YT description generation runs in an app-level provider → survives navigation + reload.
  const describeCtx = useDescribe();
  const describeJob = describeCtx.jobs.find(j => j.meta?.accountId === client?.id);
  const generating = describeJob?.state === "running";
  const genOutput = describeJob?.output ?? "";
  const [showRaw, setShowRaw]       = useState(false);

  const canPublish = title.trim() && (videoFile || videoUrl.trim()) && (thumbFile || thumbnailUrl.trim());
  // Long-form only: youtube is the ONLY platform. Multi-platform short-form clips
  // (instagram/tiktok/YT Shorts) belong in the Scheduler, not here.
  const isLongForm = (p: { platforms?: string[] }) => p.platforms?.length === 1 && p.platforms[0] === "youtube";
  const ytPosts = posts.filter(isLongForm);
  // Only this client's uploads belong in this client's queue — an upload started for another
  // client must not show here or hide this client's own DB rows.
  const clientJobs = uploadJobs.filter(j => j.accountId === client?.id);
  // If THIS tab has a live in-memory upload, hide the matching DB uploading/publishing card to
  // avoid a duplicate (the in-memory card shows the richer stash progress). The DB card still
  // shows on every other tab and after navigation, so an in-flight publish is never invisible.
  const hasLiveJob = clientJobs.some(j => j.state === "running");
  const visiblePosts = hasLiveJob ? ytPosts.filter(p => p.status !== "uploading" && p.status !== "publishing") : ytPosts;

  const load = useCallback(async () => {
    if (!client) return;
    const loadingFor = client.id;
    setLoading(true);
    try {
      const all = await fetchArray<YTPost>(`/api/content/scheduler?account_id=${client.id}`);
      // Drop the result if the client switched while this request was in flight — otherwise
      // one client's posts land in another client's list.
      if (clientIdRef.current !== loadingFor) return;
      setPosts(all.filter(p => p.platforms?.length === 1 && p.platforms[0] === "youtube"));
    } catch { /* transient failure — keep the current list; 401 already redirected */ }
    finally { setLoading(false); }
  }, [client]);

  // Poll every 3s so DB-backed cards (uploading → publishing → scheduled) update live and
  // survive navigation — an in-flight publish always shows here, even from another tab.
  useEffect(() => { load(); const t = setInterval(whenVisible(load), 15000); return () => clearInterval(t); }, [load]);

  // Self-correct stale "Scheduled" cards: once a scheduled post's time has passed, ask Zernio
  // whether it actually went live or failed (the dashboard can't receive webhooks). Throttled
  // to once/min per post; the status route writes posted/failed and the 3s poll reflects it.
  const lastStatusCheck = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    const now = Date.now();
    for (const p of posts) {
      const pending = p.status === "scheduled" || p.status === "publishing";
      const duePast = p.scheduled_at ? new Date(p.scheduled_at).getTime() < now : false;
      const hasZernio = Object.keys(p.zernio_post_ids ?? {}).length > 0;
      if (!pending || !duePast || !hasZernio) continue;
      if (now - (lastStatusCheck.current.get(p.id) ?? 0) < 60000) continue;
      lastStatusCheck.current.set(p.id, now);
      fetch("/api/content/publish/status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ post_id: p.id }) })
        .then(() => load()).catch(() => {});
    }
  }, [posts, load]);
  useEffect(() => {
    if (!client) return;
    setThumbNotes(localStorage.getItem(`yt-thumb-notes-${client.id}`) ?? "");
    const savedCta = localStorage.getItem(`yt-cta-${client.id}`);
    if (savedCta) setCtaLine(savedCta);
  }, [client]);

  function schedulePost() {
    if (!client || !canPublish) return;
    // Fire the upload+schedule into the app-level UploadProvider — it survives navigation,
    // shows progress in the global tracker, and refreshes the queue when done.
    startUpload({
      accountId: client.id,
      clientName: client.name,
      title,
      videoFile, videoUrl,
      thumbFile, thumbUrl: thumbnailUrl,
      description, tags,
      ctaLine: ctaLine || undefined,
      // datetime-local has no timezone — convert to a UTC instant in the browser
      // (same fix as the Scheduler's "+6h Bali" bug; the server must never parse it).
      scheduledAt: localToISO(scheduledAt),
      onDone: () => load(),
    });
    // Reset the form immediately — the upload continues in the background
    setTitle(""); setVideoUrl(""); setThumbnailUrl(""); setVideoFile(null); setThumbFile(null);
    setDescription(""); setTags(""); setScheduledAt("");
  }

  async function onPublish(id: string, scheduledAt?: string) {
    await fetch("/api/content/publish", {
      method: "POST", headers: { "content-type": "application/json" },
      // Convert the timezone-less datetime-local value to a UTC instant client-side.
      body: JSON.stringify({ post_id: id, scheduled_at: localToISO(scheduledAt) ?? undefined }),
    });
    await load();
  }

  async function onDelete(id: string) {
    // Destructive: this also deletes the post from Zernio (and unschedules it on YouTube if it
    // was scheduled). Confirm before removing — matches the native confirm() pattern used elsewhere.
    const post = posts.find(p => p.id === id);
    const title = (post?.captions as Record<string, string> | undefined)?.youtube_title;
    const scheduled = post?.status === "scheduled" || post?.status === "posted";
    if (!confirm(
      `Delete ${title ? `"${title}"` : "this post"}?` +
      (scheduled ? "\n\nThis also removes it from Zernio and unschedules it on YouTube." : "\n\nThis also removes it from Zernio.")
    )) return;
    setPosts(prev => prev.filter(p => p.id !== id));
    await fetch("/api/content/scheduler", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
  }

  function generate() {
    if (!client) return;
    const sourceText = transcript.trim() || ytUrl.trim();
    describeCtx.start({
      source: sourceText,
      videoTitle: videoTitleForGen || title,
      ctaLine,
      clientName: client.name,
      accountId: client.id,
    });
  }

  function applyGenerated() {
    const desc = extractBlock(genOutput, "yt_description");
    const tagStr = extractBlock(genOutput, "yt_tags");
    if (desc) setDescription(desc);
    if (tagStr) setTags(tagStr);
    if (videoTitleForGen) setTitle(videoTitleForGen);
  }

  const genDescription = extractBlock(genOutput, "yt_description");
  const genTags = extractBlock(genOutput, "yt_tags");

  if (!client) return (
    <div className="fade-in flex items-center justify-center h-48">
      <p className="text-[var(--faint)] text-sm">Select a client to view YouTube.</p>
    </div>
  );

  return (
    <div className="fade-in grid grid-cols-[1fr_320px] gap-5">

      {/* ── Left column ───────────────────────────────────────────── */}
      <div className="space-y-5">

        {/* Section 1: Package & Publish */}
        <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--panel-2)]">
            <div className="flex items-center gap-2">
              <Send size={13} className="text-[#FF0000]" />
              <p className="text-xs font-semibold text-[var(--text)]">Package & Publish</p>
            </div>
            {/* Packaging checklist */}
            <div className="flex items-center gap-2.5">
              {([["Title", !!title.trim()], ["Thumb", !!thumbnailUrl.trim()], ["Video", !!(videoFile || videoUrl.trim())]] as const).map(([label, done]) => (
                <span key={label} className={`flex items-center gap-1 text-[10px] ${done ? "text-[#22C55E]" : "text-[var(--faint)]"}`}>
                  {done ? <Check size={10} /> : <span className="inline-block h-2.5 w-2.5 rounded-[3px] border border-[var(--faint)]" />}
                  {label}
                </span>
              ))}
            </div>
          </div>

          <div className="divide-y divide-[var(--panel-2)]">
            {/* Title — required */}
            <div className="px-4 py-3 space-y-1.5">
              <label className="flex items-center gap-1.5 text-[10px] text-[var(--faint)] uppercase tracking-wider">
                Title <span className="text-[#EF4444]">*</span>
                <span className={`ml-auto normal-case font-normal ${title.length > 55 ? "text-[#F59E0B]" : "text-[var(--faint)]"}`}>
                  {title.length}/55{title.length > 55 ? " — over recommended" : ""}
                </span>
              </label>
              <input value={title} onChange={e => setTitle(e.target.value)}
                placeholder="e.g. I quit my job after 2 years. Here's what happened."
                className={`w-full rounded-lg border bg-[var(--panel-2)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:outline-none ${title.length > 55 ? "border-[#F59E0B]/50 focus:border-[#F59E0B]" : "border-[var(--line)] focus:border-[#FF0000]"}`} />
            </div>

            {/* Video — pick from Finder, drag-drop, or paste a URL */}
            <div className="px-4 py-3 space-y-1.5" {...fileDropProps(f => { setVideoFile(f); setVideoUrl(""); })}>
              <label className="flex items-center justify-between text-[10px] text-[var(--faint)] uppercase tracking-wider">
                <span className="flex items-center gap-1.5"><LinkIcon size={10} /> Video <span className="text-[#EF4444]">*</span></span>
                <button onClick={() => videoInputRef.current?.click()} className="flex items-center gap-1 text-[10px] text-[#FF0000] hover:underline normal-case"><FolderOpen size={10} /> Choose file…</button>
              </label>
              <input ref={videoInputRef} type="file" accept="video/*" className="hidden"
                onChange={e => { const f = e.target.files?.[0]; if (f) { setVideoFile(f); setVideoUrl(""); } }} />
              <div className="relative">
                <input value={videoFile ? videoFile.name : videoUrl} disabled={!!videoFile}
                  onChange={e => { setVideoUrl(e.target.value); setVideoFile(null); }}
                  placeholder="Drop a file here, choose one, or paste a Drive / MP4 URL"
                  className="w-full rounded-lg border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#FF0000] focus:outline-none disabled:text-[#A855F7] disabled:opacity-100 pr-8" />
                {videoFile && <button onClick={() => setVideoFile(null)} title="Remove file"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--faint)] hover:text-[var(--text)]"><X size={13} /></button>}
              </div>
              {videoFile && <p className="text-[10px] text-[#A855F7]">{(videoFile.size/1e6).toFixed(0)} MB — uploads in the background when you add to queue</p>}
            </div>

            {/* Thumbnail — pick from Finder, drag-drop, or paste a URL */}
            <div className="px-4 py-3 space-y-1.5" {...fileDropProps(f => { setThumbFile(f); setThumbnailUrl(""); })}>
              <label className="flex items-center justify-between text-[10px] text-[var(--faint)] uppercase tracking-wider">
                <span className="flex items-center gap-1.5"><ImageIcon size={10} /> Thumbnail <span className="text-[#EF4444]">*</span></span>
                <button onClick={() => thumbInputRef.current?.click()} className="flex items-center gap-1 text-[10px] text-[#FF0000] hover:underline normal-case"><FolderOpen size={10} /> Choose file…</button>
              </label>
              <input ref={thumbInputRef} type="file" accept="image/*" className="hidden"
                onChange={e => { const f = e.target.files?.[0]; if (f) { setThumbFile(f); setThumbnailUrl(""); } }} />
              <div className="relative">
                <input value={thumbFile ? thumbFile.name : thumbnailUrl} disabled={!!thumbFile}
                  onChange={e => { setThumbnailUrl(e.target.value); setThumbFile(null); }}
                  placeholder="Drop an image here, choose one, or paste a URL"
                  className="w-full rounded-lg border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#FF0000] focus:outline-none disabled:text-[#A855F7] disabled:opacity-100 pr-8" />
                {thumbFile && <button onClick={() => setThumbFile(null)} title="Remove file"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--faint)] hover:text-[var(--text)]"><X size={13} /></button>}
              </div>
              {(thumbFile || (thumbnailUrl && /^https?:\/\//i.test(thumbnailUrl))) && (
                <img src={thumbFile ? URL.createObjectURL(thumbFile) : thumbnailUrl}
                  alt="Thumbnail preview" className="w-full h-40 object-contain rounded-lg border border-[var(--panel-2)] bg-[var(--bg)] mt-1" onError={e => (e.currentTarget.style.display = "none")} />
              )}
              {/* Thumbnail learnings scratchpad — build signal until we can automate */}
              <textarea value={thumbNotes} onChange={e => { setThumbNotes(e.target.value); localStorage.setItem(`yt-thumb-notes-${client.id}`, e.target.value); }}
                rows={2} placeholder="Thumbnail notes — what worked / flopped (e.g. 'bold face + arrow beat plain text')…"
                className="w-full rounded-lg border border-dashed border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-[11px] text-[var(--dim)] placeholder:text-[var(--faint)] focus:border-[#FF0000] focus:outline-none resize-none" />
            </div>

            {/* Description + tags are auto-generated after scheduling — edit them then if needed */}

            {/* CTA — becomes the first line of the auto-written description. A clean
                instagram.com/handle URL auto-renders as YouTube's Instagram chip. */}
            <div className="px-4 py-3 space-y-1.5">
              <label className="flex items-center gap-1.5 text-[10px] text-[var(--faint)] uppercase tracking-wider">
                <LinkIcon size={10} /> Call-to-action link <span className="text-[var(--faint)] normal-case font-normal">(first line of the description)</span>
              </label>
              <input value={ctaLine}
                onChange={e => { setCtaLine(e.target.value); if (client) localStorage.setItem(`yt-cta-${client.id}`, e.target.value); }}
                placeholder="https://www.instagram.com/your_handle"
                className="w-full rounded-lg border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#FF0000] focus:outline-none" />
              <p className="text-[10px] text-[var(--faint)]">Defaults to your Instagram. A full <span className="text-[var(--dim)]">instagram.com/handle</span> link auto-renders as the IG chip on YouTube — paste any other link to override.</p>
            </div>

            {/* Publish date — when set, Zernio schedules it on YouTube for this time */}
            <div className="px-4 py-3 space-y-1.5">
              <label className="flex items-center gap-1.5 text-[10px] text-[var(--faint)] uppercase tracking-wider">
                <Calendar size={10} /> Publish date <span className="text-[var(--faint)] normal-case font-normal">(leave blank to publish now)</span>
              </label>
              <input type="datetime-local" value={scheduledAt} onChange={e => setScheduledAt(e.target.value)}
                className="w-full rounded-lg border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-sm text-[var(--text)] focus:border-[#FF0000] focus:outline-none [color-scheme:dark]" />
            </div>

            {/* Publish button — gated on required fields */}
            <div className="px-4 py-3">
              {!canPublish && (
                <p className="text-[10px] text-[var(--faint)] mb-2">
                  Fill in title, video and thumbnail to publish.
                </p>
              )}
              <button onClick={schedulePost} disabled={scheduling || !canPublish}
                className="w-full flex items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-medium bg-[#FF0000] text-[var(--text)] hover:bg-[#cc0000] disabled:opacity-30 disabled:cursor-not-allowed transition-colors">
                {scheduling ? <Loader2 size={14} className="animate-spin" /> : scheduledAt ? <Calendar size={14} /> : <Send size={14} />}
                {scheduling ? "Starting…" : scheduledAt ? "Schedule to YouTube" : "Publish to YouTube now"}
              </button>
              <p className="text-[10px] text-[var(--faint)] mt-2 text-center">Fully automated — uploads, writes the description, and {scheduledAt ? "schedules it on YouTube for your date" : "publishes it to YouTube"}. Runs in the background; you can leave the page.</p>
            </div>
          </div>
        </div>

        {/* Section 2: Description generator — collapsed by default (auto-gen covers most videos) */}
        <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] overflow-hidden">
          <button onClick={() => setDescGenOpen(o => !o)} className="w-full flex items-center justify-between px-4 py-3 border-b border-[var(--panel-2)] hover:bg-[var(--panel-2)] transition-colors">
            <div className="flex items-center gap-2">
              <Sparkles size={13} className="text-[#FF0000]" />
              <p className="text-xs font-semibold text-[var(--text)]">Description Generator</p>
              <span className="text-[10px] text-[var(--faint)]">manual — for videos outside the auto flow</span>
            </div>
            <ChevronDown size={14} className={`text-[var(--faint)] transition-transform ${descGenOpen ? "rotate-180" : ""}`} />
          </button>

          <div className={`divide-y divide-[var(--panel-2)] ${descGenOpen ? "" : "hidden"}`}>
            {/* CTA is set in the main publish form above (shared state). */}

            {/* Video title */}
            <div className="px-4 py-3 space-y-1.5">
              <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider">Video title</label>
              <input value={videoTitleForGen} onChange={e => setVideoTitleForGen(e.target.value)}
                placeholder="Matches the title above if left blank"
                className="w-full rounded-lg border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#FF0000] focus:outline-none" />
            </div>

            {/* Source — URL or transcript */}
            <div className="px-4 py-3 space-y-2">
              <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider">Source</label>
              <input value={ytUrl} onChange={e => { setYtUrl(e.target.value); if (e.target.value) setTranscript(""); }}
                placeholder="YouTube URL — upload as Unlisted first, skill auto-transcribes via yt-dlp (free)"
                className="w-full rounded-lg border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#FF0000] focus:outline-none" />
              {!ytUrl && (
                <>
                  <p className="text-[10px] text-[var(--faint)] text-center">— or —</p>
                  <textarea value={transcript} onChange={e => setTranscript(e.target.value)}
                    placeholder="Paste transcript manually (with timestamps if available for chapters)…"
                    rows={5}
                    className="w-full rounded-lg border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#FF0000] focus:outline-none resize-none" />
                </>
              )}
            </div>

            {/* Generate */}
            <div className="px-4 py-3">
              <button onClick={generate} disabled={generating || (!transcript.trim() && !ytUrl.trim())}
                className="w-full flex items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-medium bg-[#FF0000] text-[var(--text)] hover:bg-[#cc0000] disabled:opacity-40 transition-colors">
                {generating ? <><Loader2 size={14} className="animate-spin" />Generating…</> : <><Sparkles size={14} />Generate description & tags</>}
              </button>
            </div>

            {/* Results */}
            {genOutput && (
              <>
                {genDescription && (
                  <div className="px-4 py-3 space-y-2">
                    <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider">Description</label>
                    <pre className="whitespace-pre-wrap text-xs text-[var(--muted)] font-sans leading-relaxed bg-[var(--bg)] rounded-lg p-3 max-h-48 overflow-y-auto">{genDescription}</pre>
                  </div>
                )}
                {genTags && (
                  <div className="px-4 py-3 space-y-2">
                    <label className="flex items-center justify-between text-[10px] text-[var(--faint)] uppercase tracking-wider">
                      Tags <span className="text-[var(--faint)]">{genTags.length} / 500 chars</span>
                    </label>
                    <p className="text-xs text-[var(--dim)] bg-[var(--bg)] rounded-lg p-3 leading-relaxed">{genTags}</p>
                  </div>
                )}
                {genDescription && (
                  <div className="px-4 py-3">
                    <button onClick={applyGenerated}
                      className="w-full flex items-center justify-center gap-1.5 rounded-lg border border-[#FF0000]/30 bg-[#FF0000]/10 py-2 text-sm text-[#FF0000] hover:bg-[#FF0000]/20 transition-colors">
                      <Check size={13} /> Apply to publish form above
                    </button>
                  </div>
                )}
                <div className="border-t border-[var(--bg)]">
                  <button onClick={() => setShowRaw(v => !v)}
                    className="flex items-center gap-1.5 w-full px-4 py-2 text-[10px] text-[var(--faint)] hover:text-[var(--dim)] transition-colors">
                    {showRaw ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                    {showRaw ? "Hide" : "Show"} raw output
                  </button>
                  {showRaw && (
                    <pre className="whitespace-pre-wrap text-[10px] text-[var(--faint)] font-mono px-4 pb-4 max-h-48 overflow-y-auto">{genOutput}</pre>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* ── Right column: queue ──────────────────────────────────────── */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-[11px] font-medium text-[var(--faint)] uppercase tracking-wider flex items-center gap-2">
            <PlaySquare size={12} className="text-[#FF0000]" /> Queue
            <span className="text-[var(--faint)]">{visiblePosts.length + clientJobs.length}</span>
          </p>
        </div>

        {/* This tab's active upload renders the rich in-memory card (with stash progress); the
            matching DB uploading/publishing card is hidden here to avoid a duplicate. On any
            OTHER tab / after navigation, that DB-backed card shows instead — it persists. */}
        {clientJobs.map(j => <UploadQueueItem key={j.id} job={j} onRetry={() => retryUpload(j.id)} onDismiss={() => dismissUpload(j.id)} />)}

        {loading && visiblePosts.length === 0 ? (
          <div className="flex items-center justify-center h-24"><Loader2 size={16} className="animate-spin text-[var(--faint)]" /></div>
        ) : visiblePosts.length === 0 && clientJobs.length === 0 ? (
          <div className="rounded-[14px] border border-dashed border-[var(--panel-2)] p-8 text-center">
            <PlaySquare size={20} className="text-[var(--faint)] mx-auto mb-2" />
            <p className="text-xs text-[var(--faint)]">No videos in queue yet.</p>
            <p className="text-[10px] text-[var(--faint)] mt-1">Fill in the form and add a video to publish.</p>
          </div>
        ) : (
          visiblePosts.map(p => <YTPostCard key={p.id} post={p} onPublish={onPublish} onDelete={onDelete} onRefresh={load} />)
        )}
      </div>

    </div>
  );
}
