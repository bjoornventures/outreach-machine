"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "@/components/content/ClientContext";
import { useScrape } from "@/components/content/ScrapeContext";
import { useAnalyze } from "@/components/content/AnalyzeContext";
import { fetchJson, fetchArray } from "@/lib/content/fetch-json";
import { formatNumber, sparklinePoints, type PlatformStats } from "@/lib/content/research";
import { RefreshCw, Loader2, Plus, X, Copy, Check, TrendingUp, Users, Quote, ExternalLink, Sparkles, Play, Trash2, Heart, MessageCircle, Clapperboard, Video } from "lucide-react";

type ResearchData = Record<string, PlatformStats>;

interface Competitor { id: string; platform: string; handle: string; label: string | null; }
interface VideoAnalysis {
  hook?: string; hookMechanism?: string; retention?: string;
  reward?: string; scriptStructure?: string; concept?: string;
}
// A ready-to-make video idea derived from a reel's mechanics, rewritten for the brand.
interface Concept {
  title: string; angle: string; hook: string; structure: string; why: string;
}
interface CompetitorPost {
  id: string; competitor_handle: string; platform: string;
  caption: string | null; hook: string | null;
  views: number | null; likes: number | null; url: string | null;
  outlier_score: number | null;
  thumbnail?: string | null;
  transcript?: string | null;
  analysis?: VideoAnalysis | null;
  concepts?: Concept[] | null;
  brand_fit?: number | null;
  brand_fit_reason?: string | null;
}
interface Hook { id: string; text: string; source: string; handle: string | null; views: number | null; platform: string | null; url: string | null; saved?: boolean; }
interface Topic { id: string; topic: string; hook_angle: string | null; rating: string | null; }
// Your own reels, stored once by shortcode and ranked all-time by views.
interface OwnPost {
  id: string; shortcode: string; caption: string | null; hook: string | null;
  views: number; likes: number; comments: number;
  url: string | null; video_url: string | null; thumbnail: string | null; posted_at: string | null;
}
interface OwnContent {
  followers: number | null; avgViews: number | null; avgEngagement: number | null;
  totalPosts: number; newCount?: number; mode?: string; hasHandle?: boolean; topPosts: OwnPost[];
  status?: string; message?: string;
}
// Synthesized "what makes YOUR content work", grounded in your own top reels.
interface WinningPatternsData { summary: string; hookPatterns: string[]; topics: string[]; structures: string[]; doMore: string[]; recentShift?: string; }
interface StoredPatterns { patterns: WinningPatternsData; source_count: number; generated_at: string; history?: Array<{ generated_at: string; summary: string; recentShift: string }>; }

// Per-source accent + label for hook tags (competitor overrides label with @handle).
const HOOK_TAG: Record<string, { label: string; color: string }> = {
  own:        { label: "You",    color: "var(--ember)" },
  competitor: { label: "Comp",   color: "#A855F7" },
  format:     { label: "Format", color: "#F59E0B" },
  generated:  { label: "AI",     color: "#22C55E" },
};

function InstagramIcon({ size = 16 }: { size?: number }) {
  return <svg viewBox="0 0 24 24" style={{ width: size, height: size }} className="fill-current"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162s2.759 6.163 6.162 6.163 6.162-2.759 6.162-6.163c0-3.403-2.759-6.162-6.162-6.162zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.791-4 4-4s4 1.791 4 4c0 2.21-1.791 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z"/></svg>;
}
function TikTokIcon({ size = 16 }: { size?: number }) {
  return <svg viewBox="0 0 24 24" style={{ width: size, height: size }} className="fill-current"><path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .54.04.79.1V9.01a6.33 6.33 0 0 0-.79-.05 6.34 6.34 0 0 0-6.34 6.34 6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.33-6.34V8.69a8.18 8.18 0 0 0 4.78 1.52V6.78a4.85 4.85 0 0 1-1.01-.09z"/></svg>;
}
function YouTubeIcon({ size = 16 }: { size?: number }) {
  return <svg viewBox="0 0 24 24" style={{ width: size, height: size }} className="fill-current"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>;
}
const PCFG = {
  instagram: { label: "Instagram", icon: InstagramIcon, color: "#E1306C", bg: "bg-[#E1306C]/10", text: "text-[#E1306C]" },
  tiktok:    { label: "TikTok",    icon: TikTokIcon, color: "#69C9D0", bg: "bg-[#69C9D0]/10", text: "text-[#69C9D0]" },
  youtube:   { label: "YouTube",   icon: YouTubeIcon, color: "#FF0000", bg: "bg-[#FF0000]/10", text: "text-[#FF0000]" },
};

function PlatformCard({ stats }: { stats?: PlatformStats }) {
  const platform = stats?.platform ?? "instagram";
  const cfg = PCFG[platform as keyof typeof PCFG] ?? PCFG.instagram;
  const Icon = cfg.icon;
  const spark = (stats?.recentPosts.map(p => p.views || p.likes).filter(Boolean) as number[]) ?? [];
  const points = sparklinePoints(spark);
  return (
    <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className={`flex h-7 w-7 items-center justify-center rounded-lg ${cfg.bg} ${cfg.text}`}><Icon size={14} /></div>
          <span className="text-xs font-medium text-[var(--dim)]">{cfg.label}</span>
        </div>
        {stats && <span className="text-[10px] text-[var(--ember)] flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-[var(--blue)] live-dot" />LIVE</span>}
      </div>
      {stats ? (
        <>
          <div className="grid grid-cols-3 gap-2">
            <div><p className="text-[10px] text-[var(--faint)] uppercase">Followers</p><p className="text-sm font-bold text-[var(--text)]">{formatNumber(stats.followers)}</p></div>
            <div><p className="text-[10px] text-[var(--faint)] uppercase">Avg views</p><p className="text-sm font-bold text-[var(--text)]">{formatNumber(stats.avgViews)}</p></div>
            <div><p className="text-[10px] text-[var(--faint)] uppercase">Eng.</p><p className="text-sm font-bold text-[var(--text)]">{stats.avgEngagement ? `${stats.avgEngagement}%` : "—"}</p></div>
          </div>
          {points && <svg width="100%" height="24" viewBox="0 0 80 28" preserveAspectRatio="none"><polyline points={points} fill="none" stroke={cfg.color} strokeWidth="1.5" /></svg>}
        </>
      ) : <p className="text-[11px] text-[var(--faint)] py-4 text-center">No data — hit Refresh all</p>}
    </div>
  );
}

