// Carry the /track board off `leads` and onto `contacts` + `touches`.
//
// WHY THIS EXISTS
//
// /track is the board Adam works every day, and it read the LEGACY `leads` table. The rest of the
// system moved to contacts + touches months ago, so the same person existed twice with nothing
// joining them — and because only ONE side was being worked, the two never argued out loud. They
// disagree quietly instead:
//
//   Verified live 2026-08-24, before this ran:
//     · 568 leads on the board, 567 of them with a matching contact (one orphan).
//     · 145 of those leads have a follow-up DUE. On the touches side only 37 LinkedIn touches were
//       due at all — the other ~150 were sitting as `pending` with NO due_at, and an undated touch
//       can never come due. That is the "152 invisible follow-ups" Today could not see.
//     · 36 leads have a Loom out and there were ZERO post_loom touches in the database.
//     · 36 leads at `loom_queued` mapped to contacts still at `active` — the backfill had no
//       status to carry it to.
//
// So the merge is not an API rewrite, it is a data carry-over. The legacy row is the TRUTH about
// what Adam actually did by hand (he logged every send); the touch rows are the truth about the
// PLAN. This script reconciles the first onto the second.
//
// THREE THINGS IT IS CAREFUL ABOUT
//
//   1. Every touch it completes carries a `note` beginning "carried from /track". lib/funnel.ts
//      counts today's hand-worked touches as `completed_at >= midnight AND note IS NULL`,
//      precisely so an import cannot report 1,088 messages sent on a day nothing was sent.
//      A note-less backfill would make the scoreboard lie on the very first day.
//
//   2. It NEVER dates an `auto` touch. Email sends itself. Handing 145 email touches a due date
//      in the past would have the next cron tick mail 145 people at once.
//
//   3. It never calls materializePlan(). The plan was renumbered when LinkedIn moved to the
//      front, so the code plan's seq 1 is `li_dm_first` while thousands of existing rows still
//      hold `email_observation` at seq 1. An upsert on (contact_id, sequence_key, seq) with
//      ignoreDuplicates would silently DROP the banner step. Missing steps are inserted at a seq
//      that is free for that contact, and matched on template_key everywhere else.
//
//   npx tsx scripts/track-merge.mts --dry      # report only, writes nothing
//   npx tsx scripts/track-merge.mts            # apply
//   npx tsx scripts/track-merge.mts --verify   # compare the legacy board with the rebuilt one
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { fetchAllPages } = await import("../lib/supabase");
const { planByKey } = await import("../lib/sequence-plan");

const dry = process.argv.includes("--dry");
const verifyOnly = process.argv.includes("--verify");

const NOTE = "carried from /track";
const LI_KEYS = ["li_dm_first", "li_fu_1", "li_fu_2"] as const;
const HV_FIRST = "li_dm_high_value";

type Lead = {
  id: string; full_name: string; company: string | null; status: string;
  sequence_status: string | null; message_count: number | null;
  next_followup_at: string | null; last_messaged_at: string | null;
  loom_sent: boolean | null; loom_step: number | null; loom_next_at: string | null;
  loom_sent_at: string | null; loom_status: string | null;
  is_important: boolean | null; language: string | null;
};
type Contact = {
  id: string; legacy_lead_id: string | null; full_name: string | null; status: string;
  hold: string | null; tier: "standard" | "high_value"; loom_sent_at: string | null;
  replied_at: string | null; booked_at: string | null; reply_intent: string | null;
  reply_body: string | null; is_important: boolean | null; language: string | null;
};
type Touch = {
  id: string; contact_id: string; sequence_key: string; seq: number; channel: string;
  template_key: string | null; status: string; due_at: string | null; auto: boolean;
  completed_at: string | null; note: string | null; day_offset: number;
};

const BOARD_STATUSES = ["to_contact", "message_sent", "replied", "loom_queued", "call_booked", "declined", "closed"];

const leads = await fetchAllPages<Lead>((f, t) => db.from("leads")
  .select("id,full_name,company,status,sequence_status,message_count,next_followup_at,last_messaged_at,loom_sent,loom_step,loom_next_at,loom_sent_at,loom_status,is_important,language")
  .in("status", BOARD_STATUSES).range(f, t));

const contacts: Contact[] = [];
for (let i = 0; i < leads.length; i += 100) {
  const { data, error } = await db.from("contacts")
    .select("id,legacy_lead_id,full_name,status,hold,tier,loom_sent_at,replied_at,booked_at,reply_intent,reply_body,is_important,language")
    .in("legacy_lead_id", leads.slice(i, i + 100).map((l) => l.id));
  if (error) throw new Error(error.message);
  contacts.push(...((data ?? []) as Contact[]));
}
const byLead = new Map(contacts.map((c) => [c.legacy_lead_id!, c]));

