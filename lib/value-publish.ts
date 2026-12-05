// Publishing the value page for one Dream 100 person: the row in `value_pages` that /v/[slug]
// renders. Headline, the Loom, the steps for their accounts (written from the Loom), the video he made, the booker.
//
// Hosted-safe: database only. The worker made the clip; this just puts it on the page.

import { db } from "@/lib/db";
import { getPerson, updateValuePlan } from "@/lib/people";
import { loomInfo } from "@/lib/loom";
import { pickAccounts, withBioSteps, withoutBioSteps } from "@/lib/page-steps";
import { upsertValuePage, slugFrom, freeSlug, pageUrl, normalizeLoomId, type ValueBlock, type ValueThing } from "@/lib/value-page";
import type { ValuePlan } from "@/lib/value-plan";
import { langOf } from "@/lib/outreach-templates";
import { LOOM_TEMPLATE_VERSION, isV2Page } from "@/lib/loom-version";

/** Alessandro's three, fixed for everyone (feedback_outreach_asset_minimal). */
export const THREE: Record<"sv" | "en", ValueThing[]> = {
  sv: [
    { title: "För få ser vad du kan", body: "Du har svaret på det dina kunder faktiskt behöver. Men det når bara dem som redan hittat dig. Resten letar fortfarande, och hittar någon annan." },
    { title: "Trafik betalar inga räkningar", body: "Även när folk hittar dig finns det inget som tar dem vidare. Uppmärksamheten tar slut i flödet istället för att bli ett samtal." },
    { title: "Views syns. Kunder gör det inte.", body: "Räckvidd går att mäta direkt. Vilket inlägg som faktiskt ledde till ett samtal gör det inte, inte om ingenting kopplar ihop dem. Det är den kopplingen som avgör vad du gör mer av nästa månad." },
  ],
  en: [
    { title: "Too few people see what you can do", body: "You have the answer your customers actually need. But it only reaches the ones who already found you. The rest are still looking, and they are finding someone else." },
    { title: "Traffic does not pay the bills", body: "Even when people find you, nothing carries them further. The attention ends in the feed instead of becoming a conversation." },
    { title: "Views are visible. Customers are not.", body: "Reach is easy to measure. Which post actually led to a conversation is not, not unless something connects the two. That connection is what decides what you do more of next month." },
  ],
};

/** Short, on purpose (Adam, 27 Oct 2026: "a very short headline"). Overridable per person. */
export const defaultHeadline = (lang: "sv" | "en", first: string) =>
  lang === "sv" ? `${first}, det här är *till dig*.` : `${first}, this is *for you*.`;

export const BOOKING_URL = process.env.BOOKING_URL ?? "https://cal.com/your-handle/20-min-intro";

/**
 * "Ny bio ligger under videon" (the 9 Nov Loom): their Instagram's name field and bio, each with a Copy button, in a box of its own near the top of the page.
 * Dominik's "Ihr Profil, fertig zum Übernehmen". Written at the yes by Adam's 08 prompt (lib/worker/audit-jobs.ts writeBio), for the Instagram on their card.
 * No link row: a link we picked breaks the 7 Nov rule (no link from us, never which link stays), and Henrik's pointed at the very homepage his Loom criticises.
 */
export function readyBioBlock(profile: ValuePlan["profile_copy"], handle: string | null | undefined, lang: "sv" | "en"): Extract<ValueBlock, { kind: "copy" }> | null {
  const bio = profile?.bio?.trim();
  if (!bio) return null;
  const sv = lang === "sv";
  const h = (handle ?? "").trim().replace(/^@/, "");
  const name = profile?.name?.trim(), short = profile?.short?.trim();
  const items = [
    ...(name ? [{ label: sv ? "Namnfältet" : "Name field", text: name }] : []),
    { label: "Bio", text: bio },
    ...(short && short !== bio ? [{ label: sv ? "Bio (kortare version)" : "Bio (shorter version)", text: short }] : []),
  ];
  const intro = h
    ? (sv ? `Till @${h} på Instagram. Tryck på Redigera profil och klistra in var sak på sin plats. Bion heter Presentation där.` : `For @${h} on Instagram. Tap Edit profile and paste each one in its place.`)
    : (sv ? "Till din Instagram. Tryck på Redigera profil och klistra in var sak på sin plats. Bion heter Presentation där." : "For your Instagram. Tap Edit profile and paste each one in its place.");
  return { kind: "copy", intro, items };
}

