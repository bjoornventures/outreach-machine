// Value pages — the record behind the link Adam sends after a yes.
//
// The page itself is rendered by a separate public site (bjoorn.netlify.app) straight from
// the `value_pages` table, so writing a row here IS publishing the page. There is no build and no
// deploy in the loop, which is the whole point: the old flow was a CLI scaffolder plus a Netlify
// rebuild per prospect, and another rebuild later just to paste in the Loom id.

import { db } from "./db";
import type { PageAccount } from "./page-steps";

/**
 * Where the public page lives. One place, so a card and an API response can never disagree.
 *
 * MOVED INTO THE HUB (26 Oct 2026): `app/v/[slug]` renders the row with the service key server-side,
 * in Adam's brand kit v3, with the clip, the Loom and the booker. The Netlify site (bjoorn.netlify.app)
 * never had its database keys set, so every link it ever produced 404s; it is left untouched.
 */
export const VALUE_PAGE_BASE = process.env.VALUE_PAGE_BASE
  ?? `${(process.env.NEXT_PUBLIC_SITE_URL || process.env.HUB_URL || "https://hub.yourbrand.example").replace(/\/+$/, "")}/v`;

export const pageUrl = (slug: string) => `${VALUE_PAGE_BASE}/${slug}`;
/** The short link to their clip (app/c/[slug]): what the opener email carries. */
export const clipUrl = (slug: string) => `${VALUE_PAGE_BASE.replace(/\/v$/, "")}/c/${slug}`;

export interface ValueThing { title: string; body: string }

/**
 * ONE piece of the built asset — the high-value template's extra section.
 *
 * Mirrors `ValueBlock` in value-pages/lib/content-types.ts. Two copies rather than a shared
 * package because the two apps deploy separately and neither imports the other; the DB row is the
 * contract between them, and `validateBlocks` below is the thing that keeps this side honest.
 *
 * ⚠ WHAT A BLOCK IS FOR. Value ABOUT THEM — their site, their content, their numbers. NOT a
 * how-I-work section, not proof, not a personal brand, not a price. Those were cut from this page
 * deliberately (feedback_outreach_asset_minimal) and a free-text block is exactly the door they
 * would come back through.
 */
export type ValueBlock =
  | { kind: "text"; title?: string; body: string }
  | { kind: "image"; url: string; title?: string; caption?: string }
  | { kind: "gallery"; title?: string; items: { url: string; caption?: string }[] }
  | { kind: "embed"; url: string; title?: string; caption?: string; height?: number }
  /**
   * THE CLIP — the value made before the ask (26 Oct 2026). A vertical video cut from the prospect's
   * own YouTube, hosted in Supabase Storage, played in place. Not a second Loom: it is THEIR footage,
   * the thing they were promised in the first message, and it sits above the walkthrough.
   */
  | { kind: "video"; url: string; title?: string; caption?: string; poster?: string }
  /**
   * READY TO TAKE OVER (Dominik's "Ihr Profil, fertig zum Übernehmen", 27 Oct 2026): their Instagram
   * name field, bio and link rewritten, each with a copy button. Value they can use in ten seconds.
   * Back on the page since 9 Nov 2026, near the top, for every Loom that says "Ny bio ligger under videon" (lib/value-publish.ts). `intro`: which account it is for.
   */
  | { kind: "copy"; title?: string; intro?: string; items: { label: string; text: string; steps?: string[] }[] }
  /**
   * WHAT I FOUND (28 Oct 2026): the leak audit, the three places their presence loses people before
   * they apply or book, each with what Adam saw and the fix. Alessandro's "here's how I'd fix X, Y, Z"
   * written out under the Loom, specific to them instead of the old fixed three.
   */
  | { kind: "findings"; title?: string; intro?: string; items: { title: string; saw: string; fix: string }[] }
  /**
   * WHAT TO DO TODAY (4 Nov 2026): account by account, where to go, what to remove, what to paste. Written from what Adam said in the Loom and what is on each
   * account today (lib/worker/steps-jobs.ts). It replaced "Allt du kan använda direkt": text he "doesn't know where it should go".
   */
  | { kind: "actions"; title?: string; accounts: PageAccount[] };

// ⚠ There is deliberately no second-Loom kind and no links-out kind. Adam, 2026-09-08: the page
// carries ONE Loom (the walkthrough, further down), and a second video competes with it for the
// only play he wants pressed. Links out were cut for sending them away from the page they book on.
export const BLOCK_KINDS = ["text", "image", "gallery", "embed", "video", "copy", "findings", "actions"] as const;

/** A page with more than this many blocks is a paste accident, not a deliverable. */
export const MAX_BLOCKS = 24;

export interface ValuePageInput {
  slug: string;
  lang: "sv" | "en";
  for_name: string;
  company: string;
  headline: string;
  loom_id?: string;
  things: ValueThing[];
  brand?: { accent?: string; bg?: string; ink?: string; logo?: string };
  contact_id?: string | null;
  /** 'standard' = the four-section page. 'high_value' = the same page plus the blocks section. */
  variant?: "standard" | "high_value";
  blocks?: ValueBlock[];
  blocks_title?: string;
}

/** Same shape the public site's CHECK enforces — validated here so the error is readable. */
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/**
 * A slug from a name, uniqueness deferred to the caller. First name plus company initial keeps it
 * short and human — it appears in the URL the prospect sees.
 */
const LEGAL_FORMS = new Set(["ab", "hb", "kb", "ef", "ltd", "inc", "llc", "gmbh", "as", "aps", "oy", "bv"]);

