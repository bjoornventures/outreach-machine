// Booked calls, read from Google Calendar.
//
// The Cal.com sync covers bookings THEY made through Cal.com. This covers the other direction and
// the common one: invites Adam creates himself, in Google Calendar, with a Zoom link. Nothing in the
// dashboard could see those, so the Clientco sales call sat on "21 Aug" — a call that had already
// happened — while the real one had moved to the 31st in a calendar no code read.
//
// Matching is by ATTENDEE EMAIL, the same join key as the Cal.com sync. A calendar full of personal
// events, Alessandro's calls and Fathom recordings is mostly noise; an event is only interesting if
// someone who is already a prospect is on it.
//
// The prize over Cal.com is `responseStatus`. "Did they accept?" was a fact Adam had to read out of
// his inbox and type in — and an invite left on needsAction is what preceded all three of Erik's
// reschedules. Now the board reads it itself.

import { supabaseAdmin as db } from "./supabase";
import { googleAccessToken, googleCreds } from "./google-oauth";
import { callKindFromTitleOrNull, callKindForStage, stageFor, MOVABLE } from "./account-calls";
import type { AccountStatus } from "./tracking-types";

/** Stages in pipeline order, for the regression guard below. */
const FORWARD: AccountStatus[] = ["new", "value_given", "call_booked", "discovery_done", "sales_call_booked"];

function sameInstant(a: string | null, b: string | null): boolean {
  if (!a || !b) return a === b;
  const x = new Date(a).getTime();
  const y = new Date(b).getTime();
  return Number.isFinite(x) && Number.isFinite(y) && x === y;
}

function isRegression(from: AccountStatus, to: AccountStatus): boolean {
  const a = FORWARD.indexOf(from);
  const b = FORWARD.indexOf(to);
  return a !== -1 && b !== -1 && b < a;
}

/** How far ahead to look. Long enough for anything real, short enough to stay one small request. */
const HORIZON_DAYS = 60;

interface GAttendee { email?: string; responseStatus?: string; self?: boolean; organizer?: boolean }
interface GEvent {
  id: string;
  status?: string;
  summary?: string;
  start?: { dateTime?: string; date?: string };
  attendees?: GAttendee[];
  organizer?: { email?: string; self?: boolean };
}

export interface GoogleCalendarSync {
  events: number;
  updated: string[];
  unmatched: number;
  error?: string;
}

/** The guests of a 1:1-ish event Adam organised (him plus one or two others), lower-cased. */
export function bookedGuests(e: GEvent): string[] {
  if (!e.organizer?.self) return [];
  const guests = (e.attendees ?? []).filter((a) => !a.self && a.email && a.responseStatus !== "declined");
  if (!guests.length || guests.length > 2) return [];
  return guests.map((a) => a.email!.trim().toLowerCase());
}

/** Contacts on such an event who have no account yet get one (promoteBooking). Returns how many. */
async function promoteContactsFromEvents(events: GEvent[], known: Map<string, unknown>): Promise<number> {
  const want = new Map<string, string>();   // email → event start
  for (const e of events) for (const m of bookedGuests(e)) if (!known.has(m) && !want.has(m)) want.set(m, e.start!.dateTime!);
  if (!want.size) return 0;
  const mails = [...want.keys()];
  const { data } = await db.from("contacts").select("id, full_name, email, emails, relationship, disqualified")
    .or(`email.in.(${mails.map((m) => `"${m}"`).join(",")}),emails.ov.{${mails.map((m) => `"${m}"`).join(",")}}`);
  const { promoteBooking } = await import("./press-sync");
  let n = 0;
  for (const c of (data ?? []) as { id: string; full_name: string | null; email: string | null; emails: string[] | null; relationship: string | null; disqualified: boolean | null }[]) {
    if (c.relationship && c.relationship !== "prospect") continue;
    const mail = [c.email, ...(c.emails ?? [])].map((x) => (x ?? "").trim().toLowerCase()).find((x) => want.has(x));
    if (!mail) continue;
    const id = await promoteBooking(c.id, want.get(mail)!, c.full_name).catch((err) => { console.error(`[gcal] account for ${c.full_name} failed:`, err); return null; });
    if (!id) continue;
    // the account's email is the one on the invite, so the match below (and every hour after) finds it
    await db.from("accounts").update({ email: mail }).eq("id", id);
    want.delete(mail);
    n++;
  }
  return n;
}