// ─── Recent posts performance — last own reels as a bar graph; click a bar to see
//     that post's views / likes / comments. Sourced from own_posts, NOT the hook
//     library (so deleting a hook never touches this). ──────────────────────────
function RecentPerformance({ posts }: { posts: OwnPost[] }) {
  const [sel, setSel] = useState<number | null>(null);
  if (posts.length === 0) return null;
  // Oldest → newest left-to-right (chronological), last 14.
  const recent = [...posts]
    .sort((a, b) => (a.posted_at ?? "").localeCompare(b.posted_at ?? ""))
    .slice(-14);
  const metricOf = (p: OwnPost) => (p.views && p.views > 0 ? p.views : (p.likes ?? 0));
  const max = Math.max(1, ...recent.map(metricOf));
  const activeIdx = sel ?? recent.length - 1;      // default to the most recent
  const cur = recent[activeIdx];
  const dateOf = (s: string | null) => s ? new Date(s).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
  return (
    <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] p-4">
      <p className="text-[10px] text-[var(--faint)] uppercase tracking-wider mb-3">Recent posts · last {recent.length} · tap a bar</p>
      <div className="flex items-end gap-1 h-24 mb-3">
        {recent.map((p, i) => {
          const h = Math.max(4, (metricOf(p) / max) * 100);
          const active = activeIdx === i;
          return (
            <button key={p.id} onClick={() => setSel(i)}
              title={`${dateOf(p.posted_at)} · ${(p.hook || p.caption || "").slice(0, 50)}`}
              className="flex-1 rounded-t transition-colors hover:opacity-90"
              style={{ height: `${h}%`, background: active ? "var(--ember)" : "#1d3640" }} />
          );
        })}
      </div>
      {cur && (
        <div className="border-t border-[var(--panel-2)] pt-2.5">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[10px] text-[var(--faint)]">{dateOf(cur.posted_at)}</span>
            {cur.url && <a href={cur.url} target="_blank" rel="noopener noreferrer" className="text-[10px] text-[var(--faint)] hover:text-[var(--ember)] flex items-center gap-1">Open post <ExternalLink size={10} /></a>}
          </div>
          <p className="text-[11px] text-[var(--muted)] mb-2 line-clamp-2">{(cur.hook || cur.caption || "(no caption)").split("\n")[0]}</p>
          <div className="flex items-center gap-4 text-[11px]">
            <span className="flex items-center gap-1 text-[var(--ember)]"><Play size={11} />{cur.views && cur.views > 0 ? `${formatNumber(cur.views)} views` : "views n/a"}</span>
            <span className="flex items-center gap-1 text-[var(--dim)]"><Heart size={11} className="text-[var(--faint)]" />{formatNumber(cur.likes ?? 0)}</span>
            <span className="flex items-center gap-1 text-[var(--dim)]"><MessageCircle size={11} className="text-[var(--faint)]" />{formatNumber(cur.comments ?? 0)}</span>
          </div>
        </div>
      )}
      {/* Top performers — your best reels, ranked — same box, just below recent posts. */}
      <details open className="mt-3 pt-3 border-t border-[var(--panel-2)] group">
        <summary className="flex items-center gap-2 cursor-pointer text-[10px] font-medium text-[var(--faint)] hover:text-[var(--dim)] select-none uppercase tracking-wider">
          <span className="transition-transform group-open:rotate-90 text-[var(--faint)]">▸</span>
          Top performers <span className="text-[#3a3a3a] normal-case tracking-normal font-normal">· your best reels, ranked</span>
        </summary>
        <div className="mt-2">
          <div className="flex items-center gap-3 py-1 text-[9px] uppercase tracking-wider text-[#3a3a3a]">
            <span className="w-4">#</span>
            <span className="flex-1">Hook / caption</span>
            <span className="w-14 text-right">Views</span>
            <span className="w-12 text-right">Likes</span>
            <span className="w-12 text-right">Comments</span>
            <span className="w-4" />
          </div>
          {posts.slice(0, 7).map((p, i) => (
            <div key={p.id} className="flex items-center gap-3 py-1.5 border-t border-[var(--panel-2)] text-[11px] hover:bg-[var(--panel-2)] rounded -mx-1 px-1">
              <span className="text-[var(--faint)] w-4 tabular-nums">{i + 1}</span>
              <span className="flex-1 text-[var(--muted)] truncate" title={(p.hook || p.caption || "") || undefined}>{(p.hook || p.caption || "(no caption)").split("\n")[0]}</span>
              <span className="w-14 flex items-center justify-end gap-1 text-[var(--ember)] tabular-nums"><Play size={10} className="text-[var(--ember)]/60" />{p.views && p.views > 0 ? formatNumber(p.views) : "—"}</span>
              <span className="w-12 flex items-center justify-end gap-1 text-[var(--dim)] tabular-nums"><Heart size={10} className="text-[var(--faint)]" />{formatNumber(p.likes ?? 0)}</span>
              <span className="w-12 flex items-center justify-end gap-1 text-[var(--dim)] tabular-nums"><MessageCircle size={10} className="text-[var(--faint)]" />{formatNumber(p.comments ?? 0)}</span>
              {p.url
                ? <a href={p.url} target="_blank" rel="noopener noreferrer" className="w-4 text-[var(--faint)] hover:text-[var(--ember)] flex-shrink-0"><ExternalLink size={11} /></a>
                : <span className="w-4" />}
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}

// ─── Your content — the WHY behind your best reels (compact, insight-first) ────
// No big video cards: Adam already knows his own videos. Lead with the patterns
// (what to reuse for future content); keep the reel list as a collapsed reference.
function OwnContentSection({ data, busy, status, patterns, addedSet, onFindPatterns, onAddIdea }: {
  data: OwnContent | null; busy: boolean;
  status: { text: string; tone: "ok" | "warn" | "err" } | null;
  patterns: StoredPatterns | null;
  addedSet: Set<string>;
  onFindPatterns: () => void;
  onAddIdea: (text: string) => void;
}) {
  const posts = data?.topPosts ?? [];
  const wp = patterns?.patterns;
  const hasContent = posts.length > 0;
  return (
    <div>
      <div className="flex items-center justify-between mb-3">
        <p className="text-[11px] font-medium text-[var(--faint)] uppercase tracking-wider flex items-center gap-2">
          <Users size={12} className="text-[var(--ember)]" /> Your content
          {hasContent ? <span className="text-[var(--faint)] normal-case tracking-normal">· {data?.totalPosts} reels · {formatNumber(data?.followers ?? null)} followers</span> : null}
        </p>
      </div>

      {/* Status line — turns silent failures (and live progress) into a clear message */}
      {(busy || status) && (
        <div className={`mb-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
          busy ? "border-[var(--ember)]/20 bg-[var(--blue)]/5 text-[var(--ember)]"
          : status?.tone === "err" ? "border-[#EF4444]/25 bg-[#EF4444]/5 text-[#EF4444]"
          : status?.tone === "warn" ? "border-[#F59E0B]/25 bg-[#F59E0B]/5 text-[#F59E0B]"
          : "border-[#22C55E]/25 bg-[#22C55E]/5 text-[#22C55E]"}`}>
          {busy && <Loader2 size={12} className="animate-spin flex-shrink-0" />}
          <span>{status?.text ?? "Working…"}</span>
        </div>
      )}

      {!data?.hasHandle ? (
        <div className="rounded-[14px] border border-dashed border-[var(--panel-2)] p-6 text-center">
          <p className="text-xs text-[var(--faint)]">Set this client&apos;s Instagram handle to pull your own content.</p>
        </div>
      ) : !hasContent ? (
        <div className="rounded-[14px] border border-dashed border-[var(--panel-2)] p-6 text-center">
          <p className="text-xs text-[var(--faint)]">Hit &ldquo;Refresh all&rdquo; up top to pull your reels, then analyse what makes your best ones work.</p>
        </div>
      ) : (
        <>
          {/* HERO — Winning patterns: the WHY, for future content. Feeds ideation + scripts. */}
          <div className="rounded-[14px] border border-[var(--ember)]/20 bg-[var(--blue)]/[0.03] p-4 mb-3">
            <div className="flex items-center justify-between mb-2">
              <p className="text-[11px] font-semibold text-[var(--ember)] uppercase tracking-wider flex items-center gap-1.5">
                <Sparkles size={12} /> Why your best content works
              </p>
              <button onClick={onFindPatterns} disabled={busy}
                className="rounded-full border border-[var(--ember)]/30 bg-[var(--blue)]/10 px-2.5 py-1 text-[11px] text-[var(--ember)] hover:bg-[var(--blue)]/20 transition-colors disabled:opacity-50">
                {wp ? "↻ Re-analyse" : "✨ Analyse my top reels"}
              </button>
            </div>
            {wp ? (
              <div className="space-y-3">
                <p className="text-xs text-[var(--muted)] leading-relaxed">{wp.summary}</p>
                {wp.recentShift ? (
                  <p className="text-[11px] font-medium text-[#22C55E] leading-snug">⚡ Working right now: {wp.recentShift}</p>
                ) : null}
                <div className="grid sm:grid-cols-3 gap-3">
                  {([["Hooks that work", wp.hookPatterns, "#A855F7"], ["Your topics", wp.topics, "#F59E0B"], ["Structures", wp.structures, "#22C55E"]] as const).map(([label, items, color]) => (
                    items.length > 0 && (
                      <div key={label}>
                        <p className="text-[9px] uppercase tracking-wider mb-1" style={{ color }}>{label}</p>
                        <ul className="space-y-1">
                          {items.map((it, i) => <li key={i} className="text-[11px] text-[#aaa] leading-snug">· {it}</li>)}
                        </ul>
                      </div>
                    )
                  ))}
                </div>
                {wp.doMore.length > 0 && (
                  <div className="pt-2 border-t border-[var(--ember)]/10">
                    <p className="text-[9px] uppercase tracking-wider mb-1 text-[var(--ember)]">Make more of this → push to pipeline</p>
                    <ul className="space-y-1">
                      {wp.doMore.map((it, i) => {
                        const added = addedSet.has(it.trim().toLowerCase());
                        return (
                          <li key={i} className="text-[11px] text-[#cfcfcf] leading-snug flex items-start gap-1.5">
                            <span className="text-[var(--ember)] mt-px">→</span>
                            <span className="flex-1">{it}</span>
                            <button onClick={() => onAddIdea(it)} disabled={added}
                              className={`flex-shrink-0 rounded px-1.5 py-0.5 text-[9px] font-medium transition-colors ${added ? "text-[#22C55E]" : "border border-[var(--ember)]/30 text-[var(--ember)] hover:bg-[var(--blue)]/15"}`}>
                              {added ? "✓ Added" : "+ Pipeline"}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
                {patterns?.history && patterns.history.length > 1 ? (
                  <details className="pt-2 border-t border-[var(--ember)]/10 text-[10px] text-[var(--faint)]">
                    <summary className="cursor-pointer hover:text-[var(--dim)] select-none uppercase tracking-wider">How your patterns have shifted</summary>
                    <ul className="mt-2 space-y-1">
                      {patterns.history.map((h, i) => (
                        <li key={i} className="leading-snug">
                          <span className="text-[var(--faint)]">{new Date(h.generated_at).toLocaleDateString()}</span> — {h.recentShift || h.summary}
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
                {patterns ? <p className="text-[9px] text-[var(--faint)]">From your top {patterns.source_count} reels</p> : null}
              </div>
            ) : (
              <p className="text-xs text-[var(--faint)]">Analyse your top reels to surface the hooks, topics and structures that recur in your best content — the playbook for what to make next. Feeds your ideas and scripts.</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// Pasting a full profile URL into an "@handle" box used to store the whole URL as the
// handle and then deep-scrape garbage. Pull the handle out of common IG/TikTok/YouTube
// URL shapes, strip a leading @, and drop anything that isn't a plausible handle char.
function normalizeHandle(raw: string): string {
  let s = raw.trim();
  const urlMatch = s.match(/(?:instagram\.com|tiktok\.com|youtube\.com|youtu\.be)\/(?:@)?([^/?#\s]+)/i);
  if (urlMatch) s = urlMatch[1];
  s = s.replace(/^@+/, "").trim();
  return s.replace(/[^\w.\-]/g, "");
}

// Flatten a structured analysis into a readable block the script generator can model on.
function analysisToMarkdown(a: VideoAnalysis): string {
  const rows: [string, string | undefined][] = [
    ["Hook", a.hook],
    ["Why the hook works", a.hookMechanism],
    ["Retention mechanism", a.retention],
    ["Reward / payoff", a.reward],
    ["Script structure", a.scriptStructure],
    ["Transferable concept", a.concept],
  ];
  return rows.filter(([, v]) => v && v.trim()).map(([k, v]) => `${k}: ${v}`).join("\n");
}

// Flatten a concept into a brief the script generator can build a full script from.
function conceptToMarkdown(c: Concept): string {
  const rows: [string, string | undefined][] = [
    ["Concept", c.title],
    ["Angle", c.angle],
    ["Hook", c.hook],
    ["Structure", c.structure],
    ["Why it works", c.why],
  ];
  return rows.filter(([, v]) => v && v.trim()).map(([k, v]) => `${k}: ${v}`).join("\n");
}

const ANALYSIS_SECTIONS: { key: keyof VideoAnalysis; label: string; color: string }[] = [
  { key: "hookMechanism",   label: "Why the hook works", color: "var(--ember)" },
  { key: "retention",       label: "Retention mechanism", color: "#A855F7" },
  { key: "reward",          label: "Reward / payoff",     color: "#22C55E" },
  { key: "scriptStructure", label: "Script structure",    color: "#F59E0B" },
  { key: "concept",         label: "Transferable concept", color: "#EC4899" },
];

// ─── Analysis modal ────────────────────────────────────────────────────────────
function AnalysisModal({ post, added, analyzing, onAnalyze, onAddIdea, onAddConcept, conceptAdded, onClose }: {
  post: CompetitorPost; added: boolean; analyzing: boolean;
  onAnalyze: () => void; onAddIdea: () => void;
  onAddConcept: (c: Concept, idx: number) => void;
  conceptAdded: (c: Concept, idx: number) => boolean;
  onClose: () => void;
}) {
  const [generating, setGenerating] = useState(false);
  const [genErr, setGenErr] = useState<string | null>(null);
  // Concepts come from the (live, refreshed) post; a local regen can override until next refresh.
  const [localConcepts, setLocalConcepts] = useState<Concept[] | null>(null);
  const a = post.analysis;
  const concepts = localConcepts ?? post.concepts ?? [];

  async function genConcepts() {
    setGenerating(true); setGenErr(null);
    try {
      const res = await fetch("/api/content/research/concepts", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ postId: post.id }),
      });
      const j = await res.json();
      if (!res.ok) { setGenErr(j.error || "Couldn't generate concepts."); return; }
      setLocalConcepts(j.concepts as Concept[]);
    } catch { setGenErr("Couldn't generate concepts — try again."); }
    finally { setGenerating(false); }
  }

  // Pre-fill concepts the moment the modal opens on an already-analyzed reel that doesn't
  // have them yet — so they're just sitting there ready to add, no click, no wait. Skipped
  // while analysis is running, since the durable analyze job bundles the concepts itself.
  useEffect(() => {
    if (a && !analyzing && concepts.length === 0 && !generating && !genErr) genConcepts();
    // Re-evaluates when analysis lands (e.g. a durable analyze finishes while the modal is open),
    // so concepts fill in even if the analyze job couldn't bundle them. Guards stop re-fires.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a, analyzing]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div className="w-full max-w-xl max-h-[85vh] flex flex-col rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] shadow-2xl fade-in" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--panel-2)] flex-shrink-0">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[var(--text)]">@{post.competitor_handle}</p>
            <p className="text-[10px] text-[var(--faint)] mt-0.5">{formatNumber(post.views)} views{post.outlier_score ? ` · ${post.outlier_score >= 10 ? Math.round(post.outlier_score) : post.outlier_score.toFixed(1)}x outlier` : ""}{post.brand_fit != null ? ` · ${post.brand_fit}% brand fit` : ""}</p>
          {post.brand_fit != null && post.brand_fit_reason && (
            <p className="text-[10px] text-[var(--dim)] mt-0.5 italic max-w-[280px] truncate">{post.brand_fit_reason}</p>
          )}
          </div>
          <button onClick={onClose} className="text-[var(--faint)] hover:text-[var(--text)] transition-colors"><X size={15} /></button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
          {/* Hook */}
          <div>
            <p className="text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1">Hook</p>
            <p className="text-sm text-[var(--muted)] leading-relaxed">{a?.hook || post.hook || "—"}</p>
          </div>
          {a ? ANALYSIS_SECTIONS.map(s => (a[s.key] ? (
            <div key={s.key}>
              <p className="text-[10px] uppercase tracking-wider mb-1" style={{ color: s.color }}>{s.label}</p>
              <p className="text-[13px] text-[var(--muted)] leading-relaxed">{a[s.key]}</p>
            </div>
          ) : null)) : analyzing ? (
            // Durable analysis in flight — safe to close the modal, it keeps running server-side.
            <div className="rounded-lg border border-dashed border-[#A855F7]/40 bg-[#A855F7]/5 p-4 text-center space-y-2">
              <p className="text-sm text-[var(--muted)] flex items-center justify-center gap-2"><Loader2 size={14} className="animate-spin text-[#A855F7]" /> Analyzing this video…</p>
              <p className="text-[11px] text-[var(--dim)]">Transcribing, deconstructing, and writing concepts (~30–60s). You can close this — it keeps running, and the reel updates when it&apos;s done.</p>
            </div>
          ) : (
            // No deep analysis yet — let Adam run it on demand for this specific reel.
            <div className="rounded-lg border border-dashed border-[var(--line)] p-4 text-center space-y-3">
              <p className="text-xs text-[var(--dim)] leading-relaxed">No deep analysis yet. Deconstruct this reel — its hook mechanism, retention, reward and script structure — so a new script can be modelled on it.</p>
              <button onClick={onAnalyze}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#A855F7] px-4 py-2 text-sm font-medium text-[var(--text)] hover:bg-[#9333EA] transition-colors">
                <Sparkles size={13} /> Analyze this video
              </button>
            </div>
          )}
          {/* Concepts — 3 ready-to-make ideas modelled on this reel's mechanics, for this brand.
              Only available once the reel is analyzed (the engine needs the deconstruction). */}
          {a && (
            <div className="rounded-[14px] border border-[var(--line)] bg-[var(--bg)] p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-semibold text-[var(--text)] flex items-center gap-1.5">
                  <Sparkles size={12} className="text-[var(--ember)]" /> Concepts you can make
                </p>
                {concepts.length > 0 && (
                  <button onClick={genConcepts} disabled={generating}
                    className="text-[10px] text-[var(--faint)] hover:text-[var(--dim)] disabled:opacity-50 flex items-center gap-1">
                    {generating ? <Loader2 size={10} className="animate-spin" /> : <RefreshCw size={10} />} Regenerate
                  </button>
                )}
              </div>

              {concepts.length === 0 ? (
                genErr ? (
                  <div className="text-center space-y-2.5 py-1">
                    <p className="text-[11px] text-[#EF4444]">{genErr}</p>
                    <button onClick={genConcepts} disabled={generating}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--blue)] px-4 py-2 text-sm font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] disabled:opacity-50 transition-colors">
                      {generating ? <><Loader2 size={13} className="animate-spin" /> Generating…</> : <><RefreshCw size={13} /> Try again</>}
                    </button>
                  </div>
                ) : (
                  // Auto-generating on open — show skeleton cards so the concepts feel "already there".
                  <div className="space-y-2">
                    <p className="text-[11px] text-[var(--dim)] flex items-center gap-1.5"><Loader2 size={12} className="animate-spin text-[var(--ember)]" /> Writing 3 concepts…</p>
                    {[0, 1, 2].map(i => (
                      <div key={i} className="rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)] p-3 space-y-2 animate-pulse">
                        <div className="h-3 w-2/3 rounded bg-[#1A1A1A]" />
                        <div className="h-2.5 w-full rounded bg-[var(--panel-2)]" />
                        <div className="h-2.5 w-5/6 rounded bg-[var(--panel-2)]" />
                      </div>
                    ))}
                  </div>
                )
              ) : (
                <div className="space-y-2">
                  {concepts.map((c, i) => {
                    const isOn = conceptAdded(c, i);
                    return (
                      <div key={i} className="rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)] p-3 space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <p className="text-[12px] font-semibold text-[var(--text)] leading-snug">{c.title}</p>
                          {isOn ? (
                            <span className="flex-shrink-0 flex items-center gap-1 rounded-md bg-[#22C55E]/10 border border-[#22C55E]/30 px-2 py-1 text-[10px] text-[#22C55E]"><Check size={9} /> Added</span>
                          ) : (
                            <button onClick={() => onAddConcept(c, i)}
                              className="flex-shrink-0 flex items-center gap-1 rounded-full bg-[var(--blue)]/10 border border-[var(--ember)]/20 px-2 py-1 text-[10px] text-[var(--ember)] hover:bg-[var(--blue)]/20 transition-colors">
                              <Plus size={9} /> Add to ideas
                            </button>
                          )}
                        </div>
                        {c.angle && <p className="text-[11px] text-[#aaa] leading-relaxed">{c.angle}</p>}
                        {c.hook && <p className="text-[11px] text-[var(--muted)] leading-relaxed"><span className="text-[var(--ember)]">Hook:</span> {c.hook}</p>}
                        {c.structure && <p className="text-[10px] text-[var(--dim)] leading-relaxed"><span className="text-[#F59E0B]">Structure:</span> {c.structure}</p>}
                        {c.why && <p className="text-[10px] text-[var(--faint)] italic leading-relaxed">{c.why}</p>}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {post.transcript && (
            <details className="group">
              <summary className="text-[10px] text-[var(--faint)] uppercase tracking-wider cursor-pointer hover:text-[var(--dim)]">Full transcript</summary>
              <p className="mt-2 text-[11px] text-[var(--dim)] leading-relaxed whitespace-pre-wrap max-h-48 overflow-y-auto rounded-lg border border-[var(--panel-2)] bg-[var(--bg)] p-3">{post.transcript}</p>
            </details>
          )}
        </div>
        <div className="flex gap-2 px-5 pb-5 pt-4 border-t border-[var(--panel-2)] flex-shrink-0">
          {added ? (
            <span className="flex-1 flex items-center justify-center gap-1.5 rounded-lg bg-[#22C55E]/10 border border-[#22C55E]/30 py-2 text-sm text-[#22C55E]"><Check size={13} /> Added to ideas</span>
          ) : (
            <button onClick={onAddIdea} className="flex-1 flex items-center justify-center gap-1.5 rounded-lg bg-[var(--blue)] py-2 text-sm font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] transition-colors">
              <Plus size={13} /> Add whole reel as 1 idea
            </button>
          )}
          {post.url && <a href={post.url} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-[var(--line)] px-4 py-2 text-sm text-[var(--faint)] hover:text-[var(--text)] transition-colors flex items-center"><ExternalLink size={13} /></a>}
        </div>
      </div>
    </div>
  );
}

export default function ResearchView() {
  const { client } = useClient();
  const [data, setData] = useState<ResearchData>({});
  const [competitors, setCompetitors] = useState<Competitor[]>([]);
  const [compPosts, setCompPosts] = useState<CompetitorPost[]>([]);
  const [hooks, setHooks] = useState<Hook[]>([]);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [ownContent, setOwnContent] = useState<OwnContent | null>(null);
  const [ownRefreshing, setOwnRefreshing] = useState(false);
  const [perfRefreshing, setPerfRefreshing] = useState(false);
  const [ownStatus, setOwnStatus] = useState<{ text: string; tone: "ok" | "warn" | "err" } | null>(null);
  const [patterns, setPatterns] = useState<StoredPatterns | null>(null);
  const [findingPatterns, setFindingPatterns] = useState(false);
  const [, setLoading] = useState(false);
  const scrapeCtx = useScrape();
  // Scrape now runs in an app-level provider so it survives navigation AND reload.
  const activeScrape = client ? scrapeCtx.jobs.find(j => j.meta?.accountId === client.id && j.state === "running") : undefined;
  const scraping = !!activeScrape;
  const scrapePhase = activeScrape?.phase ?? "";
  const [addOpen, setAddOpen] = useState(false);
  const [newHandle, setNewHandle] = useState("");
  const [addingCompetitor, setAddingCompetitor] = useState(false);
  const [newPlatform, setNewPlatform] = useState<"instagram"|"tiktok"|"youtube">("instagram");
  const [copiedHook, setCopiedHook] = useState<string | null>(null);
  const [pipelineKeys, setPipelineKeys] = useState<Set<string>>(new Set());
  // When adding, first ask talking-head vs b-roll; the stored callback runs the real add.
  const [typePicker, setTypePicker] = useState<null | ((t: "talking-head" | "b-roll") => void)>(null);

  // An item is "added" iff it currently matches something in the live pipeline (by source/title).
  // Purely content-based so REMOVING the card reverts the button (no sticky session flag).
  function isAdded(_sessionKey: string, ...matchValues: (string | null | undefined)[]) {
    return matchValues.some(v => v && pipelineKeys.has(v.trim().toLowerCase()));
  }
  const [idea, setIdea] = useState("");
  const [hookFilter, setHookFilter] = useState<"unsaved"|"saved">("unsaved");
  const [newFormat, setNewFormat] = useState("");
  const [addingFormat, setAddingFormat] = useState(false);
  const [genTopic, setGenTopic] = useState("");
  const [generatingHooks, setGeneratingHooks] = useState(false);
  // Store only the open reel's id — the modal's post is derived live from compPosts, so when a
  // durable analysis finishes and refreshes the data, the open modal updates in place. (Storing
  // the object would also re-open the modal on completion — the "popped up out of nowhere" bug.)
  const [analysisPostId, setAnalysisPostId] = useState<string | null>(null);
  const [compSort, setCompSort] = useState<"outlier"|"fit">("outlier");
  // The tab used to dump six stacked sections on open. Split the same content into
  // three focused views so the first screen is one thing, not everything at once.
  const [subTab, setSubTab] = useState<"inspiration" | "content" | "hooks">("inspiration");
  const analyzeCtx = useAnalyze();
  // Reels with a durable analysis currently running (survives modal close + navigation).
  const analyzingIds = new Set(
    analyzeCtx.jobs.filter(j => j.state === "running").map(j => j.meta?.postId).filter(Boolean) as string[]
  );

  const loadAll = useCallback(async () => {
    if (!client) return;
    // Guard against the client-switch race: capture the id we're loading for and
    // drop the response if the user has since switched clients, so client A's data
    // never renders (or gets edited) under client B's header.
    const loadingFor = client.id;
    setLoading(true);
    try {
      const [research, comps, hooksData, topicsData, pipelineCards, own, pat] = await Promise.all([
        fetchJson<ResearchData>(`/api/content/research?account_id=${client.id}`).catch(() => ({} as ResearchData)),
        fetchJson<{ competitors?: Competitor[]; posts?: CompetitorPost[] }>(`/api/content/competitors?account_id=${client.id}`).catch(() => ({ competitors: [], posts: [] })),
        fetchArray<Hook>(`/api/content/hooks?account_id=${client.id}`).catch(() => []),
        fetchArray<Topic>(`/api/content/trending?account_id=${client.id}`).catch(() => []),
        fetchArray<{ title?: string; notes?: string }>(`/api/content/pipeline?account_id=${client.id}`).catch(() => []),
        fetchJson<OwnContent & { error?: string }>(`/api/content/research/own?account_id=${client.id}`).catch(() => null),
        fetchJson<StoredPatterns>(`/api/content/research/own/patterns?account_id=${client.id}`).catch(() => null),
      ]);
      // Client switched mid-load — discard this stale response.
      if (loadingFor !== client.id) return;
      setData(research);
      setCompetitors(comps.competitors ?? []);
      setCompPosts(comps.posts ?? []);
      setHooks(hooksData);
      setTopics(topicsData);
      setOwnContent(own && !own.error ? own : null);
      // Surface a quiet status on load too (e.g. "run the migration") so the
      // section is never just blank with no explanation.
      if (own && !own.error && own.status && own.status !== "ok" && own.message) {
        setOwnStatus({ text: own.message, tone: "warn" });
      }
      setPatterns(pat && pat.patterns ? pat : null);

      // Build a content-based set of what's already in the pipeline so "Added"
      // survives tab changes, reloads, and re-scrapes (matched on source/title).
      const inPipeline = new Set<string>();
      for (const card of (pipelineCards as { title?: string; notes?: string }[])) {
        if (card.title) inPipeline.add(card.title.trim().toLowerCase());
        try {
          const n = JSON.parse(card.notes ?? "{}") as { source?: string; conceptBrief?: string; conceptHook?: string };
          // Only a WHOLE-REEL idea card marks the reel itself as "Added". Concept cards
          // share the reel's source URL but must NOT flip the whole-reel button — otherwise
          // adding a single concept falsely shows the entire reel as already added. (Concept
          // badges still work: they match on the concept title, which we always add above.)
          const isConcept = !!n.conceptBrief || !!n.conceptHook;
          if (n.source && !isConcept) inPipeline.add(n.source.trim().toLowerCase());
        } catch {}
      }
      setPipelineKeys(inPipeline);
    } finally { setLoading(false); }
  }, [client]);

  useEffect(() => { loadAll(); }, [loadAll]);

  function scrape() {
    if (!client) return;
    scrapeCtx.start({ accountId: client.id, clientName: client.name });
  }

  // Force a full back-catalogue re-pull of ONE inspiration account (refreshes view
  // counts on its older reels). First-ever scan is already deep automatically — this
  // is the manual override for accounts we've already scanned.
  function deepRescanCompetitor(handle: string) {
    if (!client || scraping) return;
    scrapeCtx.start({ accountId: client.id, clientName: client.name, deepHandle: handle });
  }

  // One button: refresh competitor research AND my own content together. Both are INCREMENTAL
  // by default (competitors via scrape_state, own via deep-once-then-incremental + shortcode
  // dedup), so nothing is re-scraped wholesale — same cost rules as the two separate buttons.
  function refreshAll() {
    if (!client) return;
    if (!scraping) scrape();
    refreshOwn(false); // self-guards against re-entry; deep-once only on the very first own scan
    refreshPerformance(); // refresh the cross-platform IG/TT/YT cards (research_cache)
  }

  // Refresh the "Your performance" cross-platform cards (followers, avg views per
  // platform) — these come from research_cache and were never updated by Refresh all.
  async function refreshPerformance() {
    if (!client || perfRefreshing) return;
    setPerfRefreshing(true);
    try {
      const res = await fetch("/api/content/research", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ account_id: client.id }),
      }).then(r => r.json());
      if (res && !res.error) {
        const fresh: ResearchData = {};
        for (const [k, v] of Object.entries(res)) if (v) fresh[k] = v as PlatformStats;
        setData(prev => ({ ...prev, ...fresh }));
      }
    } catch { /* leave existing data in place */ } finally { setPerfRefreshing(false); }
  }

  // Pull own reels (deep on first run / Deep re-scan, else incremental). Plain
  // awaited POST — it's a single account, so a durable job is overkill.
  async function refreshOwn(deep: boolean) {
    if (!client || ownRefreshing || findingPatterns) return;
    setOwnRefreshing(true);
    setOwnStatus({ text: "Pulling your reels from Instagram… (first scan can take up to a minute)", tone: "ok" });
    try {
      const res = await fetch("/api/content/research/own", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ account_id: client.id, deep }),
      }).then(r => r.json()).catch(() => ({ error: "Request failed — is the dev server running?" }));
      if (res?.error) {
        setOwnStatus({ text: res.error, tone: "err" });
      } else {
        setOwnContent(res);
        setOwnStatus({ text: res.message ?? "Done.", tone: res.status === "ok" ? "ok" : "warn" });
      }
    } finally { setOwnRefreshing(false); }
  }

  // Deconstruct your top reels + synthesize winning patterns. Reads the durable
  // SSE stream so the status line shows live progress; the job finishes server-side
  // even if you navigate away, so patterns land regardless.
  async function findPatterns() {
    if (!client || ownRefreshing || findingPatterns) return;
    setFindingPatterns(true);
    setOwnStatus({ text: "Analyzing your top reels…", tone: "ok" });
    try {
      const res = await fetch("/api/content/research/own/patterns", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ account_id: client.id }),
      });
      if (!res.body) throw new Error("no stream");
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let got: WinningPatternsData | null = null;
      let doneText: { text: string; tone: "ok" | "warn" | "err" } | null = null;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.split("\n").find(l => l.startsWith("data:"));
          if (!line) continue;
          try {
            const ev = JSON.parse(line.slice(5).trim());
            if (ev.type === "phase") setOwnStatus({ text: ev.text, tone: "ok" });
            else if (ev.type === "patterns") got = ev.patterns;
            else if (ev.type === "done") doneText = { text: "Winning patterns updated.", tone: "ok" };
            else if (ev.type === "error") doneText = { text: ev.message || "Analysis failed.", tone: "err" };
          } catch {}
        }
      }
      if (got) setPatterns({ patterns: got, source_count: 0, generated_at: new Date().toISOString() });
      // Reload the stored row (authoritative — fills source_count, and covers a missed raw event).
      const stored = await fetch(`/api/content/research/own/patterns?account_id=${client.id}`).then(r => r.json()).catch(() => null);
      if (stored && stored.patterns) setPatterns(stored);
      setOwnStatus(doneText ?? (got || stored?.patterns ? { text: "Winning patterns updated.", tone: "ok" } : { text: "Not enough analyzed reels yet — need at least 3.", tone: "warn" }));
    } catch {
      setOwnStatus({ text: "Couldn't run analysis — is the dev server running?", tone: "err" });
    } finally { setFindingPatterns(false); }
  }

  // Reload research data whenever a scrape for this client finishes (covers both the
  // live run and a run that completed server-side while we were on another tab / reloaded).
  const completedScrapes = client
    ? scrapeCtx.jobs.filter(j => j.meta?.accountId === client.id && j.state !== "running").length
    : 0;
  const prevCompleted = useRef(completedScrapes);
  useEffect(() => {
    if (completedScrapes > prevCompleted.current) loadAll();
    prevCompleted.current = completedScrapes;
  }, [completedScrapes, loadAll]);

  // Same for durable per-reel analyses — when one finishes (even after the modal was closed or
  // the page reloaded), refresh so the reel shows its new analysis + concepts. We only refresh
  // data here; we never re-open the modal, so a finished analysis won't pop a window open.
  const completedAnalyses = analyzeCtx.jobs.filter(j => j.state !== "running").length;
  const prevAnalyses = useRef(completedAnalyses);
  useEffect(() => {
    if (completedAnalyses > prevAnalyses.current) loadAll();
    prevAnalyses.current = completedAnalyses;
  }, [completedAnalyses, loadAll]);

  async function addCompetitor() {
    // Guard re-entry (Enter fires alongside the button; each add costs a paid deep scrape).
    if (!client || addingCompetitor) return;
    const handle = normalizeHandle(newHandle);
    if (!handle) return;
    setAddingCompetitor(true);
    try {
      const c = await fetchJson<Competitor>("/api/content/competitors", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ account_id: client.id, platform: newPlatform, handle }),
      });
      // Only add a real row — a failed insert used to push null into the chip list and crash.
      if (c && c.id) setCompetitors(prev => [...prev, c]);
      setNewHandle(""); setAddOpen(false);
      // Auto deep-scan ONLY the new account (deepHandle scopes the scrape to it, so we
      // don't re-pull the others). Its first scan is deep; every Refresh after is incremental.
      if (c && c.id) scrapeCtx.start({ accountId: client.id, clientName: client.name, deepHandle: handle });
    } catch {
      setOwnStatus({ text: "Couldn't add that account — try again.", tone: "err" });
    } finally { setAddingCompetitor(false); }
  }

  async function removeCompetitor(id: string) {
    const prev = competitors;
    setCompetitors(cs => cs.filter(c => c.id !== id));
    try {
      await fetchJson("/api/content/competitors", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
    } catch { setCompetitors(prev); } // roll back a failed delete instead of lying
  }

  async function addToIdeas(opts: {
    title: string; source: string; sourceType: "url" | "text" | "topic"; key?: string;
    analysis?: VideoAnalysis | null; transcript?: string | null; thumbnail?: string | null;
    concept?: Concept | null; videoType?: "talking-head" | "b-roll";
  }) {
    if (!client) return;
    // "Added" is purely content-based — matched against the LIVE pipeline on reload — so removing
    // the card in the Pipeline tab reverts this button. Optimistically insert the SAME keys the
    // reload builds (loadAll): title always; source only for whole-reel ideas (a concept shares
    // the reel's URL and must not flip the whole-reel button to Added).
    setPipelineKeys(prev => {
      const n = new Set(prev);
      n.add(opts.title.trim().toLowerCase());
      if (!opts.concept) n.add(opts.source.trim().toLowerCase());
      return n;
    });
    const notes: Record<string, unknown> = {
      type: opts.videoType ?? "talking-head",
      source: opts.source, sourceType: opts.sourceType,
      format: "short-form", length: "60s", cta: "Follow for more",
    };
    // Carry the viral deconstruction onto the idea card so the script generator can model on it
    if (opts.analysis) notes.sourceAnalysis = analysisToMarkdown(opts.analysis);
    if (opts.transcript) notes.sourceTranscript = opts.transcript;
    if (opts.sourceType === "url") notes.sourceUrl = opts.source;
    if (opts.thumbnail) notes.sourceThumbnail = opts.thumbnail;
    // A chosen concept becomes the script's brief — the generator builds THIS, not the raw reel.
    if (opts.concept) { notes.conceptBrief = conceptToMarkdown(opts.concept); notes.conceptHook = opts.concept.hook; }
    try {
      await fetchJson("/api/content/pipeline", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          account_id: client.id,
          title: opts.title.slice(0, 90),
          stage: "ideas",
          notes: JSON.stringify(notes),
        }),
      });
    } catch {
      // Roll back the optimistic "Added" so the button doesn't lie about a card that
      // was never created (a reload would drop it anyway; this is instant).
      setPipelineKeys(prev => {
        const n = new Set(prev);
        n.delete(opts.title.trim().toLowerCase());
        if (!opts.concept) n.delete(opts.source.trim().toLowerCase());
        return n;
      });
      setOwnStatus({ text: "Couldn't add to pipeline — try again.", tone: "err" });
    }
  }

  function copyHook(h: Hook) {
    navigator.clipboard.writeText(h.text);
    setCopiedHook(h.id); setTimeout(() => setCopiedHook(null), 1500);
  }

  // Add a hook FORMAT (template) by hand — Adam-supplied, adapted per video later.
  async function addFormat() {
    const text = newFormat.trim();
    if (!text || !client) return;
    setAddingFormat(true);
    try {
      await fetch("/api/content/hooks", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ account_id: client.id, text, source: "format" }),
      });
      setNewFormat("");
      setHookFilter("saved"); // hand-added formats go straight to the Saved library
      await loadAll();
    } finally { setAddingFormat(false); }
  }

  // Generate net-new hook ideas from the winners + formats (optionally for a topic).
  async function generateHookIdeas() {
    // Guard re-entry — Enter fires alongside the button; each run is a paid LLM call.
    if (!client || generatingHooks) return;
    setGeneratingHooks(true);
    try {
      await fetch("/api/content/hooks/generate", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ account_id: client.id, client_name: client.name, topic: genTopic.trim() }),
      });
      setGenTopic("");
      setHookFilter("unsaved"); // AI ideas land Unsaved for review
      await loadAll();
    } finally { setGeneratingHooks(false); }
  }

  async function deleteHook(id: string) {
    const prev = hooks;
    setHooks(hs => hs.filter(h => h.id !== id));
    try { await fetchJson(`/api/content/hooks?id=${id}`, { method: "DELETE" }); }
    catch { setHooks(prev); } // restore the hook if the delete didn't land
  }

  // Curation: move a hook into the Saved library (or back to Unsaved).
  async function setHookSaved(id: string, saved: boolean) {
    const prev = hooks;
    setHooks(hs => hs.map(h => h.id === id ? { ...h, saved } : h));
    try {
      await fetchJson("/api/content/hooks", {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, saved }),
      });
    } catch { setHooks(prev); } // revert the toggle on failure
  }

  const [savingIdea, setSavingIdea] = useState(false);
  async function saveIdea() {
    // Guard re-entry — Cmd+Enter fires alongside the button and would double-add.
    if (!idea.trim() || !client || savingIdea) return;
    setSavingIdea(true);
    try {
      await addToIdeas({ title: idea.trim(), source: idea.trim(), sourceType: "text" });
      setIdea("");
    } finally { setSavingIdea(false); }
  }

  // The reel shown in the modal — derived live from compPosts so it reflects refreshes.
  const analysisPost = analysisPostId ? compPosts.find(p => p.id === analysisPostId) ?? null : null;

  // Rank by view-outlier (default — overperformance vs audience) or by brand fit.
  const anyFit = compPosts.some(p => p.brand_fit != null);
  const rankedCompPosts = [...compPosts].sort((a, b) =>
    compSort === "fit"
      ? (b.brand_fit ?? -1) - (a.brand_fit ?? -1) || (b.outlier_score ?? 0) - (a.outlier_score ?? 0)
      : (b.outlier_score ?? 0) - (a.outlier_score ?? 0) || (b.views ?? 0) - (a.views ?? 0)
  );
  const topCompPosts = rankedCompPosts;   // show every scraped reel — browse the full pool
  const filteredHooks = hooks.filter(h => (hookFilter === "saved" ? !!h.saved : !h.saved));
  const unsavedCount = hooks.filter(h => !h.saved).length;
  const savedCount = hooks.filter(h => !!h.saved).length;

  if (!client) return <div className="fade-in flex items-center justify-center h-48"><p className="text-[var(--faint)] text-sm">Select a client.</p></div>;

  return (
    <div className="fade-in space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-[var(--text)]">Research</h2>
          <p className="text-[11px] text-[var(--faint)] mt-0.5">{client.name} · {competitors.length} inspiration accounts</p>
        </div>
        <button onClick={refreshAll} disabled={scraping || ownRefreshing || perfRefreshing}
          title="Refresh competitor research + your own content + cross-platform stats (incremental — won't re-scrape everything)"
          className="flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-1.5 text-xs text-[var(--dim)] hover:border-[var(--ember)] hover:text-[var(--text)] transition-colors disabled:opacity-50">
          <RefreshCw size={12} className={(scraping || ownRefreshing || perfRefreshing) ? "animate-spin" : ""} />
          {(scraping || ownRefreshing || perfRefreshing) ? "Refreshing…" : "↻ Refresh all"}
        </button>
      </div>

      {scraping && scrapePhase && (
        <div className="rounded-lg border border-[var(--ember)]/20 bg-[var(--blue)]/5 px-4 py-2 flex items-center gap-2">
          <Loader2 size={12} className="animate-spin text-[var(--ember)]" />
          <p className="text-xs text-[var(--ember)]">{scrapePhase}</p>
        </div>
      )}

      {/* Sub-tabs — one focused view at a time instead of six stacked sections */}
      <div className="flex gap-1 border-b border-[var(--panel-2)] -mt-1">
        {([
          ["inspiration", "Inspiration", competitors.length],
          ["content", "My content", null],
          ["hooks", "Hooks", unsavedCount || null],
        ] as const).map(([key, label, badge]) => (
          <button key={key} onClick={() => setSubTab(key)}
            className={`relative px-3 py-2 text-xs font-medium transition-colors ${subTab === key ? "text-[var(--ember)]" : "text-[var(--faint)] hover:text-[var(--dim)]"}`}>
            {label}
            {badge ? <span className="ml-1.5 text-[10px] text-[var(--faint)]">{badge}</span> : null}
            {subTab === key && <span className="absolute inset-x-0 -bottom-px h-0.5 bg-[var(--blue)]" />}
          </button>
        ))}
      </div>

      {/* ── MY CONTENT ─────────────────────────────────────────────────────────── */}
      {subTab === "content" && <>
      {/* 1. Your content — true all-time top reels (scraped once, ranked by views) */}
      <OwnContentSection data={ownContent} busy={ownRefreshing || findingPatterns} status={ownStatus}
        patterns={patterns} addedSet={pipelineKeys}
        onFindPatterns={findPatterns}
        onAddIdea={(text) => addToIdeas({ title: text, source: text, sourceType: "topic", key: `wp:${text}` })} />

      {/* 2. Your performance — cross-platform follower/views snapshot + recent-post graph */}
      <div>
        <p className="text-[11px] font-medium text-[var(--faint)] uppercase tracking-wider mb-3">Your performance</p>
        <div className="grid grid-cols-3 gap-3 mb-3">
          {(["instagram","tiktok","youtube"] as const).map(p => <PlatformCard key={p} stats={data[p]} />)}
        </div>
        <RecentPerformance posts={ownContent?.topPosts ?? []} />
      </div>
      </>}

      {/* ── INSPIRATION ────────────────────────────────────────────────────────── */}
      {subTab === "inspiration" && <>
      {/* Trending topics */}
      <div>
        <p className="text-[11px] font-medium text-[var(--faint)] uppercase tracking-wider mb-3 flex items-center gap-2">
          <TrendingUp size={12} className="text-[#F59E0B]" /> Trending topics
        </p>
        {topics.length === 0 ? (
          <div className="rounded-[14px] border border-dashed border-[var(--panel-2)] p-6 text-center">
            <p className="text-xs text-[var(--faint)]">Refresh research to generate trending topics from your inspiration accounts.</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {topics.map(t => (
              <div key={t.id} className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] p-3 flex items-start gap-3">
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-[var(--muted)]">{t.topic}</p>
                  {t.hook_angle && <p className="text-[10px] text-[var(--faint)] mt-0.5">{t.hook_angle}</p>}
                  <span className={`inline-block mt-1.5 text-[9px] rounded px-1.5 py-0.5 ${t.rating === "High" ? "bg-[#22C55E]/10 text-[#22C55E]" : "bg-[#F59E0B]/10 text-[#F59E0B]"}`}>{t.rating} potential</span>
                </div>
                {isAdded(`topic-${t.id}`, t.topic) ? (
                  <span className="flex items-center gap-1 rounded-md bg-[#22C55E]/10 border border-[#22C55E]/30 px-2 py-1 text-[10px] text-[#22C55E] flex-shrink-0">
                    <Check size={9} /> Added
                  </span>
                ) : (
                  <button onClick={() => addToIdeas({ title: t.topic, source: t.topic + (t.hook_angle ? ` — ${t.hook_angle}` : ""), sourceType: "topic", key: `topic-${t.id}` })}
                    className="flex items-center gap-1 rounded-full bg-[var(--blue)]/10 border border-[var(--ember)]/20 px-2 py-1 text-[10px] text-[var(--ember)] hover:bg-[var(--blue)]/20 transition-colors flex-shrink-0">
                    <Plus size={9} /> Idea
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      </>}

      {/* ── HOOKS ──────────────────────────────────────────────────────────────── */}
      {subTab === "hooks" && (
      /* Hook library + Quick capture */
      <div className="grid grid-cols-[1fr_280px] gap-5">
        {/* Hook library */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <p className="text-[11px] font-medium text-[var(--faint)] uppercase tracking-wider flex items-center gap-2">
              <Quote size={12} className="text-[#22C55E]" /> Hook library
            </p>
            <div className="flex gap-1">
              {([["unsaved", unsavedCount], ["saved", savedCount]] as const).map(([f, n]) => (
                <button key={f} onClick={() => setHookFilter(f)}
                  className={`rounded px-2 py-0.5 text-[10px] capitalize ${hookFilter === f ? "bg-[var(--blue)]/10 text-[var(--ember)]" : "text-[var(--faint)] hover:text-[var(--dim)]"}`}>{f} {n > 0 && <span className="opacity-60">{n}</span>}</button>
              ))}
            </div>
          </div>

          {/* Add a hook format (template) + generate new ideas from the library */}
          <div className="mb-3 flex flex-col gap-1.5">
            <div className="flex gap-1.5">
              <input value={newFormat} onChange={e => setNewFormat(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") addFormat(); }}
                placeholder="Add a hook format — e.g. “I'd do anything for X, but never Y”"
                className="flex-1 rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)] px-3 py-1.5 text-[11px] text-[var(--muted)] placeholder:text-[var(--faint)] outline-none focus:border-[#F59E0B]/40" />
              <button onClick={addFormat} disabled={addingFormat || !newFormat.trim()}
                className="flex items-center gap-1 rounded-lg border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-2.5 text-[11px] text-[#F59E0B] hover:bg-[#F59E0B]/20 disabled:opacity-40">
                {addingFormat ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />} Format
              </button>
            </div>
            <div className="flex gap-1.5">
              <input value={genTopic} onChange={e => setGenTopic(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") generateHookIdeas(); }}
                placeholder="Generate new hook ideas — topic (optional)"
                className="flex-1 rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)] px-3 py-1.5 text-[11px] text-[var(--muted)] placeholder:text-[var(--faint)] outline-none focus:border-[#22C55E]/40" />
              <button onClick={generateHookIdeas} disabled={generatingHooks}
                className="flex items-center gap-1 rounded-lg border border-[#22C55E]/30 bg-[#22C55E]/10 px-2.5 text-[11px] text-[#22C55E] hover:bg-[#22C55E]/20 disabled:opacity-40">
                {generatingHooks ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />} Generate
              </button>
            </div>
          </div>

          {filteredHooks.length === 0 ? (
            <div className="rounded-[14px] border border-dashed border-[var(--panel-2)] p-6 text-center">
              <p className="text-xs text-[var(--faint)]">{hookFilter === "saved"
                ? "No saved hooks yet — review Unsaved and save the ones that fit."
                : "No new hooks to review. Refresh research to pull more, or add a format above."}</p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {filteredHooks.slice(0, 40).map(h => {
                const tag = HOOK_TAG[h.source] ?? { label: h.source, color: "var(--dim)" };
                const label = h.source === "competitor" && h.handle ? `@${h.handle}` : tag.label;
                return (
                  <div key={h.id} className="group flex items-center gap-2 rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)] px-3 py-2">
                    <span className="text-[9px] rounded px-1.5 py-0.5 flex-shrink-0"
                      style={{ color: tag.color, background: `${tag.color}1A` }}>{label}</span>
                    <p className="text-[11px] text-[var(--muted)] flex-1 truncate">{h.text}</p>
                    {h.views != null && <span className="text-[10px] text-[var(--faint)] flex-shrink-0">{formatNumber(h.views)}</span>}
                    {h.saved ? (
                      <button onClick={() => setHookSaved(h.id, false)} title="Move back to Unsaved"
                        className="flex items-center gap-1 rounded-md border border-[var(--panel-2)] px-1.5 py-0.5 text-[10px] text-[#22C55E] hover:bg-[#22C55E]/10 flex-shrink-0">
                        <Check size={10} /> Saved
                      </button>
                    ) : (
                      <button onClick={() => setHookSaved(h.id, true)} title="Save to library"
                        className="flex items-center gap-1 rounded-md bg-[#22C55E]/10 border border-[#22C55E]/20 px-1.5 py-0.5 text-[10px] text-[#22C55E] hover:bg-[#22C55E]/20 flex-shrink-0">
                        <Plus size={10} /> Save
                      </button>
                    )}
                    <button onClick={() => copyHook(h)} className="text-[var(--faint)] hover:text-[var(--muted)] flex-shrink-0">
                      {copiedHook === h.id ? <Check size={11} className="text-[#22C55E]" /> : <Copy size={11} />}
                    </button>
                    <button onClick={() => deleteHook(h.id)} title="Remove" className="text-[var(--faint)] hover:text-[#EF4444] flex-shrink-0">
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Quick capture */}
        <div>
          <p className="text-[11px] font-medium text-[var(--faint)] uppercase tracking-wider mb-3">Quick capture</p>
          <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] p-3 space-y-2">
            <textarea value={idea} onChange={e => setIdea(e.target.value)} placeholder="Drop an idea, hook, or topic…" rows={4}
              className="w-full bg-transparent text-xs text-[var(--muted)] placeholder:text-[var(--faint)] resize-none focus:outline-none"
              onKeyDown={e => { if (e.key === "Enter" && e.metaKey) saveIdea(); }} />
            <button onClick={saveIdea} disabled={!idea.trim() || savingIdea}
              className="flex w-full items-center justify-center gap-1.5 rounded-full bg-[var(--blue)]/10 border border-[var(--ember)]/20 py-1.5 text-xs text-[var(--ember)] hover:bg-[var(--blue)]/20 disabled:opacity-40 transition-colors">
              <Plus size={11} /> Add to pipeline
            </button>
          </div>
        </div>
      </div>
      )}

      {/* ── INSPIRATION (accounts + reels grid) ────────────────────────────────── */}
      {subTab === "inspiration" && (
      /* Inspiration accounts */
      <div>
        <div className="flex items-center justify-between mb-3">
          <p className="text-[11px] font-medium text-[var(--faint)] uppercase tracking-wider flex items-center gap-2">
            <Users size={12} className="text-[#A855F7]" /> Inspiration accounts
          </p>
          <button onClick={() => setAddOpen(v => !v)} className="text-[10px] text-[var(--ember)] hover:underline">+ Add account</button>
        </div>

        {addOpen && (
          <div className="rounded-[14px] border border-[var(--ember)]/30 bg-[var(--panel-2)] p-3 mb-2 flex items-center gap-2">
            <div className="flex gap-1">
              {(["instagram","tiktok","youtube"] as const).map(p => (
                <button key={p} onClick={() => setNewPlatform(p)}
                  className={`rounded px-2 py-1 text-[10px] capitalize ${newPlatform === p ? "bg-[var(--blue)]/10 text-[var(--ember)]" : "text-[var(--faint)]"}`}>{p}</button>
              ))}
            </div>
            <input value={newHandle} onChange={e => setNewHandle(e.target.value)} placeholder="@handle"
              onKeyDown={e => e.key === "Enter" && addCompetitor()}
              className="flex-1 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-1.5 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
            <button onClick={addCompetitor} disabled={addingCompetitor || !newHandle.trim()}
              className="rounded-full bg-[var(--blue)] px-3 py-1.5 text-xs font-medium text-[var(--ink-on-blue)] disabled:opacity-40 flex items-center gap-1">
              {addingCompetitor && <Loader2 size={11} className="animate-spin" />}Add
            </button>
          </div>
        )}

        {/* Account chips */}
        {competitors.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-3">
            {competitors.map(c => {
              const cfg = PCFG[c.platform as keyof typeof PCFG];
              return (
                <div key={c.id} className="group flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-2 py-1">
                  <span className={cfg?.text}>{cfg && <cfg.icon size={11} />}</span>
                  <span className="text-[11px] text-[var(--muted)]">@{c.handle}</span>
                  <button onClick={() => deepRescanCompetitor(c.handle)} disabled={scraping}
                    title="Deep re-scan — re-pull this account's full history to refresh view counts"
                    className="text-[var(--faint)] hover:text-[var(--ember)] opacity-0 group-hover:opacity-100 disabled:opacity-30 disabled:hover:text-[var(--faint)]"><RefreshCw size={10} /></button>
                  <button onClick={() => removeCompetitor(c.id)} className="text-[var(--faint)] hover:text-[#EF4444] opacity-0 group-hover:opacity-100"><X size={10} /></button>
                </div>
              );
            })}
          </div>
        )}

        {/* Count + ranking control */}
        {compPosts.length > 0 && (
          <div className="flex items-center justify-between mb-2">
            <p className="text-[10px] text-[var(--faint)]">
              {compPosts.length} scraped reels · ranked by {compSort === "fit" ? "brand fit" : "view outlier"}
            </p>
            <div className="flex items-center gap-1">
              <button onClick={() => setCompSort("outlier")}
                className={`rounded px-2 py-0.5 text-[10px] ${compSort === "outlier" ? "bg-[var(--blue)]/10 text-[var(--ember)]" : "text-[var(--faint)] hover:text-[var(--dim)]"}`}>Outlier</button>
              <button onClick={() => setCompSort("fit")}
                title={anyFit ? "Rank by brand fit" : "Refresh research to score brand fit"}
                className={`rounded px-2 py-0.5 text-[10px] ${compSort === "fit" ? "bg-[#22C55E]/10 text-[#22C55E]" : "text-[var(--faint)] hover:text-[var(--dim)]"}`}>Brand fit</button>
            </div>
          </div>
        )}

        {/* Top performing competitor reels — thumbnail grid */}
        {topCompPosts.length === 0 ? (
          <div className="rounded-[14px] border border-dashed border-[var(--panel-2)] p-6 text-center">
            <p className="text-xs text-[var(--faint)]">{competitors.length === 0 ? "Add inspiration accounts, then refresh research." : "Refresh research to pull their top posts."}</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {topCompPosts.map(p => {
              const cfg = PCFG[p.platform as keyof typeof PCFG];
              const added = isAdded(`post-${p.id}`, p.url, p.hook || p.caption);
              const hasAnalysis = !!(p.analysis && (p.analysis.hookMechanism || p.analysis.retention || p.analysis.reward));
              const ideaPayload = {
                title: p.hook || p.caption || "Competitor reel",
                source: p.url || p.hook || p.caption || "",
                sourceType: (p.url ? "url" : "text") as "url" | "text",
                key: `post-${p.id}`,
                analysis: p.analysis, transcript: p.transcript, thumbnail: p.thumbnail,
              };
              return (
                <div key={p.id} className="group rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] overflow-hidden flex flex-col">
                  {/* Thumbnail (proxied — IG/TikTok CDNs block hotlinked <img>). Play icon shows
                      behind, revealed if the image is missing or fails to load. Click → open the
                      analysis + concepts modal. */}
                  <div onClick={() => setAnalysisPostId(p.id)}
                    className="group/thumb relative aspect-[9/16] bg-[var(--bg)] overflow-hidden cursor-pointer ring-0 ring-inset ring-[var(--ember)]/0 hover:ring-2 hover:ring-[var(--ember)]/60 transition-[box-shadow]">
                    <div className="absolute inset-0 flex items-center justify-center text-[var(--line)]"><Play size={28} /></div>
                    {p.thumbnail && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={`/api/content/img?url=${encodeURIComponent(p.thumbnail)}`} alt="" loading="lazy"
                        className="absolute inset-0 h-full w-full object-cover"
                        onError={e => { e.currentTarget.style.display = "none"; }} />
                    )}
                    <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/80 to-transparent" />
                    <div className="absolute top-2 left-2 flex items-center gap-1.5">
                      <span className={`flex h-5 w-5 items-center justify-center rounded ${cfg?.bg ?? ""} ${cfg?.text ?? "text-[var(--dim)]"}`}>{cfg && <cfg.icon size={11} />}</span>
                      <span className="text-[10px] text-[var(--text)]/90 font-medium drop-shadow">@{p.competitor_handle}</span>
                    </div>
                    {p.outlier_score != null && (
                      <span className={`absolute top-2 right-2 text-[10px] font-bold rounded px-1.5 py-0.5 ${p.outlier_score >= 5 ? "bg-[#22C55E] text-black" : p.outlier_score >= 2 ? "bg-[#F59E0B] text-black" : "bg-black/60 text-[var(--text)]"}`}>
                        {p.outlier_score >= 10 ? Math.round(p.outlier_score) : p.outlier_score.toFixed(1)}x
                      </span>
                    )}
                    {analyzingIds.has(p.id) && (
                      <span className="absolute inset-x-2 top-9 flex items-center justify-center gap-1.5 rounded-md bg-[#A855F7]/90 py-1 text-[10px] font-medium text-[var(--text)]">
                        <Loader2 size={10} className="animate-spin" /> Analyzing…
                      </span>
                    )}
                    <div className="absolute bottom-2 left-2 right-2 flex items-end justify-between">
                      {/* Instagram returns views only ~60% of the time; show likes when it doesn't. */}
                      <span className="text-xs font-bold text-[var(--text)] drop-shadow">{p.views && p.views > 0 ? `${formatNumber(p.views)} views` : `${formatNumber(p.likes ?? 0)} likes`}</span>
                      {p.url && <a href={p.url} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="text-[var(--text)]/70 hover:text-[var(--text)]"><ExternalLink size={12} /></a>}
                    </div>
                  </div>
                  {/* Hook + actions */}
                  <div className="p-2.5 flex flex-col gap-2 flex-1">
                    {p.brand_fit != null ? (
                      <span title={p.brand_fit_reason ?? ""}
                        className={`self-start text-[9px] font-bold rounded px-1.5 py-0.5 ${p.brand_fit >= 70 ? "bg-[#22C55E]/15 text-[#22C55E]" : p.brand_fit >= 40 ? "bg-[#F59E0B]/15 text-[#F59E0B]" : "bg-[#EF4444]/15 text-[#EF4444]"}`}>
                        {p.brand_fit}% brand fit
                      </span>
                    ) : (
                      <span className="self-start text-[9px] font-medium rounded px-1.5 py-0.5 bg-[#1A1A1A] text-[var(--faint)]" title="Refresh research to score brand fit">fit — refresh</span>
                    )}
                    <p className="text-[11px] text-[var(--muted)] leading-snug line-clamp-3 flex-1">{p.hook || p.caption || "—"}</p>
                    <div className="flex gap-1.5">
                      <button onClick={() => setAnalysisPostId(p.id)}
                        className="flex items-center gap-1 rounded-md border border-[var(--line)] px-2 py-1 text-[10px] text-[var(--dim)] hover:text-[var(--text)] hover:border-[#A855F7]/50 transition-colors">
                        {analyzingIds.has(p.id)
                          ? <><Loader2 size={9} className="animate-spin text-[#A855F7]" /> Analyzing</>
                          : <><Sparkles size={9} className={hasAnalysis ? "text-[#A855F7]" : "text-[var(--faint)]"} /> Analysis</>}
                      </button>
                      {added ? (
                        <span className="flex-1 flex items-center justify-center gap-1 rounded-md bg-[#22C55E]/10 border border-[#22C55E]/30 px-2 py-1 text-[10px] text-[#22C55E]"><Check size={9} /> Added</span>
                      ) : (
                        <button onClick={() => setTypePicker(() => (t: "talking-head" | "b-roll") => addToIdeas({ ...ideaPayload, videoType: t }))}
                          className="flex-1 flex items-center justify-center gap-1 rounded-full bg-[var(--blue)]/10 border border-[var(--ember)]/20 px-2 py-1 text-[10px] text-[var(--ember)] hover:bg-[var(--blue)]/20 transition-colors">
                          <Plus size={9} /> Idea
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      )}

      {analysisPost && (
        <AnalysisModal
          post={analysisPost}
          analyzing={analyzingIds.has(analysisPost.id)}
          added={isAdded(`post-${analysisPost.id}`, analysisPost.url, analysisPost.hook || analysisPost.caption)}
          onAnalyze={() => { if (client) analyzeCtx.start({ postId: analysisPost.id, accountId: client.id, handle: analysisPost.competitor_handle }); }}
          onAddIdea={() => setTypePicker(() => (t: "talking-head" | "b-roll") => {
            addToIdeas({
              title: analysisPost.hook || analysisPost.caption || "Competitor reel",
              source: analysisPost.url || analysisPost.hook || analysisPost.caption || "",
              sourceType: analysisPost.url ? "url" : "text",
              key: `post-${analysisPost.id}`, videoType: t,
              analysis: analysisPost.analysis, transcript: analysisPost.transcript, thumbnail: analysisPost.thumbnail,
            });
            setAnalysisPostId(null);
          })}
          onAddConcept={(c, i) => setTypePicker(() => (t: "talking-head" | "b-roll") => {
            addToIdeas({
              title: c.title,
              source: analysisPost.url || c.title,
              sourceType: analysisPost.url ? "url" : "text",
              key: `concept-${analysisPost.id}-${i}`, videoType: t,
              analysis: analysisPost.analysis, transcript: analysisPost.transcript,
              thumbnail: analysisPost.thumbnail, concept: c,
            });
          })}
          conceptAdded={(c, i) => isAdded(`concept-${analysisPost.id}-${i}`, c.title)}
          onClose={() => setAnalysisPostId(null)}
        />
      )}

      {/* Type picker — choose talking-head vs b-roll before the idea lands in the pipeline */}
      {typePicker && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-6 bg-black/70 backdrop-blur-sm"
          onClick={() => setTypePicker(null)}>
          <div className="w-full max-w-sm rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5 shadow-2xl fade-in" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-sm font-semibold text-[var(--text)]">Video type</h3>
              <button onClick={() => setTypePicker(null)} className="text-[var(--faint)] hover:text-[var(--text)] transition-colors"><X size={15} /></button>
            </div>
            <p className="text-[11px] text-[var(--dim)] mb-4">How should this idea be produced?</p>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => { const run = typePicker; setTypePicker(null); run("talking-head"); }}
                className="flex flex-col items-center gap-1.5 rounded-[14px] border border-[var(--line)] bg-[var(--bg)] px-3 py-4 text-[var(--ember)] hover:border-[var(--ember)] hover:bg-[var(--blue)]/10 transition-colors">
                <Video size={20} />
                <span className="text-xs font-medium">Talking-head</span>
                <span className="text-[9px] text-[var(--faint)] leading-tight text-center">Spoken script from the reel</span>
              </button>
              <button onClick={() => { const run = typePicker; setTypePicker(null); run("b-roll"); }}
                className="flex flex-col items-center gap-1.5 rounded-[14px] border border-[var(--line)] bg-[var(--bg)] px-3 py-4 text-[#A855F7] hover:border-[#A855F7] hover:bg-[#A855F7]/10 transition-colors">
                <Clapperboard size={20} />
                <span className="text-xs font-medium">B-roll</span>
                <span className="text-[9px] text-[var(--faint)] leading-tight text-center">On-screen text + caption</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
