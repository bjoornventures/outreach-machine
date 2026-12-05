import { route, ok, fail } from "@/lib/api";
import { db } from "@/lib/db";
import { updateContact, upsertContact } from "@/lib/contacts";
import { materializePlan, anchorPlan } from "@/lib/touches";

export const runtime = "nodejs";

/**
 * GET /api/track/contact?q=hans — find anyone, whether or not they're on the board.
 *
 * The board only shows people who fit a stage, and a stage is always "something is due". That is
 * correct for a work queue and useless for "I just sent Hugo a Loom on my phone — where is he?".
 * He had replied on LinkedIn and been sent a Loom, and neither fact was ever written down, so he sat
 * in no column at all and there was no way to reach him: every action on this board hangs off a card.
 *
 * This is the way in. It returns enough state for the UI to offer only the actions that make sense,
 * and each of those posts to the SAME /api/track/log the cards use — no second code path that could
 * mark a Loom sent without enrolling the eight follow-ups.
 */
export const GET = route(async (req) => {
  const q = new URL(req.url).searchParams.get("q")?.trim() ?? "";
  if (q.length < 2) return ok({ results: [] });

  const like = `%${q.replace(/[%_,]/g, " ")}%`;
  const { data, error } = await db
    .from("contacts")
    .select("id, full_name, company, headline, linkedin_url, status, hold, replied_at, reply_intent, loom_sent_at, disqualified, whatsapp, wa_status")
    .or(`full_name.ilike.${like},company.ilike.${like},linkedin_username.ilike.${like}`)
    .limit(8);
  if (error) return fail(error.message, 500);

  const rows = (data ?? []) as { id: string; loom_sent_at: string | null }[];
  // How far into the eight the post-Loom sequence is, so the result can say "3 of 8 sent" rather
  // than just "Loom sent" — that number is the difference between reassurance and a reminder.
  const ids = rows.filter((r) => r.loom_sent_at).map((r) => r.id);
  const progress = new Map<string, { done: number; next: string | null }>();
  if (ids.length) {
    const { data: touches } = await db
      .from("touches")
      .select("contact_id, status, due_at, sequence_key")
      .in("contact_id", ids)
      .eq("sequence_key", "post_loom");
    for (const t of (touches ?? []) as { contact_id: string; status: string; due_at: string | null }[]) {
      const cur = progress.get(t.contact_id) ?? { done: 0, next: null };
      if (t.status === "done") cur.done++;
      else if (t.status === "pending" && t.due_at && (!cur.next || t.due_at < cur.next)) cur.next = t.due_at;
      progress.set(t.contact_id, cur);
    }
  }

  return ok({
    results: (data ?? []).map((c) => ({ ...c, loom: progress.get((c as { id: string }).id) ?? null })),
  });
});