const touches: Touch[] = [];
for (let i = 0; i < contacts.length; i += 100) {
  const { data, error } = await db.from("touches")
    .select("id,contact_id,sequence_key,seq,channel,template_key,status,due_at,auto,completed_at,note,day_offset")
    .in("contact_id", contacts.slice(i, i + 100).map((c) => c.id));
  if (error) throw new Error(error.message);
  touches.push(...((data ?? []) as Touch[]));
}
const perContact = new Map<string, Touch[]>();
for (const t of touches) (perContact.get(t.contact_id) ?? perContact.set(t.contact_id, []).get(t.contact_id)!).push(t);

console.log(`leads on the board: ${leads.length} · matched contacts: ${contacts.length} · their touches: ${touches.length}`);

// ─────────────────────────────────────────────────────────────────────────────
// verify — the legacy board vs the rebuilt one, person by person
// ─────────────────────────────────────────────────────────────────────────────
if (verifyOnly) {
  const { buildTrackBoard } = await import("../lib/track-board");
  const board = await buildTrackBoard({ archive: true });
  const now = Date.now();

  // The legacy columns, recomputed here from `leads` exactly as the old /api/track did.
  const notParked = (l: Lead) => !["snoozed", "saved"].includes(l.sequence_status ?? "");
  const notTerminal = (l: Lead) => !["call_booked", "declined", "closed"].includes(l.status);
  const isDue = (l: Lead) => !!l.next_followup_at && new Date(l.next_followup_at).getTime() <= now;
  const legacy: Record<string, Lead[]> = {
    responded: leads.filter((l) => l.status === "replied" && !l.loom_sent && notParked(l)),
    sendLoom: leads.filter((l) => l.status === "loom_queued" && !l.loom_sent && notParked(l)),
    loomSent: leads.filter((l) => !!l.loom_sent && notParked(l) && notTerminal(l)),
    comeBack: leads.filter((l) => l.sequence_status === "snoozed"),
    booked: leads.filter((l) => l.status === "call_booked"),
    saidNo: leads.filter((l) => l.status === "declined"),
    waiting: [], fu1: [], waitingFu2: [], fu2: [], noReply: [],
  };
  const inFlow = leads.filter((l) => l.status === "message_sent" && !l.loom_sent && notParked(l));
  for (const l of inFlow) {
    const mc = l.message_count || 1;
    if (mc >= 3) legacy.noReply.push(l);
    else if (mc <= 1) (isDue(l) ? legacy.fu1 : legacy.waiting).push(l);
    else (isDue(l) ? legacy.fu2 : legacy.waitingFu2).push(l);
  }

  const nameOf = (s: string | null) => (s ?? "").trim().toLowerCase();
  const cols: [string, Lead[], { full_name: string | null }[]][] = [
    ["responded", legacy.responded, board.stages.responded],
    ["sendLoom", legacy.sendLoom, board.stages.sendLoom],
    ["loomSent", legacy.loomSent, board.stages.loomSent],
    ["comeBack", legacy.comeBack, board.stages.comeBack],
    ["fu1 (due)", legacy.fu1, board.stages.fu1],
    ["fu2 (due)", legacy.fu2, board.stages.fu2],
    ["waiting", legacy.waiting, board.stages.waiting],
    ["waitingFu2", legacy.waitingFu2, board.stages.waitingFu2],
    ["booked", legacy.booked, board.archive.booked],
    ["saidNo", legacy.saidNo, board.archive.saidNo],
  ];
  let bad = 0;
  for (const [label, old, neu] of cols) {
    const a = new Set(old.map((l) => nameOf(l.full_name)));
    const b = new Set(neu.map((c) => nameOf(c.full_name)));
    const missing = [...a].filter((x) => !b.has(x));
    const extra = [...b].filter((x) => !a.has(x));
    // MISSING is a failure: someone the old board showed and the new one does not. EXTRA is the
    // whole point of the merge — people who were only ever in `contacts` (the acceptance import,
    // email repliers, the email backfill's parked rows) and whom the legacy board could not see.
    const flag = missing.length ? "✗" : extra.length ? "+" : "✓";
    if (missing.length) bad++;
    console.log(`${flag} ${label.padEnd(12)} legacy ${String(old.length).padStart(4)} · rebuilt ${String(neu.length).padStart(4)}` +
      (missing.length ? ` · missing ${missing.length}: ${missing.slice(0, 5).join(", ")}` : "") +
      (extra.length ? ` · extra ${extra.length}: ${extra.slice(0, 5).join(", ")}` : ""));
  }
  console.log(bad
    ? `\n✗ ${bad} column(s) LOST people. Do not trust the board until that is nil.`
    : "\n✓ No column lost anyone. Lines marked + gained people who were invisible on the old board.");
  process.exit(0);
}

