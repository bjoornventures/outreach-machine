import { route, ok, fail } from "@/lib/api";
import { db } from "@/lib/db";
import {
  upsertValuePage, validate, slugFrom, freeSlug, pageUrl, normalizeLoomId,
  type ValueBlock, type ValuePageInput, type ValueThing,
} from "@/lib/value-page";

export const runtime = "nodejs";

const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * The built-asset blocks, off the wire.
 *
 * Rebuilt field by field rather than trusted wholesale: this writes a jsonb column that a PUBLIC
 * page renders, so whatever arrives is copied into a known shape and everything else is dropped.
 * Anything genuinely wrong (a missing URL, an empty write-up) is caught by validateBlocks after
 * this, which refuses the save with the block number rather than dropping it silently.
 */
function parseBlocks(raw: unknown): ValueBlock[] {
  if (!Array.isArray(raw)) return [];
  const out: ValueBlock[] = [];
  for (const b of raw) {
    const o = (b ?? {}) as Record<string, unknown>;
    const title = s(o.title);
    const caption = s(o.caption);
    const t = title ? { title } : {};
    const cap = caption ? { caption } : {};
    const items = Array.isArray(o.items) ? (o.items as unknown[]) : [];
    switch (o.kind) {
      case "text":
        out.push({ kind: "text", body: s(o.body), ...t });
        break;
      case "image":
        out.push({ kind: "image", url: s(o.url), ...t, ...cap });
        break;
      case "gallery":
        out.push({
          kind: "gallery", ...t,
          items: items.map((it) => {
            const i = (it ?? {}) as Record<string, unknown>;
            return { url: s(i.url), ...(s(i.caption) ? { caption: s(i.caption) } : {}) };
          }).filter((i) => i.url),
        });
        break;
      case "embed": {
        // A height outside this range is a typo, not a choice — clamping beats rendering a 40px
        // sliver or a frame the prospect has to scroll past for three screens.
        const n = Number(o.height);
        const height = Number.isFinite(n) && n >= 200 && n <= 2400 ? Math.round(n) : undefined;
        out.push({ kind: "embed", url: s(o.url), ...t, ...cap, ...(height ? { height } : {}) });
        break;
      }
      case "video":
        out.push({ kind: "video", url: s(o.url), ...t, ...cap, ...(s(o.poster) ? { poster: s(o.poster) } : {}) });
        break;
      case "copy":
        out.push({ kind: "copy", ...t, items: items.map((it) => { const i = (it ?? {}) as Record<string, unknown>; return { label: s(i.label), text: s(i.text) }; }).filter((i) => i.text) });
        break;
      case "findings":
        out.push({ kind: "findings", ...t, ...(s(o.intro) ? { intro: s(o.intro) } : {}), items: items.map((it) => { const i = (it ?? {}) as Record<string, unknown>; return { title: s(i.title), saw: s(i.saw), fix: s(i.fix) }; }).filter((i) => i.title && i.saw) });
        break;
      case "actions":
        // written by the Mac, carried through a save in the page builder as it is
        if (Array.isArray(o.accounts) && o.accounts.length) out.push({ kind: "actions", ...t, accounts: o.accounts as Extract<ValueBlock, { kind: "actions" }>["accounts"] });
        break;
      default: break;
    }
  }
  return out;
}

/**
 * GET /api/value-page?contact_id=… — the page built for this person, if there is one.
 * GET /api/value-page?slug=…       — by slug.
 */
export const GET = route(async (req) => {
  const p = new URL(req.url).searchParams;
  const contactId = p.get("contact_id");
  const slug = p.get("slug");
  if (!contactId && !slug) return fail("contact_id or slug is required", 400);

  const q = db.from("value_pages").select("*").limit(1);
  const { data, error } = await (slug ? q.eq("slug", slug) : q.eq("contact_id", contactId!));
  if (error) return fail(error.message, 500);
  const row = (data ?? [])[0] as { slug: string } | undefined;
  return ok({ page: row ? { ...row, url: pageUrl(row.slug) } : null });
});

/**
 * POST /api/value-page — create or update the page. Writing the row IS publishing it: the public
 * site reads `value_pages` per request, so there is no build step between this call and a live URL.
 *
 * Adding the Loom later is the same call with `loom_id` — which is why the video is recorded AFTER
 * the page exists, never before.
 */
export const POST = route(async (req) => {
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  const for_name = String(b.for_name ?? "").trim();
  const company = String(b.company ?? "").trim();
  // "" comes from the /pages screen, where a page may have no contact behind it at all.
  const contact_id = typeof b.contact_id === "string" && b.contact_id ? b.contact_id : null;

  // An existing slug is reused so editing a page never strands the link already sent.
  let slug = typeof b.slug === "string" && b.slug ? b.slug : "";
  if (!slug) slug = await freeSlug(slugFrom(for_name, company));

  const things = Array.isArray(b.things)
    ? (b.things as unknown[]).map((t) => {
        const o = (t ?? {}) as Record<string, unknown>;
        return { title: String(o.title ?? ""), body: String(o.body ?? "") } as ValueThing;
      })
    : [];

  const input: ValuePageInput = {
    slug,
    lang: b.lang === "en" ? "en" : "sv",
    for_name, company,
    headline: String(b.headline ?? ""),
    loom_id: normalizeLoomId(typeof b.loom_id === "string" ? b.loom_id : ""),
    things,
    brand: (b.brand ?? undefined) as ValuePageInput["brand"],
    contact_id,
    variant: b.variant === "high_value" ? "high_value" : "standard",
    blocks: parseBlocks(b.blocks),
    blocks_title: String(b.blocks_title ?? ""),
  };

  const bad = validate(input);
  if (bad) return fail(bad, 400);

  const row = await upsertValuePage(input);
  const url = pageUrl(input.slug);

  // Publishing the page is what unblocks the person's first WhatsApp message, so the two are set
  // in one call — a page that exists but is not on the card is a page Adam has to go and find.
  if (contact_id) await db.from("contacts").update({ wa_page_url: url }).eq("id", contact_id);

  // `slug` explicitly, not just inside `page`: the builder uses it to file later uploads.
  return ok({ ok: true, page: row, url, slug: input.slug });
});
