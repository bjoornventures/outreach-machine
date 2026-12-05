import { NextResponse } from "next/server";
import { scanMeetings, retireOrphanedMeetings } from "@/lib/meetings/scan";
import { matchUnmatched } from "@/lib/meetings/match";
import { processPending } from "@/lib/meetings/process";
import { importFromOutreach } from "@/lib/import-outreach";
import { syncAccountCalls } from "@/lib/account-calls";
import { syncGoogleCalendar } from "@/lib/google-calendar";
import { syncDueSources } from "@/lib/connectors";
import { maybeRunDailyBriefing, baliHour, BRIEFING_HOUR, briefedToday } from "@/lib/briefing";
import { backfillAccountEmails } from "@/lib/account-emails";
import { resolveTodoEvidence } from "@/lib/todo-evidence";
import { wakeParkedTodos } from "@/lib/todo-wake";
import { sweepQuestionnaireNudges } from "@/lib/path-todos";

export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

/**
 * 1-minute load average above which unattended drafting stands down.
 *
 * 8 is roughly where this machine stops being usable — Adam runs the dashboard, a couple of Claude
 * sessions and sometimes a video render on an 8GB MacBook Air, which is a structural ceiling and
 * not a tuning problem. Observed at load 10.4: /api/agency-today went from 1.2s to 64s.
 */
const LOAD_CEILING = 8;

/**
 * Hourly sweep, token-gated (no session cookie — cron curl hits it):
 *   1. scan vault for new Fathom meetings
 *   2. match unmatched meetings to accounts
 *   3. AI-process a capped batch of matched meetings
 *   4. import new relationship-stage leads from outreach
 *   5. sync due data sources (metrics)
 *   6. give accounts the email addresses Cal.com and the sent folder already know
 *   7. close to-dos the calendar and the sent-mail folder prove are already done
 *   8. rebuild each account's living Client Context document from the rows
 *   8b. sync with Obsidian — Adam's documents up, generated ones down (lib/mirror-vault.ts)
 *   8c. commit and push the vault
 *   9. back the database up to Drive, once a day
 *  10. fire the 07:00 Bali morning briefing, at most once per local day
 * Installed via crontab ~10 min after the fathom_sync.py hourly run.
 * 31 Oct 2026: that crontab run had been failing since June ("Operation not permitted": cron may not read
 * ~/Documents), so the tick pulls Fathom itself first (step 0) — the worker may, and pulling twice costs nothing.
 */
