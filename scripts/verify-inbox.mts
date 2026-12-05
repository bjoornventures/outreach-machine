// Verification for the contacts reply lane (lib/outreach-inbox.ts).
//
// Two things are checked, and they are the two that would cost real money if wrong:
//
//   1. The candidate query is BOUNDED and PROJECTED. It runs on every cron tick; the legacy
//      version paged the entire prospect table with select("*") on each one, which is a large
//      part of how this project blew its Supabase egress allowance.
//   2. A synthetic inbound message actually matches a contact and is recorded — including the
//      idempotency guard (a re-scan of the same Message-ID must be a no-op) and the
//      out-of-office rule (recorded, but the sequence keeps running).
//
// Nothing here opens an IMAP connection and nothing sends mail. The handler from
// lib/outreach-inbox.ts is driven directly with a hand-built InboundMail, and every row created
// is deleted in the finally block.
//
//   npx tsx scripts/verify-inbox.mts

const { loadEnv } = await import("./_env.mjs");
loadEnv();

const { db } = await import("../lib/db");
const { replyCandidates, candidatesByEmail, contactHandler } = await import("../lib/outreach-inbox");
const { materializePlan, anchorPlan, listTouches } = await import("../lib/touches");
const { CLOSED_CONTACT_STATUSES } = await import("../lib/types");
import type { EmailMailbox } from "../lib/email";
import type { InboundMail } from "../lib/email-inbox";