// ─────────────────────────────────────────────────────────────────────────────
// apply
// ─────────────────────────────────────────────────────────────────────────────

const stats = {
  statusSet: 0, heldSet: 0, dmDone: 0, fu1Done: 0, fu2Done: 0,
  fu1Created: 0, fu2Created: 0, dated: 0, loomEnrolled: 0, loomStepsDone: 0, replyText: 0, orphans: 0,
};
type Patch = Record<string, unknown>;
const contactPatch = new Map<string, Patch>();
const patch = (id: string, p: Patch) => contactPatch.set(id, { ...(contactPatch.get(id) ?? {}), ...p });

// ── 1. status + hold ─────────────────────────────────────────────────────────
//
// The legacy board carries states the unified model expresses differently. `loom_queued` is the
// one with no direct equivalent: it means "they replied and said yes, record the Loom", so it
// becomes status=replied with reply_intent=interested — which is exactly what the new Send-loom
// column keys off. Without this those 36 people sit at `active` and vanish from the board.
const CLOSED_RANK: Record<string, number> = {
  new: 0, enriching: 0, scored: 1, ready: 1, active: 2,
  replied: 3, completed: 3, disqualified: 4, bounced: 4, unsubscribed: 4, booked: 5,
};
for (const l of leads) {
  const c = byLead.get(l.id);
  if (!c) { stats.orphans++; continue; }

  let want: string | null = null;
  const p: Patch = {};
  if (l.status === "call_booked") { want = "booked"; if (!c.booked_at) p.booked_at = l.last_messaged_at ?? new Date().toISOString(); }
  else if (l.status === "declined") { want = "disqualified"; p.disqualified = true; }
  else if (l.status === "replied") { want = "replied"; if (!c.replied_at) p.replied_at = l.last_messaged_at; }
  else if (l.status === "loom_queued") {
    want = "replied";
    if (!c.replied_at) p.replied_at = l.last_messaged_at;
    // The board's "yes" — it is what puts them in Send-loom rather than in Responded.
    if (!c.reply_intent) p.reply_intent = "interested";
  }
  // Never walk a contact BACKWARDS. A contact already booked must not be pulled down to
  // "replied" because the legacy row was never updated after the call was set.
  if (want && (CLOSED_RANK[want] ?? 0) > (CLOSED_RANK[c.status] ?? 0)) { p.status = want; stats.statusSet++; }
  else if (want && want === c.status) { /* already there */ }

  const hold = l.sequence_status === "snoozed" ? "snoozed" : l.sequence_status === "saved" ? "saved" : null;
  if (hold && !c.hold) { p.hold = hold; stats.heldSet++; }

  if (l.is_important && !c.is_important) p.is_important = true;
  if (l.language && !c.language) p.language = l.language;

  if (Object.keys(p).length) patch(c.id, p);
}

// ── 2. reply text ────────────────────────────────────────────────────────────
//
// The one genuinely better thing the old board had: the reply itself on the card. It lives in
// outreach_events.meta.text and nothing ever copied it across, so the rebuilt Responded column
// would have said "(reply text not captured)" for every single person.
const repliedLeads = leads.filter((l) => ["replied", "loom_queued"].includes(l.status));
if (repliedLeads.length) {
  const events: { lead_id: string; event: string; at: string; meta: { text?: string } | null }[] = [];
  for (let i = 0; i < repliedLeads.length; i += 100) {
    const { data } = await db.from("outreach_events").select("lead_id,event,at,meta")
      .in("lead_id", repliedLeads.slice(i, i + 100).map((l) => l.id)).eq("event", "replied")
      .order("at", { ascending: true });
    events.push(...((data ?? []) as typeof events));
  }
  const latest = new Map<string, string>();
  for (const e of events) if (e.meta?.text) latest.set(e.lead_id, e.meta.text);
  for (const l of repliedLeads) {
    const c = byLead.get(l.id);
    const text = latest.get(l.id);
    if (!c || !text || c.reply_body) continue;
    patch(c.id, { reply_body: text, last_reply_snippet: text.slice(0, 280) });
    stats.replyText++;
  }
}