export async function syncGoogleCalendar(): Promise<GoogleCalendarSync> {
  const creds = googleCreds();
  if (!creds) {
    return { events: 0, updated: [], unmatched: 0, error: "no GOOGLE_CLIENT_ID / SECRET / REFRESH_TOKEN set" };
  }

  try {
    const token = await googleAccessToken(creds);
    const now = new Date();
    const params = new URLSearchParams({
      timeMin: now.toISOString(),
      timeMax: new Date(now.getTime() + HORIZON_DAYS * 86_400_000).toISOString(),
      // Recurring events expanded into real instances, so a weekly slot doesn't land as one
      // undated master event.
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: "250",
    });
    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) throw new Error(`Calendar API ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json = (await res.json()) as { items?: GEvent[] };
    const events = (json.items ?? []).filter((e) => e.status !== "cancelled" && e.start?.dateTime);

    const { data: rows } = await db
      .from("accounts")
      .select("id, name, email, status, next_call_at, next_call_kind, next_call_confirmed, google_event_id")
      .eq("kind", "prospect");
    type Row = {
      id: string; name: string; email: string | null; status: AccountStatus;
      next_call_at: string | null; next_call_kind: "discovery" | "sales" | null;
      next_call_confirmed: boolean; google_event_id: string | null;
    };
    const byEmail = new Map<string, Row>();
    for (const a of (rows ?? []) as Row[]) if (a.email) byEmail.set(a.email.trim().toLowerCase(), a);

    // A call Adam booked HIMSELF with someone who is only a contact yet (no account): the calendar is
    // the only place that call exists. 17 Nov 2026: Anders Sandberg accepted Adam's invite for 18 Nov
    // and Today never showed it, because this sync only knew accounts. Such an event now earns the
    // account (with the discovery prep queued, same as a Cal.com booking), then matches below.
    // Only events Adam organises with one or two guests, so a group call or a webinar never does it.
    const promoted = await promoteContactsFromEvents(events, byEmail);
    if (promoted) {
      const { data: again } = await db.from("accounts")
        .select("id, name, email, status, next_call_at, next_call_kind, next_call_confirmed, google_event_id").eq("kind", "prospect");
      for (const a of (again ?? []) as Row[]) if (a.email) byEmail.set(a.email.trim().toLowerCase(), a);
    }

    const updated: string[] = [];
    let unmatched = 0;
    // One account can only have one NEXT call. Events arrive soonest-first, so the first match per
    // account wins and later ones are skipped rather than overwriting it with a further-out date.
    const done = new Set<string>();

    for (const e of events) {
      let matched = false;
      for (const att of e.attendees ?? []) {
        // Adam is on every one of his own events; matching him would put every prospect's next call
        // on whatever he happened to have in the diary.
        if (att.self) continue;
        const email = (att.email || "").trim().toLowerCase();
        const acc = email ? byEmail.get(email) : undefined;
        if (!acc) continue;
        matched = true;
        if (done.has(acc.id)) break;
        done.add(acc.id);

        const start = e.start!.dateTime!;
        // THIS SYNC OWNS *WHEN* AND *WHETHER THEY ACCEPTED* — the two facts only the calendar knows.
        // It does NOT own which call it is. A Google title usually carries no signal, and the CRM
        // already holds that answer, so a silent title inherits rather than overwrites.
        const kind = callKindFromTitleOrNull(e.summary || "") ?? acc.next_call_kind ?? callKindForStage(acc.status);
        // 'accepted' only. 'tentative' is not a yes, and 'needsAction' is the state that precedes a
        // no-show — flattening either into "confirmed" would delete the warning the board exists for.
        const confirmed = att.responseStatus === "accepted";

        // Compared as INSTANTS, not strings. Google returns the event's local time with an offset
        // ("2026-08-31T16:00:00+08:00") and Postgres hands back the same moment normalised to UTC
        // ("2026-08-31T08:00:00+00:00"). A string compare never matches, so the hourly cron rewrote
        // every matched row forever — the exact churn the Cal.com sync's own guard exists to avoid.
        const same = acc.google_event_id === e.id
          && sameInstant(acc.next_call_at, start)
          && acc.next_call_confirmed === confirmed
          && acc.next_call_kind === kind;
        if (same) break;

        const patch: Record<string, unknown> = {
          next_call_at: start,
          next_call_kind: kind,
          next_call_confirmed: confirmed,
          google_event_id: e.id,
        };
        // Never drag someone Adam has decided about — a partner, a won deal, a not-a-fit — back into
        // "call booked" because an event is still sitting in the calendar. And never move a stage
        // BACKWARDS: a prospect at the close does not return to discovery because a calendar entry
        // was named after the company rather than after the call.
        const target = stageFor(kind);
        if (MOVABLE.includes(acc.status) && !isRegression(acc.status, target)) patch.status = target;

        const { error } = await db.from("accounts").update(patch).eq("id", acc.id);
        if (error) return { events: events.length, updated, unmatched, error: error.message };
        // Reported in Adam's own timezone. The raw string is the event's LOCAL time — "16:00" for a
        // 10:00 CEST call booked from Bali — which reads as the wrong hour in a log he skims.
        const shown = new Date(start).toLocaleString("sv-SE", {
          timeZone: "Europe/Stockholm", weekday: "short", day: "numeric", month: "short",
          hour: "2-digit", minute: "2-digit",
        });
        updated.push(`${acc.name} → ${kind} ${shown} CEST${confirmed ? " (accepted)" : " (NOT accepted)"}`);
        break;
      }
      if (!matched) unmatched++;
    }

    return { events: events.length, updated, unmatched };
  } catch (e) {
    return { events: 0, updated: [], unmatched: 0, error: e instanceof Error ? e.message : String(e) };
  }
}