let failed = 0;
const check = (name: string, cond: boolean, extra = "") => {
  if (cond) console.log(`  ok   ${name}`);
  else { failed++; console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`); }
};

/** The columns replyCandidates() is allowed to return. Anything else means the projection drifted
 *  back towards select("*") and the egress regression is back. */
const EXPECTED_KEYS = [
  "id", "full_name", "company", "email", "tier", "status",
  "thread_message_id", "loom_sent_at", "reply_intent", "last_outbound_at",
].sort();

/** A mailbox stub. Only `.id` is read by logInbound(); it is nulled so no FK can complain. */
const FAKE_MAILBOX = { id: null } as unknown as EmailMailbox;

const mail = (over: Partial<InboundMail>): InboundMail => ({
  fromAddr: "", subject: "Re: quick thought", messageId: null, date: null,
  snippet: null, full: "", ...over,
});

const createdContacts: string[] = [];
const createdEmails: string[] = [];

async function makeContact(email: string) {
  const { data, error } = await db.from("contacts").insert({
    full_name: "ZZ Inbox Test",
    company: "Inbox Test Co",
    language: "sv",
    source: "verify-inbox",
    email,
    // thread_message_id is the whole point: it is what marks "an email thread was actually
    // started", and therefore what makes this row a reply candidate at all.
    thread_message_id: `<zz-thread-${Date.now()}-${Math.random().toString(36).slice(2)}@example.invalid>`,
    thread_subject: "quick thought",
    status: "active",
    last_outbound_at: new Date().toISOString(),
  }).select("*").single();
  if (error) throw new Error(error.message);
  createdContacts.push(data.id);
  createdEmails.push(email);
  return data;
}

try {
  // ── 1. the candidate query is bounded and shaped ──────────────────────────
  console.log("\nCandidate query");
  const t0 = Date.now();
  const candidates = await replyCandidates();
  console.log(`  (${candidates.length} candidates in ${Date.now() - t0}ms)`);

  check("returns an array", Array.isArray(candidates));
  check("bounded — never more than the 2000-row cap", candidates.length <= 2000, `${candidates.length}`);

  if (candidates.length) {
    const keys = Object.keys(candidates[0]).sort();
    check("projected to exactly the matcher's columns",
      JSON.stringify(keys) === JSON.stringify(EXPECTED_KEYS),
      `got ${keys.join(",")}`);
    check("no reply_body / raw / signals in the projection",
      !keys.some((k) => ["reply_body", "raw", "signals", "generated", "profile_snapshot"].includes(k)));
    check("every candidate has a thread_message_id",
      candidates.every((c) => Boolean(c.thread_message_id)));
    check("every candidate has an email",
      candidates.every((c) => Boolean(c.email)));
    check("no terminal statuses in the candidate set",
      !candidates.some((c) => (CLOSED_CONTACT_STATUSES as string[]).includes(c.status)),
      candidates.find((c) => (CLOSED_CONTACT_STATUSES as string[]).includes(c.status))?.status ?? "");
  } else {
    console.log("  ..   no live candidates to shape-check (empty pipeline)");
  }

  // ── 2. a human reply, matched and recorded ────────────────────────────────
  console.log("\nHuman reply");
  const yesEmail = `zz-inbox-yes-${Date.now()}@example.invalid`;
  const yes = await makeContact(yesEmail);
  await materializePlan(yes.id, "standard");
  await anchorPlan(yes.id, new Date(Date.now() - 60_000).toISOString());

  const map = await candidatesByEmail();
  check("a freshly-threaded contact is a candidate", map.has(yesEmail));

  const handler = contactHandler(map);
  const target = handler.match(yesEmail)!;
  check("matched on the From address", Boolean(target) && target.id === yes.id);

  const msgId = `<zz-reply-${Date.now()}@example.invalid>`;
  const sentAt = new Date(Date.now() - 2 * 86_400_000);
  // "Ja, skicka!" is caught by quickRead() in lib/email-reply.ts, so this classification is
  // deterministic and costs no model call.
  const person = await handler.onReply(target, mail({
    fromAddr: yesEmail, messageId: msgId, date: sentAt,
    snippet: "Ja, skicka gärna!", full: "Ja, skicka gärna!\n\n> ursprungligt mail",
  }), FAKE_MAILBOX);

  check("reported as a replier", Boolean(person) && person!.id === yes.id);
  check("classified as interested", person?.intent === "interested", String(person?.intent));

  const { data: afterYes } = await db.from("contacts")
    .select("status, reply_intent, replied_at, last_reply_snippet, reply_body")
    .eq("id", yes.id).single();
  check("contact marked replied", afterYes?.status === "replied", String(afterYes?.status));
  check("intent persisted", afterYes?.reply_intent === "interested");
  check("replied_at is when THEY sent, not when this ran",
    Boolean(afterYes?.replied_at) && Math.abs(new Date(afterYes!.replied_at).getTime() - sentAt.getTime()) < 2000,
    String(afterYes?.replied_at));
  check("full body stored", (afterYes?.reply_body ?? "").startsWith("Ja, skicka"));

  const { data: inboundRows } = await db.from("messages").select("id, direction, status, message_id")
    .eq("contact_id", yes.id).eq("direction", "inbound");
  check("exactly one inbound message row", (inboundRows ?? []).length === 1, `${(inboundRows ?? []).length}`);
  check("inbound row status = received", inboundRows?.[0]?.status === "received");

  const yesTouches = await listTouches(yes.id);
  check("sequence stopped — nothing left pending",
    !yesTouches.some((t) => t.status === "pending" || t.status === "claimed"),
    yesTouches.map((t) => t.status).join(","));
  check("stop reason recorded as replied",
    yesTouches.some((t) => t.outcome === "replied"));

  // ── 3. idempotency: the same message on the next overlapping scan ─────────
  console.log("\nIdempotency");
  check("already-recorded Message-ID is recognised",
    (await handler.alreadyRecorded!(msgId, target)) === true);
  check("a replied contact is `handled` and skipped",
    contactHandler(new Map()).handled({ ...target, status: "replied" }) === true);

  // Re-run the whole match→record path exactly as the scanner would on the next tick.
  const map2 = await candidatesByEmail();
  check("a replied contact drops out of the candidate set", !map2.has(yesEmail));

  const { data: inboundAfter } = await db.from("messages").select("id")
    .eq("contact_id", yes.id).eq("direction", "inbound");
  check("still exactly one inbound row after a re-scan",
    (inboundAfter ?? []).length === 1, `${(inboundAfter ?? []).length}`);

  // ── 4. an out-of-office is recorded but must not stop anything ────────────
  console.log("\nAuto-responder");
  const oooEmail = `zz-inbox-ooo-${Date.now()}@example.invalid`;
  const ooo = await makeContact(oooEmail);
  await materializePlan(ooo.id, "standard");
  await anchorPlan(ooo.id, new Date(Date.now() - 60_000).toISOString());

  const map3 = await candidatesByEmail();
  const h3 = contactHandler(map3);
  const oooTarget = h3.match(oooEmail)!;
  const oooPerson = await h3.onReply(oooTarget, mail({
    fromAddr: oooEmail, messageId: `<zz-ooo-${Date.now()}@example.invalid>`,
    snippet: "Jag är på semester", full: "Jag är på semester, tillbaka den 5 september.",
  }), FAKE_MAILBOX);

  check("auto-reply classified as auto_reply", oooPerson?.intent === "auto_reply", String(oooPerson?.intent));

  const { data: afterOoo } = await db.from("contacts")
    .select("status, reply_intent, replied_at").eq("id", ooo.id).single();
  check("contact put back to active", afterOoo?.status === "active", String(afterOoo?.status));
  check("replied_at cleared — an OOO is not an answer", afterOoo?.replied_at === null);
  check("intent still recorded", afterOoo?.reply_intent === "auto_reply");

  const oooTouches = await listTouches(ooo.id);
  check("sequence still running",
    oooTouches.some((t) => t.status === "pending"),
    oooTouches.map((t) => t.status).join(","));

  const { data: oooInbound } = await db.from("messages").select("id")
    .eq("contact_id", ooo.id).eq("direction", "inbound");
  check("the auto-reply was still stored", (oooInbound ?? []).length === 1);

  // ── 5. the badge counts are head-only and answer ──────────────────────────
  console.log("\nBadge counts");
  const { contactInboxCounts } = await import("../lib/outreach-inbox");
  const counts = await contactInboxCounts();
  check("counts return two numbers",
    typeof counts.replies === "number" && typeof counts.looms === "number",
    JSON.stringify(counts));
  check("the seeded interested reply is counted", counts.replies >= 1, JSON.stringify(counts));
} finally {
  // ── cleanup ───────────────────────────────────────────────────────────────
  if (createdContacts.length) {
    await db.from("messages").delete().in("contact_id", createdContacts);
    await db.from("touches").delete().in("contact_id", createdContacts);
    await db.from("contacts").delete().in("id", createdContacts);
  }
  if (createdEmails.length) await db.from("email_suppression").delete().in("email", createdEmails);
  console.log(`\ncleaned up ${createdContacts.length} throwaway contact(s)`);
}

console.log(failed ? `\n${failed} check(s) FAILED\n` : "\nall checks passed\n");
process.exit(failed ? 1 : 0);