// ── 3. the LinkedIn stage ────────────────────────────────────────────────────
//
// message_count is what Adam actually sent by hand. 1 = the banner went out, 2 = follow-up 1 as
// well, 3 = both follow-ups. The touch rows lag behind that by design — nothing was writing to
// them from this board — so they are brought up to it here, and the lead's own next_followup_at
// becomes the due date of whatever comes next. That date is the whole point: it is what makes
// 145 people visible to dueTouches() and therefore to Today.
const touchUpdates: { id: string; patch: Patch }[] = [];
const touchInserts: Record<string, unknown>[] = [];
const stdPlan = planByKey("standard");

for (const l of leads) {
  const c = byLead.get(l.id);
  if (!c) continue;
  const mine = perContact.get(c.id) ?? [];
  const key = c.tier === "high_value" ? "high_value" : "standard";
  const li = mine.filter((t) => t.sequence_key === key && t.channel === "linkedin_dm");
  const find = (k: string) => li.find((t) => t.template_key === k);
  // The high-value cadence opens with its own first DM; after that it uses the same two follow-ups.
  const first = find(key === "high_value" ? HV_FIRST : "li_dm_first") ?? find("li_dm_first");

  // ENSURE THE WHOLE LINKEDIN LANE EXISTS BEFORE ANYTHING ELSE.
  //
  // Verified live before this ran: of the 145 people with a follow-up due on the old board, not
  // one had a `li_fu_1` row and NOT ONE of the 567 had a `li_fu_2` row. The plan only grew its
  // two follow-ups after these contacts were materialised, and the earlier backfill created
  // follow-up 1 for a different population (the acceptance import). So the board had people
  // owed a follow-up and no row to hang it on — completing and dating below would have found
  // nothing to complete or date, which is exactly what a first dry run reported: dated 0.
  const seqUsed = new Set(mine.map((t) => t.seq));
  let nextSeq = Math.max(0, ...mine.map((t) => t.seq)) + 1;
  const ensure = (templateKey: "li_fu_1" | "li_fu_2", dependsOn: number | null): Touch | undefined => {
    const found = find(templateKey);
    if (found) return found;
    // Only for people who are actually in the LinkedIn lane. Creating follow-ups for someone
    // whose banner step does not exist would invent a cadence nobody started.
    if (!first) return undefined;
    const planned = stdPlan.find((s) => s.template_key === templateKey);
    while (seqUsed.has(nextSeq)) nextSeq++;
    const seq = nextSeq++;
    seqUsed.add(seq);
    const row: Record<string, unknown> = {
      contact_id: c.id, sequence_key: key, seq, channel: "linkedin_dm",
      day_offset: planned?.day_offset ?? (templateKey === "li_fu_1" ? 2 : 5),
      label: planned?.label ?? (templateKey === "li_fu_1" ? "LinkedIn follow-up 1" : "LinkedIn follow-up 2"),
      hint: planned?.hint ?? null, auto: false, template_key: templateKey,
      depends_on_seq: dependsOn, depends_on_outcome: null, status: "pending", due_at: null,
    };
    touchInserts.push(row);
    if (templateKey === "li_fu_1") stats.fu1Created++; else stats.fu2Created++;
    // Hand back a stand-in carrying the insert's index, so the dating step below can write the
    // due date onto the row that is about to be created rather than issuing a second UPDATE.
    const stand = { ...(row as unknown as Touch), id: `insert:${touchInserts.length - 1}` };
    mine.push(stand);
    li.push(stand);
    return stand;
  };
  const fu1 = ensure("li_fu_1", first?.seq ?? null);
  const fu2 = ensure("li_fu_2", fu1?.seq ?? null);

  const mc = Math.max(0, l.message_count ?? 0);
  const at = l.last_messaged_at ?? new Date().toISOString();
  const complete = (t: Touch | undefined, which: "dmDone" | "fu1Done" | "fu2Done") => {
    if (!t || t.status !== "pending") return;
    const patch = { status: "done", completed_at: at, note: `${NOTE} (message_count=${mc})` };
    if (t.id.startsWith("insert:")) Object.assign(touchInserts[Number(t.id.slice(7))], patch);
    else touchUpdates.push({ id: t.id, patch });
    t.status = "done";
    stats[which]++;
  };
  if (mc >= 1) complete(first, "dmDone");
  if (mc >= 2) complete(fu1, "fu1Done");
  if (mc >= 3) complete(fu2, "fu2Done");

  // Date the next outstanding LinkedIn step from the legacy schedule. THIS is the line that makes
  // 145 invisible follow-ups visible: an undated touch can never come due, so until it runs those
  // people exist in the database and appear in no queue anywhere.
  //
  // Only for a live, unparked conversation — a snoozed or archived lead must not come back from
  // the dead carrying a due date.
  const live = l.status === "message_sent" && (l.sequence_status ?? "active") === "active" && !l.loom_sent;
  if (live && l.next_followup_at) {
    const next = [first, fu1, fu2].find((t) => t && t.status === "pending");
    if (next && !next.due_at) {
      if (next.id.startsWith("insert:")) touchInserts[Number(next.id.slice(7))].due_at = l.next_followup_at;
      else touchUpdates.push({ id: next.id, patch: { due_at: l.next_followup_at } });
      stats.dated++;
    }
  }
}

