// Cal.com booking sync. Cal.com's native Riverside app auto-creates a unique Riverside room per
// booking and emails the attendee the link — so Cal.com is the booker + Riverside is the studio,
// no manual link. We poll Cal.com's API to mark matching prospects booked (Cal.com webhooks can't
// reach localhost). Mirrors lib/email-calendly.ts. Needs CALCOM_API_KEY (cal_...).

import { supabaseAdmin } from "./supabase";
import { markBookedFromCalendly } from "./email-prospects";
import { syncBookedCalls, type CalendlySyncResult } from "./email-calendly";
import type { EmailProspect } from "./email-types";

const db = supabaseAdmin;
const CAL_API = "https://api.cal.com/v2";
const CAL_VERSION = "2026-05-01";

/** Resolve the Cal.com API key from any of the common env var names. */
function calcomKey(): string | undefined {
  return (
    process.env.CALCOM_API_KEY ||
    process.env.CAL_API_KEY ||
    process.env.CALCOM_KEY ||
    process.env.CAL_COM_API_KEY ||
    process.env.CALCOM_TOKEN
  )?.trim();
}
/** True if a Cal.com key is configured under any accepted name. */
export function hasCalcomKey(): boolean {
  return !!calcomKey();
}

interface CalBooking { id: number; uid: string; title: string; start: string; status: string; attendees?: { email: string; name?: string }[]; metadata?: Record<string, unknown> }

async function calGet(pathAndQuery: string, key: string): Promise<CalBooking[]> {
  const res = await fetch(`${CAL_API}${pathAndQuery}`, {
    headers: { Authorization: `Bearer ${key}`, "cal-api-version": CAL_VERSION },
  });
  if (!res.ok) throw new Error(`Cal.com ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json = (await res.json()) as { data?: CalBooking[] };
  return json.data ?? [];
}

/** Upcoming and the last three weeks, one row a booking. Throws when Cal.com says no. */
export async function calBookings(): Promise<CalBooking[]> {
  const key = calcomKey();
  if (!key) return [];
  const [upcoming, past] = await Promise.all([
    calGet(`/bookings?status=upcoming`, key),
    calGet(`/bookings?status=past&afterStart=${new Date(Date.now() - 21 * 86400000).toISOString()}`, key),
  ]);
  const seen = new Set<string>();
  return [...upcoming, ...past].filter((b) => (seen.has(b.uid) ? false : (seen.add(b.uid), true)));
}

export interface CalcomSyncResult { provider: "calcom"; events: number; booked: number; alreadyBooked: number; unmatched: number; error?: string }

/** Poll Cal.com for upcoming + recent bookings, mark matching prospects booked (idempotent). */
export async function syncBookedCallsCalcom(): Promise<CalcomSyncResult> {
  const key = calcomKey();
  if (!key) return { provider: "calcom", events: 0, booked: 0, alreadyBooked: 0, unmatched: 0, error: "no CALCOM_API_KEY set" };

  try {
    // Upcoming = future calls to prep; past (recent) keeps state if the cron missed one.
    const [upcoming, past] = await Promise.all([
      calGet(`/bookings?status=upcoming`, key),
      calGet(`/bookings?status=past&afterStart=${new Date(Date.now() - 21 * 86400000).toISOString()}`, key),
    ]);
    const seen = new Set<string>();
    const bookings = [...upcoming, ...past].filter((b) => (seen.has(b.uid) ? false : (seen.add(b.uid), true)));

    let booked = 0, alreadyBooked = 0, unmatched = 0;
    for (const b of bookings) {
      if (b.status === "cancelled" || b.status === "rejected") continue;
      for (const att of b.attendees ?? []) {
        const email = (att.email || "").trim().toLowerCase();
        if (!email) continue;
        const { data } = await db.from("email_prospects").select("id,status,booked_event_uri").eq("email", email).maybeSingle();
        const p = data as Pick<EmailProspect, "id" | "status" | "booked_event_uri"> | null;
        if (!p) { unmatched++; continue; }
        if (p.status === "booked" && p.booked_event_uri) { alreadyBooked++; continue; }
        await markBookedFromCalendly(p.id, b.uid, b.start);
        booked++;
      }
    }
    return { provider: "calcom", events: bookings.length, booked, alreadyBooked, unmatched };
  } catch (e) {
    return { provider: "calcom", events: 0, booked: 0, alreadyBooked: 0, unmatched: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

export interface BookingsSyncResult {
  booked: number; alreadyBooked: number; events: number;
  providers: (CalcomSyncResult | (CalendlySyncResult & { provider: "calendly" }))[];
}

/** Sync bookings from whichever provider(s) are configured (Cal.com and/or Calendly). */
export async function syncAllBookings(): Promise<BookingsSyncResult> {
  const providers: BookingsSyncResult["providers"] = [];
  if (hasCalcomKey()) providers.push(await syncBookedCallsCalcom());
  if (process.env.CALENDLY_TOKEN) providers.push({ provider: "calendly", ...(await syncBookedCalls()) });
  const booked = providers.reduce((s, p) => s + p.booked, 0);
  const alreadyBooked = providers.reduce((s, p) => s + p.alreadyBooked, 0);
  const events = providers.reduce((s, p) => s + p.events, 0);
  return { booked, alreadyBooked, events, providers };
}
