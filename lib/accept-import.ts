// LinkedIn acceptance, imported by name.
//
// THE WORKFLOW THIS SERVES, which is Adam's and predates the dashboard:
//   1. He works a list of connect requests I give him in chat. Those are NOT tracked — once
//      sent he is done thinking about them, and an unanswered request is a lottery ticket, not
//      a task. That is why the plan no longer has a connect step at all.
//   2. His LinkedIn connections list is chronological, newest first. He screenshots from the top
//      down to the last name this importer recorded, and pastes the names into chat.
//   3. Everyone in that batch has demonstrably ACCEPTED. They re-enter the dashboard here, and
//      from this moment everything about them is tracked again.
//
// Matching is by NAME because a connections screenshot has no URLs. That is why the 631
// first-name-only contacts were repaired first: "Troy" cannot be matched, "Troy Lang"
// can. Ambiguity is reported, never guessed — two people with one name is exactly the case where
// picking wrong sends a banner built for one company to someone at another.

import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import { addDays, emailSteps, linkedInSteps, sequenceKeyFor } from "@/lib/sequence-plan";
import type { Contact, Touch } from "@/lib/types";
import { updateValuePlan } from "@/lib/people";
import { sanitizePlan } from "@/lib/value-plan";

// A Dream 100 card has its own LinkedIn state (value_plan.li_accepted_at: Send today moves them to "grab their contact
// info" and LinkedIn joins their message rotation). Adam, 31 Oct 2026: "if I send a connection now and they accept it,
// then it's gonna be in the top of the contacts tab … so I don't need to manually look at every single one."
type Row = Contact & { dream100?: boolean | null; value_plan?: unknown };

/** Where the "screenshot down to here" marker lives. One row, rewritten each import. */
const MARKER_KIND = "linkedin_accept_marker";

export interface AcceptMatch {
  name: string;
  contactId: string | null;
  matched: string | null;
  company: string | null;
  /** More than one contact answers to this name — resolve by hand rather than guess. */
  ambiguous: string[];
}

export interface AcceptResult {
  parsed: number;
  accepted: number;
  alreadyAccepted: number;
  unknown: string[];
  ambiguous: AcceptMatch[];
  marker: string | null;
  matches: AcceptMatch[];
}

const norm = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z\s-]/g, "").replace(/\s+/g, " ").trim();

/** Names pasted from a screenshot: one per line, tolerating bullets, numbering and job titles. */
export function parseNames(raw: string): string[] {
  return raw.split(/\n+/)
    .map((l) => l.replace(/^\s*[-•*\d.)\]]+\s*/, "").trim())
    // A screenshot line is often "Name — Title at Company"; keep the name.
    .map((l) => l.split(/\s+[—–|·]\s+/)[0].trim())
    .filter((l) => l.length > 1 && l.split(/\s+/).length <= 5)
    .filter((l) => !/^\d+(st|nd|rd|th)?$/i.test(l));
}

export async function getAcceptMarker(): Promise<{ marker: string | null; at: string | null }> {
  const { data } = await db.from("outreach_events")
    .select("meta, at").eq("event", MARKER_KIND)
    .order("at", { ascending: false }).limit(1).maybeSingle();
  const meta = (data?.meta ?? {}) as { name?: string };
  return { marker: meta.name ?? null, at: (data?.at as string) ?? null };
}

/**
 * Record the batch as accepted and start their LinkedIn cadence from NOW.
 *
 * The plan's LinkedIn day_offsets describe SPACING, not calendar position — the banner goes out
 * today, follow-up 1 two days later, follow-up 2 three days after that. Anchoring on acceptance
 * is the whole point: a cadence dated from when the cold email was sent would have the follow-ups
 * already overdue by the time somebody accepts a fortnight later.
 */