// ── 4. the post-Loom sequence ────────────────────────────────────────────────
//
// 36 people have had the biggest thing Adam gives away — a personal Loom — and there were ZERO
// post_loom touches in the database. The eight follow-ups existed only as columns on `leads`,
// which is why they were invisible everywhere except this one board.
const loomPlan = planByKey("post_loom");
const loomLeads = leads.filter((l) => l.loom_sent && byLead.get(l.id));
for (const l of loomLeads) {
  const c = byLead.get(l.id)!;
  const mine = perContact.get(c.id) ?? [];
  const existing = mine.filter((t) => t.sequence_key === "post_loom");
  const anchor = c.loom_sent_at ?? l.loom_sent_at ?? l.last_messaged_at ?? new Date().toISOString();
  if (!c.loom_sent_at) patch(c.id, { loom_sent_at: anchor });

  if (!existing.length) {
    const usedSeq = new Set(mine.map((t) => t.seq));
    // post_loom is its own sequence_key so its seq space is independent of the standard plan's.
    const step = Math.max(0, l.loom_step ?? 0);
    for (const s of loomPlan) {
      const done = s.seq <= step;
      touchInserts.push({
        contact_id: c.id, sequence_key: "post_loom", seq: s.seq, channel: s.channel,
        day_offset: s.day_offset, label: s.label, hint: s.hint ?? null, auto: s.auto,
        template_key: s.template_key, depends_on_seq: s.depends_on_seq ?? null,
        depends_on_outcome: s.depends_on_outcome ?? null,
        status: done ? "done" : "pending",
        completed_at: done ? anchor : null,
        note: done ? `${NOTE} (loom_step=${step})` : null,
        // Only the NEXT step gets a date, from the legacy loom_next_at. The rest date themselves
        // as each one is worked (scheduleNextStep), so an eight-step backlog cannot fire at once.
        due_at: !done && s.seq === step + 1 ? (l.loom_next_at ?? anchor) : null,
      });
      if (done) stats.loomStepsDone++;
    }
    void usedSeq;
    stats.loomEnrolled++;
  }
}

console.log("\nplanned:", JSON.stringify(stats, null, 0));
console.log(`contact patches: ${contactPatch.size} · touch updates: ${touchUpdates.length} · touch inserts: ${touchInserts.length}`);

if (dry) { console.log("\n--dry — nothing written."); process.exit(0); }

// A thousand small writes against a nano instance WILL drop one. The first apply died on a bare
// `TypeError: fetch failed` two hundred rows in, having already written the contact patches —
// leaving the carry-over half done with no way to tell which half. Retry, then fail loudly.
async function withRetry<T>(what: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); }
    catch (e) {
      if (attempt >= 4) throw new Error(`${what} failed after ${attempt} attempts: ${e instanceof Error ? e.message : String(e)}`);
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
}

let wrote = 0;
for (const [id, p] of contactPatch) {
  await withRetry(`contacts ${id}`, async () => {
    const { error } = await db.from("contacts").update(p).eq("id", id);
    if (error) throw new Error(error.message);
  });
  wrote++;
}
console.log(`contacts updated: ${wrote}`);

let tw = 0;
for (const u of touchUpdates) {
  // .eq("status","pending") on the completions is deliberate: if something else worked this touch
  // while the script was running, the live state wins and the carry-over quietly skips it.
  await withRetry(`touches ${u.id}`, async () => {
    let q = db.from("touches").update(u.patch).eq("id", u.id);
    if (u.patch.status === "done") q = q.eq("status", "pending");
    const { error } = await q;
    if (error) throw new Error(error.message);
  });
  tw++;
}
console.log(`touches updated: ${tw}`);

for (let i = 0; i < touchInserts.length; i += 200) {
  await withRetry(`touch insert batch ${i}`, async () => {
    const { error } = await db.from("touches")
      .upsert(touchInserts.slice(i, i + 200), { onConflict: "contact_id,sequence_key,seq", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  });
}
console.log(`touches inserted: ${touchInserts.length}`);
console.log("\nDone. Run with --verify to compare the legacy board against the rebuilt one.");
