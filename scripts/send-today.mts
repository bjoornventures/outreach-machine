// Get a real batch of first emails out today.
//
// Three things this does that the plain runner does not:
//   1. RE-SCORES the candidates first. A bulk run earlier fell back to a neutral 50/B with the
//      reason "auto (scorer unavailable)" for 107 of 123 contacts — a transient failure, not a
//      broken scorer. Mailing an unqualified list from warming domains is how a sending domain
//      earns a reputation it cannot undo.
//   2. Drops anyone who scores below the B threshold on the honest re-score.
//   3. Pulls the survivors' first email forward to now, since the pacing had future-dated them.
//
// It does NOT send. It prepares and previews; `--send` is a separate, explicit step.
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { firstEmailKeys } = await import("../lib/sequence-plan");
const FIRST_EMAIL_KEYS = firstEmailKeys();
const { db } = await import("../lib/db");
const { fetchAllPages } = await import("../lib/supabase");
const { scoreContact } = await import("../lib/outreach-scoring");
const { mailboxCapacities } = await import("../lib/email-send");
const { CLOSED_CONTACT_STATUSES } = await import("../lib/types");
const CLOSED = CLOSED_CONTACT_STATUSES as string[];

const SEND = process.argv.includes("--send");
const N = Number(process.argv[process.argv.indexOf("--n") + 1]) || 25;
const MIN_SCORE = 45; // the B threshold used by every rubric

type C = Record<string, unknown> & {
  id: string; full_name: string | null; company: string | null; email: string | null;
  hold: string | null; status: string; score: number | null; score_reason: string | null;
  generated: { steps?: { subject?: string; body?: string }[] } | null;
  thread_message_id: string | null; email_status: string;
};

const all = await fetchAllPages<C>((f, t) => db.from("contacts").select("*").range(f, t));
const candidates = all.filter((c) =>
  !c.hold && !CLOSED.includes(c.status) && c.email && !c.thread_message_id &&
  ["unknown", "found", "valid"].includes(c.email_status) &&
  Array.isArray(c.generated?.steps) && !!c.generated?.steps?.[0]?.body?.trim());

const caps = await mailboxCapacities();
const capacity = caps.reduce((s, x) => s + x.remaining, 0);
const target = Math.min(N, capacity);
console.log(`${candidates.length} have a written first email · capacity today ${capacity} · aiming for ${target}\n`);

// Re-score a generous slice so dropped ones can be replaced without a second pass.
const slice = candidates.slice(0, Math.min(candidates.length, target + 12));
const scored: { c: C; score: number; tier: string; reason: string }[] = [];
for (const c of slice) {
  process.stdout.write(`  scoring ${(c.full_name ?? "?").slice(0, 20).padEnd(20)} `);
  try {
    const s = await scoreContact(c as never);
    await db.from("contacts").update({
      score: s.score, score_tier: s.tier, score_reason: s.reason,
      score_breakdown: s.breakdown, disqualified: s.disqualified,
    }).eq("id", c.id);
    console.log(`${s.score}/${s.tier}${s.disqualified ? " DQ" : ""}`);
    if (!s.disqualified && s.score >= MIN_SCORE) scored.push({ c, score: s.score, tier: s.tier, reason: s.reason });
  } catch (e) {
    console.log(`failed (${e instanceof Error ? e.message.slice(0, 40) : "?"}) — skipped`);
  }
  if (scored.length >= target) break;
}

scored.sort((a, b) => b.score - a.score);
const pick = scored.slice(0, target);
console.log(`\n${pick.length} passed (>= ${MIN_SCORE}, not disqualified)\n`);
for (const p of pick) {
  console.log(`  ${String(p.score).padStart(3)}/${p.tier}  ${(p.c.full_name ?? "-").padEnd(18)} ${(p.c.company ?? "-").padEnd(30)} ${p.c.email}`);
}

// Pull their first email forward so the runner will pick it up now.
const ids = pick.map((p) => p.c.id);
let pulled = 0;
for (let i = 0; i < ids.length; i += 100) {
  const { data } = await db.from("touches").select("id")
    // BY TEMPLATE_KEY, NEVER BY SEQ. Under the LinkedIn-first plans the first email is seq 4;
    // seq 1 is the banner. `seq = 1` therefore matched only contacts whose touches were
    // materialised under the OLD email-first numbering — 18 legacy rows, none of which had copy
    // — while the 194 contacts that were ready to send were unreachable. Hence "0 sent today".
    .in("contact_id", ids.slice(i, i + 100)).eq("channel", "email")
    .in("template_key", FIRST_EMAIL_KEYS).eq("status", "pending");
  for (const t of data ?? []) {
    await db.from("touches").update({ due_at: new Date().toISOString() }).eq("id", t.id).eq("status", "pending");
    pulled++;
  }
}
console.log(`\npulled ${pulled} first-email touch(es) forward to now.`);

// ── Everything else that is due must be pushed BACK ────────────────────────────
//
// The earlier pacing had already made 27 other first-emails due, and none of them has a
// written email — the sender would fall back to a generic template for people whose fit was
// never honestly scored. Sending those from warming domains is exactly the kind of volume that
// earns a sending reputation you cannot undo. They keep their place in the queue; they just do
// not go out in this batch.
const keep = new Set(ids);
const { data: dueAuto } = await db.from("touches")
  .select("id, contact_id").eq("auto", true).eq("status", "pending")
  .lte("due_at", new Date().toISOString());
let deferred = 0;
for (const t of dueAuto ?? []) {
  if (keep.has((t as { contact_id: string }).contact_id)) continue;
  await db.from("touches")
    .update({ due_at: new Date(Date.now() + 24 * 3600_000).toISOString() })
    .eq("id", (t as { id: string }).id).eq("status", "pending");
  deferred++;
}
console.log(`deferred ${deferred} unvetted auto touch(es) by a day.`);

if (!SEND) {
  console.log(`\nNothing sent. Re-run with --send to put these ${pick.length} on the wire.`);
} else {
  const { sendDueTouches } = await import("../lib/outreach-send");
  console.log(`\nsending…`);
  const res = await sendDueTouches({ limit: pick.length });
  console.log(`\n  attempted ${res.attempted}  sent ${res.sent}  failed ${res.failed}  bounced ${res.bounced}  skipped ${res.skipped}`);
  for (const o of res.outcomes.filter((x) => !x.ok)) {
    console.log(`    · ${o.contactId} ${o.skipped ?? o.error}`);
  }
}