export async function importAccepted(
  raw: string, opts: { dryRun?: boolean } = {}
): Promise<AcceptResult> {
  const names = parseNames(raw);
  const res: AcceptResult = {
    parsed: names.length, accepted: 0, alreadyAccepted: 0,
    unknown: [], ambiguous: [], marker: null, matches: [],
  };
  if (!names.length) return res;

  const contacts = await fetchAllPages<Row>((f, t) => db.from("contacts")
    .select("id, full_name, company, linkedin_url, linkedin_status, hold, status, tier, dream100, value_plan")
    .not("linkedin_url", "is", null).range(f, t));

  const byName = new Map<string, Row[]>();
  for (const c of contacts) {
    const k = norm(c.full_name ?? "");
    if (!k) continue;
    const arr = byName.get(k) ?? [];
    arr.push(c);
    byName.set(k, arr);
  }

  for (const name of names) {
    let hits = byName.get(norm(name)) ?? [];
    // an old lead-list twin next to the Dream 100 card (Henrik): the card is the one he invited
    if (hits.length > 1 && hits.filter((h) => h.dream100).length === 1) hits = hits.filter((h) => h.dream100);
    if (!hits.length) { res.unknown.push(name); continue; }
    if (hits.length > 1) {
      const m: AcceptMatch = {
        name, contactId: null, matched: null, company: null,
        ambiguous: hits.map((h) => `${h.full_name} · ${h.company ?? "no company"}`),
      };
      res.ambiguous.push(m); res.matches.push(m);
      continue;
    }
    const c = hits[0];
    const match: AcceptMatch = {
      name, contactId: c.id, matched: c.full_name, company: c.company, ambiguous: [],
    };
    res.matches.push(match);

    if (c.dream100) {
      const v = sanitizePlan(c.value_plan);
      if (v.li_accepted_at) { res.alreadyAccepted += 1; continue; }
      if (opts.dryRun) { res.accepted += 1; continue; }
      const at = new Date().toISOString();
      await updateValuePlan(c.id, { li_accepted_at: at, li_invited_at: v.li_invited_at ?? at });
      await db.from("contacts").update({ linkedin_status: "connected" }).eq("id", c.id);
      res.accepted += 1;
      continue;
    }
    if (c.linkedin_status === "connected") { res.alreadyAccepted += 1; continue; }
    if (opts.dryRun) { res.accepted += 1; continue; }

    await db.from("contacts").update({ linkedin_status: "connected" }).eq("id", c.id);
    await startLinkedInCadence(c.id, c.tier);
    res.accepted += 1;
  }

  // The marker is the FIRST name in the batch — the top of the newest screenshot, i.e. his most
  // recent connection. Next time he screenshots from the new top and stops when he reaches it.
  res.marker = names[0] ?? null;
  if (!opts.dryRun && res.marker) {
    await db.from("outreach_events").insert({
      event: MARKER_KIND, meta: { name: res.marker, batch: names.length },
    });
  }
  return res;
}

/**
 * Date the LinkedIn steps from this moment, creating them if the contact predates the cadence.
 *
 * Existing contacts were materialised under the old plan, which had a connect step at seq 3 and
 * one DM at seq 4. Rather than renumber 22,000 rows on an instance that has already been taken
 * down once by disk IO, the LinkedIn steps are (re)written per contact at the moment they are
 * actually needed — which is exactly when somebody accepts.
 */
export async function startLinkedInCadence(contactId: string, tier: Contact["tier"]): Promise<void> {
  const key = sequenceKeyFor(tier ?? "standard");
  const plan = linkedInSteps(key);
  if (!plan.length) return;

  const { data: existing } = await db.from("touches")
    .select("id, seq, channel, status, template_key, sequence_key")
    .eq("contact_id", contactId);
  const rows = (existing ?? []) as Pick<Touch,
    "id" | "seq" | "channel" | "status" | "template_key" | "sequence_key">[];

  // A connect step from the old plan is not a thing any more. Retire it rather than leave a
  // pending touch for a step that no longer exists in any cadence.
  const connects = rows.filter((t) => t.channel === "linkedin_connect" && t.status === "pending");
  for (const t of connects) {
    await db.from("touches").update({
      status: "skipped", outcome: "not_tracked", due_at: null,
      note: "connects are worked outside the dashboard and are not tracked",
      completed_at: new Date().toISOString(),
    }).eq("id", t.id);
  }

  const base = Date.now();
  const firstOffset = plan[0].day_offset;

  // ⚠ A MISSING STEP GOES IN AT A FREE SEQ, NOT AT THE PLAN'S SEQ.
  //
  // The unique key is (contact_id, sequence_key, seq) and the upsert below ignores duplicates, so
  // inserting at the plan's own number is silently a no-op whenever that slot is already occupied
  // by an older cadence. Live data as of 2026-08-24: 22,000 rows still carry the pre-reorder
  // numbering (li_dm_first at seq 4, li_fu_1 at 8, li_fu_2 at 9) and 500 contacts have a retired
  // linkedin_connect touch sitting at seq 3 — which is exactly where LinkedIn-first puts li_fu_2.
  // Those contacts would have accepted, been given a banner and two follow-ups, and never received
  // the last one: no li_fu_2, so the lane never completes and the company→email handoff never
  // fires for them. Renumbering the existing rows is not on the table — this instance has already
  // been taken offline once by disk IO.
  const usedSeqs = new Set(rows.filter((t) => t.sequence_key === key).map((t) => t.seq));
  let nextFreeSeq = Math.max(0, ...usedSeqs) + 1;
  // Plan seq → the seq this contact's row actually carries, so a dependency written on an inserted
  // row points at a step that EXISTS. isEligible() treats an unresolvable depends_on_seq as "not in
  // this plan" and lets the touch through, which would let a follow-up jump the message it follows.
  const actualSeq = new Map<number, number>();

  for (const step of plan) {
    const dueAt = new Date(base + (step.day_offset - firstOffset) * 86_400_000).toISOString();
    const match = rows.find((t) => t.template_key === step.template_key && t.channel === "linkedin_dm");

    if (match) {
      actualSeq.set(step.seq, match.seq);
      // Never re-date something already worked — that would re-send it.
      if (match.status !== "pending") continue;
      await db.from("touches").update({ due_at: dueAt }).eq("id", match.id).eq("status", "pending");
      continue;
    }
    const seq = usedSeqs.has(step.seq) ? nextFreeSeq++ : step.seq;
    usedSeqs.add(seq);
    actualSeq.set(step.seq, seq);
    const dependsOn = step.depends_on_seq == null
      ? null
      : actualSeq.get(step.depends_on_seq)
        ?? rows.find((t) => t.sequence_key === key
          && t.template_key === plan.find((s) => s.seq === step.depends_on_seq)?.template_key)?.seq
        ?? step.depends_on_seq;
    await db.from("touches").upsert({
      contact_id: contactId,
      sequence_key: key,
      seq, channel: step.channel, day_offset: step.day_offset,
      label: step.label, hint: step.hint ?? null, auto: false,
      template_key: step.template_key,
      depends_on_seq: dependsOn,
      depends_on_outcome: step.depends_on_outcome ?? null,
      status: "pending", due_at: dueAt,
    }, { onConflict: "contact_id,sequence_key,seq", ignoreDuplicates: true });
  }

  // ⚠ THE SECOND ANCHOR.
  //
  // anchorPlan() used to be the only thing that ever dated a plan, and it was called from exactly
  // one place: lib/outreach-send.ts, on the FIRST EMAIL going out. That was safe while the cadence
  // opened with an email. Under LinkedIn-first it is not — a contact can go banner → follow-up →
  // follow-up and never send an email at all, so nothing would ever date the email steps and the
  // person would silently fall out of the cadence the moment LinkedIn ran out of moves.
  //
  // Acceptance is the moment the whole plan becomes real, so it dates the email lane too — behind
  // the LinkedIn lane, at the plan's own spacing.
  const em = emailSteps(key);
  if (em.length) {
    const gapDays = Math.max(0, em[0].day_offset - plan[0].day_offset);
    await dateEmailStepsFrom(contactId, tier, new Date(base + gapDays * 86_400_000).toISOString());
  }
}

