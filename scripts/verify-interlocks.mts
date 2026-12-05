// End-to-end checks against the REAL database for the guarantees that matter.
//
// These are the two the plan called out, plus the suppression path. They use throwaway contacts
// created and deleted inside the run, and they never call sendOneTouch — nothing here can put
// mail on the wire. What they exercise is the machinery that decides whether mail COULD go out.
//
//   npx tsx scripts/verify-interlocks.mts
const { loadEnv } = await import("./_env.mjs");
loadEnv();

const { db } = await import("../lib/db");
const { materializePlan, anchorPlan, claimTouch, completeTouch, dueTouches, listTouches } =
  await import("../lib/touches");
const { firstEmailKeys } = await import("../lib/sequence-plan");
const { DAILY_NEW_BUDGET } = await import("../lib/email-pipeline");
const { readFileSync } = await import("node:fs");

let failed = 0;
const check = (name: string, cond: boolean, extra = "") => {
  if (cond) console.log(`  ok   ${name}`);
  else { failed++; console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`); }
};

const created: string[] = [];
async function makeContact(patch: Record<string, unknown>) {
  const { data, error } = await db.from("contacts").insert({
    full_name: "ZZ Interlock Test",
    company: "Interlock Test Co",
    language: "en",
    source: "verify-interlocks",
    ...patch,
  }).select("*").single();
  if (error) throw new Error(error.message);
  created.push(data.id);
  return data;
}

try {
  // ── 1. claim interlock: concurrent claims, exactly one winner ──────────────
  console.log("\nDouble-send interlock");
  const c1 = await makeContact({ email: `zz-interlock-1-${Date.now()}@example.invalid` });
  await materializePlan(c1.id, "standard");
  await anchorPlan(c1.id, new Date(Date.now() - 60_000).toISOString());
  const t1 = (await listTouches(c1.id)).find((t) => t.seq === 1)!;

  const claims = await Promise.all(Array.from({ length: 10 }, () => claimTouch(t1.id)));
  check("10 concurrent claims → exactly 1 winner",
    claims.filter(Boolean).length === 1,
    `${claims.filter(Boolean).length} winners`);

  // ── 2. the database-level guard, independent of the claim ─────────────────
  const row = {
    contact_id: c1.id, touch_id: t1.id, channel: "email", direction: "outbound",
    status: "sent", subject: "x", body: "x",
  };
  const first = await db.from("messages").insert(row);
  const second = await db.from("messages").insert(row);
  check("first outbound row inserts", !first.error, first.error?.message);
  check("second outbound row for the SAME touch is refused by the DB",
    !!second.error && /duplicate key|unique/i.test(second.error.message),
    second.error ? second.error.message : "it was ACCEPTED — the unique index is not doing its job");

  // A failed send for the same touch must still be recordable, or a retry can't be logged.
  const failedRow = await db.from("messages").insert({ ...row, status: "failed" });
  check("a FAILED row for the same touch is still allowed", !failedRow.error, failedRow.error?.message);

  // ── 3. dependency: no LinkedIn follow-up before the message it follows ────
  //
  // This used to assert "no DM before the connect is accepted". The connect step was removed —
  // connects are worked outside the dashboard and are not tracked — so the invariant that
  // replaces it is that a follow-up cannot jump the message. Chasing someone who was never
  // messaged is worse than not chasing at all.
  console.log("\nDependency gating");
  const all1 = await listTouches(c1.id);
  const li = all1.filter((t) => t.channel === "linkedin_dm").sort((a, b) => a.seq - b.seq);
  check("the LinkedIn lane is message + two follow-ups", li.length === 3, `${li.length} steps`);
  const banner = li[0];
  const fu1 = li[1];

  const past = new Date(Date.now() - 60_000).toISOString();
  await db.from("touches").update({ due_at: past }).in("id", [banner.id, fu1.id]);

  let manual = await dueTouches({ auto: false, limit: 500, includeBlocked: true });
  let mine = manual.filter((t) => t.contact_id === c1.id);
  check("the banner message surfaces as workable",
    mine.some((t) => t.id === banner.id && !t.blocked_reason));
  check("follow-up 1 surfaces but is BLOCKED while the banner is unsent",
    mine.some((t) => t.id === fu1.id && !!t.blocked_reason),
    mine.find((t) => t.id === fu1.id)?.blocked_reason ?? "not present at all");

  // The label must say what the touch actually sends. Plans get renumbered; template_key does
  // not — nine people waiting for a banner were once shown as "LinkedIn follow-up 1".
  check("the banner touch is labelled for the banner, not for whatever now sits at its seq",
    /banner/i.test(mine.find((t) => t.id === banner.id)?.label ?? ""),
    mine.find((t) => t.id === banner.id)?.label ?? "not present");

  await completeTouch(banner.id, { status: "done", outcome: "sent" });
  manual = await dueTouches({ auto: false, limit: 500, includeBlocked: true });
  mine = manual.filter((t) => t.contact_id === c1.id);
  check("follow-up 1 becomes workable once the banner has gone out",
    mine.some((t) => t.id === fu1.id && !t.blocked_reason));

  // ── 4. high-value prep gate ───────────────────────────────────────────────
  console.log("\nHigh-value prep gate");
  const c2 = await makeContact({ email: `zz-interlock-2-${Date.now()}@example.invalid`, tier: "high_value" });
  await materializePlan(c2.id, "high_value");
  // Anchored well in the past ON PURPOSE. Under LinkedIn-first the high-value first email sits at
  // day 5, not day 0, so anchoring "a minute ago" makes it future-dated and the gate below passes
  // for the wrong reason — it would be reading "not due yet", not "blocked by the prep tasks".
  await anchorPlan(c2.id, new Date(Date.now() - 20 * 864e5).toISOString());
  const hvTouches = await listTouches(c2.id);
  const hvEmail = hvTouches.find((t) => t.channel === "email" && t.auto)!;

  let auto = await dueTouches({ auto: true, limit: 500 });
  check("high-value first email is NOT due while prep tasks are unticked",
    !auto.some((t) => t.id === hvEmail.id),
    "it would auto-send before the asset exists");

  for (const t of hvTouches.filter((x) => x.channel === "task")) {
    await completeTouch(t.id, { status: "done" });
  }
  auto = await dueTouches({ auto: true, limit: 500 });
  check("high-value first email becomes due once every prep task is ticked",
    auto.some((t) => t.id === hvEmail.id));

  // ── 5. the hold gate ──────────────────────────────────────────────────────
  console.log("\nHold gate");
  await db.from("contacts").update({ hold: "paused" }).eq("id", c2.id);
  auto = await dueTouches({ auto: true, limit: 500 });
  check("a held contact is never due, however overdue its touches are",
    !auto.some((t) => t.contact_id === c2.id));

  // ── 6. the live population sends within its means ─────────────────────────
  //
  // This slot used to assert "nothing anywhere is due to auto-send", which was a MIGRATION-time
  // check: true only while everything was parked. Once resumed it fails by succeeding, which is
  // the least useful kind of failing test. The invariant worth holding afterwards is that the
  // due queue never exceeds what the warming mailboxes can actually carry today.
  console.log("\nLive population");
  // Scoped to everyone EXCEPT this run's own fixtures — the first version counted them and
  // reported a false positive, which is its own small lesson about global assertions in a test
  // that creates data.
  const { mailboxCapacities } = await import("../lib/email-send");
  const caps = await mailboxCapacities();
  const remaining = caps.reduce((s, c) => s + c.remaining, 0);
  // Measured against a DAY's capacity, not what is left this minute.
  //
  // The check used to compare the queue with `remaining`, which reaches zero on any day the
  // mailboxes are fully used — so a completely healthy evening failed it, and the only way to go
  // green was to send less. Same flaw as asserting on first-emails-already-sent: a check that
  // cannot pass while the code is correct trains people to ignore the suite.
  //
  // The invariant that actually matters is structural: the due queue must not be bigger than a
  // full day of sending. That is what "the overflow silently waits and reads as a stall" means.
  const dayCapacity = caps.reduce((s, c) => s + c.cap, 0);
  const dueNow = (await dueTouches({ auto: true, limit: 500 }))
    .filter((t) => !created.includes(t.contact_id));
  check(`auto sends due (${dueNow.length}) fit a full day's capacity (${dayCapacity})`,
    dueNow.length <= dayCapacity,
    "the queue is larger than the mailboxes can carry in a day — the overflow silently waits, which reads as a stall");
  console.log(`  ok   ${remaining} of ${dayCapacity} mailbox sends left today`);

  const heldDue = (await dueTouches({ auto: true, limit: 500, includeBlocked: true }))
    .filter((t) => !created.includes(t.contact_id));
  check("no auto send is queued against a blocked or held contact",
    heldDue.every((t) => !t.blocked_reason));

  // ── 7. copy routing: which written email each cadence's step resolves to ───
  //
  // REGRESSION. writtenStep() mapped plan seq numbers to generated.steps positions with a literal
  // (1→0, 2→1, 5→2). That is the STANDARD plan's numbering, so:
  //   - the high-value plan (emails at seq 4 and 8) matched nothing and deferred itself a day,
  //     every day, forever — the whole tier could never send;
  //   - the post-Loom plan (emails at seq 1..8) matched the COLD sequence, so follow-up 1 sent
  //     the cold observation opener to someone who had already replied and been sent a Loom.
  // Both proven against this database on 2026-08-23.
  console.log("\nCopy routing");
  const { sendOneTouch } = await import("../lib/outreach-send");
  const { enrolPostLoom } = await import("../lib/touches");
  const STEPS = [
    { subject: "ZZ-OPENER", body: "ZZ cold opener body" },
    { subject: "ZZ-PROOF", body: "ZZ proof body" },
    { subject: "ZZ-CLOSE", body: "ZZ close body" },
  ];
  // A mailbox object that can never send: transporterFor() throws MissingSecretError on the
  // missing env var, so sendEmail() returns {ok:false} without opening a socket. That lets the
  // copy-resolution branch be exercised end to end with nothing on the wire.
  const deadMailbox = () => ({
    mailbox: {
      id: "00000000-0000-0000-0000-0000000000ff", email: "zz-verify@example.invalid",
      sender_name: "ZZ", secret_env: "ZZ_NO_SUCH_ENV_VAR", smtp_host: "127.0.0.1",
      smtp_port: 465, status: "active", reply_to: null,
    },
    cap: 10, sent: 0, remaining: 10,
  }) as unknown as Awaited<ReturnType<typeof mailboxCapacities>>[number];
  const DEFERRED = "no written copy yet — deferred a day";

  const c3 = await makeContact({
    email: `zz-interlock-3-${Date.now()}@example.invalid`, tier: "high_value",
    status: "active", generated: { steps: STEPS },
  });
  await materializePlan(c3.id, "high_value", { anchorIso: new Date(Date.now() - 20 * 864e5).toISOString() });
  await db.from("touches").update({ status: "done", completed_at: new Date().toISOString() })
    .eq("contact_id", c3.id).eq("channel", "task");
  const hvDue = (await dueTouches({ auto: true, limit: 500 })).find((t) => t.contact_id === c3.id);
  // The seq is READ FROM THE PLAN. Writing `4` here was correct until the LinkedIn-first reorder
  // moved it to 6, and a test that hard-codes a position fails for the one reason that does not
  // matter while staying silent about the mapping that does.
  const { emailSteps } = await import("../lib/sequence-plan");
  const hvFirstSeq = emailSteps("high_value")[0].seq;
  check("the high-value first email is due", !!hvDue && hvDue.seq === hvFirstSeq,
    `seq ${hvDue?.seq}, expected ${hvFirstSeq}`);
  if (hvDue) {
    const r = await sendOneTouch(hvDue, [deadMailbox()]);
    check(`high-value seq ${hvFirstSeq} resolves its written copy (does NOT defer)`,
      r.skipped !== DEFERRED,
      "the high-value tier defers itself a day, every day, and can never send");
  }

  const c4 = await makeContact({
    email: `zz-interlock-4-${Date.now()}@example.invalid`, status: "active",
    generated: { steps: STEPS },
  });
  await enrolPostLoom(c4.id, new Date(Date.now() - 30 * 864e5).toISOString());
  const plDue = (await dueTouches({ auto: true, limit: 500 }))
    .filter((t) => t.contact_id === c4.id).sort((a, b) => a.seq - b.seq);
  check("the post-Loom follow-ups materialise as auto email touches", plDue.length === 8, `${plDue.length}`);
  if (plDue.length) {
    const r = await sendOneTouch(plDue[0], [deadMailbox()]);
    check("post-Loom follow-up 1 NEVER resolves the cold sequence's copy",
      r.skipped === DEFERRED,
      "it would send the cold observation opener to someone who already replied and got a Loom");
  }

  // ── 8. undo cannot resurrect a touch that already sent ─────────────────────
  console.log("\nUndo gate");
  // POST /api/outreach/touches/<id> accepts status:"pending" so a mis-click can be undone. A
  // touch that already put mail on the wire must be excluded: the partial unique index refuses
  // the second messages ROW, but the SMTP send would already have reached a human.
  const c5 = await makeContact({ email: `zz-interlock-5-${Date.now()}@example.invalid`, status: "active" });
  await materializePlan(c5.id, "standard", { anchorIso: new Date(Date.now() - 10 * 864e5).toISOString() });
  const t5 = (await listTouches(c5.id)).find((t) => t.seq === 1)!;
  await completeTouch(t5.id, { status: "done", outcome: "sent" });
  await db.from("messages").insert({
    contact_id: c5.id, touch_id: t5.id, channel: "email", direction: "outbound",
    seq: 1, subject: "x", body: "x", status: "sent", message_id: `zz-${Date.now()}`,
  });
  let undone = false;
  try { await completeTouch(t5.id, { status: "pending" }); undone = true; } catch { undone = false; }
  check("a sent touch cannot be put back to pending", !undone,
    "it re-enters the due queue and claimTouch() succeeds — the same person is emailed twice");

  // ── 9. bulk mark-sent dates the next step ─────────────────────────────────
  console.log("\nBulk mark-sent");
  // /api/outreach/touches/bulk is "Mark all sent" after a batch of hand-worked connects. It used
  // to call completeTouch() alone, so the following step stayed undated — and an undated touch
  // can never come due. Every contact cleared in bulk fell out of the cadence in silence.
  const { scheduleNextStep } = await import("../lib/touches");
  const c6 = await makeContact({ email: `zz-interlock-6-${Date.now()}@example.invalid`, status: "active" });
  await materializePlan(c6.id, "standard", { anchorIso: new Date(Date.now() - 10 * 864e5).toISOString() });
  // The connect step is gone, so the batch action this guards is now a run of banner messages.
  const li6 = (await listTouches(c6.id)).filter((t) => t.channel === "linkedin_dm").sort((a, b) => a.seq - b.seq);
  const t6 = li6[0];
  await db.from("touches").update({ due_at: null }).eq("contact_id", c6.id).neq("id", t6.id);
  const done6 = await completeTouch(t6.id, { status: "done", outcome: "sent" });
  await scheduleNextStep(done6.contact_id, done6.seq, done6.sequence_key);
  const after6 = await listTouches(c6.id);
  check("the step after a bulk-completed message is dated",
    !!after6.find((t) => t.seq > t6.seq && t.status === "pending")?.due_at,
    "the contact silently drops out of the cadence");

  // ── 10. resume keeps the plan's spacing inside one contact ────────────────
  console.log("\nResume clamp");
  // The clamp exists so a long hold does not fire the whole backlog at once. Handing a slot out
  // per TOUCH only moved the pile-up: a contact's own overdue emails landed in consecutive slots,
  // 20 and 40 minutes apart. One slot per CONTACT, cadence gaps kept inside it.
  const { resumeContact } = await import("../lib/touches");
  const c7 = await makeContact({
    email: `zz-interlock-7-${Date.now()}@example.invalid`, status: "active",
    hold: "paused", hold_note: "migrated — awaiting unpause",
  });
  await materializePlan(c7.id, "standard", { anchorIso: new Date(Date.now() - 40 * 864e5).toISOString() });
  await resumeContact(c7.id, { spreadHours: 24, slot: 0 });
  const emails7 = (await listTouches(c7.id))
    .filter((t) => t.channel === "email" && t.due_at)
    .sort((a, b) => new Date(a.due_at!).getTime() - new Date(b.due_at!).getTime());
  const gapDays = emails7.length > 1
    ? (new Date(emails7[1].due_at!).getTime() - new Date(emails7[0].due_at!).getTime()) / 864e5
    : 0;
  check("a resumed contact's cold emails stay days apart, not minutes",
    emails7.length > 1 && gapDays >= 1,
    `first two emails are ${(gapDays * 24).toFixed(1)}h apart`);


  // ── 11. the company → email handoff ───────────────────────────────────────
  //
  // LinkedIn-first means the cadence ends on LinkedIn, and when it does the COMPANY goes to
  // email: the other decision-makers we already paid to find get their own cadence. Every check
  // here is a way that could email the wrong person.
  //
  // Everything runs in DRY MODE. The live path calls a $12/1k Apify actor, and a verification
  // script is not a reason to spend credits.
  console.log("\nCompany → email handoff");
  const { runCompanyHandoff } = await import("../lib/outreach-day");
  const { startLinkedInCadence } = await import("../lib/accept-import");
  const stamp = Date.now();
  const liPlan = (await import("../lib/sequence-plan")).linkedInSteps("standard");
  const lastKey = liPlan[liPlan.length - 1].template_key;

  /** A contact whose LinkedIn lane is materialised and (optionally) run to completion. */
  async function makeExhausted(tag: string, patch: Record<string, unknown> = {}, finish = true) {
    const c = await makeContact({
      email: `zz-handoff-${tag}-${stamp}@example.invalid`,
      company: `ZZ Handoff ${tag}`,
      company_domain: `zz-handoff-${tag}-${stamp}.invalid`,
      status: "active",
      ...patch,
    });
    await materializePlan(c.id, "standard", { anchorIso: new Date(Date.now() - 30 * 864e5).toISOString() });
    const li = (await listTouches(c.id)).filter((t) => t.channel === "linkedin_dm").sort((a, b) => a.seq - b.seq);
    for (const t of li) {
      const isLast = t.template_key === lastKey;
      if (!finish && !isLast) continue;   // leave the middle of the lane pending: still live
      await completeTouch(t.id, { status: "done", outcome: "sent" });
    }
    return c;
  }

  const done1 = await makeExhausted("done");
  const live1 = await makeExhausted("live", {}, false);
  const replied1 = await makeExhausted("replied", { status: "replied" });
  const threaded1 = await makeExhausted("threaded", { thread_message_id: `<zz-${stamp}@example.invalid>` });

  const ids11 = [done1.id, live1.id, replied1.id, threaded1.id];
  const h = await runCompanyHandoff({ dryRun: true, limit: 10, contactIds: ids11 });
  const picked = new Set(h.candidates.map((c) => c.contactId));

  check("an exhausted LinkedIn lane with no reply IS handed off", picked.has(done1.id),
    `${h.candidates.length} candidate(s): ${h.candidates.map((c) => c.company).join(", ")}`);
  check("a contact whose LinkedIn cadence is still LIVE is NOT handed off", !picked.has(live1.id),
    "emailing the company while Adam is still messaging them reads as two campaigns run by strangers");
  check("a contact who REPLIED is never handed off", !picked.has(replied1.id),
    "a reply ends the sequence — chasing their colleagues afterwards is worse than silence");
  check("a contact who already has an email thread is not handed off", !picked.has(threaded1.id));
  check("a dry run spends nothing and creates nothing",
    h.attempted === 0 && h.created === 0 && h.peopleFound === 0,
    `attempted ${h.attempted}, created ${h.created}`);

  // Counted against the DATABASE, not against the result object — two scripts in this repo have
  // already reported success they did not achieve.
  const { count: createdRows } = await db.from("contacts")
    .select("*", { count: "exact", head: true }).eq("source", "company_handoff")
    .like("company", "ZZ Handoff%");
  check("no handoff contacts exist in the database after a dry run", (createdRows ?? 0) === 0,
    `${createdRows} row(s)`);
  // ── 11b. the handoff actually creates the OTHER decision-makers ───────────
  //
  // Driven down the CACHED path — attachDecisionMakers() now keeps every person it fetched on
  // `raw.decision_makers`, so a company sourced after 2026-08-24 needs no Apify call here at all.
  // That is also what makes this check runnable: it exercises the real creation path end to end
  // without spending a cent of the $12/1k employees actor.
  const people11 = [
    { companyUrl: "https://www.linkedin.com/company/zz-handoff", name: "ZZ Original",
      firstName: "ZZ", lastName: "Original", title: "Founder",
      profileUrl: `https://www.linkedin.com/in/zz-original-${stamp}`,
      email: `zz-original-${stamp}@example.invalid`, location: null,
      emailStatus: "valid", emailQuality: 90, emailCatchAll: false },
    { companyUrl: "https://www.linkedin.com/company/zz-handoff", name: "ZZ Second",
      firstName: "ZZ", lastName: "Second", title: "Marketing Director",
      profileUrl: `https://www.linkedin.com/in/zz-second-${stamp}`,
      email: `zz-second-${stamp}@example.invalid`, location: null,
      emailStatus: "valid", emailQuality: 90, emailCatchAll: false },
    { companyUrl: "https://www.linkedin.com/company/zz-handoff", name: "ZZ Third",
      firstName: "ZZ", lastName: "Third", title: "Head of Ecommerce",
      profileUrl: `https://www.linkedin.com/in/zz-third-${stamp}`,
      email: `zz-third-${stamp}@example.invalid`, location: null,
      emailStatus: "valid", emailQuality: 80, emailCatchAll: false },
    { companyUrl: "https://www.linkedin.com/company/zz-handoff", name: "ZZ Bouncy",
      firstName: "ZZ", lastName: "Bouncy", title: "CMO",
      profileUrl: `https://www.linkedin.com/in/zz-bouncy-${stamp}`,
      email: `zz-bouncy-${stamp}@example.invalid`, location: null,
      // Risky and catch-all. The sending domains are still warming: a bounce costs more than a
      // missed lead, so this person must NOT become a contact.
      emailStatus: "risky", emailQuality: 20, emailCatchAll: true },
  ];
  const cachedDomain = `zz-handoff-cached-${stamp}.invalid`;
  const src11 = await makeExhausted("cached", {
    first_name: "ZZ", last_name: "Original",
    linkedin_url: `https://www.linkedin.com/in/zz-original-${stamp}`,
    company_domain: cachedDomain,
    tier: "standard", segment: "brand",
    registry: { revenue_ksek: 42000 },
    raw: { company_linkedin_url: "https://www.linkedin.com/company/zz-handoff",
           decision_makers: people11, qualification: { sells: true } },
  });
  const live11 = await runCompanyHandoff({ dryRun: false, limit: 5, contactIds: [src11.id] });
  for (const e of live11.errors) console.log(`       (handoff error: ${e})`);

  const { data: madeRows } = await db.from("contacts")
    .select("id, full_name, email, tier, segment, registry, raw, source, company_domain")
    .eq("company_domain", cachedDomain).eq("source", "company_handoff");
  for (const r of (madeRows ?? []) as { id: string }[]) created.push(r.id);
  const names11 = ((madeRows ?? []) as { full_name: string | null }[]).map((r) => r.full_name).sort();

  check("the handoff creates the OTHER decision-makers", names11.length === 2, names11.join(", "));
  check("it never re-creates the person LinkedIn was already spent on",
    !names11.includes("ZZ Original"), names11.join(", "));
  check("a risky / catch-all address never becomes a contact",
    !names11.includes("ZZ Bouncy"),
    "the sending domains are warming — a bounce costs more than a missed lead");
  check("the count the runner reported matches the database",
    live11.created === names11.length, `reported ${live11.created}, database ${names11.length}`);

  const one11 = ((madeRows ?? []) as Record<string, unknown>[])[0];
  check("tier, segment and the company's qualification are inherited",
    !!one11 && one11.tier === "standard" && one11.segment === "brand"
    && (one11.registry as { revenue_ksek?: number } | null)?.revenue_ksek === 42000
    && !!(one11.raw as { qualification?: unknown } | null)?.qualification,
    JSON.stringify({ tier: one11?.tier, segment: one11?.segment, registry: one11?.registry }));

  const newTouches = one11 ? await listTouches(String(one11.id)) : [];
  const newEmails = newTouches.filter((t) => t.channel === "email");
  check("their email cadence is started (every email step dated)",
    newEmails.length > 0 && newEmails.every((t) => !!t.due_at),
    `${newEmails.filter((t) => t.due_at).length}/${newEmails.length} dated`);
  check("their LinkedIn steps stay UNDATED — nobody has accepted a connect from them",
    newTouches.filter((t) => t.channel === "linkedin_dm").every((t) => !t.due_at),
    "an undated touch surfaces nowhere and sends nothing, which is exactly right here");

  // Idempotency: the paid step must not run twice for one company, ever.
  const again11 = await runCompanyHandoff({ dryRun: false, limit: 5, contactIds: [src11.id] });
  const { count: afterCount } = await db.from("contacts")
    .select("*", { count: "exact", head: true })
    .eq("company_domain", cachedDomain).eq("source", "company_handoff");
  check("a second tick never hands the same company off twice",
    again11.attempted === 0 && (afterCount ?? 0) === names11.length,
    `attempted ${again11.attempted}, ${afterCount} contact(s) now`);

  // ── 12. acceptance dates the email lane ───────────────────────────────────
  //
  // anchorPlan() ran on the FIRST EMAIL SEND and nowhere else. Under LinkedIn-first a contact can
  // work the whole LinkedIn lane and never send an email, so nothing would ever date the email
  // steps — the person falls silently out of the cadence exactly when LinkedIn runs out of moves.
  console.log("\nSecond anchor");
  const c12 = await makeContact({ email: `zz-anchor-${stamp}@example.invalid`, status: "active" });
  await materializePlan(c12.id, "standard");           // UNANCHORED: every due_at is null
  const before12 = (await listTouches(c12.id)).filter((t) => t.channel === "email" && t.due_at);
  check("a freshly materialised plan has no dated email steps", before12.length === 0,
    `${before12.length} already dated`);

  await startLinkedInCadence(c12.id, "standard");
  const after12 = (await listTouches(c12.id))
    .filter((t) => t.channel === "email" && t.due_at)
    .sort((a, b) => new Date(a.due_at!).getTime() - new Date(b.due_at!).getTime());
  check("acceptance dates the email steps too", after12.length === 3, `${after12.length} dated`);
  const liDone12 = (await listTouches(c12.id))
    .filter((t) => t.channel === "linkedin_dm" && t.due_at)
    .sort((a, b) => new Date(a.due_at!).getTime() - new Date(b.due_at!).getTime());
  check("the email lane is dated BEHIND the LinkedIn lane, not on top of it",
    after12.length > 0 && liDone12.length > 0 &&
    new Date(after12[0].due_at!).getTime() >= new Date(liDone12[liDone12.length - 1].due_at!).getTime(),
    `first email ${after12[0]?.due_at}, last LinkedIn ${liDone12[liDone12.length - 1]?.due_at}`);
  const emailGap = after12.length > 1
    ? (new Date(after12[1].due_at!).getTime() - new Date(after12[0].due_at!).getTime()) / 864e5
    : 0;
  check("the email steps keep the plan's spacing (+3 days to the proof)", Math.round(emailGap) === 3,
    `${emailGap.toFixed(2)} days`);

  // Re-running must not move anything: a dated touch may already have been worked or deferred,
  // and re-dating one is how somebody gets the same email twice.
  const firstDue = after12[0].due_at;
  await startLinkedInCadence(c12.id, "standard");
  const again12 = (await listTouches(c12.id)).find((t) => t.id === after12[0].id);
  check("re-running acceptance never re-dates an already-dated email step",
    again12?.due_at === firstDue, `${firstDue} → ${again12?.due_at}`);

  // ── 13. a LEGACY-numbered contact still gets the whole LinkedIn lane ──────
  //
  // 22,000 rows carry the pre-reorder numbering and will never be renumbered. The one that bites:
  // 500 contacts have a retired linkedin_connect touch at seq 3, which is where LinkedIn-first now
  // puts li_fu_2 — and the upsert ignores duplicates, so the insert would be a silent no-op. The
  // contact would get a banner and one follow-up, never the last one, so the lane would never
  // complete and the company→email handoff would never fire for them.
  console.log("\nLegacy numbering");
  const c13 = await makeContact({ email: `zz-legacy-${stamp}@example.invalid`, status: "active" });
  // The old shape, written by hand: connect at 3, banner at 4, follow-up 1 at 8. No li_fu_2 at all.
  await db.from("touches").insert([
    { contact_id: c13.id, sequence_key: "standard", seq: 3, channel: "linkedin_connect",
      day_offset: 3, label: "Connect", auto: false, template_key: null, status: "pending" },
    { contact_id: c13.id, sequence_key: "standard", seq: 4, channel: "linkedin_dm",
      day_offset: 5, label: "Voice DM", auto: false, template_key: "li_dm_first", status: "pending" },
    { contact_id: c13.id, sequence_key: "standard", seq: 8, channel: "linkedin_dm",
      day_offset: 7, label: "LinkedIn follow-up 1", auto: false, template_key: "li_fu_1",
      depends_on_seq: 4, status: "pending" },
  ]);
  await startLinkedInCadence(c13.id, "standard");
  const li13 = (await listTouches(c13.id)).filter((t) => t.channel === "linkedin_dm");
  const keys13 = li13.map((t) => t.template_key).sort();
  check("the missing last follow-up is created even though its plan seq is occupied",
    keys13.join(",") === "li_dm_first,li_fu_1,li_fu_2", keys13.join(","));
  check("every LinkedIn step of a legacy contact is dated", li13.every((t) => !!t.due_at),
    `${li13.filter((t) => t.due_at).length}/${li13.length}`);
  const fu2_13 = li13.find((t) => t.template_key === "li_fu_2");
  const fu1_13 = li13.find((t) => t.template_key === "li_fu_1");
  check("the new follow-up depends on the row that ACTUALLY holds its predecessor",
    !!fu2_13 && fu2_13.depends_on_seq === fu1_13?.seq,
    `depends_on_seq ${fu2_13?.depends_on_seq}, li_fu_1 is at seq ${fu1_13?.seq}`);
  check("the retired connect touch is skipped, not left pending",
    (await listTouches(c13.id)).find((t) => t.channel === "linkedin_connect")?.status === "skipped");

  // ── A completion is never in the future ────────────────────────────────────
  //
  // Run against the LIVE table, not a fixture: this is a data invariant, and the way it broke was
  // an import writing the legacy next-action date into completed_at (58 touches stamped one to
  // three days ahead). The danger is quiet — such a row is invisible in today's numbers and then
  // silently counts itself as work done when the clock reaches it.
  console.log("\nData invariants");
  const { data: futureDone } = await db.from("touches")
    .select("id,template_key,completed_at")
    .gt("completed_at", new Date().toISOString()).limit(5);
  check("no touch is completed in the future",
    (futureDone ?? []).length === 0,
    (futureDone ?? []).map((t) => `${t.template_key}@${t.completed_at}`).join(", ") +
      " — fix with: npx tsx scripts/repair-future-completions.mts --apply");

  // ── The daily cap on new people is enforced where sending happens ──────────
  //
  // DAILY_NEW_BUDGET existed for months and bound nothing: it was read only by the legacy
  // lib/email-day.ts, and when the send lane moved onto contacts/touches it was left behind. The
  // only remaining limit was mailbox capacity, so 41 first emails and 123 total went out against
  // budgets of 25 and 75, from warming domains.
  //
  // A static check, because the failure is an ABSENCE — no test of sending behaviour catches a
  // cap that is simply not consulted, and by the time the number is visible the mail has gone.
  const sendLane = readFileSync(new URL("../lib/outreach-send.ts", import.meta.url), "utf8");
  check("the send lane reads DAILY_NEW_BUDGET",
    sendLane.includes("DAILY_NEW_BUDGET"),
    "lib/outreach-send.ts no longer consults the daily first-touch budget — mailbox capacity " +
    "would become the only cap again");
  check("the send lane counts first touches already sent today",
    /firstTouchesSentToday\s*\(/.test(sendLane),
    "the cap cannot be enforced without counting what already went out today");

  const todayStart = new Date(); todayStart.setUTCHours(0, 0, 0, 0);
  const { data: sentToday } = await db.from("messages")
    .select("touch_id").eq("direction", "outbound").gte("created_at", todayStart.toISOString());
  const sentIds = (sentToday ?? []).map((m) => m.touch_id).filter((x): x is string => !!x);
  let firstsToday = 0;
  for (let i = 0; i < sentIds.length; i += 100) {
    const { data } = await db.from("touches").select("id")
      .in("id", sentIds.slice(i, i + 100)).in("template_key", firstEmailKeys());
    firstsToday += (data ?? []).length;
  }
  // Reported, not asserted. Whether today is already over budget is a fact about mail that has
  // ALREADY LEFT — no change to the code can make it pass, and a check that cannot go green while
  // the code is correct teaches people to ignore the suite. The two static checks above are the
  // regression guards; this line is here so the number is visible when it matters.
  const over = firstsToday > DAILY_NEW_BUDGET;
  console.log(
    `  ${over ? "note" : "ok  "} first emails sent today: ${firstsToday}/${DAILY_NEW_BUDGET}` +
    (over ? "  ← over budget; sends already made, the cap now blocks further first touches today" : "")
  );

} finally {
  await db.from("outreach_events").delete()
    .eq("event", "company_handoff").like("meta->>company", "ZZ Handoff%");
  for (const id of created) {
    await db.from("messages").delete().eq("contact_id", id);
    await db.from("touches").delete().eq("contact_id", id);
    await db.from("contacts").delete().eq("id", id);
  }
  console.log(`\n  (cleaned up ${created.length} test contact(s))`);
}

console.log(`\n${failed === 0 ? "ALL INTERLOCK CHECKS PASSED" : `${failed} CHECK(S) FAILED`}\n`);
process.exit(failed === 0 ? 0 : 1);
