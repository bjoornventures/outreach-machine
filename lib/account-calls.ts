// Booked calls, pulled in rather than typed in.
//
// Adam: "we just booked the call with Erik on Friday. Can you receive that automatically or do I
// need to do something?" — the answer used to be "you type it in, and nowhere, because there was no
// field for it". Now Cal.com is polled and any booking whose attendee matches a prospect's email
// writes `next_call_at` on that account and advances its stage.
//
// SCOPE, honestly: this covers bookings made through Cal.com. Meetings Adam creates straight in
// Google Calendar (the 21 Aug Clientco Zoom is one) need Google OAuth, which this file does NOT do —
// those are set by hand from the prospect page until that connector exists.

import { supabaseAdmin as db } from "./supabase";
import type { AccountStatus } from "./tracking-types";

const CAL_API = "https://api.cal.com/v2";
const CAL_VERSION = "2026-05-01";

function calcomKey(): string | undefined {
  return (
    process.env.CALCOM_API_KEY || process.env.CAL_API_KEY || process.env.CALCOM_KEY ||
    process.env.CAL_COM_API_KEY || process.env.CALCOM_TOKEN
  )?.trim();
}

interface CalAttendee { name?: string; email?: string }
interface CalBooking {
  uid: string; title: string; start: string; status: string;
  attendees?: CalAttendee[];
}

