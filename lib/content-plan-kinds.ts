// The content planner's vocabulary (migration 0058). Shared with client components, so no server imports here.

export const FORMATS = ["youtube", "reel", "carousel", "story", "post"] as const;
export type Format = (typeof FORMATS)[number];
export const FORMAT_LABEL: Record<Format, string> = { youtube: "YouTube", reel: "Reel", carousel: "Carousel", story: "Story", post: "Post" };
export const FORMAT_COLOR: Record<Format, string> = { youtube: "#EF4444", reel: "#8ecdf7", carousel: "#A78BFA", story: "#F59E0B", post: "#7d8b9d" };

export const STAGES = ["idea", "record", "edit", "package", "ready", "posted"] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABEL: Record<Stage, string> = { idea: "Idea", record: "Record", edit: "Edit", package: "Package", ready: "Ready to post", posted: "Posted" };
/** What "doing" this stage means, as a to-do line. */
export const STAGE_VERB: Record<Stage, string> = { idea: "Plan", record: "Record", edit: "Edit", package: "Package", ready: "Post", posted: "Posted" };
export const nextStage = (s: Stage): Stage => STAGES[Math.min(STAGES.indexOf(s) + 1, STAGES.length - 1)];

export const GOALS = ["traffic", "trust", "sales"] as const;
export type Goal = (typeof GOALS)[number];
export const GOAL_LABEL: Record<Goal, string> = { traffic: "Traffic", trust: "Trust", sales: "Sales" };
export const GOAL_COLOR: Record<Goal, string> = { traffic: "#7048e8", trust: "#0c8599", sales: "#e8590c" };

export type Role = "announce" | "intro" | "clip";
export const ROLE_LABEL: Record<Role, string> = { announce: "Story announcing it", intro: "Intro as a reel", clip: "Clip as a reel" };
/** The format a child of each role is. */
export const ROLE_FORMAT: Record<Role, Format> = { announce: "story", intro: "reel", clip: "reel" };

export type Owner = "adam" | "client";

export interface ContentItem {
  id: string;
  account_id: string;
  parent_id: string | null;
  role: Role | null;
  format: Format;
  stage: Stage;
  title: string;
  goal: Goal | null;
  owner: Owner;
  due_date: string | null;           // YYYY-MM-DD: when the next step must be done
  post_date: string | null;          // YYYY-MM-DD: when it goes live
  text_hook: string | null;
  verbal_hook: string | null;
  caption: string | null;
  script: string | null;
  notes: string | null;
  yt_title: string | null;
  yt_description: string | null;
  yt_tags: string | null;
  thumbnail_url: string | null;
  raw_files: string | null;
  edit_file: string | null;
  posted_url: string | null;
  posted_at: string | null;
  source: string;
  position: number;
  created_at: string;
  updated_at: string;
}

export const EDITABLE = [
  "account_id", "parent_id", "role", "format", "stage", "title", "goal", "owner", "due_date", "post_date", "text_hook", "verbal_hook",
  "caption", "script", "notes", "yt_title", "yt_description", "yt_tags", "thumbnail_url", "raw_files", "edit_file", "posted_url", "position",
] as const;
export type ItemPatch = Partial<Pick<ContentItem, (typeof EDITABLE)[number]>>;

/** A brand the planner plans for (an account of kind client: Adam, Bjoorn Ventures, Clientb, …). */
export interface Brand { id: string; name: string; short: string; color: string; rules: Role[] }

/** One stable colour per brand, picked from its id so it never changes between loads. */
const BRAND_COLORS = ["#8ecdf7", "#34D399", "#F59E0B", "#A78BFA", "#F472B6", "#22D3EE", "#FB923C"];
/** `taken` = colours already given to other brands, so two brands never share one while the palette lasts. */
export function brandColor(id: string, taken: string[] = []): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  for (let n = 0; n < BRAND_COLORS.length; n++) {
    const c = BRAND_COLORS[(h + n) % BRAND_COLORS.length];
    if (!taken.includes(c)) return c;
  }
  return BRAND_COLORS[h % BRAND_COLORS.length];
}

/**
 * What a piece still needs before it can go out, per format. Drives the readiness dots on a card and the
 * "Package" to-do: a YouTube video is ready when the export, title, thumbnail, description and tags are all there.
 */
export function missing(i: ContentItem): string[] {
  const out: string[] = [];
  const has = (v: string | null) => Boolean(v && v.trim());
  if (i.format === "youtube") {
    if (!has(i.edit_file)) out.push("Export");
    if (!has(i.yt_title)) out.push("Title");
    if (!has(i.thumbnail_url)) out.push("Thumbnail");
    if (!has(i.yt_description)) out.push("Description");
    if (!has(i.yt_tags)) out.push("Tags");
  } else if (i.format === "reel") {
    if (!has(i.edit_file)) out.push("Export");
    if (!has(i.text_hook)) out.push("Text hook");
    if (!has(i.caption)) out.push("Caption");
  } else if (i.format === "carousel") {
    if (!has(i.edit_file)) out.push("Slides");
    if (!has(i.caption)) out.push("Caption");
  } else if (i.format === "story") {
    if (!has(i.edit_file) && !has(i.text_hook)) out.push("Story");
  } else if (!has(i.caption)) out.push("Text");
  return out;
}

/** The fields a format shows, in the order Adam fills them. */
export function fieldsFor(f: Format): { hooks: boolean; caption: boolean; script: boolean; youtube: boolean } {
  return {
    hooks: f === "reel" || f === "carousel" || f === "story",
    caption: f !== "youtube" && f !== "story",
    script: f === "youtube" || f === "reel",
    youtube: f === "youtube",
  };
}

/** "2026-10-01" → "Thu 1 Oct". Pure string maths, so server and browser agree. */
export function dayLabel(d: string): string {
  const [y, m, day] = d.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day));
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][dt.getUTCDay()]} ${day} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]}`;
}

/** Local calendar date as YYYY-MM-DD (the browser's zone = Bali for Adam). */
export function isoDay(dt: Date): string {
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}

export function addDays(d: string, n: number): string {
  const [y, m, day] = d.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day + n));
  return dt.toISOString().slice(0, 10);
}

/** "today" / "tomorrow" / "in 4 days" / "2 days late" — relative to `today`. */
export function relDay(d: string, today: string): string {
  const diff = Math.round((Date.parse(d) - Date.parse(today)) / 86400000);
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  if (diff === -1) return "yesterday";
  if (diff < 0) return `${-diff} days late`;
  if (diff < 7) return `in ${diff} days`;
  return dayLabel(d);
}

/** The date a piece's next step is judged by: its own deadline, or failing that the day it goes live. */
export const whenDue = (i: ContentItem): string | null => i.due_date ?? i.post_date;