export function slugFrom(name: string, company: string): string {
  const norm = (s: string) => (s || "")
    .toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[åä]/g, "a").replace(/ö/g, "o")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const names = norm(name).split("-").filter(Boolean);
  const first = names[0] || "sida";
  // a company named after them ("Company ADC7") gives their last name, never olof-olof (31 Oct 2026)
  const words = norm(company).split("-").filter((w) => w && !LEGAL_FORMS.has(w));
  let co = words[0] ?? "";
  if (co && names.includes(co)) co = names.length > 1 ? names[names.length - 1] : (words.find((w) => !names.includes(w)) ?? "");
  const s = co ? `${first}-${co}` : first;
  return s.slice(0, 40).replace(/-+$/, "");
}

/**
 * Accept whatever Loom puts on the clipboard.
 *
 * WHY THIS EXISTS. The field used to ask for "the id after /share/", which means Adam copies a URL
 * from Loom's Share button and then edits it by hand, every time, for every prospect. Loom has no
 * usable API for "give me my latest recording" outside its Business/Enterprise tier and an OAuth
 * app, so the paste is unavoidable — but the editing is not.
 *
 * Handles: a full share URL, an embed URL, either with tracking params, or a bare id.
 */
export function normalizeLoomId(raw: string): string {
  const v = (raw ?? "").trim();
  if (!v) return "";
  // Bare id already: hex-ish, no slashes.
  if (/^[A-Za-z0-9]{16,}$/.test(v)) return v;
  const m = v.match(/loom\.com\/(?:share|embed)\/([A-Za-z0-9]+)/i);
  if (m) return m[1];
  // Last path segment, minus any query string, as a final fallback.
  const tail = v.split("?")[0].split("#")[0].replace(/\/+$/, "").split("/").pop() ?? "";
  return /^[A-Za-z0-9]{16,}$/.test(tail) ? tail : "";
}

const isHttp = (v: unknown) => typeof v === "string" && /^https?:\/\/\S+$/i.test(v.trim());

/**
 * The blocks, checked before they reach the page.
 *
 * The public renderer DROPS a malformed block rather than throwing — a broken block must never
 * cost the prospect the whole page. That is the right behaviour there and the wrong behaviour
 * here: silently dropping what Adam just typed means he saves, sees five of his six blocks, and
 * has no idea which field was wrong. So this side refuses the save and names the block.
 */
export function validateBlocks(blocks: ValueBlock[]): string | null {
  if (blocks.length > MAX_BLOCKS) return `That is ${blocks.length} blocks. The page holds ${MAX_BLOCKS}.`;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const at = `Block ${i + 1} (${b.kind})`;
    switch (b.kind) {
      case "text":
        if (!b.body?.trim()) return `${at} is empty.`;
        break;
      case "image":
        if (!isHttp(b.url)) return `${at} needs an image URL — upload a file or paste an https link.`;
        break;
      case "gallery":
        if (!b.items?.length) return `${at} has no images in it.`;
        if (b.items.some((it) => !isHttp(it.url))) return `${at} has an image with no URL.`;
        break;
      case "embed":
        if (!isHttp(b.url)) return `${at} needs the https URL of the page to embed.`;
        break;
      case "video":
        if (!isHttp(b.url)) return `${at} needs the https URL of the clip.`;
        break;
      case "copy":
        if (!b.items?.some((it) => it.text?.trim())) return `${at} has nothing to copy.`;
        break;
      case "findings":
        if (!b.items?.some((it) => it.title?.trim() && it.saw?.trim())) return `${at} has no findings in it.`;
        break;
      case "actions":
        if (!b.accounts?.some((a) => a.steps?.length)) return `${at} has no steps in it.`;
        break;
      default:
        return `${at} is a kind this page does not know how to render.`;
    }
  }
  return null;
}

export function validate(input: ValuePageInput): string | null {
  if (!SLUG_RE.test(input.slug)) return "Slug must be lowercase letters, digits and dashes (2–40 characters).";
  if (!input.for_name.trim()) return "Their first name is required.";
  if (!input.company.trim()) return "Company is required.";
  if (!input.headline.trim()) return "The headline is required — it is the one bespoke line on the page.";
  if (input.things.length !== 3) return `Exactly three problems are required (got ${input.things.length}).`;
  if (input.things.some((t) => !t.title?.trim() || !t.body?.trim())) return "Every problem needs a title and a body.";
  // The three problems are FIXED FOR EVERYONE and stay required on both templates. The specificity
  // budget goes on the headline, the built asset and the Loom — writing bespoke problems per
  // prospect is slower, easier to get factually wrong, and buys nothing the Loom is not already
  // doing (feedback_outreach_asset_minimal).
  return validateBlocks(input.blocks ?? []);
}

/** Free slug: `handle-c5e06`, then `-2`, `-3`… Never silently overwrites someone else's page. */
export async function freeSlug(base: string): Promise<string> {
  const { data } = await db.from("value_pages").select("slug").like("slug", `${base}%`);
  const taken = new Set(((data ?? []) as { slug: string }[]).map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  return `${base}-${Date.now().toString(36)}`;
}

export async function upsertValuePage(input: ValuePageInput) {
  const { data, error } = await db.from("value_pages").upsert({
    slug: input.slug,
    lang: input.lang,
    for_name: input.for_name.trim(),
    company: input.company.trim(),
    headline: input.headline.trim(),
    loom_id: (input.loom_id ?? "").trim(),
    things: input.things.map((t) => ({ title: t.title.trim(), body: t.body.trim() })),
    brand: input.brand?.accent ? input.brand : { accent: "#000000" },
    contact_id: input.contact_id ?? null,
    variant: input.variant === "high_value" ? "high_value" : "standard",
    blocks: input.blocks ?? [],
    blocks_title: (input.blocks_title ?? "").trim(),
    updated_at: new Date().toISOString(),
  }, { onConflict: "slug" }).select().single();
  if (error) throw new Error(error.message);
  return data;
}
