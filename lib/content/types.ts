// Client-safe data shapes for the content operation.
//
// Split out of lib/content/supabase.ts for the same reason lib/types.ts is split out of
// lib/supabase.ts in the hub: that module constructs the service-role admin client at import time,
// so a client component that reaches for a type from it drags the Supabase SDK — and the shape of
// a server-only module — into the browser bundle. Types and plain constants live here; the client
// lives there; there is one definition of each.

// ─── Platform types (used by captions + zernio) ───────────────────────────────

export type Platform =
  | "instagram" | "tiktok" | "youtube"
  | "linkedin" | "facebook" | "x";

export const ALL_PLATFORMS: Platform[] = [
  "instagram", "tiktok", "youtube", "linkedin", "facebook", "x",
];

// ─── Client types ─────────────────────────────────────────────────────────────

/**
 * The content code's view of a client. Backed by `accounts` now, not `clients`.
 *
 * The four brand fields (primary_color / accent_color / heading_font / body_font) live in
 * `accounts.brand` jsonb rather than as columns — see migration 0028. lib/content/clients.ts
 * flattens them out on read and folds them back in on write, so that this shape, and therefore
 * every consumer of it, is unchanged from the content-dashboard version. One adapter, instead of
 * a rename rippling through forty files.
 */
export interface DashboardClient {
  id: string;
  slug: string;
  name: string;
  vault_folder: string;       // relative to VAULT_PATH, e.g. "Business/Clients/Adam Bjöörn"
  instagram_handle: string | null;
  tiktok_handle: string | null;
  youtube_handle: string | null;
  drive_folder_id: string | null;
  zernio_social_set_id: string | null;
  primary_color: string | null;      // hex, e.g. "#F7931A"
  accent_color: string | null;       // hex; caption highlight colour
  heading_font: string | null;       // Google Font family, e.g. "Barlow Condensed"
  body_font: string | null;
  trial_daily_limit: number | null;  // trial reels quota/day (default 10)
  created_at: string;
}

export type ScriptFormat =
  | "short-form"
  | "youtube"
  | "data-post"
  | "news-post"
  | "quote-post";

export interface Script {
  id: string;
  account_id: string;
  title: string;
  format: ScriptFormat;
  content: string;
  vault_path: string | null;    // absolute path to .md file in vault
  source_url: string | null;
  status: "draft" | "ready" | "scheduled" | "published";
  created_at: string;
  updated_at: string;
}

export interface PipelineCard {
  id: string;
  account_id: string;
  title: string;
  stage: "ideas" | "review" | "scripting" | "editing" | "scheduled" | "published";
  script_id: string | null;
  position: number;
  notes: string | null;
  created_at: string;
}

export interface RunProgress {
  phase?: string;
  pct?: number;
  partialOutput?: string;
  label?: string;
  [key: string]: unknown;
}

/**
 * A content agent run, as the content UI has always seen it.
 *
 * The hub's `agent_runs` table (0001) predates this merge and has NO `client_id` and no `skill` —
 * its discriminator column is `kind`, and the outreach autopilot has been writing to it for a
 * year. 0030 deliberately does NOT widen that table: two columns meaning "which job is this" in
 * the table the durable-job UI polls is exactly the kind of ambiguity that makes a run vanish.
 *
 * So the translation happens in lib/content/agent/runs.ts instead: `skill` is stored as
 * `kind = "content:<skill>"` and `account_id` rides inside `args`. The prefix is not cosmetic — it
 * is what lets the orphan sweep below reach content runs WITHOUT touching the outreach runs, whose
 * long-lived `running` rows would otherwise be marked failed on every dev-server restart.
 */
export interface AgentRun {
  id: string;
  account_id: string;
  skill: string;
  args: Record<string, unknown> | null;
  status: "running" | "done" | "error";
  output: string | null;
  error: string | null;
  progress: RunProgress | null;
  started_at: string;
  completed_at: string | null;
}

// ─── Trial reels ──────────────────────────────────────────────────────────────

export type GraduationStrategy = "MANUAL" | "SS_PERFORMANCE";

export interface TrialWinner {
  id: string;
  account_id: string;
  label: string;
  source_mp4_url: string;                 // Zernio/Drive URL or local path to the original
  source_scheduled_post_id: string | null;
  caption: string | null;                 // original caption, reused on every variant
  followers_gained: number | null;
  graduation_strategy: GraduationStrategy; // default MANUAL — keep variants trial-only
  is_active: boolean;
  created_at: string;
}

// The trivial ffmpeg tweaks applied to one variant (all small, integrity-preserving).
export interface TrialTransformParams {
  saturation: number;   // ~0.92–1.10
  brightness: number;   // ~-0.04–0.04
  contrast: number;     // ~0.95–1.06
  volume: number;       // ~0.90–1.10
  speed: number;        // ~0.97–1.03
  zoom: number;         // ~1.02–1.04 (crop+rescale back to 1080×1920)
}

export interface TrialVariant {
  id: string;
  winner_id: string;
  account_id: string;
  variant_mp4_url: string | null;         // scratch path until uploaded, then Zernio URL
  transform_params: TrialTransformParams;
  times_posted: number;
  last_posted_at: string | null;
  created_at: string;
}
