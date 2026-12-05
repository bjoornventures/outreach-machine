// Repair pass: give the migrated pipeline a schedule.
//
// THE BUG THIS FIXES. The LinkedIn funnel was STATUS-driven — a lead sat at `connect_sent`
// until a Connections.csv import flipped it to `accepted`, and /score surfaced it by status,
// never by date. The new model is DATE-driven: dueTouches() requires a due_at. The backfill
// only dated contacts that carried a legacy next_due_at / next_followup_at / loom_next_at, so
// every lead whose next action was implied by its status rather than scheduled by a date came
// across with a full plan and no dates at all — present in the database, invisible in the queue.
//
// Three things are done here, in this order:
//
//   1. RECONSTRUCT what legacy status proves. `outreach_events` only records dm_sent and the
//      follow-ups, so the backfill's history count never saw a connect request. A lead at
//      connect_sent has demonstrably had its connect sent; marking it done-with-outcome-pending
//      is what makes it read as "waiting on them" rather than "you still owe them a connect".
//
//   2. SKIP what can never be sent. 635 of these contacts have no email address. An email touch
//      on them would be picked up by every single runner tick and skipped again, forever.
//
//   3. ANCHOR the rest onto a paced schedule. Not all at once: the whole point is a queue that
//      matches what Adam can actually work in a day.
//
//   npx tsx scripts/repair-schedule.mts --dry
//   npx tsx scripts/repair-schedule.mts --manual-per-day 25
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { fetchAllPages } = await import("../lib/supabase");
const { planFor } = await import("../lib/sequence-plan");

const argv = process.argv;
const dry = argv.includes("--dry");
const arg = (name: string, dflt: number) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? Number(argv[i + 1]) : dflt;
};
const MANUAL_PER_DAY = arg("--manual-per-day", 25);
const AUTO_PER_DAY = arg("--auto-per-day", 30);
const DAY_MS = 86_400_000;

type Touch = {
  id: string; contact_id: string; seq: number; status: string; due_at: string | null;
  auto: boolean; channel: string; day_offset: number; sequence_key: string;
};
type Contact = {
  id: string; hold: string | null; status: string; email: string | null;
  linkedin_url: string | null; tier: "standard" | "high_value";
  legacy_lead_id: string | null; full_name: string | null;
};

const CLOSED = ["replied", "booked", "bounced", "unsubscribed", "disqualified", "completed"];

const touches = await fetchAllPages<Touch>((f, t) =>
  db.from("touches").select("id,contact_id,seq,status,due_at,auto,channel,day_offset,sequence_key").range(f, t));
const contacts = await fetchAllPages<Contact>((f, t) =>
  db.from("contacts").select("id,hold,status,email,linkedin_url,tier,legacy_lead_id,full_name").range(f, t));

const byContact = new Map<string, Touch[]>();
for (const t of touches) {
  const a = byContact.get(t.contact_id) ?? [];
  a.push(t); byContact.set(t.contact_id, a);
}

// Legacy LinkedIn state, which is the only record that a connect request was ever sent.
const leadIds = contacts.map((c) => c.legacy_lead_id).filter((x): x is string => !!x);
const leadState = new Map<string, { status: string; message_count: number; accepted_at: string | null }>();
for (let i = 0; i < leadIds.length; i += 200) {
  const { data } = await db.from("leads")
    .select("id,status,message_count,accepted_at").in("id", leadIds.slice(i, i + 200));
  for (const l of data ?? []) leadState.set(l.id, l as never);
}

const targets = contacts.filter((c) => {
  if (c.hold || CLOSED.includes(c.status)) return false;
  const ts = (byContact.get(c.id) ?? []).filter((t) => t.sequence_key !== "post_loom");
  const pending = ts.filter((t) => t.status === "pending");
  return pending.length > 0 && pending.every((t) => !t.due_at);
});

console.log(`${targets.length} live contacts with a plan and no schedule\n`);

const ops = { connectsMarked: 0, dmsMarked: 0, emailsSkipped: 0, anchored: 0, noNextStep: 0 };
const plan: { contact: Contact; nextSeq: number; nextChannel: string; auto: boolean; anchor: string; due: string }[] = [];

let manualCursor = 0, autoCursor = 0;
// Day 0 is TODAY, from 09:00. Slots earlier than the current time land already-due, which is
// deliberate: the backlog should produce work the moment this runs, not tomorrow morning.
const dayStart = new Date();
dayStart.setHours(9, 0, 0, 0);