/**
 * Their slug, made now if they have none. /c/<slug> is the link in every message, so it has to exist before the words do:
 * the words used to be written first, and 6 people got the raw storage link in their message (2 Nov 2026).
 */
export async function ensurePageSlug(contactId: string): Promise<string> {
  const person = await getPerson(contactId);
  if (!person) throw new Error("Unknown person");
  if (person.value_plan.page_slug) return person.value_plan.page_slug;
  const first = (person.first_name ?? person.full_name ?? "").trim().split(/\s+/)[0] || (person.full_name ?? "Du");
  const slug = await freeSlug(slugFrom(person.full_name ?? first, person.company ?? ""));
  await updateValuePlan(contactId, { page_slug: slug });
  return slug;
}

/** The Mac writes the steps for their accounts from the Loom's transcript (lib/worker/steps-jobs.ts). One at a time per person. */
export async function queueSteps(contactId: string, name: string | null, opts: { force?: boolean } = {}): Promise<void> {
  const { data: open } = await db.from("work_orders").select("id").eq("contact_id", contactId).ilike("title", "Write steps for %").eq("status", "running").limit(1);
  if (open?.length) return;
  const { error } = await db.from("work_orders").insert({ contact_id: contactId, title: `Write steps for ${name ?? "this person"}`, steps: [{ label: "Read the Loom and their accounts, write the steps", done: false }], status: "running", needs: "worker", blocked_reason: opts.force ? "force" : null });
  if (error) throw new Error(error.message);
}

/**
 * Create or refresh the person's page from their value plan. Idempotent: the slug is kept once
 * it exists. Returns the plan with page_slug set and, when a Loom id is present, status page_live.
 */