// POST /api/track/contact
//   - with { id }   → edit the flags on an existing contact
//   - without id    → add someone by hand
//
// MERGED ONTO `contacts` (2026-08-24). The legacy board carried four flags of its own — is_warm,
// warm_note, loom_sent and is_important — on the `leads` table. Only two of them exist as facts
// about a person rather than as board decoration, so only two survived:
//
//   is_important → contacts.is_important (a real column, read by the queue's ordering)
//   warm_note    → contacts.notes        (the same string, in the field the rest of the app reads)
//   is_warm      → DROPPED. It duplicated is_important in practice and nothing outside the old
//                  board ever read it; carrying a second "this one matters" flag into the unified
//                  model would recreate the tier/score_tier confusion one level down.
//   loom_sent    → NOT a flag. It is contacts.loom_sent_at plus the eight-step post-Loom
//                  sequence, and it is set by the board's "Loom sent" action so the sequence
//                  actually starts. A checkbox that set a boolean and nothing else is exactly how
//                  36 people ended up with a Loom out and no follow-ups scheduled.
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  if (typeof body.id === "string") {
    const patch: Record<string, unknown> = {};
    // Language override — follow-ups render in this language (force Swedish when the prior
    // conversation was voice notes, which are always in Swedish).
    if (body.language === "sv" || body.language === "en") {
      patch.language = body.language;
      // Locked, so a re-import or a re-detect cannot flip it back under him.
      patch.language_locked = true;
    }
    if (typeof body.is_important === "boolean") patch.is_important = body.is_important;
    // The connect queue's one action. 'requested' is the difference between "I still owe this
    // person a connection request" and "it is out and unanswered" — the second is a lottery
    // ticket, not a task, so it leaves the board. Only these two transitions are accepted here:
    // 'connected' is the acceptance import's word and is never claimed from a card.
    if (body.linkedin_status === "requested" || body.linkedin_status === "none") {
      patch.linkedin_status = body.linkedin_status;
      // STAMP THE DAY (migration 0025). This is the only place a request is ever recorded, so it
      // is the only place that can answer "how many went out today" — and that number is what
      // sizes the Today column on /track. Without it the board could only show the whole
      // reservoir, which is an instruction to work until it is empty. Undoing a request clears
      // the stamp so a mis-click gives the day its slot back.
      patch.linkedin_requested_at = body.linkedin_status === "requested" ? new Date().toISOString() : null;
    }
    // THE NUMBER IS THE YES (2026-09-07). Capturing it is not an edit to a field, it is the
    // moment the person converts — so it starts the nurture in the same write. Doing it any other
    // way is how 36 people ended up with a Loom sent and no follow-ups scheduled: a value that
    // sets a column and nothing else.
    //
    // Step 0 is due IMMEDIATELY and is the only step that needs something built first (the page),
    // which is why it comes due rather than being sent — the queue asks him to build it. Clearing
    // the number stops the nurture rather than leaving an orphan cursor pointing at nobody.
    if (body.whatsapp !== undefined) {
      const raw = (body.whatsapp as string | null) ?? "";
      const num = raw.replace(/[^\d+]/g, "");
      if (num) {
        patch.whatsapp = num;
        patch.whatsapp_at = new Date().toISOString();
        patch.wa_status = "active";
        patch.wa_step = 0;
        patch.wa_next_at = new Date().toISOString();
      } else {
        patch.whatsapp = null;
        patch.wa_status = null;
        patch.wa_next_at = null;
      }
    }
    if (body.warm_note !== undefined) patch.notes = (body.warm_note as string | null) ?? null;
    if (body.notes !== undefined) patch.notes = (body.notes as string | null) ?? null;
    if (!Object.keys(patch).length) return fail("nothing to update", 400);
    return ok({ ok: true, contact: await updateContact(body.id, patch) });
  }

  const full_name = typeof body.full_name === "string" ? body.full_name.trim() : "";
  if (!full_name) return fail("full_name is required", 400);

  // upsertContact resolves on email → LinkedIn URL → company domain + surname and MERGES rather
  // than inserting, so typing in someone who is already in the pipeline updates them instead of
  // creating the second row that the old two-table model made inevitable.
  const { contact, created } = await upsertContact({
    full_name,
    company: (body.company as string) || null,
    email: (body.email as string) || null,
    linkedin_url: (body.profile_url as string) || (body.linkedin_url as string) || null,
    notes: (body.warm_note as string) || null,
    is_important: !!body.is_important,
    source: "manual",
    status: "active",
  });

  // Give them the plan, and date it from the day the first message actually went out. Without an
  // anchor every step lands undated, and an undated touch can never come due — the person would
  // sit in the database looking added and never appear on the board.
  await materializePlan(contact.id, contact.tier);
  const firstAt = typeof body.first_message_at === "string" && body.first_message_at
    ? new Date(body.first_message_at).toISOString()
    : null;
  if (firstAt) await anchorPlan(contact.id, firstAt);

  return ok({ ok: true, contact, created });
});