for (const c of targets) {
  const ts = (byContact.get(c.id) ?? []).filter((t) => t.sequence_key !== "post_loom")
    .sort((a, b) => a.seq - b.seq);
  const legacy = c.legacy_lead_id ? leadState.get(c.legacy_lead_id) : undefined;
  const steps = planFor(c.tier);

  const willDo: { id: string; status: string; outcome?: string; note: string }[] = [];

  // 1. What legacy status proves.
  if (legacy) {
    const connectSent = ["connect_sent", "accepted", "scored", "message_queued", "message_sent",
                         "replied", "loom_queued", "call_booked"].includes(legacy.status);
    const accepted = Boolean(legacy.accepted_at) ||
      ["accepted", "scored", "message_queued", "message_sent", "replied", "loom_queued", "call_booked"]
        .includes(legacy.status);
    for (const t of ts) {
      if (t.channel === "linkedin_connect" && t.status === "pending" && connectSent) {
        willDo.push({ id: t.id, status: "done", outcome: accepted ? "accepted" : "pending",
          note: "carried from legacy lead status" });
      }
      if (t.channel === "linkedin_dm" && t.status === "pending" && (legacy.message_count ?? 0) > 0) {
        willDo.push({ id: t.id, status: "done", outcome: "sent", note: "carried from legacy message_count" });
      }
    }
  }

  // 2. Email steps that can never be sent.
  if (!c.email) {
    for (const t of ts) {
      if (t.channel === "email" && t.status === "pending") {
        willDo.push({ id: t.id, status: "skipped", outcome: "no_email", note: "no email address on file" });
      }
    }
  }

  const consumed = new Set(willDo.map((w) => w.id));
  const remaining = ts.filter((t) => t.status === "pending" && !consumed.has(t.id));
  if (!remaining.length) { ops.noNextStep++; if (!dry) await applyMarks(willDo); continue; }

  // 3. Anchor so the next real step lands on its paced day.
  const next = remaining[0];
  const step = steps.find((s) => s.seq === next.seq);
  const dayOffset = step?.day_offset ?? next.day_offset;
  const isAuto = next.auto;
  const slot = isAuto ? autoCursor++ : manualCursor++;
  const perDay = isAuto ? AUTO_PER_DAY : MANUAL_PER_DAY;
  const dayIndex = Math.floor(slot / perDay);

  // Spread within the working day so a day's batch is not one timestamp.
  const minuteInDay = (slot % perDay) * Math.floor((8 * 60) / perDay);
  const dueMs = dayStart.getTime() + dayIndex * DAY_MS + minuteInDay * 60_000;
  const anchorMs = dueMs - dayOffset * DAY_MS;

  plan.push({
    contact: c, nextSeq: next.seq, nextChannel: next.channel, auto: isAuto,
    anchor: new Date(anchorMs).toISOString(), due: new Date(dueMs).toISOString(),
  });

  for (const w of willDo) {
    if (w.status === "done") { if (w.outcome === "sent") ops.dmsMarked++; else ops.connectsMarked++; }
    else ops.emailsSkipped++;
  }
  ops.anchored++;

  if (!dry) {
    await applyMarks(willDo);
    // Date only the still-pending, still-undated steps.
    for (const t of ts) {
      if (t.status !== "pending" || t.due_at || consumed.has(t.id)) continue;
      const s = steps.find((x) => x.seq === t.seq);
      const off = s?.day_offset ?? t.day_offset;
      await db.from("touches")
        .update({ due_at: new Date(anchorMs + off * DAY_MS).toISOString() })
        .eq("id", t.id).eq("status", "pending").is("due_at", null);
    }
  }
}

async function applyMarks(marks: { id: string; status: string; outcome?: string; note: string }[]) {
  for (const m of marks) {
    await db.from("touches").update({
      status: m.status, outcome: m.outcome ?? null, note: m.note,
      completed_at: new Date().toISOString(), due_at: null,
    }).eq("id", m.id).eq("status", "pending");
  }
}

console.log(`${dry ? "DRY RUN — nothing written" : "APPLIED"}\n`);
console.log(`  connect steps marked sent      ${ops.connectsMarked}`);
console.log(`  DM steps marked sent           ${ops.dmsMarked}`);
console.log(`  email steps skipped (no email) ${ops.emailsSkipped}`);
console.log(`  contacts scheduled             ${ops.anchored}`);
console.log(`  contacts with nothing left     ${ops.noNextStep}`);

const byDay = new Map<string, { manual: number; auto: number }>();
for (const p of plan) {
  const k = p.due.slice(0, 10);
  const e = byDay.get(k) ?? { manual: 0, auto: 0 };
  if (p.auto) e.auto++; else e.manual++;
  byDay.set(k, e);
}
console.log(`\n  projected queue, first 10 days:`);
for (const [d, v] of [...byDay].sort().slice(0, 10)) {
  console.log(`    ${d}   ${String(v.manual).padStart(3)} by hand   ${String(v.auto).padStart(3)} auto-email`);
}
console.log(`\n  total days to work through the backlog: ${byDay.size}`);