export async function publishValuePageFor(contactId: string, opts: { loomId?: string | null; headline?: string | null; videoUrl?: string | null; profile?: ValuePlan["profile_copy"] } = {}): Promise<{ plan: ValuePlan; url: string }> {
  const person = await getPerson(contactId);
  if (!person) throw new Error("Unknown person");
  const plan = person.value_plan;
  // the list decides (4 Nov 2026, Adam: "for people in the Swedish outreach system, both of the pages are in Swedish, of course"), or the language he picked by hand
  const lang = langOf({ market: person.market, language: person.language, lang_locked: plan.lang_locked });
  const first = (person.first_name ?? person.full_name ?? "").trim().split(/\s+/)[0] || (person.full_name ?? "Du");
  const company = (person.company ?? person.full_name ?? "").trim() || first;

  const slug = plan.page_slug ?? (await freeSlug(slugFrom(person.full_name ?? first, person.company ?? "")));
  const loomId = opts.loomId != null ? normalizeLoomId(opts.loomId) : (plan.loom_id ?? "");

  const videoUrl = opts.videoUrl !== undefined ? (opts.videoUrl?.trim() || null) : (plan.asset_url ?? null);
  const headline = opts.headline !== undefined ? (opts.headline?.trim() || null) : (plan.headline ?? null);
  const blocks: ValueBlock[] = [];
  // Adam, 2 Nov 2026: "I'm gonna say basically what's wrong in the Loom, and then write the actual copy or whatever it is that they need in the value page."
  // And 4 Nov, on Mattias's: "this is basically just text that he doesn't know where it should go … your next video we can remove completely … Pinned posts, he probably doesn't even
  // know what that is." So what is here now is one thing: account by account, what to do today, written from the Loom once its link is pasted. Until then, no such section.
  const profile = opts.profile !== undefined ? (opts.profile ? { ...plan.profile_copy, ...opts.profile } : null) : (plan.profile_copy ?? null);
  // The 9 Nov Loom says "Ny bio ligger under videon": the bio gets its own box, first under the calendar, and their Instagram's box keeps only the other fixes. The v1 pages
  // already sent (loom_version v1-garna) are built exactly as before, below.
  const readyBio = isV2Page(plan.loom_version) ? readyBioBlock(profile, person.instagram_handle, lang) : null;
  if (readyBio) {
    blocks.push(readyBio);
    const accounts = pickAccounts(withoutBioSteps(plan.page_steps?.accounts ?? []).filter((a) => a.steps.length));
    if (accounts.length) blocks.push({ kind: "actions", accounts });
  } else if (plan.page_steps?.accounts.length) {
    // at most two boxes, Instagram and YouTube (7 Nov 2026), also for steps written before that rule
    // Their Instagram's box carries the bio even when nothing else on it needs changing: links are only removed now (7 Nov 2026), so Mattias Moss's one link left the box empty and the bio went with it.
    const ig = plan.page_steps.accounts.some((a) => a.platform === "instagram") ? null : (plan.loom_accounts ?? []).find((a) => a.platform === "instagram" && a.label.replace(/^@/, "").toLowerCase() === (person.instagram_handle ?? "").trim().replace(/^@/, "").toLowerCase());
    const withIg = ig ? [...plan.page_steps.accounts, { platform: "instagram" as const, label: ig.label, url: ig.url, followers: ig.followers ?? null, steps: [] }] : plan.page_steps.accounts;
    const accounts = pickAccounts(withBioSteps(withIg, person.instagram_handle, profile, lang).filter((a) => a.steps.length));
    if (accounts.length) blocks.push({ kind: "actions", accounts });
  }
  if (videoUrl) {
    blocks.push({ kind: "video", url: videoUrl, ...(plan.poster_url && videoUrl === plan.asset_url ? { poster: plan.poster_url } : {}) });
    for (const c of plan.more_clips ?? []) blocks.push({ kind: "video", url: c.url, ...(c.poster ? { poster: c.poster } : {}) });
  }

  await upsertValuePage({
    slug, lang, for_name: first, company,
    headline: headline || defaultHeadline(lang, first),
    loom_id: loomId,
    things: THREE[lang],
    brand: { accent: "#E2C03A", bg: "#F2F0EB", ink: "#0E0D0B" },
    contact_id: contactId,
    variant: blocks.length ? "high_value" : "standard",
    blocks,
    blocks_title: "",
  });
  // The timeline reads value_pages by contact_id, so the page shows up there on its own.
  const { error } = await db.from("value_pages").update({ contact_id: contactId }).eq("slug", slug);
  if (error) throw new Error(error.message);

  const now = new Date().toISOString();
  // A new Loom: its length for the line on the page, and the Mac writes the steps from what he said in it.
  const newLoom = !!loomId && loomId !== (plan.page_steps?.loom_id ?? "") && plan.steps_status !== "writing";
  const info = loomId && (loomId !== plan.loom_id || !plan.loom_seconds) ? await loomInfo(loomId) : null;
  if (newLoom) await queueSteps(contactId, person.full_name);
  // A Loom arriving after their yes is what makes the page sendable; before that, building the
  // page is just Adam getting ahead, and the status stays where it is.
  const owed = plan.status === "loom_owed" || plan.status === "yes";
  // the Loom script it was recorded with, for the split test on the Looms tab (lib/loom-version.ts): a new Loom gets today's version, a page made again keeps its own
  const stamp = !!loomId && (loomId !== plan.loom_id || !plan.loom_version);
  const next = await updateValuePlan(contactId, {
    page_slug: slug, loom_id: loomId || null, asset_url: videoUrl, headline, profile_copy: profile,
    ...(stamp ? { loom_version: LOOM_TEMPLATE_VERSION } : {}),
    ...(loomId && owed ? { status: "page_live", page_at: now } : {}),
    ...(info ? { loom_seconds: info.seconds, loom_title: info.title } : {}),
    ...(newLoom ? { steps_status: "writing" as const, steps_error: null } : {}),
  });
  return { plan: next, url: pageUrl(slug) };
}