export async function POST(req: Request) {
  const url = new URL(req.url);
  const token = req.headers.get("x-cron-token") ?? url.searchParams.get("token");
  if (!process.env.CRON_TOKEN || token !== process.env.CRON_TOKEN) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const result: Record<string, unknown> = {};
  try {
    const { pullFathom } = await import("@/lib/meetings/fathom-pull");
    result.fathom = await pullFathom(15);
  } catch (e) { result.fathom = { error: String(e).slice(0, 300) }; }
  try { result.scan = await scanMeetings(); } catch (e) { result.scan = { error: String(e) }; }
  try { result.matched = await matchUnmatched(); } catch (e) { result.matched = { error: String(e) }; }
  // Clear rows that claim an account they do not have BEFORE the batch runs, or the batch spends
  // its four slots failing on them again this tick. See retireOrphanedMeetings for the history.
  try { result.retired = await retireOrphanedMeetings(); } catch (e) { result.retired = { error: String(e) }; }
  try { result.processed = await processPending(4); } catch (e) { result.processed = { error: String(e) }; }

  // Instalments whose date has come become payable (Stripe assigns the number and the pay page).
  try {
    const { db } = await import("@/lib/db");
    const { stripeConfigured, finalizeDueInstalments } = await import("@/lib/stripe-invoices");
    if (stripeConfigured()) {
      const { data } = await db.from("client_onboarding").select("account_id").not("signed_at", "is", null);
      const done: Record<string, number[]> = {};
      for (const r of (data ?? []) as { account_id: string }[]) {
        const n = await finalizeDueInstalments(r.account_id).catch(() => []);
        if (n.length) done[r.account_id] = n;
      }
      result.instalments = done;
    }
  } catch (e) { result.instalments = { error: String(e).slice(0, 300) }; }

  // ── WHAT WAS SAID, NOT JUST THAT IT HAPPENED ───────────────────────────────
  //
  // `meetings` has always held a row per call; the words lived only in a markdown file on this
  // laptop. This copies matched transcripts into `documents` as system-owned rows so an agent
  // asking "what did he say about the commission" can read the answer instead of the calendar.
  // Cheap on a quiet tick — it compares checksums and writes nothing when nothing changed.
  try {
    const { syncTranscriptDocuments } = await import("@/lib/meetings/transcript-docs");
    result.transcripts = await syncTranscriptDocuments();
  } catch (e) { result.transcripts = { error: String(e) }; }

  // ── DRAFT WHAT CAN BE DRAFTED, WITHOUT BEING ASKED ──────────────────────────
  //
  // Adam, 2026-09-07: "to-dos extracted from the Fathom calls — those you can start right away.
  // For example, from that call I had with Erik I said I would create a proposal. Then you start
  // creating that proposal and I check it after."
  //
  // So the execute loop runs on its own the moment a call produces new commitments, rather than
  // waiting for the button. It is gated on `processed > 0`: no new to-dos means nothing new to
  // draft, and re-running it every hour against the same list would burn `claude -p` calls to
  // produce work orders that already exist (0031's unique index would refuse the duplicates
  // anyway, but the model calls would still have been paid for).
  //
  // ⚠ THE APPROVAL GATE IS UNTOUCHED. This drafts; it never sends. Everything it produces lands as
  // a work order on /today for Adam to read — which is the whole arrangement he described: "you
  // start creating that proposal and I check it after."
  //
  // ⚠ AND IT REFUSES TO RUN ON A BUSY MACHINE.
  //
  // Drafting spawns `claude -p` per work order, each ~200MB, on an 8GB MacBook Air that has
  // hard-frozen before from exactly this kind of unattended fan-out. Observed the day this was
  // written: load average 10.4, and /api/agency-today — normally 1.2s — took 64 SECONDS. An
  // automation that makes the dashboard unusable while it helps is not help. So it checks the
  // load first and simply waits for the next tick, which costs an hour and nothing else.
  const newTodos = (result.processed as { processed?: number } | undefined)?.processed ?? 0;
  const load1 = (await import("node:os")).loadavg()[0];
  if (newTodos > 0 && load1 > LOAD_CEILING) {
    result.drafted = { skipped: `machine busy (load ${load1.toFixed(1)}) — drafting waits for the next tick` };
  } else if (newTodos > 0) {
    try {
      const { runExecuteGuarded } = await import("@/lib/execute");
      // A handful, not the whole backlog: this is "draft what the call just produced", and a
      // dozen model calls in one unattended tick is the fan-out the ceiling above exists for.
      const ex = await runExecuteGuarded({ limit: 3 });
      result.drafted = ex.refused
        ? { refused: true, runId: ex.runId }
        : { considered: ex.result?.considered ?? 0, opened: ex.result?.opened ?? 0, counts: ex.result?.counts };
    } catch (e) { result.drafted = { error: String(e) }; }
  } else {
    result.drafted = { skipped: "no new to-dos from calls this tick" };
  }
  // People jobs the hosted hub queued (next-move drafts, paste clean-ups): a few per tick, and
  // never on a busy machine, for the same reason as the drafting step above.
  if (load1 > LOAD_CEILING) {
    result.people = { skipped: `machine busy (load ${load1.toFixed(1)})` };
  } else {
    try {
      const { drainPersonWorkOrders } = await import("@/lib/worker/person-jobs");
      result.people = await drainPersonWorkOrders(3);
      const { drainBrandKitOrders } = await import("@/lib/worker/brand-kit-jobs");
      (result as Record<string, unknown>).brand_kits = await drainBrandKitOrders(1);
      // A queued reel edit runs for an hour or more: started here, never awaited (it guards itself to one at a time).
      const { drainReelEdits } = await import("@/lib/worker/reel-edit-jobs");
      void drainReelEdits().catch(() => undefined);
    } catch (e) { result.people = { error: String(e) }; }
  }
  try { result.import = await importFromOutreach(); } catch (e) { result.import = { error: String(e) }; }
  try { (result as Record<string, unknown>).nudges = await sweepQuestionnaireNudges(); } catch (e) { (result as Record<string, unknown>).nudges = { error: String(e) }; }
  // ⚠ BEFORE syncAccountCalls, not after. The booking sync matches an attendee to an account BY
  // EMAIL, so a person whose account has no address on file can never be matched — and the fix for
  // that is the address this step writes. Running it after would mean every new booker waited a
  // full hour to be recognised.
  //
  // Cal.com hourly (one request, self-reported name+email). Gmail only on the first tick at or
  // after 07:00 Bali — it is hundreds of message fetches and a display name is weaker evidence.
  try {
    const gmailToday = baliHour() >= BRIEFING_HOUR && !(await briefedToday());
    const bf = await backfillAccountEmails({ includeGmail: gmailToday });
    result.emails = {
      missing: bf.missing,
      filled: bf.filled.map((f) => `${f.name} -> ${f.email} (${f.source})`),
      warnings: bf.warnings,
    };
  } catch (e) { result.emails = { error: String(e) }; }

  try { result.calls = await syncAccountCalls(); } catch (e) { result.calls = { error: String(e) }; }
  // Google Calendar AFTER Cal.com: most invites are created by hand in Google, so when both know
  // about the same person the calendar Adam actually books in should be the one that wins.
  try { result.gcal = await syncGoogleCalendar(); } catch (e) { result.gcal = { error: String(e) }; }
  // The concept builds itself right after the intro call is in Fathom, and is refreshed/caught up 40 h before Call 2 (lib/worker/concept-jobs.ts).
  // AFTER both calendar syncs, so a koncept invite made by hand in Google counts on this tick. The build runs an hour
  // or more: started here, never awaited, one at a time, and never on a busy machine.
  try {
    const { queueAfterIntroCalls, queueConceptBuilds, queueCallRecaps, drainConceptBuilds } = await import("@/lib/worker/concept-jobs");
    // 18 Nov 2026: the intro call's recording (pulled + matched at the top of this tick) starts the whole after-call run at once.
    (result as Record<string, unknown>).concepts = { after_call: await queueAfterIntroCalls(), queued: await queueConceptBuilds(), recaps: await queueCallRecaps().catch((e) => String(e)) };
    if (load1 <= LOAD_CEILING) void drainConceptBuilds().catch(() => undefined);
  } catch (e) { (result as Record<string, unknown>).concepts = { error: String(e) }; }
  // Every call that is coming up has its own page in Adam's Notion (Business page, under their name): made once, when its notes are
  // ready, and its date moved when the call moves (lib/notion-calls.ts). AFTER the calendar syncs, where the time comes from.
  try {
    const { syncCallsToNotion } = await import("@/lib/notion-calls");
    (result as Record<string, unknown>).notion = await syncCallsToNotion();
  } catch (e) { (result as Record<string, unknown>).notion = { error: String(e) }; }
  try { result.sources = await syncDueSources(); } catch (e) { result.sources = { error: String(e) }; }

  // ── INBOUND MAIL BECOMES TO-DOS ─────────────────────────────────────────────
  //
  // Runs BEFORE the evidence loop below, so a commitment that arrives by email and is already
  // satisfied — he asked to reschedule, Adam already did — can be raised and closed on the same
  // tick rather than sitting on the board for an hour looking like work.
  //
  // Watermarked per account (`accounts.last_inbound_at`), so on a normal tick there is no new mail
  // and this costs one Gmail query and no model calls at all. Behind the same load ceiling as the
  // drafter: extraction is a `claude -p` per new email.
  if (load1 > LOAD_CEILING) {
    result.inbound = { skipped: `machine busy (load ${load1.toFixed(1)})` };
  } else {
    try {
      const { ingestInboundMail } = await import("@/lib/inbound-todos");
      const inb = await ingestInboundMail();
      result.inbound = {
        read: inb.mailsRead,
        created: inb.created.map((c) => `${c.account}: ${c.text.slice(0, 60)}`),
        warnings: inb.warnings,
      };
    } catch (e) { result.inbound = { error: String(e) }; }
  }

  // Bring back parked work whose date has arrived — BEFORE the evidence pass, so a woken to-do gets
  // the same auto-close treatment as any other open row on the day it returns, and BEFORE the
  // briefing further down, so the morning message is the first place he hears "Cole is back".
  //
  // buildAgencyToday() also wakes on read, so opening /today is never stale. This is the path for
  // the mornings he doesn't: a park that only reappears if you happen to look is not a park.
  try {
    const woke = await wakeParkedTodos();
    result.woke = { count: woke.length, items: woke.map((w) => w.text.slice(0, 60)) };
  } catch (e) { result.woke = { error: String(e) }; }

  // Close to-dos the evidence says are already done — AFTER the calendar and call syncs above,
  // because it reads exactly what they just wrote. This is the step that stops the board asking
  // Adam to book a call that is already accepted in his diary.
  try {
    const ev = await resolveTodoEvidence();
    result.evidence = { classified: ev.classified, closed: ev.closed.length, warnings: ev.warnings };
  } catch (e) { result.evidence = { error: String(e) }; }

  // ── THE LIVING CLIENT CONTEXT ──────────────────────────────────────────────
  //
  // Deliberately the LAST thing before the mirror: it is a view over everything the steps above
  // just wrote — new transcripts, new to-dos, a call that got matched, an email that landed — so
  // running it any earlier would render yesterday's picture and then mirror it out as today's.
  try {
    const { rebuildClientContext } = await import("@/lib/client-context");
    result.context = await rebuildClientContext();
  } catch (e) { result.context = { error: String(e) }; }

  // ── THE VAULT CATCHES UP WITH THE DATABASE ─────────────────────────────────
  //
  // The database is the source of truth for client documents; Obsidian is a read-only mirror of it
  // (scripts/mirror-vault.mts). Anything written above — a call note extracted from a Fathom
  // recording, a document an agent drafted — exists only in Postgres until this runs. Adam opens
  // the vault far more often than he opens the dashboard, so a mirror that lags by a day would
  // make the vault quietly wrong, which is worse than not having it.
  //
  // Cheap on a normal tick: it compares checksums and writes nothing when nothing changed.
  try {
    const { mirrorVault } = await import("@/lib/mirror-vault");
    result.mirror = await mirrorVault();
  } catch (e) { result.mirror = { error: String(e) }; }

  // ── THE VAULT GETS COMMITTED AND PUSHED ────────────────────────────────────
  //
  // Right behind the mirror, so a document pulled up from Obsidian a second ago is in the same
  // commit as the file it came from. lib/backup.ts covers the database; this covers everything
  // Adam writes in Obsidian and never opens the hub for — which, judging by the version numbers in
  // `documents`, is nearly all of it.
  try {
    const { commitVault } = await import("@/lib/vault-git");
    result.vaultGit = await commitVault();
  } catch (e) { result.vaultGit = { error: String(e) }; }

  // ── BACKUP, ONCE A DAY ─────────────────────────────────────────────────────
  //
  // Gated on the Bali local date, not on an interval, so it lands once per day regardless of how
  // many ticks fire. Free-tier Supabase has no point-in-time recovery and the vault is in no git
  // repository, so before today this business had no backup of anything at all.
  try {
    const { maybeBackup } = await import("@/lib/backup");
    result.backup = await maybeBackup();
  } catch (e) { result.backup = { error: String(e) }; }

  // The morning briefing rides on THIS tick rather than on its own launchd agent: launchd cannot
  // touch ~/Documents under TCC and fails silently, which killed the email autopilot for ten days.
  // maybeRunDailyBriefing owns both gates (>= 07:00 Bali, and no 'briefing' agent_runs row since
  // Bali midnight), so calling it every hour is correct — it is a no-op on all but one tick.
  // Deliberately last: it READS the state the steps above have just written.
  try {
    const b = await maybeRunDailyBriefing();
    // Never ship the whole briefing back through the cron's HTTP response — the log line should
    // stay one readable line. The text lives in agent_runs.output.
    result.briefing = b.ran ? { ran: true, runId: b.runId } : { ran: false, skipped: b.skipped };
  } catch (e) { result.briefing = { error: String(e) }; }

  return NextResponse.json(result);
}
