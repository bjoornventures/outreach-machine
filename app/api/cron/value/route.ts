import { NextResponse } from "next/server";
import { drainPersonWorkOrders } from "@/lib/worker/person-jobs";
import { syncOtherMailboxes, syncValueMail } from "@/lib/value-mail";
import { sendDueValueEmails } from "@/lib/value-send";
import { sendPressAlerts, syncDream100Bookings } from "@/lib/press-sync";
import { drainBrandAssetOrders } from "@/lib/worker/onboarding-jobs";
import { drainReviewOrders } from "@/lib/worker/review-jobs";
import { drainNoteOrders } from "@/lib/worker/note-jobs";
import { drainTalkOrders, startTalkPoller } from "@/lib/worker/talk-jobs";
import { drainBookLines } from "@/lib/worker/book-lines";
import { wakeLater } from "@/lib/value-actions";
import { runReminders } from "@/lib/call-reminders";
import { carouselTick, carouselRoundTick } from "@/lib/worker/carousel-jobs";

export const runtime = "nodejs";
export const maxDuration = 300; // worker-only route (see proxy.ts)

/**
 * POST /api/cron/value — token-gated, every 5 minutes from launchd (com.outreach.valuedrain), so a card
 * dragged to Create value on the hosted Pipeline is picked up by the Mac within minutes, not at the
 * hourly tick (29 Oct 2026). Starts the drain and answers at once: a clip takes minutes, and
 * drainPersonWorkOrders refuses to run twice in this process, so overlapping ticks are harmless.
 * It also starts a queued "Brand assets for <name>" (the Generate button pressed on the hosted hub)
 * and the Google Docs review jobs (create the docs / update from them), and files the notes told to the CRM
 * on the hosted hub ("Read the note for <name>", lib/worker/note-jobs.ts).
 * The same tick reads Gmail for the board: openers Adam sent and replies that came back (lib/value-mail).
 */
export async function POST(req: Request) {
  const token = req.headers.get("x-cron-token") ?? new URL(req.url).searchParams.get("token");
  if (!process.env.CRON_TOKEN || token !== process.env.CRON_TOKEN) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  void drainPersonWorkOrders(40).catch(() => {});
  void drainBrandAssetOrders(1).catch(() => {});
  void drainReviewOrders().catch(() => {});
  void drainNoteOrders().catch(() => {});
  // "What to answer": the worker looks every few seconds from now on, Adam is waiting with the chat open (lib/worker/talk-jobs.ts)
  startTalkPoller();
  void drainTalkOrders().catch(() => {});
  // the sentence for the booking follow-up after the Loom, once per person (lib/worker/book-lines.ts)
  void drainBookLines().catch(() => {});
  const mail = await syncValueMail().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
  const emailed = await sendDueValueEmails().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
  // the mailboxes on the Send step are read on the same tick as his Gmail (23 Nov 2026: answers to the follow-ups sat unread there for 19 days)
  const other = await syncOtherMailboxes().then((r) => ({ replied: r.replied, no: r.no, bounced: r.bounced, errors: r.errors })).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
  const err = (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) });
  const pressed = await sendPressAlerts().catch(err);
  const booked = await syncDream100Bookings().catch(err);
  // Later's date passed: follow-ups back on (12 Nov 2026); call reminders for Adam and drafts for the prospect, every 5 minutes
  const woke = await wakeLater().catch(err);
  // the carousel gift: people held for no video get one queued; Adam's yes on Today clears them (27 Nov 2026)
  const carousels = await carouselTick().catch(err);
  // the carousel round: everyone who had the video and stayed silent gets the carousel as a new gift (30 Nov 2026)
  const carouselRound = await carouselRoundTick().catch(err);
  const reminders = await runReminders({ dry: false }).then((r) => ({ due: r.due.length, done: r.done, notes: r.notes, errors: r.errors })).catch(err);
  return NextResponse.json({ started: true, mail, emailed, other, pressed, booked, woke, reminders, carousels, carouselRound });
}