/**
 * Give a contact's UNDATED email touches their dates, starting at `fromIso`.
 *
 * Two callers, one rule: the email lane starts when it is told to and keeps the PLAN's spacing
 * (observation → +3d proof → +7d close), measured from the first email step rather than from the
 * sequence anchor. Called on acceptance (dated behind the LinkedIn lane) and again by the
 * company→email handoff in lib/outreach-day.ts when the last LinkedIn follow-up completes — the
 * second call is belt and braces for contacts materialised before this existed.
 *
 * ⚠ Only touches that are still `pending` AND still undated are moved. A dated touch may already
 * have been worked, hand-scheduled, or deferred by the send lane; re-dating one is how you send
 * somebody the same email twice. Matched on template_key, never on seq — 22,000 rows still carry
 * the pre-reorder numbering and will never be renumbered on an instance that has already been
 * taken offline once by disk IO.
 */
export async function dateEmailStepsFrom(
  contactId: string, tier: Contact["tier"], fromIso: string
): Promise<number> {
  const key = sequenceKeyFor(tier ?? "standard");
  const steps = emailSteps(key);
  if (!steps.length) return 0;
  const base = steps[0].day_offset;

  const { data, error } = await db.from("touches")
    .select("id, template_key, day_offset")
    .eq("contact_id", contactId).eq("channel", "email").eq("status", "pending")
    .is("due_at", null);
  if (error) throw new Error(`dateEmailStepsFrom: ${error.message}`);

  let dated = 0;
  for (const row of (data ?? []) as { id: string; template_key: string | null; day_offset: number }[]) {
    const step = steps.find((s) => s.template_key === row.template_key);
    // A row whose template_key is not in the current plan keeps its own stored offset — it belongs
    // to a cadence this contact is still mid-way through, and guessing a position for it is worse
    // than leaving its spacing alone.
    const offset = step ? step.day_offset - base : Math.max(0, row.day_offset - base);
    const { data: moved, error: upErr } = await db.from("touches")
      .update({ due_at: addDays(fromIso, Math.max(0, offset)) })
      .eq("id", row.id).eq("status", "pending").is("due_at", null)
      .select("id");
    if (upErr) throw new Error(`dateEmailStepsFrom: ${upErr.message}`);
    // Counted from what the DATABASE returned, not from the loop — two scripts in this repo have
    // already reported work they did not do.
    dated += moved?.length ?? 0;
  }
  return dated;
}