async function calGet(pathAndQuery: string, key: string): Promise<CalBooking[]> {
  const res = await fetch(`${CAL_API}${pathAndQuery}`, {
    headers: { Authorization: `Bearer ${key}`, "cal-api-version": CAL_VERSION },
  });
  if (!res.ok) throw new Error(`Cal.com ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json = (await res.json()) as { data?: CalBooking[] };
  return json.data ?? [];
}

/**
 * Has this client booked their onboarding call? Looked up at Cal.com itself, so nobody has to say
 * "I have booked": the booking on that event type whose attendee is them (by email, else by name).
 * Cancelled bookings do not count. Null when there is none, or when Cal.com cannot be asked.
 */
export async function findOnboardingBooking(
  eventTypeId: number, emails: (string | null | undefined)[], name: string, since?: string | null,
): Promise<{ uid: string; start: string; title: string } | null> {
  const key = calcomKey();
  if (!key) return null;
  const rows = (await calGet(`/bookings?eventTypeId=${eventTypeId}&take=100`, key)) as (CalBooking & {
    eventTypeId?: number; eventType?: { id?: number }; createdAt?: string; attendees?: { email?: string; name?: string }[];
  })[];
  const want = new Set(emails.filter(Boolean).map((e) => e!.trim().toLowerCase()));
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const mine = rows.filter((b) => {
    if ((b.eventTypeId ?? b.eventType?.id) !== eventTypeId) return false;
    if (/cancel|reject/i.test(b.status)) return false;
    if (since && b.createdAt && b.createdAt < since) return false;
    return (b.attendees ?? []).some((a) => (a.email && want.has(a.email.trim().toLowerCase())) || (a.name && norm(a.name) === norm(name)));
  });
  const b = mine.sort((x, y) => x.start.localeCompare(y.start))[0];
  return b ? { uid: b.uid, start: b.start, title: b.title } : null;
}

/**
 * Which call is this? Adam's Cal.com event types are named in Swedish and the two matter for
 * different reasons: an "introduktion" is Call 1 (the discovery interview), a "koncept"/"genomgång"
 * is Call 2 (the close — concept walked, price said). Anything unrecognised is treated as discovery,
 * which is the safer default: it asks for prep rather than assuming the close is ready.
 */
export function callKindFromTitle(title: string): "discovery" | "sales" {
  return callKindFromTitleOrNull(title) ?? "discovery";
}

/**
 * The same read, but honest about saying nothing.
 *
 * Cal.com event types are named descriptively, so a default of "discovery" is a safe guess there.
 * Google Calendar titles are free text — Adam's read "Clientco x Bjoorn Ventures", which says nothing
 * about which call it is — and guessing from them is not safe: the first Google sync silently moved
 * Erik from `sales_call_booked` back to `call_booked` three days before a close, which would have
 * had the board asking for discovery prep for a call where the price gets said.
 */
export function callKindFromTitleOrNull(title: string): "discovery" | "sales" | null {
  const t = title.toLowerCase();
  if (/koncept|concept|genomgång|genomgang|sales|closing|förslag|forslag/.test(t)) return "sales";
  if (/discovery|introduktion|intro\b|första|forsta/.test(t)) return "discovery";
  return null;
}

/**
 * Which call a prospect's next one is when neither the title nor the card says: by where they stand. Until Call 1 has been held it is the
 * discovery; from then on it is a call in the close. 18 Nov 2026: Tage Vik's decision call (after Call 2, his card at proposal, Adam's
 * invite titled "Adam Bjöörn x Tage Vik") would have been written down as a discovery call. The answer is read here, from the card, and
 * never asked of a title the prospect reads.
 */
const PAST_DISCOVERY: string[] = ["discovery_done", "sales_call_booked", "proposal", "won", "active", "paused"];
export function callKindForStage(status: string | null | undefined): "discovery" | "sales" {
  return !!status && PAST_DISCOVERY.includes(status) ? "sales" : "discovery";
}

/** The stage a prospect should sit at once a call of this kind is in the diary. */
export function stageFor(kind: "discovery" | "sales"): AccountStatus {
  return kind === "sales" ? "sales_call_booked" : "call_booked";
}

// Stages the sync is allowed to move. It must never drag someone Adam has decided about — a partner,
// a not-a-fit, a won deal — back into "call booked" because an old Cal.com booking is still listed.
export const MOVABLE: AccountStatus[] = ["new", "value_given", "call_booked", "discovery_done", "sales_call_booked", "no_show", "on_hold"];

export interface AccountCallSync {
  bookings: number;
  updated: string[];
  unmatched: number;
  error?: string;
}

export async function syncAccountCalls(): Promise<AccountCallSync> {
  const key = calcomKey();
  if (!key) return { bookings: 0, updated: [], unmatched: 0, error: "no CALCOM_API_KEY set" };

  try {
    const upcoming = await calGet("/bookings?status=upcoming", key);
    const live = upcoming.filter((b) => b.status !== "cancelled" && b.status !== "rejected");

    // Emails are the join key. One query for the whole roster beats one per booking.
    const { data: rows } = await db
      .from("accounts")
      .select("id, name, email, status, next_call_at, calcom_booking_uid")
      .eq("kind", "prospect");
    type Row = {
      id: string; name: string; email: string | null; status: AccountStatus;
      next_call_at: string | null; calcom_booking_uid: string | null;
    };
    const byEmail = new Map<string, Row>();
    for (const a of (rows ?? []) as Row[]) {
      if (a.email) byEmail.set(a.email.trim().toLowerCase(), a);
    }

    const updated: string[] = [];
    let unmatched = 0;

    // Soonest first, so if someone has two bookings the NEXT one is what lands on the row.
    for (const b of [...live].sort((x, y) => x.start.localeCompare(y.start))) {
      let matched = false;
      for (const att of b.attendees ?? []) {
        const email = (att.email || "").trim().toLowerCase();
        const acc = email ? byEmail.get(email) : undefined;
        if (!acc) continue;
        matched = true;

        const kind = callKindFromTitle(b.title || "");
        const patch: Record<string, unknown> = {
          next_call_at: b.start,
          next_call_kind: kind,
          calcom_booking_uid: b.uid,
        };
        // A booking that came through Cal.com WAS chosen by them — that is an acceptance, unlike an
        // invite Adam pushed into their calendar.
        patch.next_call_confirmed = true;
        if (MOVABLE.includes(acc.status)) patch.status = stageFor(kind);

        // Skip the write when nothing actually changed, so the hourly cron isn't rewriting rows.
        const same = acc.calcom_booking_uid === b.uid && acc.next_call_at === b.start;
        if (!same) {
          await db.from("accounts").update(patch).eq("id", acc.id);
          updated.push(`${acc.name} → ${kind} ${b.start.slice(0, 16)}`);
        }
        break; // one account per booking
      }
      if (!matched) unmatched++;
    }

    return { bookings: live.length, updated, unmatched };
  } catch (e) {
    return { bookings: 0, updated: [], unmatched: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Every attendee Cal.com has ever seen, as name + email.
 *
 * Not for the sync — for the BACKFILL (scripts/backfill-account-emails.mts). Nine accounts had no
 * email address on file, which meant the evidence loop could never resolve an email commitment on
 * them, and Adam asked whether he had to move to Calendly to get at booker addresses. He does not:
 * this endpoint has carried them the whole time, self-reported by whoever filled in the form.
 *
 * Cancelled bookings are included on purpose. A cancelled call is still proof of the address, and
 * three of the people missing an address had only ever booked a call they later moved.
 */
export async function bookingContacts(): Promise<{ name: string; email: string; at: string }[]> {
  const key = calcomKey();
  if (!key) throw new Error("no Cal.com API key in the environment");
  const rows = await calGet("/bookings?take=100", key);
  const out: { name: string; email: string; at: string }[] = [];
  for (const b of rows) {
    for (const a of (b.attendees ?? []) as { name?: string; email?: string }[]) {
      if (a.email) out.push({ name: (a.name ?? "").trim(), email: a.email.trim().toLowerCase(), at: b.start });
    }
  }
  return out;
}
