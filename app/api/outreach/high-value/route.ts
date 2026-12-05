import { route, ok, fail } from "@/lib/api";
import { buildBoard, parsePaste, importPeople, savePlan, patchChannels, mergePaste } from "@/lib/high-value";
import type { ParsedPerson, ChannelPatch } from "@/lib/high-value";

export const runtime = "nodejs";

// The high-value lane. One route, three verbs — the board, the importer, and the two edits the
// board makes (the plan text, and filling in a channel by hand).
//
// Everything that CHANGES A SEQUENCE still goes through the endpoints that already own it:
// /api/outreach/touches/<id> works a step, /api/outreach/contacts/<id> parks, promotes and books.
// Adding a fifth mark-as-sent here is exactly the mistake lib/touch-actions.ts was written to
// undo, and a step ticked from this board must behave identically to the same step ticked from
// the queue or from /track.

// GET /api/outreach/high-value?q=
export const GET = route(async (req) => {
  const q = new URL(req.url).searchParams.get("q") || undefined;
  return ok({ ok: true, ...(await buildBoard({ q })) });
});

interface PostBody {
  /** Raw pasted document. Parsed server-side so the preview and the import can never disagree. */
  text?: string;
  /** true = parse and return, write nothing. The preview is always a dry run of the real thing. */
  preview?: boolean;
  /** The edited rows from the preview — what Adam actually confirmed, not what was parsed. */
  people?: ParsedPerson[];
  /** An optional starting plan applied to every person in this batch. */
  plan?: string | null;
}

// POST /api/outreach/high-value — parse a paste (preview) or import it.
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as PostBody;

  if (body.preview) {
    if (!body.text?.trim()) return fail("nothing to parse", 400);
    const people = parsePaste(body.text);
    return ok({ ok: true, people, count: people.length });
  }

  // Import takes the EDITED rows, falling back to re-parsing the text if a client sends only
  // that. Re-parsing on import would silently throw away an email typed into the preview, which
  // is the single most valuable edit anyone makes on that screen.
  const people = body.people?.length ? body.people : body.text ? parsePaste(body.text) : [];
  if (!people.length) return fail("nothing to import", 400);

  const results = await importPeople(people, { plan: body.plan ?? null });
  const created = results.filter((r) => r.outcome === "created").length;
  const merged = results.filter((r) => r.outcome === "merged").length;
  const failed = results.filter((r) => r.outcome === "failed");
  const held = results.filter((r) => r.held).length;

  return ok({
    ok: true, results, created, merged, held,
    failed: failed.length,
    errors: failed.map((f) => `${f.name ?? f.email ?? "unnamed"}: ${f.error}`),
  });
});

interface PatchBody {
  id?: string;
  plan?: string;
  channels?: ChannelPatch;
  /** A free-text blob of anything found for this person — links, addresses, a phone number.
   *  Merged additively; it can only ever add to the card, never overwrite it. */
  paste?: string;
}

// PATCH /api/outreach/high-value — save the plan, edit a channel, or merge in a paste.
export const PATCH = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as PatchBody;
  if (!body.id) return fail("missing id", 400);

  let contact = null;
  let added: string[] = [];
  if (body.plan !== undefined) contact = await savePlan(body.id, body.plan);
  if (body.channels) contact = await patchChannels(body.id, body.channels);
  if (body.paste?.trim()) {
    const r = await mergePaste(body.id, body.paste);
    contact = r.contact;
    added = r.added;
  }
  if (!contact) return fail("nothing to change — send a plan, channels or a paste", 400);

  return ok({ ok: true, contact, added });
});
