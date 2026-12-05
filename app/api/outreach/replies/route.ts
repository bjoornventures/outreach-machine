import { route, ok } from "@/lib/api";
import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import type { Contact, OutreachMessage } from "@/lib/types";

export const runtime = "nodejs";

// GET /api/outreach/replies
//
// Everyone who answered, NEWEST FIRST, so a reply that came in overnight is the first thing on
// the page instead of the last. Replies were previously spread across /track, /email/inbox and
// /brands with no single place showing all of them; how long each has been waiting is still on
// the card as a badge.
export const GET = route(async () => {
  // ONLY people who actually replied. Booked calls belong to Prospects — showing them here
  // padded the page with rows that need nothing from you, which is the fastest way to stop
  // reading a page that exists to be read.
  // Projected, same reason as lib/reconcile.ts: the page renders names, companies, channels and
  // the reply text — never the scraped jsonb, which is the bulk of a contact row.
  const contacts = await fetchAllPages<Contact>((f, t) =>
    db.from("contacts")
      .select("id, full_name, first_name, company, title, email, linkedin_url, instagram_handle, phone, language, tier, score, score_tier, status, hold, replied_at, reply_intent, reply_body, last_reply_snippet, last_inbound_at, loom_url, loom_sent_at")
      .eq("status", "replied").range(f, t));

  const ids = contacts.map((c) => c.id);
  const inbound: OutreachMessage[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    // Only the newest inbound per contact is rendered; body is capped in the UI at 900 chars.
    const { data } = await db.from("messages")
      .select("id, contact_id, direction, subject, body, created_at, status")
      .in("contact_id", ids.slice(i, i + 100)).eq("direction", "inbound")
      .order("created_at", { ascending: false });
    inbound.push(...((data ?? []) as OutreachMessage[]));
  }
  const lastInbound = new Map<string, OutreachMessage>();
  for (const m of inbound) if (!lastInbound.has(m.contact_id)) lastInbound.set(m.contact_id, m);

  // ── THE LEGACY INBOX ────────────────────────────────────────────────────────
  //
  // `messages` only holds what the unified pipeline received. Everything the OLD pipeline
  // scanned — every email reply before the 2026-08-23 cutover — was written to `email_messages`
  // against an `email_prospects` id, and this route never looked there.
  //
  // That is not a cosmetic gap. `isEmailReply` below decides an answer arrived on LinkedIn purely
  // because no inbound row was found, so a pre-cutover email reply was silently reclassified as
  // a LinkedIn one and folded into a counter. Oneflow's founder said yes on 2026-08-05 and sat
  // invisible for 23 days for exactly this reason: right status, right intent, wrong table.
  //
  // The two pipelines share no key, so the join is by ADDRESS. Only contacts still missing a
  // message are looked up — once the legacy population is worked through this costs two queries
  // against an empty list.
  const needLegacy = contacts.filter((c) => c.email && !lastInbound.has(c.id));
  if (needLegacy.length) {
    const byEmail = new Map(needLegacy.map((c) => [c.email!.toLowerCase(), c.id]));
    const emails = [...byEmail.keys()];
    const prospectToContact = new Map<string, string>();
    for (let i = 0; i < emails.length; i += 100) {
      const { data } = await db.from("email_prospects")
        .select("id, email").in("email", emails.slice(i, i + 100));
      for (const p of (data ?? []) as { id: string; email: string }[]) {
        const cid = byEmail.get(p.email.toLowerCase());
        if (cid) prospectToContact.set(p.id, cid);
      }
    }
    const pids = [...prospectToContact.keys()];
    for (let i = 0; i < pids.length; i += 100) {
      // Newest first, and the legacy scanner logged each message twice (a subject-less duplicate
      // alongside the real one), so prefer the row that actually has a subject.
      const { data } = await db.from("email_messages")
        .select("id, prospect_id, direction, subject, body, created_at, status")
        .in("prospect_id", pids.slice(i, i + 100)).eq("direction", "inbound")
        .order("created_at", { ascending: false });
      for (const m of (data ?? []) as (OutreachMessage & { prospect_id: string })[]) {
        const cid = prospectToContact.get(m.prospect_id);
        if (!cid) continue;
        const held = lastInbound.get(cid);
        if (held && (held.subject || !m.subject)) continue;
        lastInbound.set(cid, { ...m, contact_id: cid });
      }
    }
  }

  const rows = contacts.map((c) => ({
    contact: c,
    lastMessage: lastInbound.get(c.id) ?? null,
    // The reply body lives on the contact for anything the legacy inbox classified, and in
    // `messages` for anything the new one did. Prefer the message; fall back to the column.
    body: lastInbound.get(c.id)?.body ?? c.reply_body ?? c.last_reply_snippet ?? null,
    waitingSince: c.replied_at ?? c.last_inbound_at,
  }));

  // NEWEST FIRST. This page was ordered oldest-first on the theory that the coldest reply is the
  // most expensive one — but the row you must not miss is the one that arrived while you weren't
  // looking, and it was landing at the BOTTOM of a six-card grid. Mattias Shaw ("interested",
  // 1d) nearly went unread underneath five older cards that were all parental-leave autoresponders.
  // Staleness is still visible on every card via the "Nd waiting" badge, so nothing is lost by
  // putting the new arrivals at the top.
  //
  // Sort on the raw timestamp, not on whole days waiting: two replies that arrived this morning
  // and this afternoon both floor to 0 days, which left today's order down to whatever Postgres
  // returned. A row with no timestamp at all sorts last — an unknown date is not new.
  const arrivedAt = (iso: string | null) => (iso ? new Date(iso).getTime() : null);

  rows.sort((a, b) => {
    const ta = arrivedAt(a.waitingSince);
    const tb = arrivedAt(b.waitingSince);
    if (ta === null && tb === null) return 0;
    if (ta === null) return 1;
    if (tb === null) return -1;
    return tb - ta;
  });

  // Booked is a COUNT here, not a list — one number with a link, so the page still tells you
  // the funnel ends somewhere without carrying the rows.
  const { count: bookedCount } = await db.from("contacts")
    .select("*", { count: "exact", head: true }).eq("status", "booked");

  // ── EMAIL ONLY ──────────────────────────────────────────────────────────────
  //
  // This screen is the email inbox. LinkedIn conversations are worked on /track, from the
  // pipeline, and showing them in both places meant the same person appeared twice with two
  // different next actions — and 33 people sitting in Responded, none of whom this page could
  // actually move forward.
  //
  // A reply is an EMAIL reply when we hold an inbound message for it. That is not a proxy: the
  // mail sync is the only thing that writes inbound rows, and nothing reads the LinkedIn inbox
  // (that IS the account restriction), so a LinkedIn answer is recorded by hand on the board and
  // never has one. Counting the LinkedIn ones is still useful, so they leave as a number.
  const isEmailReply = (r: (typeof rows)[number]) => r.lastMessage !== null;
  const emailRows = rows.filter(isEmailReply);
  const linkedInCount = rows.length - emailRows.length;

  return ok({
    ok: true,
    toAnswer: emailRows.filter((r) => !r.contact.loom_sent_at),
    loomSent: emailRows.filter((r) => r.contact.loom_sent_at),
    bookedCount: bookedCount ?? 0,
    /** Replies that came in on LinkedIn — worked on /track, counted here so the page says so. */
    linkedInCount,
  });
});
